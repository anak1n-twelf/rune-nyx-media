"use strict";

// Pure display helpers for nyx-media: readable names, makers and simple fact tags for catalog models.
// No network, no clock, no randomness, no host APIs. Tags come only from catalog facts.

const catalog = require("./catalog");

// Exact product names for the catalog ids. The generic humanize() covers unknown ids and fallbacks.
const NAMES = {
  "midjourney": "Midjourney",
  "midjourney-v9": "Midjourney V9",
  "eleven_v4": "Eleven v4",
  "eleven_v3": "Eleven v3",
  "eleven_multilingual_v2": "Eleven Multilingual v2",
  "eleven_flash_v2_5": "Eleven Flash v2.5",
  "grok-tts": "Grok Voice",
  "s3-pro": "S3 Pro",
  "s3-pro-free": "S3 Pro Free",
  "drama-3": "Drama 3",
  "midjourney-video": "Midjourney Video",
  "mj-v9": "Midjourney V9",
  "nano-banana-2.1": "Nano Banana 2.1",
  "nano-banana-3": "Nano Banana 3",
  "nano-banana-3-official": "Nano Banana 3 Official",
  "gemini-nano-banana-3": "Nano Banana 3",
  "gpt-image-2": "GPT Image 2",
  "gpt-image-2.4": "GPT Image 2.4",
  "gpt-image-2.6-flare": "GPT Image 2.6 Flare",
  "gpt-image-2.6-sunburst": "GPT Image 2.6 Sunburst",
  "gpt-image-2.6-fast": "GPT Image 2.6 Fast",
  "muse-image-2": "Muse Image 2",
  "muse-video-2": "Muse Video 2",
  "doubao-seedream-5-5": "Seedream 5.5",
  "doubao-seedream-5-0-pro": "Seedream 5.0 Pro",
  "seedream-5-0-pro-260628": "Seedream 5.0 Pro",
  "flux-3.1-image": "Flux 3.1 Image",
  "flux-1.1-pro": "Flux 1.1 Pro",
  "flux-kontext-pro": "Flux Kontext Pro",
  "flux-kontext-max": "Flux Kontext Max",
  "qwen-image-3.0": "Qwen Image 3.0",
  "qwen-image-3.0-pro": "Qwen Image 3.0 Pro",
  "grok-imagine-image-2-0": "Grok Imagine Image 2.0",
  "grok-imagine-image-2.0-official": "Grok Imagine Image 2.0 Official",
  "mai-image-2.7": "MAI Image 2.7",
  "z-image-pro": "Z Image Pro",
  "minimax-h3-image": "MiniMax H3 Image",
  "minimax-h3": "MiniMax H3",
  "minimax-h3-max": "MiniMax H3 Max",
  "doubao-seedance-2.5-face": "Seedance 2.5 Face",
  "seedance-2-6": "Seedance 2.6",
  "seedance-2-6-flash": "Seedance 2.6 Flash",
  "seedance-2.6": "Seedance 2.6",
  "seedance-2.6-flash": "Seedance 2.6 Flash",
  "seedance-2-5": "Seedance 2.5",
  "veo3.1": "Veo 3.1",
  "veo3.1-fast": "Veo 3.1 Fast",
  "veo3.1-fast-official": "Veo 3.1 Fast Official",
  "veo3.1-quality-official": "Veo 3.1 Quality Official",
  "kling-4-5-preview": "Kling 4.5 Preview",
  "kling-3-0": "Kling 3.0",
  "kling-4.5": "Kling 4.5",
  "kling-v3": "Kling V3",
  "kling-v4.5-preview": "Kling V4.5 Preview",
  "happywan": "HappyWan",
  "suno-music": "Suno Music",
  "suno-sounds": "Suno Sounds",
};

// Words that keep a special spelling after the generic capitalisation.
const WORDS = {
  gpt: "GPT",
  ai: "AI",
  api: "API",
  hd: "HD",
  svg: "SVG",
  tts: "TTS",
  stt: "STT",
  llm: "LLM",
  mai: "MAI",
  minimax: "MiniMax",
  happywan: "HappyWan",
};

// Tags a model can carry. Only catalog facts set them.
const TAG_KEYS = ["refs", "audio", "4k", "transparent", "styles"];

// Reference inputs the catalog knows: url lists, masks and the single Midjourney reference fields.
const REFERENCE_CONTROLS = [
  "image_urls", "video_urls", "audio_urls", "image", "first_frame_image", "last_frame_image",
  "mask_url", "sref", "cref", "dref",
];

function wordOf(word) {
  const lower = word.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(WORDS, lower)) return WORDS[lower];
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

// Unknown ids become readable names: dates dropped, words capitalised, version digits joined with a dot.
function humanize(raw) {
  let text = String(raw == null ? "" : raw).trim();
  const slash = text.lastIndexOf("/");
  if (slash >= 0 && slash < text.length - 1) text = text.slice(slash + 1);
  let tokens = text.split(/[\s_\-]+/).filter(Boolean);
  // Drop date stamps such as 260628 or 20260628.
  tokens = tokens.filter((token) => !/^\d{6}$/.test(token) && !/^(19|20)\d{6}$/.test(token));
  // "doubao" only names the vendor in front of its own model brands.
  if (tokens.length > 1 && tokens[0].toLowerCase() === "doubao") {
    const next = tokens[1].toLowerCase();
    if (next.indexOf("seedance") === 0 || next.indexOf("seedream") === 0) tokens = tokens.slice(1);
  }
  // Join adjacent version numbers: 5, 0 -> 5.0.
  const merged = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (/^\d{1,2}$/.test(tokens[i])) {
      let value = tokens[i];
      while (i + 1 < tokens.length && /^\d{1,2}$/.test(tokens[i + 1])) {
        i += 1;
        value += "." + tokens[i];
      }
      merged.push(value);
    } else {
      merged.push(tokens[i]);
    }
  }
  const parts = [];
  for (const token of merged) {
    if (/^\d+(\.\d+)*$/.test(token)) {
      parts.push(token);
      continue;
    }
    const mixed = /^([A-Za-z]+)(\d+(?:\.\d+)*)$/.exec(token);
    if (mixed) {
      // "veo3.1" splits into Veo 3.1, while short prefixes such as v9 stay together as V9.
      if (mixed[1].length >= 2) parts.push(wordOf(mixed[1]), mixed[2]);
      else parts.push(wordOf(mixed[1]) + mixed[2]);
      continue;
    }
    parts.push(wordOf(token));
  }
  return parts.join(" ").trim() || text;
}

function baseIdOf(id) {
  const text = String(id == null ? "" : id).trim();
  const slash = text.lastIndexOf("/");
  return slash >= 0 && slash < text.length - 1 ? text.slice(slash + 1) : text;
}

function nameOf(id) {
  const lower = String(id == null ? "" : id).trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(NAMES, lower)) return NAMES[lower];
  const base = baseIdOf(id).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(NAMES, base)) return NAMES[base];
  return humanize(id);
}

// Who makes the model. Unknown or unsure vendors stay empty: nothing is guessed.
function makerOf(id) {
  const lower = baseIdOf(id).toLowerCase();
  if (lower.indexOf("midjourney") === 0 || /^mj-v\d/.test(lower)) return "Midjourney";
  if (lower.indexOf("nano-banana") === 0 || lower.indexOf("gemini-nano-banana") === 0) return "Google";
  if (lower.indexOf("veo") === 0) return "Google";
  if (lower.indexOf("gpt-image") === 0 || lower.indexOf("gpt-") === 0) return "OpenAI";
  if (/^(doubao-)?seed(ance|ream)/.test(lower)) return "ByteDance";
  if (lower.indexOf("flux") === 0) return "Black Forest Labs";
  if (lower.indexOf("qwen") === 0) return "Alibaba";
  if (lower.indexOf("grok") === 0) return "xAI";
  if (lower.indexOf("mai-") === 0) return "Microsoft";
  if (lower.indexOf("z-image") === 0) return "Tongyi";
  if (lower.indexOf("minimax") === 0) return "MiniMax";
  if (lower.indexOf("kling") === 0) return "Kuaishou";
  if (lower.indexOf("suno") === 0) return "Suno";
  if (lower.indexOf("eleven_") === 0) return "ElevenLabs";
  if (/^(s3-pro|drama-3)/.test(lower)) return "Fish Audio";
  return "";
}

function valuesOf(control) {
  return control && Array.isArray(control.values) ? control.values : [];
}

function offersValue(control, wanted) {
  return valuesOf(control).some((value) => typeof value === "string" && value.toLowerCase() === wanted);
}

// Tags are taken only from the catalog entry of this model.
function tagsOf(entry) {
  if (!entry) return [];
  const controls = entry.controls && typeof entry.controls === "object" ? entry.controls : {};
  const tags = [];
  if (REFERENCE_CONTROLS.some((name) => Boolean(controls[name]))) tags.push("refs");
  if (controls.generate_audio || controls.sound || controls.audio) tags.push("audio");
  if (Object.keys(controls).some((name) => offersValue(controls[name], "4k"))) tags.push("4k");
  if (offersValue(controls.background, "transparent")) tags.push("transparent");
  if (entry.family === "mj-v9" || (entry.family === "midjourney" && Boolean(controls.version))) tags.push("styles");
  return tags;
}

// describe(provider, kind, id) -> { id, provider, name, maker, tags }
function describe(provider, kind, rawId) {
  const id = typeof rawId === "string" ? rawId : rawId == null ? "" : String(rawId);
  const entry = id ? catalog.catalogEntry(provider, kind, id) : null;
  return {
    id: id,
    provider: provider,
    name: nameOf(id),
    maker: makerOf(id),
    tags: tagsOf(entry),
  };
}

// Same list and duplicate rules as studio.modelOptionsFor, for one provider.
function modelIdsFor(kind, provider) {
  const seen = new Set();
  const out = [];
  for (const entry of catalog.listCatalog({ kind: kind, provider: provider })) {
    const ids = Array.isArray(entry.examples) && entry.examples.length > 0 ? entry.examples : [entry.model];
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      // Keep the same aliases as studio: one Nano Banana 3 per provider.
      if (provider === "reapi" && id === "gemini-nano-banana-3") continue;
      if (provider === "cometapi" && id === "nano-banana-3") continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

// listFor(kind) -> every choosable model of that kind across providers, stable order.
function listFor(kind) {
  const out = [];
  for (const provider of catalog.PROVIDERS) {
    const usedNames = new Set();
    for (const id of modelIdsFor(kind, provider)) {
      const info = describe(provider, kind, id);
      let name = info.name;
      let count = 2;
      while (usedNames.has(name.toLowerCase())) {
        name = info.name + " (" + count + ")";
        count += 1;
      }
      usedNames.add(name.toLowerCase());
      out.push({
        key: provider + ":" + id,
        provider: provider,
        id: id,
        name: name,
        maker: info.maker,
        tags: info.tags,
      });
    }
  }
  return out;
}

function fold(value) {
  let text = String(value == null ? "" : value).toLowerCase();
  try {
    text = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  } catch (err) {
    // Host without String.normalize: plain lowercase is still useful.
  }
  return text.replace(/[\s.\-]+/g, "");
}

// search(list, text): every typed word must match name, id, maker or provider.
function search(list, text) {
  if (!Array.isArray(list)) return [];
  const words = String(text == null ? "" : text).trim().split(/\s+/).map(fold).filter(Boolean);
  if (words.length === 0) return list.slice();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const hay = fold([item.name, item.id, item.maker, item.provider].join(" "));
    if (words.every((word) => hay.indexOf(word) >= 0)) out.push(item);
  }
  return out;
}

function labelFor(providerLabel, provider) {
  if (typeof providerLabel === "function") {
    try {
      const value = providerLabel(provider);
      if (typeof value === "string" && value !== "") return value;
    } catch (err) {
      // Fall through to the provider key.
    }
  }
  if (providerLabel && typeof providerLabel === "object" && typeof providerLabel[provider] === "string" && providerLabel[provider] !== "") {
    return providerLabel[provider];
  }
  return provider;
}

// groups(list, providerLabel) -> [{ provider, label, items }] in order of appearance.
function groups(list, providerLabel) {
  if (!Array.isArray(list)) return [];
  const byProvider = new Map();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    let group = byProvider.get(item.provider);
    if (!group) {
      group = { provider: item.provider, label: labelFor(providerLabel, item.provider), items: [] };
      byProvider.set(item.provider, group);
      out.push(group);
    }
    group.items.push(item);
  }
  return out;
}

// recent(list, usedKeys, max) -> used items in the given order, no repeats, at most max.
function recent(list, usedKeys, max) {
  if (!Array.isArray(list)) return [];
  const keys = Array.isArray(usedKeys)
    ? usedKeys
    : usedKeys && typeof usedKeys !== "string" && typeof usedKeys[Symbol.iterator] === "function"
      ? Array.from(usedKeys)
      : [];
  const limit = typeof max === "number" && Number.isFinite(max) ? Math.max(0, Math.floor(max)) : keys.length;
  const byKey = new Map();
  for (const item of list) {
    if (item && typeof item.key === "string" && !byKey.has(item.key)) byKey.set(item.key, item);
  }
  const picked = new Set();
  const out = [];
  for (const key of keys) {
    if (out.length >= limit) break;
    if (typeof key !== "string" || picked.has(key)) continue;
    const item = byKey.get(key);
    if (!item) continue;
    picked.add(key);
    out.push(item);
  }
  return out;
}

module.exports = {
  describe: describe,
  listFor: listFor,
  search: search,
  groups: groups,
  recent: recent,
  TAG_KEYS: TAG_KEYS,
};
