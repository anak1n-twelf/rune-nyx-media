"use strict";

// Artifact downloads for nyx-media: the generated files land in a folder on this machine.
//
// Why a process and not the Http service: Rune's HttpResponse carries the body as text only, so a PNG, an MP4 or
// an MP3 would be corrupted. curl.exe (shipped with Windows 10 and later) writes the bytes straight to disk.
//
// Why ECH: some networks cut the TLS handshake to reAPI's artifact CDN (file.deepytb.com) by the server name it
// sends in the clear (SNI). Verified on 2026-12-04: the same Cloudflare IP answers 200 with another SNI and is cut
// with this one; schannel, OpenSSL, LibreSSL, HTTP/3 and Chrome all fail, and only a client that hides the name
// with TLS Encrypted Client Hello gets through (Firefox). Neither curl nor Node nor Rune's Http service speak ECH,
// so the plugin ships its own small client, nyx-fetch (tools/nyx-fetch, Rust + rustls): it reads the site's ECH
// config from its HTTPS DNS record and connects with ECH, verifying the certificate against the Windows trust
// store. Verified the same day: the 1.2 MB test image came down in 1.6 s with ECH accepted, and was cut without it.
//
// Order of attempts for each file:
//   1. nyx-fetch (ECH), when it is installed; it falls back to plain TLS by itself for sites with no ECH record.
//   2. curl.exe, when nyx-fetch is not installed, or when nyx-fetch was cut and a download proxy is set. The proxy
//      (an http forward proxy the user sets in Settings) is used ONLY for the hosts in PROXY_HOSTS.
// No Authorization, cookie or other credential is sent with a download: each client gets the URL and nothing else.
//
// Secrets (the proxy, which may hold a password) reach curl on stdin as a config file: a command line is
// readable by every other program of the same user.
//
// Every download is bounded by a time budget, because the host cuts a tool call at 30 to 45 s.

const PROXY_HOSTS = ["file.deepytb.com"];

const EXTENSIONS = [
  ".png", ".jpg", ".jpeg", ".webp", ".gif",
  ".mp4", ".mov", ".webm",
  ".mp3", ".wav", ".m4a", ".flac", ".ogg", ".opus",
];

// System32 first, so a debug or third-party curl earlier on PATH is not picked by accident.
const CURL_PROGRAMS = ["C:\\Windows\\System32\\curl.exe", "curl.exe"];

const NAME_PATTERN = /[^A-Za-z0-9._-]+/g;

// Where tools/install.ps1 puts nyx-fetch: %LOCALAPPDATA%\Programs\nyx-media. Rune gives a plugin neither its own
// folder nor the environment, so the per-user folder is derived from the Downloads folder the App service reports
// (C:\Users\<name>\...). The bare name, found on PATH, comes second.
const ECH_PROGRAM = "nyx-fetch.exe";

function echPrograms(downloadsDir) {
  const list = [];
  const m = /^([A-Za-z]:\\Users\\[^\\/]+)(?:[\\/]|$)/i.exec(typeof downloadsDir === "string" ? downloadsDir : "");
  if (m) {
    list.push(m[1] + "\\AppData\\Local\\Programs\\nyx-media\\" + ECH_PROGRAM);
  }
  list.push(ECH_PROGRAM);
  return list;
}

function parseUrl(url) {
  if (typeof url !== "string") {
    return null;
  }
  const m = /^https:\/\/([A-Za-z0-9.-]+)(?::(\d{1,5}))?(\/[^?#\s]*)?(\?[^#\s]*)?$/i.exec(url.trim());
  if (!m) {
    return null;
  }
  return { host: m[1].toLowerCase(), port: m[2] || "", path: m[3] || "/" };
}

function extensionOf(path) {
  const m = /(\.[A-Za-z0-9]{2,5})$/.exec(path || "");
  const ext = m ? m[1].toLowerCase() : "";
  return EXTENSIONS.includes(ext) ? ext : ".bin";
}

// The extension of a downloaded file's content type, when it is one of the known media extensions; else "".
const MIME_EXTENSIONS = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/mp4": ".m4a",
  "audio/m4a": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/flac": ".flac",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
};

function extensionOfContentType(contentType) {
  const base = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (base === "") {
    return "";
  }
  if (Object.prototype.hasOwnProperty.call(MIME_EXTENSIONS, base)) {
    return MIME_EXTENSIONS[base];
  }
  if (base.startsWith("audio/")) {
    const sub = base.slice(6);
    if (sub.includes("mpeg") || sub.includes("mp3")) return ".mp3";
    if (sub.includes("wav")) return ".wav";
    if (sub.includes("ogg")) return ".ogg";
    if (sub.includes("flac")) return ".flac";
    if (sub.includes("mp4") || sub.includes("m4a")) return ".m4a";
  }
  return "";
}

// Renames a saved file after its content type revealed the real extension. The paths travel in environment
// variables; the script is constant.
const RENAME_SCRIPT =
  "$ErrorActionPreference = 'Stop'; " +
  "if (Test-Path -LiteralPath $env:NYX_FROM) { Move-Item -LiteralPath $env:NYX_FROM -Destination $env:NYX_TO -Force }";

async function renameFile(processService, from, to) {
  const output = await processService.RunAsync({
    program: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", RENAME_SCRIPT],
    env: { NYX_FROM: from, NYX_TO: to },
    timeout: 30,
  });
  return Boolean(output && (output.ok === true || output.code === 0));
}

function safePart(text, fallback) {
  const clean = String(text || "").replace(NAME_PATTERN, "_").replace(/^[._]+|[._]+$/g, "");
  if (clean === "") return fallback;
  if (clean.length <= 80) return clean;
  // Two long names with the same start must not become the same file.
  let hash = 0x811c9dc5;
  for (let i = 0; i < clean.length; i += 1) hash = Math.imul(hash ^ clean.charCodeAt(i), 0x01000193) >>> 0;
  return clean.slice(0, 71) + "-" + hash.toString(16).padStart(8, "0");
}

// An absolute Windows or POSIX folder, with no ".." segment. Returned without a trailing separator.
function checkFolder(folder) {
  if (typeof folder !== "string" || folder.trim() === "") {
    throw new Error("the download folder is empty; set one in Settings › Nyx Studio");
  }
  const value = folder.trim();
  const absolute = /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("/") || value.startsWith("\\\\");
  if (!absolute) {
    throw new Error(`the download folder must be an absolute path; got ${JSON.stringify(value)}`);
  }
  if (value.split(/[\\/]+/).includes("..")) {
    throw new Error("the download folder must not contain '..'");
  }
  // A drive or file-system root is refused: deleting is confined to this folder, so it must be a real folder.
  if (/^[A-Za-z]:[\\/]*$/.test(value) || /^[\\/]+$/.test(value)) {
    throw new Error(`the download folder must not be a drive root; got ${JSON.stringify(value)}`);
  }
  return value.replace(/[\\/]+$/, "") || value;
}

// http://host:port or https://host:port, optionally with user:password@. Nothing after the port.
function checkProxy(proxy) {
  if (proxy === undefined || proxy === null || (typeof proxy === "string" && proxy.trim() === "")) {
    return "";
  }
  const value = String(proxy).trim();
  if (!/^https?:\/\/(?:[^\s@/]+@)?[A-Za-z0-9.-]+(?::\d{1,5})?\/?$/i.test(value)) {
    throw new Error("the download proxy must look like http://host:port (an http forward proxy)");
  }
  return value.replace(/\/$/, "");
}

function joinPath(folder, name) {
  // Keep the separator the folder already uses; a bare drive letter gets the Windows one.
  const sep = folder.includes("\\") ? "\\" : folder.includes("/") ? "/" : "\\";
  return folder + sep + name;
}

function usesProxy(host, proxy) {
  return proxy !== "" && PROXY_HOSTS.includes(host);
}

// Plain words for the failures that matter, never the proxy's credentials.
function explain(output, host, viaProxy) {
  const text = ((output.stderr || "") + " " + (output.error || "")).trim();
  if (output.timedOut) {
    return "the download ran out of time; call nyx_media_download again to retry this file";
  }
  if (viaProxy && (output.code === 5 || output.code === 7 || /proxy/i.test(text))) {
    return "the download proxy did not answer; check the proxy in Settings › Nyx Studio";
  }
  if (
    output.code === 35 ||
    /SEC_E_INVALID_TOKEN|schannel|wrong version number|SSL_ERROR|handshake/i.test(text)
  ) {
    if (PROXY_HOSTS.includes(host) && !viaProxy) {
      return (
        `this network cuts the TLS connection to ${host} (it filters that server name), and nyx-fetch, the` +
        " plugin's Encrypted Client Hello downloader, is not installed. Run tools\\install.ps1 from the nyx-media" +
        " tools folder (zip, clone or installed package), or copy nyx-fetch.exe from the release into" +
        " %LOCALAPPDATA%\\Programs\\nyx-media\\, or set a download proxy in Settings › Nyx Studio"
      );
    }
    return `the TLS connection to ${host} failed (curl exit ${output.code})`;
  }
  if (output.code === 22) {
    return "the file server refused the download (HTTP error); the link may have expired";
  }
  if (output.code === 6) {
    return `the name ${host} could not be resolved`;
  }
  return `curl exit ${output.code === undefined || output.code === null ? "?" : output.code}`;
}

function notStarted(output) {
  return !output || (output.error && (output.code === undefined || output.code === null));
}

// Runs the first program of the list that starts. Returns the host's ProcessOutput plus `started`.
async function runFirst(processService, programs, args, timeoutSec, stdin) {
  let last = null;
  for (const program of programs) {
    const spec = { program: program, args: args, timeout: timeoutSec + 3 };
    if (stdin) {
      spec.stdin = stdin;
    }
    const output = await processService.RunAsync(spec);
    last = output || { ok: false, error: "no output" };
    // A program that could not start has `error` and no exit code: try the next one.
    if (!notStarted(last)) {
      return Object.assign({ started: true, program: program }, last);
    }
  }
  return Object.assign({ started: false }, last || { ok: false, error: "no program" });
}

// nyx-fetch's own messages are plain and carry no credential; keep its last line, without the prefix.
function echMessage(output, host) {
  const line = String(output.stderr || "").trim().split(/\r?\n/).pop() || "";
  const said = line.replace(/^nyx-fetch:\s*/, "").slice(0, 300);
  if (output.timedOut || output.code === 28) {
    return "the download ran out of time; call nyx_media_download again to retry this file";
  }
  if (output.code === 35 && PROXY_HOSTS.includes(host)) {
    return (
      `this network cut the TLS connection to ${host} even with Encrypted Client Hello` +
      (said ? ` (${said})` : "") +
      ". Set a download proxy in Settings › Nyx Studio"
    );
  }
  if (output.code === 60) {
    return `the certificate of ${host} is not trusted by this computer` + (said ? ` (${said})` : "");
  }
  if (output.code === 22) {
    return said ? `the file server refused the download: ${said}` : "the file server refused the download";
  }
  return said || `nyx-fetch exit ${output.code === undefined || output.code === null ? "?" : output.code}`;
}

// One file with nyx-fetch. Returns null when no nyx-fetch could start, so the caller uses curl instead.
async function downloadEch(processService, job, parsed) {
  const args = ["--max-time", String(Math.max(1, Math.floor(job.timeoutSec))), "-o", job.target, job.url];
  const output = await runFirst(processService, job.echPrograms, args, job.timeoutSec);
  if (!output.started) {
    return null;
  }
  const file = { url: job.url, path: job.target, via: "ech", viaProxy: false };
  if (output.ok) {
    const parts = String(output.stdout || "").trim().split(/\s+/);
    file.ok = true;
    file.httpStatus = Number(parts[0]) || 0;
    file.bytes = Number(parts[1]) || 0;
    if (parts[2] && parts[2] !== "-") {
      file.contentType = parts[2];
    }
    file.ech = parts[3] === "accepted";
    if (file.bytes === 0) {
      file.ok = false;
      file.error = "the server answered with an empty file";
    }
    return file;
  }
  file.ok = false;
  file.code = output.code;
  file.error = echMessage(output, parsed.host);
  return file;
}

// One file. job: { url, target, proxy, timeoutSec, echPrograms, now }.
async function downloadOne(processService, job) {
  const parsed = parseUrl(job.url);
  const now = typeof job.now === "function" ? job.now : () => Date.now();
  const started = now();
  let echFile = null;
  if (Array.isArray(job.echPrograms) && job.echPrograms.length > 0) {
    echFile = await downloadEch(processService, job, parsed);
    // Use curl only when nyx-fetch is missing, or when it was cut and the proxy can take this host.
    const proxyCanHelp = echFile && !echFile.ok && echFile.code === 35 && usesProxy(parsed.host, job.proxy);
    if (echFile && !proxyCanHelp) {
      delete echFile.code;
      return echFile;
    }
    const left = Math.floor(job.timeoutSec - (now() - started) / 1000);
    if (echFile && left < 3) {
      delete echFile.code;
      return echFile;
    }
    job = Object.assign({}, job, { timeoutSec: echFile ? left : job.timeoutSec });
  }
  const file = await downloadCurl(processService, job, parsed);
  if (echFile) {
    file.echError = echFile.error;
  }
  return file;
}

// The largest file saved (2 GiB); nyx-fetch has the same limit, so a runaway answer cannot fill the disk.
const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;

// One `name = "value"` line of a curl config file.
function configLine(name, value) {
  return name + ' = "' + String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"\n';
}

async function downloadCurl(processService, job, parsed) {
  const viaProxy = usesProxy(parsed.host, job.proxy);
  // -q first: without it curl also reads the user's .curlrc, which could add options to this download.
  const args = [
    "-q",
    "-sS",
    "-L",
    "--fail",
    "--proto", "=https",
    "--proto-redir", "=https",
    "--create-dirs",
    "--remove-on-error",
    "--max-time", String(Math.max(1, Math.floor(job.timeoutSec))),
    "--max-filesize", String(MAX_FILE_BYTES),
    "-o", job.target,
    "-w", "%{http_code} %{size_download} %{content_type}",
  ];
  if (viaProxy) {
    args.push("--config", "-");
  }
  args.push(job.url);

  const stdin = viaProxy ? configLine("proxy", job.proxy) : "";
  const output = await runFirst(processService, CURL_PROGRAMS, args, job.timeoutSec, stdin);
  const file = { url: job.url, path: job.target, via: viaProxy ? "proxy" : "curl", viaProxy: viaProxy };
  if (output && output.ok) {
    const parts = String(output.stdout || "").trim().split(/\s+/);
    file.ok = true;
    file.httpStatus = Number(parts[0]) || 0;
    file.bytes = Number(parts[1]) || 0;
    if (parts[2]) {
      file.contentType = parts[2];
    }
    if (file.bytes === 0) {
      file.ok = false;
      file.error = "the server answered with an empty file";
    }
    return file;
  }
  file.ok = false;
  file.error = explain(output || {}, parsed.host, viaProxy);
  return file;
}

// input: { urls, folder, proxy, prefix, budgetSec, now, only?, defaultExt? }
// only: positions in urls to save (a retry of the missing ones keeps the names of the first attempt).
// defaultExt: used when the URL's path names no known media type.
// deps: { process } — the host Process service.
// Downloads the URLs one after the other until the budget runs out; the rest are reported as pending.
async function downloadAll(input, deps) {
  const processService = deps && deps.process;
  if (!processService || typeof processService.RunAsync !== "function") {
    throw new Error("the host has no Process service, so files cannot be saved; the URLs are still valid");
  }
  const folder = checkFolder(input.folder);
  const proxy = checkProxy(input.proxy);
  const urls = Array.isArray(input.urls) ? input.urls.filter((u) => parseUrl(u)) : [];
  const now = typeof input.now === "function" ? input.now : () => Date.now();
  const budgetMs = Math.max(1, Number(input.budgetSec) || 20) * 1000;
  const started = now();
  const prefix = safePart(input.prefix, "nyx-" + started);

  const only = Array.isArray(input.only) ? input.only : null;
  const wanted = only ? urls.filter((url, i) => only.includes(i)).length : urls.length;
  const defaultExt = EXTENSIONS.includes(input.defaultExt) ? input.defaultExt : "";

  const files = [];
  const pending = [];
  for (let i = 0; i < urls.length; i++) {
    if (only && !only.includes(i)) {
      continue;
    }
    const left = Math.floor((budgetMs - (now() - started)) / 1000);
    if (left < 3) {
      pending.push(urls[i]);
      continue;
    }
    const parsed = parseUrl(urls[i]);
    const found = extensionOf(parsed.path);
    const ext = found === ".bin" && defaultExt ? defaultExt : found;
    const suffix = urls.length > 1 ? "-" + (i + 1) : "";
    const name = prefix + suffix + ext;
    const file = await downloadOne(processService, {
      url: urls[i],
      target: joinPath(folder, name),
      proxy: proxy,
      timeoutSec: left,
      echPrograms: Array.isArray(input.echPrograms) ? input.echPrograms : [],
      now: now,
    });
    // Only when the URL itself named no known extension: after a successful download, use the content
    // type's extension when it names a known media type.
    if (file && file.ok && found === ".bin") {
      const mimeExt = extensionOfContentType(file.contentType);
      if (mimeExt && mimeExt !== ext) {
        const renamed = joinPath(folder, prefix + suffix + mimeExt);
        try {
          if (await renameFile(processService, file.path, renamed)) {
            file.path = renamed;
          }
        } catch (err) {
          // A failed rename leaves the file at its first name.
        }
      }
    }
    files.push(file);
  }

  const saved = files.filter((f) => f.ok).length;
  let note = `${saved} of ${wanted} file(s) saved in ${folder}`;
  if (pending.length > 0) {
    note += `; ${pending.length} not started for lack of time, call nyx_media_download with them`;
  }
  const out = { folder: folder, saved: saved, files: files, note: note };
  if (pending.length > 0) {
    out.pending = pending;
  }
  return out;
}

module.exports = {
  downloadAll,
  checkFolder,
  checkProxy,
  parseUrl,
  extensionOf,
  extensionOfContentType,
  safePart,
  joinPath,
  renameFile,
  RENAME_SCRIPT,
  echPrograms,
  ECH_PROGRAM,
  PROXY_HOSTS,
  CURL_PROGRAMS,
};
