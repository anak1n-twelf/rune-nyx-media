"use strict";

// Codex CLI (Sign in with ChatGPT) backend for OpenAI image generation.
//
// Uses the user's local `codex` CLI (`@openai/codex`, authenticated via ChatGPT subscription in
// ~/.codex/auth.json) through the host Process service. Never reads auth.json or handles OAuth
// tokens directly: `codex.cmd login status` checks sign-in, and `codex.cmd exec` generates the
// image into ~/.codex/generated_images/ which is then copied into nyx-media's download folder.

const download = require("./download");

const SAVED_PREFIX = "NYX_SAVED:";
const ERR_PREFIX = "NYX_ERR:";

function buildPrompt(req) {
  const prompt = req && typeof req.prompt === "string" ? req.prompt.trim() : "";
  if (!prompt) {
    throw new Error("prompt must be a non-empty string");
  }
  const opts = req && req.options && typeof req.options === "object" ? req.options : {};
  const specs = [];
  if (typeof opts.size === "string" && opts.size.trim() !== "") {
    specs.push("size: " + opts.size.trim());
  }
  if (typeof opts.quality === "string" && opts.quality.trim() !== "") {
    specs.push("quality: " + opts.quality.trim());
  }
  if (typeof opts.background === "string" && opts.background.trim() !== "") {
    specs.push("background: " + opts.background.trim());
  }
  if (typeof opts.output_format === "string" && opts.output_format.trim() !== "") {
    specs.push("format: " + opts.output_format.trim());
  }
  const parts = [
    "Use your built-in image generation tool ($imagegen) to generate exactly ONE image matching the prompt below.",
    "Do not run shell commands or edit files. Only generate the image.",
  ];
  if (specs.length > 0) {
    parts.push("Image settings: " + specs.join(", ") + ".");
  }
  parts.push("Prompt: " + prompt);
  return parts.join("\n");
}

function parseSavedFiles(stdout) {
  const out = [];
  const text = typeof stdout === "string" ? stdout : "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(SAVED_PREFIX)) {
      const path = line.slice(SAVED_PREFIX.length).trim();
      if (path !== "" && !out.includes(path)) {
        out.push(path);
      }
    }
  }
  return out;
}

function parseStatusOutput(stdout, stderr, ok) {
  const combined = (String(stdout || "") + "\n" + String(stderr || "")).trim();
  const verMatch = combined.match(/codex-cli\s+([0-9][^\s\r\n]*)/i);
  const version = verMatch ? verMatch[1] : "";
  const notFound = /not recognized|CommandNotFoundException|CODEX_NOT_FOUND/i.test(combined);
  if (notFound) {
    return {
      ok: false,
      installed: false,
      loggedIn: false,
      version: "",
      note: "Codex CLI not found in PATH. Install with: npm install -g @openai/codex",
    };
  }
  const loggedIn = /logged in/i.test(combined);
  if (loggedIn) {
    const line =
      combined
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => /logged in/i.test(s)) || "Logged in using ChatGPT";
    return {
      ok: true,
      installed: true,
      loggedIn: true,
      version: version,
      note: (version ? "codex " + version + " · " : "") + line,
    };
  }
  return {
    ok: false,
    installed: Boolean(version) || Boolean(ok),
    loggedIn: false,
    version: version,
    note: combined.slice(0, 180) || "Codex CLI is not signed in. Run: codex login",
  };
}

async function checkStatus(processService) {
  if (!processService || typeof processService.RunAsync !== "function") {
    return {
      ok: false,
      installed: false,
      loggedIn: false,
      version: "",
      note: "Process service is not available in this host.",
    };
  }
  const script =
    "$cmd = Get-Command codex.cmd, codex -ErrorAction SilentlyContinue | Select-Object -First 1; " +
    "if (-not $cmd) { Write-Output 'CODEX_NOT_FOUND'; exit 1 }; " +
    "& $cmd.Source --version; " +
    "& $cmd.Source login status";
  const res = await processService.RunAsync({
    program: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", script],
    timeout: 15,
  });
  return parseStatusOutput(res && res.stdout, res && res.stderr, Boolean(res && (res.ok === true || res.code === 0)));
}

function parseErrorLine(stdout) {
  const text = typeof stdout === "string" ? stdout : "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(ERR_PREFIX)) {
      return line.slice(ERR_PREFIX.length).trim();
    }
  }
  return "";
}

// Constant: the folder and the job name travel in environment variables and the prompt on stdin, all as UTF-8, so
// nothing the caller writes is ever read as code. The mutex runs one generation at a time across windows, because the
// new image is found by comparing Codex's folder before and after.
const GENERATION_SCRIPT = [
  "$ErrorActionPreference = 'Continue'",
  "$utf8 = New-Object Text.UTF8Encoding $false",
  "$OutputEncoding = $utf8",
  "try { [Console]::OutputEncoding = $utf8 } catch { }",
  "$say = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)",
  "$say.AutoFlush = $true",
  "$prompt = (New-Object IO.StreamReader([Console]::OpenStandardInput(), $utf8)).ReadToEnd()",
  "$cmd = Get-Command codex.cmd, codex -ErrorAction SilentlyContinue | Select-Object -First 1",
  "if (-not $cmd) { $say.WriteLine('NYX_ERR:Codex CLI not found in PATH'); exit 127 }",
  "$lock = New-Object Threading.Mutex($false, 'Local\\nyx-media-codex')",
  "$mine = $false",
  "try { $mine = $lock.WaitOne(190000) } catch [Threading.AbandonedMutexException] { $mine = $true }",
  "if (-not $mine) { $say.WriteLine('NYX_ERR:another Codex generation is still running; nothing was started'); exit 3 }",
  "$imgRoot = Join-Path $env:USERPROFILE '.codex\\generated_images'",
  "$before = @{}",
  "if (Test-Path -LiteralPath $imgRoot) { Get-ChildItem -LiteralPath $imgRoot -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $before[$_.FullName] = $true } }",
  "$destDir = $env:NYX_DEST",
  "[IO.Directory]::CreateDirectory($destDir) | Out-Null",
  "$out = $prompt | & $cmd.Source exec --skip-git-repo-check -C $destDir --sandbox workspace-write --enable image_generation -c model_reasoning_effort=low - 2>&1",
  "$code = $LASTEXITCODE",
  "$found = @()",
  "if (Test-Path -LiteralPath $imgRoot) { $found = @(Get-ChildItem -LiteralPath $imgRoot -Recurse -File -ErrorAction SilentlyContinue | Where-Object { -not $before.ContainsKey($_.FullName) -and $_.Extension -match '^\\.(png|jpe?g|webp)$' } | Sort-Object LastWriteTimeUtc -Descending) }",
  "$lock.ReleaseMutex()",
  "$idx = 0",
  "foreach ($f in $found) { $idx++; $suffix = if ($found.Count -gt 1) { '-' + $idx } else { '' }; $dest = Join-Path $destDir ($env:NYX_JOB + $suffix + $f.Extension.ToLowerInvariant()); Copy-Item -LiteralPath $f.FullName -Destination $dest -Force; $say.WriteLine('NYX_SAVED:' + $dest) }",
  "if ($found.Count -gt 0) { exit 0 }",
  "$msg = (($out | ForEach-Object { $_.ToString() }) -join ' ') -replace '\\s+', ' '",
  "if ($msg.Length -gt 320) { $msg = $msg.Substring($msg.Length - 320) }",
  "$say.WriteLine('NYX_ERR:' + $msg.Trim())",
  "if ($code -ne 0) { exit $code }",
  "exit 2",
].join("; ");

// The host kills the process at this many seconds: the wait for another window's generation plus our own run.
const GENERATION_TIMEOUT_S = 380;
let lastGeneration = Promise.resolve();

// One at a time in this window; the script's mutex covers the others.
function generateImage(req, folder, processService) {
  const run = lastGeneration.then(() => generateOne(req, folder, processService));
  lastGeneration = run.catch(() => {});
  return run;
}

async function generateOne(req, folder, processService) {
  if (!processService || typeof processService.RunAsync !== "function") {
    throw new Error("the host has no Process service, so Codex image generation cannot run");
  }
  const promptText = buildPrompt(req);
  const destination = download.checkFolder(folder);
  const jobId = "codex-" + Date.now().toString(36);
  const res = await processService.RunAsync({
    program: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", GENERATION_SCRIPT],
    env: { NYX_DEST: destination, NYX_JOB: jobId },
    stdin: promptText,
    timeout: GENERATION_TIMEOUT_S,
  });
  const files = parseSavedFiles(res && res.stdout);
  if (files.length === 0) {
    const errLine = parseErrorLine(res && res.stdout);
    const detail = (
      errLine ||
      String((res && (res.stderr || res.error || res.stdout)) || "")
        .trim()
        .replace(/\s+/g, " ")
    ).slice(0, 260);
    throw new Error("Codex did not produce an image" + (detail ? ": " + detail : ""));
  }
  return {
    provider: "openai",
    model: (req && typeof req.model === "string" && req.model.trim()) || "gpt-image-2.6-flare",
    jobId: jobId,
    completed: true,
    files: files,
    folder: destination,
    artifacts: [],
  };
}

module.exports = {
  buildPrompt,
  parseSavedFiles,
  parseStatusOutput,
  checkStatus,
  GENERATION_SCRIPT,
  generateImage,
  SAVED_PREFIX,
};
