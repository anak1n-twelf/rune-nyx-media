"use strict";

// Pure Midjourney SREF helpers and the local style library for nyx-media.
// No network, no clock, no randomness, no host APIs: everything here is safe to run in Node
// tests and in the plugin render/handler paths.

const CODE = /^[0-9]{1,20}$/;
const VERSIONS = ["", "4", "6"];
const MAX_STYLE_REFS = 40;
const MAX_NOTES = 240;

// Style version is a separate optional Midjourney flag. A chosen saved style replaces BOTH
// tokens, so stale --sv from a previous style cannot leak.
const SV_INLINE = /(^|[ \t\r\n])--sv[ \t]+([^\s]+)/gi;
// Midjourney flags following --sref (e.g. --sw) are separate parameters. A style starts with
// one token, then optionally additional numeric codes. Never swallow prose written AFTER a
// style (e.g. "--sref 123 at sunrise").
const INLINE = /(^|[ \t\r\n])--sref([ \t]+(?!--)[^\s]+(?:[ \t]+[0-9]{1,20})*)/gi;

function normalize(input) {
  const text = String(input ?? "").trim().replace(/^--sref[ \t]+/i, "");
  return CODE.test(text) ? text : "";
}

function normalizeVersion(input) {
  const value = String(input ?? "").trim().replace(/^--sv[ \t]+/i, "");
  return VERSIONS.includes(value) ? value : null;
}

function read(prompt) {
  const text = String(prompt || "");
  const matches = Array.from(text.matchAll(INLINE));
  const found = matches[matches.length - 1];
  const versions = Array.from(text.matchAll(SV_INLINE));
  const sv = versions.length ? versions[versions.length - 1][2] : "";
  if (!found) return { present: false, code: "", label: "", sv };
  const values = found[2].trim().split(/\s+/);
  return {
    present: true,
    code: values.length === 1 ? normalize(values[0]) : "",
    label: values.join(" ").slice(0, 60),
    sv,
  };
}

function withCode(prompt, code, sv) {
  const value = code ? normalize(code) : "";
  if (code && !value) throw new Error("Invalid SREF code.");
  // Two-argument calls retain existing handwritten --sv for compatibility. Calling with an
  // explicit third argument (even Auto = "") replaces the pair deterministically.
  const hasVersionChoice = arguments.length >= 3;
  const version = hasVersionChoice ? normalizeVersion(sv) : "";
  if (hasVersionChoice && version === null) throw new Error("Invalid SV version.");
  let clean = String(prompt || "").replace(INLINE, "");
  if (hasVersionChoice) clean = clean.replace(SV_INLINE, "");
  clean = clean.trimEnd();
  return value
    ? clean + (clean ? " " : "") + "--sref " + value + (version ? " --sv " + version : "")
    : clean;
}

function styleVersionWarning(model, prompt, settings) {
  if (!model) return "";
  const opts = settings && typeof settings === "object" ? settings : {};
  let provider = "";
  let modelId = "";
  let controls = null;
  if (typeof model === "string") {
    const raw = model.trim();
    const split = /^([a-z0-9]+)[:\/](.+)$/i.exec(raw);
    modelId = split ? split[2] : raw;
    provider = String(split ? split[1] : opts.provider || "reapi").toLowerCase();
  } else if (typeof model === "object") {
    provider = String(model.provider || opts.provider || "reapi").toLowerCase();
    modelId = String(model.id || model.model || model.name || model.family || "");
    controls = model.controls;
  } else {
    return "";
  }
  if (provider !== "reapi" || !/midjourney/i.test(modelId)) return "";
  const sv = read(prompt).sv;
  if (!sv) return "";
  const lower = modelId.toLowerCase();
  let version = lower.includes("v8-2") || /v8[._]2/i.test(lower)
    ? "8.2"
    : lower.includes("v8-1") || /v8[._]1/i.test(lower)
      ? "8.1"
      : "";
  if (!version) {
    let rawVersion = opts.version;
    if (rawVersion === undefined && typeof model === "object") rawVersion = model.version;
    if (rawVersion === undefined && Array.isArray(controls)) {
      const control = controls.find(
        (item) => item && (item.key === "version" || item.id === "version" || item.name === "version"),
      );
      rawVersion = control && (control.default !== undefined ? control.default : control.value);
    }
    if (rawVersion === undefined && controls && typeof controls === "object" && !Array.isArray(controls)) {
      const control = controls.version;
      rawVersion =
        control && (control.default !== undefined ? control.default : control.value !== undefined ? control.value : control.example);
    }
    version = String(rawVersion ?? "").trim().replace(/^v/i, "");
  }
  if (version !== "8.1" && version !== "8.2") return "";
  return (
    "Midjourney V" + version + " has no verified compatibility with --sv " + sv +
    " in reAPI. Remove --sv to use this SREF in V8, or switch to Midjourney V7 to keep the older SV style."
  );
}

function keyForRows(rows, prompt) {
  const current = read(prompt);
  if (!current.present) return "";
  const available = Array.isArray(rows) ? rows : [];
  const saved = available.find(
    (row) => row && row.code === current.code && (row.sv || "") === current.sv,
  );
  return saved ? saved.id : "__manual";
}

function cleanNotes(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim().slice(0, MAX_NOTES);
}

function cleanId(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

function uniqueId(base, used) {
  let id = base;
  let suffix = 2;
  while (used.has(id)) {
    id = base + "-" + suffix;
    suffix += 1;
  }
  used.add(id);
  return id;
}

function normalizeLibrary(raw) {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch (_) {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const rows = [];
  const ids = new Set();
  for (const item of value) {
    if (rows.length >= MAX_STYLE_REFS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const name = String(item.name ?? "").trim();
    if (!name) continue;
    const code = normalize(item.code);
    if (!code) continue;
    const sv = normalizeVersion(item.sv);
    if (sv === null) continue;
    let id = cleanId(item.id);
    if (id) {
      if (ids.has(id)) continue;
      ids.add(id);
    } else {
      id = uniqueId("sref-" + code + (sv ? "-sv-" + sv : ""), ids);
    }
    rows.push({ id: id, name: name, code: code, sv: sv, notes: cleanNotes(item.notes) });
  }
  return rows;
}

function upsertStyle(list, entry) {
  const rows = normalizeLibrary(list);
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("Style entry is required.");
  }
  const name = String(entry.name ?? "").trim();
  if (!name) throw new Error("Style name is required.");
  const code = normalize(entry.code);
  if (!code) throw new Error("Invalid SREF code.");
  const sv = normalizeVersion(entry.sv === undefined ? "" : entry.sv);
  if (sv === null) throw new Error("Invalid SV version.");
  const notes = cleanNotes(entry.notes);
  const requestedId = cleanId(entry.id);
  const index = requestedId ? rows.findIndex((row) => row.id === requestedId) : -1;
  if (index >= 0) {
    rows[index] = { id: requestedId, name: name, code: code, sv: sv, notes: notes };
    return rows;
  }
  if (rows.length >= MAX_STYLE_REFS) {
    throw new Error("Style library is full (max " + MAX_STYLE_REFS + " styles).");
  }
  const used = new Set(rows.map((row) => row.id));
  const id = requestedId || uniqueId("sref-" + code + (sv ? "-sv-" + sv : ""), used);
  rows.push({ id: id, name: name, code: code, sv: sv, notes: notes });
  return rows;
}

function deleteStyle(list, id) {
  const target = String(id ?? "");
  return normalizeLibrary(list).filter((row) => row.id !== target);
}

module.exports = {
  MAX_STYLE_REFS,
  normalize,
  normalizeVersion,
  read,
  withCode,
  styleVersionWarning,
  keyForRows,
  normalizeLibrary,
  upsertStyle,
  deleteStyle,
};
