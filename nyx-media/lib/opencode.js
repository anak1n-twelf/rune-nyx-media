"use strict";

// The OpenCode provider: media generation with the providers the user already connected in OpenCode.
//
// No key is stored or read here. Every call goes through the host's Server service
// (`ctx.GetService("Server").RequestAsync(method, path, body, options)` -> { ok, status, json, text, error };
// options.timeout is in seconds, 1..300). The server signs the request with the sign-ins it owns.
//
// The routes are experimental (read from the server's own docs):
// - GET  /api/model?types=image|video
// - POST /api/experimental/generate/image
// - POST /api/experimental/generate/video and GET /api/experimental/generate/video/{id}
// - GET  /api/experimental/blob/{blobID}/content (bytes, fetched through the CLI by init.js)
//
// One POST per approved generation, never retried: it costs money. An unclear outcome (timeout, 5xx, no
// answer) is marked unknownOutcome and says it may have been charged, as lib/generate.js does.

const PROVIDER = "opencode";
const MODEL_PATH = "/api/model?types=";
const IMAGE_PATH = "/api/experimental/generate/image";
const VIDEO_PATH = "/api/experimental/generate/video";
const BLOB_PATH = "/api/experimental/blob/";

const IMAGE_RESOLUTIONS = ["1K", "2K", "4K"];
const VIDEO_RESOLUTIONS = ["480p", "720p", "1080p", "4k"];
// What the dialog offers; the server takes any width:height, and "auto" follows the start image of a video.
const IMAGE_ASPECTS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"];
const VIDEO_ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"];
const ASPECT_PATTERN = /^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/;
const MAX_IMAGE_URLS = 4;

const LIST_TIMEOUT_S = 20;
const STATUS_TIMEOUT_S = 20;
const VIDEO_START_TIMEOUT_S = 90;
const IMAGE_TIMEOUT_S = 300;

// A video id or a blob id: no slash, no whitespace, not only dots. It also gates the CLI command line.
const ID_PATTERN = /^(?!\.+$)[A-Za-z0-9._-]{1,200}$/;
// A Nyx model id: "providerID/modelID", where modelID may itself carry slashes (openrouter/google/gemini-...).
const SEGMENT = "[A-Za-z0-9][A-Za-z0-9._:-]*";
const SEGMENT_PATTERN = new RegExp("^" + SEGMENT + "$");
const MODEL_PATTERN = new RegExp("^" + SEGMENT + "(?:/" + SEGMENT + ")*$");

// What the last list() answered, kept so the Settings page and the catalog do not ask again on every draw.
let lastModels = [];
let lastError = "";

function fail(message) {
  throw new Error(message);
}

function messageOf(err) {
  return err && err.message ? err.message : String(err);
}

function promptOf(prompt) {
  if (typeof prompt !== "string" || prompt.trim() === "") {
    fail("prompt must be a non-empty string");
  }
  return prompt.trim();
}

function optionsOf(options) {
  if (options === undefined || options === null) {
    return {};
  }
  if (typeof options !== "object" || Array.isArray(options)) {
    fail("options must be an object");
  }
  return options;
}

function allow(options, names, where) {
  for (const name of Object.keys(options)) {
    if (!names.includes(name)) {
      fail(`unknown option "${name}" for ${where}; allowed: ${names.length > 0 ? names.join(", ") : "none"}`);
    }
  }
}

function bool(name, value, where) {
  if (typeof value !== "boolean") {
    fail(`option ${name} must be a boolean for ${where} (got ${JSON.stringify(value)})`);
  }
}

// "providerID/modelID": split on the FIRST slash only, so "openrouter/google/gemini-3" is provider openrouter,
// model google/gemini-3.
function parseModelId(value) {
  if (typeof value !== "string" || value.trim() === "") {
    fail("model must be a non-empty string of the form providerID/modelID");
  }
  const text = value.trim();
  const slash = text.indexOf("/");
  if (slash <= 0 || slash === text.length - 1) {
    fail(`model must be "providerID/modelID" (for example "opencode/veo-3.1"); got ${JSON.stringify(value)}`);
  }
  const providerID = text.slice(0, slash);
  const modelID = text.slice(slash + 1);
  if (!SEGMENT_PATTERN.test(providerID) || !MODEL_PATTERN.test(modelID) || text.includes("..")) {
    fail(`model id ${JSON.stringify(value)} must be "providerID/modelID" with letters, digits, ".", "_", "-", ":" or "/"`);
  }
  return { providerID: providerID, modelID: modelID };
}

function nyxModelId(model) {
  return model.providerID + "/" + model.id;
}

function timeoutOf(value, fallback) {
  const seconds = typeof value === "number" && Number.isFinite(value) ? Math.ceil(value) : fallback;
  return Math.min(300, Math.max(1, seconds));
}

// Every request to the OpenCode server goes through here, once: one attempt, no retry.
async function send(server, method, path, body, options, fallbackTimeout) {
  if (!server || typeof server.RequestAsync !== "function") {
    throw new Error("the host has no Server service, so OpenCode cannot be reached");
  }
  const opts = options && typeof options === "object" ? options : {};
  const timeout = timeoutOf(opts.timeout, fallbackTimeout);
  const answer = await server.RequestAsync(method, path, body, { timeout: timeout });
  return answer && typeof answer === "object" ? answer : { ok: false, status: 0, error: "no answer" };
}

// The proposal's list: enabled image and video models, remembering the last answer.
function normalizeModel(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const providerID = typeof item.providerID === "string" ? item.providerID.trim() : "";
  if (id === "" || providerID === "") return null;
  const type = item.type === "video" ? "video" : item.type === "image" ? "image" : "";
  if (type === "") return null;
  if (item.enabled === false || item.enabled === 0) return null;
  if (!MODEL_PATTERN.test(id) || !SEGMENT_PATTERN.test(providerID) || id.includes("..") || providerID.includes("..")) {
    return null;
  }
  const capabilities = item.capabilities && typeof item.capabilities === "object" && !Array.isArray(item.capabilities)
    ? item.capabilities
    : {};
  const variants = Array.isArray(item.variants)
    ? item.variants
        .filter((v) => v && typeof v === "object" && typeof v.id === "string" && v.id.trim() !== "")
        .map((v) => ({ id: v.id.trim() }))
    : [];
  const out = {
    id: id,
    providerID: providerID,
    name: typeof item.name === "string" ? item.name : "",
    type: type,
    enabled: true,
    status: typeof item.status === "string" ? item.status : "",
    capabilities: capabilities,
    variants: variants,
  };
  if (item.cost !== undefined) out.cost = item.cost;
  return out;
}

function providerMessage(json, text) {
  const pick = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : "");
  if (json && typeof json === "object") {
    const err = json.error;
    if (err && typeof err === "object") {
      const one = pick(err.message) || pick(err.reason) || pick(err.type);
      if (one !== "") return one.slice(0, 240);
    }
    if (typeof err === "string" && err.trim() !== "") return err.trim().slice(0, 240);
    const data = json.data;
    if (data && typeof data === "object") {
      if (data.error && typeof data.error === "object") {
        const one = pick(data.error.message) || pick(data.error.reason);
        if (one !== "") return one.slice(0, 240);
      }
      const one = pick(data.error) || pick(data.reason) || pick(data.message);
      if (one !== "") return one.slice(0, 240);
    }
    const top = pick(json.message) || pick(json.reason);
    if (top !== "") return top.slice(0, 240);
  }
  const raw = typeof text === "string" ? text.trim().replace(/\s+/g, " ") : "";
  return raw.slice(0, 200);
}

// Short, plain messages for an HTTP refusal. 401, 404 and 422 have the wording the task fixes.
function failureMessage(status, json, text) {
  const detail = providerMessage(json, text);
  const suffix = detail ? " (" + detail + ")" : "";
  if (status === 401) {
    return "not signed in: connect it in OpenCode's Settings > Providers" + suffix;
  }
  if (status === 404) {
    return "this OpenCode has no such route or model" + suffix;
  }
  if (status === 422) {
    return "refused by the provider" + (detail ? ": " + detail : "");
  }
  if (status === 400) {
    return "OpenCode refused the request (HTTP 400)" + (detail ? ": " + detail : "");
  }
  if (status === 403) {
    return "OpenCode refused the request (HTTP 403)" + (detail ? ": " + detail : "");
  }
  if (status === 429) {
    return "OpenCode is rate limited (HTTP 429)" + (detail ? ": " + detail : "");
  }
  return `OpenCode answered HTTP ${status}` + (detail ? ": " + detail : "");
}

// An unclear outcome: the request may have reached the provider and been charged.
function chargedError(detail) {
  const generate = require("./generate");
  return generate.unknownOutcome(detail + "; it may have been charged. " + generate.MAY_BE_CHARGED);
}

// One free GET list; two GETs (image and video) because the server filters by one type at a time.
async function list(server, options) {
  const seen = new Set();
  const models = [];
  try {
    for (const type of ["image", "video"]) {
      const res = await send(server, "GET", MODEL_PATH + type, undefined, options, LIST_TIMEOUT_S);
      if (res.error) {
        lastError = "no answer from OpenCode: " + res.error;
        return { ok: false, status: 0, error: lastError, models: lastModels.slice() };
      }
      if (!res.ok) {
        lastError = failureMessage(res.status, res.json, res.text);
        return { ok: false, status: res.status, error: lastError, models: lastModels.slice() };
      }
      const data = res.json && Array.isArray(res.json.data) ? res.json.data : null;
      if (!data) {
        lastError = "the OpenCode model list answered with a body that could not be read";
        return { ok: false, status: res.status, error: lastError, models: lastModels.slice() };
      }
      for (const item of data) {
        const model = normalizeModel(item);
        if (!model || (model.type !== type && model.type !== "image" && model.type !== "video")) continue;
        const key = nyxModelId(model);
        if (seen.has(key)) continue;
        seen.add(key);
        models.push(model);
      }
    }
    lastModels = models;
    lastError = "";
    return { ok: true, models: lastModels.slice() };
  } catch (err) {
    lastError = messageOf(err);
    return { ok: false, status: 0, error: lastError, models: lastModels.slice() };
  }
}

function refresh(server, options) {
  return list(server, options);
}

function models() {
  return lastModels.slice();
}

function rememberError() {
  return lastError;
}

// Keeps a list handed in from outside (tests, or a remembered answer): same shape as list().
function remember(list) {
  lastModels = [];
  for (const item of Array.isArray(list) ? list : []) {
    const model = normalizeModel(item);
    if (model) lastModels.push(model);
  }
  return lastModels.slice();
}

function isBase64(value) {
  return typeof value === "string" && value.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

// Reference images for the server body: [{ data: base64, mime, name? }].
function imageList(name, value, where, max) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    fail(`option ${name} must be an array of 1 to ${max} images ({ data, mime }) for ${where}`);
  }
  return value.map((item, i) => {
    // A public HTTPS URL or a local image path passes validation; init.js reads it into base64 before sending.
    if (typeof item === "string") {
      const text = item.trim();
      if (/^https:\/\/[^\s]+$/i.test(text) || (/^[A-Za-z0-9_./:\\ -]+\.(?:png|jpe?g|webp|gif)$/i.test(text) && /[\\/]/.test(text))) {
        return text;
      }
      fail(`option ${name} item ${i + 1} must be { data: base64, mime }, a public HTTPS URL or a local image path for ${where}`);
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fail(`option ${name} item ${i + 1} must be { data: base64, mime } for ${where}`);
    }
    if (!isBase64(item.data)) {
      fail(`option ${name} item ${i + 1} needs base64 data for ${where}`);
    }
    if (typeof item.mime !== "string" || !/^[a-z]+\/[a-z0-9.+-]+$/i.test(item.mime)) {
      fail(`option ${name} item ${i + 1} needs a mime type such as image/png for ${where}`);
    }
    const out = { data: item.data, mime: item.mime };
    if (typeof item.name === "string" && item.name.trim() !== "") out.name = item.name.trim().slice(0, 120);
    return out;
  });
}

// The POST body for /api/experimental/generate/image.
function buildImageRequest(input) {
  if (!input || typeof input !== "object") {
    fail("input must be an object with model, prompt and options");
  }
  const model = parseModelId(input.model);
  const prompt = promptOf(input.prompt);
  const options = optionsOf(input.options);
  const where = "opencode image " + input.model;
  allow(options, ["aspect_ratio", "resolution", "image_urls"], where);
  const body = { model: { id: model.modelID, providerID: model.providerID }, prompt: prompt, n: 1 };
  if (options.aspect_ratio !== undefined) {
    if (typeof options.aspect_ratio !== "string" || !ASPECT_PATTERN.test(options.aspect_ratio.trim())) {
      fail(`option aspect_ratio must be a ratio such as "16:9" for ${where}`);
    }
    body.aspect = options.aspect_ratio.trim();
  }
  if (options.resolution !== undefined) {
    const raw = typeof options.resolution === "string" ? options.resolution.trim().toUpperCase() : "";
    if (!IMAGE_RESOLUTIONS.includes(raw)) {
      fail(`option resolution must be one of ${IMAGE_RESOLUTIONS.join(", ")} for ${where} (got ${JSON.stringify(options.resolution)})`);
    }
    body.resolution = raw;
  }
  if (options.image_urls !== undefined) {
    body.images = imageList("image_urls", options.image_urls, where, MAX_IMAGE_URLS);
  }
  return { method: "POST", path: IMAGE_PATH, body: body };
}

// The POST body for /api/experimental/generate/video. first_frame_image and last_frame_image pin the first and the
// last frame; image_urls guide the subject or the style.
function buildVideoRequest(input) {
  if (!input || typeof input !== "object") {
    fail("input must be an object with model, prompt and options");
  }
  const model = parseModelId(input.model);
  const prompt = promptOf(input.prompt);
  const options = optionsOf(input.options);
  const where = "opencode video " + input.model;
  allow(options, ["aspect_ratio", "resolution", "duration", "sound", "first_frame_image", "last_frame_image", "image_urls"], where);
  const body = { model: { id: model.modelID, providerID: model.providerID }, prompt: prompt };
  if (options.aspect_ratio !== undefined) {
    const raw = typeof options.aspect_ratio === "string" ? options.aspect_ratio.trim() : "";
    if (raw !== "auto" && !ASPECT_PATTERN.test(raw)) {
      fail(`option aspect_ratio must be a ratio such as "16:9", or "auto", for ${where} (got ${JSON.stringify(options.aspect_ratio)})`);
    }
    body.aspect = raw;
  }
  if (options.resolution !== undefined) {
    const raw = typeof options.resolution === "string" ? options.resolution.trim().toLowerCase() : "";
    if (!VIDEO_RESOLUTIONS.includes(raw)) {
      fail(`option resolution must be one of ${VIDEO_RESOLUTIONS.join(", ")} for ${where} (got ${JSON.stringify(options.resolution)})`);
    }
    body.resolution = raw;
  }
  if (options.duration !== undefined) {
    if (typeof options.duration !== "number" || !Number.isInteger(options.duration) || options.duration < 1 || options.duration > 300) {
      fail(`option duration must be an integer from 1 to 300 for ${where} (got ${JSON.stringify(options.duration)})`);
    }
    body.duration = options.duration;
  }
  if (options.sound !== undefined) {
    bool("sound", options.sound, where);
    body.sound = options.sound;
  }
  if (options.first_frame_image !== undefined) {
    body.start = imageList("first_frame_image", [options.first_frame_image], where, 1)[0];
  }
  if (options.last_frame_image !== undefined) {
    if (body.start === undefined) fail(`option last_frame_image needs first_frame_image for ${where}`);
    body.end = imageList("last_frame_image", [options.last_frame_image], where, 1)[0];
  }
  if (options.image_urls !== undefined) {
    body.references = imageList("image_urls", options.image_urls, where, MAX_IMAGE_URLS);
  }
  return { method: "POST", path: VIDEO_PATH, body: body };
}

function mimeExt(mime) {
  const clean = String(mime || "").toLowerCase();
  if (clean.includes("jpeg") || clean.includes("jpg")) return "jpg";
  if (clean.includes("webp")) return "webp";
  if (clean.includes("gif")) return "gif";
  if (clean.includes("png")) return "png";
  if (clean.includes("webm")) return "webm";
  if (clean.includes("quicktime")) return "mov";
  if (clean.includes("mp4") || clean.includes("video/")) return "mp4";
  return "png";
}

// One POST for one approved image generation. Never retried.
async function runImage(server, input, options) {
  const args = input && typeof input === "object" ? input : {};
  if (args.confirmSpend !== true) {
    fail("confirmSpend must be the boolean true: OpenCode image generation may be charged. Nothing was sent.");
  }
  const request = buildImageRequest(args);
  const res = await send(server, "POST", request.path, request.body, options, IMAGE_TIMEOUT_S);
  if (res.error) {
    throw chargedError("no answer from OpenCode: " + res.error);
  }
  if (res.status >= 500) {
    const detail = providerMessage(res.json, res.text);
    throw chargedError(`OpenCode image generation failed with HTTP ${res.status}` + (detail ? " (" + detail + ")" : ""));
  }
  if (!res.ok) {
    throw new Error(failureMessage(res.status, res.json, res.text) + "; nothing was retried");
  }
  const data = res.json && res.json.data && typeof res.json.data === "object" ? res.json.data : null;
  const images = data && Array.isArray(data.images) ? data.images : [];
  const b64Images = [];
  let ext = "";
  for (const item of images) {
    if (item && typeof item === "object" && typeof item.data === "string" && item.data.length > 0) {
      b64Images.push(item.data);
      if (ext === "") ext = mimeExt(item.mime);
    }
  }
  if (b64Images.length === 0) {
    throw chargedError("OpenCode answered HTTP " + res.status + " but its body carried no image");
  }
  const out = {
    provider: PROVIDER,
    model: args.model,
    // Unique across restarts: the id names the saved job and its files.
    jobId: "image-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1679616).toString(36),
    status: "completed",
    sync: true,
    artifacts: [],
    b64Images: b64Images,
    ext: ext || "png",
    note: b64Images.length + " image(s) came inside the answer",
  };
  if (Array.isArray(data.warnings) && data.warnings.length > 0) {
    out.warnings = data.warnings.filter((one) => typeof one === "string").slice(0, 10);
  }
  return out;
}

// One POST for one approved video generation. Never retried. Answers { provider, model, jobId, status, note }.
async function startVideo(server, input, options) {
  const args = input && typeof input === "object" ? input : {};
  if (args.confirmSpend !== true) {
    fail("confirmSpend must be the boolean true: OpenCode video generation may be charged. Nothing was sent.");
  }
  const request = buildVideoRequest(args);
  const res = await send(server, "POST", request.path, request.body, options, VIDEO_START_TIMEOUT_S);
  if (res.error) {
    throw chargedError("no answer from OpenCode: " + res.error);
  }
  if (res.status >= 500) {
    const detail = providerMessage(res.json, res.text);
    throw chargedError(`OpenCode video start failed with HTTP ${res.status}` + (detail ? " (" + detail + ")" : ""));
  }
  if (!res.ok) {
    throw new Error(failureMessage(res.status, res.json, res.text) + "; nothing was retried");
  }
  const data = res.json && res.json.data && typeof res.json.data === "object" ? res.json.data : null;
  const id = data && typeof data.id === "string" ? data.id.trim() : "";
  if (id === "" || !ID_PATTERN.test(id)) {
    throw chargedError("OpenCode answered HTTP " + res.status + " with no usable video id");
  }
  return {
    provider: PROVIDER,
    model: args.model,
    jobId: id,
    status: "queued",
    note:
      "job created at OpenCode; this call may already have spent provider credit. Check it with" +
      " nyx_media_job_status in short calls; no file is downloaded here.",
  };
}

const NOTE_PROCESSING = "still running at OpenCode; call again in a short interval";
const NOTE_FAILED = "OpenCode reported a failure; nothing was downloaded";

// One GET of a video job: running -> processing, completed -> completed with blobs, error -> failed.
async function videoStatus(server, jobId, options) {
  const id = typeof jobId === "string" ? jobId.trim() : "";
  if (id === "") {
    fail("jobId must be a non-empty string");
  }
  if (!ID_PATTERN.test(id)) {
    fail(`jobId must match [A-Za-z0-9._-], be 1 to 200 characters and not only dots; got ${JSON.stringify(jobId)}`);
  }
  const res = await send(server, "GET", VIDEO_PATH + "/" + encodeURIComponent(id), undefined, options, STATUS_TIMEOUT_S);
  if (res.error) {
    throw new Error("no answer from OpenCode: " + res.error);
  }
  if (!res.ok) {
    throw new Error(failureMessage(res.status, res.json, res.text));
  }
  const data = res.json && res.json.data && typeof res.json.data === "object" ? res.json.data : null;
  if (!data) {
    throw new Error("the OpenCode job lookup answered with a body that could not be read");
  }
  const raw = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
  if (raw === "completed" || raw === "complete" || raw === "succeeded" || raw === "success" || raw === "done") {
    const blobs = [];
    for (const item of Array.isArray(data.blobs) ? data.blobs : []) {
      if (!item || typeof item !== "object") continue;
      const blobId = typeof item.id === "string" ? item.id.trim() : "";
      if (!ID_PATTERN.test(blobId)) continue;
      const bytes = typeof item.bytes === "number" && Number.isFinite(item.bytes) && item.bytes >= 0 ? item.bytes : 0;
      blobs.push({
        id: blobId,
        mime: typeof item.mime === "string" ? item.mime : "video/mp4",
        bytes: bytes,
      });
    }
    if (blobs.length === 0) {
      // Some servers may carry the bytes elsewhere; without a blob id there is nothing to save.
      throw new Error("the OpenCode job completed with no usable blob");
    }
    return {
      provider: PROVIDER,
      jobId: id,
      status: "completed",
      artifacts: [],
      blobs: blobs,
      note: `completed: ${blobs.length} file(s) ready; fetching them from OpenCode`,
    };
  }
  if (raw === "error" || raw === "failed" || raw === "failure" || raw === "cancelled" || raw === "canceled") {
    const reason =
      (typeof data.reason === "string" && data.reason.trim()) ||
      (typeof data.error === "string" && data.error.trim()) ||
      (data.error && typeof data.error === "object" && typeof data.error.message === "string" && data.error.message.trim()) ||
      "";
    return {
      provider: PROVIDER,
      jobId: id,
      status: "failed",
      providerStatus: raw,
      note: reason ? String(reason).slice(0, 300) : NOTE_FAILED,
    };
  }
  return {
    provider: PROVIDER,
    jobId: id,
    status: "processing",
    providerStatus: raw || "running",
    note: NOTE_PROCESSING,
  };
}

// Finds the newest opencode-cli.exe, writes the blob's bytes with Start-Process -RedirectStandardOutput (a
// PowerShell pipeline would corrupt binary data), and renames the temporary file only when its size equals the
// blob's byte count. The blob id, paths and expected size travel in environment variables: the script is constant.
const BLOB_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "try {",
  "if ($env:NYX_BLOB -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$') { Write-Output 'NYX_ERR:invalid blob id'; exit 2 }",
  "$roots = @((Join-Path $env:APPDATA 'rune-opencode\\cli\\*'), (Join-Path $env:LOCALAPPDATA 'Programs\\OpenCode Rune'))",
  "$found = @()",
  "foreach ($r in $roots) { if (Test-Path -Path $r) { $found += @(Get-ChildItem -Path $r -Recurse -Filter 'opencode-cli.exe' -File -ErrorAction SilentlyContinue) } }",
  "$cli = $found | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1",
  "if (-not $cli) { Write-Output 'NYX_ERR:opencode-cli.exe was not found'; exit 3 }",
  "$dest = $env:NYX_FILE",
  "$temp = $dest + '.part'",
  "[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null",
  "if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force }",
  "$p = Start-Process -FilePath $cli.FullName -ArgumentList @('api', 'GET', ('/api/experimental/blob/' + $env:NYX_BLOB + '/content')) -RedirectStandardOutput $temp -NoNewWindow -Wait -PassThru",
  "if ($p.ExitCode -ne 0) { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue; Write-Output ('NYX_ERR:OpenCode refused the file (exit ' + $p.ExitCode + ')'); exit 7 }",
  "if (-not (Test-Path -LiteralPath $temp)) { Write-Output 'NYX_ERR:the CLI wrote no file'; exit 4 }",
  "$size = (Get-Item -LiteralPath $temp).Length",
  "$want = [int64]$env:NYX_BYTES",
  "if ($want -gt 0 -and $size -ne $want) { Remove-Item -LiteralPath $temp -Force; Write-Output ('NYX_ERR:size mismatch (' + $size + ' of ' + $want + ' bytes)'); exit 5 }",
  "if ($size -le 0) { Remove-Item -LiteralPath $temp -Force; Write-Output 'NYX_ERR:the CLI returned no bytes'; exit 6 }",
  "Move-Item -LiteralPath $temp -Destination $dest -Force",
  "Write-Output ('NYX_SAVED:' + $dest)",
  "} catch { Write-Output ('NYX_ERR:' + $_.Exception.Message); exit 1 }",
].join("; ");

const SAVED_PREFIX = "NYX_SAVED:";
const ERR_PREFIX = "NYX_ERR:";

function parseSaved(stdout) {
  for (const raw of String(stdout || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(SAVED_PREFIX)) {
      const path = line.slice(SAVED_PREFIX.length).trim();
      if (path !== "") return path;
    }
  }
  return "";
}

function parseErr(stdout) {
  for (const raw of String(stdout || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(ERR_PREFIX)) {
      return line.slice(ERR_PREFIX.length).trim();
    }
  }
  return "";
}

// Fetches one blob's bytes through the OpenCode CLI into destPath, via the host Process service.
async function downloadBlob(processService, blob, destPath, options) {
  if (!processService || typeof processService.RunAsync !== "function") {
    throw new Error("the host has no Process service, so OpenCode video bytes cannot be saved");
  }
  if (!blob || typeof blob !== "object") {
    throw new Error("invalid blob");
  }
  const blobId = typeof blob.id === "string" ? blob.id.trim() : "";
  if (!ID_PATTERN.test(blobId)) {
    throw new Error(`invalid blob id ${JSON.stringify(blob.id)}`);
  }
  if (typeof destPath !== "string" || destPath.trim() === "" || /[\r\n]/.test(destPath)) {
    throw new Error("invalid output file path");
  }
  const wanted = typeof blob.bytes === "number" && Number.isFinite(blob.bytes) && blob.bytes > 0 ? Math.floor(blob.bytes) : 0;
  const opts = options && typeof options === "object" ? options : {};
  const res = await processService.RunAsync({
    program: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", BLOB_SCRIPT],
    env: { NYX_BLOB: blobId, NYX_FILE: destPath, NYX_BYTES: String(wanted) },
    timeout: typeof opts.timeout === "number" ? opts.timeout : 300,
  });
  const saved = parseSaved(res && res.stdout);
  if (saved !== "" && (!res || res.ok === true || res.code === 0)) {
    return saved;
  }
  const detail = parseErr(res && res.stdout) || String((res && (res.stderr || res.error || res.stdout)) || "").trim().replace(/\s+/g, " ");
  throw new Error("could not fetch the OpenCode video" + (detail ? ": " + detail.slice(0, 240) : ""));
}

module.exports = {
  PROVIDER,
  MODEL_PATH,
  IMAGE_PATH,
  VIDEO_PATH,
  BLOB_PATH,
  IMAGE_RESOLUTIONS,
  VIDEO_RESOLUTIONS,
  IMAGE_ASPECTS,
  VIDEO_ASPECTS,
  MAX_IMAGE_URLS,
  ID_PATTERN,
  BLOB_SCRIPT,
  parseModelId,
  nyxModelId,
  normalizeModel,
  failureMessage,
  list,
  refresh,
  models,
  rememberError,
  remember,
  buildImageRequest,
  buildVideoRequest,
  runImage,
  startVideo,
  videoStatus,
  downloadBlob,
  parseSaved,
  parseErr,
  SAVED_PREFIX,
  ERR_PREFIX,
};
