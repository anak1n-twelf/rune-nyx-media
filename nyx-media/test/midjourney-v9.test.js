"use strict";

// Tests for Midjourney V9 on reAPI (model id midjourney-v9): the builder, the catalog entry and credits.
// Run with: node test/midjourney-v9.test.js (no network, no key).

const test = require("node:test");
const assert = require("node:assert/strict");

const mjops = require("../lib/mjops");
const providers = require("../lib/providers");
const catalog = require("../lib/catalog");
const prices = require("../lib/prices");

const REF = "https://example.com/ref.png";
const REF2 = "https://example.com/ref-2.png";

function req(prompt, options) {
  return providers.buildRequest({ provider: "reapi", kind: "image", model: "midjourney-v9", prompt, options });
}

function body(prompt, options) {
  return req(prompt, options).body;
}

test("v9 imagine builds the bare body with no action when none is given", () => {
  const request = req("a lighthouse at dusk");
  assert.equal(request.url, "https://reapi.ai/api/v1/images/generations");
  assert.deepEqual(request.body, { model: "midjourney-v9", prompt: "a lighthouse at dusk" });
  assert.deepEqual(req("a", { action: "imagine" }).body, { model: "midjourney-v9", action: "imagine", prompt: "a" });
});

test("v9 imagine accepts its own controls and refuses V8 ones", () => {
  const b = body("a lighthouse", {
    aspect_ratio: "16:9", speed: "fast", hd: true, thinking: true, stylize: 250, chaos: 10, weird: 5,
    seed: 42, negative_prompt: "blurry", raw: true, tile: false, iw: 1.5, sref: "random", sw: 100,
    profile: "code-123", extra: "--no text", content_filter: false, image_urls: [REF, REF2],
  });
  assert.equal(b.size, "16:9");
  assert.equal(b.hd, true);
  assert.equal(b.thinking, true);
  assert.equal(b.sref, "random");
  assert.deepEqual(b.image_urls, [REF, REF2]);
  assert.equal(body("a", { size: "1:1" }).size, "1:1");
  for (const legacy of [
    { version: "9" }, { version: "8.2" }, { niji: true }, { quality: 2 }, { draft: true },
    { cref: REF }, { dref: REF }, { stop: 90 }, { pan: "left" }, { zoom: 1.5 }, { remix_strong: true },
  ]) {
    assert.throws(() => req("a lighthouse", legacy), /unknown option/, JSON.stringify(legacy));
  }
});

test("v9 imagine requires a prompt and the speed stays fast", () => {
  assert.throws(() => req("   ", undefined), /prompt must be a non-empty string/);
  assert.throws(() => req(undefined, undefined), /prompt must be a non-empty string/);
  assert.throws(() => req("a", { speed: "relax" }), /option speed must be one of fast/);
  assert.throws(() => req("a", { speed: "turbo" }), /option speed must be one of fast/);
  assert.throws(() => req("a", { aspect_ratio: "1024x1024" }), /takes a ratio/);
  assert.throws(() => req("a", { chaos: 101 }), /integer from 0 to 100/);
  assert.throws(() => req("a", { iw: 4 }), /number from 0 to 3/);
  assert.throws(() => req("a", { image_urls: [REF, REF2, REF, REF2, REF, REF2, REF, REF2, REF, REF2, REF, REF2, REF, REF2, REF] }), /1 to 14/);
});

test("v9 sref takes URLs, numeric style codes, random and arrays", () => {
  assert.equal(body("a", { sref: "12345" }).sref, "12345");
  assert.equal(body("a", { sref: REF }).sref, REF);
  assert.deepEqual(body("a", { sref: ["random", "42", REF] }).sref, ["random", "42", REF]);
  assert.throws(() => body("a", { sref: "data:image/png;base64,AAAA" }), /sref accepts only public HTTPS URLs|public HTTPS/);
  assert.throws(() => body("a", { sref: ["local.png"] }), /sref/);
  assert.throws(() => body("a", { sref: [] }), /sref/);
});

test("v9 describe takes exactly one image and no prompt", () => {
  const b = body(undefined, { action: "describe", image_urls: [REF], speed: "turbo" });
  assert.deepEqual(b, { model: "midjourney-v9", action: "describe", image_urls: [REF], speed: "turbo" });
  assert.throws(() => body(undefined, { action: "describe", image_urls: [REF, REF2] }), /exactly 1/);
  assert.throws(() => body(undefined, { action: "describe" }), /image_urls is required/);
  assert.throws(() => body(undefined, { action: "describe", image_urls: [REF], hd: true }), /not allowed/);
});

test("v9 follow-ups need parent_task_id and the right index and mode", () => {
  assert.deepEqual(body(undefined, { action: "upscale", parent_task_id: "task_1", index: 2, mode: "4k" }).body || body(undefined, { action: "upscale", parent_task_id: "task_1", index: 2, mode: "4k" }), {
    model: "midjourney-v9", action: "upscale", parent_task_id: "task_1", index: 2, mode: "4k",
  });
  // task_id is the documented alias for parent_task_id, and is sent as parent_task_id.
  assert.deepEqual(body(undefined, { action: "variation", task_id: "task_1", index: 1 }), {
    model: "midjourney-v9", action: "variation", parent_task_id: "task_1", index: 1, mode: "subtle",
  });
  assert.deepEqual(body(undefined, { action: "reroll", parent_task_id: "task_1", speed: "relax" }), {
    model: "midjourney-v9", action: "reroll", parent_task_id: "task_1", speed: "relax",
  });
  assert.deepEqual(body(undefined, { action: "upscale", parent_task_id: "task_1", index: 1 }), {
    model: "midjourney-v9", action: "upscale", parent_task_id: "task_1", index: 1, mode: "select",
  });
  assert.throws(() => body(undefined, { action: "upscale", index: 1 }), /parent_task_id is required/);
  assert.throws(() => body(undefined, { action: "reroll" }), /parent_task_id is required/);
  assert.throws(() => body(undefined, { action: "upscale", parent_task_id: "task_1" }), /index is required/);
  assert.throws(() => body(undefined, { action: "upscale", parent_task_id: "task_1", index: 5 }), /1 to 4/);
  assert.throws(() => body(undefined, { action: "upscale", parent_task_id: "task_1", index: 1, mode: "subtle" }), /select, 4k/);
  assert.throws(() => body(undefined, { action: "variation", parent_task_id: "task_1", index: 1, mode: "4k" }), /subtle, strong/);
  assert.throws(() => body(undefined, { action: "reroll", parent_task_id: "task_1", index: 1 }), /not allowed/);
  assert.throws(() => body(undefined, { action: "upscale", parent_task_id: "task_1", index: 1, speed: "turbo" }), /fast, relax/);
  assert.throws(() => body(undefined, { action: "upscale", parent_task_id: "task_1", task_id: "task_2", index: 1 }), /alias/);
  assert.throws(() => body(undefined, { action: "upscale", parent_task_id: "", index: 1 }), /non-empty string/);
});

test("v9 catalog entry and credits", () => {
  const entry = catalog.catalogEntry("reapi", "image", "midjourney-v9");
  assert.ok(entry);
  assert.equal(entry.model, "midjourney-v9");
  assert.equal(entry.family, "midjourney-v9");
  assert.equal(entry.references.maxImageUrls, 14);
  assert.equal(entry.hasPoll, true);
  assert.equal(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney-v9", options: {} }), 0.058);
  assert.equal(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney-v9", options: { hd: true } }), 0.115);
  assert.equal(Math.round(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney-v9", options: { thinking: true } }) * 1e6) / 1e6, 0.144);
  assert.equal(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney-v9", options: { hd: true, thinking: true } }), 0.202);
  assert.equal(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney-v9", options: { action: "upscale", parent_task_id: "t", index: 1 } }), 0.012);
  assert.equal(Math.round(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney-v9", options: { action: "upscale", mode: "4k", parent_task_id: "t", index: 1 } }) * 1e6) / 1e6, 0.144);
  assert.equal(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney-v9", options: { action: "variation", parent_task_id: "t", index: 1 } }), 0.064);
  assert.equal(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney-v9", options: { action: "reroll", parent_task_id: "t" } }), null);
  assert.equal(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney-v9", options: { action: "describe", image_urls: [REF] } }), null);
  assert.equal(mjops.creditsV9({ action: "imagine", hd: true }), 115);
});
