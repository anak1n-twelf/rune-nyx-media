"use strict";

// Node-only checks for lib/providers.js: no npm install, no network, no real key.
// Run with: node test/build-request.test.js

const assert = require("assert");
const { buildRequest } = require("../lib/providers");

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

function build(provider, kind, model, prompt, options) {
  return buildRequest({ provider, kind, model, prompt, options });
}

console.log("build-request: lib/providers.js\n");

test("reapi image: gpt-image shape with n:1 and the task poll", () => {
  const r = build("reapi", "image", "gpt-image-2.4", "a lighthouse at dusk", {
    size: "1536x1024",
    quality: "high",
    output_format: "png",
  });
  assert.strictEqual(r.method, "POST");
  assert.strictEqual(r.url, "https://reapi.ai/api/v1/images/generations");
  assert.strictEqual(r.headers.Authorization, "Bearer <redacted>");
  assert.deepStrictEqual(r.body, {
    model: "gpt-image-2.4",
    prompt: "a lighthouse at dusk",
    size: "1536x1024",
    quality: "high",
    output_format: "png",
    n: 1,
  });
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://reapi.ai/api/v1/tasks/{id}" });
});

test("reapi image: the catalog prefix is dropped and the vendor name is what body.model carries", () => {
  const prefixed = build("reapi", "image", "reapi-gpt-image-2.6-flare", "a comet over a bay", { quality: "high" });
  assert.strictEqual(prefixed.body.model, "gpt-image-2.6-flare");
  assert.strictEqual(prefixed.model, "gpt-image-2.6-flare");
  // The bare vendor name is accepted unchanged, and the two bodies are the same request.
  const bare = build("reapi", "image", "gpt-image-2.6-flare", "a comet over a bay", { quality: "high" });
  assert.strictEqual(bare.body.model, "gpt-image-2.6-flare");
  assert.deepStrictEqual(prefixed.body, bare.body);
  assert.strictEqual(prefixed.url, bare.url);
  // Editing: reference images and a mask travel as public HTTPS URLs on the same generations endpoint.
  const edit = build("reapi", "image", "gpt-image-2.6-flare", "make the apple blue", {
    image_urls: ["https://file.deepytb.com/media/a.png"],
    mask_url: "https://file.deepytb.com/media/mask.png",
  });
  assert.deepStrictEqual(edit.body.image_urls, ["https://file.deepytb.com/media/a.png"]);
  assert.strictEqual(edit.body.mask_url, "https://file.deepytb.com/media/mask.png");
  assert.strictEqual(edit.url, bare.url);
  assert.throws(() => build("reapi", "image", "gpt-image-2.6-flare", "x", { mask_url: "https://a.com/m.png" }), /needs image_urls/);
  assert.throws(() => build("reapi", "image", "gpt-image-2.6-flare", "x", { image_urls: ["data:image/png;base64,AAAA"] }), /only public HTTPS/);
  assert.throws(
    () => build("reapi", "image", "gpt-image-2.6-flare", "x", { image_urls: Array(17).fill("https://a.com/x.png") }),
    /1 to 16/,
  );
  // The prefix on its own is no model, and an unknown one is still refused before a request exists.
  assert.throws(() => build("reapi", "image", "reapi-unknown", "x"), /unsupported reapi image model/);
  assert.throws(() => build("reapi", "image", "reapi-", "x"), /non-empty string/);
  // The prefixed form of a video and a music model resolves to the same vendor name.
  assert.strictEqual(
    build("reapi", "video", "reapi-kling-3-0", "a lantern").body.model,
    "kling-3-0",
  );
  assert.strictEqual(build("reapi", "music", "reapi-suno-sounds", "rain", { version: "V6" }).body.model, "suno-sounds");
});

test("reapi midjourney: aspect_ratio travels as size", () => {
  const r = build("reapi", "image", "midjourney", "a paper boat on a lake", {
    aspect_ratio: "16:9",
    version: "7",
    speed: "relax",
    stylize: 250,
  });
  assert.strictEqual(r.body.size, "16:9");
  assert.strictEqual(r.body.aspect_ratio, undefined);
  assert.strictEqual(r.body.version, "7");
  assert.strictEqual(r.body.speed, "relax");
  assert.strictEqual(r.body.stylize, 250);
});

test("reapi midjourney: niji needs version 6, 6.1 or 7", () => {
  const r = build("reapi", "image", "midjourney", "a fox in snow", { version: "7", niji: true });
  assert.strictEqual(r.body.niji, true);
  assert.throws(() => build("reapi", "image", "midjourney", "a fox in snow", { version: "8.1", niji: true }), /niji/);
  assert.throws(() => build("reapi", "image", "midjourney", "a fox in snow", { niji: true }), /explicit version/);
});

test("reapi midjourney: hd needs version 8.1 or 8.2", () => {
  assert.throws(() => build("reapi", "image", "midjourney", "a bridge", { version: "7", hd: true }), /hd/);
  const r = build("reapi", "image", "midjourney", "a bridge", { version: "8.1", hd: true });
  assert.strictEqual(r.body.hd, true);
});

test("reapi nano-banana-2.1: aspect_ratio and resolution, not size", () => {
  const r = build("reapi", "image", "nano-banana-2.1", "a glass tower", {
    aspect_ratio: "9:16",
    resolution: "2k",
  });
  assert.strictEqual(r.body.aspect_ratio, "9:16");
  assert.strictEqual(r.body.resolution, "2k");
  assert.strictEqual(r.body.size, undefined);
  assert.throws(() => build("reapi", "image", "nano-banana-2.1", "x", { size: "1024x1024" }), /unknown option "size"/);
  assert.throws(() => build("reapi", "image", "nano-banana-2.1", "x", { image_urls: ["data:image/png;base64,AA"] }), /HTTPS/);
});

test("reapi nano-banana-3: wire id, tiers and options, not size", () => {
  const r = build("reapi", "image", "nano-banana-3", "a glass tower", {
    aspect_ratio: "4:3",
    resolution: "8k",
    task: "generate",
    background: "transparent",
    output_format: "png",
    thinking_level: "high",
    google_image_search: true,
  });
  assert.strictEqual(r.body.model, "nano-banana-3");
  assert.strictEqual(r.body.aspect_ratio, "4:3");
  assert.strictEqual(r.body.resolution, "8k");
  assert.strictEqual(r.body.task, "generate");
  assert.strictEqual(r.body.background, "transparent");
  assert.strictEqual(r.body.output_format, "png");
  assert.strictEqual(r.body.thinking_level, "high");
  assert.strictEqual(r.body.google_image_search, true);
  assert.strictEqual(r.body.size, undefined);
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://reapi.ai/api/v1/tasks/{id}" });
  const alias = build("reapi", "image", "gemini-nano-banana-3", "x");
  assert.strictEqual(alias.body.model, "nano-banana-3");
  const official = build("reapi", "image", "nano-banana-3-official", "x");
  assert.strictEqual(official.body.model, "nano-banana-3-official");
  assert.throws(() => build("reapi", "image", "nano-banana-3", "x", { size: "1024x1024" }), /unknown option "size"/);
  assert.throws(() => build("reapi", "image", "nano-banana-3", "x", { resolution: "16k" }), /resolution/);
  assert.throws(() => build("reapi", "image", "nano-banana-3", "x", { aspect_ratio: "7:5" }), /aspect_ratio/);
  assert.throws(() => build("reapi", "image", "nano-banana-3", "x", { image_urls: ["data:image/png;base64,AA"] }), /HTTPS/);
});

test("cometapi nano banana 3: aspect_ratio and resolution passthrough, no poll", () => {
  const r = build("cometapi", "image", "gemini-nano-banana-3", "a glass tower", {
    aspect_ratio: "16:9",
    resolution: "2K",
    output_format: "png",
  });
  assert.deepStrictEqual(r.body, {
    model: "gemini-nano-banana-3",
    prompt: "a glass tower",
    aspect_ratio: "16:9",
    resolution: "2K",
    output_format: "png",
  });
  assert.strictEqual(r.poll, null);
  const alias = build("cometapi", "image", "nano-banana-3", "x");
  assert.strictEqual(alias.body.model, "gemini-nano-banana-3");
  assert.throws(() => build("cometapi", "image", "gemini-nano-banana-3", "x", { quality: "high" }), /unknown option "quality"/);
});

test("reapi video: seedance fields", () => {
  const r = build("reapi", "video", "doubao-seedance-2.5-face", "waves at night", {
    size: "16:9",
    resolution: "720p",
    duration: 5,
    generate_audio: false,
    output_format: "mp4",
  });
  assert.strictEqual(r.url, "https://reapi.ai/api/v1/videos/generations");
  assert.deepStrictEqual(r.body, {
    model: "doubao-seedance-2.5-face",
    prompt: "waves at night",
    size: "16:9",
    resolution: "720p",
    duration: 5,
    generate_audio: false,
    output_format: "mp4",
  });
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://reapi.ai/api/v1/tasks/{id}" });
});

test("reapi video: seedance-2-6 and 2-6-flash build the verified fields and reject out-of-range values", () => {
  const image = "https://example.com/reference.png";
  const full = build("reapi", "video", "reapi-seedance-2-6", "waves at dawn", {
    duration: 30,
    resolution: "4k",
    size: "21:9",
    generate_audio: false,
    image_urls: [image],
    video_urls: [image],
    audio_urls: [image],
    omni_reference_task_type: "extend",
  });
  assert.strictEqual(full.method, "POST");
  assert.strictEqual(full.url, "https://reapi.ai/api/v1/videos/generations");
  assert.deepStrictEqual(full.body, {
    model: "seedance-2-6",
    prompt: "waves at dawn",
    duration: 30,
    resolution: "4k",
    size: "21:9",
    generate_audio: false,
    image_urls: [image],
    video_urls: [image],
    audio_urls: [image],
    omni_reference_task_type: "extend",
  });
  assert.deepStrictEqual(full.poll, { method: "GET", url: "https://reapi.ai/api/v1/tasks/{id}" });

  const flash = build("reapi", "video", "seedance-2-6-flash", "a fox in snow", {
    duration: 5,
    resolution: "1080p",
    size: "adaptive",
    generate_audio: true,
    image_urls: Array(10).fill(image),
    video_urls: Array(5).fill(image),
    audio_urls: Array(5).fill(image),
    omni_reference_task_type: "reference",
  });
  assert.strictEqual(flash.body.model, "seedance-2-6-flash");
  assert.strictEqual(flash.body.resolution, "1080p");
  assert.strictEqual(flash.body.image_urls.length, 10);
  assert.strictEqual(flash.body.video_urls.length, 5);
  assert.strictEqual(flash.body.audio_urls.length, 5);

  assert.throws(() => build("reapi", "video", "seedance-2-6-flash", "x", { resolution: "4k" }), /must be one of/);
  assert.throws(() => build("reapi", "video", "seedance-2-6", "x", { resolution: "480p" }), /must be one of/);
  assert.throws(() => build("reapi", "video", "seedance-2-6", "x", { duration: 3 }), /from 4 to 30/);
  assert.throws(() => build("reapi", "video", "seedance-2-6", "x", { size: "2:1" }), /must be one of/);
  assert.throws(
    () => build("reapi", "video", "seedance-2-6", "x", { image_urls: Array(31).fill(image) }),
    /1 to 30/,
  );
  assert.throws(
    () => build("reapi", "video", "seedance-2-6", "x", { video_urls: Array(11).fill(image) }),
    /1 to 10/,
  );
  assert.throws(
    () => build("reapi", "video", "seedance-2-6-flash", "x", { image_urls: Array(11).fill(image) }),
    /1 to 10/,
  );
  assert.throws(
    () => build("reapi", "video", "seedance-2-6-flash", "x", { video_urls: Array(6).fill(image) }),
    /1 to 5/,
  );
  assert.throws(
    () => build("reapi", "video", "seedance-2-6", "x", { omni_reference_task_type: "upscale" }),
    /must be one of/,
  );
  assert.throws(() => build("reapi", "video", "seedance-2-6", "x", { output_format: "mp4" }), /unknown option/);
});

test("reapi video: muse-video-2 builds its fields and muse-video is refused", () => {
  const full = build("reapi", "video", "reapi-muse-video-2", "a paper boat", {
    duration: 10,
    resolution: "auto",
    aspect_ratio: "3:2",
    image_urls: ["https://example.com/reference.png"],
    generation_type: "r2v",
    audio: false,
  });
  assert.strictEqual(full.url, "https://reapi.ai/api/v1/videos/generations");
  assert.deepStrictEqual(full.body, {
    model: "muse-video-2",
    prompt: "a paper boat",
    duration: 10,
    resolution: "auto",
    aspect_ratio: "3:2",
    image_urls: ["https://example.com/reference.png"],
    generation_type: "r2v",
    audio: false,
  });
  assert.deepStrictEqual(full.poll, { method: "GET", url: "https://reapi.ai/api/v1/tasks/{id}" });

  assert.throws(() => build("reapi", "video", "muse-video-2", "x", { resolution: "1080p" }), /must be one of/);
  assert.throws(() => build("reapi", "video", "muse-video-2", "x", { duration: 31 }), /from 4 to 30/);
  assert.throws(() => build("reapi", "video", "muse-video-2", "x", { aspect_ratio: "5:4" }), /must be one of/);
  assert.throws(
    () => build("reapi", "video", "muse-video-2", "x", { image_urls: Array(11).fill("https://example.com/a.png") }),
    /1 to 10/,
  );
  assert.throws(() => build("reapi", "video", "muse-video-2", "x", { generation_type: "extend" }), /must be one of/);
  assert.throws(() => build("reapi", "video", "muse-video-2", "x", { audio: "yes" }), /must be a boolean/);
  assert.throws(() => build("reapi", "video", "muse-video", "x"), /unsupported reapi video model/);
  assert.throws(() => build("reapi", "video", "muse-video-2", "   "), /prompt/);
});

test("reapi video: veo3.1-fast is silent, audio only on the -official channels", () => {
  assert.throws(() => build("reapi", "video", "veo3.1-fast", "a kite", { generate_audio: true }), /silent/);
  const r = build("reapi", "video", "veo3.1-fast-official", "a kite", { aspect_ratio: "9:16", generate_audio: false });
  assert.strictEqual(r.body.generate_audio, false);
  assert.strictEqual(r.body.aspect_ratio, "9:16");
});

test("cometapi image: gpt-image-2 shape, no n and no response_format", () => {
  const r = build("cometapi", "image", "gpt-image-2", "a red kite", {
    size: "1024x1536",
    quality: "medium",
    background: "auto",
  });
  assert.strictEqual(r.url, "https://api.cometapi.com/v1/images/generations");
  assert.deepStrictEqual(r.body, {
    model: "gpt-image-2",
    prompt: "a red kite",
    size: "1024x1536",
    quality: "medium",
    background: "auto",
  });
  assert.strictEqual(r.poll, null);
});

test("cometapi image: gpt-image-2.6 refuses size", () => {
  assert.throws(() => build("cometapi", "image", "gpt-image-2.6-fast", "x", { size: "1024x1024" }), /takes no size/);
  const r = build("cometapi", "image", "gpt-image-2.6-fast", "x", { quality: "high" });
  assert.strictEqual(r.body.size, undefined);
});

test("cometapi image: seedream is async with its own poll", () => {
  const r = build("cometapi", "image", "seedream-5-0-pro-260628", "a fern", {
    size: "2K",
    output_format: "png",
    watermark: false,
  });
  assert.deepStrictEqual(r.body, {
    model: "seedream-5-0-pro-260628",
    prompt: "a fern",
    async: true,
    response_format: "url",
    size: "2K",
    output_format: "png",
    watermark: false,
  });
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://api.cometapi.com/v1/images/generations/{id}" });
});

test("cometapi image: flux lives off the /v1 root", () => {
  const r = build("cometapi", "image", "flux-1.1-pro", "a fern");
  assert.strictEqual(r.url, "https://api.cometapi.com/flux/v1/flux-1.1-pro");
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://api.cometapi.com/flux/v1/get_result?id={id}" });
});

test("cometapi video: seedance-2-5 is multipart with pixels", () => {
  const r = build("cometapi", "video", "seedance-2-5", "a train in rain", { seconds: 5, size: "1280x720" });
  assert.strictEqual(r.url, "https://api.cometapi.com/v1/videos");
  const boundary = /^multipart\/form-data; boundary=(nyx-media-[a-z0-9]+)$/.exec(r.headers["Content-Type"]);
  assert.ok(boundary, r.headers["Content-Type"]);
  assert.strictEqual(typeof r.body, "string");
  assert.ok(r.body.startsWith("--" + boundary[1] + "\r\n"), "body uses the declared boundary");
  assert.ok(r.body.endsWith("--" + boundary[1] + "--\r\n"), "body closes the declared boundary");
  assert.ok(r.body.includes('name="model"'));
  assert.ok(r.body.includes("\r\n\r\nseedance-2-5\r\n"));
  assert.ok(r.body.includes('name="seconds"\r\n\r\n5\r\n'));
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://api.cometapi.com/v1/videos/{id}" });
  const again = build("cometapi", "video", "seedance-2-5", "a train in rain", { seconds: 5, size: "1280x720" });
  assert.notStrictEqual(again.headers["Content-Type"], r.headers["Content-Type"], "a fresh boundary per request");
});

test("cometapi video: a prompt cannot close its multipart part and add a field", () => {
  const injected = 'a cat\r\n--nyx-media-preview-boundary\r\nContent-Disposition: form-data; name="seconds"\r\n\r\n30\r\n--nyx-media-preview-boundary--';
  const r = build("cometapi", "video", "seedance-2-5", injected, { seconds: 4 });
  const boundary = /boundary=(nyx-media-[a-z0-9]+)$/.exec(r.headers["Content-Type"])[1];
  assert.ok(!injected.includes(boundary), "the boundary never appears in a field value");
  const fields = r.body.split("--" + boundary + "\r\n").slice(1);
  assert.strictEqual(fields.length, 3, "only the three real fields use the boundary");
  const seconds = fields.find((part) => part.startsWith('Content-Disposition: form-data; name="seconds"\r\n'));
  assert.ok(seconds && seconds.includes("\r\n\r\n4\r\n--" + boundary + "--\r\n"), "seconds is still 4, not the injected 30");
});

test("cometapi video: veo size is an aspect ratio, seconds are 4, 6 or 8", () => {
  const r = build("cometapi", "video", "veo3.1-fast", "a canal", { seconds: 6, size: "16:9" });
  assert.ok(r.body.includes('name="size"\r\n\r\n16:9\r\n'));
  assert.throws(() => build("cometapi", "video", "veo3.1-fast", "x", { seconds: 5 }), /one of 4, 6, 8/);
  assert.throws(() => build("cometapi", "video", "veo3.1-fast", "x", { size: "1280x720" }), /one of 16:9, 9:16/);
});

test("cometapi video: seedance-2.6 is multipart and the dash alias normalizes", () => {
  const r = build("cometapi", "video", "seedance-2.6", "a lantern in snow", { seconds: 8, size: "1920x1080" });
  assert.strictEqual(r.url, "https://api.cometapi.com/v1/videos");
  assert.strictEqual(r.model, "seedance-2.6");
  const boundary = /^multipart\/form-data; boundary=(nyx-media-[a-z0-9]+)$/.exec(r.headers["Content-Type"]);
  assert.ok(boundary, r.headers["Content-Type"]);
  assert.ok(r.body.startsWith("--" + boundary[1] + "\r\n"));
  assert.ok(r.body.includes("\r\n\r\nseedance-2.6\r\n"));
  assert.ok(r.body.includes('name="seconds"\r\n\r\n8\r\n'));
  assert.ok(r.body.includes('name="size"\r\n\r\n1920x1080\r\n'));
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://api.cometapi.com/v1/videos/{id}" });
  const alias = build("cometapi", "video", "seedance-2-6", "a lantern in snow", { seconds: 5 });
  assert.strictEqual(alias.model, "seedance-2.6");
  assert.ok(alias.body.includes("\r\n\r\nseedance-2.6\r\n"));
  assert.throws(() => build("cometapi", "video", "seedance-2-6", "x", { seconds: 31 }), /4 to 30/);
  assert.throws(() => build("cometapi", "video", "seedance-2-6", "x", { audio: false }), /audio cannot be switched off/);
});

test("cometapi video: audio cannot be switched off", () => {
  assert.throws(() => build("cometapi", "video", "seedance-2-5", "x", { audio: false }), /audio cannot be switched off/);
});

test("cometapi video kling: duration and sound are text", () => {
  const r = build("cometapi", "video", "kling-v3", "a lantern", {
    aspect_ratio: "16:9",
    duration: 5,
    mode: "std",
    sound: false,
  });
  assert.strictEqual(r.url, "https://api.cometapi.com/kling/v1/videos/text2video");
  assert.deepStrictEqual(r.body, {
    model_name: "kling-v3",
    prompt: "a lantern",
    aspect_ratio: "16:9",
    duration: "5",
    mode: "std",
    sound: "off",
  });
  assert.deepStrictEqual(r.poll, {
    method: "GET",
    url: "https://api.cometapi.com/kling/v1/videos/text2video/{id}",
  });
});

test("reapi video kling-4-5-preview: draft 480p default, frames and the t2v-only aspect ratio", () => {
  const r = build("reapi", "video", "reapi-kling-4-5-preview", "a lantern drifts by", {});
  assert.strictEqual(r.method, "POST");
  assert.strictEqual(r.url, "https://reapi.ai/api/v1/videos/generations");
  // The provider's own default is 1080p, so the draft default travels explicitly.
  assert.deepStrictEqual(r.body, {
    model: "kling-4-5-preview",
    prompt: "a lantern drifts by",
    resolution: "480p",
  });
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://reapi.ai/api/v1/tasks/{id}" });

  const full = build("reapi", "video", "kling-4-5-preview", "x", {
    resolution: "1080p",
    duration: 10,
    aspect_ratio: "9:16",
  });
  assert.strictEqual(full.body.resolution, "1080p");
  assert.strictEqual(full.body.duration, 10);
  assert.strictEqual(full.body.aspect_ratio, "9:16");

  const frames = build("reapi", "video", "kling-4-5-preview", "x", {
    first_frame_image: "https://example.com/a.png",
    last_frame_image: "https://example.com/b.png",
  });
  assert.strictEqual(frames.body.first_frame_image, "https://example.com/a.png");
  assert.strictEqual(frames.body.last_frame_image, "https://example.com/b.png");
  assert.ok(!("aspect_ratio" in frames.body));

  // The provider refuses aspect_ratio with any image input, and the frame options are exclusive.
  assert.throws(
    () => build("reapi", "video", "kling-4-5-preview", "x", { aspect_ratio: "16:9", image_urls: ["https://example.com/a.png"] }),
    /text-to-video only/,
  );
  assert.throws(
    () => build("reapi", "video", "kling-4-5-preview", "x", { image_urls: ["https://example.com/a.png"], first_frame_image: "https://example.com/a.png" }),
    /mutually exclusive/,
  );
  assert.throws(
    () => build("reapi", "video", "kling-4-5-preview", "x", { last_frame_image: "https://example.com/b.png" }),
    /needs first_frame_image/,
  );
  assert.throws(() => build("reapi", "video", "kling-4-5-preview", "x", { resolution: "720p" }), /must be one of/);
  assert.throws(() => build("reapi", "video", "kling-4-5-preview", "x", { duration: 46 }), /from 3 to 45/);
  assert.throws(
    () => build("reapi", "video", "kling-4-5-preview", "x", { image_urls: ["https://example.com/a.png", "https://example.com/b.png", "https://example.com/c.png"] }),
    /1 to 2/,
  );
});

test("cometapi video kling-4.5: model-routes with the id in the path and a 480p draft default", () => {
  const r = build("cometapi", "video", "kling-4.5", "a paper boat", {});
  assert.strictEqual(r.url, "https://api.cometapi.com/text-to-video/kling-4.5");
  assert.deepStrictEqual(r.body, { prompt: "a paper boat", settings: { resolution: "480p" } });
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://api.cometapi.com/tasks?task_ids={id}" });

  // kling-4-5 is an accepted alias; the wire id in the path is always the dotted form.
  const alias = build("cometapi", "video", "kling-4-5", "x", { resolution: "1080p", duration: 8, aspect_ratio: "21:9" });
  assert.strictEqual(alias.url, "https://api.cometapi.com/text-to-video/kling-4.5");
  assert.deepStrictEqual(alias.body.settings, { resolution: "1080p", duration: 8, aspect_ratio: "21:9" });
  assert.ok(!("model_name" in alias.body) && !("model" in alias.body));

  const i2v = build("cometapi", "video", "kling-4.5", "zoom in", { image: "https://example.com/a.png" });
  assert.strictEqual(i2v.url, "https://api.cometapi.com/image-to-video/kling-4.5");
  assert.deepStrictEqual(i2v.body.contents, [
    { type: "prompt", text: "zoom in" },
    { type: "first_frame", url: "https://example.com/a.png" },
  ]);
  assert.deepStrictEqual(i2v.body.settings, { resolution: "480p" });

  assert.throws(
    () => build("cometapi", "video", "kling-4.5", "x", { image: "https://example.com/a.png", aspect_ratio: "16:9" }),
    /text-to-video only/,
  );
  assert.throws(() => build("cometapi", "video", "kling-4.5", "x", { resolution: "4k" }), /must be one of/);
  // Other 4.x ids are refused before any request, and never fall through to the legacy route.
  assert.throws(() => build("cometapi", "video", "kling-4.0", "x"), /only kling-4.5 is wired/);
  assert.throws(() => build("cometapi", "video", "kling-4-0-flash", "x"), /only kling-4.5 is wired/);
});

test("openai image: b64_json family, no response_format, no poll", () => {
  const r = build("openai", "image", "gpt-image-2", "a quiet street", { size: "1024x1024", quality: "medium" });
  assert.strictEqual(r.url, "https://api.openai.com/v1/images/generations");
  assert.deepStrictEqual(r.body, {
    model: "gpt-image-2",
    prompt: "a quiet street",
    size: "1024x1024",
    quality: "medium",
  });
  assert.strictEqual(r.body.response_format, undefined);
  assert.strictEqual(r.poll, null);
  assert.throws(() => build("openai", "image", "gpt-image-1", "x"), /closed/);
});

test("errors: unknown provider, kind, model, option and a missing prompt", () => {
  assert.throws(() => build("dalle", "image", "x", "x"), /unknown provider/);
  assert.throws(() => build("reapi", "audio", "x", "x"), /unknown kind/);
  assert.throws(() => build("reapi", "video", "sora-9", "x"), /unsupported reapi video model/);
  assert.throws(() => build("cometapi", "video", "kling-v9", "x", { image: "https://example.com/a.png" }), /image2video/);
  assert.throws(() => build("reapi", "image", "gpt-image-2.4", "x", { n: 4 }), /unknown option "n"/);
  assert.throws(() => build("reapi", "image", "gpt-image-2.4", "   "), /prompt/);
  assert.throws(() => build("openai", "video", "sora", "x"), /images only/);
});

test("references: only public HTTPS hosts pass, private or credentialed hosts are refused", () => {
  const bad = [
    "https://localhost/x.png",
    "https://127.0.0.1/x.png",
    "https://192.168.1.9/x.png",
    "https://10.0.0.5/x.png",
    "https://172.16.0.9/x.png",
    "https://user:pass@cdn.example.com/x.png",
    "https://[::1]/x.png",
    "https://[fe80::1]/x.png",
    "https://nas.local/x.png",
    "https://printer/x.png",
    "http://cdn.example.com/x.png",
    "https://cdn.example.com/x .png",
  ];
  for (const url of bad) {
    assert.throws(
      () => build("reapi", "image", "gpt-image-2.6-flare", "x", { image_urls: [url] }),
      /only public HTTPS/,
      url,
    );
  }
  for (const url of ["https://cdn.example.com/x.png", "https://93.184.216.34/x.png", "https://file.deepytb.com/a/b.png?q=1"]) {
    assert.doesNotThrow(() => build("reapi", "image", "gpt-image-2.6-flare", "x", { image_urls: [url] }), url);
  }
});

test("redaction: no builder result carries a key, only the placeholder", () => {
  const results = [
    build("reapi", "image", "nano-banana-2.1", "x"),
    build("cometapi", "image", "seedream-5-0-pro-260628", "x"),
    build("openai", "image", "gpt-image-2", "x"),
  ];
  for (const r of results) {
    assert.strictEqual(r.headers.Authorization, "Bearer <redacted>");
    assert.ok(!JSON.stringify(r).includes("TEST-SECRET-123"));
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exitCode = 1;
}
