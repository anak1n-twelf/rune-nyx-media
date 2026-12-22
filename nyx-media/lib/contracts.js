"use strict";

// Pure UI/request contracts for nyx-media: catalog entries + draft values/references -> provider options.
const catalog = require("./catalog");
const providers = require("./providers");

const NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function requireEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry) || !entry.controls || typeof entry.controls !== "object" || Array.isArray(entry.controls)) {
    throw new Error("entry must be a catalog entry from catalog.catalogEntry(...)");
  }
  return entry;
}

function labelOf(entry) {
  return [entry.provider, entry.kind, entry.model].filter(Boolean).join(" ") || "model";
}

function uiKindOf(control) {
  if (control.type === "enum") return "select";
  if (control.type === "integer" && control.max - control.min <= 45) return "select";
  if (control.type === "boolean") return "switch";
  if (control.type === "integer" || control.type === "number") return "number";
  return "text";
}

function controlsFor(entry) {
  requireEntry(entry);
  const out = [];
  for (const key of Object.keys(entry.controls)) {
    const c = entry.controls[key];
    if (!c || typeof c !== "object") continue;
    if (c.type === "url-list" || c.type === "url" || c.aliasFor) continue;
    out.push({
      key: key,
      type: c.type,
      values: Array.isArray(c.values) ? c.values.slice() : undefined,
      min: c.min,
      max: c.max,
      unverified: c.unverified === true,
      example: Array.isArray(c.example) ? c.example.slice() : c.example,
      uiKind: uiKindOf(c),
    });
  }
  return out;
}

function referenceSlotsFor(entry) {
  requireEntry(entry);
  const c = entry.controls;
  const slots = [];
  if (c.first_frame_image) slots.push({ role: "first_frame", field: "first_frame_image", mediaKind: "image", max: 1 });
  if (c.last_frame_image) slots.push({ role: "last_frame", field: "last_frame_image", mediaKind: "image", max: 1 });
  if (c.image_urls) slots.push({ role: "reference", field: "image_urls", mediaKind: "image", max: c.image_urls.max || 14, isArray: true });
  if (c.image) slots.push({ role: "reference", field: "image", mediaKind: "image", max: 1, isArray: false });
  if (c.video_urls) slots.push({ role: "video", field: "video_urls", mediaKind: "video", max: c.video_urls.max || 10, isArray: true });
  if (c.audio_urls) slots.push({ role: "audio", field: "audio_urls", mediaKind: "audio", max: c.audio_urls.max || 10, isArray: true });
  if (c.mask_url) slots.push({ role: "mask", field: "mask_url", mediaKind: "image", max: 1, isArray: false });
  const modes = c.first_frame_image && c.image_urls
    ? [{ id: "frames", roles: ["first_frame", "last_frame"] }, { id: "guidance", roles: ["reference"] }]
    : [];
  return { supported: slots.length > 0, slots: slots, modes: modes };
}

function fallbackPublicHttpsUrl(value) {
  if (typeof value !== "string" || value.indexOf("https://") !== 0 || /\s/.test(value)) return false;
  let u;
  try { u = new URL(value); } catch (err) { return false; }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || /\.(localhost|local|internal|lan|home|corp|intranet|localdomain)$/.test(host)) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const p = host.split(".").map(Number);
    if (p.some((n) => n > 255) || p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224 ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) ||
      (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
      (p[0] === 198 && (p[1] === 18 || p[1] === 19)) || (p[0] === 192 && p[1] === 0 && p[2] === 2) ||
      (p[0] === 198 && p[1] === 51 && p[2] === 100) || (p[0] === 203 && p[1] === 0 && p[2] === 113)) return false;
    return true;
  }
  if (host.indexOf(":") >= 0) {
    if (/^(?:::1|::|f[cd][0-9a-f]{0,2}:|fe[89ab][0-9a-f]?:|ff[0-9a-f]{0,2}:|::ffff:)/i.test(host)) return false;
    return /^[0-9a-f:]+$/.test(host);
  }
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l))) return false;
  return /[a-z]/.test(labels[labels.length - 1]);
}

function validatorUrl() {
  return typeof providers.isPublicHttpsUrl === "function" ? providers.isPublicHttpsUrl : fallbackPublicHttpsUrl;
}

function validateReferences(entry, refs) {
  requireEntry(entry);
  if (refs === undefined || refs === null) refs = [];
  if (!Array.isArray(refs)) throw new Error("refs must be an array for " + labelOf(entry));
  const info = referenceSlotsFor(entry);
  const byRole = new Map();
  for (const slot of info.slots) if (!byRole.has(slot.role)) byRole.set(slot.role, slot);
  const isPublic = validatorUrl();
  const counts = {};
  const normalized = [];
  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i];
    if (!ref || typeof ref !== "object" || Array.isArray(ref)) throw new Error("reference " + (i + 1) + " must be { role, url }");
    const role = ref.role;
    const url = ref.url;
    if (typeof role !== "string" || !byRole.has(role)) throw new Error('unsupported reference role "' + role + '" for ' + labelOf(entry));
    const allowLocal = entry.provider === "google" && typeof providers.isLocalImagePath === "function" && providers.isLocalImagePath(url);
    if (!allowLocal && (typeof url !== "string" || url.indexOf("https://") !== 0 || !isPublic(url))) {
      throw new Error("reference " + (i + 1) + " (" + role + ") url must be a public HTTPS URL");
    }
    counts[role] = (counts[role] || 0) + 1;
    const slot = byRole.get(role);
    if (counts[role] > slot.max) throw new Error('too many "' + role + '" references: max ' + slot.max);
    normalized.push({ role: role, url: url });
  }
  if (counts.last_frame && !counts.first_frame) throw new Error("last_frame requires first_frame");
  if (counts.mask && !counts.reference) throw new Error("mask requires at least one reference");
  if (info.modes.length > 1) {
    const used = info.modes.filter((mode) => mode.roles.some((role) => (counts[role] || 0) > 0));
    if (used.length > 1) throw new Error("cannot mix reference modes: " + used.map((mode) => mode.id).join(", "));
  }
  return normalized;
}

function parseNumber(key, value, integer) {
  let n;
  if (typeof value === "number") n = value;
  else if (typeof value === "string" && NUM_RE.test(value.trim())) n = Number(value.trim());
  else throw new Error('option "' + key + '" must be a ' + (integer ? "integer" : "number"));
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n))) throw new Error('option "' + key + '" must be a ' + (integer ? "integer" : "number"));
  return n;
}

function coerceValue(key, value, c) {
  if (c.type === "integer" || c.type === "number") {
    const n = parseNumber(key, value, c.type === "integer");
    if (typeof c.min === "number" && n < c.min) throw new Error('option "' + key + '" must be >= ' + c.min);
    if (typeof c.max === "number" && n > c.max) throw new Error('option "' + key + '" must be <= ' + c.max);
    return n;
  }
  if (c.type === "enum") {
    const values = Array.isArray(c.values) ? c.values : [];
    let v = value;
    if (typeof v === "string") {
      const t = v.trim();
      if (values.includes(t)) v = t;
      else if (NUM_RE.test(t) && values.includes(Number(t))) v = Number(t);
    }
    if (!values.includes(v)) throw new Error('option "' + key + '" must be one of ' + values.join(", "));
    return v;
  }
  if (c.type === "boolean") {
    if (typeof value === "boolean") return value;
    if (typeof value === "string" && value.trim().toLowerCase() === "true") return true;
    if (typeof value === "string" && value.trim().toLowerCase() === "false") return false;
    throw new Error('option "' + key + '" must be a boolean');
  }
  if (c.type === "boolean-or-enum") {
    if (typeof value === "boolean") return value;
    const values = Array.isArray(c.values) ? c.values : [];
    if (typeof value === "string") {
      const t = value.trim();
      const lower = t.toLowerCase();
      if (lower === "true") return true;
      if (lower === "false") return false;
      if (values.includes(t)) return t;
      for (const candidate of values) if (typeof candidate === "string" && candidate.toLowerCase() === lower) return candidate;
    }
    throw new Error('option "' + key + '" must be a boolean or one of ' + values.join(", "));
  }
  if (c.type === "string" || c.type === "passthrough") {
    if (typeof value !== "string") throw new Error('option "' + key + '" must be a string');
    return value;
  }
  return value;
}

function buildOptions(entry, draftValues, refs) {
  requireEntry(entry);
  if (draftValues === undefined || draftValues === null) draftValues = {};
  if (typeof draftValues !== "object" || Array.isArray(draftValues)) throw new Error("draftValues must be an object");
  const normalizedRefs = validateReferences(entry, refs);
  const options = {};
  for (const key of Object.keys(draftValues)) {
    const c = entry.controls[key];
    if (!c || typeof c !== "object") throw new Error('unknown control "' + key + '" for ' + labelOf(entry));
    const raw = draftValues[key];
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) continue;
    if (c.type === "url" || c.type === "url-list") throw new Error('control "' + key + '" is a reference control; pass it through refs');
    options[key] = coerceValue(key, raw, c);
  }
  for (const ref of normalizedRefs) {
    if (ref.role === "first_frame") options.first_frame_image = ref.url;
    else if (ref.role === "last_frame") options.last_frame_image = ref.url;
    else if (ref.role === "reference") {
      if (entry.controls.image_urls) (options.image_urls || (options.image_urls = [])).push(ref.url);
      else if (entry.controls.image) options.image = ref.url;
    } else if (ref.role === "video") (options.video_urls || (options.video_urls = [])).push(ref.url);
    else if (ref.role === "audio") (options.audio_urls || (options.audio_urls = [])).push(ref.url);
    else if (ref.role === "mask") options.mask_url = ref.url;
  }
  return options;
}

module.exports = {
  controlsFor: controlsFor,
  referenceSlotsFor: referenceSlotsFor,
  validateReferences: validateReferences,
  buildOptions: buildOptions,
};
