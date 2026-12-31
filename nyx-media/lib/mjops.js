"use strict";

// Midjourney operations for reAPI (midjourney image actions and midjourney-video).
// Pure functions only: no network, no clock, no randomness, no key material, no Node APIs.
// Source: _docs/midjourney-v8.md and _docs/midjourney-v8.llms.txt.
// inpaint and modal are deliberately not exposed here.

const ACTIONS = [
  "imagine",
  "blend",
  "edits",
  "describe",
  "upscale",
  "variation",
  "high_variation",
  "low_variation",
  "reroll",
  "zoom",
  "pan",
  "remix_strong",
  "remix_subtle",
];

const FOLLOW_UPS = [
  "upscale",
  "variation",
  "high_variation",
  "low_variation",
  "reroll",
  "zoom",
  "pan",
  "remix_strong",
  "remix_subtle",
];

const IMAGINE_OPTIONS = [
  "version",
  "aspect_ratio",
  "size",
  "speed",
  "quality",
  "stylize",
  "chaos",
  "weird",
  "seed",
  "stop",
  "negative_prompt",
  "style",
  "raw",
  "draft",
  "hd",
  "tile",
  "niji",
  "content_filter",
  "image_urls",
  "sref",
  "sw",
  "cref",
  "cw",
  "dref",
  "dw",
  "iw",
  "extra",
];

const MJ_VERSIONS = ["8.2", "8.1", "7", "6.1", "6", "5.2", "5.1"];
const MJ_NIJI_VERSIONS = ["6", "6.1", "7"];
const SPEEDS = ["relax", "fast", "turbo"];
const DIRECTIONS = ["left", "right", "up", "down"];
const DIMENSIONS = ["SQUARE", "PORTRAIT", "LANDSCAPE"];
const VIDEO_TYPES = [
  "vid_1.1_i2v_480",
  "vid_1.1_i2v_720",
  "vid_1.1_i2v_start_end_480",
  "vid_1.1_i2v_start_end_720",
];
const ANIMATE_MODES = ["manual", "auto"];
const MOTIONS = ["low", "high"];
const BATCH_SIZES = [1, 2, 4];

const IMAGINE_CREDITS = { relax: 52, fast: 64, turbo: 115 };
// relax and fast share the "actions" price in the pricing list; turbo is separate.
const ACTION_CREDITS = { relax: 64, fast: 64, turbo: 115 };
const VIDEO_CREDITS = {
  "vid_1.1_i2v_480": 230,
  "vid_1.1_i2v_720": 460,
  "vid_1.1_i2v_start_end_480": 230,
  "vid_1.1_i2v_start_end_720": 460,
};

// Midjourney V9 (reAPI model id "midjourney-v9"): its own action set and price tiers.
// Source: reapi.ai/docs/midjourney-v9.md and reapi.ai/models/midjourney-v9/llms.txt.
const V9_ACTIONS = ["imagine", "upscale", "variation", "reroll", "describe"];
const V9_IMAGINE_OPTIONS = [
  "action",
  "aspect_ratio",
  "size",
  "speed",
  "hd",
  "thinking",
  "image_urls",
  "negative_prompt",
  "stylize",
  "chaos",
  "weird",
  "seed",
  "raw",
  "tile",
  "iw",
  "sref",
  "sw",
  "profile",
  "extra",
  "content_filter",
];
// imagine runs at fast only; describe adds turbo; upscale, variation and reroll take fast or relax.
const V9_SPEEDS = {
  imagine: ["fast"],
  upscale: ["fast", "relax"],
  variation: ["fast", "relax"],
  reroll: ["fast", "relax"],
  describe: ["fast", "relax", "turbo"],
};
const V9_MODES = {
  upscale: ["select", "4k"],
  variation: ["subtle", "strong"],
};
// 1 credit = $0.001; credits = ceil(tier USD * 1000).
const V9_IMAGINE_CREDITS = { standard: 58, hd: 115, thinking: 144, hdThinking: 202 };

// ---------------------------------------------------------------------------- validation

function fail(message) {
  throw new Error(message);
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

function promptOf(prompt) {
  if (typeof prompt !== "string" || prompt.trim() === "") {
    fail("prompt must be a non-empty string");
  }
  return prompt.trim();
}

function allow(options, names, where) {
  for (const name of Object.keys(options)) {
    if (!names.includes(name)) {
      fail(`unknown option "${name}" for ${where}; allowed: ${names.length > 0 ? names.join(", ") : "none"}`);
    }
  }
}

function allowFor(options, names, action, where) {
  for (const name of Object.keys(options)) {
    if (!names.includes(name)) {
      fail(
        `option "${name}" is not allowed with ${where} action "${action}"; allowed: ${names.join(", ")}`,
      );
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

function numberRange(name, value, min, max, where) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    fail(`option ${name} must be a number from ${min} to ${max} for ${where} (got ${JSON.stringify(value)})`);
  }
}

function str(name, value, where) {
  if (typeof value !== "string" || value.trim() === "") {
    fail(`option ${name} must be a non-empty string for ${where}`);
  }
}

// Same public-HTTPS rule as lib/providers.js isPublicHttpsUrl, kept local so this module is standalone.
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

function urls(name, value, min, max, where) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    fail(`option ${name} must be an array of ${min} to ${max} public HTTPS URLs for ${where}`);
  }
  for (const url of value) {
    if (!isPublicHttpsUrl(url)) {
      fail(`option ${name} accepts only public HTTPS URLs for ${where}; data: URLs and local paths are refused`);
    }
  }
}

function url(name, value, where) {
  if (!isPublicHttpsUrl(value)) {
    fail(`option ${name} accepts only a public HTTPS URL for ${where}; data: URLs and local paths are refused`);
  }
}

// ---------------------------------------------------------------------------- image actions

function startBody(base, action) {
  const body = {};
  const source = base && typeof base === "object" && !Array.isArray(base) ? base : { model: "midjourney" };
  for (const key of Object.keys(source)) {
    body[key] = source[key];
  }
  if (action !== undefined) {
    body.action = action;
  }
  return body;
}

// Structured Imagine parameters shared by imagine and edits (and, where allowed, by follow-ups).
// Field order matches the pre-existing builder for the original fields.
function applyImagineFields(body, options, where) {
  if (options.version !== undefined) {
    str("version", options.version, where);
    oneOf("version", options.version, MJ_VERSIONS, where);
    body.version = options.version;
  }
  const ratio = options.aspect_ratio !== undefined ? options.aspect_ratio : options.size;
  if (ratio !== undefined) {
    str("aspect_ratio", ratio, where);
    if (/^\d+x\d+$/i.test(ratio)) {
      fail(`option aspect_ratio takes a ratio such as "16:9", not pixels, for ${where}`);
    }
    body.size = ratio;
  }
  if (options.speed !== undefined) {
    oneOf("speed", options.speed, SPEEDS, where);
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
  if (options.sref !== undefined) {
    url("sref", options.sref, where);
    body.sref = options.sref;
  }
  if (options.sw !== undefined) {
    int("sw", options.sw, 0, 1000, where);
    body.sw = options.sw;
  }
  if (options.cref !== undefined) {
    url("cref", options.cref, where);
    body.cref = options.cref;
  }
  if (options.cw !== undefined) {
    int("cw", options.cw, 0, 100, where);
    body.cw = options.cw;
  }
  if (options.dref !== undefined) {
    url("dref", options.dref, where);
    body.dref = options.dref;
  }
  if (options.dw !== undefined) {
    numberRange("dw", options.dw, 0, 100, where);
    body.dw = options.dw;
  }
  if (options.iw !== undefined) {
    numberRange("iw", options.iw, 0, 3, where);
    body.iw = options.iw;
  }
  if (options.extra !== undefined) {
    if (typeof options.extra !== "string" || options.extra.trim() === "") {
      fail(`option extra must be a non-empty string for ${where}`);
    }
    if (options.extra.length > 500) {
      fail(`option extra must be at most 500 characters for ${where} (got ${options.extra.length})`);
    }
    body.extra = options.extra;
  }
  for (const flag of ["raw", "draft", "hd", "tile", "niji", "content_filter"]) {
    if (options[flag] !== undefined) {
      bool(flag, options[flag], where);
      body[flag] = options[flag];
    }
  }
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
}

function nonFollowupGuard(options, action, where) {
  for (const name of ["task_id", "index", "custom_id", "zoom_ratio", "direction"]) {
    if (options[name] !== undefined) {
      fail(`option ${name} is only valid with a follow-up action for ${where} (got action ${JSON.stringify(action)})`);
    }
  }
  if (options.own_prompt !== undefined) {
    fail(`option own_prompt is only valid for remix_strong, remix_subtle or midjourney-video for ${where}`);
  }
}

function imagineBody(prompt, options, base, action) {
  const where = "reapi midjourney";
  const explicit = action !== undefined;
  nonFollowupGuard(options, "imagine", where);
  allow(options, IMAGINE_OPTIONS.concat(explicit ? ["action"] : []), where);
  const body = startBody(base, explicit ? "imagine" : undefined);
  body.prompt = prompt;
  applyImagineFields(body, options, where);
  if (options.image_urls !== undefined) {
    urls("image_urls", options.image_urls, 1, 14, where);
    body.image_urls = options.image_urls;
  }
  return body;
}

function editsBody(prompt, options, base) {
  const where = "reapi midjourney";
  nonFollowupGuard(options, "edits", where);
  allow(options, IMAGINE_OPTIONS.concat(["action"]), where);
  if (options.image_urls === undefined) {
    fail(`option image_urls is required for ${where} action "edits"`);
  }
  const body = startBody(base, "edits");
  body.prompt = prompt;
  applyImagineFields(body, options, where);
  urls("image_urls", options.image_urls, 1, 14, where);
  body.image_urls = options.image_urls;
  return body;
}

function blendBody(options, base) {
  const where = "reapi midjourney";
  const allowed = ["action", "image_urls", "aspect_ratio", "size", "dimensions", "speed", "content_filter"];
  nonFollowupGuard(options, "blend", where);
  allowFor(options, allowed, "blend", where);
  if (options.image_urls === undefined) {
    fail(`option image_urls is required for ${where} action "blend"`);
  }
  urls("image_urls", options.image_urls, 2, 4, where);
  const ratio = options.aspect_ratio !== undefined ? options.aspect_ratio : options.size;
  if (ratio !== undefined) {
    str("aspect_ratio", ratio, where);
    if (/^\d+x\d+$/i.test(ratio)) {
      fail(`option aspect_ratio takes a ratio such as "16:9", not pixels, for ${where}`);
    }
  }
  if (options.dimensions !== undefined) {
    oneOf("dimensions", options.dimensions, DIMENSIONS, where);
  }
  if (options.speed !== undefined) {
    oneOf("speed", options.speed, SPEEDS, where);
  }
  if (options.content_filter !== undefined) {
    bool("content_filter", options.content_filter, where);
  }
  const body = startBody(base, "blend");
  body.image_urls = options.image_urls;
  // size overrides dimensions when both are given.
  if (ratio !== undefined) {
    body.size = ratio;
  } else if (options.dimensions !== undefined) {
    body.dimensions = options.dimensions;
  }
  if (options.speed !== undefined) {
    body.speed = options.speed;
  }
  if (options.content_filter !== undefined) {
    body.content_filter = options.content_filter;
  }
  return body;
}

function describeBody(options, base) {
  const where = "reapi midjourney";
  nonFollowupGuard(options, "describe", where);
  allowFor(options, ["action", "image_urls", "speed", "content_filter"], "describe", where);
  if (options.image_urls === undefined) {
    fail(`option image_urls is required for ${where} action "describe"`);
  }
  urls("image_urls", options.image_urls, 1, 14, where);
  if (options.speed !== undefined) {
    oneOf("speed", options.speed, SPEEDS, where);
  }
  if (options.content_filter !== undefined) {
    bool("content_filter", options.content_filter, where);
  }
  const body = startBody(base, "describe");
  body.image_urls = options.image_urls;
  if (options.speed !== undefined) {
    body.speed = options.speed;
  }
  if (options.content_filter !== undefined) {
    body.content_filter = options.content_filter;
  }
  return body;
}

function followUpBody(prompt, action, options, base) {
  const where = "reapi midjourney";
  const allowed = ["action", "task_id", "speed", "content_filter"];
  if (action === "upscale" || action === "variation" || action === "high_variation" || action === "low_variation") {
    allowed.push("index", "custom_id");
  } else if (action === "zoom") {
    allowed.push("index", "zoom_ratio");
  } else if (action === "pan") {
    allowed.push("index", "direction", "custom_id");
  } else if (action === "remix_strong" || action === "remix_subtle") {
    allowed.push("index", "own_prompt");
  }
  for (const name of Object.keys(options)) {
    if (!allowed.includes(name)) {
      if (action === "reroll" && (name === "index" || name === "custom_id")) {
        fail(
          `option ${name} is not allowed with ${where} action "reroll": reroll re-rolls the whole grid and takes no index`,
        );
      }
      fail(
        `option "${name}" is not allowed with ${where} action "${action}"; follow-up actions accept only ` +
          "task_id, index or custom_id where allowed, speed, content_filter and the fields of that action",
      );
    }
  }
  // task_id is required on every follow-up.
  if (options.task_id === undefined) {
    fail(`option task_id is required for ${where} action "${action}": it must be the id of a completed midjourney task`);
  }
  if (typeof options.task_id !== "string" || options.task_id.trim() === "") {
    fail(`option task_id must be a non-empty string for ${where} action "${action}"`);
  }
  if (options.index !== undefined) {
    int("index", options.index, 1, 4, where + " action " + action);
  }
  if (options.custom_id !== undefined) {
    str("custom_id", options.custom_id, where + " action " + action);
  }
  if (options.zoom_ratio !== undefined) {
    numberRange("zoom_ratio", options.zoom_ratio, 1, 2, where + " action " + action);
  }
  if (options.direction !== undefined) {
    oneOf("direction", options.direction, DIRECTIONS, where + " action " + action);
  }
  if (options.own_prompt !== undefined) {
    bool("own_prompt", options.own_prompt, where + " action " + action);
  }
  if (options.speed !== undefined) {
    oneOf("speed", options.speed, SPEEDS, where + " action " + action);
  }
  if (options.content_filter !== undefined) {
    bool("content_filter", options.content_filter, where + " action " + action);
  }

  const hasIndex = options.index !== undefined;
  const hasCustom = options.custom_id !== undefined;
  if (action === "upscale" || action === "variation" || action === "high_variation" || action === "low_variation") {
    if (!hasIndex && !hasCustom) {
      fail(`option index or custom_id is required for ${where} action "${action}"`);
    }
    if (hasIndex && hasCustom) {
      fail(`option custom_id replaces index for ${where} action "${action}"; give one`);
    }
  } else if (action === "zoom") {
    if (!hasIndex) {
      fail(`option index is required for ${where} action "zoom"`);
    }
  } else if (action === "pan") {
    if (!hasIndex) {
      fail(`option index is required for ${where} action "pan"`);
    }
    if (!options.direction && !hasCustom) {
      fail(`option direction or custom_id is required for ${where} action "pan"`);
    }
    if (options.direction !== undefined && hasCustom) {
      fail(`option custom_id replaces direction for ${where} action "pan"; give one`);
    }
  } else if (action === "remix_strong" || action === "remix_subtle") {
    if (!hasIndex) {
      fail(`option index is required for ${where} action "${action}"`);
    }
  }

  const body = startBody(base, action);
  body.task_id = options.task_id;
  if (hasIndex) {
    body.index = options.index;
  }
  if (hasCustom) {
    body.custom_id = options.custom_id;
  }
  if (action === "zoom" && options.zoom_ratio !== undefined) {
    body.zoom_ratio = options.zoom_ratio;
  }
  if (action === "pan" && options.direction !== undefined) {
    body.direction = options.direction;
  }
  if ((action === "remix_strong" || action === "remix_subtle") && options.own_prompt === true) {
    body.prompt = prompt;
  }
  if (options.speed !== undefined) {
    body.speed = options.speed;
  }
  if (options.content_filter !== undefined) {
    body.content_filter = options.content_filter;
  }
  return body;
}

// build(prompt, options, base): returns the complete Midjourney image request body.
// base is the initial object (default { model: "midjourney" }), copied and never mutated.
// With no action, the body is byte for byte the pre-existing imagine body.
function build(prompt, options, base) {
  const opts = optionsOf(options);
  const text = promptOf(prompt);
  const action = opts.action === undefined ? "imagine" : opts.action;
  if (!ACTIONS.includes(action)) {
    oneOf("action", opts.action, ACTIONS, "reapi midjourney");
  }
  if (action === "imagine") {
    return imagineBody(text, opts, base, opts.action);
  }
  if (action === "edits") {
    return editsBody(text, opts, base);
  }
  if (action === "blend") {
    return blendBody(opts, base);
  }
  if (action === "describe") {
    return describeBody(opts, base);
  }
  return followUpBody(text, action, opts, base);
}

// ---------------------------------------------------------------------------- video

// buildVideo(prompt, options): returns the midjourney-video request body.
// Prompt is sent with image_urls, or with task_id only when options.own_prompt === true.
function buildVideo(prompt, options) {
  const where = "reapi video midjourney-video";
  const opts = optionsOf(options);
  const allowed = [
    "image_urls",
    "task_id",
    "index",
    "own_prompt",
    "video_type",
    "animate_mode",
    "motion",
    "batch_size",
    "end_url",
    "content_filter",
  ];
  allow(opts, allowed, where);
  const hasImages = opts.image_urls !== undefined;
  const hasTask = opts.task_id !== undefined;
  if (hasImages && hasTask) {
    fail(`option image_urls and task_id are mutually exclusive for ${where}: give exactly one`);
  }
  if (!hasImages && !hasTask) {
    fail(`one of image_urls or task_id is required for ${where}`);
  }
  if (hasTask) {
    if (typeof opts.task_id !== "string" || opts.task_id.trim() === "") {
      fail(`option task_id must be a non-empty string for ${where}`);
    }
  }
  if (hasImages) {
    if (!Array.isArray(opts.image_urls) || opts.image_urls.length !== 1) {
      fail(`option image_urls must be an array of exactly 1 public HTTPS URL for ${where}`);
    }
    if (!isPublicHttpsUrl(opts.image_urls[0])) {
      fail(`option image_urls accepts only public HTTPS URLs for ${where}; data: URLs and local paths are refused`);
    }
  }
  if (opts.index !== undefined) {
    if (hasImages) {
      fail(`option index is only valid with task_id for ${where}`);
    }
    int("index", opts.index, 0, 3, where);
  }
  if (opts.own_prompt !== undefined) {
    bool("own_prompt", opts.own_prompt, where);
  }
  if (opts.video_type !== undefined) {
    oneOf("video_type", opts.video_type, VIDEO_TYPES, where);
  }
  if (opts.animate_mode !== undefined) {
    oneOf("animate_mode", opts.animate_mode, ANIMATE_MODES, where);
  }
  if (opts.animate_mode === "auto" && (!hasTask || opts.index === undefined)) {
    fail(`option animate_mode "auto" needs task_id and index for ${where}`);
  }
  if (opts.motion !== undefined) {
    oneOf("motion", opts.motion, MOTIONS, where);
  }
  if (opts.batch_size !== undefined) {
    oneOf("batch_size", opts.batch_size, BATCH_SIZES, where);
  }
  if (opts.end_url !== undefined) {
    url("end_url", opts.end_url, where);
  }
  if (opts.content_filter !== undefined) {
    bool("content_filter", opts.content_filter, where);
  }

  const sendPrompt = hasImages || opts.own_prompt === true;
  let text;
  if (sendPrompt) {
    if (typeof prompt !== "string" || prompt.trim() === "") {
      fail(`prompt must be a non-empty string for ${where} when it is sent`);
    }
    text = prompt.trim();
  }

  const body = { model: "midjourney-video" };
  if (sendPrompt) {
    body.prompt = text;
  }
  if (hasImages) {
    body.image_urls = opts.image_urls;
  } else {
    body.task_id = opts.task_id;
    if (opts.index !== undefined) {
      body.index = opts.index;
    }
  }
  if (opts.video_type !== undefined) {
    body.video_type = opts.video_type;
  }
  if (opts.animate_mode !== undefined) {
    body.animate_mode = opts.animate_mode;
  }
  if (opts.motion !== undefined) {
    body.motion = opts.motion;
  }
  if (opts.batch_size !== undefined) {
    body.batch_size = opts.batch_size;
  }
  if (opts.end_url !== undefined) {
    body.end_url = opts.end_url;
  }
  if (opts.content_filter !== undefined) {
    body.content_filter = opts.content_filter;
  }
  return body;
}

// ---------------------------------------------------------------------------- Midjourney V9

// sref: public HTTPS image URLs, numeric style codes or "random"; one value or an array of them.
function v9Sref(value, where) {
  const list = Array.isArray(value) ? value : [value];
  if (list.length === 0) {
    fail(`option sref must not be empty for ${where}`);
  }
  for (const item of list) {
    if (typeof item !== "string" || item.trim() === "") {
      fail(`option sref must be a non-empty string or an array of them for ${where}`);
    }
    if (item === "random" || /^\d+$/.test(item)) {
      continue;
    }
    if (!isPublicHttpsUrl(item)) {
      fail(`option sref accepts only public HTTPS URLs, numeric style codes or "random" for ${where}`);
    }
  }
  return Array.isArray(value) ? value.slice() : value;
}

// buildV9(prompt, options): returns the midjourney-v9 request body.
// imagine needs a prompt; upscale, variation and reroll need parent_task_id (task_id is its alias);
// describe needs exactly one image URL. V8-only controls (version, niji, quality, draft, cref, dref,
// stop, pan, zoom, remix, quality) are refused by the allow lists.
function buildV9(prompt, options) {
  const where = "reapi midjourney-v9";
  const opts = optionsOf(options);
  const action = opts.action === undefined ? "imagine" : opts.action;
  oneOf("action", action, V9_ACTIONS, where);
  const body = { model: "midjourney-v9" };
  if (opts.action !== undefined) {
    body.action = action;
  }
  if (action === "imagine") {
    allow(opts, V9_IMAGINE_OPTIONS, where);
    if (typeof prompt !== "string" || prompt.trim() === "") {
      fail(`prompt must be a non-empty string for ${where} action "imagine"`);
    }
    body.prompt = prompt.trim();
    const ratio = opts.aspect_ratio !== undefined ? opts.aspect_ratio : opts.size;
    if (ratio !== undefined) {
      str("aspect_ratio", ratio, where);
      if (/^\d+x\d+$/i.test(ratio)) {
        fail(`option aspect_ratio takes a ratio such as "16:9", not pixels, for ${where}`);
      }
      body.size = ratio;
    }
    if (opts.speed !== undefined) {
      oneOf("speed", opts.speed, V9_SPEEDS.imagine, where);
      body.speed = opts.speed;
    }
    if (opts.stylize !== undefined) {
      int("stylize", opts.stylize, 0, 1000, where);
      body.stylize = opts.stylize;
    }
    if (opts.chaos !== undefined) {
      int("chaos", opts.chaos, 0, 100, where);
      body.chaos = opts.chaos;
    }
    if (opts.weird !== undefined) {
      int("weird", opts.weird, 0, 3000, where);
      body.weird = opts.weird;
    }
    if (opts.seed !== undefined) {
      int("seed", opts.seed, 0, 4294967295, where);
      body.seed = opts.seed;
    }
    if (opts.negative_prompt !== undefined) {
      str("negative_prompt", opts.negative_prompt, where);
      body.negative_prompt = opts.negative_prompt;
    }
    if (opts.iw !== undefined) {
      numberRange("iw", opts.iw, 0, 3, where);
      body.iw = opts.iw;
    }
    if (opts.sref !== undefined) {
      body.sref = v9Sref(opts.sref, where);
    }
    if (opts.sw !== undefined) {
      int("sw", opts.sw, 0, 1000, where);
      body.sw = opts.sw;
    }
    if (opts.profile !== undefined) {
      str("profile", opts.profile, where);
      body.profile = opts.profile;
    }
    if (opts.extra !== undefined) {
      if (typeof opts.extra !== "string" || opts.extra.trim() === "") {
        fail(`option extra must be a non-empty string for ${where}`);
      }
      if (opts.extra.length > 500) {
        fail(`option extra must be at most 500 characters for ${where} (got ${opts.extra.length})`);
      }
      body.extra = opts.extra;
    }
    for (const flag of ["hd", "thinking", "raw", "tile", "content_filter"]) {
      if (opts[flag] !== undefined) {
        bool(flag, opts[flag], where);
        body[flag] = opts[flag];
      }
    }
    if (opts.image_urls !== undefined) {
      // The V9 page gives no cap; the same 14 references as the midjourney V8 model are accepted.
      urls("image_urls", opts.image_urls, 1, 14, where);
      body.image_urls = opts.image_urls;
    }
    return body;
  }
  if (action === "describe") {
    allowFor(opts, ["action", "image_urls", "speed", "content_filter"], "describe", where);
    if (opts.image_urls === undefined) {
      fail(`option image_urls is required for ${where} action "describe"`);
    }
    if (!Array.isArray(opts.image_urls) || opts.image_urls.length !== 1) {
      fail(`option image_urls must be an array of exactly 1 public HTTPS URL for ${where} action "describe"`);
    }
    urls("image_urls", opts.image_urls, 1, 1, where);
    body.image_urls = opts.image_urls;
    if (opts.speed !== undefined) {
      oneOf("speed", opts.speed, V9_SPEEDS.describe, where);
      body.speed = opts.speed;
    }
    if (opts.content_filter !== undefined) {
      bool("content_filter", opts.content_filter, where);
      body.content_filter = opts.content_filter;
    }
    return body;
  }
  const allowed = ["action", "parent_task_id", "task_id", "speed", "content_filter"];
  if (action === "upscale" || action === "variation") {
    allowed.push("index", "mode");
  }
  allowFor(opts, allowed, action, where);
  if (opts.parent_task_id !== undefined && opts.task_id !== undefined) {
    fail(`option task_id is an alias for parent_task_id for ${where} action "${action}"; give one`);
  }
  const parent = opts.parent_task_id !== undefined ? opts.parent_task_id : opts.task_id;
  if (parent === undefined) {
    fail(
      `option parent_task_id is required for ${where} action "${action}": it must be the id of a completed midjourney-v9 task`,
    );
  }
  if (typeof parent !== "string" || parent.trim() === "") {
    fail(`option parent_task_id must be a non-empty string for ${where} action "${action}"`);
  }
  body.parent_task_id = parent;
  if (action === "upscale" || action === "variation") {
    if (opts.index === undefined) {
      fail(`option index is required for ${where} action "${action}" (1 to 4)`);
    }
    int("index", opts.index, 1, 4, where + ` action ${action}`);
    body.index = opts.index;
    const mode = opts.mode === undefined ? V9_MODES[action][0] : opts.mode;
    oneOf("mode", mode, V9_MODES[action], where + ` action ${action}`);
    body.mode = mode;
  }
  if (opts.speed !== undefined) {
    oneOf("speed", opts.speed, V9_SPEEDS[action], where);
    body.speed = opts.speed;
  }
  if (opts.content_filter !== undefined) {
    bool("content_filter", opts.content_filter, where);
    body.content_filter = opts.content_filter;
  }
  return body;
}

// ---------------------------------------------------------------------------- credits

// Pricing from the live llms.txt list (1 credit = $0.001).
// describe, blend and edits are not priced unambiguously there, so they return null.
function credits(kind, options) {
  const opts = optionsOf(options);
  if (kind === "image") {
    const action = opts.action === undefined ? "imagine" : opts.action;
    if (!ACTIONS.includes(action)) {
      oneOf("action", opts.action, ACTIONS, "reapi midjourney credits");
    }
    const speed = opts.speed === undefined ? "relax" : opts.speed;
    oneOf("speed", speed, SPEEDS, "reapi midjourney credits");
    if (action === "imagine") {
      return IMAGINE_CREDITS[speed];
    }
    if (action === "describe" || action === "blend" || action === "edits") {
      return null;
    }
    return ACTION_CREDITS[speed];
  }
  if (kind === "video") {
    const videoType = opts.video_type === undefined ? "vid_1.1_i2v_480" : opts.video_type;
    oneOf("video_type", videoType, VIDEO_TYPES, "reapi video midjourney-video credits");
    const batch = opts.batch_size === undefined ? 1 : opts.batch_size;
    oneOf("batch_size", batch, BATCH_SIZES, "reapi video midjourney-video credits");
    return VIDEO_CREDITS[videoType] * batch;
  }
  fail(`kind must be "image" or "video" for credits (got ${JSON.stringify(kind)})`);
}

// Midjourney V9 credits from the live model page (1 credit = $0.001).
// imagine tiers come from hd and thinking; upscale select is 12 and 4k is 144; variation is 64.
// reroll inherits its parent's tier (unknown here) and describe has no unambiguous price, so both return null.
function creditsV9(options) {
  const where = "reapi midjourney-v9 credits";
  const opts = optionsOf(options);
  const action = opts.action === undefined ? "imagine" : opts.action;
  oneOf("action", action, V9_ACTIONS, where);
  if (action === "imagine") {
    const hd = opts.hd === true;
    const thinking = opts.thinking === true;
    if (hd && thinking) return V9_IMAGINE_CREDITS.hdThinking;
    if (hd) return V9_IMAGINE_CREDITS.hd;
    if (thinking) return V9_IMAGINE_CREDITS.thinking;
    return V9_IMAGINE_CREDITS.standard;
  }
  if (action === "upscale") {
    const mode = opts.mode === undefined ? "select" : opts.mode;
    oneOf("mode", mode, V9_MODES.upscale, where);
    return mode === "4k" ? 144 : 12;
  }
  if (action === "variation") {
    const mode = opts.mode === undefined ? "subtle" : opts.mode;
    oneOf("mode", mode, V9_MODES.variation, where);
    return 64;
  }
  return null;
}

module.exports = {
  ACTIONS,
  V9_ACTIONS,
  build,
  buildV9,
  buildVideo,
  credits,
  creditsV9,
};
