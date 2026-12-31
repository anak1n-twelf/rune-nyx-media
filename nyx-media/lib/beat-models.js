"use strict";

// BeatAPI: the few models worth having there for their price. One POST per kind of media, one GET for any task. This file checks a request, writes its body and says what it costs. Pure: no network.
// Options, rules and prices from api.beatapi.io/v1/media/models and /v1/pricing, read 2026-12-29. What is refused here
// would be an HTTP 400 there, which is not charged.

const { validateControl } = require("./reapi-models");

const PATHS = { image: "/v1/images/tasks", video: "/v1/videos/tasks" };
// The edge in front of the API refuses some default clients by name (HTTP 403, "error code: 1010").
const USER_AGENT = "nyx-media";

const MODELS = {
  "mj-v9": {
    kind: "image",
    promptMax: 2048,
    controls: {
      aspect_ratio: {
        type: "enum",
        values: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9", "9:21", "5:4", "4:5", "2:1", "1:2"],
        default: "1:1",
      },
      quality: { type: "enum", values: ["standard", "hd", "4k"], default: "standard" },
      // One beside a prompt; only a blend takes up to five.
      image_urls: { type: "url-list", field: "images", max: 5, beside: 1 },
      action: { type: "enum", values: ["generate", "variation", "blend"], default: "generate" },
      task_id: { type: "string", field: "source_task_id" },
      index: { type: "integer", min: 1, max: 4 },
    },
    notes: [
      "standard (about 1K) and hd (about 2K) return four images; 4k returns one, about 6K on the long side",
      "one image_url goes with a prompt as an image prompt; action blend mixes 2 to 5 images without one",
      "action variation makes four new images from one of a finished job: task_id and index 1-4",
      "--sref, --sw, --s, --c, --seed, --no, --tile, --weird, --raw and --iw go in the prompt; --v, --niji, --hd, --fast, --cref and --oref are refused",
    ],
  },
  "muse-image-2": {
    kind: "image",
    promptMax: 32000,
    controls: {
      aspect_ratio: { type: "enum", values: ["auto", "1:1", "16:9", "9:16", "4:3", "3:4"], default: "auto" },
      image_urls: { type: "url-list", field: "images", max: 10 },
    },
    notes: ["one image per request at the model's own size; image_urls are pictures it is made from, or edits"],
  },
  "muse-video-2": {
    kind: "video",
    promptMax: 32000,
    controls: {
      aspect_ratio: { type: "enum", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"], default: "16:9" },
      duration: { type: "integer", min: 4, max: 30, default: 10 },
      generate_audio: { type: "boolean", default: true },
      audio_prompt: { type: "string", maxLength: 2000 },
      task_type: { type: "enum", values: ["auto", "reference", "edit", "extend"], default: "auto" },
      image_urls: { type: "url-list", field: "reference_images", max: 20 },
      video_urls: { type: "url-list", field: "reference_videos", max: 5 },
      audio_urls: { type: "url-list", field: "reference_audios", max: 5 },
    },
    notes: [
      "720p with sound; image_urls guide the video, they are not its first or last frame",
      "at most 20 references together; task_type edit or extend works on video_urls",
      "scenes and keyframes are not offered",
    ],
  },
  "seedance-2.6-flash": {
    kind: "video",
    promptMax: 5000,
    frames: true,
    second: { "480p": 0.315005 / 8, "720p": 0.653112 / 8, "1080p": 1.313172 / 8 },
    controls: {
      aspect_ratio: { type: "enum", values: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"], default: "adaptive" },
      resolution: { type: "enum", values: ["480p", "720p", "1080p"], default: "720p" },
      duration: { type: "integer", min: 4, max: 30, default: 5 },
      generate_audio: { type: "boolean", default: true },
      task_type: { type: "enum", values: ["auto", "reference", "edit", "extend"], default: "auto" },
      seed: { type: "integer", min: -1, max: 4294967295 },
      first_frame_image: { type: "url" },
      last_frame_image: { type: "url" },
      image_urls: { type: "url-list", field: "reference_images", max: 10 },
      video_urls: { type: "url-list", field: "reference_videos", max: 5 },
      audio_urls: { type: "url-list", field: "reference_audios", max: 5 },
    },
    notes: ["a first/last frame or references, not both; a reference video is charged on top, by its length"],
  },
  happywan: {
    kind: "video",
    promptMax: 20000,
    frames: true,
    second: { "480p": 0.0353, "720p": 0.0706, "1080p": 0.1412 },
    controls: {
      aspect_ratio: { type: "enum", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"] },
      resolution: { type: "enum", values: ["480p", "720p", "1080p"], default: "720p" },
      duration: { type: "integer", min: 4, max: 45, default: 5 },
      generate_audio: { type: "boolean", default: true },
      task_type: { type: "enum", values: ["auto", "reference", "edit", "extend"], default: "auto" },
      seed: { type: "integer", min: 0, max: 2147483647 },
      first_frame_image: { type: "url" },
      last_frame_image: { type: "url" },
      image_urls: { type: "url-list", field: "reference_images", max: 50 },
      video_urls: { type: "url-list", field: "reference_videos", max: 10 },
      audio_urls: { type: "url-list", field: "reference_audios", max: 10 },
    },
    notes: [
      "a first/last frame or references, not both; a reference video is charged on top, by its length",
      "task_type edit keeps the length and shape of its video: no duration or aspect_ratio; extend takes no aspect_ratio",
    ],
  },
  "kling-v4.5-preview": {
    kind: "video",
    promptMax: 22000,
    frames: true,
    second: { "480p": 0.049, "1080p": 0.1576 },
    controls: {
      aspect_ratio: { type: "enum", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], default: "16:9" },
      resolution: { type: "enum", values: ["480p", "1080p"], default: "1080p" },
      duration: { type: "integer", min: 4, max: 45, default: 5 },
      generate_audio: { type: "boolean", default: true },
      first_frame_image: { type: "url" },
      last_frame_image: { type: "url" },
      image_urls: { type: "url-list", field: "reference_images", max: 9 },
      task_id: { type: "string", field: "draft_task_id" },
    },
    notes: [
      "480p is a draft, not a finished video; options { task_id } of your own draft (7 days, once) makes its 1080p final, charged apart",
      "a first/last frame or reference images, not both",
    ],
  },
};

const FOUR_OR_ONE = { standard: 0.085, hd: 0.085, "4k": 0.1 };
const VIDEO_SECOND = 0.01;
const FRAMES = ["first_frame_image", "last_frame_image"];
const REFUSED_FLAGS = /(^|\s)--(v|version|niji|fast|relax|turbo|hd|draft|q|quality|oref|cref|stop|p|profile|bs|repeat|r|edit|stealth|public)(?=\s|$)/i;

function fail(message) {
  throw new Error(message);
}

function has(model) {
  return typeof model === "string" && Object.prototype.hasOwnProperty.call(MODELS, model);
}

function isMidjourney(model) {
  return model === "mj-v9";
}

function checkMidjourney(opts, prompt) {
  const action = opts.action || "generate";
  const count = opts.image_urls ? opts.image_urls.length : 0;
  if (action === "variation") {
    if (!opts.task_id || opts.index === undefined) fail("action variation needs task_id (a finished job) and index 1-4");
    if (count > 0 || opts.aspect_ratio !== undefined) fail("a variation keeps the shape of its image and takes no images");
    return;
  }
  if (opts.task_id !== undefined || opts.index !== undefined) fail("task_id and index go with action variation");
  if (action === "blend") {
    if (count < 2) fail("action blend takes 2 to 5 images");
    if (opts.aspect_ratio !== undefined && !["1:1", "3:2", "2:3"].includes(opts.aspect_ratio)) fail("a blend is 1:1, 3:2 or 2:3");
    return;
  }
  if (prompt === "") fail("prompt must be a non-empty string");
  if (count > 1) fail("mj-v9 takes one image beside a prompt; to mix 2 to 5 images use action blend");
  if (count > 0 && opts.quality === "4k") fail("quality 4k takes no images");
  const flag = REFUSED_FLAGS.exec(prompt);
  if (flag) fail(`mj-v9 on BeatAPI refuses --${flag[2]} in the prompt; take it out (quality is an option)`);
}

// A final from a Kling draft: the draft holds everything else.
function isFinal(model, opts) {
  return model === "kling-v4.5-preview" && opts.task_id !== undefined;
}

function checkFramed(model, opts, prompt) {
  if (isFinal(model, opts)) {
    if (Object.keys(opts).some((name) => name !== "task_id" && !(name === "resolution" && opts.resolution === "1080p"))) {
      fail("the 1080p final of a draft takes only task_id; the draft holds the rest");
    }
    return;
  }
  if (prompt === "") fail("prompt must be a non-empty string");
  const framed = Boolean(opts.first_frame_image || opts.last_frame_image);
  if (opts.last_frame_image && !opts.first_frame_image) fail("last_frame_image requires first_frame_image");
  if (framed && (opts.image_urls || opts.video_urls || opts.audio_urls)) fail(`${model} takes a first and last frame or references, not both`);
  if (opts.audio_urls && !opts.image_urls && !opts.video_urls) fail(`${model}: reference audio needs a reference image or video`);
  const work = opts.task_type === "edit" || opts.task_type === "extend";
  if (work && !opts.video_urls) fail(`task_type ${opts.task_type} needs a video in video_urls`);
  if (model !== "happywan") return;
  const shaped = opts.aspect_ratio !== undefined && opts.aspect_ratio !== "adaptive";
  if (work && shaped) fail(`task_type ${opts.task_type} keeps the shape of its video; leave aspect_ratio out`);
  if (opts.task_type === "edit" && opts.duration !== undefined) fail("task_type edit keeps the length of its video; leave duration out");
  if (opts.aspect_ratio === "adaptive" && !opts.video_urls) fail("aspect_ratio adaptive follows a reference video; add one or choose a shape");
}

function checkMuseVideo(opts, prompt) {
  if (prompt === "") fail("prompt must be a non-empty string");
  const total = ["image_urls", "video_urls", "audio_urls"].reduce((sum, name) => sum + (opts[name] ? opts[name].length : 0), 0);
  if (total > 20) fail("muse-video-2 takes at most 20 references together");
  if (opts.generate_audio === false && opts.audio_prompt !== undefined) fail("audio_prompt cannot go with generate_audio false");
  if ((opts.task_type === "edit" || opts.task_type === "extend") && !opts.video_urls) fail(`task_type ${opts.task_type} needs a video in video_urls`);
}

function build(kind, model, prompt, options) {
  if (!has(model) || MODELS[model].kind !== kind) {
    fail(`unsupported beatapi ${kind} model ${JSON.stringify(model)}; known: ${Object.keys(MODELS).join(", ")}`);
  }
  const def = MODELS[model];
  const text = typeof prompt === "string" ? prompt.trim() : "";
  const opts = {};
  for (const name of Object.keys(options || {})) {
    if (!Object.prototype.hasOwnProperty.call(def.controls, name)) {
      fail(`unknown option ${JSON.stringify(name)} for model ${model}; allowed: ${Object.keys(def.controls).join(", ")}`);
    }
    if (options[name] === undefined) continue;
    const c = def.controls[name];
    opts[name] = validateControl(model, name, c, options[name]);
    if (c.maxLength && opts[name].length > c.maxLength) fail(`option ${name} for model ${model} takes at most ${c.maxLength} characters`);
  }
  if (text.length > def.promptMax) fail(`the prompt of ${model} takes at most ${def.promptMax} characters`);
  if (def.frames) checkFramed(model, opts, text);
  else if (kind === "video") checkMuseVideo(opts, text);
  else if (isMidjourney(model)) checkMidjourney(opts, text);
  else if (text === "") fail("prompt must be a non-empty string");
  const body = { model: model };
  if (!isFinal(model, opts) && (opts.action || "generate") === "generate") body.prompt = text;
  for (const name of Object.keys(opts)) {
    if (!FRAMES.includes(name)) body[def.controls[name].field || name] = opts[name];
  }
  // The frames travel as one list in time order.
  if (opts.first_frame_image) body.images = FRAMES.map((name) => opts[name]).filter(Boolean);
  if (model === "kling-v4.5-preview" && opts.resolution === "480p") body.draft = true;
  return body;
}

// US dollars for one request, or null when the price list does not settle it.
function usd(model, options) {
  const opts = options && typeof options === "object" ? options : {};
  if (model === "mj-v9") return FOUR_OR_ONE[opts.quality || "standard"] || null;
  if (model === "muse-image-2") return 0.008;
  if (has(model) && MODELS[model].frames) {
    const { controls, second } = MODELS[model];
    // A reference video adds its own seconds, and a final has the length of its draft: neither is known here.
    if (opts.video_urls || isFinal(model, opts)) return null;
    const seconds = typeof opts.duration === "number" ? opts.duration : controls.duration.default;
    return Math.round(second[opts.resolution || controls.resolution.default] * seconds * 1e6) / 1e6 || null;
  }
  if (model === "muse-video-2") {
    // An edit keeps the length of its own video, which nobody here knows.
    if (opts.task_type === "edit") return null;
    return VIDEO_SECOND * (typeof opts.duration === "number" ? opts.duration : MODELS[model].controls.duration.default);
  }
  return null;
}

module.exports = { MODELS: MODELS, PATHS: PATHS, USER_AGENT: USER_AGENT, has: has, build: build, usd: usd, isMidjourney: isMidjourney };
