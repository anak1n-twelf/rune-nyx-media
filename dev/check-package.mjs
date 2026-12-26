#!/usr/bin/env node
// Checks that the root package.json can be installed with `opencode plugin add`:
// - the package version matches nyx-media/plugin.toml;
// - every export exists and ./gui-experimental points to plugin.toml;
// - the files list ships every runtime module and locale, the helper installer and its source,
//   and never a binary or an archive.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const fail = (message) => errors.push(message);
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));

let pkg;
try {
  pkg = JSON.parse(read("package.json"));
} catch (error) {
  console.error("package.json: " + error.message);
  process.exit(1);
}

const toml = read("nyx-media/plugin.toml");
const tomlVersion = (/^version = "([^"]+)"/m.exec(toml) || [])[1];
const tomlId = (/^id = "([^"]+)"/m.exec(toml) || [])[1];

if (pkg.name !== "rune-nyx-media") {
  fail("package.json name is not rune-nyx-media: " + JSON.stringify(pkg.name));
}
if (!tomlVersion) {
  fail("nyx-media/plugin.toml has no version");
} else if (pkg.version !== tomlVersion) {
  fail("package.json version " + pkg.version + " differs from plugin.toml " + tomlVersion);
}
if (tomlId !== "nyx-media") {
  fail("nyx-media/plugin.toml id is not nyx-media: " + JSON.stringify(tomlId));
}

const exportsMap = pkg.exports && typeof pkg.exports === "object" ? pkg.exports : {};
for (const [key, target] of Object.entries(exportsMap)) {
  if (typeof target !== "string" || target === "") {
    fail("package.json exports[" + JSON.stringify(key) + "] must be a single path");
  } else if (!exists(target)) {
    fail("package.json exports[" + JSON.stringify(key) + "] target does not exist: " + target);
  }
}
if (path.posix.basename(String(exportsMap["./gui-experimental"] || "")) !== "plugin.toml") {
  fail("package.json exports[\"./gui-experimental\"] must point to a plugin.toml");
}

function listFiles(dir, prefix) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^$${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
  return new RegExp("^" + escaped + "$");
}

const files = Array.isArray(pkg.files) ? pkg.files : [];
if (files.length === 0) {
  fail("package.json has no files list");
}
const matchers = [];
for (const entry of files) {
  if (typeof entry !== "string" || entry === "") {
    fail("package.json files has an empty entry");
    continue;
  }
  if (/\.(exe|dll|msi|zip|7z|part)$/i.test(entry)) {
    fail("package.json files must not ship a binary or archive: " + entry);
  }
  if (/\.\.(?:\/|\\\\)|^[A-Za-z]:|^\//.test(entry)) {
    fail("package.json files entry leaves the repository: " + entry);
  }
  if (!/[*?]/.test(entry)) {
    if (!exists(entry)) {
      fail("package.json files entry matches nothing: " + entry);
    } else if (fs.statSync(path.join(root, entry)).isDirectory()) {
      const prefix = entry.replace(/\/+$/, "") + "/";
      matchers.push((rel) => rel.startsWith(prefix));
    } else {
      matchers.push((rel) => rel === entry);
    }
  } else {
    const re = globToRegExp(entry);
    matchers.push((rel) => re.test(rel));
  }
}
const included = (rel) => matchers.some((match) => match(rel));

const libFiles = listFiles("nyx-media/lib");
const localeFiles = listFiles("nyx-media/locales");
const runtime = ["nyx-media/plugin.toml", "nyx-media/init.js", ...libFiles, ...localeFiles];
for (const rel of runtime) {
  if (!included(rel)) {
    fail("package.json files leaves out runtime file " + rel);
  }
}
const helper = [
  "nyx-media/tools/install.ps1",
  "nyx-media/tools/nyx-fetch/Cargo.toml",
  "nyx-media/tools/nyx-fetch/Cargo.lock",
  "nyx-media/tools/nyx-fetch/src/main.rs",
];
for (const rel of helper) {
  if (!exists(rel)) {
    fail("missing helper file " + rel);
  } else if (!included(rel)) {
    fail("package.json files leaves out helper file " + rel);
  }
}
for (const rel of ["nyx-media/LICENSE", "nyx-media/PRIVACY.md"]) {
  if (!included(rel)) {
    fail("package.json files leaves out " + rel);
  }
}

// Every relative require of a shipped module must also be shipped.
for (const js of runtime.filter((rel) => rel.endsWith(".js"))) {
  const source = read(js);
  for (const match of source.matchAll(/require\((["'])(\.{1,2}\/[^"']+)\1\)/g)) {
    const spec = match[2];
    let target = path.posix.normalize(path.posix.join(path.posix.dirname(js), spec));
    if (!target.endsWith(".js") && !target.endsWith(".json")) {
      target += ".js";
    }
    if (!exists(target)) {
      fail(js + " requires " + spec + ", which does not exist (" + target + ")");
    } else if (!included(target)) {
      fail(js + " requires " + spec + ", but package.json files leaves out " + target);
    }
  }
}

if (errors.length > 0) {
  console.error("dev/check-package.mjs: " + errors.length + " problem(s)");
  for (const error of errors) {
    console.error("  - " + error);
  }
  process.exit(1);
}
console.log("package.json ok: rune-nyx-media " + pkg.version + ", " + runtime.length + " runtime files, exports ./gui-experimental -> " + exportsMap["./gui-experimental"]);
