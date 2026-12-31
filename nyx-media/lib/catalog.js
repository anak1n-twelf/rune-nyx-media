"use strict";

// Pure capability catalog for nyx-media: no network, no clock, no randomness, no key material.
// It mirrors lib/providers.js builder by builder (option allow lists, value sets and URL caps) so
// panel/init can ask what a model accepts before building a request. providers.js stays the source
// of truth: test/catalog.test.js replays every catalogued control example and every reference cap
// against providers.buildRequest, so drift between the two files fails the tests.
// A value the provider reference does not settle is marked unverified:true here, as the builder
// comments mark it UNVERIFIED. Nothing is guessed.
//
// Cost: verified per-request prices from the nyx-studio-rs PROVIDER-AUDIT (reAPI Suno V6 $0.06,
// Suno Sounds $0.0125). Everything else stays { known:false } rather than inventing a tariff.
// Finished-job conversion: reAPI reports usage.credits and 1 credit = USD 0.001 (reportedCost()).
const VERIFIED_PER_REQUEST_USD = {
  "reapi:suno-music": 0.06,
  "reapi:suno-sounds": 0.0125,
};
//
// Editing: no builder has a separate edit endpoint. Here editing means kind image and image_urls
// accepted on the same generations endpoint. maskUrl says whether mask_url is also accepted;
// providers.js documents it for reAPI gpt-image as the area to repaint, and for nano-banana-3.

const beat = require("./beat-models");
const opencode = require("./opencode");
const providers = require("./providers");
const custom = require("./custom");
const speech = require("./speech");

const PROVIDERS = providers.PROVIDERS;
const KINDS = providers.KINDS;
// Deterministic finished-job conversion only (lib/panel.js): reAPI 1 credit = USD 0.001.
// BeatAPI: 1 credit = USD 1.
const USD_PER_CREDIT = { reapi: 0.001, beatapi: 1 };

const EXAMPLE_REF = "https://example.com/reference.png";
const EXAMPLE_MASK = "https://example.com/mask.png";

// Mirrors the unexported GPT_IMAGE_SIZES in lib/providers.js. The catalog test replays these
// values through buildRequest, so a change there that drops one fails here instead of shipping.
const GPT_IMAGE_SIZES = [
  "auto", "1024x1024", "1536x1024", "1024x1536", "2048x2048", "2048x1152", "3840x2160", "2160x3840",
];
const MJ_VERSIONS = ["8.2", "8.1", "7", "6.1", "6", "5.2", "5.1"];
const MJ_NIJI_VERSIONS = ["6", "6.1", "7"];
const MJ_ACTIONS = ["imagine", "blend", "edits", "describe", "upscale", "variation", "high_variation", "low_variation", "reroll", "zoom", "pan", "remix_strong", "remix_subtle"];
const MJ_V9_ACTIONS = ["imagine", "upscale", "variation", "reroll", "describe"];
const MJ_VIDEO_TYPES = ["vid_1.1_i2v_480", "vid_1.1_i2v_720", "vid_1.1_i2v_start_end_480", "vid_1.1_i2v_start_end_720"];
const NB3_ASPECTS = [
  "auto", "1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9",
];
const BACKGROUND = ["auto", "opaque", "transparent"];
const OUTPUT_IMAGE = ["png", "jpeg", "webp"];

function ctlEnum(values, example) {
  return { type: "enum", values: values.slice(), example: example === undefined ? values[0] : example };
}
function ctlString(example, extra) {
  const control = { type: "string", example: example };
  if (extra) Object.assign(control, extra);
  return control;
}
function ctlBool(example) {
  return { type: "boolean", example: example === true };
}
function ctlInt(min, max, example, extra) {
  const control = { type: "integer", min: min, max: max, example: example };
  if (extra) Object.assign(control, extra);
  return control;
}
function ctlNumber(min, max, example, extra) {
  const control = { type: "number", min: min, max: max, example: example };
  if (extra) Object.assign(control, extra);
  return control;
}
function ctlPassthrough(example) {
  return { type: "passthrough", unverified: true, example: example };
}
function ctlUrlList(max) {
  return { type: "url-list", max: max, example: [EXAMPLE_REF] };
}
function ctlUrl() {
  return { type: "url", example: EXAMPLE_MASK };
}

function freezeDeep(value) {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) {
      freezeDeep(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// One definition per providers.js builder branch, in builder order. "examples" are the model ids
// the builder and its tests name; "openEnded" marks a regex/default branch, not a closed list.
const DEFS = [
  // ---- reAPI image ----
    {
    provider: "reapi", kind: "image", family: "midjourney",
    examples: ["midjourney"], openEnded: false, required: [],
    controls: {
      version: ctlEnum(MJ_VERSIONS, "8.1"),
      aspect_ratio: ctlString("16:9"),
      size: ctlString("16:9", { aliasFor: "aspect_ratio" }),
      speed: ctlEnum(["relax", "fast", "turbo"]),
      quality: ctlEnum([0.25, 0.5, 1, 2], 1),
      stylize: ctlInt(0, 1000, 250),
      chaos: ctlInt(0, 100, 10),
      weird: ctlInt(0, 3000, 10),
      seed: ctlInt(0, 4294967295, 42),
      negative_prompt: ctlString("blurry"),
      style: ctlString("anime"),
      stop: ctlInt(10, 100, 90),
      raw: ctlBool(false),
      draft: ctlBool(false),
      hd: ctlBool(false),
      tile: ctlBool(false),
      niji: ctlBool(false),
      content_filter: ctlBool(false),
      image_urls: ctlUrlList(14),
      action: ctlEnum(MJ_ACTIONS, "imagine"),
      task_id: ctlString("task_123"),
      index: ctlInt(1, 4, 1),
      custom_id: ctlString("MJCUSTOMID"),
      zoom_ratio: ctlNumber(1, 2, 1.5),
      direction: ctlEnum(["left", "right", "up", "down"]),
      dimensions: ctlEnum(["SQUARE", "PORTRAIT", "LANDSCAPE"]),
      sref: ctlUrl(),
      sw: ctlInt(0, 1000, 250),
      cref: ctlUrl(),
      cw: ctlInt(0, 100, 100),
      dref: ctlUrl(),
      dw: ctlNumber(0, 100, 50),
      iw: ctlNumber(0, 3, 1.5),
      extra: ctlString("--no blur", { maxLength: 500 }),
      own_prompt: ctlBool(false),
    },
    notes: [
      "aspect_ratio takes a ratio such as 16:9, not pixels, and travels as size; size is its alias",
      "niji needs an explicit version, one of 6, 6.1, 7",
      "hd needs an explicit version, 8.1 or 8.2",
      "draft needs an explicit version, 7, 8.1 or 8.2",
      "the default version is UNVERIFIED (8.1 vs 8.2), so the builder sends none unless asked",
      "action selects the operation: imagine, blend, edits, describe, or a follow-up on task_id; inpaint and modal are not exposed",
      "follow-up bodies carry only task_id, index or custom_id, speed, content_filter and that action fields; own_prompt sends the prompt on remix_strong/remix_subtle",
      "blend takes 2-4 image_urls and size or dimensions (size overrides dimensions); describe takes image_urls and sends no prompt; edits sends the prompt",
      "sref, cref and dref are public HTTPS URLs; extra is appended to the prompt verbatim, up to 500 characters",
      "repeat is not exposed: it multiplies the cost",
    ],
  },

  {
    provider: "reapi", kind: "image", family: "midjourney-v9",
    examples: ["midjourney-v9"], openEnded: false, required: [],
    controls: {
      action: ctlEnum(MJ_V9_ACTIONS, "imagine"),
      aspect_ratio: ctlString("16:9"),
      size: ctlString("16:9", { aliasFor: "aspect_ratio" }),
      speed: ctlEnum(["fast", "relax", "turbo"], "fast"),
      hd: ctlBool(false),
      thinking: ctlBool(false),
      image_urls: ctlUrlList(14),
      negative_prompt: ctlString("blurry"),
      stylize: ctlInt(0, 1000, 250),
      chaos: ctlInt(0, 100, 10),
      weird: ctlInt(0, 3000, 10),
      seed: ctlInt(0, 4294967295, 42),
      raw: ctlBool(false),
      tile: ctlBool(false),
      iw: ctlNumber(0, 3, 1.5),
      sref: ctlString("random"),
      sw: ctlInt(0, 1000, 250),
      profile: ctlString("style-code-123"),
      extra: ctlString("--no blur", { maxLength: 500 }),
      content_filter: ctlBool(false),
      parent_task_id: ctlString("task_123"),
      task_id: ctlString("task_123"),
      index: ctlInt(1, 4, 1),
      mode: ctlEnum(["select", "4k", "subtle", "strong"], "select"),
    },
    notes: [
      "Midjourney V9 is its own reAPI model: imagine, upscale, variation, reroll and describe; V8 controls such as version, niji, quality, draft, cref, dref, stop, pan, zoom and remix are refused",
      "imagine needs a prompt and runs at speed fast only; hd and thinking make the four price tiers",
      "follow-ups need parent_task_id (task_id is its alias): upscale and variation need index 1-4, upscale mode select or 4k, variation mode subtle or strong; reroll re-rolls the whole grid",
      "describe needs exactly one image URL and takes speed fast, relax or turbo",
      "sref takes public HTTPS URLs, numeric style codes or \"random\"; image_urls accepts 1 to 14 like midjourney (the V9 page states no number)",
      "the V9 page gives no per-action price for describe; creditsV9 returns null for describe and reroll",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "nano-banana-2.1",
    examples: ["nano-banana-2.1"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlString("9:16"),
      resolution: ctlEnum(["1k", "2k", "4k"], "2k"),
      thinking_level: ctlPassthrough("high"),
      google_search: ctlBool(false),
      image_urls: ctlUrlList(14),
    },
    notes: ["thinking_level values are UNVERIFIED: the reference names the field but not its values"],
  },
  {
    provider: "reapi", kind: "image", family: "nano-banana-3",
    examples: ["nano-banana-3", "nano-banana-3-official", "gemini-nano-banana-3"],
    openEnded: false, required: [],
    controls: {
      task: ctlEnum(["generate", "upscale", "svg_layering"]),
      aspect_ratio: ctlEnum(NB3_ASPECTS, "16:9"),
      resolution: ctlEnum(["1k", "2k", "4k", "8k"], "2k"),
      image_urls: ctlUrlList(14),
      background: ctlEnum(BACKGROUND),
      output_format: ctlEnum(["png", "jpeg"]),
      mask_url: ctlUrl(),
      video_urls: ctlUrlList(10),
      google_search: ctlBool(false),
      google_image_search: ctlBool(false),
      thinking_level: ctlEnum(["minimal", "medium", "high"], "medium"),
    },
    notes: [
      "wire ids: nano-banana-3 and nano-banana-3-official; gemini-nano-banana-3 is the cross-provider alias for nano-banana-3",
      "standard is per-image billed; the -official wire id is token billed (providers.js comment, no price given)",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "gpt-image",
    pattern: "gpt-image-<version>[-suffix] (reAPI regex)",
    examples: ["gpt-image-2.4", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "gpt-image-2.6-fast"],
    openEnded: true, required: [],
    controls: {
      size: ctlString("1536x1024", { pattern: "auto|WIDTHxHEIGHT" }),
      quality: ctlPassthrough("high"),
      complexity: ctlPassthrough("high"),
      background: ctlEnum(BACKGROUND),
      output_format: Object.assign(ctlEnum(OUTPUT_IMAGE, "png"), { unverified: true }),
      image_urls: ctlUrlList(16),
      mask_url: ctlUrl(),
    },
    notes: [
      "quality and complexity values are UNVERIFIED: the reference names the fields without listing values",
      "output_format values are UNVERIFIED for reAPI (taken from the CometAPI gpt-image-2 section)",
      "mask_url needs image_urls: a mask repaints one of the reference images",
      "the builder forces n:1; n is not an option",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "muse-image-2",
    examples: ["muse-image-2"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "auto"], "1:1"),
      resolution: ctlEnum(["1K", "2K", "4MP", "auto"], "1K"),
      content_filter: ctlBool(true),
      image_urls: ctlUrlList(10),
    },
    notes: [
      "size is an aspect-ratio preset in the doc and is not exposed",
      "pricing lists r1k (5) and r2k (8) only; 4MP and auto have no documented price",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "doubao-seedream-5-5",
    examples: ["doubao-seedream-5-5"], openEnded: false, required: [],
    controls: {
      resolution: ctlString("2K", { values: ["2K", "1.5K", "1K", "2880x2880", "3840x2160", "2160x3840", "auto"], pattern: "listed values or W:H / WIDTHxHEIGHT" }),
      background: ctlEnum(["auto", "opaque", "transparent"], "auto"),
      output_format: ctlEnum(["png", "jpeg"], "png"),
      content_filter: ctlBool(true),
      image_urls: ctlUrlList(10),
    },
    notes: [
      "the doc's size field is a resolution tier, exposed as resolution and sent as size",
      "the doc has no ratio field, so aspect_ratio is not offered",
      "no n is documented, so none is sent",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "doubao-seedream-5-0-pro",
    examples: ["doubao-seedream-5-0-pro"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"], "1:1"),
      resolution: ctlString("1K", { values: ["1K", "1.5K", "2K"], pattern: "listed values or W:H / WIDTHxHEIGHT" }),
      background: ctlEnum(["opaque", "transparent"], "opaque"),
      output_format: ctlEnum(["jpeg", "png"], "jpeg"),
      content_filter: ctlBool(true),
      image_urls: ctlUrlList(10),
    },
    notes: [
      "the doc's size field is a resolution tier, exposed as resolution and sent as size",
      "the example request shows quality:high but the Input schema lists no quality field",
      "no n is documented, so none is sent",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "flux-3.1-image",
    examples: ["flux-3.1-image"], openEnded: false, required: [],
    controls: {
      mode: ctlEnum(["quality", "fast"], "quality"),
      resolution: ctlEnum(["1MP", "2MP", "4MP", "8MP", "12MP", "16MP"], "1MP"),
      aspect_ratio: ctlEnum(["auto", "match_first_image", "21:9", "2:1", "16:9", "3:2", "7:5", "4:3", "5:4", "1:1", "4:5", "3:4", "5:7", "2:3", "9:16", "1:2", "9:21"], "auto"),
      image_urls: ctlUrlList(10),
      mask_url: ctlUrl(),
      output_format: ctlEnum(["jpeg", "png"], "jpeg"),
      safety_tolerance: ctlInt(0, 2, 2),
      content_filter: ctlBool(true),
      width: ctlInt(177, 16384, 1024),
      height: ctlInt(177, 16384, 1024),
    },
    notes: [
      "the doc's size string is an aspect-ratio preset and is not exposed; shape uses aspect_ratio",
      "grounding and bounding_boxes are left out",
      "n is always sent as n:1; n is not an option",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "qwen-image-3.0",
    examples: ["qwen-image-3.0"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"], "1:1"),
      resolution: ctlEnum(["1K", "2K"], "1K"),
      negative_prompt: ctlString("blurry"),
      prompt_extend: ctlBool(false),
      prompt_extend_mode: ctlEnum(["direct", "agent"], "direct"),
      content_filter: ctlBool(true),
      image_urls: ctlUrlList(3),
    },
    notes: [
      "the doc's size field is an aspect-ratio preset, so aspect_ratio is sent as size",
      "n is always sent as n:1; n is not an option",
      "standard price 24 credits, plus 3 credits per reference image",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "qwen-image-3.0-pro",
    examples: ["qwen-image-3.0-pro"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"], "1:1"),
      resolution: ctlEnum(["1K", "2K"], "1K"),
      negative_prompt: ctlString("blurry"),
      prompt_extend: ctlBool(false),
      prompt_extend_mode: ctlEnum(["direct", "agent"], "direct"),
      content_filter: ctlBool(true),
      image_urls: ctlUrlList(3),
    },
    notes: [
      "same schema as qwen-image-3.0; aspect_ratio is sent as size",
      "n is always sent as n:1; n is not an option",
      "pro price 35 credits at 1K or 69 at 2K, plus 3 credits per reference image",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "grok-imagine-image-2-0",
    examples: ["grok-imagine-image-2-0"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "9:19.5", "19.5:9", "9:20", "20:9", "1:2", "2:1", "auto"], "1:1"),
      resolution: ctlEnum(["quality", "1k", "2k"], "quality"),
      quality: ctlEnum(["low", "medium"], "medium"),
      image_urls: ctlUrlList(10),
    },
    notes: [
      "the doc also lists a 7-value size preset; shape uses aspect_ratio and size is not exposed",
      "standard channel price is flat 18 credits per image",
      "n is always sent as n:1; n is not an option",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "grok-imagine-image-2.0-official",
    examples: ["grok-imagine-image-2.0-official"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "9:19.5", "19.5:9", "9:20", "20:9", "1:2", "2:1", "auto"], "1:1"),
      resolution: ctlEnum(["quality", "1k", "2k"], "quality"),
      quality: ctlEnum(["low", "medium"], "medium"),
      image_urls: ctlUrlList(10),
    },
    notes: [
      "the doc also lists a 7-value size preset; shape uses aspect_ratio and size is not exposed",
      "official pricing needs resolution 1k or 2k and quality low or medium; the default resolution quality has no listed price",
      "n is always sent as n:1; n is not an option",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "mai-image-2.7",
    examples: ["mai-image-2.7"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlString("1:1", { values: ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21", "4:1", "1:4"], pattern: "listed values or W:H / WIDTHxHEIGHT" }),
      resolution: ctlEnum(["1K", "2K"], "1K"),
      width: ctlInt(768, 4096, 1024),
      height: ctlInt(768, 4096, 1024),
      background: ctlEnum(["auto", "opaque"], "auto"),
      image_urls: ctlUrlList(5),
    },
    notes: [
      "the doc's size field is an aspect-ratio preset, so aspect_ratio is sent as size",
      "token billed; credits() returns null",
      "n is always sent as n:1; n is not an option",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "z-image-pro",
    examples: ["z-image-pro"], openEnded: false, required: [],
    controls: {
      width: ctlInt(256, 2560, 1024),
      height: ctlInt(256, 2560, 1024),
      seed: ctlInt(0, 2147483647, 42),
      prompt_extend: ctlBool(false),
    },
    notes: [
      "the doc only documents width and height for shape, so they are accepted and aspect_ratio is not offered",
      "no reference image field and no n are documented",
      "flat price: 20 credits per image",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "flux-kontext-pro",
    examples: ["flux-kontext-pro"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21"], "1:1"),
      output_format: ctlEnum(["png", "jpeg", "webp"], "png"),
      safety_tolerance: ctlInt(0, 6, 0),
      prompt_upsampling: ctlBool(false),
      seed: ctlInt(undefined, undefined, 42),
      image_urls: ctlUrlList(4),
    },
    notes: [
      "the doc's size field is an aspect-ratio preset, so aspect_ratio is sent as size",
      "seed is documented as an integer with no range",
      "n is always sent as n:1; n is not an option",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "flux-kontext-max",
    examples: ["flux-kontext-max"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21"], "1:1"),
      output_format: ctlEnum(["png", "jpeg", "webp"], "png"),
      safety_tolerance: ctlInt(0, 6, 0),
      prompt_upsampling: ctlBool(false),
      seed: ctlInt(undefined, undefined, 42),
      image_urls: ctlUrlList(4),
    },
    notes: [
      "same schema as flux-kontext-pro; aspect_ratio is sent as size",
      "seed is documented as an integer with no range",
      "n is always sent as n:1; n is not an option",
    ],
  },
  {
    provider: "reapi", kind: "image", family: "minimax-h3-image",
    examples: ["minimax-h3-image"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlString("1:1", { values: ["auto", "1:1", "3:2", "2:3", "16:9", "9:16"], pattern: "listed values or W:H / WIDTHxHEIGHT" }),
      resolution: ctlEnum(["1K", "2K", "4K"], "1K"),
      disable_prompt_enhanced: ctlBool(false),
      output_format: ctlEnum(["jpeg", "jpg", "png"], "jpeg"),
      output_compression: ctlInt(0, 100, 95),
      image_urls: ctlUrlList(16),
    },
    notes: [
      "the doc's images field is sent as images; the doc's area field is exposed as resolution and sent as area",
      "the doc's size string is an aspect-ratio preset and is not exposed; shape uses aspect_ratio",
      "aigc_watermark, response_format and stream are left out",
      "token billed; credits() returns null",
      "n is always sent as n:1; n is not an option",
    ],
  },
  // ---- CometAPI image ----
  {
    provider: "cometapi", kind: "image", family: "nano-banana-3",
    examples: ["gemini-nano-banana-3", "nano-banana-3"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlString("16:9", { unverified: true }),
      resolution: ctlString("2K", { unverified: true }),
      image_urls: ctlUrlList(14),
      background: ctlEnum(BACKGROUND),
      output_format: ctlEnum(OUTPUT_IMAGE, "png"),
    },
    notes: [
      "aspect_ratio and resolution values are UNVERIFIED: documented without a value list, passed through",
      "nano-banana-3 is accepted as a short alias; the wire model is gemini-nano-banana-3",
    ],
  },
  {
    provider: "cometapi", kind: "image", family: "seedream",
    pattern: "seedream*", examples: ["seedream-5-0-pro-260628"], openEnded: true, required: [],
    controls: {
      size: ctlString("2K", { unverified: true }),
      output_format: ctlEnum(OUTPUT_IMAGE, "png"),
      watermark: ctlBool(false),
    },
    notes: [
      "image_urls is refused: seedream references are not implemented by CometAPI",
      "size values are UNVERIFIED: the reference shows 2K once and lists no set",
      "the builder adds async:true and response_format:url; neither is an option",
    ],
  },
  {
    provider: "cometapi", kind: "image", family: "flux",
    pattern: "flux*", examples: ["flux-1.1-pro"], openEnded: true, required: [],
    controls: {},
    notes: ["UNVERIFIED: only the URL and the poll are documented; no body fields are known, so no option is offered"],
  },
  {
    provider: "cometapi", kind: "image", family: "gpt-image-2.6",
    pattern: "gpt-image-2.6*", examples: ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "gpt-image-2.6-fast"], openEnded: true, required: [],
    fixedAspectRatio: "1:1",
    controls: {
      quality: ctlEnum(["auto", "low", "medium", "high"], "medium"),
      output_format: ctlEnum(OUTPUT_IMAGE, "png"),
      background: ctlEnum(BACKGROUND),
    },
    notes: ["size is refused: this family returns a fixed square"],
  },
  {
    provider: "cometapi", kind: "image", family: "gpt-image",
    pattern: "default CometAPI image branch (any other model id)",
    examples: ["gpt-image-2"], openEnded: true, required: [],
    controls: {
      size: ctlEnum(GPT_IMAGE_SIZES, "1024x1024"),
      quality: ctlEnum(["auto", "low", "medium", "high"], "medium"),
      output_format: ctlEnum(OUTPUT_IMAGE, "png"),
      background: ctlEnum(BACKGROUND),
    },
    notes: ["no n and no response_format: the reference says neither is sent for this family"],
  },
  // ---- reAPI video ----
  {
    provider: "reapi", kind: "video", family: "doubao-seedance-2.5-face",
    examples: ["doubao-seedance-2.5-face"], openEnded: false, required: [],
    controls: {
      size: ctlEnum(["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], "16:9"),
      resolution: ctlEnum(["480p", "720p", "1080p"], "720p"),
      duration: ctlInt(4, 30, 5, { alsoAllow: [-1] }),
      generate_audio: ctlBool(false),
      output_format: ctlEnum(["mp4", "mov"]),
      image_urls: ctlUrlList(1),
    },
    notes: ["duration -1 is also accepted by the builder; otherwise an integer from 4 to 30", "image_urls takes at most 1 reference"],
  },
  {
    provider: "reapi", kind: "video", family: "seedance-2-6",
    examples: ["seedance-2-6"], openEnded: false, required: [],
    controls: {
      duration: ctlInt(4, 30, 5),
      resolution: ctlEnum(["720p", "1080p", "4k"], "720p"),
      size: ctlEnum(["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], "16:9"),
      generate_audio: ctlBool(false),
      image_urls: ctlUrlList(30),
      video_urls: ctlUrlList(10),
      audio_urls: ctlUrlList(10),
      omni_reference_task_type: ctlEnum(["auto", "reference", "edit", "extend"]),
    },
    notes: [
      "generate_audio defaults to true upstream; duration defaults to 5, resolution to 720p and size to 16:9",
      "image_urls takes up to 30 references, video_urls up to 10 and audio_urls up to 10",
    ],
  },
  {
    provider: "reapi", kind: "video", family: "seedance-2-6-flash",
    examples: ["seedance-2-6-flash"], openEnded: false, required: [],
    controls: {
      duration: ctlInt(4, 30, 5),
      resolution: ctlEnum(["720p", "1080p"], "720p"),
      size: ctlEnum(["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], "16:9"),
      generate_audio: ctlBool(false),
      image_urls: ctlUrlList(10),
      video_urls: ctlUrlList(5),
      audio_urls: ctlUrlList(5),
      omni_reference_task_type: ctlEnum(["auto", "reference", "edit", "extend"]),
    },
    notes: [
      "same contract as seedance-2-6 but without 4k and with lower reference caps (10 images, 5 videos, 5 audio)",
      "generate_audio defaults to true upstream; duration defaults to 5, resolution to 720p and size to 16:9",
    ],
  },
  {
    provider: "reapi", kind: "video", family: "muse-video-2",
    examples: ["muse-video-2"], openEnded: false, required: [],
    controls: {
      duration: ctlInt(4, 30, 10),
      resolution: ctlEnum(["720p", "auto"], "720p"),
      aspect_ratio: ctlEnum(["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "auto"], "16:9"),
      image_urls: ctlUrlList(10),
      generation_type: ctlEnum(["frame", "first_frame", "reference", "r2v"]),
      audio: ctlBool(false),
    },
    notes: [
      "muse-video without -2 is a different model and is not mapped to this family",
      "audio defaults to on upstream; duration defaults to 10",
    ],
  },
  {
    provider: "reapi", kind: "video", family: "veo3.1",
    pattern: "veo3.1* except *-official", examples: ["veo3.1-fast"], openEnded: true, required: [],
    controls: {
      aspect_ratio: ctlEnum(["16:9", "9:16"], "9:16"),
      resolution: ctlEnum(["720p", "1080p", "4k"], "720p"),
    },
    notes: ["silent: generate_audio is refused in any form on the non-official channels"],
  },
  {
    provider: "reapi", kind: "video", family: "veo3.1-official",
    pattern: "veo3.1*-official", examples: ["veo3.1-fast-official", "veo3.1-quality-official"],
    openEnded: true, required: [],
    controls: {
      aspect_ratio: ctlEnum(["16:9", "9:16"], "16:9"),
      resolution: ctlEnum(["720p", "1080p", "4k"], "720p"),
      generate_audio: ctlBool(false),
    },
    notes: ["audio exists only on these -official channels; generate_audio defaults to false upstream"],
  },
  {
    provider: "reapi", kind: "video", family: "kling-4-5-preview",
    examples: ["kling-4-5-preview"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"], "16:9"),
      duration: ctlInt(3, 45, 5),
      resolution: ctlEnum(["480p", "1080p"], "480p"),
      image_urls: ctlUrlList(2),
      first_frame_image: ctlUrl(),
      last_frame_image: ctlUrl(),
    },
    notes: [
      "the builder sends resolution 480p (draft) unless another is asked; 720p and 4k are refused upstream",
      "aspect_ratio is text-to-video only: the provider refuses it with any image input",
      "image_urls (1-2) is mutually exclusive with first_frame_image and last_frame_image; last_frame_image needs first_frame_image",
      "stereo audio is always included and cannot be turned off; image_with_roles exists upstream but is not wired",
    ],
  },
  {
    provider: "reapi", kind: "video", family: "kling-3-0",
    examples: ["kling-3-0"], openEnded: false, required: [],
    controls: {
      aspect_ratio: ctlEnum(["16:9", "9:16", "1:1"], "16:9"),
      duration: ctlInt(3, 15, 5),
      mode: ctlEnum(["std", "pro", "4k"]),
      sound: ctlBool(false),
    },
    notes: [],
  },
  {
    provider: "reapi", kind: "video", family: "midjourney-video",
    examples: ["midjourney-video"], openEnded: false, required: [],
    controls: {
      image_urls: ctlUrlList(1),
      task_id: ctlString("task_123"),
      index: ctlInt(0, 3, 0),
      own_prompt: ctlBool(false),
      video_type: ctlEnum(MJ_VIDEO_TYPES, "vid_1.1_i2v_480"),
      animate_mode: ctlEnum(["manual", "auto"], "manual"),
      motion: ctlEnum(["low", "high"], "high"),
      batch_size: ctlEnum([1, 2, 4], 1),
      end_url: ctlUrl(),
      content_filter: ctlBool(false),
    },
    notes: [
      "give exactly one of image_urls (exactly one URL; prompt sent) or task_id (completed midjourney task; prompt sent only when own_prompt is true)",
      "index 0-3 is the grid image on the task_id path; animate_mode auto requires task_id and index",
      "video_type, motion, batch_size (1, 2, 4), end_url and content_filter are optional",
    ],
  },
  // ---- CometAPI video ----
  {
    provider: "cometapi", kind: "video", family: "kling-4x",
    examples: ["kling-4.5"], openEnded: false, required: [],
    controls: {
      image: ctlUrl(),
      aspect_ratio: Object.assign(ctlEnum(["21:9", "16:9", "9:16", "1:1"], "16:9"), { unverified: true }),
      duration: Object.assign(ctlInt(3, 45, 5), { unverified: true }),
      resolution: Object.assign(ctlEnum(["480p", "720p", "1080p"], "480p"), { unverified: true }),
    },
    notes: [
      "model-routes: the model id rides in the URL path (/text-to-video/ or /image-to-video/), never in the body; kling-4-5 is an accepted alias",
      "UNVERIFIED: the docs stop at kling-4.0, so the value sets mirror the 4.0 schema and the reAPI 4.5 contract; if 480p is refused, retry at 720p",
      "the builder sends resolution 480p (draft) unless another is asked; duration travels as a JSON number",
      "aspect_ratio is text-to-video only; image is the first frame (public HTTPS URL) and routes to /image-to-video/",
      "poll is GET /tasks?task_ids={id}; the video url sits in data[0].outputs[].url",
    ],
  },
  {
    provider: "cometapi", kind: "video", family: "kling",
    pattern: "kling*", examples: ["kling-v3"], openEnded: true, required: [],
    controls: {
      aspect_ratio: ctlString("16:9"),
      duration: ctlInt(1, 360, 5, { wireType: "string" }),
      mode: ctlEnum(["std", "pro"]),
      sound: { type: "boolean-or-enum", values: ["on", "off"], example: false },
    },
    notes: [
      "duration and sound travel as text (on/off), not as a number/boolean",
      "image is refused: image-to-video is the separate Kling endpoint, not supported yet",
      "duration allowed set is UNVERIFIED: any whole number of seconds passes the builder",
    ],
  },
  {
    provider: "cometapi", kind: "video", family: "seedance-2.6",
    pattern: "seedance-2[.-]6", examples: ["seedance-2.6"], openEnded: false, required: [],
    controls: {
      seconds: Object.assign(ctlInt(4, 30, 5), { unverified: true }),
      size: Object.assign(ctlString("1280x720", { pattern: "WIDTHxHEIGHT" }), { unverified: true }),
    },
    notes: [
      "UNVERIFIED: CometAPI's public model catalog lists seedance-2.6 as upcoming (catalog id seedance-2.6, code seedance-2-6) with no endpoint or API doc yet; the builder mirrors the Seedance 2.5 multipart /v1/videos branch",
      "seedance-2-6 is the dash alias for the wire id seedance-2.6, like kling-4-5 for kling-4.5",
      "sent as multipart form fields, not JSON; audio cannot be switched off, and a first frame (image_url/input_reference) is not supported",
      "launch specs drop 480p: 720p, 1080p and native 4K (size such as 1280x720, 1920x1080, 3840x2160), 24 fps; seconds mirrors 2.5 until CometAPI publishes its table",
    ],
  },
  {
    provider: "cometapi", kind: "video", family: "seedance",
    pattern: "seedance*", examples: ["seedance-2-5"], openEnded: true, required: [],
    controls: {
      seconds: ctlInt(4, 30, 5),
      size: ctlString("1280x720", { pattern: "WIDTHxHEIGHT" }),
    },
    notes: [
      "sent as multipart form fields, not JSON",
      "audio cannot be switched off, and a first frame (image_url/input_reference) is not supported",
    ],
  },
  {
    provider: "cometapi", kind: "video", family: "minimax-h3",
    pattern: "minimax-h3*", examples: ["minimax-h3", "minimax-h3-max"], openEnded: true, required: [],
    controls: {
      seconds: ctlEnum([5, 10, 15]),
      size: ctlString("1280x720", { pattern: "WIDTHxHEIGHT" }),
    },
    notes: ["sent as multipart form fields, not JSON"],
  },
  {
    provider: "cometapi", kind: "video", family: "veo3.1",
    pattern: "veo3.1*", examples: ["veo3.1", "veo3.1-fast"], openEnded: true, required: [],
    controls: {
      seconds: ctlEnum([4, 6, 8], 6),
      size: ctlEnum(["16:9", "9:16"]),
    },
    notes: ["for veo, size is the aspect ratio, not pixels; sent as multipart form fields, not JSON"],
  },
  // ---- reAPI music (Suno) ----
  {
    provider: "reapi", kind: "music", family: "suno-music",
    examples: ["suno-music"], openEnded: false,
    required: ["version", "custom_mode", "instrumental"],
    controls: {
      version: ctlEnum(providers.SUNO_VERSIONS, "V6"),
      custom_mode: ctlBool(false),
      instrumental: ctlBool(false),
      style: ctlString("pop", { maxLength: 1000 }),
      title: ctlString("Blue horizon", { maxLength: 80 }),
      negative_tags: ctlString("no drums", { maxLength: 1000 }),
      vocal_gender: ctlEnum(["m", "f"], "f"),
      style_weight: ctlNumber(0, 1, 0.5),
      weirdness_constraint: ctlNumber(0, 1, 0.5),
      audio_weight: ctlNumber(0, 1, 0.5),
      persona_id: ctlString("persona-1", { maxLength: 256 }),
      persona_model: ctlEnum(["style_persona", "voice_persona"]),
      duration: ctlInt(10, 360, 60),
    },
    notes: [
      "V4 and V5 are refused (upstream fails on them); versions are V6, V6_MINI, V6_WILD",
      "in custom mode style and title are required and the prompt is the lyrics (max 5000 chars)",
      "inspiration mode takes a prompt idea only (max 3000 chars) and ignores style/title",
      "a custom instrumental song needs no prompt; every other mode does",
      "vocal_gender and duration are custom mode only; persona_id and persona_model come together",
      "character caps are UNVERIFIED (from an earlier production adapter, per providers.js)",
    ],
  },
  {
    provider: "reapi", kind: "music", family: "suno-sounds",
    examples: ["suno-sounds"], openEnded: false, required: ["version"],
    controls: {
      version: ctlEnum(providers.SUNO_VERSIONS, "V6"),
      sound_loop: ctlBool(false),
      sound_tempo: ctlInt(1, 300, 120),
      sound_key: ctlEnum(providers.SOUND_KEYS, "Any"),
      grab_lyrics: ctlBool(false),
    },
    notes: [
      "the prompt (the sound to generate, max 500 chars, UNVERIFIED cap) and version are required",
      "sound_key spellings are UNVERIFIED beyond Any and the major/minor note names",
    ],
  },
];

// ---- BeatAPI: from its own table ----
const BEAT_EXAMPLES = { image_urls: [EXAMPLE_REF], video_urls: ["https://example.com/clip.mp4"], audio_urls: ["https://example.com/voice.mp3"], audio_prompt: "soft rain", task_id: "task_123", index: 1, seed: 42, first_frame_image: EXAMPLE_REF, last_frame_image: EXAMPLE_REF };
for (const model of Object.keys(beat.MODELS)) {
  const def = beat.MODELS[model];
  const controls = {};
  for (const name of Object.keys(def.controls)) {
    const { field, beside, ...control } = def.controls[name];
    if (beside) control.max = beside;
    controls[name] = Object.assign(control, { example: name in BEAT_EXAMPLES ? BEAT_EXAMPLES[name] : control.default === undefined ? control.values[0] : control.default });
  }
  DEFS.push({ provider: "beatapi", kind: def.kind, family: model, examples: [model], openEnded: false, required: [], controls: controls, notes: def.notes });
}

// ---- Speech: from its own table ----
for (const provider of speech.NAMES) {
  const models = speech.PROVIDERS[provider].models;
  for (const model of Object.keys(models)) {
    DEFS.push({
      provider: provider, kind: speech.KIND, family: model, examples: [model], openEnded: false,
      required: speech.PROVIDERS[provider].voiceRequired ? ["voice"] : [], controls: models[model].controls,
      notes: ["the prompt is the text to read aloud, word for word", "voice is a voice id: nyx_media_voices lists them"],
    });
  }
}
freezeDeep(DEFS);
freezeDeep(USD_PER_CREDIT);

// ---- OpenCode: entries come from the live list the plugin loads (catalog.setOpenCodeModels) ----
// The model id in Nyx is "providerID/modelID" (for example "opencode/veo-3.1"). Only the controls the model's
// capabilities allow are offered: aspect_ratio and resolution (image and video), image_urls when the model takes
// image input, and duration and sound for video.
let openCodeDefs = [];
// False until the first answer: until then a saved id is taken as it is, so a default model is not lost at startup.
let openCodeLoaded = false;

function openCodeCanInputImage(caps) {
  if (!Array.isArray(caps.input)) return true;
  return caps.input.some((one) => typeof one === "string" && (one === "image" || one.startsWith("image/")));
}

function openCodeAllowed(caps, flag, listName) {
  if (caps[flag] === false) return false;
  if (Array.isArray(caps[listName]) && caps[listName].length === 0) return false;
  return true;
}

function openCodeList(caps, listName) {
  return Array.isArray(caps[listName])
    ? caps[listName].filter((one) => typeof one === "string" && one.trim() !== "").map((one) => one.trim())
    : [];
}

function openCodeDefOf(model) {
  const caps = model.capabilities && typeof model.capabilities === "object" ? model.capabilities : {};
  const nyx = model.providerID + "/" + model.id;
  const controls = {};
  const takesImages = openCodeCanInputImage(caps);
  if (model.type === "image") {
    if (openCodeAllowed(caps, "aspect_ratio", "aspect_ratios")) {
      const aspects = openCodeList(caps, "aspect_ratios");
      controls.aspect_ratio = aspects.length > 0 ? ctlEnum(aspects, aspects.includes("16:9") ? "16:9" : aspects[0]) : ctlEnum(opencode.IMAGE_ASPECTS, "16:9");
    }
    if (openCodeAllowed(caps, "resolution", "resolutions")) {
      const res = openCodeList(caps, "resolutions").map((one) => one.toUpperCase());
      controls.resolution = res.length > 0 ? ctlEnum(res, res.includes("2K") ? "2K" : res[0]) : ctlEnum(opencode.IMAGE_RESOLUTIONS, "2K");
    }
    if (takesImages) controls.image_urls = ctlUrlList(opencode.MAX_IMAGE_URLS);
  } else {
    if (openCodeAllowed(caps, "aspect_ratio", "aspect_ratios")) {
      const aspects = openCodeList(caps, "aspect_ratios");
      controls.aspect_ratio = aspects.length > 0 ? ctlEnum(aspects, aspects.includes("16:9") ? "16:9" : aspects[0]) : ctlEnum(opencode.VIDEO_ASPECTS, "16:9");
    }
    if (openCodeAllowed(caps, "resolution", "resolutions")) {
      const res = openCodeList(caps, "resolutions").map((one) => one.toLowerCase());
      controls.resolution = res.length > 0 ? ctlEnum(res, res.includes("720p") ? "720p" : res[0]) : ctlEnum(opencode.VIDEO_RESOLUTIONS, "720p");
    }
    if (openCodeAllowed(caps, "duration", "durations")) {
      const durations = Array.isArray(caps.durations)
        ? caps.durations.filter((one) => typeof one === "number" && Number.isFinite(one))
        : [];
      controls.duration = durations.length > 0 ? ctlEnum(durations, durations[0]) : ctlInt(1, 300, 5);
    }
    if (caps.sound !== false && caps.audio !== false) controls.sound = ctlBool(false);
    if (takesImages) {
      controls.first_frame_image = ctlUrl();
      controls.last_frame_image = ctlUrl();
      controls.image_urls = ctlUrlList(opencode.MAX_IMAGE_URLS);
    }
  }
  return {
    provider: "opencode",
    kind: model.type,
    family: "opencode",
    examples: [nyx],
    openEnded: false,
    required: [],
    controls: controls,
    notes: [
      `OpenCode model ${nyx}` + (model.name ? ` (${model.name})` : "") + ": uses the providers connected in OpenCode; no key is stored in Nyx",
    ],
  };
}

// Replaces the live OpenCode catalog with the list the plugin got from opencode.list(). Called after list().
function setOpenCodeModels(list) {
  const items = Array.isArray(list) ? list : list && Array.isArray(list.models) ? list.models : [];
  const defs = [];
  const seen = new Set();
  for (const item of items) {
    const model = opencode.normalizeModel(item);
    if (!model) continue;
    const key = model.providerID + "/" + model.id;
    if (seen.has(key)) continue;
    seen.add(key);
    defs.push(openCodeDefOf(model));
  }
  openCodeDefs = defs;
  openCodeLoaded = true;
  return openCodeDefs.length;
}

function openCodeModels() {
  return openCodeDefs.map((def) => ({ model: def.examples[0], kind: def.kind }));
}

// The user's own provider: one entry for each model named in Settings.
function customDef(model) {
  return {
    provider: custom.NAME, kind: "image", family: custom.NAME, examples: [model], openEnded: false, required: [],
    controls: { size: ctlEnum(custom.SIZES, custom.SIZES[0]) },
    notes: ["a server of the user's own, set in Settings › Nyx Studio; its price is not known here"],
  };
}

const REAPI_GPT_IMAGE = /^gpt-image-\d+(\.\d+)*(-[a-z0-9]+)*$/i;

// Same reAPI id rule as buildRequest: a catalog id carries the reapi- prefix, the wire drops it.
function normalizeModel(provider, model) {
  if (typeof model !== "string") return "";
  let value = model.trim();
  if (provider === "reapi" && value.slice(0, 6) === "reapi-") {
    value = value.slice(6).trim();
  }
  return value;
}

function defOf(family, provider, kind) {
  for (const def of DEFS) {
    if (def.family === family && def.provider === provider && def.kind === kind) return def;
  }
  return null;
}

// Which builder branch (and wire model) providers.buildRequest takes for this model, in the same
// order the builder checks its cases. Returns null for a model no builder accepts.
function branchFor(provider, kind, rawModel) {
  const model = normalizeModel(provider, rawModel);
  if (model === "" || !PROVIDERS.includes(provider) || !KINDS.includes(kind)) return null;
  if (provider === "reapi") {
    if (kind === "image") {
      if (model === "midjourney-v9") return { def: defOf("midjourney-v9", provider, kind), wireModel: model };
      if (model === "midjourney") return { def: defOf("midjourney", provider, kind), wireModel: model };
      if (model === "nano-banana-2.1") return { def: defOf("nano-banana-2.1", provider, kind), wireModel: model };
      if (model === "gemini-nano-banana-3") return { def: defOf("nano-banana-3", provider, kind), wireModel: "nano-banana-3" };
      if (model === "nano-banana-3" || model === "nano-banana-3-official") {
        return { def: defOf("nano-banana-3", provider, kind), wireModel: model };
      }
      if (REAPI_GPT_IMAGE.test(model)) return { def: defOf("gpt-image", provider, kind), wireModel: model };
      if (
        [
          "muse-image-2", "doubao-seedream-5-5", "doubao-seedream-5-0-pro", "flux-3.1-image",
          "qwen-image-3.0", "qwen-image-3.0-pro", "grok-imagine-image-2-0",
          "grok-imagine-image-2.0-official", "mai-image-2.7", "z-image-pro", "flux-kontext-pro",
          "flux-kontext-max", "minimax-h3-image",
        ].includes(model)
      ) {
        return { def: defOf(model, provider, kind), wireModel: model };
      }
      return null;
    }
    if (kind === "video") {
      if (model === "doubao-seedance-2.5-face") return { def: defOf("doubao-seedance-2.5-face", provider, kind), wireModel: model };
      if (model === "seedance-2-6") return { def: defOf("seedance-2-6", provider, kind), wireModel: model };
      if (model === "seedance-2-6-flash") return { def: defOf("seedance-2-6-flash", provider, kind), wireModel: model };
      if (model === "muse-video-2") return { def: defOf("muse-video-2", provider, kind), wireModel: model };
      if (/^veo3\.1/.test(model)) {
        const official = /-official$/.test(model);
        return { def: defOf(official ? "veo3.1-official" : "veo3.1", provider, kind), wireModel: model };
      }
      if (model === "kling-4-5-preview") return { def: defOf("kling-4-5-preview", provider, kind), wireModel: model };
      if (model === "kling-3-0") return { def: defOf("kling-3-0", provider, kind), wireModel: model };
      if (model === "midjourney-video") return { def: defOf("midjourney-video", provider, kind), wireModel: model };
      return null;
    }
    if (model === "suno-music") return { def: defOf("suno-music", provider, kind), wireModel: model };
    if (model === "suno-sounds") return { def: defOf("suno-sounds", provider, kind), wireModel: model };
    return null;
  }
  if (provider === "cometapi") {
    if (kind === "image") {
      if (/^seedream/i.test(model)) return { def: defOf("seedream", provider, kind), wireModel: model };
      if (/^flux/i.test(model)) return { def: defOf("flux", provider, kind), wireModel: model };
      if (model === "gemini-nano-banana-3" || model === "nano-banana-3") {
        return { def: defOf("nano-banana-3", provider, kind), wireModel: "gemini-nano-banana-3" };
      }
      if (/^gpt-image-2\.6/i.test(model)) return { def: defOf("gpt-image-2.6", provider, kind), wireModel: model };
      return { def: defOf("gpt-image", provider, kind), wireModel: model };
    }
    if (kind === "video") {
      if (/^kling-4(?:[.-]5)$/.test(model)) return { def: defOf("kling-4x", provider, kind), wireModel: "kling-4.5" };
      // Other kling-4.x ids are not wired: the legacy route below would send them to the wrong endpoint.
      if (/^kling-4/.test(model)) return null;
      if (/^kling/i.test(model)) return { def: defOf("kling", provider, kind), wireModel: model };
      if (/^veo3\.1/.test(model)) return { def: defOf("veo3.1", provider, kind), wireModel: model };
      if (/^minimax-h3/i.test(model)) return { def: defOf("minimax-h3", provider, kind), wireModel: model };
      // Seedance 2.6: CometAPI lists catalog id seedance-2.6 (code seedance-2-6); one family, canonical wire id.
      if (/^seedance-2[.-]6$/.test(model)) return { def: defOf("seedance-2.6", provider, kind), wireModel: "seedance-2.6" };
      if (/^seedance/i.test(model)) return { def: defOf("seedance", provider, kind), wireModel: model };
      return null;
    }
    return null;
  }
  if (provider === "beatapi" || speech.has(provider)) {
    const def = defOf(model, provider, kind);
    return def ? { def: def, wireModel: model } : null;
  }
  if (provider === custom.NAME) {
    return kind === "image" && custom.get().models.includes(model) ? { def: customDef(model), wireModel: model } : null;
  }
  if (provider === "opencode") {
    for (const def of openCodeDefs) {
      if (def.kind === kind && def.examples[0] === model) return { def: def, wireModel: model };
    }
    if (!openCodeLoaded && (kind === "image" || kind === "video")) {
      const slash = model.indexOf("/");
      const early = opencode.normalizeModel({ providerID: model.slice(0, Math.max(0, slash)), id: model.slice(slash + 1), type: kind });
      if (early) return { def: openCodeDefOf(early), wireModel: model };
    }
    return null;
  }
  return null;
}

function referencesOf(controls) {
  const images = controls.image_urls;
  const videos = controls.video_urls;
  return {
    imageUrls: Boolean(images),
    maxImageUrls: images ? images.max : null,
    maskUrl: Boolean(controls.mask_url),
    videoUrls: Boolean(videos),
    maxVideoUrls: videos ? videos.max : null,
  };
}

function makeEntry(def, model, wireModel) {
  const references = referencesOf(def.controls);
  let hasPoll = false;
  try {
    hasPoll = providers.pollUrlFor(def.provider, def.kind, model) !== null;
  } catch (err) {
    hasPoll = false;
  }
  return {
    provider: def.provider,
    kind: def.kind,
    family: def.family,
    model: model,
    wireModel: wireModel,
    pattern: def.pattern || null,
    openEnded: def.openEnded === true,
    examples: def.examples.slice(),
    controls: clone(def.controls),
    controlNames: Object.keys(def.controls),
    required: def.required.slice(),
    references: references,
    editing: def.kind === "image" && references.imageUrls,
    fixedAspectRatio: def.fixedAspectRatio || null,
    hasPoll: hasPoll,
    notes: def.notes.slice(),
  };
}

function targetOf(first, second, third) {
  if (first && typeof first === "object" && !Array.isArray(first)) {
    return { provider: first.provider, kind: first.kind, model: first.model };
  }
  return { provider: first, kind: second, model: third };
}

// catalogEntry(provider, kind, model) or catalogEntry({ provider, kind, model }).
// Returns a fresh copy describing the builder branch for that exact model, or null when no
// builder accepts it (unknown provider/kind/model, non-reapi music, ...).
function catalogEntry(first, second, third) {
  const target = targetOf(first, second, third);
  const branch = branchFor(target.provider, target.kind, target.model);
  if (!branch || !branch.def) return null;
  return makeEntry(branch.def, normalizeModel(target.provider, target.model), branch.wireModel);
}

function filterOf(first, second) {
  if (first && typeof first === "object" && !Array.isArray(first)) {
    return { provider: first.provider, kind: first.kind };
  }
  if (typeof first === "string") {
    return { provider: first, kind: second };
  }
  return { provider: undefined, kind: second };
}

// listCatalog() / listCatalog(provider) / listCatalog(provider, kind) / listCatalog({provider, kind}).
// One representative entry per builder branch (model = its first example), as fresh copies.
function listCatalog(first, second) {
  const filter = filterOf(first, second);
  const out = [];
  for (const def of DEFS) {
    if (filter.provider !== undefined && def.provider !== filter.provider) continue;
    if (filter.kind !== undefined && def.kind !== filter.kind) continue;
    const representative = def.examples[0];
    const branch = branchFor(def.provider, def.kind, representative);
    if (!branch) continue;
    out.push(makeEntry(def, representative, branch.wireModel));
  }
  for (const def of openCodeDefs.concat(custom.get().models.map(customDef))) {
    if (filter.provider !== undefined && def.provider !== filter.provider) continue;
    if (filter.kind !== undefined && def.kind !== filter.kind) continue;
    const representative = def.examples[0];
    const branch = branchFor(def.provider, def.kind, representative);
    if (!branch) continue;
    out.push(makeEntry(def, representative, branch.wireModel));
  }
  return out;
}

function isEntry(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && value.controls && typeof value.controls === "object");
}

// Accepts an entry, (provider, model) for an image, or (provider, kind, model).
function resolveEntry(first, second, third) {
  if (isEntry(first)) return first;
  if (third !== undefined) return catalogEntry(first, second, third);
  return catalogEntry(first, "image", second);
}

// True when the model's builder accepts image_urls (public HTTPS reference/edits on the same endpoint).
function supportsImageReferences(first, second, third) {
  const entry = resolveEntry(first, second, third);
  return Boolean(entry && entry.kind === "image" && entry.references && entry.references.imageUrls);
}

// True for image models whose builder takes reference images (see the editing note at the top).
function supportsEditing(first, second, third) {
  const entry = resolveEntry(first, second, third);
  return Boolean(entry && entry.kind === "image" && entry.editing);
}

// Maximum image_urls count for an image model, or null when references are not accepted.
function imageReferenceLimit(first, second, third) {
  const entry = resolveEntry(first, second, third);
  if (!entry || entry.kind !== "image" || !entry.references) return null;
  return entry.references.imageUrls ? entry.references.maxImageUrls : null;
}

// Representative image entries that accept references. Optional provider filter, positional or object.
function listImageModelsWithReferences(first, second) {
  const filter = filterOf(first, second);
  const query = {};
  if (filter.provider !== undefined) query.provider = filter.provider;
  query.kind = "image";
  return listCatalog(query).filter((entry) => entry.references.imageUrls);
}

// Pre-generation estimate. Returns verified per-request USD rates where audited (Suno V6 / Sounds);
// every other provider/model stays { known:false } with the reason rather than inventing a price.
function estimateCost(first, second, third) {
  const target = targetOf(first, second, third);
  const model = normalizeModel(target.provider, target.model);
  const key = target.provider && model ? target.provider + ":" + model : "";
  const verified = Object.prototype.hasOwnProperty.call(VERIFIED_PER_REQUEST_USD, key)
    ? VERIFIED_PER_REQUEST_USD[key]
    : null;
  if (typeof verified === "number") {
    return {
      known: true,
      provider: target.provider === undefined ? null : target.provider,
      kind: target.kind === undefined ? null : target.kind,
      model: model === "" ? null : model,
      amountUsd: verified,
      currency: "USD",
      reason: "verified-per-request",
    };
  }
  return {
    known: false,
    provider: target.provider === undefined ? null : target.provider,
    kind: target.kind === undefined ? null : target.kind,
    model: model === "" ? null : model,
    amountUsd: null,
    currency: null,
    reason: "no-deterministic-price",
  };
}

// Finished-job conversion: the provider reported usage.credits; only reAPI has a deterministic
// USD rate in this plugin (lib/panel.js). A valid credit count with no known rate still reports
// the credits, with known:false for the USD amount.
function reportedCost(first, second) {
  let provider = first;
  let credits = second;
  if (first && typeof first === "object" && !Array.isArray(first)) {
    provider = first.provider;
    credits = first.credits;
  }
  const valid = typeof credits === "number" && Number.isFinite(credits) && credits >= 0;
  if (!valid) {
    return { known: false, provider: provider === undefined ? null : provider, credits: null, amountUsd: null, currency: null, reason: "invalid-credits" };
  }
  const rate = USD_PER_CREDIT[provider];
  if (typeof rate !== "number") {
    return { known: false, provider: provider, credits: credits, amountUsd: null, currency: null, reason: "no-usd-per-credit" };
  }
  return { known: true, provider: provider, credits: credits, amountUsd: credits * rate, currency: "USD", reason: null };
}

// USD amount for reported credits, or null when no deterministic rate is known.
function creditsToUsd(provider, credits) {
  const cost = reportedCost(provider, credits);
  return cost.known ? cost.amountUsd : null;
}

module.exports = {
  PROVIDERS: PROVIDERS,
  KINDS: KINDS,
  USD_PER_CREDIT: USD_PER_CREDIT,
  MJ_VERSIONS: MJ_VERSIONS.slice(),
  MJ_NIJI_VERSIONS: MJ_NIJI_VERSIONS.slice(),
  normalizeModel: normalizeModel,
  catalogEntry: catalogEntry,
  listCatalog: listCatalog,
  setOpenCodeModels: setOpenCodeModels,
  openCodeModels: openCodeModels,
  entriesFor: listCatalog,
  supportsImageReferences: supportsImageReferences,
  supportsEditing: supportsEditing,
  imageReferenceLimit: imageReferenceLimit,
  listImageModelsWithReferences: listImageModelsWithReferences,
  imageModelsWithReferences: listImageModelsWithReferences,
  estimateCost: estimateCost,
  reportedCost: reportedCost,
  creditsToUsd: creditsToUsd,
};
