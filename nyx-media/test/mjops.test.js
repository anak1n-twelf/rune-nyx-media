"use strict";

// Tests for Midjourney follow-up actions, style references, midjourney-video,
// pricing credits and the new jobStatus fields.

const test = require("node:test");
const assert = require("node:assert/strict");

const mjops = require("../lib/mjops");
const providers = require("../lib/providers");
const catalog = require("../lib/catalog");
const generate = require("../lib/generate");

const REF = "https://example.com/ref.png";
const REF2 = "https://example.com/ref-2.png";
const REF3 = "https://example.com/ref-3.png";
const REF4 = "https://example.com/ref-4.png";
const REF5 = "https://example.com/ref-5.png";
const KEY = "TEST-SECRET-123";

function build(prompt, options) {
  return providers.buildRequest({ provider: "reapi", kind: "image", model: "midjourney", prompt, options });
}

function buildBody(prompt, options) {
  return build(prompt, options).body;
}

function video(prompt, options) {
  return providers.buildRequest({ provider: "reapi", kind: "video", model: "midjourney-video", prompt, options });
}

// -----------------------------------------------------------------------------------------------
// exports and ACTIONS

test("mjops exports ACTIONS without inpaint or modal, and the three pure functions", () => {
  assert.deepEqual(mjops.ACTIONS, [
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
  ]);
  assert.ok(!mjops.ACTIONS.includes("inpaint"));
  assert.ok(!mjops.ACTIONS.includes("modal"));
  assert.equal(typeof mjops.build, "function");
  assert.equal(typeof mjops.buildVideo, "function");
  assert.equal(typeof mjops.credits, "function");
});

// -----------------------------------------------------------------------------------------------
// imagine

test("imagine without an action keeps the old body byte for byte", () => {
  const options = {
    version: "8.1",
    aspect_ratio: "16:9",
    speed: "fast",
    quality: 1,
    stylize: 250,
    chaos: 10,
    weird: 10,
    seed: 42,
    stop: 90,
    negative_prompt: "blurry",
    style: "raw",
    raw: false,
    draft: false,
    hd: true,
    tile: false,
    niji: false,
    content_filter: true,
    image_urls: [REF],
  };
  const expected =
    '{"model":"midjourney","prompt":"a cat","version":"8.1","size":"16:9","speed":"fast",' +
    '"quality":1,"stylize":250,"chaos":10,"weird":10,"seed":42,"stop":90,' +
    '"negative_prompt":"blurry","style":"raw","raw":false,"draft":false,"hd":true,' +
    '"tile":false,"niji":false,"content_filter":true,"image_urls":["' + REF + '"]}';
  assert.equal(JSON.stringify(buildBody("a cat", options)), expected);
  assert.equal(JSON.stringify(mjops.build("a cat", options)), expected);
  assert.equal(JSON.stringify(buildBody("a cat", undefined)), '{"model":"midjourney","prompt":"a cat"}');
});

test("explicit action imagine adds action and the new reference options", () => {
  assert.deepEqual(
    buildBody("a cat", {
      action: "imagine",
      sref: "https://example.com/style.png",
      sw: 100,
      cref: "https://example.com/char.png",
      cw: 50,
      dref: "https://example.com/depth.png",
      dw: 25.5,
      iw: 1.5,
      extra: "--no blur",
    }),
    {
      model: "midjourney",
      action: "imagine",
      prompt: "a cat",
      sref: "https://example.com/style.png",
      sw: 100,
      cref: "https://example.com/char.png",
      cw: 50,
      dref: "https://example.com/depth.png",
      dw: 25.5,
      iw: 1.5,
      extra: "--no blur",
    },
  );
  // iw may be fractional, including both ends of 0-3.
  assert.equal(buildBody("a cat", { iw: 0 }).iw, 0);
  assert.equal(buildBody("a cat", { iw: 0.25 }).iw, 0.25);
  assert.equal(buildBody("a cat", { iw: 3 }).iw, 3);
  assert.throws(() => buildBody("a cat", { iw: 3.01 }), /iw must be a number from 0 to 3/);
  assert.throws(() => buildBody("a cat", { iw: -0.1 }), /iw must be a number from 0 to 3/);
});

test("imagine reference options validate types, ranges and public HTTPS URLs", () => {
  for (const url of ["http://example.com/a.png", "https://127.0.0.1/a.png", "data:image/png;base64,AA", "file:///a.png"]) {
    assert.throws(() => buildBody("a cat", { sref: url }), /public HTTPS URL/);
    assert.throws(() => buildBody("a cat", { cref: url }), /public HTTPS URL/);
    assert.throws(() => buildBody("a cat", { dref: url }), /public HTTPS URL/);
  }
  assert.throws(() => buildBody("a cat", { sw: 1001 }), /sw must be an integer from 0 to 1000/);
  assert.throws(() => buildBody("a cat", { sw: 1.5 }), /sw must be an integer from 0 to 1000/);
  assert.throws(() => buildBody("a cat", { cw: 101 }), /cw must be an integer from 0 to 100/);
  assert.throws(() => buildBody("a cat", { cw: 1.5 }), /cw must be an integer from 0 to 100/);
  assert.throws(() => buildBody("a cat", { dw: 101 }), /dw must be a number from 0 to 100/);
  assert.throws(() => buildBody("a cat", { dw: -1 }), /dw must be a number from 0 to 100/);
  assert.throws(() => buildBody("a cat", { extra: "x".repeat(501) }), /extra must be at most 500 characters/);
  assert.equal(buildBody("a cat", { extra: "x".repeat(500) }).extra.length, 500);
  assert.throws(() => buildBody("a cat", { extra: "   " }), /extra must be a non-empty string/);
  assert.throws(() => buildBody("a cat", { repeat: 2 }), /unknown option "repeat"/);
  assert.throws(() => buildBody("a cat", { action: "inpaint", task_id: "t" }), /action must be one of/);
  assert.throws(() => buildBody("a cat", { action: "modal", task_id: "t" }), /action must be one of/);
});

// -----------------------------------------------------------------------------------------------
// blend, edits, describe

test("blend sends 2 to 4 image_urls, size or dimensions, and never the prompt", () => {
  assert.deepEqual(buildBody("blend parent", { action: "blend", image_urls: [REF, REF2] }), {
    model: "midjourney",
    action: "blend",
    image_urls: [REF, REF2],
  });
  assert.deepEqual(
    buildBody("blend parent", {
      action: "blend",
      image_urls: [REF, REF2, REF3],
      size: "21:9",
      speed: "fast",
      content_filter: true,
    }),
    {
      model: "midjourney",
      action: "blend",
      image_urls: [REF, REF2, REF3],
      size: "21:9",
      speed: "fast",
      content_filter: true,
    },
  );
  assert.deepEqual(
    buildBody("blend parent", { action: "blend", image_urls: [REF, REF2], dimensions: "PORTRAIT" }),
    { model: "midjourney", action: "blend", image_urls: [REF, REF2], dimensions: "PORTRAIT" },
  );
  // size overrides dimensions
  assert.deepEqual(
    buildBody("blend parent", {
      action: "blend",
      image_urls: [REF, REF2],
      aspect_ratio: "4:3",
      dimensions: "SQUARE",
    }),
    { model: "midjourney", action: "blend", image_urls: [REF, REF2], size: "4:3" },
  );
  assert.throws(() => buildBody("p", { action: "blend", image_urls: [REF] }), /2 to 4/);
  assert.throws(() => buildBody("p", { action: "blend", image_urls: [REF, REF2, REF3, REF4, REF5] }), /2 to 4/);
  assert.throws(() => buildBody("p", { action: "blend" }), /image_urls is required/);
  assert.throws(() => buildBody("p", { action: "blend", image_urls: [REF, REF2], dimensions: "WIDER" }), /dimensions must be one of/);
  assert.throws(() => buildBody("p", { action: "blend", image_urls: [REF, REF2], version: "8.1" }), /not allowed with reapi midjourney action "blend"/);
});

test("edits sends the prompt, image_urls and the imagine structured parameters", () => {
  assert.deepEqual(
    buildBody("make it blue", {
      action: "edits",
      image_urls: [REF],
      version: "8.1",
      aspect_ratio: "1:1",
      stylize: 100,
      sref: "https://example.com/style.png",
      sw: 250,
      raw: true,
      content_filter: false,
    }),
    {
      model: "midjourney",
      action: "edits",
      prompt: "make it blue",
      version: "8.1",
      size: "1:1",
      stylize: 100,
      sref: "https://example.com/style.png",
      sw: 250,
      raw: true,
      content_filter: false,
      image_urls: [REF],
    },
  );
  assert.throws(() => buildBody("make it blue", { action: "edits" }), /image_urls is required/);
  assert.throws(() => buildBody("make it blue", { action: "edits", image_urls: [] }), /1 to 14/);
  assert.throws(() => buildBody("p", { action: "edits", image_urls: [REF], dimensions: "SQUARE" }), /unknown option "dimensions"/);
  assert.throws(() => buildBody("p", { action: "edits", image_urls: [REF], niji: true }), /explicit version/);
});

test("describe sends image_urls and no prompt", () => {
  assert.deepEqual(buildBody("describe display prompt", { action: "describe", image_urls: [REF] }), {
    model: "midjourney",
    action: "describe",
    image_urls: [REF],
  });
  assert.deepEqual(
    buildBody("describe display prompt", {
      action: "describe",
      image_urls: [REF, REF2],
      speed: "turbo",
      content_filter: true,
    }),
    { model: "midjourney", action: "describe", image_urls: [REF, REF2], speed: "turbo", content_filter: true },
  );
  assert.throws(() => buildBody("p", { action: "describe" }), /image_urls is required/);
  assert.throws(() => buildBody("p", { action: "describe", image_urls: [] }), /1 to 14/);
  assert.throws(() => buildBody("p", { action: "describe", image_urls: [REF], version: "8.1" }), /not allowed with reapi midjourney action "describe"/);
});

// -----------------------------------------------------------------------------------------------
// follow-ups

test("every follow-up requires task_id and never sends the display prompt", () => {
  for (const action of mjops.ACTIONS.slice(4)) {
    const options = { action, task_id: "task_parent" };
    if (action === "upscale" || action === "variation" || action === "high_variation" || action === "low_variation") {
      options.index = 1;
    } else if (action === "zoom") {
      options.index = 1;
    } else if (action === "pan") {
      options.index = 1;
      options.direction = "right";
    } else if (action === "remix_strong" || action === "remix_subtle") {
      options.index = 1;
    }
    const body = buildBody("parent display prompt", options);
    assert.equal(body.model, "midjourney");
    assert.equal(body.action, action);
    assert.equal(body.task_id, "task_parent");
    assert.equal("prompt" in body, false, action + " must not send the display prompt");
    assert.throws(() => buildBody("parent", Object.assign({}, options, { task_id: undefined })), /task_id/);
  }
});

test("upscale, variation, high_variation and low_variation take index or custom_id", () => {
  for (const action of ["upscale", "variation", "high_variation", "low_variation"]) {
    assert.deepEqual(buildBody("parent", { action, task_id: "task_1", index: 3, speed: "fast", content_filter: true }), {
      model: "midjourney",
      action,
      task_id: "task_1",
      index: 3,
      speed: "fast",
      content_filter: true,
    });
    assert.deepEqual(buildBody("parent", { action, task_id: "task_1", custom_id: "MJHD1" }), {
      model: "midjourney",
      action,
      task_id: "task_1",
      custom_id: "MJHD1",
    });
    assert.throws(() => buildBody("parent", { action, task_id: "task_1" }), /index or custom_id is required/);
    assert.throws(() => buildBody("parent", { action, task_id: "task_1", index: 1, custom_id: "MJHD1" }), /replaces index/);
    assert.throws(() => buildBody("parent", { action, task_id: "task_1", index: 0 }), /integer from 1 to 4/);
    assert.throws(() => buildBody("parent", { action, task_id: "task_1", index: 5 }), /integer from 1 to 4/);
    assert.throws(() => buildBody("parent", { action, task_id: "task_1", index: 1.5 }), /integer from 1 to 4/);
  }
});

test("reroll takes task_id only, no index and no custom_id", () => {
  assert.deepEqual(buildBody("parent", { action: "reroll", task_id: "task_1", speed: "turbo" }), {
    model: "midjourney",
    action: "reroll",
    task_id: "task_1",
    speed: "turbo",
  });
  assert.throws(() => buildBody("parent", { action: "reroll", task_id: "task_1", index: 1 }), /reroll re-rolls the whole grid/);
  assert.throws(() => buildBody("parent", { action: "reroll", task_id: "task_1", custom_id: "X" }), /reroll re-rolls the whole grid/);
});

test("zoom takes index and optional zoom_ratio from 1 to 2", () => {
  assert.deepEqual(buildBody("parent", { action: "zoom", task_id: "task_1", index: 2 }), {
    model: "midjourney",
    action: "zoom",
    task_id: "task_1",
    index: 2,
  });
  assert.deepEqual(buildBody("parent", { action: "zoom", task_id: "task_1", index: 2, zoom_ratio: 1.5 }), {
    model: "midjourney",
    action: "zoom",
    task_id: "task_1",
    index: 2,
    zoom_ratio: 1.5,
  });
  assert.equal(buildBody("parent", { action: "zoom", task_id: "task_1", index: 1, zoom_ratio: 1 }).zoom_ratio, 1);
  assert.equal(buildBody("parent", { action: "zoom", task_id: "task_1", index: 1, zoom_ratio: 2 }).zoom_ratio, 2);
  assert.throws(() => buildBody("parent", { action: "zoom", task_id: "task_1", index: 1, zoom_ratio: 0.9 }), /zoom_ratio must be a number from 1 to 2/);
  assert.throws(() => buildBody("parent", { action: "zoom", task_id: "task_1", index: 1, zoom_ratio: 2.1 }), /zoom_ratio must be a number from 1 to 2/);
  assert.throws(() => buildBody("parent", { action: "zoom", task_id: "task_1", index: 1, custom_id: "X" }), /not allowed with reapi midjourney action "zoom"/);
  assert.throws(() => buildBody("parent", { action: "zoom", task_id: "task_1" }), /index is required/);
});

test("pan takes index plus direction or custom_id, and custom_id replaces direction", () => {
  assert.deepEqual(buildBody("parent", { action: "pan", task_id: "task_1", index: 1, direction: "left" }), {
    model: "midjourney",
    action: "pan",
    task_id: "task_1",
    index: 1,
    direction: "left",
  });
  assert.deepEqual(buildBody("parent", { action: "pan", task_id: "task_1", index: 1, custom_id: "PANUP" }), {
    model: "midjourney",
    action: "pan",
    task_id: "task_1",
    index: 1,
    custom_id: "PANUP",
  });
  assert.throws(() => buildBody("parent", { action: "pan", task_id: "task_1", index: 1 }), /direction or custom_id is required/);
  assert.throws(() => buildBody("parent", { action: "pan", task_id: "task_1", direction: "up" }), /index is required/);
  assert.throws(() => buildBody("parent", { action: "pan", task_id: "task_1", index: 1, direction: "up", custom_id: "X" }), /replaces direction/);
  assert.throws(() => buildBody("parent", { action: "pan", task_id: "task_1", index: 1, direction: "sideways" }), /direction must be one of/);
  for (const direction of ["left", "right", "up", "down"]) {
    assert.equal(buildBody("p", { action: "pan", task_id: "task_1", index: 1, direction }).direction, direction);
  }
});

test("remix actions send the prompt only when own_prompt is true, and own_prompt never goes in the body", () => {
  for (const action of ["remix_strong", "remix_subtle"]) {
    assert.deepEqual(buildBody("parent prompt", { action, task_id: "task_1", index: 1 }), {
      model: "midjourney",
      action,
      task_id: "task_1",
      index: 1,
    });
    assert.deepEqual(buildBody("parent prompt", { action, task_id: "task_1", index: 1, own_prompt: false }), {
      model: "midjourney",
      action,
      task_id: "task_1",
      index: 1,
    });
    assert.deepEqual(buildBody("new prompt", { action, task_id: "task_1", index: 1, own_prompt: true }), {
      model: "midjourney",
      action,
      task_id: "task_1",
      index: 1,
      prompt: "new prompt",
    });
    assert.throws(() => buildBody("new prompt", { action, task_id: "task_1", index: 1, own_prompt: "yes" }), /own_prompt must be a boolean/);
    assert.throws(() => buildBody("new prompt", { action, task_id: "task_1" }), /index is required/);
  }
  assert.equal("own_prompt" in buildBody("p", { action: "remix_strong", task_id: "t", index: 1, own_prompt: true }), false);
  assert.throws(() => buildBody("p", { action: "upscale", task_id: "t", index: 1, own_prompt: true }), /not allowed with reapi midjourney action "upscale"/);
});

test("follow-ups refuse imagine-only options with a clear message", () => {
  const forbidden = [
    { version: "8.1" },
    { aspect_ratio: "16:9" },
    { size: "16:9" },
    { quality: 1 },
    { stylize: 100 },
    { chaos: 10 },
    { weird: 10 },
    { seed: 42 },
    { stop: 90 },
    { negative_prompt: "blur" },
    { style: "raw" },
    { raw: true },
    { draft: true },
    { hd: true },
    { tile: true },
    { niji: true },
    { image_urls: [REF] },
    { sref: REF },
    { sw: 100 },
    { cref: REF },
    { cw: 50 },
    { dref: REF },
    { dw: 50 },
    { iw: 1 },
    { extra: "--no blur" },
    { dimensions: "SQUARE" },
    { zoom_ratio: 1.5 },
  ];
  for (const extra of forbidden) {
    const options = Object.assign({ action: "upscale", task_id: "task_1", index: 1 }, extra);
    const key = Object.keys(extra)[0];
    assert.throws(
      () => buildBody("parent", options),
      new RegExp('option "' + key + '" is not allowed with reapi midjourney action "upscale"'),
      key,
    );
  }
  // A follow-up task_id without an action is refused too (the default action is imagine).
  assert.throws(() => buildBody("parent", { task_id: "task_1" }), /task_id is only valid with a follow-up action/);
});

// -----------------------------------------------------------------------------------------------
// midjourney-video

test("midjourney-video image_urls path sends the prompt and exactly one public URL", () => {
  const r = video("a lighthouse at dawn", { image_urls: [REF] });
  assert.equal(r.url, "https://reapi.ai/api/v1/videos/generations");
  assert.deepEqual(r.body, {
    model: "midjourney-video",
    prompt: "a lighthouse at dawn",
    image_urls: [REF],
  });
  assert.deepEqual(r.poll, { method: "GET", url: "https://reapi.ai/api/v1/tasks/{id}" });
  const full = video("a lighthouse at dawn", {
    image_urls: [REF],
    video_type: "vid_1.1_i2v_start_end_720",
    animate_mode: "manual",
    motion: "low",
    batch_size: 4,
    end_url: REF2,
    content_filter: true,
  });
  assert.deepEqual(full.body, {
    model: "midjourney-video",
    prompt: "a lighthouse at dawn",
    image_urls: [REF],
    video_type: "vid_1.1_i2v_start_end_720",
    animate_mode: "manual",
    motion: "low",
    batch_size: 4,
    end_url: REF2,
    content_filter: true,
  });
  assert.throws(() => video("p", { image_urls: [] }), /exactly 1/);
  assert.throws(() => video("p", { image_urls: [REF, REF2] }), /exactly 1/);
  assert.throws(() => video("p", { image_urls: ["http://example.com/a.png"] }), /public HTTPS URL/);
  assert.throws(() => video("p", { image_urls: [REF], task_id: "task_1" }), /mutually exclusive/);
  assert.throws(() => video("p", {}), /one of image_urls or task_id is required/);
  assert.throws(() => video("p", { image_urls: [REF], index: 0 }), /index is only valid with task_id/);
  assert.throws(() => video("p", { image_urls: [REF], animate_mode: "auto" }), /needs task_id and index/);
  assert.throws(() => video("p", { image_urls: [REF], video_type: "vid_2" }), /video_type must be one of/);
  assert.throws(() => video("p", { image_urls: [REF], motion: "medium" }), /motion must be one of/);
  assert.throws(() => video("p", { image_urls: [REF], batch_size: 3 }), /batch_size must be one of/);
  assert.throws(() => video("p", { image_urls: [REF], end_url: "http://example.com/end.png" }), /public HTTPS URL/);
  assert.throws(() => video("p", { image_urls: [REF], content_filter: "yes" }), /content_filter must be a boolean/);
  assert.throws(() => video("p", { image_urls: [REF], action: "upscale" }), /unknown option "action"/);
});

test("midjourney-video task_id path sends no prompt unless own_prompt is true", () => {
  const withPrompt = video("parent prompt", { task_id: "task_parent" });
  assert.deepEqual(withPrompt.body, { model: "midjourney-video", task_id: "task_parent" });
  // buildRequest no longer needs a prompt on this path, and the body still has none.
  const withoutPrompt = providers.buildRequest({
    provider: "reapi",
    kind: "video",
    model: "midjourney-video",
    options: { task_id: "task_parent" },
  });
  assert.deepEqual(withoutPrompt.body, { model: "midjourney-video", task_id: "task_parent" });
  assert.deepEqual(
    video("parent prompt", { task_id: "task_parent", index: 0, own_prompt: false }).body,
    { model: "midjourney-video", task_id: "task_parent", index: 0 },
  );
  assert.deepEqual(video("new prompt", { task_id: "task_parent", index: 2, own_prompt: true }).body, {
    model: "midjourney-video",
    prompt: "new prompt",
    task_id: "task_parent",
    index: 2,
  });
  const auto = video(undefined, { task_id: "task_parent", index: 1, animate_mode: "auto" });
  assert.deepEqual(auto.body, {
    model: "midjourney-video",
    task_id: "task_parent",
    index: 1,
    animate_mode: "auto",
  });
  assert.throws(() => video("p", { task_id: "task_parent", animate_mode: "auto" }), /needs task_id and index/);
  assert.throws(() => video("p", { task_id: "" }), /task_id must be a non-empty string/);
  assert.throws(() => video("p", { task_id: "task_1", index: 4 }), /integer from 0 to 3/);
  assert.throws(() => video("p", { task_id: "task_1", index: -1 }), /integer from 0 to 3/);
  assert.throws(() => video(undefined, { task_id: "task_1", own_prompt: true }), /prompt must be a non-empty string/);
});

test("midjourney-video is in the catalog and its entry matches the builder", () => {
  const entry = catalog.catalogEntry("reapi", "video", "midjourney-video");
  assert.ok(entry);
  assert.equal(entry.family, "midjourney-video");
  assert.equal(entry.wireModel, "midjourney-video");
  assert.equal(entry.hasPoll, true);
  assert.equal(entry.references.imageUrls, true);
  assert.equal(entry.references.maxImageUrls, 1);
  assert.deepEqual(entry.controlNames, [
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
  ]);
  assert.deepEqual(entry.controls.video_type.values, [
    "vid_1.1_i2v_480",
    "vid_1.1_i2v_720",
    "vid_1.1_i2v_start_end_480",
    "vid_1.1_i2v_start_end_720",
  ]);
  assert.deepEqual(entry.controls.batch_size.values, [1, 2, 4]);
  const image = catalog.catalogEntry("reapi", "image", "midjourney");
  for (const name of ["action", "task_id", "index", "custom_id", "zoom_ratio", "direction", "dimensions", "sref", "sw", "cref", "cw", "dref", "dw", "iw", "extra", "own_prompt"]) {
    assert.ok(image.controlNames.includes(name), name);
  }
  assert.ok(!image.controlNames.includes("repeat"));
});

// -----------------------------------------------------------------------------------------------
// credits

test("credits: imagine prices and default relax speed", () => {
  assert.equal(mjops.credits("image"), 52);
  assert.equal(mjops.credits("image", {}), 52);
  assert.equal(mjops.credits("image", { action: "imagine" }), 52);
  assert.equal(mjops.credits("image", { speed: "relax" }), 52);
  assert.equal(mjops.credits("image", { speed: "fast" }), 64);
  assert.equal(mjops.credits("image", { speed: "turbo" }), 115);
  assert.equal(mjops.credits("image", { action: "imagine", speed: "turbo" }), 115);
});

test("credits: follow-up actions are 64 for relax and fast, 115 for turbo", () => {
  for (const action of ["upscale", "variation", "high_variation", "low_variation", "reroll", "zoom", "pan", "remix_strong", "remix_subtle"]) {
    assert.equal(mjops.credits("image", { action }), 64, action);
    assert.equal(mjops.credits("image", { action, speed: "relax" }), 64, action);
    assert.equal(mjops.credits("image", { action, speed: "fast" }), 64, action);
    assert.equal(mjops.credits("image", { action, speed: "turbo" }), 115, action);
  }
});

test("credits: describe, blend and edits return null because the document prices no exact rate for them", () => {
  assert.equal(mjops.credits("image", { action: "describe" }), null);
  assert.equal(mjops.credits("image", { action: "blend" }), null);
  assert.equal(mjops.credits("image", { action: "edits" }), null);
});

test("credits: video is 230 for 480 and 460 for 720, times batch_size", () => {
  assert.equal(mjops.credits("video"), 230);
  assert.equal(mjops.credits("video", {}), 230);
  assert.equal(mjops.credits("video", { video_type: "vid_1.1_i2v_480" }), 230);
  assert.equal(mjops.credits("video", { video_type: "vid_1.1_i2v_start_end_480" }), 230);
  assert.equal(mjops.credits("video", { video_type: "vid_1.1_i2v_720" }), 460);
  assert.equal(mjops.credits("video", { video_type: "vid_1.1_i2v_start_end_720" }), 460);
  assert.equal(mjops.credits("video", { video_type: "vid_1.1_i2v_720", batch_size: 2 }), 920);
  assert.equal(mjops.credits("video", { video_type: "vid_1.1_i2v_480", batch_size: 4 }), 920);
  assert.equal(mjops.credits("video", { video_type: "vid_1.1_i2v_720", batch_size: 4 }), 1840);
  assert.throws(() => mjops.credits("video", { batch_size: 3 }), /batch_size must be one of/);
  assert.throws(() => mjops.credits("video", { video_type: "vid_2" }), /video_type must be one of/);
});

test("credits: invalid kind, action or speed throws", () => {
  assert.throws(() => mjops.credits("music"), /kind must be "image" or "video"/);
  assert.throws(() => mjops.credits("image", { action: "inpaint" }), /action must be one of/);
  assert.throws(() => mjops.credits("image", { speed: "warp" }), /speed must be one of/);
});

// -----------------------------------------------------------------------------------------------
// generate.jobStatus: Midjourney output fields

function stubHost(payload) {
  return {
    FetchAsync: async () => ({ ok: true, status: 200, text: JSON.stringify(payload) }),
  };
}

async function poll(payload, extra) {
  return generate.jobStatus(
    Object.assign({ provider: "reapi", jobId: "task_parent" }, extra || {}),
    KEY,
    { http: stubHost(payload) },
  );
}

test("jobStatus completed answer returns wirePrompt, description and gridUrl, and gridUrl is never an artifact", async () => {
  const out = await poll({
    status: "completed",
    output: {
      image_urls: ["https://cdn.example/a.png"],
      grid_image_url: "https://cdn.example/grid.png",
      prompt: "a cat on a roof --v 8.1",
      description: "1. a cat, 2. a roof cat",
    },
    usage: { credits: 52 },
  });
  assert.equal(out.status, "completed");
  assert.deepEqual(out.artifacts, ["https://cdn.example/a.png"]);
  assert.equal(out.wirePrompt, "a cat on a roof --v 8.1");
  assert.equal(out.description, "1. a cat, 2. a roof cat");
  assert.equal(out.gridUrl, "https://cdn.example/grid.png");
  assert.ok(!out.artifacts.includes("https://cdn.example/grid.png"));
  assert.equal(out.credits, 52);
});

test("jobStatus completed describe with no URL is completed, with wirePrompt and description", async () => {
  const out = await poll({
    status: "completed",
    output: {
      prompt: "1. a lighthouse, 2. a storm, 3. a dawn, 4. a dusk",
      description: "Four prompt suggestions",
    },
  });
  assert.equal(out.status, "completed");
  assert.deepEqual(out.artifacts, []);
  assert.equal(out.wirePrompt, "1. a lighthouse, 2. a storm, 3. a dawn, 4. a dusk");
  assert.equal(out.description, "Four prompt suggestions");
  assert.equal(out.gridUrl, undefined);
});

test("jobStatus truncates wirePrompt and description to 4000 characters and keeps only https gridUrl", async () => {
  const long = "y".repeat(5000);
  const out = await poll({
    status: "completed",
    output: {
      prompt: long,
      description: long,
      grid_image_url: "http://cdn.example/grid.png",
    },
  });
  assert.equal(out.wirePrompt.length, 4000);
  assert.equal(out.description.length, 4000);
  assert.equal(out.gridUrl, undefined);
  const secure = await poll({
    status: "completed",
    output: { grid_image_url: "https://cdn.example/grid.png" },
  });
  assert.equal(secure.gridUrl, "https://cdn.example/grid.png");
});

test("jobStatus adds the new fields only on completed answers and only when present", async () => {
  const running = await poll({
    status: "processing",
    output: { prompt: "a cat", description: "desc", grid_image_url: "https://cdn.example/grid.png" },
  });
  assert.equal(running.status, "processing");
  assert.equal(running.wirePrompt, undefined);
  assert.equal(running.description, undefined);
  assert.equal(running.gridUrl, undefined);
  const empty = await poll({ status: "completed", output: { prompt: "", description: 42 } });
  assert.equal(empty.status, "completed");
  assert.equal(empty.wirePrompt, undefined);
  assert.equal(empty.description, undefined);
  assert.equal(empty.gridUrl, undefined);
  const wrapped = await poll({
    status: "completed",
    data: { status: "completed", output: { prompt: "nested prompt" } },
  });
  assert.equal(wrapped.wirePrompt, "nested prompt");
});

test("jobStatus never leaks the key with the new fields", async () => {
  const out = await poll({
    status: "completed",
    output: { image_urls: ["https://cdn.example/a.png"], prompt: "p " + KEY, description: "d" },
  });
  assert.ok(!JSON.stringify(out).includes(KEY));
});
