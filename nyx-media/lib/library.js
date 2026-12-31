"use strict";

// Durable media history: one small JSON record per completed job in
// <downloadFolder>/.nyx-media/<safe provider-jobId>.json.
//
// The host VM is restricted (64 MB, no Node APIs, no globalThis), so the files are only reached through
// constant PowerShell scripts run with the host Process service. Every path and value travels in an
// environment variable; the script text is fixed. A script with double quotes uses -EncodedCommand
// (UTF-16LE base64), because powershell.exe re-parses its own command line and would cut the script there.
// Records are written to a temporary file in the same folder and then moved into place, UTF-8 without BOM.

const download = require("./download");

const RECORD_VERSION = 1;
const RECORD_DIR = ".nyx-media";
const RECORD_MAX_FILE_BYTES = 256 * 1024;
const RECORD_MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const PROMPT_MAX = 240;

const RETRY_PROMPT_MAX = 20000;
const RETRY_KEYS_MAX = 64;
const RETRY_DEPTH_MAX = 4;
const RETRY_ITEMS_MAX = 64;
const RETRY_STRING_MAX = 8000;
const RETRY_URL_MAX = 8192;
const DOES_NOT_FIT = { reason: "the request does not fit in a retry snapshot" };
const SENSITIVE_KEY = /api[-_]?key|access[-_]?token|secret|password|passwd|credential|cookie|bearer|private[-_]?key|authorization|^auth$|^token$|^key$|^headers?$/i;
const DATA_KEY = /^(?:data|base64|b64|b64_?json|inline|inlinedata|image_?base64|audio_?base64|video_?base64)$/i;
const JOB_ID_PATTERN = /^[A-Za-z0-9._-]{1,200}$/;
const PROVIDER_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const KINDS = ["image", "video", "music", "speech"];

function validJobId(jobId) {
  return typeof jobId === "string" && JOB_ID_PATTERN.test(jobId) && !/^\.+$/.test(jobId);
}

function validProvider(provider) {
  return typeof provider === "string" && PROVIDER_PATTERN.test(provider) && !/^\.+$/.test(provider);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function baseNameOf(path) {
  const text = String(path || "");
  return text.split(/[\\/]/).pop() || text;
}

function safeFileName(text) {
  return download.safePart(text, "record").replace(/\.{2,}/g, "_");
}

// The record file name for a provider and job id, with no path separator and no "..".
function recordFileName(provider, jobId) {
  return safeFileName(String(provider || "") + "-" + String(jobId || "")) + ".json";
}

// A long string that looks like a base64 blob is left out of a record. A repeated single character is not
// taken for base64, so a long ordinary option value is never mistaken for one.
function looksBase64(text) {
  if (typeof text !== "string" || text.length < 256) {
    return false;
  }
  const compact = text.replace(/\s+/g, "");
  if (compact.length < 256 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    return false;
  }
  if (compact.endsWith("=")) {
    return true;
  }
  const distinct = new Set(compact);
  return distinct.size >= 8;
}

// One bounded, JSON-shaped copy of an untrusted value. Sensitive keys, data keys, Bearer strings, data URLs
// and base64 blobs are dropped. Anything over a bound throws DOES_NOT_FIT so the caller can drop the whole
// snapshot instead of silently cutting it.
function sanitizeValue(value, depth) {
  if (depth > RETRY_DEPTH_MAX) {
    throw DOES_NOT_FIT;
  }
  if (typeof value === "string") {
    const limit = /^https:\/\//i.test(value.trim()) ? RETRY_URL_MAX : RETRY_STRING_MAX;
    if (value.length > limit) {
      throw DOES_NOT_FIT;
    }
    if (/^\s*Bearer\s+\S+/i.test(value)) {
      return undefined;
    }
    if (/^\s*data:/i.test(value)) {
      return undefined;
    }
    if (looksBase64(value)) {
      return undefined;
    }
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > RETRY_ITEMS_MAX) {
      throw DOES_NOT_FIT;
    }
    const out = [];
    for (const item of value) {
      const kept = sanitizeValue(item, depth + 1);
      if (kept !== undefined) {
        out.push(kept);
      }
    }
    return out;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length > RETRY_KEYS_MAX) {
      throw DOES_NOT_FIT;
    }
    const out = {};
    for (const key of keys) {
      if (SENSITIVE_KEY.test(key) || DATA_KEY.test(key)) {
        continue;
      }
      const kept = sanitizeValue(value[key], depth + 1);
      if (kept !== undefined) {
        out[key] = kept;
      }
    }
    return out;
  }
  return undefined;
}

// The same request shape watch.js accepts for retryRequest, or null.
function sanitizeRequest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const kind = KINDS.includes(raw.kind) ? raw.kind : "";
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  if (!kind || !model || !prompt || prompt.length > RETRY_PROMPT_MAX) {
    return null;
  }
  let options;
  try {
    options = sanitizeValue(raw.options, 0);
  } catch (err) {
    if (err !== DOES_NOT_FIT) {
      throw err;
    }
    return null;
  }
  return {
    kind: kind,
    model: model,
    prompt: prompt,
    options: isPlainObject(options) ? options : {},
  };
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function snapshotOf(job) {
  if (!job || typeof job !== "object") {
    return null;
  }
  if (isPlainObject(job.retryRequest)) {
    return job.retryRequest;
  }
  if (isPlainObject(job.request)) {
    return job.request;
  }
  return null;
}

// The full prompt of a job: the retry snapshot's prompt (from retryRequest or request), else the short
// display copy.
function fullPromptOf(job) {
  for (const source of [job.retryRequest, job.request]) {
    if (isPlainObject(source) && typeof source.prompt === "string" && source.prompt.trim() !== "") {
      return source.prompt;
    }
  }
  return typeof job.prompt === "string" ? job.prompt : "";
}

// The record of one job. Pure; absent fields are left out, and no key, base64 or data URL can enter.
function recordOf(job) {
  if (!job || typeof job !== "object" || Array.isArray(job)) {
    return null;
  }
  if (!validProvider(job.provider) || !validJobId(job.jobId)) {
    return null;
  }
  const snapshot = snapshotOf(job);
  const record = {
    v: RECORD_VERSION,
    provider: job.provider,
    jobId: job.jobId,
  };
  const kind = KINDS.includes(job.kind) ? job.kind : snapshot && KINDS.includes(snapshot.kind) ? snapshot.kind : "";
  if (kind) {
    record.kind = kind;
  }
  const model =
    typeof job.model === "string" && job.model.trim() !== ""
      ? job.model
      : snapshot && typeof snapshot.model === "string"
        ? snapshot.model
        : "";
  if (model.trim() !== "") {
    record.model = model;
  }
  const prompt = fullPromptOf(job);
  if (prompt !== "") {
    record.prompt = prompt;
  }
  if (snapshot && isPlainObject(snapshot.options)) {
    try {
      const options = sanitizeValue(snapshot.options, 0);
      if (isPlainObject(options)) {
        record.options = options;
      }
    } catch (err) {
      if (err !== DOES_NOT_FIT) {
        throw err;
      }
    }
  }
  if (finiteNumber(job.createdAt)) {
    record.createdAt = job.createdAt;
  }
  if (finiteNumber(job.finishedAt)) {
    record.finishedAt = job.finishedAt;
  }
  if (finiteNumber(job.credits)) {
    record.credits = job.credits;
  }
  if (finiteNumber(job.costUsd)) {
    record.costUsd = job.costUsd;
  }
  if (finiteNumber(job.aspect) && job.aspect > 0) {
    record.aspect = job.aspect;
  }
  if (typeof job.favorite === "boolean") {
    record.favorite = job.favorite;
  }
  if (typeof job.sessionId === "string" && job.sessionId !== "") {
    record.sessionId = job.sessionId;
  }
  if (Array.isArray(job.artifacts)) {
    const artifacts = [];
    for (const url of job.artifacts) {
      if (typeof url !== "string" || url.length > RETRY_URL_MAX) {
        continue;
      }
      if (/^https:\/\//i.test(url) && !/^\s*data:/i.test(url)) {
        artifacts.push(url);
      }
    }
    if (artifacts.length > 0) {
      record.artifacts = artifacts;
    }
  }
  if (Array.isArray(job.files)) {
    const files = [];
    for (const path of job.files) {
      if (typeof path !== "string" || path === "") {
        continue;
      }
      const name = baseNameOf(path);
      if (name === "" || name === "." || name.includes("..") || /[\r\n]/.test(name)) {
        continue;
      }
      if (!files.includes(name)) {
        files.push(name);
      }
    }
    if (files.length > 0) {
      record.files = files;
    }
  }
  if (typeof job.wirePrompt === "string" && job.wirePrompt !== "" && !/^\s*data:/i.test(job.wirePrompt)) {
    record.wirePrompt = job.wirePrompt;
  }
  if (typeof job.gridUrl === "string" && /^https:\/\//i.test(job.gridUrl) && job.gridUrl.length <= RETRY_URL_MAX) {
    record.gridUrl = job.gridUrl;
  }
  return record;
}

function isWindowsFolder(folder) {
  return /^[A-Za-z]:/.test(folder) || /^\\\\/.test(folder);
}

function nameKeys(existingNames) {
  const map = new Map();
  const push = (item) => {
    let text = "";
    if (typeof item === "string") {
      text = item;
    } else if (item && typeof item === "object") {
      if (typeof item.path === "string") {
        text = item.path;
      } else if (typeof item.fullPath === "string") {
        text = item.fullPath;
      } else if (typeof item.name === "string") {
        text = item.name;
      }
    }
    const name = baseNameOf(text);
    if (name !== "") {
      map.set(name.toLowerCase(), name);
    }
  };
  if (existingNames instanceof Set) {
    for (const item of existingNames) {
      push(item);
    }
  } else if (Array.isArray(existingNames)) {
    for (const item of existingNames) {
      push(item);
    }
  } else if (existingNames !== undefined && existingNames !== null) {
    push(existingNames);
  }
  return map;
}

// Turns an untrusted record back into a completed watcher job, or null when anything in it is wrong.
// existingNames is the list (or Set) of names present in the folder; files that do not exist there are left
// out and a record without any existing file is refused.
function fromRecord(record, folder, existingNames) {
  if (!isPlainObject(record) || record.v !== RECORD_VERSION) {
    return null;
  }
  if (!validProvider(record.provider) || !validJobId(record.jobId)) {
    return null;
  }
  if (!KINDS.includes(record.kind)) {
    return null;
  }
  if (typeof record.model !== "string" || record.model.trim() === "" || record.model.length > 1000) {
    return null;
  }
  if (typeof record.prompt !== "string" || record.prompt.trim() === "" || record.prompt.length > RETRY_PROMPT_MAX) {
    return null;
  }
  if (record.options !== undefined && !isPlainObject(record.options)) {
    return null;
  }
  const request = sanitizeRequest({
    kind: record.kind,
    model: record.model,
    prompt: record.prompt,
    options: record.options === undefined ? {} : record.options,
  });
  if (!request) {
    return null;
  }
  if (typeof folder !== "string" || folder.trim() === "" || /[\r\n]/.test(folder)) {
    return null;
  }
  const baseFolder = folder.trim().replace(/[\\/]+$/, "") || folder.trim();
  if (!Array.isArray(record.files) || record.files.length === 0) {
    return null;
  }
  const names = nameKeys(existingNames);
  const windows = isWindowsFolder(baseFolder);
  const present = [];
  for (const name of record.files) {
    if (typeof name !== "string" || name === "" || name === ".") {
      return null;
    }
    if (name.includes("/") || name.includes("\\") || name.includes("..") || /[\r\n\0]/.test(name)) {
      return null;
    }
    const found = names.get(windows ? name.toLowerCase() : name);
    if (found !== undefined && !present.includes(name)) {
      present.push(name);
    }
  }
  if (present.length === 0) {
    return null;
  }
  const readNumber = (value, positiveOnly) => {
    if (value === undefined) {
      return undefined;
    }
    if (!finiteNumber(value) || (positiveOnly && value <= 0)) {
      return null;
    }
    return value;
  };
  const createdAt = readNumber(record.createdAt, false);
  const finishedAt = readNumber(record.finishedAt, false);
  const credits = readNumber(record.credits, false);
  const costUsd = readNumber(record.costUsd, false);
  const aspect = readNumber(record.aspect, true);
  if (createdAt === null || finishedAt === null || credits === null || costUsd === null || aspect === null) {
    return null;
  }
  if (record.favorite !== undefined && typeof record.favorite !== "boolean") {
    return null;
  }
  if (record.sessionId !== undefined && (typeof record.sessionId !== "string" || record.sessionId === "")) {
    return null;
  }
  if (record.wirePrompt !== undefined && typeof record.wirePrompt !== "string") {
    return null;
  }
  if (record.gridUrl !== undefined) {
    if (typeof record.gridUrl !== "string" || !/^https:\/\//i.test(record.gridUrl) || record.gridUrl.length > RETRY_URL_MAX) {
      return null;
    }
  }
  let artifacts = [];
  if (record.artifacts !== undefined) {
    if (!Array.isArray(record.artifacts)) {
      return null;
    }
    for (const url of record.artifacts) {
      if (typeof url !== "string" || !/^https:\/\//i.test(url) || url.length > RETRY_URL_MAX) {
        return null;
      }
      artifacts.push(url);
    }
  }
  const start = createdAt === undefined ? 0 : createdAt;
  const end = finishedAt === undefined ? start : finishedAt;
  const job = {
    provider: record.provider,
    jobId: record.jobId,
    kind: request.kind,
    model: request.model,
    prompt: request.prompt.slice(0, PROMPT_MAX),
    state: "completed",
    files: present.map((name) => download.joinPath(baseFolder, name)),
    folder: baseFolder,
    artifacts: artifacts,
    createdAt: start,
    finishedAt: end,
    retryRequest: request,
  };
  if (credits !== undefined) {
    job.credits = credits;
  }
  if (costUsd !== undefined) {
    job.costUsd = costUsd;
  }
  if (aspect !== undefined) {
    job.aspect = aspect;
  }
  if (record.favorite !== undefined) {
    job.favorite = record.favorite;
  }
  if (record.sessionId !== undefined) {
    job.sessionId = record.sessionId;
  }
  if (record.wirePrompt !== undefined) {
    job.wirePrompt = record.wirePrompt;
  }
  if (record.gridUrl !== undefined) {
    job.gridUrl = record.gridUrl;
  }
  return job;
}

// UTF-16LE base64, the form -EncodedCommand takes. powershell.exe re-parses -Command, so a script with
// double quotes is never sent that way.
function encodedCommand(script) {
  const bytes = new Array(script.length * 2);
  for (let i = 0; i < script.length; i++) {
    const code = script.charCodeAt(i);
    bytes[i * 2] = code & 255;
    bytes[i * 2 + 1] = (code >> 8) & 255;
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1] : 0;
    const c = hasC ? bytes[i + 2] : 0;
    out += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)];
    out += hasB ? alphabet[((b & 15) << 2) | (c >> 6)] : "=";
    out += hasC ? alphabet[c & 63] : "=";
  }
  return out;
}

function powershellArgs(script) {
  if (script.includes('"')) {
    return ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand(script)];
  }
  return ["-NoProfile", "-NonInteractive", "-Command", script];
}

async function runPowerShell(processService, script, env, timeout) {
  return processService.RunAsync({
    program: "powershell.exe",
    args: powershellArgs(script),
    env: env,
    timeout: timeout || 30,
  });
}

const SAVE_SCRIPT =
  '$ErrorActionPreference = "Stop"\n' +
  "$file = $env:NYX_RECORD_FILE\n" +
  "$text = $env:NYX_RECORD_JSON\n" +
  "$dir = [IO.Path]::GetDirectoryName($file)\n" +
  "[IO.Directory]::CreateDirectory($dir) | Out-Null\n" +
  '$tmp = $file + ".tmp-" + [Guid]::NewGuid().ToString("N")\n' +
  "try {\n" +
  "  [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding $false))\n" +
  "  if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }\n" +
  "  [IO.File]::Move($tmp, $file)\n" +
  "} catch {\n" +
  "  if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }\n" +
  "  throw\n" +
  "}\n";

const READ_SCRIPT =
  '$ErrorActionPreference = "Stop"\n' +
  '$dir = Join-Path $env:NYX_FOLDER ".nyx-media"\n' +
  "if ([IO.Directory]::Exists($dir)) {\n" +
  "  $out = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object Text.UTF8Encoding $false))\n" +
  "  $total = [int64]0\n" +
  '  foreach ($f in [IO.Directory]::GetFiles($dir, "*.json") | Sort-Object) {\n' +
  "    try {\n" +
  "      $fi = New-Object IO.FileInfo($f)\n" +
  "      if ($fi.Length -gt 262144) { continue }\n" +
  "      if ($total + $fi.Length -gt 12582912) { break }\n" +
  "      $total += $fi.Length\n" +
  "      $text = [IO.File]::ReadAllText($fi.FullName, [Text.Encoding]::UTF8)\n" +
  '      $text = $text.Replace([string][char]13, " ").Replace([string][char]10, " ")\n' +
  '      $out.WriteLine($fi.Name + "|" + $text)\n' +
  "    } catch { continue }\n" +
  "  }\n" +
  "  $out.Flush()\n" +
  "  $out.Close()\n" +
  "}\n";

// Writes the job's record through a temporary file and a rename, UTF-8 without BOM.
async function saveRecord(folder, job, processService) {
  const record = recordOf(job);
  if (!record) {
    throw new Error("the job has no provider or job id to record");
  }
  const safeFolder = download.checkFolder(folder);
  if (!processService || typeof processService.RunAsync !== "function") {
    throw new Error("the host has no Process service, so the media history cannot be saved");
  }
  const file = download.joinPath(download.joinPath(safeFolder, RECORD_DIR), recordFileName(record.provider, record.jobId));
  const output = await runPowerShell(
    processService,
    SAVE_SCRIPT,
    { NYX_RECORD_FILE: file, NYX_RECORD_JSON: JSON.stringify(record) },
    30,
  );
  if (!output || !(output.ok === true || output.code === 0)) {
    const detail = String((output && (output.stderr || output.error)) || "").trim().slice(0, 300);
    throw new Error("could not save the media history record" + (detail ? ": " + detail : ""));
  }
  return record;
}

// Parses the listing output of READ_SCRIPT: "fileName|json" per line. Also accepts a plain JSON array for
// callers that feed an answer directly.
function parseRecords(stdout) {
  const raw = typeof stdout === "string" ? stdout : "";
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const list = JSON.parse(trimmed);
      if (Array.isArray(list)) {
        return list.filter((item) => isPlainObject(item));
      }
    } catch (err) {
      // Fall through to the line format.
    }
  }
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    let text = line;
    const cut = text.indexOf("|");
    if (cut >= 0) {
      text = text.slice(cut + 1);
    } else if (!text.trim().startsWith("{")) {
      continue;
    }
    text = text.trim();
    if (text === "") {
      continue;
    }
    try {
      const value = JSON.parse(text);
      if (isPlainObject(value)) {
        out.push(value);
      }
    } catch (err) {
      // A malformed record is skipped, never fatal.
    }
  }
  return out;
}

// Reads every record in one PowerShell call. Files over 256 KB and bytes past 12 MB in total are skipped
// by the script; malformed JSON is skipped here.
async function readRecords(folder, processService) {
  const safeFolder = download.checkFolder(folder);
  if (!processService || typeof processService.RunAsync !== "function") {
    throw new Error("the host has no Process service, so the media history cannot be read");
  }
  const output = await runPowerShell(processService, READ_SCRIPT, { NYX_FOLDER: safeFolder }, 30);
  if (!output || !(output.ok === true || output.code === 0)) {
    const detail = String((output && (output.stderr || output.error)) || "").trim().slice(0, 300);
    throw new Error("could not read the media history records" + (detail ? ": " + detail : ""));
  }
  return parseRecords(String(output.stdout || ""));
}

module.exports = {
  recordOf,
  fromRecord,
  saveRecord,
  readRecords,
  parseRecords,
  recordFileName,
  safeFileName,
  encodedCommand,
  powershellArgs,
  runPowerShell,
  KINDS,
  RECORD_DIR,
  RECORD_VERSION,
  RECORD_MAX_FILE_BYTES,
  RECORD_MAX_TOTAL_BYTES,
  RETRY_PROMPT_MAX,
  SAVE_SCRIPT,
  READ_SCRIPT,
};
