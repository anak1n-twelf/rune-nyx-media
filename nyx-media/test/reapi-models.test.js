"use strict";

// Tests for lib/reapi-models.js (the new reAPI image models), their catalog entries and their
// providers.buildRequest wiring. No network, no real key.
// Run with: node --test nyx-media/test/*.test.js

const test = require("node:test");
const assert = require("node:assert/strict");

const providers = require("../lib/providers");
const catalog = require("../lib/catalog");
const presets = require("../lib/presets");
const reapi = require("../lib/reapi-models");

const REF = "https://example.com/reference.png";
const REF2 = "https://example.com/reference-2.png";
const MASK = "https://example.com/mask.png";

const IDS = [
  "muse-image-2",
  "doubao-seedream-5-5",
  "doubao-seedream-5-0-pro",
  "flux-3.1-image",
  "qwen-image-3.0",
  "qwen-image-3.0-pro",
  "grok-imagine-image-2-0",
  "grok-imagine-image-2.0-official",
  "mai-image-2.7",
  "z-image-pro",
  "flux-kontext-pro",
  "flux-kontext-max",
  "minimax-h3-image",
];

test("has accepts exactly the new reAPI image models and not kling-image-4-0", () => {
  for (const id of IDS) {
    assert.equal(reapi.has(id), true, id);
  }
  assert.equal(reapi.has("kling-image-4-0"), false);
  assert.equal(reapi.has("reapi-muse-image-2"), false);
  assert.equal(reapi.has("unknown"), false);
  assert.equal(reapi.has(""), false);
  assert.equal(reapi.has(null), false);
  assert.equal(reapi.has(undefined), false);
  assert.equal(reapi.has(42), false);
});

test("build returns exact bodies for every model", () => {
  assert.deepEqual(
    reapi.build("muse-image-2", "a lighthouse at dusk", {
      aspect_ratio: "16:9",
      resolution: "2K",
      content_filter: false,
      image_urls: [REF],
    }),
    {
      model: "muse-image-2",
      prompt: "a lighthouse at dusk",
      aspect_ratio: "16:9",
      resolution: "2K",
      content_filter: false,
      image_urls: [REF],
      n: 1,
    },
  );

  assert.deepEqual(
    reapi.build("doubao-seedream-5-5", "a perfume bottle", {
      resolution: "3840x2160",
      background: "transparent",
      output_format: "jpeg",
      content_filter: false,
      image_urls: [REF],
    }),
    {
      model: "doubao-seedream-5-5",
      prompt: "a perfume bottle",
      size: "3840x2160",
      background: "transparent",
      output_format: "jpeg",
      content_filter: false,
      image: [REF],
    },
  );
  assert.equal("n" in reapi.build("doubao-seedream-5-5", "x", {}), false);

  assert.deepEqual(
    reapi.build("doubao-seedream-5-0-pro", "a macaw", {
      aspect_ratio: "16:9",
      resolution: "2K",
      background: "transparent",
      output_format: "png",
      content_filter: false,
      image_urls: [REF],
    }),
    {
      model: "doubao-seedream-5-0-pro",
      prompt: "a macaw",
      aspect_ratio: "16:9",
      size: "2K",
      background: "transparent",
      output_format: "png",
      content_filter: false,
      image_urls: [REF],
    },
  );
  assert.equal("n" in reapi.build("doubao-seedream-5-0-pro", "x", {}), false);

  assert.deepEqual(
    reapi.build("flux-3.1-image", "a poster", {
      mode: "fast",
      resolution: "4MP",
      aspect_ratio: "16:9",
      image_urls: [REF],
      mask_url: MASK,
      output_format: "png",
      safety_tolerance: 1,
      content_filter: false,
      width: 1920,
      height: 1080,
    }),
    {
      model: "flux-3.1-image",
      prompt: "a poster",
      mode: "fast",
      resolution: "4MP",
      aspect_ratio: "16:9",
      image_urls: [REF],
      mask_url: MASK,
      output_format: "png",
      safety_tolerance: 1,
      content_filter: false,
      width: 1920,
      height: 1080,
      n: 1,
    },
  );

  for (const model of ["qwen-image-3.0", "qwen-image-3.0-pro"]) {
    assert.deepEqual(
      reapi.build(model, "a menu board", {
        aspect_ratio: "3:4",
        resolution: "2K",
        negative_prompt: "blurry",
        prompt_extend: true,
        prompt_extend_mode: "agent",
        content_filter: false,
        image_urls: [REF],
      }),
      {
        model: model,
        prompt: "a menu board",
        size: "3:4",
        resolution: "2K",
        negative_prompt: "blurry",
        prompt_extend: true,
        prompt_extend_mode: "agent",
        content_filter: false,
        image_urls: [REF],
        n: 1,
      },
    );
  }

  for (const model of ["grok-imagine-image-2-0", "grok-imagine-image-2.0-official"]) {
    assert.deepEqual(
      reapi.build(model, "a poster", {
        aspect_ratio: "9:19.5",
        resolution: "2k",
        quality: "low",
        image_urls: [REF],
      }),
      {
        model: model,
        prompt: "a poster",
        aspect_ratio: "9:19.5",
        resolution: "2k",
        quality: "low",
        image_urls: [REF],
        n: 1,
      },
    );
  }

  assert.deepEqual(
    reapi.build("mai-image-2.7", "a kettle", {
      aspect_ratio: "5:4",
      resolution: "2K",
      width: 1024,
      height: 768,
      background: "opaque",
      image_urls: [REF],
    }),
    {
      model: "mai-image-2.7",
      prompt: "a kettle",
      size: "5:4",
      resolution: "2K",
      width: 1024,
      height: 768,
      background: "opaque",
      image_urls: [REF],
      n: 1,
    },
  );
  assert.equal(reapi.build("mai-image-2.7", "x", { aspect_ratio: "1200x800" }).size, "1200x800");

  const zBody = reapi.build("z-image-pro", "a lighthouse keeper", {
    width: 1536,
    height: 1024,
    seed: 42,
    prompt_extend: true,
  });
  assert.deepEqual(zBody, {
    model: "z-image-pro",
    prompt: "a lighthouse keeper",
    width: 1536,
    height: 1024,
    seed: 42,
    prompt_extend: true,
  });
  assert.equal("n" in zBody, false);

  for (const model of ["flux-kontext-pro", "flux-kontext-max"]) {
    assert.deepEqual(
      reapi.build(model, "replace the background", {
        aspect_ratio: "9:16",
        output_format: "webp",
        safety_tolerance: 6,
        prompt_upsampling: true,
        seed: -5,
        image_urls: [REF],
      }),
      {
        model: model,
        prompt: "replace the background",
        size: "9:16",
        output_format: "webp",
        safety_tolerance: 6,
        prompt_upsampling: true,
        seed: -5,
        image_urls: [REF],
        n: 1,
      },
    );
  }

  assert.deepEqual(
    reapi.build("minimax-h3-image", "a teapot", {
      aspect_ratio: "16:10",
      resolution: "4K",
      disable_prompt_enhanced: true,
      output_format: "png",
      output_compression: 80,
      image_urls: [REF, REF2],
    }),
    {
      model: "minimax-h3-image",
      prompt: "a teapot",
      aspect_ratio: "16:10",
      area: "4K",
      disable_prompt_enhanced: true,
      output_format: "png",
      output_compression: 80,
      images: [REF, REF2],
      n: 1,
    },
  );
  assert.equal(reapi.build("minimax-h3-image", "x", { aspect_ratio: "auto" }).aspect_ratio, "auto");
});

test("field translations follow the docs: image_urls, images, size, area", () => {
  assert.deepEqual(reapi.build("doubao-seedream-5-5", "x", { image_urls: [REF] }).image, [REF]);
  assert.equal("image_urls" in reapi.build("doubao-seedream-5-5", "x", { image_urls: [REF] }), false);
  assert.deepEqual(reapi.build("minimax-h3-image", "x", { image_urls: [REF] }).images, [REF]);
  assert.equal("image_urls" in reapi.build("minimax-h3-image", "x", { image_urls: [REF] }), false);
  assert.equal(reapi.build("qwen-image-3.0", "x", { aspect_ratio: "16:9" }).size, "16:9");
  assert.equal("aspect_ratio" in reapi.build("qwen-image-3.0", "x", { aspect_ratio: "16:9" }), false);
  assert.equal(reapi.build("flux-kontext-pro", "x", { aspect_ratio: "16:9" }).size, "16:9");
  assert.equal(reapi.build("mai-image-2.7", "x", { aspect_ratio: "16:9" }).size, "16:9");
  assert.equal(reapi.build("doubao-seedream-5-5", "x", { resolution: "2K" }).size, "2K");
  assert.equal(reapi.build("doubao-seedream-5-0-pro", "x", { resolution: "2K" }).size, "2K");
  assert.equal(reapi.build("minimax-h3-image", "x", { resolution: "2K" }).area, "2K");
  // seedream 5.5 has no ratio field; z-image-pro has no aspect_ratio option.
  assert.match(
    (() => {
      try {
        reapi.build("doubao-seedream-5-5", "x", { aspect_ratio: "16:9" });
        return "";
      } catch (err) {
        return err.message;
      }
    })(),
    /unknown option "aspect_ratio".*doubao-seedream-5-5/,
  );
  assert.throws(() => reapi.build("z-image-pro", "x", { aspect_ratio: "16:9" }), /aspect_ratio/);
});

test("build refuses unknown options, including n and the omitted controls", () => {
  for (const id of IDS) {
    assert.throws(
      () => reapi.build(id, "x", { n: 2 }),
      (err) => /unknown option "n"/.test(err.message) && err.message.includes(id),
      id + " n",
    );
  }
  assert.throws(
    () => reapi.build("doubao-seedream-5-5", "x", { watermark: true }),
    (err) => /watermark/.test(err.message) && err.message.includes("doubao-seedream-5-5"),
  );
  assert.throws(
    () => reapi.build("doubao-seedream-5-5", "x", { layer_decomposition: true }),
    /layer_decomposition/,
  );
  assert.throws(
    () => reapi.build("doubao-seedream-5-5", "x", { optimize_prompt_options: { mode: "standard" } }),
    /optimize_prompt_options/,
  );
  assert.throws(() => reapi.build("flux-3.1-image", "x", { grounding: "off" }), /grounding/);
  assert.throws(() => reapi.build("flux-3.1-image", "x", { bounding_boxes: "[]" }), /bounding_boxes/);
  assert.throws(() => reapi.build("minimax-h3-image", "x", { stream: false }), /stream/);
  assert.throws(() => reapi.build("minimax-h3-image", "x", { response_format: "url" }), /response_format/);
  assert.throws(() => reapi.build("minimax-h3-image", "x", { aigc_watermark: false }), /aigc_watermark/);
  assert.throws(() => reapi.build("doubao-seedream-5-0-pro", "x", { quality: "high" }), /quality/);
  // Unknown option messages name the option, the model and the allowed option list.
  assert.throws(
    () => reapi.build("muse-image-2", "x", { bogus: 1 }),
    (err) =>
      /unknown option "bogus"/.test(err.message) &&
      err.message.includes("muse-image-2") &&
      err.message.includes("aspect_ratio") &&
      err.message.includes("image_urls"),
  );
});

test("build refuses wrong values and the message names the option, model and allowed values", () => {
  assert.throws(
    () => reapi.build("muse-image-2", "x", { aspect_ratio: "5:4" }),
    (err) =>
      err.message.includes("aspect_ratio") &&
      err.message.includes("muse-image-2") &&
      err.message.includes("1:1") &&
      err.message.includes("21:9") &&
      err.message.includes("auto"),
  );
  assert.throws(
    () => reapi.build("doubao-seedream-5-5", "x", { resolution: "3K" }),
    (err) =>
      err.message.includes("resolution") &&
      err.message.includes("doubao-seedream-5-5") &&
      err.message.includes("2K") &&
      err.message.includes("W:H") &&
      err.message.includes("WIDTHxHEIGHT"),
  );
  assert.throws(
    () => reapi.build("mai-image-2.7", "x", { aspect_ratio: "16*9" }),
    /aspect_ratio.*mai-image-2\.7.*W:H/,
  );
  assert.throws(() => reapi.build("minimax-h3-image", "x", { aspect_ratio: "wide" }), /aspect_ratio.*minimax-h3-image.*W:H/);
  assert.throws(
    () => reapi.build("qwen-image-3.0", "x", { resolution: "4K" }),
    (err) => err.message.includes("resolution") && err.message.includes("qwen-image-3.0") && err.message.includes("2K"),
  );
  assert.throws(
    () => reapi.build("z-image-pro", "x", { width: 255 }),
    (err) => err.message.includes("width") && err.message.includes("z-image-pro") && err.message.includes("256") && err.message.includes("2560"),
  );
  assert.throws(() => reapi.build("z-image-pro", "x", { height: 2561 }), /height.*z-image-pro/);
  assert.throws(
    () => reapi.build("z-image-pro", "x", { seed: 2147483648 }),
    /seed.*z-image-pro.*2147483647/,
  );
  assert.throws(() => reapi.build("z-image-pro", "x", { seed: "42" }), /integer/);
  assert.throws(() => reapi.build("flux-kontext-pro", "x", { seed: 1.5 }), /seed.*integer/);
  assert.throws(() => reapi.build("flux-3.1-image", "x", { width: 176 }), /width.*flux-3\.1-image.*177/);
  assert.throws(() => reapi.build("flux-3.1-image", "x", { safety_tolerance: 3 }), /safety_tolerance/);
  assert.throws(
    () => reapi.build("muse-image-2", "x", { content_filter: "no" }),
    (err) => err.message.includes("content_filter") && err.message.includes("muse-image-2") && err.message.includes("true") && err.message.includes("false"),
  );
  assert.throws(() => reapi.build("qwen-image-3.0", "x", { prompt_extend: 1 }), /boolean/);
  assert.throws(() => reapi.build("qwen-image-3.0", "x", { prompt_extend_mode: "auto" }), /direct/);
  assert.throws(() => reapi.build("minimax-h3-image", "x", { output_compression: 101 }), /0 to 100/);
  assert.throws(() => reapi.build("flux-3.1-image", "x", { output_format: "webp" }), /output_format.*jpeg.*png/);
  assert.throws(() => reapi.build("muse-image-2", "x", { resolution: "1k" }), /resolution.*muse-image-2.*1K/);
  assert.throws(() => reapi.build("muse-image-2", "   ", {}), /prompt.*muse-image-2/);
  assert.throws(() => reapi.build("muse-image-2", "x", []), /options.*object.*muse-image-2/);
  assert.throws(() => reapi.build("unknown-model", "x", {}), (err) => err.message.includes("unknown-model") && err.message.includes("muse-image-2"));
});

test("references accept only public HTTPS URLs and respect each model cap", () => {
  const bad = [
    "data:image/png;base64,AAAA",
    "http://example.com/a.png",
    "https://localhost/a.png",
    "https://127.0.0.1/a.png",
    "https://192.168.1.2/a.png",
    "https://user:pass@example.com/a.png",
  ];
  for (const url of bad) {
    assert.throws(
      () => reapi.build("muse-image-2", "x", { image_urls: [url] }),
      (err) => err.message.includes("image_urls") && err.message.includes("muse-image-2") && err.message.includes("public HTTPS"),
      url,
    );
  }
  assert.throws(() => reapi.build("muse-image-2", "x", { image_urls: [] }), /1 to 10/);
  assert.throws(() => reapi.build("muse-image-2", "x", { image_urls: Array(11).fill(REF) }), /1 to 10/);
  assert.throws(() => reapi.build("minimax-h3-image", "x", { image_urls: Array(17).fill(REF) }), /1 to 16/);
  assert.throws(() => reapi.build("qwen-image-3.0", "x", { image_urls: Array(4).fill(REF) }), /1 to 3/);
  assert.throws(() => reapi.build("flux-kontext-max", "x", { image_urls: Array(5).fill(REF) }), /1 to 4/);
  assert.throws(() => reapi.build("flux-3.1-image", "x", { mask_url: "data:image/png;base64,AA" }), /mask_url.*public HTTPS/);
  assert.doesNotThrow(() => reapi.build("minimax-h3-image", "x", { image_urls: Array(16).fill(REF) }));
});

test("credits returns integer credits per model from the Pricing section", () => {
  // muse-image-2: r1k 5, r2k 8, default 1K; 4MP and auto are ambiguous.
  assert.equal(reapi.credits("muse-image-2", {}), 5);
  assert.equal(reapi.credits("muse-image-2", { resolution: "1K" }), 5);
  assert.equal(reapi.credits("muse-image-2", { resolution: "2K" }), 8);
  assert.equal(reapi.credits("muse-image-2", { resolution: "4MP" }), null);
  assert.equal(reapi.credits("muse-image-2", { resolution: "auto" }), null);
  assert.equal(reapi.credits("muse-image-2", { resolution: "2K", image_urls: [REF, REF2] }), 8);

  // doubao-seedream-5-5: default 2K = 30; refs use the Ref rows; 4K pixel presets use image4k.
  assert.equal(reapi.credits("doubao-seedream-5-5", {}), 30);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "2K" }), 30);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "1K" }), 17);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "1.5K" }), null);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "auto" }), null);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "2880x2880" }), 68);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "3840x2160" }), 68);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "2160x3840" }), 68);
  assert.equal(reapi.credits("doubao-seedream-5-5", { image_urls: [REF] }), 37);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "1K", image_urls: [REF] }), 24);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "2K", image_urls: [REF, REF2] }), 37);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "3840x2160", image_urls: [REF] }), 74);
  assert.equal(reapi.credits("doubao-seedream-5-5", { resolution: "16:9" }), null);

  // doubao-seedream-5-0-pro: default 1K = 32, 2K = 63; NSFW rows when content_filter is off.
  assert.equal(reapi.credits("doubao-seedream-5-0-pro", {}), 32);
  assert.equal(reapi.credits("doubao-seedream-5-0-pro", { resolution: "1K" }), 32);
  assert.equal(reapi.credits("doubao-seedream-5-0-pro", { resolution: "2K" }), 63);
  assert.equal(reapi.credits("doubao-seedream-5-0-pro", { resolution: "1.5K" }), null);
  assert.equal(reapi.credits("doubao-seedream-5-0-pro", { resolution: "16:9" }), null);
  assert.equal(reapi.credits("doubao-seedream-5-0-pro", { content_filter: false }), 34);
  assert.equal(reapi.credits("doubao-seedream-5-0-pro", { resolution: "2K", content_filter: false }), 67);

  // flux-3.1-image: mode x resolution table, default quality/1MP = 44.
  assert.equal(reapi.credits("flux-3.1-image", {}), 44);
  assert.equal(reapi.credits("flux-3.1-image", { mode: "quality", resolution: "1MP" }), 44);
  assert.equal(reapi.credits("flux-3.1-image", { mode: "quality", resolution: "16MP" }), 410);
  assert.equal(reapi.credits("flux-3.1-image", { mode: "fast", resolution: "1MP" }), 22);
  assert.equal(reapi.credits("flux-3.1-image", { mode: "fast", resolution: "8MP" }), 97);
  assert.equal(reapi.credits("flux-3.1-image", { mode: "fast", resolution: "16MP" }), 161);

  // qwen-image-3.0/pro: base + 3 credits per reference image.
  assert.equal(reapi.credits("qwen-image-3.0", {}), 24);
  assert.equal(reapi.credits("qwen-image-3.0", { resolution: "2K" }), 24);
  assert.equal(reapi.credits("qwen-image-3.0", { image_urls: [REF] }), 27);
  assert.equal(reapi.credits("qwen-image-3.0", { image_urls: [REF, REF2, REF] }), 33);
  assert.equal(reapi.credits("qwen-image-3.0-pro", {}), 35);
  assert.equal(reapi.credits("qwen-image-3.0-pro", { resolution: "2K" }), 69);
  assert.equal(reapi.credits("qwen-image-3.0-pro", { image_urls: [REF, REF2, REF] }), 44);
  assert.equal(reapi.credits("qwen-image-3.0-pro", { resolution: "2K", image_urls: [REF, REF2, REF] }), 78);

  // grok: standard is flat 18; official depends on 1k/2k and low/medium.
  assert.equal(reapi.credits("grok-imagine-image-2-0", {}), 18);
  assert.equal(reapi.credits("grok-imagine-image-2-0", { resolution: "2k", quality: "low" }), 18);
  assert.equal(reapi.credits("grok-imagine-image-2.0-official", {}), null);
  assert.equal(reapi.credits("grok-imagine-image-2.0-official", { resolution: "quality", quality: "low" }), null);
  assert.equal(reapi.credits("grok-imagine-image-2.0-official", { resolution: "1k", quality: "low" }), 17);
  assert.equal(reapi.credits("grok-imagine-image-2.0-official", { resolution: "1k" }), 25);
  assert.equal(reapi.credits("grok-imagine-image-2.0-official", { resolution: "2k", quality: "low" }), 25);
  assert.equal(reapi.credits("grok-imagine-image-2.0-official", { resolution: "2k" }), 33);

  // Token billed models always return null.
  assert.equal(reapi.credits("mai-image-2.7", {}), null);
  assert.equal(reapi.credits("mai-image-2.7", { aspect_ratio: "16:9", resolution: "2K", image_urls: [REF] }), null);
  assert.equal(reapi.credits("minimax-h3-image", {}), null);
  assert.equal(reapi.credits("minimax-h3-image", { aspect_ratio: "16:9", image_urls: [REF] }), null);

  // Flat prices.
  assert.equal(reapi.credits("z-image-pro", {}), 20);
  assert.equal(reapi.credits("z-image-pro", { width: 1536, height: 1024 }), 20);
  assert.equal(reapi.credits("flux-kontext-pro", {}), 36);
  assert.equal(reapi.credits("flux-kontext-max", { image_urls: [REF, REF2] }), 71);

  assert.equal(reapi.credits("unknown", {}), null);
  assert.throws(() => reapi.credits("muse-image-2", { resolution: "nope" }), /resolution.*muse-image-2/);
});

test("catalog entries exist for every model and mirror the builder allow lists", () => {
  for (const id of IDS) {
    const entry = catalog.catalogEntry("reapi", "image", id);
    assert.ok(entry, "entry for " + id);
    assert.equal(entry.provider, "reapi");
    assert.equal(entry.kind, "image");
    assert.equal(entry.family, id);
    assert.equal(entry.model, id);
    assert.equal(entry.wireModel, id);
    assert.equal(entry.hasPoll, true);
    assert.deepEqual(entry.examples, [id]);
    assert.deepEqual(entry.controlNames, Object.keys(reapi.MODELS[id].controls), id);
  }
  assert.equal(catalog.catalogEntry("reapi", "image", "reapi-qwen-image-3.0-pro").model, "qwen-image-3.0-pro");
  assert.equal(catalog.catalogEntry("reapi", "image", "reapi-qwen-image-3.0-pro").wireModel, "qwen-image-3.0-pro");
  // kling-image-4-0 is explicitly not added.
  assert.equal(catalog.catalogEntry("reapi", "image", "kling-image-4-0"), null);
  assert.equal(catalog.catalogEntry("reapi", "image", "reapi-kling-image-4-0"), null);
  assert.throws(() => providers.buildRequest({ provider: "reapi", kind: "image", model: "kling-image-4-0", prompt: "x" }), /unsupported reapi image model/);
});

test("catalog reference caps match the builders", () => {
  const caps = {
    "muse-image-2": 10,
    "doubao-seedream-5-5": 10,
    "doubao-seedream-5-0-pro": 10,
    "flux-3.1-image": 10,
    "qwen-image-3.0": 3,
    "qwen-image-3.0-pro": 3,
    "grok-imagine-image-2-0": 10,
    "grok-imagine-image-2.0-official": 10,
    "mai-image-2.7": 5,
    "flux-kontext-pro": 4,
    "flux-kontext-max": 4,
    "minimax-h3-image": 16,
  };
  for (const id of Object.keys(caps)) {
    const entry = catalog.catalogEntry("reapi", "image", id);
    assert.equal(entry.references.imageUrls, true, id);
    assert.equal(entry.references.maxImageUrls, caps[id], id);
    assert.equal(entry.editing, true, id);
    assert.doesNotThrow(() =>
      providers.buildRequest({
        provider: "reapi",
        kind: "image",
        model: id,
        prompt: "x",
        options: { image_urls: Array(caps[id]).fill(REF) },
      }),
    );
    assert.throws(
      () =>
        providers.buildRequest({
          provider: "reapi",
          kind: "image",
          model: id,
          prompt: "x",
          options: { image_urls: Array(caps[id] + 1).fill(REF) },
        }),
      new RegExp("1 to " + caps[id]),
    );
  }
  const z = catalog.catalogEntry("reapi", "image", "z-image-pro");
  assert.equal(z.references.imageUrls, false);
  assert.equal(z.references.maxImageUrls, null);
  assert.equal(z.editing, false);
  assert.equal(catalog.catalogEntry("reapi", "image", "flux-3.1-image").references.maskUrl, true);
});

test("providers.buildRequest routes every new model to reapi-models and keeps the known list complete", () => {
  for (const id of IDS) {
    const request = providers.buildRequest({
      provider: "reapi",
      kind: "image",
      model: id,
      prompt: "a test",
      options: {},
    });
    assert.equal(request.url, "https://reapi.ai/api/v1/images/generations");
    assert.deepEqual(request.body, reapi.build(id, "a test", {}));
    assert.deepEqual(request.poll, { method: "GET", url: "https://reapi.ai/api/v1/tasks/{id}" });
  }
  const prefixed = providers.buildRequest({
    provider: "reapi",
    kind: "image",
    model: "reapi-muse-image-2",
    prompt: "x",
  });
  assert.equal(prefixed.body.model, "muse-image-2");
  const prefixed2 = providers.buildRequest({
    provider: "reapi",
    kind: "image",
    model: "reapi-doubao-seedream-5-5",
    prompt: "x",
    options: { image_urls: [REF] },
  });
  assert.deepEqual(prefixed2.body.image, [REF]);

  let message = "";
  try {
    providers.buildRequest({ provider: "reapi", kind: "image", model: "not-a-model", prompt: "x" });
  } catch (err) {
    message = err.message;
  }
  assert.match(message, /unsupported reapi image model/);
  for (const id of IDS) {
    assert.ok(message.includes(id), "known list includes " + id);
  }
});

test("presets still work for new models with an aspect_ratio control", () => {
  for (const id of IDS) {
    const entry = catalog.catalogEntry("reapi", "image", id);
    const list = presets.presetsFor("reapi", id);
    assert.equal(list.length, 4, id);
    const custom = list.find((preset) => preset.id === "custom");
    assert.equal(custom.available, true, id);
    assert.deepEqual(custom.options, {}, id);
    if (!entry.controlNames.includes("aspect_ratio")) continue;
    for (const preset of list) {
      if (!preset.available) {
        assert.equal(preset.options, null, id + " " + preset.id);
        continue;
      }
      assert.doesNotThrow(
        () =>
          providers.buildRequest({
            provider: "reapi",
            kind: "image",
            model: id,
            prompt: "x",
            options: preset.options,
          }),
        id + " " + preset.id,
      );
    }
  }
  const kontext = presets.presetsFor("reapi", "flux-kontext-pro");
  const kontextWallpaper = kontext.find((preset) => preset.id === "wallpaper");
  assert.equal(kontextWallpaper.available, true);
  assert.deepEqual(kontextWallpaper.options, { aspect_ratio: "16:9" });
  const grok = presets.presetsFor("reapi", "grok-imagine-image-2-0");
  const grokWallpaper = grok.find((preset) => preset.id === "wallpaper");
  assert.equal(grokWallpaper.available, true);
  assert.deepEqual(grokWallpaper.options, { aspect_ratio: "16:9", resolution: "2k" });
  const grokPost = grok.find((preset) => preset.id === "post");
  assert.equal(grokPost.available, true);
  assert.deepEqual(grokPost.options, { aspect_ratio: "1:1", resolution: "1k" });
});
