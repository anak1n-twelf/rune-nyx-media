"use strict";

// Node-only contract checks for lib/contracts.js: no npm install, no network, no real key.
// Run with: node test/contracts.test.js

const assert = require("node:assert/strict");
const providers = require("../lib/providers");
const catalog = require("../lib/catalog");
const contracts = require("../lib/contracts");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (error) {
    failed += 1;
    console.log("FAIL " + name + "\n     " + (error && error.message ? error.message : String(error)));
  }
}

function entry(provider, kind, model) {
  const found = catalog.catalogEntry(provider, kind, model);
  assert.ok(found, "expected a catalog entry for " + provider + " " + kind + " " + model);
  return found;
}

function replay(modelEntry, prompt, options) {
  return providers.buildRequest({
    provider: modelEntry.provider,
    kind: modelEntry.kind,
    model: modelEntry.model,
    prompt: prompt,
    options: options,
  });
}

function controlByName(list, name) {
  const found = list.find((control) => control.key === name);
  assert.ok(found, "expected control " + name);
  return found;
}

const REF = "https://example.com/reference.png";
const REF2 = "https://example.com/reference-2.png";
const MASK = "https://example.com/mask.png";
const VIDEO_REF = "https://cdn.example.org/clip.mp4";
const AUDIO_REF = "https://cdn.example.org/sound.mp3";

console.log("contracts: lib/contracts.js\n");

test("controlsFor preserves catalog order, drops references and redundant aliases", () => {
  const midjourney = entry("reapi", "image", "midjourney");
  const controls = contracts.controlsFor(midjourney);
  const keys = controls.map((control) => control.key);
  assert.deepEqual(keys, [
    "version", "aspect_ratio", "speed", "quality", "stylize", "chaos", "weird",
    "seed", "negative_prompt", "style", "stop", "raw", "draft", "hd", "tile", "niji",
    "content_filter", "sw", "cw", "dw", "iw", "extra",
  ]);
  assert.ok(!keys.includes("size"), "size alias must be omitted when aspect_ratio is shown");
  assert.ok(!keys.includes("image_urls"), "url-list controls belong to references");
  assert.deepEqual(controlByName(controls, "seed"), {
    key: "seed",
    type: "integer",
    values: undefined,
    min: 0,
    max: 4294967295,
    unverified: false,
    example: 42,
    uiKind: "number",
  });
  assert.deepEqual(controlByName(controls, "raw"), {
    key: "raw",
    type: "boolean",
    values: undefined,
    min: undefined,
    max: undefined,
    unverified: false,
    example: false,
    uiKind: "switch",
  });
  const aspect = controlByName(controls, "aspect_ratio");
  assert.equal(aspect.type, "string");
  assert.equal(aspect.uiKind, "text");
  assert.equal(aspect.example, "16:9");
  const version = controlByName(controls, "version");
  assert.equal(version.uiKind, "select");
  assert.ok(version.values.includes("8.1"));
  assert.equal(controlByName(controls, "quality").uiKind, "select");
  assert.equal(controlByName(controls, "stylize").uiKind, "number");
  assert.equal(controlByName(controls, "chaos").uiKind, "number");
  assert.equal(controlByName(controls, "stop").uiKind, "number");
});

test("controlsFor uses select for small integer ranges and number for wide ones", () => {
  const kling = entry("reapi", "video", "kling-4-5-preview");
  const klingControls = contracts.controlsFor(kling);
  assert.deepEqual(klingControls.map((control) => control.key), ["aspect_ratio", "duration", "resolution"]);
  const duration = controlByName(klingControls, "duration");
  assert.equal(duration.type, "integer");
  assert.equal(duration.uiKind, "select");
  assert.equal(duration.min, 3);
  assert.equal(duration.max, 45);

  const cometKling = entry("cometapi", "video", "kling-4.5");
  const cometControls = contracts.controlsFor(cometKling);
  assert.ok(!cometControls.some((control) => control.key === "image"));
  assert.equal(controlByName(cometControls, "duration").unverified, true);
  assert.equal(controlByName(cometControls, "duration").uiKind, "select");

  const seedance = entry("reapi", "video", "seedance-2-6");
  const seedanceControls = contracts.controlsFor(seedance);
  assert.deepEqual(seedanceControls.map((control) => control.key), [
    "duration", "resolution", "size", "generate_audio", "omni_reference_task_type",
  ]);
  assert.equal(controlByName(seedanceControls, "duration").uiKind, "select");
  assert.equal(controlByName(seedanceControls, "generate_audio").uiKind, "switch");
  assert.equal(controlByName(seedanceControls, "size").uiKind, "select");

  const cometSeedance = entry("cometapi", "video", "seedance-2.6");
  const seconds = controlByName(contracts.controlsFor(cometSeedance), "seconds");
  assert.equal(seconds.uiKind, "select");
  assert.equal(seconds.min, 4);
  assert.equal(seconds.max, 30);

  const suno = entry("reapi", "music", "suno-music");
  const sunoControls = contracts.controlsFor(suno);
  const sunoDuration = controlByName(sunoControls, "duration");
  assert.equal(sunoDuration.type, "integer");
  assert.equal(sunoDuration.uiKind, "number");
  assert.equal(sunoDuration.min, 10);
  assert.equal(sunoDuration.max, 360);
  const weight = controlByName(sunoControls, "style_weight");
  assert.equal(weight.type, "number");
  assert.equal(weight.uiKind, "number");
  assert.equal(controlByName(sunoControls, "version").uiKind, "select");
  assert.equal(controlByName(sunoControls, "custom_mode").uiKind, "switch");

  const nb21 = entry("reapi", "image", "nano-banana-2.1");
  const thinking = controlByName(contracts.controlsFor(nb21), "thinking_level");
  assert.equal(thinking.uiKind, "text");
  assert.equal(thinking.unverified, true);
});

// What only the panel fills in, about a job already made.
const FOLLOWUP_ONLY = ["action", "task_id", "index", "custom_id", "zoom_ratio", "direction", "dimensions", "own_prompt"];

test("controlsFor keeps every editable control across the catalog within the descriptor shape", () => {
  const allowedKeys = new Set(["key", "type", "values", "min", "max", "step", "default", "unverified", "example", "uiKind"]);
  const allowedKinds = new Set(["select", "switch", "number", "text"]);
  const all = catalog.listCatalog();
  assert.ok(all.length > 0);
  for (const modelEntry of all) {
    const controls = contracts.controlsFor(modelEntry);
    const keys = controls.map((control) => control.key);
    const expectedKeys = [];
    for (const key of Object.keys(modelEntry.controls)) {
      const raw = modelEntry.controls[key];
      if (!raw || typeof raw !== "object") continue;
      if (raw.type === "url-list" || raw.type === "url" || raw.aliasFor) continue;
      if (modelEntry.controls.task_id && FOLLOWUP_ONLY.includes(key)) continue;
      expectedKeys.push(key);
    }
    assert.deepEqual(keys, expectedKeys, modelEntry.provider + " " + modelEntry.model);
    for (const key of keys) {
      const raw = modelEntry.controls[key];
      assert.ok(raw, key);
      assert.ok(!["url", "url-list"].includes(raw.type), key);
      assert.ok(!(typeof raw.aliasFor === "string" && modelEntry.controls[raw.aliasFor]), key);
    }
    for (const control of controls) {
      for (const field of Object.keys(control)) {
        assert.ok(allowedKeys.has(field), "unexpected descriptor field " + field);
      }
      assert.ok(allowedKinds.has(control.uiKind), control.key + " has bad uiKind");
      if (control.type === "enum") assert.equal(control.uiKind, "select");
      if (control.type === "boolean") assert.equal(control.uiKind, "switch");
      if (control.type === "string" || control.type === "passthrough") assert.equal(control.uiKind, "text");
    }
  }
});

test("referenceSlotsFor detects frame, reference, video, audio and mask slots", () => {
  const kling = entry("reapi", "video", "kling-4-5-preview");
  assert.deepEqual(contracts.referenceSlotsFor(kling), {
    supported: true,
    slots: [
      { role: "first_frame", field: "first_frame_image", mediaKind: "image", max: 1 },
      { role: "last_frame", field: "last_frame_image", mediaKind: "image", max: 1 },
      { role: "reference", field: "image_urls", mediaKind: "image", max: 2, isArray: true },
    ],
    modes: [
      { id: "frames", roles: ["first_frame", "last_frame"] },
      { id: "guidance", roles: ["reference"] },
    ],
  });

  const cometKling = entry("cometapi", "video", "kling-4.5");
  assert.deepEqual(contracts.referenceSlotsFor(cometKling), {
    supported: true,
    slots: [{ role: "reference", field: "image", mediaKind: "image", max: 1, isArray: false }],
    modes: [],
  });

  const seedance = entry("reapi", "video", "seedance-2-6");
  assert.deepEqual(contracts.referenceSlotsFor(seedance), {
    supported: true,
    slots: [
      { role: "reference", field: "image_urls", mediaKind: "image", max: 30, isArray: true },
      { role: "video", field: "video_urls", mediaKind: "video", max: 10, isArray: true },
      { role: "audio", field: "audio_urls", mediaKind: "audio", max: 10, isArray: true },
    ],
    modes: [],
  });

  const gpt = entry("reapi", "image", "gpt-image-2.6-flare");
  assert.deepEqual(contracts.referenceSlotsFor(gpt), {
    supported: true,
    slots: [
      { role: "reference", field: "image_urls", mediaKind: "image", max: 16, isArray: true },
      { role: "mask", field: "mask_url", mediaKind: "image", max: 1, isArray: false },
    ],
    modes: [],
  });

  const nanoBanana = entry("reapi", "image", "nano-banana-3");
  assert.deepEqual(contracts.referenceSlotsFor(nanoBanana), {
    supported: true,
    slots: [
      { role: "reference", field: "image_urls", mediaKind: "image", max: 14, isArray: true },
      { role: "video", field: "video_urls", mediaKind: "video", max: 10, isArray: true },
      { role: "mask", field: "mask_url", mediaKind: "image", max: 1, isArray: false },
    ],
    modes: [],
  });

  const veo = entry("reapi", "video", "veo3.1-fast");
  assert.deepEqual(contracts.referenceSlotsFor(veo), { supported: false, slots: [], modes: [] });
  const suno = entry("reapi", "music", "suno-music");
  assert.deepEqual(contracts.referenceSlotsFor(suno), { supported: false, slots: [], modes: [] });
  const seedream = entry("cometapi", "image", "seedream-5-0-pro-260628");
  assert.deepEqual(contracts.referenceSlotsFor(seedream), { supported: false, slots: [], modes: [] });
});

test("validateReferences enforces Kling 4.5 frames vs guidance and last_frame rules", () => {
  const kling = entry("reapi", "video", "kling-4-5-preview");
  assert.doesNotThrow(() =>
    contracts.validateReferences(kling, [
      { url: REF, role: "first_frame" },
      { url: REF2, role: "last_frame" },
    ]),
  );
  assert.doesNotThrow(() =>
    contracts.validateReferences(kling, [
      { url: REF, role: "reference" },
      { url: REF2, role: "reference" },
    ]),
  );
  assert.throws(
    () => contracts.validateReferences(kling, [{ url: REF, role: "last_frame" }]),
    /last_frame.*requires.*first_frame/i,
  );
  assert.throws(
    () =>
      contracts.validateReferences(kling, [
        { url: REF, role: "first_frame" },
        { url: REF2, role: "last_frame" },
        { url: REF, role: "reference" },
      ]),
    /cannot mix reference modes: frames, guidance/i,
  );
  assert.throws(
    () =>
      contracts.validateReferences(kling, [
        { url: REF, role: "reference" },
        { url: REF2, role: "reference" },
        { url: REF, role: "reference" },
      ]),
    /max 2/i,
  );
});

test("validateReferences checks mask rules for gpt-image and Seedance 2.6 image+video+audio", () => {
  const gpt = entry("reapi", "image", "gpt-image-2.6-flare");
  assert.throws(
    () => contracts.validateReferences(gpt, [{ url: MASK, role: "mask" }]),
    /mask.*requires.*reference/i,
  );
  assert.doesNotThrow(() =>
    contracts.validateReferences(gpt, [
      { url: REF, role: "reference" },
      { url: MASK, role: "mask" },
    ]),
  );

  const nanoBanana = entry("reapi", "image", "nano-banana-3");
  assert.throws(
    () => contracts.validateReferences(nanoBanana, [{ url: MASK, role: "mask" }]),
    /mask.*requires.*reference/i,
  );
  assert.doesNotThrow(() =>
    contracts.validateReferences(nanoBanana, [
      { url: REF, role: "reference" },
      { url: MASK, role: "mask" },
    ]),
  );

  const seedance = entry("reapi", "video", "seedance-2-6");
  assert.doesNotThrow(() =>
    contracts.validateReferences(seedance, [
      { url: REF, role: "reference" },
      { url: VIDEO_REF, role: "video" },
      { url: AUDIO_REF, role: "audio" },
    ]),
  );
  assert.throws(
    () =>
      contracts.validateReferences(
        seedance,
        Array.from({ length: 31 }, () => ({ url: REF, role: "reference" })),
      ),
    /max 30/i,
  );
  assert.throws(
    () =>
      contracts.validateReferences(
        seedance,
        Array.from({ length: 11 }, () => ({ url: VIDEO_REF, role: "video" })),
      ),
    /max 10/i,
  );
});

test("validateReferences rejects private, loopback and non-HTTPS URLs and unknown roles", () => {
  const midjourney = entry("reapi", "image", "midjourney");
  const badUrls = [
    "http://example.com/reference.png",
    "https://127.0.0.1/reference.png",
    "https://localhost/reference.png",
    "https://192.168.1.5/reference.png",
    "https://10.0.0.8/reference.png",
    "https://user:pass@example.com/reference.png",
    "data:image/png;base64,AAAA",
    "file:///C:/reference.png",
  ];
  for (const url of badUrls) {
    assert.throws(
      () => contracts.validateReferences(midjourney, [{ url: url, role: "reference" }]),
      /public HTTPS URL/i,
      url,
    );
  }
  assert.throws(
    () => contracts.validateReferences(midjourney, [{ url: REF, role: "video" }]),
    /unsupported reference role/i,
  );
  const veo = entry("reapi", "video", "veo3.1-fast");
  assert.throws(
    () => contracts.validateReferences(veo, [{ url: REF, role: "reference" }]),
    /unsupported reference role/i,
  );
  assert.throws(
    () => contracts.validateReferences(midjourney, "not-an-array"),
    /must be an array/i,
  );
});

test("buildOptions replays image models: Midjourney, GPT Image and Nano Banana 3", () => {
  const midjourney = entry("reapi", "image", "midjourney");
  const midOptions = contracts.buildOptions(
    midjourney,
    {
      version: "8.1",
      aspect_ratio: "16:9",
      speed: "fast",
      quality: "0.5",
      stylize: "250",
      chaos: "10",
      weird: "",
      seed: "42",
      negative_prompt: "blurry",
      style: undefined,
      stop: "90",
      raw: "false",
      draft: "",
      hd: null,
      tile: "false",
      niji: false,
      content_filter: "true",
    },
    [
      { url: REF, role: "reference" },
      { url: REF2, role: "reference" },
    ],
  );
  assert.strictEqual(midOptions.version, "8.1");
  assert.strictEqual(midOptions.quality, 0.5);
  assert.strictEqual(midOptions.stylize, 250);
  assert.strictEqual(midOptions.chaos, 10);
  assert.strictEqual(midOptions.seed, 42);
  assert.strictEqual(midOptions.stop, 90);
  assert.strictEqual(midOptions.raw, false);
  assert.strictEqual(midOptions.niji, false);
  assert.strictEqual(midOptions.content_filter, true);
  assert.ok(!("weird" in midOptions));
  assert.ok(!("style" in midOptions));
  assert.ok(!("draft" in midOptions));
  assert.ok(!("hd" in midOptions));
  assert.ok(!("size" in midOptions));
  assert.deepEqual(midOptions.image_urls, [REF, REF2]);
  const midRequest = replay(midjourney, "a lighthouse at dawn", midOptions);
  assert.equal(midRequest.provider, "reapi");
  assert.equal(midRequest.body.model, "midjourney");
  assert.equal(midRequest.body.size, "16:9");
  assert.equal(midRequest.body.version, "8.1");
  assert.equal(midRequest.body.speed, "fast");
  assert.equal(midRequest.body.quality, 0.5);
  assert.equal(midRequest.body.stylize, 250);
  assert.equal(midRequest.body.chaos, 10);
  assert.equal(midRequest.body.seed, 42);
  assert.equal(midRequest.body.stop, 90);
  assert.equal(midRequest.body.raw, false);
  assert.equal(midRequest.body.niji, false);
  assert.equal(midRequest.body.content_filter, true);
  assert.equal(midRequest.body.negative_prompt, "blurry");
  assert.deepEqual(midRequest.body.image_urls, [REF, REF2]);

  const gpt = entry("reapi", "image", "gpt-image-2.6-flare");
  const gptOptions = contracts.buildOptions(
    gpt,
    {
      size: "1536x1024",
      quality: "high",
      complexity: "",
      background: "transparent",
      output_format: "png",
    },
    [
      { url: REF, role: "reference" },
      { url: MASK, role: "mask" },
    ],
  );
  assert.deepEqual(gptOptions, {
    size: "1536x1024",
    quality: "high",
    background: "transparent",
    output_format: "png",
    image_urls: [REF],
    mask_url: MASK,
  });
  const gptRequest = replay(gpt, "a red kite over a hill", gptOptions);
  assert.equal(gptRequest.body.model, "gpt-image-2.6-flare");
  assert.equal(gptRequest.body.size, "1536x1024");
  assert.equal(gptRequest.body.quality, "high");
  assert.equal(gptRequest.body.background, "transparent");
  assert.equal(gptRequest.body.output_format, "png");
  assert.deepEqual(gptRequest.body.image_urls, [REF]);
  assert.equal(gptRequest.body.mask_url, MASK);
  assert.equal(gptRequest.body.n, 1);

  const nanoBanana = entry("reapi", "image", "nano-banana-3");
  const nbOptions = contracts.buildOptions(
    nanoBanana,
    {
      task: "generate",
      aspect_ratio: "16:9",
      resolution: "2k",
      background: "auto",
      output_format: "png",
      google_search: "true",
      google_image_search: false,
      thinking_level: "high",
    },
    [
      { url: REF, role: "reference" },
      { url: VIDEO_REF, role: "video" },
      { url: MASK, role: "mask" },
    ],
  );
  assert.equal(nbOptions.google_search, true);
  assert.equal(nbOptions.google_image_search, false);
  assert.deepEqual(nbOptions.image_urls, [REF]);
  assert.deepEqual(nbOptions.video_urls, [VIDEO_REF]);
  assert.equal(nbOptions.mask_url, MASK);
  const nbRequest = replay(nanoBanana, "a glass forest", nbOptions);
  assert.equal(nbRequest.body.model, "nano-banana-3");
  assert.equal(nbRequest.body.task, "generate");
  assert.equal(nbRequest.body.aspect_ratio, "16:9");
  assert.equal(nbRequest.body.resolution, "2k");
  assert.equal(nbRequest.body.background, "auto");
  assert.equal(nbRequest.body.output_format, "png");
  assert.equal(nbRequest.body.google_search, true);
  assert.equal(nbRequest.body.google_image_search, false);
  assert.equal(nbRequest.body.thinking_level, "high");
  assert.deepEqual(nbRequest.body.image_urls, [REF]);
  assert.deepEqual(nbRequest.body.video_urls, [VIDEO_REF]);
  assert.equal(nbRequest.body.mask_url, MASK);
});

test("buildOptions replays video models: Kling 4.5, Seedance 2.6 and Veo 3.1", () => {
  const kling = entry("reapi", "video", "kling-4-5-preview");
  const frameOptions = contracts.buildOptions(
    kling,
    { duration: "5", resolution: "1080p" },
    [
      { url: REF, role: "first_frame" },
      { url: REF2, role: "last_frame" },
    ],
  );
  assert.deepEqual(frameOptions, {
    duration: 5,
    resolution: "1080p",
    first_frame_image: REF,
    last_frame_image: REF2,
  });
  const frameRequest = replay(kling, "camera drifts forward", frameOptions);
  assert.equal(frameRequest.body.model, "kling-4-5-preview");
  assert.equal(frameRequest.body.resolution, "1080p");
  assert.equal(frameRequest.body.duration, 5);
  assert.equal(frameRequest.body.first_frame_image, REF);
  assert.equal(frameRequest.body.last_frame_image, REF2);
  assert.equal(frameRequest.body.image_urls, undefined);

  const guidanceOptions = contracts.buildOptions(
    kling,
    { duration: "10", resolution: "480p" },
    [
      { url: REF, role: "reference" },
      { url: REF2, role: "reference" },
    ],
  );
  assert.deepEqual(guidanceOptions, {
    duration: 10,
    resolution: "480p",
    image_urls: [REF, REF2],
  });
  const guidanceRequest = replay(kling, "turn the scene to winter", guidanceOptions);
  assert.deepEqual(guidanceRequest.body.image_urls, [REF, REF2]);
  assert.equal(guidanceRequest.body.duration, 10);
  assert.equal(guidanceRequest.body.resolution, "480p");

  const textOptions = contracts.buildOptions(kling, { aspect_ratio: "16:9", duration: "5" }, []);
  const textRequest = replay(kling, "waves on a beach", textOptions);
  assert.equal(textRequest.body.aspect_ratio, "16:9");

  const cometKling = entry("cometapi", "video", "kling-4.5");
  const cometOptions = contracts.buildOptions(
    cometKling,
    { duration: "5", resolution: "720p" },
    [{ url: REF, role: "reference" }],
  );
  assert.deepEqual(cometOptions, { duration: 5, resolution: "720p", image: REF });
  assert.ok(!("image_urls" in cometOptions));
  const cometRequest = replay(cometKling, "a paper boat", cometOptions);
  assert.ok(cometRequest.url.endsWith("/image-to-video/kling-4.5"));
  assert.equal(cometRequest.body.contents.find((item) => item.type === "first_frame").url, REF);
  assert.equal(cometRequest.body.settings.duration, 5);
  assert.equal(cometRequest.body.settings.resolution, "720p");

  const seedance = entry("reapi", "video", "seedance-2-6");
  const seedanceOptions = contracts.buildOptions(
    seedance,
    {
      duration: "5",
      resolution: "1080p",
      size: "16:9",
      generate_audio: "true",
      omni_reference_task_type: "reference",
    },
    [
      { url: REF, role: "reference" },
      { url: REF2, role: "reference" },
      { url: VIDEO_REF, role: "video" },
      { url: AUDIO_REF, role: "audio" },
    ],
  );
  assert.equal(seedanceOptions.duration, 5);
  assert.equal(seedanceOptions.generate_audio, true);
  assert.deepEqual(seedanceOptions.image_urls, [REF, REF2]);
  assert.deepEqual(seedanceOptions.video_urls, [VIDEO_REF]);
  assert.deepEqual(seedanceOptions.audio_urls, [AUDIO_REF]);
  const seedanceRequest = replay(seedance, "a paper boat in a storm", seedanceOptions);
  assert.equal(seedanceRequest.body.model, "seedance-2-6");
  assert.equal(seedanceRequest.body.duration, 5);
  assert.equal(seedanceRequest.body.resolution, "1080p");
  assert.equal(seedanceRequest.body.size, "16:9");
  assert.equal(seedanceRequest.body.generate_audio, true);
  assert.equal(seedanceRequest.body.omni_reference_task_type, "reference");
  assert.deepEqual(seedanceRequest.body.image_urls, [REF, REF2]);
  assert.deepEqual(seedanceRequest.body.video_urls, [VIDEO_REF]);
  assert.deepEqual(seedanceRequest.body.audio_urls, [AUDIO_REF]);

  const veo = entry("reapi", "video", "veo3.1-fast");
  const veoOptions = contracts.buildOptions(
    veo,
    { aspect_ratio: "9:16", resolution: "1080p" },
    [],
  );
  assert.deepEqual(veoOptions, { aspect_ratio: "9:16", resolution: "1080p" });
  const veoRequest = replay(veo, "a hummingbird in slow motion", veoOptions);
  assert.equal(veoRequest.body.model, "veo3.1-fast");
  assert.equal(veoRequest.body.aspect_ratio, "9:16");
  assert.equal(veoRequest.body.resolution, "1080p");

  const veoOfficial = entry("reapi", "video", "veo3.1-fast-official");
  const officialOptions = contracts.buildOptions(
    veoOfficial,
    { aspect_ratio: "16:9", resolution: "720p", generate_audio: "true" },
    [],
  );
  assert.equal(officialOptions.generate_audio, true);
  const officialRequest = replay(veoOfficial, "a lantern in the rain", officialOptions);
  assert.equal(officialRequest.body.generate_audio, true);
});

test("buildOptions replays music models: Suno Music and Suno Sounds", () => {
  const sunoMusic = entry("reapi", "music", "suno-music");
  const songOptions = contracts.buildOptions(
    sunoMusic,
    {
      version: "V6",
      custom_mode: "true",
      instrumental: "false",
      style: "pop",
      title: "Blue horizon",
      negative_tags: "",
      vocal_gender: "f",
      style_weight: "0.5",
      weirdness_constraint: "0.25",
      audio_weight: "0.75",
      persona_id: "",
      persona_model: "",
      duration: "60",
    },
    [],
  );
  assert.strictEqual(songOptions.custom_mode, true);
  assert.strictEqual(songOptions.instrumental, false);
  assert.strictEqual(songOptions.style_weight, 0.5);
  assert.strictEqual(songOptions.weirdness_constraint, 0.25);
  assert.strictEqual(songOptions.audio_weight, 0.75);
  assert.strictEqual(songOptions.duration, 60);
  assert.ok(!("negative_tags" in songOptions));
  assert.ok(!("persona_id" in songOptions));
  assert.ok(!("persona_model" in songOptions));
  const songRequest = replay(sunoMusic, "lyrics line", songOptions);
  assert.equal(songRequest.body.model, "suno-music");
  assert.equal(songRequest.body.version, "V6");
  assert.equal(songRequest.body.custom_mode, true);
  assert.equal(songRequest.body.instrumental, false);
  assert.equal(songRequest.body.style, "pop");
  assert.equal(songRequest.body.title, "Blue horizon");
  assert.equal(songRequest.body.vocal_gender, "f");
  assert.equal(songRequest.body.style_weight, 0.5);
  assert.equal(songRequest.body.weirdness_constraint, 0.25);
  assert.equal(songRequest.body.audio_weight, 0.75);
  assert.equal(songRequest.body.duration, 60);

  const sunoSounds = entry("reapi", "music", "suno-sounds");
  const soundOptions = contracts.buildOptions(
    sunoSounds,
    {
      version: "V6",
      sound_loop: "true",
      sound_tempo: "120",
      sound_key: "Any",
      grab_lyrics: "false",
    },
    [],
  );
  assert.deepEqual(soundOptions, {
    version: "V6",
    sound_loop: true,
    sound_tempo: 120,
    sound_key: "Any",
    grab_lyrics: false,
  });
  const soundRequest = replay(sunoSounds, "rain on a tin roof", soundOptions);
  assert.equal(soundRequest.body.model, "suno-sounds");
  assert.equal(soundRequest.body.version, "V6");
  assert.equal(soundRequest.body.sound_loop, true);
  assert.equal(soundRequest.body.sound_tempo, 120);
  assert.equal(soundRequest.body.sound_key, "Any");
  assert.equal(soundRequest.body.grab_lyrics, false);
  assert.equal(soundRequest.body.prompt, "rain on a tin roof");
});

test("buildOptions rejects invalid draft values and reference controls, and skips empty values", () => {
  const midjourney = entry("reapi", "image", "midjourney");
  assert.throws(
    () => contracts.buildOptions(midjourney, { speed: "warp" }, []),
    /must be one of/i,
  );
  assert.throws(
    () => contracts.buildOptions(midjourney, { stylize: "1001" }, []),
    /must be <= 1000/i,
  );
  assert.throws(
    () => contracts.buildOptions(midjourney, { stylize: "1.5" }, []),
    /integer/i,
  );
  assert.throws(
    () => contracts.buildOptions(midjourney, { raw: "maybe" }, []),
    /boolean/i,
  );
  assert.throws(
    () => contracts.buildOptions(midjourney, { nope: "x" }, []),
    /unknown control/i,
  );
  assert.throws(
    () => contracts.buildOptions(midjourney, { image_urls: [REF] }, []),
    /reference control/i,
  );
  assert.throws(
    () =>
      contracts.buildOptions(midjourney, {}, [{ url: "https://127.0.0.1/a.png", role: "reference" }]),
    /public HTTPS URL/i,
  );
  const emptyOptions = contracts.buildOptions(
    midjourney,
    { style: "", negative_prompt: undefined, seed: null },
    [],
  );
  assert.deepEqual(emptyOptions, {});

  // -1 is listed as alsoAllow on doubao seedance duration ("default"), so the declared exception is accepted.
  const doubao = entry("reapi", "video", "doubao-seedance-2.5-face");
  assert.deepStrictEqual(contracts.buildOptions(doubao, { duration: "-1" }, []), { duration: -1 });
  assert.throws(() => contracts.buildOptions(doubao, { duration: "3" }, []), /must be >= 4/i);
});

console.log("\ncontracts: " + passed + " passed, " + failed + " failed");
if (failed > 0) process.exitCode = 1;
