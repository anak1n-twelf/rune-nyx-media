"use strict";

// Pure UI/request contracts for nyx-media: catalog entries + draft values/references -> provider options.
const catalog = require("./catalog");
const providers = require("./providers");

const NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

const SINGLE_ROLES = { style: "sref", character: "cref", depth: "dref" };

// Options that only mean something for a job already made: the panel fills them in, nobody types them.
const FOLLOWUP_ONLY = ["action", "task_id", "index", "custom_id", "zoom_ratio", "direction", "dimensions", "own_prompt"];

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

function isFollowupOnly(entry, key) {
  return Boolean(entry.controls.task_id) && FOLLOWUP_ONLY.includes(key);
}

function controlsFor(entry) {
  requireEntry(entry);
  const out = [];
  for (const key of Object.keys(entry.controls)) {
    const c = entry.controls[key];
    if (!c || typeof c !== "object") continue;
    if (c.type === "url-list" || c.type === "url" || c.aliasFor || isFollowupOnly(entry, key)) continue;
    out.push({
      ...(c.default === undefined ? {} : { default: c.default }),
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
  // Midjourney's own references: each one is a field with a single picture.
  for (const role of Object.keys(SINGLE_ROLES)) {
    if (c[SINGLE_ROLES[role]]) slots.push({ role: role, field: SINGLE_ROLES[role], mediaKind: "image", max: 1, isArray: false });
  }
  const modes = c.first_frame_image && c.image_urls
    ? [{ id: "frames", roles: ["first_frame", "last_frame"] }, { id: "guidance", roles: ["reference"] }]
    : [];
  return { supported: slots.length > 0, slots: slots, modes: modes };
}

function validateReferences(entry, refs) {
  requireEntry(entry);
  if (refs === undefined || refs === null) refs = [];
  if (!Array.isArray(refs)) throw new Error("refs must be an array for " + labelOf(entry));
  const info = referenceSlotsFor(entry);
  const byRole = new Map();
  for (const slot of info.slots) if (!byRole.has(slot.role)) byRole.set(slot.role, slot);
  const counts = {};
  const normalized = [];
  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i];
    if (!ref || typeof ref !== "object" || Array.isArray(ref)) throw new Error("reference " + (i + 1) + " must be { role, url }");
    const role = ref.role;
    const url = ref.url;
    if (typeof role !== "string" || !byRole.has(role)) throw new Error('unsupported reference role "' + role + '" for ' + labelOf(entry));
    const allowLocal =
      entry.provider === "opencode" &&
      typeof providers.isLocalImagePath === "function" &&
      providers.isLocalImagePath(url);
    if (!allowLocal && (typeof url !== "string" || url.indexOf("https://") !== 0 || !providers.isPublicHttpsUrl(url))) {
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
    if (Array.isArray(c.alsoAllow) && c.alsoAllow.includes(n)) return n;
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
  // What the provider insists on and has an obvious answer ("custom mode": no) is not a question for the user.
  for (const key of entry.required || []) {
    const c = entry.controls[key];
    if (options[key] === undefined && c && (c.type === "enum" || c.type === "boolean")) options[key] = c.example;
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
    else if (SINGLE_ROLES[ref.role]) options[SINGLE_ROLES[ref.role]] = ref.url;
  }
  return options;
}

// The way back: the options of a finished job as the values and the references of the dialog. What this model does not
// know (a preset id, another provider's field) is left out.
function splitOptions(entry, options) {
  requireEntry(entry);
  const values = {};
  const refs = [];
  const slots = referenceSlotsFor(entry).slots;
  for (const key of Object.keys(options && typeof options === "object" && !Array.isArray(options) ? options : {})) {
    const value = options[key];
    const slot = slots.find((one) => one.field === key);
    if (slot) {
      for (const url of (Array.isArray(value) ? value : [value]).slice(0, slot.max)) {
        if (typeof url === "string" && url !== "") refs.push({ role: slot.role, url: url });
      }
    } else if (entry.controls[key] && !entry.controls[key].aliasFor && !isFollowupOnly(entry, key) && ["string", "number", "boolean"].includes(typeof value)) {
      values[key] = value;
    }
  }
  return { values: values, refs: refs };
}

module.exports = {
  splitOptions: splitOptions,
  controlsFor: controlsFor,
  referenceSlotsFor: referenceSlotsFor,
  validateReferences: validateReferences,
  buildOptions: buildOptions,
};
