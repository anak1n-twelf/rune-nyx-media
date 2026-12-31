"use strict";

// Listing the download folder to rebuild the job history from the files already on disk.
//
// Workspace.ListDirAsync is confined to the workspace, so it cannot see the download folder. Like
// lib/download.js, this module uses the host's Process service: one powershell.exe call lists the files and
// their modified time (milliseconds since 1970-01-01 UTC), one per line as "fullPath|milliseconds".
// The script is constant and the folder travels in an environment variable, so no folder text is ever read as code.
// The listing is written as UTF-8, which is what the host reads: the console's own code page broke accented paths.

const download = require("./download");

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp", ".svg", ".tif", ".tiff"];
const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov", ".m4v", ".mkv", ".avi"];
const AUDIO_EXTENSIONS = [".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac", ".opus", ".wma"];

function extensionOf(path) {
  const text = String(path || "");
  const base = text.split(/[\\/]/).pop() || "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

// The plugin's kind names: image, video or music (audio files are "music", as everywhere else in the plugin).
// Empty string for anything that is not a media file.
function kindOfFile(path) {
  const ext = extensionOf(path);
  if (IMAGE_EXTENSIONS.includes(ext)) {
    return "image";
  }
  if (VIDEO_EXTENSIONS.includes(ext)) {
    return "video";
  }
  if (AUDIO_EXTENSIONS.includes(ext)) {
    return "music";
  }
  return "";
}

function baseName(path) {
  const text = String(path || "");
  return text.split(/[\\/]/).pop() || text;
}

// File name without its extension, for the imported job's prompt.
function stemOf(path) {
  const base = baseName(path);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

// Pure parser for the listing output: "fullPath|milliseconds" per line. Blank or malformed lines are skipped,
// and the last '|' splits the fields (Windows file names cannot contain '|' anyway).
function parseListing(stdout) {
  const out = [];
  const text = typeof stdout === "string" ? stdout : "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") {
      continue;
    }
    const cut = line.lastIndexOf("|");
    if (cut <= 0) {
      continue;
    }
    const path = line.slice(0, cut);
    const timeText = line.slice(cut + 1).trim();
    if (path === "" || !/^-?\d+(?:\.\d+)?$/.test(timeText)) {
      continue;
    }
    const mtime = Number(timeText);
    if (!Number.isFinite(mtime) || mtime < 0) {
      continue;
    }
    out.push({ path: path, mtime: Math.round(mtime) });
  }
  return out;
}

// The folder must be a valid download folder on one line (the listing is one path per line).
function checkFolderForListing(folder) {
  if (typeof folder !== "string" || folder.trim() === "") {
    throw new Error("the download folder is empty; set one in Settings › Nyx Studio");
  }
  if (/[\r\n]/.test(folder.trim())) {
    throw new Error("the download folder contains a newline and cannot be listed");
  }
  return download.checkFolder(folder);
}

const LISTING_SCRIPT =
  "$ErrorActionPreference = 'Stop'; " +
  "$out = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object Text.UTF8Encoding $false)); " +
  "Get-ChildItem -LiteralPath $env:NYX_FOLDER -File | ForEach-Object { " +
  "$out.WriteLine($_.FullName + '|' + [int64]($_.LastWriteTimeUtc - [datetime]'1970-01-01').TotalMilliseconds) }; " +
  "$out.Flush()";

// Lists the files in the folder through the host Process service. Returns the parsed entries
// [{ path, mtime }]. Throws when the host has no Process service or the command fails.
async function listFolder(folder, processService) {
  const safe = checkFolderForListing(folder);
  if (!processService || typeof processService.RunAsync !== "function") {
    throw new Error("the host has no Process service, so the download folder cannot be listed");
  }
  const output = await processService.RunAsync({
    program: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", LISTING_SCRIPT],
    env: { NYX_FOLDER: safe },
    timeout: 30,
  });
  if (!output || !(output.ok === true || output.code === 0)) {
    const detail = String((output && (output.stderr || output.error)) || "").trim().slice(0, 300);
    throw new Error("could not list the download folder" + (detail ? ": " + detail : ""));
  }
  return parseListing(String(output.stdout || ""));
}

module.exports = {
  parseListing,
  kindOfFile,
  baseName,
  stemOf,
  extensionOf,
  checkFolderForListing,
  LISTING_SCRIPT,
  listFolder,
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  AUDIO_EXTENSIONS,
};
