"use strict";

// Node-only checks for lib/catalog.js and lib/presets.js: no npm install, no network, no real key.
// Run with: node test/catalog.test.js
// The catalog claims are replayed against providers.buildRequest (control examples, reference
// caps, preset options), so catalog and builders cannot drift apart silently.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const providers = require("../lib/providers");
const catalog = require("../lib/catalog");
const presets = require("../lib/presets");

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

function build(provider, kind, model, options) {
  return providers.buildRequest({ provider: provider, kind: kind, model: model, prompt: "catalog check", options: options });
}

function entry(provider, kind, model) {
  const found = catalog.catalogEntry(provider, kind, model);
  assert.ok(found, "expected a catalog entry for " + provider + " " + kind + " " + model);
  return found;
}

function byId(list, id) {
  for (const item of list) {
    if (item.id === id) return item;
  }
  return null;
}

const REF = "https://example.com/reference.png";

console.log("catalog: lib/catalog.js + lib/presets.js\n");

test("listCatalog covers every provider/kind branch the builders have, music only on reapi, speech on its own three", () => {
  const all = catalog.listCatalog();
  assert.strictEqual(all.length, 54);
  assert.deepStrictEqual(Array.from(new Set(all.filter((e) => e.kind === "speech").map((e) => e.provider))), ["elevenlabs", "xai", "fishaudio"]);
  assert.deepStrictEqual(
    all.filter((e) => e.kind === "music").map((e) => e.provider),
    ["reapi", "reapi"],
  );
  assert.strictEqual(catalog.listCatalog("reapi").length, 29);
  assert.strictEqual(catalog.listCatalog({ provider: "cometapi", kind: "image" }).length, 5);
  assert.strictEqual(catalog.listCatalog("openai").length, 0);
  assert.strictEqual(catalog.listCatalog("google").length, 0);
  for (const e of all) {
    assert.ok(e.provider && e.kind && e.family && e.model, JSON.stringify(e));
    assert.deepStrictEqual(e.controlNames, Object.keys(e.controls));
  }
});

test("catalogEntry matches builder branches, aliases and prefixes, and refuses the rest", () => {
  const prefixed = entry("reapi", "image", "reapi-gpt-image-2.6-flare");
  assert.strictEqual(prefixed.model, "gpt-image-2.6-flare");
  assert.strictEqual(prefixed.wireModel, "gpt-image-2.6-flare");
  assert.strictEqual(prefixed.family, "gpt-image");
  const alias = entry("reapi", "image", "gemini-nano-banana-3");
  assert.strictEqual(alias.model, "gemini-nano-banana-3");
  assert.strictEqual(alias.wireModel, "nano-banana-3");
  assert.strictEqual(entry("reapi", "image", "nano-banana-3-official").wireModel, "nano-banana-3-official");
  assert.strictEqual(entry("cometapi", "image", "nano-banana-3").wireModel, "gemini-nano-banana-3");
  const fixed = entry("cometapi", "image", "gpt-image-2.6-fast");
  assert.strictEqual(fixed.family, "gpt-image-2.6");
  assert.strictEqual(fixed.fixedAspectRatio, "1:1");
  assert.ok(!fixed.controlNames.includes("size"));
  assert.strictEqual(catalog.catalogEntry("openai", "image", "gpt-image-2"), null);
  assert.strictEqual(catalog.catalogEntry("google", "image", "gemini-nano-banana-3"), null);
  assert.strictEqual(catalog.catalogEntry("google", "video", "gemini-omni-1.2-flash"), null);
  assert.strictEqual(catalog.catalogEntry("cometapi", "music", "suno-music"), null);
  assert.strictEqual(catalog.catalogEntry("reapi", "image", "not-a-model"), null);
  assert.strictEqual(catalog.catalogEntry("dalle", "image", "x"), null);
  // Object form resolves the same.
  assert.deepStrictEqual(
    catalog.catalogEntry({ provider: "reapi", kind: "image", model: "midjourney" }),
    entry("reapi", "image", "midjourney"),
  );
});

test("image control lists match each builder allow list exactly", () => {
  const expected = {
    "reapi|midjourney-v9": ["action", "aspect_ratio", "size", "speed", "hd", "thinking", "image_urls", "negative_prompt", "stylize", "chaos", "weird", "seed", "raw", "tile", "iw", "sref", "sw", "profile", "extra", "content_filter", "parent_task_id", "task_id", "index", "mode"],
    "reapi|midjourney": ["version", "aspect_ratio", "size", "speed", "quality", "stylize", "chaos", "weird", "seed", "negative_prompt", "style", "stop", "raw", "draft", "hd", "tile", "niji", "content_filter", "image_urls", "action", "task_id", "index", "custom_id", "zoom_ratio", "direction", "dimensions", "sref", "sw", "cref", "cw", "dref", "dw", "iw", "extra", "own_prompt"],
    "reapi|nano-banana-2.1": ["aspect_ratio", "resolution", "thinking_level", "google_search", "image_urls"],
    "reapi|nano-banana-3": ["task", "aspect_ratio", "resolution", "image_urls", "background", "output_format", "mask_url", "video_urls", "google_search", "google_image_search", "thinking_level"],
    "reapi|gpt-image": ["size", "quality", "complexity", "background", "output_format", "image_urls", "mask_url"],
    "reapi|muse-image-2": ["aspect_ratio", "resolution", "content_filter", "image_urls"],
    "reapi|doubao-seedream-5-5": ["resolution", "background", "output_format", "content_filter", "image_urls"],
    "reapi|doubao-seedream-5-0-pro": ["aspect_ratio", "resolution", "background", "output_format", "content_filter", "image_urls"],
    "reapi|flux-3.1-image": ["mode", "resolution", "aspect_ratio", "image_urls", "mask_url", "output_format", "safety_tolerance", "content_filter", "width", "height"],
    "reapi|qwen-image-3.0": ["aspect_ratio", "resolution", "negative_prompt", "prompt_extend", "prompt_extend_mode", "content_filter", "image_urls"],
    "reapi|qwen-image-3.0-pro": ["aspect_ratio", "resolution", "negative_prompt", "prompt_extend", "prompt_extend_mode", "content_filter", "image_urls"],
    "reapi|grok-imagine-image-2-0": ["aspect_ratio", "resolution", "quality", "image_urls"],
    "reapi|grok-imagine-image-2.0-official": ["aspect_ratio", "resolution", "quality", "image_urls"],
    "reapi|mai-image-2.7": ["aspect_ratio", "resolution", "width", "height", "background", "image_urls"],
    "reapi|z-image-pro": ["width", "height", "seed", "prompt_extend"],
    "reapi|flux-kontext-pro": ["aspect_ratio", "output_format", "safety_tolerance", "prompt_upsampling", "seed", "image_urls"],
    "reapi|flux-kontext-max": ["aspect_ratio", "output_format", "safety_tolerance", "prompt_upsampling", "seed", "image_urls"],
    "reapi|minimax-h3-image": ["aspect_ratio", "resolution", "disable_prompt_enhanced", "output_format", "output_compression", "image_urls"],
    "beatapi|mj-v9": ["aspect_ratio", "quality", "image_urls", "action", "task_id", "index"],
    "beatapi|muse-image-2": ["aspect_ratio", "image_urls"],
    "cometapi|nano-banana-3": ["aspect_ratio", "resolution", "image_urls", "background", "output_format"],
    "cometapi|seedream": ["size", "output_format", "watermark"],
    "cometapi|flux": [],
    "cometapi|gpt-image-2.6": ["quality", "output_format", "background"],
    "cometapi|gpt-image": ["size", "quality", "output_format", "background"],
  };
  const images = catalog.listCatalog({ kind: "image" });
  assert.strictEqual(images.length, Object.keys(expected).length);
  for (const e of images) {
    const key = e.provider + "|" + e.family;
    assert.deepStrictEqual(e.controlNames, expected[key], key);
  }
});

test("every catalogued image control example is accepted by buildRequest for its model", () => {
  for (const e of catalog.listCatalog({ kind: "image" })) {
    for (const name of e.controlNames) {
      const options = {};
      // reapi gpt-image: a mask needs a reference image next to it.
      if (name === "mask_url" && e.provider === "reapi" && e.family === "gpt-image") {
        options.image_urls = [REF];
      }
      if (e.provider === "beatapi" && (name === "task_id" || name === "index")) {
        Object.assign(options, { action: "variation", task_id: "task_123", index: 1 });
      }
      // reapi midjourney-v9: follow-up controls need their action context.
      if (e.provider === "reapi" && e.family === "midjourney-v9") {
        if (name === "parent_task_id" || name === "task_id") {
          options.action = "upscale";
          options.index = 1;
        } else if (name === "index") {
          options.action = "upscale";
          options.parent_task_id = "task_123";
        } else if (name === "mode") {
          options.action = "upscale";
          options.parent_task_id = "task_123";
          options.index = 1;
        }
      }
      // reapi midjourney: action-dependent controls need their action context.
      if (e.provider === "reapi" && e.family === "midjourney") {
        if (name === "task_id") {
          options.action = "upscale";
          options.index = 1;
        } else if (name === "index" || name === "custom_id") {
          options.action = "upscale";
          options.task_id = "task_123";
        } else if (name === "zoom_ratio") {
          options.action = "zoom";
          options.task_id = "task_123";
          options.index = 1;
        } else if (name === "direction") {
          options.action = "pan";
          options.task_id = "task_123";
          options.index = 1;
        } else if (name === "dimensions") {
          options.action = "blend";
          options.image_urls = [REF, REF];
        } else if (name === "own_prompt") {
          options.action = "remix_subtle";
          options.task_id = "task_123";
          options.index = 1;
        }
      }
      options[name] = JSON.parse(JSON.stringify(e.controls[name].example));
      assert.doesNotThrow(
        () => build(e.provider, "image", e.model, options),
        e.provider + " " + e.family + " control " + name,
      );
    }
  }
});

test("unverified controls are marked, verified ones are not", () => {
  const gpt = entry("reapi", "image", "gpt-image-2.4");
  assert.strictEqual(gpt.controls.quality.unverified, true);
  assert.strictEqual(gpt.controls.complexity.unverified, true);
  assert.strictEqual(gpt.controls.output_format.unverified, true);
  assert.strictEqual(gpt.controls.background.unverified, undefined);
  const nb21 = entry("reapi", "image", "nano-banana-2.1");
  assert.strictEqual(nb21.controls.thinking_level.unverified, true);
  const cometNb = entry("cometapi", "image", "gemini-nano-banana-3");
  assert.strictEqual(cometNb.controls.aspect_ratio.unverified, true);
  assert.strictEqual(cometNb.controls.resolution.unverified, true);
  const seedream = entry("cometapi", "image", "seedream-5-0-pro-260628");
  assert.strictEqual(seedream.controls.size.unverified, true);
});

test("references and editing: caps 16/14, mask and video urls only where the builder takes them", () => {
  const gpt = entry("reapi", "image", "gpt-image-2.6-flare");
  assert.deepStrictEqual(gpt.references, { imageUrls: true, maxImageUrls: 16, maskUrl: true, videoUrls: false, maxVideoUrls: null });
  assert.strictEqual(gpt.editing, true);
  for (const pair of [
    ["reapi", "midjourney"], ["reapi", "nano-banana-2.1"], ["reapi", "nano-banana-3"],
    ["cometapi", "gemini-nano-banana-3"],
  ]) {
    const e = entry(pair[0], "image", pair[1]);
    assert.strictEqual(e.references.maxImageUrls, 14, pair[1]);
    assert.strictEqual(e.editing, true, pair[1]);
  }
  assert.strictEqual(entry("reapi", "image", "nano-banana-3").references.maskUrl, true);
  assert.deepStrictEqual(
    [entry("reapi", "image", "nano-banana-3").references.videoUrls, entry("reapi", "image", "nano-banana-3").references.maxVideoUrls],
    [true, 10],
  );
  for (const pair of [
    ["cometapi", "seedream-5-0-pro-260628"], ["cometapi", "flux-1.1-pro"],
    ["cometapi", "gpt-image-2"], ["cometapi", "gpt-image-2.6-fast"],
  ]) {
    const e = entry(pair[0], "image", pair[1]);
    assert.strictEqual(e.references.imageUrls, false, pair[1]);
    assert.strictEqual(e.references.maxImageUrls, null, pair[1]);
    assert.strictEqual(e.editing, false, pair[1]);
  }
  // The caps are the builder's caps: at the cap builds, one over throws.
  for (const e of catalog.listCatalog({ kind: "image" })) {
    if (!e.references.imageUrls) continue;
    const max = e.references.maxImageUrls;
    assert.doesNotThrow(() => build(e.provider, "image", e.model, { image_urls: Array(max).fill(REF) }), e.model);
    assert.throws(
      () => build(e.provider, "image", e.model, { image_urls: Array(max + 1).fill(REF) }),
      e.model === "mj-v9" ? /takes one image/ : new RegExp("1 to " + max),
      e.model,
    );
  }
});

test("reference helpers: supports, limits and the reference-model list", () => {
  assert.strictEqual(catalog.supportsImageReferences("reapi", "gpt-image-2.4"), true);
  assert.strictEqual(catalog.supportsEditing("reapi", "nano-banana-2.1"), true);
  assert.strictEqual(catalog.supportsImageReferences("cometapi", "seedream-5-0-pro-260628"), false);
  assert.strictEqual(catalog.supportsEditing("openai", "gpt-image-2"), false);
  assert.strictEqual(catalog.supportsImageReferences("reapi", "unknown"), false);
  assert.strictEqual(catalog.imageReferenceLimit("reapi", "gpt-image-2.4"), 16);
  assert.strictEqual(catalog.imageReferenceLimit("reapi", "midjourney"), 14);
  assert.strictEqual(catalog.imageReferenceLimit("cometapi", "flux-1.1-pro"), null);
  assert.strictEqual(catalog.imageReferenceLimit(entry("reapi", "image", "nano-banana-3")), 14);
  const withRefs = catalog.listImageModelsWithReferences();
  assert.deepStrictEqual(
    withRefs.map((e) => e.provider + "|" + e.family).sort(),
    [
      "beatapi|mj-v9", "beatapi|muse-image-2", "cometapi|nano-banana-3", "reapi|doubao-seedream-5-0-pro",
      "reapi|doubao-seedream-5-5", "reapi|flux-3.1-image", "reapi|flux-kontext-max",
      "reapi|flux-kontext-pro", "reapi|gpt-image", "reapi|grok-imagine-image-2-0",
      "reapi|grok-imagine-image-2.0-official", "reapi|mai-image-2.7", "reapi|midjourney",
      "reapi|midjourney-v9", "reapi|minimax-h3-image", "reapi|muse-image-2", "reapi|nano-banana-2.1",
      "reapi|nano-banana-3", "reapi|qwen-image-3.0", "reapi|qwen-image-3.0-pro",
    ],
  );
  assert.ok(withRefs.every((e) => e.kind === "image" && e.references.imageUrls));
  assert.strictEqual(catalog.listImageModelsWithReferences("cometapi").length, 1);
  assert.strictEqual(catalog.imageModelsWithReferences({ provider: "openai" }).length, 0);
});

test("hasPoll mirrors pollUrlFor per family", () => {
  assert.strictEqual(entry("reapi", "image", "gpt-image-2.4").hasPoll, true);
  assert.strictEqual(entry("cometapi", "image", "gpt-image-2").hasPoll, false);
  assert.strictEqual(entry("cometapi", "image", "gemini-nano-banana-3").hasPoll, false);
  assert.strictEqual(entry("cometapi", "image", "seedream-5-0-pro-260628").hasPoll, true);
  assert.strictEqual(entry("cometapi", "image", "flux-1.1-pro").hasPoll, true);
  assert.strictEqual(catalog.catalogEntry("openai", "image", "gpt-image-2"), null);
  assert.strictEqual(catalog.catalogEntry("google", "video", "gemini-omni-1.2-flash"), null);
});

test("video and music entries mirror their builders", () => {
  const doubao = entry("reapi", "video", "doubao-seedance-2.5-face");
  assert.deepStrictEqual(doubao.controlNames, ["size", "resolution", "duration", "generate_audio", "output_format", "image_urls"]);
  assert.strictEqual(doubao.references.maxImageUrls, 1);
  assert.deepStrictEqual(doubao.controls.duration.alsoAllow, [-1]);
  assert.doesNotThrow(() => build("reapi", "video", "doubao-seedance-2.5-face", { duration: -1 }));
  const veo = entry("reapi", "video", "veo3.1-fast");
  assert.deepStrictEqual(veo.controlNames, ["aspect_ratio", "resolution"]);
  const veoOff = entry("reapi", "video", "veo3.1-fast-official");
  assert.deepStrictEqual(veoOff.controlNames, ["aspect_ratio", "resolution", "generate_audio"]);
  assert.strictEqual(entry("cometapi", "video", "veo3.1-fast").controls.seconds.values.join(","), "4,6,8");
  assert.strictEqual(entry("cometapi", "video", "minimax-h3-max").controls.seconds.values.join(","), "5,10,15");
  assert.strictEqual(entry("cometapi", "video", "seedance-2-5").controls.seconds.type, "integer");
  const kling = entry("cometapi", "video", "kling-v3");
  assert.ok(!kling.controlNames.includes("image"));
  assert.ok(kling.notes.join(" ").includes("image-to-video"));
  const song = entry("reapi", "music", "suno-music");
  assert.deepStrictEqual(song.required, ["version", "custom_mode", "instrumental"]);
  assert.deepStrictEqual(song.controls.version.values, providers.SUNO_VERSIONS);
  const sounds = entry("reapi", "music", "suno-sounds");
  assert.deepStrictEqual(sounds.required, ["version"]);
  assert.deepStrictEqual(sounds.controls.sound_key.values, providers.SOUND_KEYS);
});

test("kling 4.5 entries mirror the model-routes builders on both providers", () => {
  const k45 = entry("reapi", "video", "kling-4-5-preview");
  assert.deepStrictEqual(k45.controlNames, [
    "aspect_ratio", "duration", "resolution", "image_urls", "first_frame_image", "last_frame_image",
  ]);
  assert.strictEqual(k45.controls.resolution.example, "480p");
  assert.strictEqual(k45.wireModel, "kling-4-5-preview");
  assert.strictEqual(k45.hasPoll, true);
  const c45 = entry("cometapi", "video", "kling-4.5");
  assert.deepStrictEqual(c45.controlNames, ["image", "aspect_ratio", "duration", "resolution"]);
  assert.strictEqual(c45.wireModel, "kling-4.5");
  assert.strictEqual(c45.hasPoll, true);
  assert.strictEqual(c45.controls.resolution.unverified, true);
  assert.strictEqual(c45.controls.duration.unverified, true);
  assert.strictEqual(c45.controls.aspect_ratio.unverified, true);
  // The dash alias resolves to the same family and wire id; other 4.x ids have no entry.
  assert.strictEqual(entry("cometapi", "video", "kling-4-5").wireModel, "kling-4.5");
  assert.strictEqual(entry("cometapi", "video", "kling-4-5").family, "kling-4x");
  assert.strictEqual(catalog.catalogEntry("cometapi", "video", "kling-4.0"), null);
  assert.strictEqual(catalog.catalogEntry("reapi", "video", "kling-4-0"), null);
  // Every catalogued control example builds for the new families.
  for (const e of [k45, c45]) {
    for (const name of e.controlNames) {
      const options = {};
      options[name] = JSON.parse(JSON.stringify(e.controls[name].example));
      if (name === "last_frame_image") {
        options.first_frame_image = options.last_frame_image;
      }
      assert.doesNotThrow(() => build(e.provider, e.kind, e.model, options), e.provider + " " + e.family + " " + name);
    }
  }
});

test("reAPI video: seedance 2.6, 2.6 Flash and Muse Video 2 resolve to their families", () => {
  const s26 = entry("reapi", "video", "seedance-2-6");
  assert.strictEqual(s26.family, "seedance-2-6");
  assert.strictEqual(s26.wireModel, "seedance-2-6");
  assert.strictEqual(s26.hasPoll, true);
  assert.deepStrictEqual(s26.controlNames, [
    "duration", "resolution", "size", "generate_audio", "image_urls", "video_urls", "audio_urls",
    "omni_reference_task_type",
  ]);
  assert.deepStrictEqual(s26.controls.resolution.values, ["720p", "1080p", "4k"]);
  assert.strictEqual(s26.references.maxImageUrls, 30);
  assert.strictEqual(s26.references.maxVideoUrls, 10);
  assert.strictEqual(s26.controls.audio_urls.max, 10);

  const flash = entry("reapi", "video", "reapi-seedance-2-6-flash");
  assert.strictEqual(flash.family, "seedance-2-6-flash");
  assert.strictEqual(flash.wireModel, "seedance-2-6-flash");
  assert.strictEqual(flash.hasPoll, true);
  assert.deepStrictEqual(flash.controls.resolution.values, ["720p", "1080p"]);
  assert.strictEqual(flash.references.maxImageUrls, 10);
  assert.strictEqual(flash.references.maxVideoUrls, 5);
  assert.strictEqual(flash.controls.audio_urls.max, 5);

  const muse = entry("reapi", "video", "muse-video-2");
  assert.strictEqual(muse.family, "muse-video-2");
  assert.strictEqual(muse.wireModel, "muse-video-2");
  assert.strictEqual(muse.hasPoll, true);
  assert.deepStrictEqual(muse.controlNames, [
    "duration", "resolution", "aspect_ratio", "image_urls", "generation_type", "audio",
  ]);
  assert.deepStrictEqual(muse.controls.resolution.values, ["720p", "auto"]);
  assert.deepStrictEqual(muse.controls.aspect_ratio.values, [
    "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "auto",
  ]);
  assert.strictEqual(muse.references.maxImageUrls, 10);

  // muse-video is a different model, and the reAPI dash id is not the CometAPI dotted one.
  assert.strictEqual(catalog.catalogEntry("reapi", "video", "muse-video"), null);
  assert.strictEqual(catalog.catalogEntry("reapi", "video", "seedance-2.6"), null);
  // Every catalogued control example builds for each new family.
  for (const e of [s26, flash, muse]) {
    for (const name of e.controlNames) {
      const options = {};
      options[name] = JSON.parse(JSON.stringify(e.controls[name].example));
      assert.doesNotThrow(() => build(e.provider, e.kind, e.model, options), e.provider + " " + e.family + " " + name);
    }
  }
});

test("seedance 2.6 entry mirrors the upcoming CometAPI model", () => {
  const s26 = entry("cometapi", "video", "seedance-2.6");
  assert.deepStrictEqual(s26.controlNames, ["seconds", "size"]);
  assert.strictEqual(s26.family, "seedance-2.6");
  assert.strictEqual(s26.wireModel, "seedance-2.6");
  assert.strictEqual(s26.hasPoll, true);
  assert.strictEqual(s26.controls.seconds.unverified, true);
  assert.strictEqual(s26.controls.size.unverified, true);
  assert.ok(s26.notes.join(" ").includes("UNVERIFIED"));
  // The dash alias resolves to the same family and wire id; 2.5 stays on the generic seedance branch.
  const alias = entry("cometapi", "video", "seedance-2-6");
  assert.strictEqual(alias.family, "seedance-2.6");
  assert.strictEqual(alias.wireModel, "seedance-2.6");
  assert.strictEqual(entry("cometapi", "video", "seedance-2-5").family, "seedance");
  // Every catalogued control example builds for the new family.
  for (const name of s26.controlNames) {
    const options = {};
    options[name] = JSON.parse(JSON.stringify(s26.controls[name].example));
    assert.doesNotThrow(() => build("cometapi", "video", s26.model, options), "cometapi video seedance-2.6 " + name);
  }
  // reAPI does not wire 2.6 yet: no callable endpoint or published wire id.
  assert.strictEqual(catalog.catalogEntry("reapi", "video", "seedance-2.6"), null);
  assert.strictEqual(catalog.catalogEntry("reapi", "video", "doubao-seedance-2.6-face"), null);
});

test("catalog and preset results are copies: mutating them changes nothing upstream", () => {
  const first = entry("reapi", "image", "gpt-image-2.4");
  first.controls.size.example = "1x1";
  first.controlNames.push("bogus");
  first.references.maxImageUrls = 99;
  const second = entry("reapi", "image", "gpt-image-2.4");
  assert.strictEqual(second.controls.size.example, "1536x1024");
  assert.ok(!second.controlNames.includes("bogus"));
  assert.strictEqual(second.references.maxImageUrls, 16);
  const list = presets.presetsFor("reapi", "gpt-image-2.4");
  byId(list, "wallpaper").options.size = "1x1";
  assert.strictEqual(byId(presets.presetsFor("reapi", "gpt-image-2.4"), "wallpaper").options.size, "2048x1152");
});

test("cost: audited Suno rates are known, everything else stays unknown", () => {
  const unknownCases = [
    ["reapi", "image", "gpt-image-2.4"],
    ["reapi", "image", "nano-banana-3-official"],
    ["cometapi", "image", "seedream-5-0-pro-260628"],
    ["reapi", "video", "veo3.1-fast-official"],
  ];
  for (const c of unknownCases) {
    const cost = catalog.estimateCost(c[0], c[1], c[2]);
    assert.strictEqual(cost.known, false, c.join(" "));
    assert.strictEqual(cost.amountUsd, null, c.join(" "));
    assert.strictEqual(cost.currency, null, c.join(" "));
    assert.strictEqual(cost.reason, "no-deterministic-price");
    assert.strictEqual(cost.model, c[2]);
  }
  const sunoMusic = catalog.estimateCost("reapi", "music", "suno-music");
  assert.strictEqual(sunoMusic.known, true);
  assert.strictEqual(sunoMusic.amountUsd, 0.06);
  assert.strictEqual(sunoMusic.currency, "USD");
  const sunoSounds = catalog.estimateCost("reapi", "music", "suno-sounds");
  assert.strictEqual(sunoSounds.known, true);
  assert.strictEqual(sunoSounds.amountUsd, 0.0125);
  assert.strictEqual(sunoSounds.currency, "USD");
  assert.strictEqual(catalog.estimateCost({ provider: "reapi", kind: "image", model: "reapi-gpt-image-2.4" }).model, "gpt-image-2.4");
});

test("cost: reported credits convert only for reapi, at the panel rate", () => {
  assert.strictEqual(catalog.USD_PER_CREDIT.reapi, 0.001);
  const known = catalog.reportedCost("reapi", 10);
  assert.strictEqual(known.known, true);
  assert.ok(Math.abs(known.amountUsd - 0.01) < 1e-9, String(known.amountUsd));
  assert.strictEqual(known.currency, "USD");
  assert.strictEqual(known.credits, 10);
  assert.ok(Math.abs(catalog.creditsToUsd("reapi", 3) - 0.003) < 1e-9);
  const unknown = catalog.reportedCost("cometapi", 10);
  assert.strictEqual(unknown.known, false);
  assert.strictEqual(unknown.amountUsd, null);
  assert.strictEqual(unknown.credits, 10);
  assert.strictEqual(unknown.reason, "no-usd-per-credit");
  assert.strictEqual(catalog.creditsToUsd("openai", 10), null);
  for (const bad of [-1, NaN, Infinity, "10", null, undefined]) {
    assert.strictEqual(catalog.reportedCost("reapi", bad).known, false, String(bad));
    assert.strictEqual(catalog.reportedCost("reapi", bad).reason, "invalid-credits");
  }
});

test("preset definitions carry locale keys present in both en and es", () => {
  assert.deepStrictEqual(presets.PRESET_IDS, ["wallpaper", "mobile", "post", "custom"]);
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "locales", "en.json"), "utf8"));
  const es = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "locales", "es.json"), "utf8"));
  assert.deepStrictEqual(Object.keys(en).sort(), Object.keys(es).sort());
  for (const def of presets.listPresets()) {
    assert.ok(typeof en[def.labelKey] === "string" && en[def.labelKey] !== "", def.labelKey);
    assert.ok(typeof es[def.labelKey] === "string" && es[def.labelKey] !== "", def.labelKey);
  }
  assert.strictEqual(presets.getPreset("wallpaper").aspectRatio, "16:9");
  assert.strictEqual(presets.getPreset("nope"), null);
});

test("presetsFor translates each shape into the vocabulary of the model family", () => {
  const gpt = presets.presetsFor("reapi", "gpt-image-2.4");
  assert.deepStrictEqual(byId(gpt, "wallpaper").options, { size: "2048x1152" });
  assert.deepStrictEqual(byId(gpt, "mobile").options, { size: "2160x3840" });
  assert.deepStrictEqual(byId(gpt, "post").options, { size: "1024x1024" });
  assert.deepStrictEqual(byId(gpt, "custom").options, {});
  assert.deepStrictEqual(byId(presets.presetsFor("cometapi", "gpt-image-2"), "wallpaper").options, { size: "2048x1152" });
  assert.deepStrictEqual(presets.presetsFor("openai", "gpt-image-2"), []);
  const mj = presets.presetsFor("reapi", "midjourney");
  assert.deepStrictEqual(byId(mj, "wallpaper").options, { aspect_ratio: "16:9" });
  assert.deepStrictEqual(byId(mj, "mobile").options, { aspect_ratio: "9:16" });
  assert.ok(!("size" in byId(mj, "post").options));
  assert.deepStrictEqual(byId(presets.presetsFor("reapi", "nano-banana-2.1"), "wallpaper").options, { aspect_ratio: "16:9", resolution: "2k" });
  assert.deepStrictEqual(byId(presets.presetsFor("reapi", "nano-banana-3"), "post").options, { aspect_ratio: "1:1", resolution: "1k" });
  assert.deepStrictEqual(byId(presets.presetsFor("cometapi", "gemini-nano-banana-3"), "mobile").options, { aspect_ratio: "9:16", resolution: "2K" });
});

test("presetsFor disables shapes a model cannot express instead of inventing options", () => {
  const fixed = presets.presetsFor("cometapi", "gpt-image-2.6-fast");
  assert.strictEqual(byId(fixed, "wallpaper").available, false);
  assert.strictEqual(byId(fixed, "wallpaper").options, null);
  assert.strictEqual(byId(fixed, "wallpaper").reason, "fixed-aspect-ratio");
  assert.strictEqual(byId(fixed, "mobile").available, false);
  assert.strictEqual(byId(fixed, "post").available, true);
  assert.deepStrictEqual(byId(fixed, "post").options, {});
  assert.strictEqual(byId(fixed, "post").aspectRatio, "1:1");
  assert.ok(byId(fixed, "post").detail.includes("fixed square"));
  assert.strictEqual(byId(fixed, "custom").available, true);
  for (const pair of [["cometapi", "seedream-5-0-pro-260628"], ["cometapi", "flux-1.1-pro"]]) {
    const list = presets.presetsFor(pair[0], pair[1]);
    for (const id of ["wallpaper", "mobile", "post"]) {
      assert.strictEqual(byId(list, id).available, false, pair[1] + " " + id);
      assert.strictEqual(byId(list, id).options, null, pair[1] + " " + id);
      assert.strictEqual(byId(list, id).reason, "dimensions-not-expressible");
    }
    assert.strictEqual(byId(list, "custom").available, true, pair[1]);
  }
  assert.deepStrictEqual(presets.presetsFor("openai", "gpt-image-1"), []);
  assert.deepStrictEqual(presets.presetsFor("reapi", "not-a-model"), []);
  assert.deepStrictEqual(presets.presetsFor({ provider: "reapi", model: "gpt-image-2.4", kind: "video" }), []);
});

test("every available preset builds, for every representative image model", () => {
  const models = [
    ["reapi", "gpt-image-2.4"], ["reapi", "reapi-gpt-image-2.6-flare"], ["reapi", "midjourney"],
    ["reapi", "nano-banana-2.1"], ["reapi", "nano-banana-3"], ["reapi", "nano-banana-3-official"],
    ["reapi", "gemini-nano-banana-3"], ["cometapi", "gpt-image-2"], ["cometapi", "gpt-image-2.6-fast"],
    ["cometapi", "gemini-nano-banana-3"], ["cometapi", "seedream-5-0-pro-260628"],
    ["cometapi", "flux-1.1-pro"],
  ];
  for (const pair of models) {
    const list = presets.presetsFor(pair[0], pair[1]);
    assert.strictEqual(list.length, 4, pair[1]);
    for (const preset of list) {
      if (!preset.available) {
        assert.strictEqual(preset.options, null, pair[1] + " " + preset.id);
        continue;
      }
      assert.doesNotThrow(
        () => build(pair[0], "image", pair[1], preset.options),
        pair[0] + " " + pair[1] + " " + preset.id,
      );
    }
  }
});

test("applyPreset replaces shape keys, keeps the rest, validates and never mutates its input", () => {
  const current = { quality: "high", size: "1024x1024", aspect_ratio: "1:1", resolution: "1k" };
  const merged = presets.applyPreset("wallpaper", "reapi", "gpt-image-2.4", current);
  assert.deepStrictEqual(merged, { quality: "high", size: "2048x1152" });
  assert.deepStrictEqual(current, { quality: "high", size: "1024x1024", aspect_ratio: "1:1", resolution: "1k" });
  assert.doesNotThrow(() => build("reapi", "image", "gpt-image-2.4", merged));
  // The other two call forms land on the same result.
  assert.deepStrictEqual(presets.applyPreset("reapi", "gpt-image-2.4", "wallpaper", current), merged);
  assert.deepStrictEqual(
    presets.applyPreset({ preset: "wallpaper", provider: "reapi", model: "gpt-image-2.4", options: current }),
    merged,
  );
  // Aspect-ratio families: size is dropped, resolution follows the preset.
  assert.deepStrictEqual(
    presets.applyPreset("mobile", "reapi", "nano-banana-3", { size: "1024x1024", background: "auto" }),
    { background: "auto", aspect_ratio: "9:16", resolution: "2k" },
  );
  // Custom imposes nothing and keeps references untouched.
  assert.deepStrictEqual(
    presets.applyPreset("custom", "reapi", "gpt-image-2.4", { image_urls: [REF] }),
    { image_urls: [REF] },
  );
  assert.deepStrictEqual(
    presets.applyPreset("wallpaper", "reapi", "gpt-image-2.4", { image_urls: [REF] }),
    { image_urls: [REF], size: "2048x1152" },
  );
  // A preset entry may stand in for the id.
  const entryPreset = presets.presetFor("reapi", "gpt-image-2.4", "post");
  assert.deepStrictEqual(presets.applyPreset(entryPreset, "reapi", "gpt-image-2.4", {}), { size: "1024x1024" });
});

test("applyPreset refuses unavailable presets, unknown ids and unbuildable leftovers", () => {
  assert.throws(() => presets.applyPreset("wallpaper", "cometapi", "gpt-image-2.6-fast", {}), /not available/);
  assert.throws(() => presets.applyPreset("wallpaper", "cometapi", "flux-1.1-pro", {}), /dimensions-not-expressible/);
  assert.throws(() => presets.applyPreset("poster", "reapi", "gpt-image-2.4", {}), /unknown preset/);
  assert.throws(() => presets.applyPreset("wallpaper", "openai", "gpt-image-1", {}), /not a supported/);
  assert.throws(() => presets.applyPreset("wallpaper", "reapi", "gpt-image-2.4", "nope"), /options must be an object/);
  // A leftover option the builder rejects still fails loudly instead of being returned.
  assert.throws(() => presets.applyPreset("custom", "reapi", "gpt-image-2.4", { quality: "high", bogus: 1 }), /unknown option "bogus"/);
  assert.throws(() => presets.applyPreset("wallpaper", "reapi", "midjourney", { hd: true }), /explicit version/);
});

console.log("\n" + passed + " passed, " + failed + " failed");
if (failed > 0) {
  process.exitCode = 1;
}
