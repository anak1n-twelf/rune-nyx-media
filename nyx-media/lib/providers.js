"use strict";

// Pure request builders for nyx-media: no network, no clock, no randomness, no key material.
// Source: the reAPI and CometAPI API references, checked against their documentation.
// A claim the reference does not settle is marked UNVERIFIED, and no value is guessed for it.

const PROVIDERS = ["reapi", "cometapi", "openai", "google"];
const KINDS = ["image", "video", "music"];
// What every builder shows in place of the key: a builder never sees or returns one.
const REDACTED = "Bearer <redacted>";

// Both reAPI hosts answer; this is the one in production use.
const DEFAULTS = {
  reapi: "https://reapi.ai/api/v1",
  cometapi: "https://api.cometapi.com",
  openai: "https://api.openai.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
};

// Test-only overrides: NYX_BASE_REAPI, NYX_BASE_COMETAPI, NYX_BASE_OPENAI point a check run at a local mock
// (http://127.0.0.1, localhost or [::1] only; any other value is ignored).
// A real run has none set and uses DEFAULTS. UNVERIFIED: whether the Rune runtime exposes `process`; when it
// does not, the defaults are simply used.
function baseUrl(name) {
  const fallback = DEFAULTS[name];
  let value = "";
  try {
    if (typeof process !== "undefined" && process.env) {
      value = process.env["NYX_BASE_" + name.toUpperCase()] || "";
    }
  } catch (err) {
    value = "";
  }
  // Only a local mock on this machine is accepted, so an environment variable can never send a key elsewhere.
  if (typeof value !== "string" || !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?(\/[^\s]*)?$/i.test(value.trim())) {
    return fallback;
  }
  return value.trim().replace(/\/+$/, "");
}

// The bases in use: the real URLs unless a test overrode them.
const BASE_URLS = {
  reapi: baseUrl("reapi"),
  cometapi: baseUrl("cometapi"),
  openai: baseUrl("openai"),
  google: baseUrl("google"),
};
const REAPI = BASE_URLS.reapi;
const COMET = BASE_URLS.cometapi;
const OPENAI = BASE_URLS.openai;
const GOOGLE = BASE_URLS.google;
// Fresh for every body, and checked against the values: with a fixed one a prompt could close its own part and add a
// field (a longer video than the one approved).
function freshBoundary(values) {
  for (;;) {
    let token = "";
    while (token.length < 32) {
      token += Math.floor(Math.random() * 36).toString(36);
    }
    const boundary = "nyx-media-" + token;
    if (!values.some((value) => value.includes(boundary))) {
      return boundary;
    }
  }
}

// ---------------------------------------------------------------------------- validation

function fail(message) {
  throw new Error(message);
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

function oneOf(name, value, values, where) {
  if (!values.includes(value)) {
    fail(`option ${name} must be one of ${values.join(", ")} for ${where} (got ${JSON.stringify(value)})`);
  }
}

function bool(name, value, where) {
  if (typeof value !== "boolean") {
    fail(`option ${name} must be a boolean for ${where} (got ${JSON.stringify(value)})`);
  }
}

function int(name, value, min, max, where) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    fail(`option ${name} must be an integer from ${min} to ${max} for ${where} (got ${JSON.stringify(value)})`);
  }
}

function str(name, value, where) {
  if (typeof value !== "string" || value.trim() === "") {
    fail(`option ${name} must be a non-empty string for ${where}`);
  }
}

// A reference URL is public only when it is HTTPS with a public host: FQDN or public IP literal, no
// userinfo, no loopback/private/link-local/reserved address and no intranet name. Providers fetch these
// server-side, so "https://" alone is not enough (https://127.0.0.1/... or https://user:pass@host/... pass a
// scheme check but are not public references). Parsed by hand so the check does not depend on a URL global.
function isPublicHttpsUrl(value) {
  if (typeof value !== "string" || value === "" || /\s/.test(value)) {
    return false;
  }
  const match = /^https:\/\/([^/?#]+)/i.exec(value);
  if (!match) {
    return false;
  }
  const authority = match[1];
  if (authority === "" || authority.indexOf("@") >= 0) {
    return false;
  }
  let host = "";
  let port = "";
  if (authority.charAt(0) === "[") {
    const close = authority.indexOf("]");
    if (close < 0) {
      return false;
    }
    host = authority.slice(1, close).toLowerCase();
    const rest = authority.slice(close + 1);
    if (rest !== "") {
      if (!/^:\d{1,5}$/.test(rest)) {
        return false;
      }
      port = rest.slice(1);
    }
    if (host === "" || !/^[0-9a-f:]+$/.test(host)) {
      return false;
    }
    const first = host.split(":")[0];
    const firstValue = first === "" ? 0 : parseInt(first, 16);
    // Only global unicast (2000::/3) is public; loopback, link-local, unique-local and the documentation
    // range 2001:db8::/32 are not.
    if (!(firstValue >= 0x2000 && firstValue <= 0x3fff)) {
      return false;
    }
    if (host.indexOf("2001:db8:") === 0 || host.indexOf("2001:0db8:") === 0) {
      return false;
    }
  } else {
    if (authority.indexOf("[") >= 0 || authority.indexOf("]") >= 0) {
      return false;
    }
    const parts = authority.split(":");
    if (parts.length > 2) {
      return false;
    }
    host = parts[0].toLowerCase().replace(/\.$/, "");
    port = parts.length === 2 ? parts[1] : "";
    if (port !== "" && !/^\d{1,5}$/.test(port)) {
      return false;
    }
    if (
      host === "" ||
      host === "localhost" ||
      /\.(localhost|local|internal|lan|home|corp|intranet|localdomain)$/.test(host)
    ) {
      return false;
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      if (ipv4.slice(1).some((part) => Number(part) > 255 || (part.length > 1 && part.charAt(0) === "0"))) {
        return false;
      }
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      const c = Number(ipv4[3]);
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        a >= 224 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254) ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 198 && (b === 18 || b === 19)) ||
        (a === 192 && b === 0 && c === 2) ||
        (a === 198 && b === 51 && c === 100) ||
        (a === 203 && b === 0 && c === 113)
      ) {
        return false;
      }
    } else {
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
        return false;
      }
      const labels = host.split(".");
      if (labels.length < 2) {
        return false;
      }
      if (!labels.every((label) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label))) {
        return false;
      }
      if (!/[a-z]/.test(labels[labels.length - 1])) {
        return false;
      }
    }
  }
  if (port !== "") {
    const portNumber = Number(port);
    if (!(portNumber >= 1 && portNumber <= 65535)) {
      return false;
    }
  }
  return true;
}

// reAPI accepts only public HTTPS URLs as references: no uploads, and data: URLs are refused.
function urls(name, value, max, where) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    fail(`option ${name} must be an array of 1 to ${max} public HTTPS URLs for ${where}`);
  }
  for (const url of value) {
    if (!isPublicHttpsUrl(url)) {
      fail(`option ${name} accepts only public HTTPS URLs for ${where}; data: URLs and local paths are refused`);
    }
  }
}

// ---------------------------------------------------------------------------- reAPI

const MJ_VERSIONS = ["8.2", "8.1", "7", "6.1", "6", "5.2", "5.1"];
const MJ_NIJI_VERSIONS = ["6", "6.1", "7"];

function reapiMidjourney(prompt, options) {
  const where = "reapi midjourney";
  allow(
    options,
    ["version", "aspect_ratio", "size", "speed", "quality", "stylize", "chaos", "weird", "seed",
      "negative_prompt", "style", "stop", "raw", "draft", "hd", "tile", "niji", "content_filter", "image_urls"],
    where,
  );
  const body = { model: "midjourney", prompt };
  if (options.version !== undefined) {
    str("version", options.version, where);
    oneOf("version", options.version, MJ_VERSIONS, where);
    body.version = options.version;
  }
  // The reference says the default version is 8.1 and a v3 correction says 8.2: UNVERIFIED, so none is sent.
  const ratio = options.aspect_ratio !== undefined ? options.aspect_ratio : options.size;
  if (ratio !== undefined) {
    str("aspect_ratio", ratio, where);
    if (/^\d+x\d+$/i.test(ratio)) {
      fail(`option aspect_ratio takes a ratio such as "16:9", not pixels, for ${where}`);
    }
    // `aspect_ratio` travels to Midjourney as `size`.
    body.size = ratio;
  }
  if (options.speed !== undefined) {
    oneOf("speed", options.speed, ["relax", "fast", "turbo"], where);
    body.speed = options.speed;
  }
  if (options.quality !== undefined) {
    oneOf("quality", options.quality, [0.25, 0.5, 1, 2], where);
    body.quality = options.quality;
  }
  if (options.stylize !== undefined) {
    int("stylize", options.stylize, 0, 1000, where);
    body.stylize = options.stylize;
  }
  if (options.chaos !== undefined) {
    int("chaos", options.chaos, 0, 100, where);
    body.chaos = options.chaos;
  }
  if (options.weird !== undefined) {
    int("weird", options.weird, 0, 3000, where);
    body.weird = options.weird;
  }
  if (options.seed !== undefined) {
    int("seed", options.seed, 0, 4294967295, where);
    body.seed = options.seed;
  }
  if (options.stop !== undefined) {
    int("stop", options.stop, 10, 100, where);
    body.stop = options.stop;
  }
  if (options.negative_prompt !== undefined) {
    str("negative_prompt", options.negative_prompt, where);
    body.negative_prompt = options.negative_prompt;
  }
  if (options.style !== undefined) {
    str("style", options.style, where);
    body.style = options.style;
  }
  for (const flag of ["raw", "draft", "hd", "tile", "niji", "content_filter"]) {
    if (options[flag] !== undefined) {
      bool(flag, options[flag], where);
      body[flag] = options[flag];
    }
  }
  if (options.image_urls !== undefined) {
    urls("image_urls", options.image_urls, 14, where);
    body.image_urls = options.image_urls;
  }
  // Rules the reference checks before sending (§2.1). They need an explicit version: the default is not settled.
  if (body.niji === true) {
    if (body.version === undefined) {
      fail(`option niji needs an explicit version for ${where}: one of ${MJ_NIJI_VERSIONS.join(", ")}`);
    }
    oneOf("version", body.version, MJ_NIJI_VERSIONS, where + " with niji");
  }
  if (body.hd === true) {
    if (body.version === undefined) {
      fail(`option hd needs an explicit version for ${where}: 8.1 or 8.2`);
    }
    oneOf("version", body.version, ["8.1", "8.2"], where + " with hd");
  }
  if (body.draft === true) {
    if (body.version === undefined) {
      fail(`option draft needs an explicit version for ${where}: 7 or later`);
    }
    oneOf("version", body.version, ["7", "8.1", "8.2"], where + " with draft");
  }
  return body;
}

function reapiNanoBanana(prompt, options) {
  const where = "reapi nano-banana-2.1";
  allow(options, ["aspect_ratio", "resolution", "thinking_level", "google_search", "image_urls"], where);
  const body = { model: "nano-banana-2.1", prompt };
  if (options.aspect_ratio !== undefined) {
    str("aspect_ratio", options.aspect_ratio, where);
    body.aspect_ratio = options.aspect_ratio;
  }
  if (options.resolution !== undefined) {
    oneOf("resolution", options.resolution, ["1k", "2k", "4k"], where);
    body.resolution = options.resolution;
  }
  if (options.thinking_level !== undefined) {
    // UNVERIFIED: the reference names this field but not its values, so it passes through unchecked.
    body.thinking_level = options.thinking_level;
  }
  if (options.google_search !== undefined) {
    bool("google_search", options.google_search, where);
    body.google_search = options.google_search;
  }
  if (options.image_urls !== undefined) {
    urls("image_urls", options.image_urls, 14, where);
    body.image_urls = options.image_urls;
  }
  return body;
}

// Nano Banana 3 (reAPI /models/nano-banana-3/llms.txt): wire ids nano-banana-3 (standard, per-image)
// and nano-banana-3-official (token billed). Same generations endpoint and task poll as the other reAPI images.
function reapiNanoBanana3(prompt, options, wireModel) {
  const where = "reapi " + wireModel;
  allow(options, [
    "task", "aspect_ratio", "resolution", "image_urls", "background", "output_format",
    "mask_url", "video_urls", "google_search", "google_image_search", "thinking_level",
  ], where);
  const body = { model: wireModel, prompt };
  if (options.task !== undefined) {
    oneOf("task", options.task, ["generate", "upscale", "svg_layering"], where);
    body.task = options.task;
  }
  if (options.aspect_ratio !== undefined) {
    oneOf("aspect_ratio", options.aspect_ratio, [
      "auto", "1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5",
      "5:4", "8:1", "9:16", "16:9", "21:9",
    ], where);
    body.aspect_ratio = options.aspect_ratio;
  }
  if (options.resolution !== undefined) {
    oneOf("resolution", options.resolution, ["1k", "2k", "4k", "8k"], where);
    body.resolution = options.resolution;
  }
  if (options.image_urls !== undefined) {
    urls("image_urls", options.image_urls, 14, where);
    body.image_urls = options.image_urls;
  }
  if (options.background !== undefined) {
    oneOf("background", options.background, ["auto", "opaque", "transparent"], where);
    body.background = options.background;
  }
  if (options.output_format !== undefined) {
    oneOf("output_format", options.output_format, ["png", "jpeg"], where);
    body.output_format = options.output_format;
  }
  if (options.mask_url !== undefined) {
    urls("mask_url", [options.mask_url], 1, where);
    body.mask_url = options.mask_url;
  }
  if (options.video_urls !== undefined) {
    urls("video_urls", options.video_urls, 10, where);
    body.video_urls = options.video_urls;
  }
  for (const name of ["google_search", "google_image_search"]) {
    if (options[name] !== undefined) {
      bool(name, options[name], where);
      body[name] = options[name];
    }
  }
  if (options.thinking_level !== undefined) {
    oneOf("thinking_level", options.thinking_level, ["minimal", "medium", "high"], where);
    body.thinking_level = options.thinking_level;
  }
  return body;
}
// The image family reAPI answers for this milestone: the gpt-image line (gpt-image-2.4, gpt-image-2.6-flare,
// gpt-image-2.6-fast, ...). midjourney and the nano-banana builders never reach this one.
const REAPI_IMAGE_MODEL = /^gpt-image-\d+(\.\d+)*(-[a-z0-9]+)*$/i;

function reapiImageBody(model, prompt, options) {
  const where = "reapi image " + model;
  if (!REAPI_IMAGE_MODEL.test(model)) {
    fail(
      `unsupported reapi image model ${JSON.stringify(model)}; known: the gpt-image family ` +
        "(such as gpt-image-2.4, gpt-image-2.6-flare), midjourney, nano-banana-2.1, nano-banana-3",
    );
  }
  allow(options, ["size", "quality", "complexity", "background", "output_format", "image_urls", "mask_url"], where);
  const body = { model, prompt };
  // Editing: the reference images are public HTTPS URLs (1 to 16). mask_url is a PNG URL whose alpha marks the area
  // to repaint (reAPI GPT Image docs, /models/gpt-image-2-5/llms.txt). Both go to the same generations endpoint.
  if (options.image_urls !== undefined) {
    urls("image_urls", options.image_urls, 16, where);
    body.image_urls = options.image_urls;
  }
  if (options.mask_url !== undefined) {
    if (options.image_urls === undefined) {
      fail(`option mask_url needs image_urls for ${where}: a mask repaints one of the reference images`);
    }
    urls("mask_url", [options.mask_url], 1, where);
    body.mask_url = options.mask_url;
  }
  if (options.size !== undefined) {
    if (typeof options.size !== "string" || !/^(auto|\d+x\d+)$/i.test(options.size)) {
      fail(`option size must be "auto" or WIDTHxHEIGHT for ${where}`);
    }
    body.size = options.size;
  }
  // The reference names these fields for this family without listing every value, so they pass through.
  for (const name of ["quality", "complexity"]) {
    if (options[name] !== undefined) {
      body[name] = options[name];
    }
  }
  if (options.background !== undefined) {
    oneOf("background", options.background, ["auto", "opaque", "transparent"], where);
    body.background = options.background;
  }
  if (options.output_format !== undefined) {
    // Values taken from the CometAPI gpt-image-2 section: UNVERIFIED for reAPI.
    oneOf("output_format", options.output_format, ["png", "jpeg", "webp"], where);
    body.output_format = options.output_format;
  }
  // The reference sends n:1 for this family.
  body.n = 1;
  return body;
}

function reapiVideoBody(model, prompt, options) {
  const where = "reapi video " + model;

  if (model === "doubao-seedance-2.5-face") {
    allow(options, ["size", "resolution", "duration", "generate_audio", "output_format", "image_urls"], where);
    const body = { model, prompt };
    if (options.size !== undefined) {
      oneOf("size", options.size, ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], where);
      body.size = options.size;
    }
    if (options.resolution !== undefined) {
      oneOf("resolution", options.resolution, ["480p", "720p", "1080p"], where);
      body.resolution = options.resolution;
    }
    if (options.duration !== undefined) {
      if (options.duration !== -1) {
        int("duration", options.duration, 4, 30, where);
      }
      body.duration = options.duration;
    }
    if (options.generate_audio !== undefined) {
      bool("generate_audio", options.generate_audio, where);
      body.generate_audio = options.generate_audio;
    }
    if (options.output_format !== undefined) {
      oneOf("output_format", options.output_format, ["mp4", "mov"], where);
      body.output_format = options.output_format;
    }
    if (options.image_urls !== undefined) {
      urls("image_urls", options.image_urls, 1, where);
      body.image_urls = options.image_urls;
    }
    return body;
  }

  // Seedance 2.6 and 2.6 Flash (live contracts fetched from reapi.ai/models/seedance-2-6 and
  // /seedance-2-6-flash on 2026-12-18). Both share the same generations endpoint and task poll;
  // generate_audio defaults to true upstream. Flash caps references lower and stops at 1080p.
  if (model === "seedance-2-6" || model === "seedance-2-6-flash") {
    const flash = model === "seedance-2-6-flash";
    allow(
      options,
      ["duration", "resolution", "size", "generate_audio", "image_urls", "video_urls", "audio_urls",
        "omni_reference_task_type"],
      where,
    );
    const body = { model, prompt };
    if (options.duration !== undefined) {
      int("duration", options.duration, 4, 30, where);
      body.duration = options.duration;
    }
    if (options.resolution !== undefined) {
      oneOf("resolution", options.resolution, flash ? ["720p", "1080p"] : ["720p", "1080p", "4k"], where);
      body.resolution = options.resolution;
    }
    if (options.size !== undefined) {
      oneOf("size", options.size, ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], where);
      body.size = options.size;
    }
    if (options.generate_audio !== undefined) {
      bool("generate_audio", options.generate_audio, where);
      body.generate_audio = options.generate_audio;
    }
    if (options.image_urls !== undefined) {
      urls("image_urls", options.image_urls, flash ? 10 : 30, where);
      body.image_urls = options.image_urls;
    }
    if (options.video_urls !== undefined) {
      urls("video_urls", options.video_urls, flash ? 5 : 10, where);
      body.video_urls = options.video_urls;
    }
    if (options.audio_urls !== undefined) {
      urls("audio_urls", options.audio_urls, flash ? 5 : 10, where);
      body.audio_urls = options.audio_urls;
    }
    if (options.omni_reference_task_type !== undefined) {
      oneOf("omni_reference_task_type", options.omni_reference_task_type, ["auto", "reference", "edit", "extend"], where);
      body.omni_reference_task_type = options.omni_reference_task_type;
    }
    return body;
  }

  // Meta Muse Video 2 (live contract fetched from reapi.ai/models/muse-video-2 on 2026-12-18).
  // muse-video without the -2 suffix is a different model and is not mapped to this branch.
  if (model === "muse-video-2") {
    allow(options, ["duration", "resolution", "aspect_ratio", "image_urls", "generation_type", "audio"], where);
    const body = { model, prompt };
    if (options.duration !== undefined) {
      int("duration", options.duration, 4, 30, where);
      body.duration = options.duration;
    }
    if (options.resolution !== undefined) {
      oneOf("resolution", options.resolution, ["720p", "auto"], where);
      body.resolution = options.resolution;
    }
    if (options.aspect_ratio !== undefined) {
      oneOf(
        "aspect_ratio",
        options.aspect_ratio,
        ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "auto"],
        where,
      );
      body.aspect_ratio = options.aspect_ratio;
    }
    if (options.image_urls !== undefined) {
      urls("image_urls", options.image_urls, 10, where);
      body.image_urls = options.image_urls;
    }
    if (options.generation_type !== undefined) {
      oneOf("generation_type", options.generation_type, ["frame", "first_frame", "reference", "r2v"], where);
      body.generation_type = options.generation_type;
    }
    if (options.audio !== undefined) {
      bool("audio", options.audio, where);
      body.audio = options.audio;
    }
    return body;
  }

  if (/^veo3\.1/.test(model)) {
    const official = /-official$/.test(model);
    // v3: veo3.1-fast is silent; audio exists only on the -official channels, where generate_audio defaults to false.
    if (!official && options.generate_audio !== undefined) {
      fail(`model ${model} is silent for ${where}; use veo3.1-fast-official or veo3.1-quality-official for audio`);
    }
    allow(options, official ? ["aspect_ratio", "resolution", "generate_audio"] : ["aspect_ratio", "resolution"], where);
    const body = { model, prompt };
    if (options.aspect_ratio !== undefined) {
      oneOf("aspect_ratio", options.aspect_ratio, ["16:9", "9:16"], where);
      body.aspect_ratio = options.aspect_ratio;
    }
    if (options.resolution !== undefined) {
      oneOf("resolution", options.resolution, ["720p", "1080p", "4k"], where);
      body.resolution = options.resolution;
    }
    if (options.generate_audio !== undefined) {
      bool("generate_audio", options.generate_audio, where);
      body.generate_audio = options.generate_audio;
    }
    return body;
  }

  if (model === "kling-3-0") {
    allow(options, ["aspect_ratio", "duration", "mode", "sound"], where);
    const body = { model, prompt };
    if (options.aspect_ratio !== undefined) {
      oneOf("aspect_ratio", options.aspect_ratio, ["16:9", "9:16", "1:1"], where);
      body.aspect_ratio = options.aspect_ratio;
    }
    if (options.duration !== undefined) {
      int("duration", options.duration, 3, 15, where);
      body.duration = options.duration;
    }
    if (options.mode !== undefined) {
      oneOf("mode", options.mode, ["std", "pro", "4k"], where);
      body.mode = options.mode;
    }
    if (options.sound !== undefined) {
      bool("sound", options.sound, where);
      body.sound = options.sound;
    }
    return body;
  }

  // Kling 4.5 Preview (live contract fetched from reapi.ai/models/kling-4-5-preview/llms.txt on
  // 2026-12-16). Audio is always included (stereo) and cannot be turned off; image_with_roles exists
  // upstream but is not wired here: first_frame_image/last_frame_image/image_urls cover the same shapes.
  if (model === "kling-4-5-preview") {
    allow(
      options,
      ["aspect_ratio", "duration", "resolution", "image_urls", "first_frame_image", "last_frame_image"],
      where,
    );
    const hasImage =
      options.image_urls !== undefined ||
      options.first_frame_image !== undefined ||
      options.last_frame_image !== undefined;
    if (hasImage && options.aspect_ratio !== undefined) {
      fail(`option aspect_ratio is text-to-video only for ${where}: the provider refuses it with any image input`);
    }
    if (
      options.image_urls !== undefined &&
      (options.first_frame_image !== undefined || options.last_frame_image !== undefined)
    ) {
      fail(`option image_urls is mutually exclusive with first_frame_image and last_frame_image for ${where}`);
    }
    if (options.last_frame_image !== undefined && options.first_frame_image === undefined) {
      fail(`option last_frame_image needs first_frame_image for ${where}`);
    }
    const body = { model, prompt };
    // Draft default: resolution 480p is always sent unless another is asked for, because the provider's
    // own default is 1080p. 720p and 4k are refused upstream; the value is case-sensitive.
    if (options.resolution !== undefined) {
      oneOf("resolution", options.resolution, ["480p", "1080p"], where);
      body.resolution = options.resolution;
    } else {
      body.resolution = "480p";
    }
    if (options.duration !== undefined) {
      int("duration", options.duration, 3, 45, where);
      body.duration = options.duration;
    }
    if (options.aspect_ratio !== undefined) {
      oneOf("aspect_ratio", options.aspect_ratio, ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"], where);
      body.aspect_ratio = options.aspect_ratio;
    }
    if (options.image_urls !== undefined) {
      urls("image_urls", options.image_urls, 2, where);
      body.image_urls = options.image_urls;
    }
    if (options.first_frame_image !== undefined) {
      urls("first_frame_image", [options.first_frame_image], 1, where);
      body.first_frame_image = options.first_frame_image;
    }
    if (options.last_frame_image !== undefined) {
      urls("last_frame_image", [options.last_frame_image], 1, where);
      body.last_frame_image = options.last_frame_image;
    }
    return body;
  }

  fail(
    `unsupported reapi video model ${JSON.stringify(model)}; known: doubao-seedance-2.5-face, ` +
      "seedance-2-6, seedance-2-6-flash, muse-video-2, veo3.1-fast, veo3.1-fast-official, " +
      "veo3.1-quality-official, kling-4-5-preview, kling-3-0",
  );
}

// ---------------------------------------------------------------------------- reAPI music (Suno)

// Builders only: no POST, no poll, no generation happens in this module.
//
// Result shape, documented here and never fetched: output.audio_urls[] is index-aligned with
// output.tracks[] (id, url, title, duration, tags, lyrics), and a finished Suno job always returns two
// tracks. Post-processing must pair them by index, not by position in a sorted list.
//
// UNVERIFIED: every character limit below (3000, 5000, 1000, 80, 256, 500) comes from an earlier production
// adapter, not from re-running them against the live API. The same is true of sound_key:
// the reference only says "from Cm to B", so major and minor spellings are both accepted here.
const SUNO_VERSIONS = ["V6", "V6_MINI", "V6_WILD"];
// Upstream fails for these, so they are refused before the request exists.
const SUNO_RETIRED = ["V4", "V5"];
const SOUND_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const SOUND_KEYS = ["Any"].concat(SOUND_NOTES, SOUND_NOTES.map((note) => note + "m"));
const SUNO_SONG_BUDGET_S = 1800;
const SUNO_SOUNDS_BUDGET_S = 900;

function sunoVersion(value, where) {
  if (typeof value !== "string" || value.trim() === "") {
    fail(`option version must be a non-empty string for ${where}`);
  }
  if (SUNO_RETIRED.includes(value)) {
    fail(
      `version ${value} is refused for ${where}: Suno fails on V4 and V5; use one of ${SUNO_VERSIONS.join(", ")}`,
    );
  }
  oneOf("version", value, SUNO_VERSIONS, where);
  return value;
}

function required(name, where) {
  fail(`option ${name} is required for ${where}`);
}

// A trimmed, non-empty string capped at `max` characters.
function capped(name, value, max, where) {
  if (typeof value !== "string" || value.trim() === "") {
    fail(`option ${name} must be a non-empty string for ${where}`);
  }
  const text = value.trim();
  if (text.length > max) {
    fail(`option ${name} must be at most ${max} characters for ${where} (got ${text.length})`);
  }
  return text;
}

// A number from 0 to 1 with at most two decimals.
function unit(name, value, where) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    fail(`option ${name} must be a number from 0 to 1 for ${where} (got ${JSON.stringify(value)})`);
  }
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-9) {
    fail(`option ${name} takes at most 2 decimals for ${where} (got ${JSON.stringify(value)})`);
  }
  return value;
}

function sunoSongBody(prompt, options) {
  const where = "reapi music suno-music";
  allow(
    options,
    ["version", "custom_mode", "instrumental", "style", "title", "negative_tags", "vocal_gender",
      "style_weight", "weirdness_constraint", "audio_weight", "persona_id", "persona_model", "duration"],
    where,
  );
  // model, version, custom_mode and instrumental are required, so none of them is defaulted here.
  if (options.version === undefined) {
    required("version", where + ": one of " + SUNO_VERSIONS.join(", "));
  }
  if (options.custom_mode === undefined) {
    required("custom_mode", where);
  }
  bool("custom_mode", options.custom_mode, where);
  if (options.instrumental === undefined) {
    required("instrumental", where);
  }
  bool("instrumental", options.instrumental, where);
  const custom = options.custom_mode;
  const instrumental = options.instrumental;

  const body = {
    model: "suno-music",
    version: sunoVersion(options.version, where),
    custom_mode: custom,
    instrumental: instrumental,
  };

  // In custom mode the prompt is the lyrics; in inspiration mode it is only an idea.
  const promptMax = custom ? 5000 : 3000;
  const promptNeeded = !custom || !instrumental;
  if (prompt === undefined || prompt === null || (typeof prompt === "string" && prompt.trim() === "")) {
    if (promptNeeded) {
      fail(
        custom
          ? `prompt is required for ${where} in custom mode unless instrumental is true`
          : `prompt is required for ${where} in inspiration mode`,
      );
    }
  } else {
    body.prompt = capped("prompt", prompt, promptMax, where);
  }

  if (custom) {
    // Both are required in custom mode; in inspiration mode they are ignored, so they are simply not sent.
    body.style = capped("style", options.style, 1000, where);
    body.title = capped("title", options.title, 80, where);
  }

  if (options.negative_tags !== undefined) {
    body.negative_tags = capped("negative_tags", options.negative_tags, 1000, where);
  }
  if (options.vocal_gender !== undefined) {
    if (!custom) {
      fail(`option vocal_gender is custom mode only for ${where}`);
    }
    oneOf("vocal_gender", options.vocal_gender, ["m", "f"], where);
    body.vocal_gender = options.vocal_gender;
  }
  for (const name of ["style_weight", "weirdness_constraint", "audio_weight"]) {
    if (options[name] !== undefined) {
      body[name] = unit(name, options[name], where);
    }
  }
  if (options.persona_id !== undefined || options.persona_model !== undefined) {
    if (options.persona_id === undefined || options.persona_model === undefined) {
      fail(`options persona_id and persona_model must be given together for ${where}`);
    }
    body.persona_id = capped("persona_id", options.persona_id, 256, where);
    oneOf("persona_model", options.persona_model, ["style_persona", "voice_persona"], where);
    body.persona_model = options.persona_model;
  }
  if (options.duration !== undefined) {
    if (!custom) {
      fail(`option duration is custom mode only for ${where}; omit it to let Suno choose`);
    }
    int("duration", options.duration, 10, 360, where);
    body.duration = options.duration;
  }
  return body;
}

function sunoSoundsBody(prompt, options) {
  const where = "reapi music suno-sounds";
  allow(options, ["version", "sound_loop", "sound_tempo", "sound_key", "grab_lyrics"], where);
  if (options.version === undefined) {
    required("version", where + ": one of " + SUNO_VERSIONS.join(", "));
  }
  if (prompt === undefined || prompt === null || (typeof prompt === "string" && prompt.trim() === "")) {
    required("prompt", where + ", the sound to generate");
  }
  const body = {
    model: "suno-sounds",
    version: sunoVersion(options.version, where),
    prompt: capped("prompt", prompt, 500, where),
  };
  if (options.sound_loop !== undefined) {
    bool("sound_loop", options.sound_loop, where);
    body.sound_loop = options.sound_loop;
  }
  if (options.sound_tempo !== undefined) {
    int("sound_tempo", options.sound_tempo, 1, 300, where);
    body.sound_tempo = options.sound_tempo;
  }
  if (options.sound_key !== undefined) {
    // UNVERIFIED: see the note above; "Any" and the major/minor spellings are the whole accepted set here.
    oneOf("sound_key", options.sound_key, SOUND_KEYS, where);
    body.sound_key = options.sound_key;
  }
  if (options.grab_lyrics !== undefined) {
    bool("grab_lyrics", options.grab_lyrics, where);
    body.grab_lyrics = options.grab_lyrics;
  }
  return body;
}

// ---------------------------------------------------------------------------- CometAPI

const GPT_IMAGE_SIZES = [
  "auto", "1024x1024", "1536x1024", "1024x1536", "2048x2048", "2048x1152", "3840x2160", "2160x3840",
];

function cometImageBody(model, prompt, options) {
  const where = "cometapi image " + model;
  // The gpt-image-2.6 family returns a fixed square and refuses `size` (reference §3.1).
  if (/^gpt-image-2\.6/i.test(model) && options.size !== undefined) {
    fail(`model ${model} takes no size for ${where}: it returns a fixed square`);
  }
  allow(options, ["size", "quality", "output_format", "background"], where);
  const body = { model, prompt };
  if (options.size !== undefined) {
    oneOf("size", options.size, GPT_IMAGE_SIZES, where);
    body.size = options.size;
  }
  if (options.quality !== undefined) {
    oneOf("quality", options.quality, ["auto", "low", "medium", "high"], where);
    body.quality = options.quality;
  }
  if (options.output_format !== undefined) {
    oneOf("output_format", options.output_format, ["png", "jpeg", "webp"], where);
    body.output_format = options.output_format;
  }
  if (options.background !== undefined) {
    oneOf("background", options.background, ["auto", "opaque", "transparent"], where);
    body.background = options.background;
  }
  // No `n` and no `response_format`: the reference says neither is sent for this family.
  return body;
}

function cometNanoBananaBody(model, prompt, options) {
  const where = "cometapi image " + model;
  allow(options, ["aspect_ratio", "resolution", "image_urls", "background", "output_format"], where);
  const body = { model, prompt };
  if (options.aspect_ratio !== undefined) {
    // UNVERIFIED: CometAPI documents aspect ratio for this model without listing every value.
    str("aspect_ratio", options.aspect_ratio, where);
    body.aspect_ratio = options.aspect_ratio;
  }
  if (options.resolution !== undefined) {
    // UNVERIFIED: the 1K/2K/4K/8K tiers are documented without a value list, so any string passes through.
    str("resolution", options.resolution, where);
    body.resolution = options.resolution;
  }
  if (options.image_urls !== undefined) {
    urls("image_urls", options.image_urls, 14, where);
    body.image_urls = options.image_urls;
  }
  if (options.background !== undefined) {
    oneOf("background", options.background, ["auto", "opaque", "transparent"], where);
    body.background = options.background;
  }
  if (options.output_format !== undefined) {
    oneOf("output_format", options.output_format, ["png", "jpeg", "webp"], where);
    body.output_format = options.output_format;
  }
  return body;
}

function cometSeedreamBody(model, prompt, options) {
  const where = "cometapi seedream " + model;
  if (options.image_urls !== undefined) {
    fail(`seedream references are not implemented by CometAPI, so image_urls is refused for ${where}`);
  }
  allow(options, ["size", "output_format", "watermark"], where);
  const body = { model, prompt, async: true, response_format: "url" };
  if (options.size !== undefined) {
    // UNVERIFIED: the reference shows "2K" once and lists no set of values, so any string passes through.
    str("size", options.size, where);
    body.size = options.size;
  }
  if (options.output_format !== undefined) {
    oneOf("output_format", options.output_format, ["png", "jpeg", "webp"], where);
    body.output_format = options.output_format;
  }
  if (options.watermark !== undefined) {
    bool("watermark", options.watermark, where);
    body.watermark = options.watermark;
  }
  return body;
}

function cometFluxBody(model, prompt, options) {
  const where = "cometapi flux " + model;
  allow(options, [], where);
  // UNVERIFIED: only the URL and the poll come from the reference; its body fields are not documented.
  return { model, prompt };
}

function cometKlingBody(model, prompt, options) {
  const where = "cometapi kling " + model;
  if (options.image !== undefined) {
    fail(`image-to-video is the separate Kling endpoint /kling/v1/videos/image2video, not supported yet, for ${where}`);
  }
  allow(options, ["aspect_ratio", "duration", "mode", "sound"], where);
  const body = { model_name: model, prompt };
  if (options.aspect_ratio !== undefined) {
    str("aspect_ratio", options.aspect_ratio, where);
    body.aspect_ratio = options.aspect_ratio;
  }
  if (options.duration !== undefined) {
    // Kling takes duration as text (reference §3.6). UNVERIFIED: the reference gives no allowed set.
    const seconds = String(options.duration);
    if (!/^\d+$/.test(seconds)) {
      fail(`option duration must be a whole number of seconds for ${where}`);
    }
    body.duration = seconds;
  }
  if (options.mode !== undefined) {
    oneOf("mode", options.mode, ["std", "pro"], where);
    body.mode = options.mode;
  }
  if (options.sound !== undefined) {
    // Kling takes sound as text, not a boolean.
    if (typeof options.sound === "boolean") {
      body.sound = options.sound ? "on" : "off";
    } else {
      oneOf("sound", options.sound, ["on", "off"], where);
      body.sound = options.sound;
    }
  }
  return body;
}

// Kling 4.x rides CometAPI's model-routes, not the legacy /kling/v1 route: the model id travels in the
// URL path (POST /text-to-video/{model} or /image-to-video/{model}), never in the body, and the poll is
// GET /tasks?task_ids={id}. UNVERIFIED: the model-routes docs stop at kling-4.0 and the live
// api.cometapi.com/api/models lists kling-4.5 as upcoming (2026-12-16), so the value sets below mirror
// the 4.0 schema (durations 3-30 there, aspects 21:9/16:9/9:16/1:1, resolutions 720p/1080p) widened
// with the reAPI kling-4-5-preview contract (3-45 s, 480p). The draft default is 480p per the user's
// rule; 480p is NOT in the documented enum, so if CometAPI refuses it the job fails cleanly and 720p
// is the documented fallback. Duration travels as a JSON number here, unlike the legacy route's text.
function cometKling4Body(wire, prompt, options) {
  const where = "cometapi kling " + wire;
  const withImage = options.image !== undefined;
  allow(options, ["image", "aspect_ratio", "duration", "resolution"], where);
  if (withImage && options.aspect_ratio !== undefined) {
    fail(`option aspect_ratio is text-to-video only for ${where}: the provider refuses it with an image input`);
  }
  const settings = {};
  if (options.resolution !== undefined) {
    // UNVERIFIED for 4.5: the documented enum is 720p/1080p/4k on the 4.0 and older models.
    oneOf("resolution", options.resolution, ["480p", "720p", "1080p"], where);
    settings.resolution = options.resolution;
  } else {
    settings.resolution = "480p";
  }
  if (options.duration !== undefined) {
    int("duration", options.duration, 3, 45, where);
    settings.duration = options.duration;
  }
  if (!withImage && options.aspect_ratio !== undefined) {
    oneOf("aspect_ratio", options.aspect_ratio, ["21:9", "16:9", "9:16", "1:1"], where);
    settings.aspect_ratio = options.aspect_ratio;
  }
  if (withImage) {
    urls("image", [options.image], 1, where);
    // The route requires a first_frame entry; the prompt entry is optional but always present here.
    return {
      contents: [
        { type: "prompt", text: prompt },
        { type: "first_frame", url: options.image },
      ],
      settings,
    };
  }
  return { prompt, settings };
}

function multipart(fields) {
  const boundary = freshBoundary(Object.keys(fields).map((name) => String(fields[name])));
  const lines = [];
  for (const [name, value] of Object.entries(fields)) {
    lines.push("--" + boundary);
    lines.push(`Content-Disposition: form-data; name="${name}"`);
    lines.push("");
    lines.push(String(value));
  }
  lines.push("--" + boundary + "--");
  lines.push("");
  return { body: lines.join("\r\n"), boundary: boundary };
}

// Seedance 2.6 shares this multipart form with 2.5, minimax and veo. UNVERIFIED: CometAPI's public model
// catalog lists seedance-2.6 as upcoming (catalog id seedance-2.6, code seedance-2-6) with no endpoint or API
// doc yet (2026-12-18). The launch specs drop 480p (720p/1080p/4K); seconds 4-30 and pixel size mirror the
// Seedance 2.5 branch until CometAPI publishes its own table.
function cometVideoForm(model, prompt, options) {
  const where = "cometapi video " + model;
  if (options.audio !== undefined) {
    fail(`audio cannot be switched off for ${where}: these models always produce sound`);
  }
  if (options.image_url !== undefined || options.input_reference !== undefined) {
    fail(`a first frame needs a multipart file part, which is not supported yet, for ${where}`);
  }
  const veo = /^veo3\.1/.test(model);
  const minimax = /^minimax-h3/.test(model);
  allow(options, ["seconds", "size"], where);
  const fields = { model, prompt };
  if (options.seconds !== undefined) {
    if (veo) {
      oneOf("seconds", options.seconds, [4, 6, 8], where);
    } else if (minimax) {
      oneOf("seconds", options.seconds, [5, 10, 15], where);
    } else {
      int("seconds", options.seconds, 4, 30, where);
    }
    fields.seconds = options.seconds;
  }
  if (options.size !== undefined) {
    if (veo) {
      // For veo, `size` is the aspect ratio, not pixels (reference §3.5).
      // UNVERIFIED: a v3 correction says the public docs list pixels; the live catalog wins until checked.
      oneOf("size", options.size, ["16:9", "9:16"], where);
    } else if (typeof options.size !== "string" || !/^\d+x\d+$/.test(options.size)) {
      fail(`option size must be pixels such as 1280x720 for ${where}`);
    }
    fields.size = options.size;
  }
  return multipart(fields);
}

// ---------------------------------------------------------------------------- OpenAI

function openaiImageBody(model, prompt, options) {
  const where = "openai image " + model;
  if (model === "gpt-image-1") {
    fail(`model gpt-image-1 closed on 2026-10-23; use gpt-image-2 for ${where}`);
  }
  allow(options, ["size", "quality", "output_format"], where);
  const body = { model, prompt };
  if (options.size !== undefined) {
    oneOf("size", options.size, GPT_IMAGE_SIZES, where);
    body.size = options.size;
  }
  if (options.quality !== undefined) {
    oneOf("quality", options.quality, ["auto", "low", "medium", "high"], where);
    body.quality = options.quality;
  }
  if (options.output_format !== undefined) {
    oneOf("output_format", options.output_format, ["png", "jpeg", "webp"], where);
    body.output_format = options.output_format;
  }
  // `response_format` is never sent: GPT Image models return b64_json and do not accept it.
  // UNVERIFIED: the reference documents this shape through CometAPI, not api.openai.com itself.
  return body;
}

const LOCAL_IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;

function isLocalImagePath(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed === "" || /[\r\n'"]/.test(trimmed) || trimmed.includes("..")) return false;
  if (!LOCAL_IMAGE_EXT.test(trimmed)) return false;
  // Two leading separators name a network share: reading one would sign in to another computer.
  if (/^[\\/]{2}/.test(trimmed)) return false;
  return /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith("/");
}

function googleImageList(name, value, where, max) {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) {
    fail(`option ${name} must be an array of 1 to ${max} items for ${where}`);
  }
  return value.map((item) => {
    if (
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      typeof item.mime_type === "string" &&
      typeof item.data === "string" &&
      item.data.length > 0
    ) {
      return { mime_type: item.mime_type, data: item.data };
    }
    if (isLocalImagePath(item)) {
      return item.trim();
    }
    if (!isPublicHttpsUrl(item)) {
      fail(`option ${name} entries must be public HTTPS URLs or local image paths for ${where}`);
    }
    return item;
  });
}

function googleImageBody(model, prompt, options) {
  const where = "google image " + model;
  allow(options, ["aspect_ratio", "resolution", "image_urls"], where);
  const imageConfig = {};
  if (options.aspect_ratio !== undefined) {
    oneOf(
      "aspect_ratio",
      options.aspect_ratio,
      ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9", "1:4", "4:1", "1:8", "8:1"],
      where,
    );
    imageConfig.aspectRatio = options.aspect_ratio;
  }
  if (options.resolution !== undefined) {
    const raw = typeof options.resolution === "string" ? options.resolution.trim().toUpperCase() : options.resolution;
    oneOf("resolution", raw, ["512", "1K", "2K", "4K", "8K"], where);
    imageConfig.imageSize = raw;
  }
  const parts = [];
  if (options.image_urls !== undefined) {
    const imgs = googleImageList("image_urls", options.image_urls, where, 6);
    for (const item of imgs) {
      if (item && typeof item === "object") {
        parts.push({ inlineData: { mimeType: item.mime_type, data: item.data } });
      } else if (isLocalImagePath(item)) {
        parts.push({ local_path: item });
      } else {
        parts.push({ fileData: { fileUri: item } });
      }
    }
  }
  parts.push({ text: prompt });
  const generationConfig = { responseModalities: ["TEXT", "IMAGE"] };
  if (Object.keys(imageConfig).length > 0) {
    generationConfig.imageConfig = imageConfig;
  }
  return {
    contents: [{ role: "user", parts: parts }],
    generationConfig: generationConfig,
  };
}

function googleOmniVideoBody(model, prompt, options) {
  const where = "google video " + model;
  allow(options, ["aspect_ratio", "duration", "resolution", "image_urls"], where);
  const videoConfig = {};
  if (options.aspect_ratio !== undefined) {
    oneOf("aspect_ratio", options.aspect_ratio, ["16:9", "9:16"], where);
    videoConfig.aspect_ratio = options.aspect_ratio;
  }
  if (options.duration !== undefined) {
    int("duration", options.duration, 3, 15, where);
    videoConfig.duration = options.duration;
  }
  if (options.resolution !== undefined) {
    oneOf("resolution", options.resolution, ["360p", "720p", "1080p", "4k"], where);
    videoConfig.resolution = options.resolution;
  }
  let input = prompt;
  if (options.image_urls !== undefined) {
    const imgs = googleImageList("image_urls", options.image_urls, where, 6);
    if (imgs.length > 0) {
      input = imgs
        .map((item) => {
          if (item && typeof item === "object") {
            return { type: "image", mime_type: item.mime_type, data: item.data };
          }
          if (isLocalImagePath(item)) {
            return { type: "image", local_path: item };
          }
          return { type: "image", uri: item };
        })
        .concat([{ type: "text", text: prompt }]);
    }
  }
  const body = {
    model: model,
    input: input,
    background: true,
  };
  if (Object.keys(videoConfig).length > 0) {
    body.generation_config = videoConfig;
  }
  return body;
}

function googleVideoBody(model, prompt, options) {
  const where = "google video " + model;
  allow(options, ["aspect_ratio", "duration", "resolution"], where);
  const parameters = { sampleCount: 1 };
  if (options.aspect_ratio !== undefined) {
    oneOf("aspect_ratio", options.aspect_ratio, ["16:9", "9:16"], where);
    parameters.aspectRatio = options.aspect_ratio;
  }
  if (options.duration !== undefined) {
    int("duration", options.duration, 4, 8, where);
    parameters.durationSeconds = options.duration;
  }
  if (options.resolution !== undefined) {
    oneOf("resolution", options.resolution, ["720p", "1080p"], where);
    parameters.resolution = options.resolution;
  }
  return {
    instances: [{ prompt: prompt }],
    parameters: parameters,
  };
}

// ---------------------------------------------------------------------------- entry point

// The poll URL a job is checked with, without needing a body or a key. buildRequest uses it, and
// nyx_media_job_status asks for it by provider, kind and model, so there is one source of truth.
// UNVERIFIED: the CometAPI poll URL of each model family (the reference gives them, the live API was not called).
function pollUrlFor(provider, kind, model) {
  if (provider === "reapi") {
    return { method: "GET", url: REAPI + "/tasks/{id}" };
  }
  if (provider === "cometapi") {
    if (kind === "image") {
      if (/^seedream/i.test(model)) {
        return { method: "GET", url: COMET + "/v1/images/generations/{id}" };
      }
      if (/^flux/i.test(model)) {
        return { method: "GET", url: COMET + "/flux/v1/get_result?id={id}" };
      }
      // The openai-image family answers in the POST: no poll.
      return null;
    }
    if (/^kling/i.test(model)) {
      if (/^kling-4(?:[.-]5)$/.test(model)) {
        // The model-routes families poll one task endpoint with the id as a query parameter.
        return { method: "GET", url: COMET + "/tasks?task_ids={id}" };
      }
      return { method: "GET", url: COMET + "/kling/v1/videos/text2video/{id}" };
    }
    if (/^(seedance|minimax-h3|veo3\.1)/.test(model)) {
      return { method: "GET", url: COMET + "/v1/videos/{id}" };
    }
    return null;
  }
  // OpenAI answers in the POST.
  if (provider === "google") {
    if (kind === "video") {
      if (typeof model === "string" && /^veo-/i.test(model.trim())) {
        // The operation's full name is models/{model}/operations/{id}; the job keeps its last part only.
        return { method: "GET", url: GOOGLE + "/models/" + encodeURIComponent(model.trim()) + "/operations/{id}" };
      }
      return { method: "GET", url: GOOGLE + "/interactions/{id}" };
    }
    return null;
  }
  return null;
}

function jsonHeaders() {
  return { Authorization: REDACTED, "Content-Type": "application/json" };
}

function multipartHeaders(boundary) {
  return { Authorization: REDACTED, "Content-Type": `multipart/form-data; boundary=${boundary}` };
}

function buildRequest(input) {
  if (!input || typeof input !== "object") {
    fail("input must be an object with provider, kind, model and prompt");
  }
  const provider = input.provider;
  if (!PROVIDERS.includes(provider)) {
    fail(`unknown provider ${JSON.stringify(provider)}; use one of ${PROVIDERS.join(", ")}`);
  }
  const kind = input.kind;
  if (!KINDS.includes(kind)) {
    fail(`unknown kind ${JSON.stringify(kind)}; use image, video or music`);
  }
  let model = input.model;
  if (typeof model !== "string" || model.trim() === "") {
    fail("model must be a non-empty string");
  }
  // A reAPI catalog id carries the provider prefix (reapi-gpt-image-2.6-flare, reapi-suno-music), and the
  // vendor name is what the body's `model` field takes, so the prefix is dropped here. A bare vendor name is
  // accepted unchanged. Every model the builders know is still checked after the prefix is gone.
  if (provider === "reapi" && model.slice(0, 6) === "reapi-") {
    model = model.slice(6);
    if (model.trim() === "") {
      fail("model must be a non-empty string after the reapi- catalog prefix");
    }
  }
  // Music is the one kind whose prompt may be absent: an instrumental custom song needs none.
  const prompt = kind === "music" ? input.prompt : promptOf(input.prompt);
  const options = optionsOf(input.options);
  if (provider === "openai" && kind === "video") {
    fail("openai supports images only in nyx-media");
  }
  if (kind === "music" && provider !== "reapi") {
    fail(`${provider} has no music models in nyx-media: music is reapi Suno only (suno-music, suno-sounds)`);
  }

  let url;
  let headers = jsonHeaders();
  let body;
  let budgetSeconds;

  if (provider === "reapi") {
    if (kind === "image") {
      url = REAPI + "/images/generations";
      if (model === "midjourney") {
        body = reapiMidjourney(prompt, options);
      } else if (model === "nano-banana-2.1") {
        body = reapiNanoBanana(prompt, options);
      } else if (model === "gemini-nano-banana-3") {
        // The cross-provider name; the reAPI wire id drops the gemini- prefix.
        body = reapiNanoBanana3(prompt, options, "nano-banana-3");
      } else if (model === "nano-banana-3" || model === "nano-banana-3-official") {
        body = reapiNanoBanana3(prompt, options, model);
      } else {
        body = reapiImageBody(model, prompt, options);
      }
    } else if (kind === "video") {
      url = REAPI + "/videos/generations";
      body = reapiVideoBody(model, prompt, options);
    } else {
      url = REAPI + "/audio/generations";
      if (model === "suno-music") {
        body = sunoSongBody(prompt, options);
        budgetSeconds = SUNO_SONG_BUDGET_S;
      } else if (model === "suno-sounds") {
        body = sunoSoundsBody(prompt, options);
        budgetSeconds = SUNO_SOUNDS_BUDGET_S;
      } else {
        fail(
          `unsupported reapi music model ${JSON.stringify(model)}; known: suno-music (songs), ` +
            "suno-sounds (sound effects)",
        );
      }
    }
  } else if (provider === "cometapi") {
    if (kind === "image") {
      url = COMET + "/v1/images/generations";
      if (/^seedream/i.test(model)) {
        body = cometSeedreamBody(model, prompt, options);
      } else if (/^flux/i.test(model)) {
        // Flux lives off the /v1 root (reference §3.2).
        url = COMET + "/flux/v1/" + model;
        body = cometFluxBody(model, prompt, options);
      } else if (model === "gemini-nano-banana-3" || model === "nano-banana-3") {
        // CometAPI lists this model as gemini-nano-banana-3; accept the short name too.
        body = cometNanoBananaBody("gemini-nano-banana-3", prompt, options);
      } else {
        // The openai-image family answers in the POST: no poll.
        body = cometImageBody(model, prompt, options);
      }
    } else if (/^kling-4(?:[.-]5)$/.test(model)) {
      // Kling 4.x model-routes: the model id rides in the URL path, never in the body. kling-4-5 is an
      // accepted alias for the wire id kling-4.5 (api.cometapi.com/api/models carries both forms).
      const wire = model === "kling-4-5" ? "kling-4.5" : model;
      url =
        options.image !== undefined
          ? COMET + "/image-to-video/" + wire
          : COMET + "/text-to-video/" + wire;
      body = cometKling4Body(wire, prompt, options);
    } else if (/^kling/i.test(model)) {
      if (/^kling-4/.test(model)) {
        fail(
          `cometapi kling 4.x uses the model-routes and only kling-4.5 is wired, got ${JSON.stringify(model)}`,
        );
      }
      url = COMET + "/kling/v1/videos/text2video";
      body = cometKlingBody(model, prompt, options);
    } else if (/^(seedance|minimax-h3|veo3\.1)/.test(model)) {
      // Seedance 2.6: the dash code seedance-2-6 is accepted as an alias and normalized to the catalog id
      // seedance-2.6, like kling-4-5 -> kling-4.5. UNVERIFIED: upcoming model, no API doc yet.
      if (/^seedance-2[.-]6$/.test(model)) {
        model = "seedance-2.6";
      }
      url = COMET + "/v1/videos";
      const form = cometVideoForm(model, prompt, options);
      body = form.body;
      headers = multipartHeaders(form.boundary);
    } else {
      fail(
        `unsupported cometapi video model ${JSON.stringify(model)}; known: seedance-2-5, seedance-2.6, ` +
          "minimax-h3, minimax-h3-max, veo3.1, veo3.1-fast, kling-4.5, kling-*",
      );
    }
  } else if (provider === "google") {
    if (kind === "image") {
      if (!/^gemini-[a-z0-9.-]+$/i.test(model)) {
        fail(`unsupported google image model ${JSON.stringify(model)}; known: gemini-3.1-flash-image-preview, gemini-3-pro-image-preview, gemini-2.5-flash-image`);
      }
      url = GOOGLE + "/models/" + model + ":generateContent";
      body = googleImageBody(model, prompt, options);
      headers = { "Content-Type": "application/json", "x-goog-api-key": "<redacted>" };
    } else if (kind === "video") {
      if (/^gemini-omni-[a-z0-9.-]+$/i.test(model)) {
        url = GOOGLE + "/interactions";
        body = googleOmniVideoBody(model, prompt, options);
        headers = { "Content-Type": "application/json", "x-goog-api-key": "<redacted>" };
      } else if (/^veo-[a-z0-9.-]+$/i.test(model)) {
        url = GOOGLE + "/models/" + model + ":predictLongRunning";
        body = googleVideoBody(model, prompt, options);
        headers = { "Content-Type": "application/json", "x-goog-api-key": "<redacted>" };
      } else {
        fail(`unsupported google video model ${JSON.stringify(model)}; known: gemini-omni-1.2-flash`);
      }
    } else {
      fail("google does not have a music model in nyx-media; music is reapi only");
    }
  } else {
    url = OPENAI + "/images/generations";
    body = openaiImageBody(model, prompt, options);
  }

  const poll = pollUrlFor(provider, kind, model);
  const request = { provider, kind, model, method: "POST", url, headers, body, poll };
  // Only music states its poll budget: 1800 s for a song, 900 s for a sound.
  if (budgetSeconds !== undefined) {
    request.budgetSeconds = budgetSeconds;
  }
  return request;
}

module.exports = {
  buildRequest,
  pollUrlFor,
  isPublicHttpsUrl,
  isLocalImagePath,
  PROVIDERS,
  KINDS,
  REDACTED,
  BASE_URLS,
  SUNO_VERSIONS,
  SOUND_KEYS,
};
