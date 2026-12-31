"use strict";
// BeatAPI's models. No network: the answers are the ones in its documentation.
const test = require("node:test");
const assert = require("node:assert/strict");

const beat = require("../lib/beat-models");
const catalog = require("../lib/catalog");
const contracts = require("../lib/contracts");
const followups = require("../lib/followups");
const generate = require("../lib/generate");
const prices = require("../lib/prices");
const providers = require("../lib/providers");
const sref = require("../lib/sref");

const KEY = "TEST-KEY-1"; // placeholder only
const A = "https://example.com/a.png";
const B = "https://example.com/b.png";
const clip = "https://example.com/a.mp4";
const image = (prompt, options) => providers.buildRequest({ provider: "beatapi", kind: "image", model: "mj-v9", prompt, options });
const video = (prompt, options) => providers.buildRequest({ provider: "beatapi", kind: "video", model: "muse-video-2", prompt, options });

test("only the chosen models are offered", () => {
  assert.deepEqual(catalog.listCatalog("beatapi").map((e) => [e.kind, e.model]), [["image", "mj-v9"], ["image", "muse-image-2"], ["video", "muse-video-2"], ["video", "seedance-2.6-flash"], ["video", "happywan"], ["video", "kling-v4.5-preview"]]);
  for (const model of ["mj-v8.2", "nano-banana", "toString"]) {
    assert.throws(() => providers.buildRequest({ provider: "beatapi", kind: "image", model, prompt: "x" }), /unsupported beatapi image model/);
  }
  assert.throws(() => providers.buildRequest({ provider: "beatapi", kind: "video", model: "mj-v9", prompt: "x" }), /unsupported/);
});

test("Midjourney V9: the prompt keeps its flags and the options take BeatAPI's names", () => {
  const got = image("a fox --sref 123 --sw 300", { aspect_ratio: "16:9", quality: "hd", image_urls: [A] });
  assert.equal(got.url, "https://api.beatapi.io/v1/images/tasks");
  assert.equal(got.method, "POST");
  assert.deepEqual(got.body, { model: "mj-v9", prompt: "a fox --sref 123 --sw 300", aspect_ratio: "16:9", quality: "hd", images: [A] });
  assert.equal(got.poll.url, "https://api.beatapi.io/v1/tasks/{id}");
  assert.deepEqual(image("", { action: "variation", task_id: "task_1", index: 2 }).body, { model: "mj-v9", action: "variation", source_task_id: "task_1", index: 2 });
  assert.deepEqual(image("", { action: "blend", image_urls: [A, B] }).body, { model: "mj-v9", action: "blend", images: [A, B] });
});

test("Midjourney V9: what the API refuses is said before sending", () => {
  assert.throws(() => image("", {}), /prompt/);
  assert.throws(() => image("a fox --v 8", {}), /refuses --v/);
  assert.throws(() => image("a fox --hd", {}), /refuses --hd/);
  assert.throws(() => image("a fox", { image_urls: [A, B] }), /blend/);
  assert.throws(() => image("a fox", { quality: "4k", image_urls: [A] }), /4k takes no images/);
  assert.throws(() => image("", { action: "variation", task_id: "t" }), /index/);
  assert.throws(() => image("a fox", { action: "upscale" }), /must be one of/);
  assert.throws(() => image("a fox", { version: "9" }), /unknown option/);
  assert.doesNotThrow(() => image("a video --version-less fox --video", {}));
});

test("Muse Video 2: references, sound and its limits", () => {
  const got = video("a wave", { duration: 8, aspect_ratio: "9:16", image_urls: [A], generate_audio: true, audio_prompt: "sea" });
  assert.equal(got.url, "https://api.beatapi.io/v1/videos/tasks");
  assert.deepEqual(got.body, { model: "muse-video-2", prompt: "a wave", duration: 8, aspect_ratio: "9:16", reference_images: [A], generate_audio: true, audio_prompt: "sea" });
  assert.throws(() => video("a wave", { duration: 31 }), /30/);
  assert.throws(() => video("a wave", { first_frame_image: A }), /unknown option/);
  assert.throws(() => video("a wave", { task_type: "extend" }), /video_urls/);
  assert.throws(() => video("a wave", { generate_audio: false, audio_prompt: "sea" }), /audio_prompt/);
  assert.throws(() => video("a wave", { image_urls: Array(18).fill(A), video_urls: [clip, clip, clip] }), /20 references/);
});

test("prices", () => {
  const usd = (kind, model, options) => prices.usdOf({ provider: "beatapi", kind, model, options });
  assert.equal(usd("image", "mj-v9", {}), 0.085);
  assert.equal(usd("image", "mj-v9", { quality: "4k" }), 0.1);
  assert.equal(usd("video", "muse-video-2", {}), 0.1);
  assert.equal(usd("video", "muse-video-2", { duration: 8 }), 0.08);
  assert.equal(usd("video", "muse-video-2", { duration: 8, task_type: "edit" }), null);
});

const make = (kind, model, prompt, options) => providers.buildRequest({ provider: "beatapi", kind, model, prompt, options }).body;

test("Muse Image 2, Seedance 2.6 Flash and Happywan", () => {
  assert.deepEqual(make("image", "muse-image-2", "a fox", { image_urls: [A] }), { model: "muse-image-2", prompt: "a fox", images: [A] });
  for (const model of ["seedance-2.6-flash", "happywan"]) {
    assert.deepEqual(make("video", model, "x", { first_frame_image: A, last_frame_image: B, resolution: "480p" }), { model, prompt: "x", resolution: "480p", images: [A, B] });
    assert.deepEqual(make("video", model, "x", { image_urls: [A], audio_urls: [B] }), { model, prompt: "x", reference_images: [A], reference_audios: [B] });
    assert.throws(() => make("video", model, "x", { first_frame_image: A, image_urls: [B] }), /not both/);
    assert.throws(() => make("video", model, "x", { last_frame_image: A }), /requires first_frame_image/);
    assert.throws(() => make("video", model, "x", { audio_urls: [B] }), /reference audio/);
  }
  assert.throws(() => make("video", "happywan", "x", { task_type: "edit", video_urls: [clip], duration: 8 }), /length/);
  assert.throws(() => make("video", "happywan", "x", { aspect_ratio: "adaptive" }), /adaptive/);
});

test("Kling 4.5 Preview: 480p is a draft, and a draft becomes a 1080p final", () => {
  const model = "kling-v4.5-preview";
  assert.deepEqual(make("video", model, "x", { resolution: "480p" }), { model, prompt: "x", resolution: "480p", draft: true });
  assert.deepEqual(make("video", model, "x", {}), { model, prompt: "x" });
  assert.deepEqual(make("video", model, "x", { task_id: "task_1" }), { model, draft_task_id: "task_1" });
  assert.throws(() => make("video", model, "x", { task_id: "task_1", duration: 8 }), /only task_id/);
});

test("prices of eight seconds, as in the public list", () => {
  const eight = (model, resolution, more) => prices.usdOf({ provider: "beatapi", kind: "video", model, options: Object.assign({ duration: 8, resolution }, more) });
  assert.equal(eight("happywan", "480p"), 0.2824);
  assert.equal(eight("happywan", "1080p"), 1.1296);
  assert.equal(eight("seedance-2.6-flash", "720p"), 0.653112);
  assert.equal(eight("kling-v4.5-preview", "480p"), 0.392);
  assert.equal(eight("kling-v4.5-preview", "1080p"), 1.2608);
  assert.equal(eight("happywan", "480p", { video_urls: [clip] }), null);
  assert.equal(prices.usdOf({ provider: "beatapi", kind: "image", model: "muse-image-2", options: {} }), 0.008);
});

test("the Studio shows the choices that matter", () => {
  assert.deepEqual(contracts.controlsFor(catalog.catalogEntry("beatapi", "image", "mj-v9")).map((c) => c.key), ["aspect_ratio", "quality"]);
  assert.match(sref.styleVersionWarning({ provider: "beatapi", model: "mj-v9" }, "x --sref 1 --sv 6", {}), /--sv 6/);
  assert.equal(sref.styleVersionWarning({ provider: "beatapi", model: "mj-v9" }, "x --sref 1", {}), "");
});

const answering = (json) => {
  const calls = [];
  return { calls, http: { FetchAsync: async (req) => (calls.push(req), { ok: true, status: 200, text: JSON.stringify(json) }) } };
};

test("a finished task gives its four images in order and what it cost in dollars", async () => {
  const urls = [1, 2, 3, 4].map((n) => `https://cdn.example.com/${n}.png`);
  const fake = answering({ data: { id: "task_1", status: "succeeded", output: { url: urls[0], r2_url: urls[0], media: urls.map((url) => ({ type: "image", url })), data: { kind: "grid" } }, usage: { credits_settled: 0.085, credits_reserved: 0.085 } } });
  const got = await generate.jobStatus({ provider: "beatapi", kind: "image", model: "mj-v9", jobId: "task_1" }, KEY, { http: fake.http });
  assert.equal(got.status, "completed");
  assert.deepEqual(got.artifacts, urls);
  assert.equal(got.credits, 0.085);
  assert.equal(fake.calls[0].headers["User-Agent"], "nyx-media");
  assert.equal(fake.calls[0].headers.Authorization, "Bearer " + KEY);
});

test("a failed task says why, in the provider's words", async () => {
  const fake = answering({ data: { id: "task_1", status: "failed", output: null, error: { code: "content_policy", message: "The prompt was blocked." }, usage: { credits_charged: 0, credits_refunded: 0.085 } } });
  const got = await generate.jobStatus({ provider: "beatapi", kind: "image", model: "mj-v9", jobId: "task_1" }, KEY, { http: fake.http });
  assert.equal(got.status, "failed");
  assert.match(got.note, /The prompt was blocked\. \(content_policy\); it was refunded/);
});

test("a V9 image can be varied, a 4K one cannot", () => {
  const job = { provider: "beatapi", kind: "image", model: "mj-v9", state: "completed", jobId: "task_1", artifacts: [A, B, A, B], files: [], prompt: "a fox", retryRequest: { prompt: "a fox", options: { quality: "hd" } } };
  const list = followups.list(job, 1);
  assert.deepEqual(list.map((x) => x.id), ["vary"]);
  assert.equal(list[0].usd, 0.085);
  const found = followups.find(job, 1, "vary");
  const request = found.request || found;
  assert.deepEqual(request.options, { task_id: "task_1", action: "variation", index: 2 });
  assert.doesNotThrow(() => providers.buildRequest(Object.assign({}, request)));
  assert.equal(followups.list(Object.assign({}, job, { retryRequest: { options: { quality: "4k" } } }), 0).length, 0);
  assert.equal(beat.isMidjourney("mj-v9"), true);
});
