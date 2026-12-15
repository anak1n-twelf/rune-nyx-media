"use strict";

// Pure image presets for nyx-media: no network, no clock, no randomness, no key material.
//
// A preset is a named target shape (wallpaper 16:9, mobile 9:16, post 1:1, custom = impose
// nothing). presetsFor() translates that shape into the options the model's builder actually
// accepts, reading lib/catalog.js, and then proves the translation with
// providers.buildRequest (dummy prompt, nothing is sent). A preset that cannot be expressed
// for a model, or that the builder rejects, comes back available:false with options:null and a
// reason, so a picker can disable it instead of sending options the model would refuse.
// applyPreset() re-runs the same check on the merged options and throws the builder's own
// message when they are not buildable: it never returns options that buildRequest rejects.
//
// Label text is not in this module: each preset carries a locale key (labelKey) for the UI.

const providers = require("./providers");
const catalog = require("./catalog");

const DEFS = [
  { id: "wallpaper", labelKey: "preset.wallpaper", aspectRatio: "16:9" },
  { id: "mobile", labelKey: "preset.mobile", aspectRatio: "9:16" },
  { id: "post", labelKey: "preset.post", aspectRatio: "1:1" },
  { id: "custom", labelKey: "preset.custom", aspectRatio: null },
];
const PRESET_IDS = DEFS.map((def) => def.id);

// Option names that carry a shape. Applying a preset replaces these and keeps everything else
// (quality, references, ...), then the merged result is validated as a whole.
const DIMENSION_KEYS = ["size", "aspect_ratio", "resolution"];

// Preferred pixel sizes per target shape, in preference order. Every size here is in the
// providers.js GPT image size list, so size-enum builders accept them verbatim, and the reAPI
// gpt-image builder (any WIDTHxHEIGHT) accepts them too. Exact target ratios only.
const PIXELS_BY_ASPECT = {
  "16:9": ["2048x1152", "3840x2160"],
  "9:16": ["2160x3840"],
  "1:1": ["1024x1024", "2048x2048"],
};

// Resolution tiers per preset for aspect_ratio builders, in preference order; the first one
// the model's enum actually lists wins.
const RESOLUTION_PREF = {
  wallpaper: ["2k", "4k", "1k"],
  mobile: ["2k", "4k", "1k"],
  post: ["1k", "2k", "4k"],
};

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function tryBuild(provider, model, options, prompt) {
  try {
    providers.buildRequest({
      provider: provider,
      kind: "image",
      model: model,
      prompt: typeof prompt === "string" && prompt.trim() !== "" ? prompt : "nyx-media preset check",
      options: clone(options) || {},
    });
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function ratioOfPixels(size) {
  const match = typeof size === "string" ? /^(\d+)x(\d+)$/i.exec(size) : null;
  if (!match) return null;
  const height = Number(match[2]);
  return height > 0 ? Number(match[1]) / height : null;
}

function ratioOfAspect(aspect) {
  const parts = typeof aspect === "string" ? aspect.split(":") : [];
  if (parts.length !== 2) return null;
  const height = Number(parts[1]);
  return height > 0 ? Number(parts[0]) / height : null;
}

// Options expressing def's shape for this catalog entry, or null when the shape cannot be
// expressed with controls the builder accepts (seedream/flux sizes are not aspect shapes here).
function dimensionalOptions(entry, def) {
  const target = def.aspectRatio;
  if (!target) return {};
  if (entry.fixedAspectRatio) {
    return entry.fixedAspectRatio === target ? {} : null;
  }
  const controls = entry.controls || {};
  const sizeControl = controls.size;
  if (sizeControl && sizeControl.type === "enum" && Array.isArray(sizeControl.values)) {
    const preferred = PIXELS_BY_ASPECT[target] || [];
    for (const size of preferred) {
      if (sizeControl.values.includes(size)) return { size: size };
    }
    const wanted = ratioOfAspect(target);
    for (const size of sizeControl.values) {
      const ratio = ratioOfPixels(size);
      if (ratio !== null && wanted !== null && Math.abs(ratio - wanted) < 1e-9) return { size: size };
    }
    return null;
  }
  const aspectControl = controls.aspect_ratio;
  if (aspectControl) {
    if (aspectControl.type === "enum" && !(aspectControl.values || []).includes(target)) return null;
    const options = { aspect_ratio: target };
    const resolutionControl = controls.resolution;
    if (resolutionControl) {
      if (resolutionControl.type === "enum") {
        let picked = null;
        for (const tier of RESOLUTION_PREF[def.id] || []) {
          if ((resolutionControl.values || []).includes(tier)) { picked = tier; break; }
        }
        if (!picked) return null;
        options.resolution = picked;
      } else {
        // Passthrough string (CometAPI nano-banana-3): the tier names its docs use, casing by provider.
        options.resolution = entry.provider === "cometapi"
          ? (def.id === "post" ? "1K" : "2K")
          : (def.id === "post" ? "1k" : "2k");
      }
    }
    return options;
  }
  if (sizeControl && typeof sizeControl.pattern === "string" && sizeControl.pattern.includes("WIDTHxHEIGHT")) {
    const preferred = PIXELS_BY_ASPECT[target] || [];
    return preferred.length > 0 ? { size: preferred[0] } : null;
  }
  return null;
}

function defOf(id) {
  for (const def of DEFS) {
    if (def.id === id) return def;
  }
  return null;
}

function presetIdOf(ref) {
  if (typeof ref === "string") return ref;
  if (ref && typeof ref === "object") return ref.id;
  return null;
}

function targetOf(first, second) {
  if (first && typeof first === "object" && !Array.isArray(first)) {
    return { provider: first.provider, model: first.model, kind: first.kind };
  }
  return { provider: first, model: second, kind: "image" };
}

// Every preset definition, as fresh copies: { id, labelKey, aspectRatio }.
function listPresets() {
  return DEFS.map((def) => ({ id: def.id, labelKey: def.labelKey, aspectRatio: def.aspectRatio }));
}

// One preset definition by id, or null when the id is unknown.
function getPreset(id) {
  const def = defOf(presetIdOf(id));
  return def ? { id: def.id, labelKey: def.labelKey, aspectRatio: def.aspectRatio } : null;
}

// presetsFor(provider, model) or presetsFor({ provider, model }).
// Image presets for one model: wallpaper, mobile, post, custom, each as
// { id, labelKey, aspectRatio, provider, model, available, options, reason, detail }.
// options is the exact option set to merge ({} for custom, and for a fixed-square post), or
// null when the preset is not available for this model. Returns [] for a model no image
// builder accepts.
function presetsFor(first, second) {
  const target = targetOf(first, second);
  if (target.kind !== undefined && target.kind !== "image") return [];
  const entry = catalog.catalogEntry(target.provider, "image", target.model);
  if (!entry) return [];
  return DEFS.map((def) => {
    const base = {
      id: def.id,
      labelKey: def.labelKey,
      aspectRatio: def.aspectRatio,
      provider: entry.provider,
      model: entry.model,
    };
    const options = def.id === "custom" ? {} : dimensionalOptions(entry, def);
    if (options === null) {
      return Object.assign(base, {
        available: false,
        options: null,
        reason: entry.fixedAspectRatio ? "fixed-aspect-ratio" : "dimensions-not-expressible",
        detail: null,
      });
    }
    const check = tryBuild(entry.provider, entry.model, options);
    if (!check.ok) {
      return Object.assign(base, { available: false, options: null, reason: "builder-rejected", detail: check.error });
    }
    // A preset satisfied by the model's own fixed output (cometapi gpt-image-2.6 post) imposes
    // no option; say so in detail instead of pretending a shape was sent.
    const detail = entry.fixedAspectRatio && def.aspectRatio === entry.fixedAspectRatio
      ? "fixed square output: no size option is sent"
      : null;
    return Object.assign(base, { available: true, options: clone(options), reason: null, detail: detail });
  });
}

// The presetsFor() entry for one preset id, or null (unknown id or unsupported model).
function presetFor(provider, model, presetRef) {
  const id = presetIdOf(presetRef);
  if (!id || !defOf(id)) return null;
  const list = presetsFor(provider, model);
  for (const entry of list) {
    if (entry.id === id) return entry;
  }
  return null;
}

function parseApply(args) {
  const first = args[0];
  if (first && typeof first === "object" && !Array.isArray(first) && !first.id) {
    return {
      presetRef: first.preset !== undefined ? first.preset : (first.presetId !== undefined ? first.presetId : first.id),
      provider: first.provider,
      model: first.model,
      options: first.options,
      prompt: first.prompt,
    };
  }
  // Provider-first (provider, model, preset, options?, prompt?) when the first argument is a
  // provider and the third names a preset; otherwise preset-first (preset, provider, model, ...).
  const thirdId = presetIdOf(args[2]);
  if (providers.PROVIDERS.includes(first) && thirdId && defOf(thirdId)) {
    return { presetRef: args[2], provider: first, model: args[1], options: args[3], prompt: args[4] };
  }
  return { presetRef: first, provider: args[1], model: args[2], options: args[3], prompt: args[4] };
}

// applyPreset(presetId, provider, model, options?) — also (provider, model, presetId, options?)
// and ({ preset, provider, model, options?, prompt? }). A presetFor() entry may stand in for an id.
//
// Returns a NEW options object: the current options with size/aspect_ratio/resolution replaced
// by the preset's, re-validated through providers.buildRequest. Throws when the preset is
// unknown or not available for the model, and rethrows the builder's message when the merged
// options are not buildable. The input options object is never mutated.
function applyPreset() {
  const call = parseApply(Array.prototype.slice.call(arguments));
  const id = presetIdOf(call.presetRef);
  if (!id || !defOf(id)) {
    throw new Error("unknown preset " + JSON.stringify(id) + "; use one of " + PRESET_IDS.join(", "));
  }
  const options = call.options === undefined || call.options === null ? {} : call.options;
  if (typeof options !== "object" || Array.isArray(options)) {
    throw new Error("options must be an object");
  }
  const entry = presetFor(call.provider, call.model, id);
  if (!entry) {
    throw new Error(
      "model " + JSON.stringify(call.model) + " is not a supported " + call.provider +
        " image model; no preset can be applied and nothing was built",
    );
  }
  if (!entry.available) {
    throw new Error(
      "preset \"" + id + "\" is not available for " + call.provider + " image model \"" + entry.model +
        "\" (" + (entry.reason || "unavailable") + ")",
    );
  }
  const merged = clone(options) || {};
  for (const key of DIMENSION_KEYS) {
    delete merged[key];
  }
  Object.assign(merged, clone(entry.options));
  const check = tryBuild(call.provider, call.model, merged, call.prompt);
  if (!check.ok) {
    throw new Error(check.error);
  }
  return merged;
}

module.exports = {
  PRESET_IDS: PRESET_IDS.slice(),
  DIMENSION_KEYS: DIMENSION_KEYS.slice(),
  listPresets: listPresets,
  getPreset: getPreset,
  presetsFor: presetsFor,
  presetFor: presetFor,
  applyPreset: applyPreset,
};
