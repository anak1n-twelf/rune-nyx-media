"use strict";

// Node-only checks for the OpenCode provider: lib/opencode.js, catalog.setOpenCodeModels, providers.buildRequest,
// lib/generate.js, lib/check.js and lib/balance.js. No network: the host Server service is a fake that records
// every call. Run with: node test/opencode.test.js

const assert = require("assert");

const opencode = require("../lib/opencode");
const catalog = require("../lib/catalog");
const providers = require("../lib/providers");
const generate = require("../lib/generate");
const check = require("../lib/check");
const balance = require("../lib/balance");
const defaults = require("../lib/defaults");

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (err) {
    failed += 1;
    console.log("FAIL " + name + "\n     " + String(err && err.stack ? err.stack : err));
  }
}

const IMAGE_MODELS = [
  {
    id: "gpt-image-2.5-sunburst",
    providerID: "opencode",
    name: "GPT Image 2.5 Sunburst",
    type: "image",
    enabled: true,
    status: "available",
    capabilities: { input: ["text", "image/png"], output: ["image/png"] },
    variants: [{ id: "default" }],
  },
  {
    id: "text-only-image",
    providerID: "opencode",
    name: "Text only",
    type: "image",
    enabled: true,
    capabilities: { input: ["text"], output: ["image/png"] },
  },
  {
    id: "disabled-image",
    providerID: "opencode",
    name: "Off",
    type: "image",
    enabled: false,
    capabilities: { input: ["text"], output: ["image/png"] },
  },
];

const VIDEO_MODELS = [
  {
    id: "veo-3.1",
    providerID: "opencode",
    name: "Veo 3.1",
    type: "video",
    enabled: true,
    capabilities: { input: ["text", "image/png"], output: ["video/mp4"] },
    variants: [{ id: "fast" }],
  },
  {
    id: "gemini-omni-1.2-flash",
    providerID: "google",
    name: "Gemini Omni",
    type: "video",
    enabled: true,
    capabilities: { input: ["text", "image/jpeg"], output: ["video/mp4"] },
  },
  { id: "speech-1", providerID: "opencode", name: "Speech", type: "speech", enabled: true, capabilities: {} },
  { id: "no-slash-bad", providerID: "open/router", name: "Bad", type: "video", enabled: true, capabilities: {} },
];

// A fake Server service: records every RequestAsync call and answers from the given handler.
function fakeServer(handler) {
  const calls = [];
  const server = {
    calls: calls,
    RequestAsync: async (method, path, body, options) => {
      calls.push({ method: method, path: path, body: body, options: options });
      return handler(method, path, body, options, calls.length);
    },
  };
  return server;
}

function listHandler(extra) {
  return (method, path) => {
    if (method !== "GET" || !path.startsWith("/api/model?types=")) {
      return { ok: false, status: 404, text: "no route" };
    }
    if (typeof extra === "function") {
      const custom = extra(method, path);
      if (custom) return custom;
    }
    if (path === "/api/model?types=image") {
      return { ok: true, status: 200, json: { data: IMAGE_MODELS } };
    }
    if (path === "/api/model?types=video") {
      return { ok: true, status: 200, json: { data: VIDEO_MODELS } };
    }
    return { ok: true, status: 200, json: { data: [] } };
  };
}

(async () => {
  console.log("opencode: lib/opencode.js against a fake Server service\n");

  await test("parseModelId: first slash splits provider from model, the rest stays in the model id", () => {
    assert.deepStrictEqual(opencode.parseModelId("opencode/veo-3.1"), {
      providerID: "opencode",
      modelID: "veo-3.1",
    });
    assert.deepStrictEqual(opencode.parseModelId("openrouter/google/gemini-3-pro-image-preview"), {
      providerID: "openrouter",
      modelID: "google/gemini-3-pro-image-preview",
    });
    assert.deepStrictEqual(opencode.parseModelId("  google/gemini-omni-1.2-flash  "), {
      providerID: "google",
      modelID: "gemini-omni-1.2-flash",
    });
    assert.throws(() => opencode.parseModelId("no-slash"), /providerID\/modelID/);
    assert.throws(() => opencode.parseModelId("/veo"), /providerID\/modelID/);
    assert.throws(() => opencode.parseModelId("opencode/"), /providerID\/modelID/);
    assert.throws(() => opencode.parseModelId("opencode/../x"), /providerID\/modelID/);
    assert.throws(() => opencode.parseModelId(""), /non-empty/);
  });

  await test("list: two free GETs, keeps enabled image and video models, drops disabled and speech, remembers them", async () => {
    const server = fakeServer(listHandler());
    const listed = await opencode.list(server);
    assert.strictEqual(listed.ok, true);
    assert.strictEqual(server.calls.length, 2, "one GET per type, never a POST");
    assert.strictEqual(server.calls[0].method, "GET");
    assert.strictEqual(server.calls[0].path, "/api/model?types=image");
    assert.strictEqual(server.calls[1].path, "/api/model?types=video");
    assert.strictEqual(server.calls[0].body, undefined);
    assert.ok(server.calls[0].options.timeout >= 1 && server.calls[0].options.timeout <= 300);
    const ids = listed.models.map((m) => m.providerID + "/" + m.id).sort();
    assert.deepStrictEqual(ids, [
      "google/gemini-omni-1.2-flash",
      "opencode/gpt-image-2.5-sunburst",
      "opencode/text-only-image",
      "opencode/veo-3.1",
    ]);
    assert.deepStrictEqual(opencode.models(), listed.models, "the last answer is remembered");
    assert.strictEqual(opencode.rememberError(), "");
    // refresh() asks again and replaces the remembered list.
    const again = await opencode.refresh(fakeServer(listHandler()));
    assert.strictEqual(again.ok, true);
    assert.strictEqual(again.models.length, 4);
  });

  await test("list: a missing route (404) is a clear message and keeps the last good answer", async () => {
    const server = fakeServer(() => ({ ok: false, status: 404, json: { error: { message: "not found" } }, text: "{}" }));
    const listed = await opencode.list(server);
    assert.strictEqual(listed.ok, false);
    assert.strictEqual(listed.status, 404);
    assert.ok(/no such route or model/.test(listed.error), listed.error);
    assert.strictEqual(listed.models.length, 4, "the remembered models stay");
  });

  await test("buildImageRequest: bodies, defaults and validation", () => {
    const built = opencode.buildImageRequest({
      model: "opencode/gpt-image-2.5-sunburst",
      prompt: "a lighthouse",
      options: { aspect_ratio: "16:9", resolution: "2k", image_urls: [{ data: "aGVsbG8=", mime: "image/png", name: "ref.png" }] },
    });
    assert.strictEqual(built.method, "POST");
    assert.strictEqual(built.path, "/api/experimental/generate/image");
    assert.deepStrictEqual(built.body, {
      model: { id: "gpt-image-2.5-sunburst", providerID: "opencode" },
      prompt: "a lighthouse",
      n: 1,
      aspect: "16:9",
      resolution: "2K",
      images: [{ data: "aGVsbG8=", mime: "image/png", name: "ref.png" }],
    });
    assert.throws(() => opencode.buildImageRequest({ model: "opencode/x", prompt: "  " }), /prompt/);
    assert.throws(
      () => opencode.buildImageRequest({ model: "opencode/x", prompt: "p", options: { duration: 5 } }),
      /unknown option "duration"/,
    );
    assert.throws(
      () => opencode.buildImageRequest({ model: "opencode/x", prompt: "p", options: { resolution: "8K" } }),
      /resolution must be one of/,
    );
    // A public HTTPS URL or local path is accepted for validation; init.js turns it into base64 before sending.
    assert.doesNotThrow(() =>
      opencode.buildImageRequest({ model: "opencode/x", prompt: "p", options: { image_urls: ["https://example.com/y.png"] } }),
    );
    assert.throws(
      () => opencode.buildImageRequest({ model: "opencode/x", prompt: "p", options: { image_urls: ["not-an-image"] } }),
      /data: base64/,
    );
  });

  await test("buildVideoRequest: first and last frame, references, aspect, resolution, duration, sound", () => {
    const img = { data: "aGVsbG8=", mime: "image/png" };
    const built = opencode.buildVideoRequest({
      model: "opencode/veo-3.1",
      prompt: "a paper boat",
      options: {
        aspect_ratio: "16:9",
        resolution: "720p",
        duration: 8,
        sound: false,
        first_frame_image: img,
        last_frame_image: { data: "d29ybGQ=", mime: "image/jpeg" },
        image_urls: [{ data: "cmVm", mime: "image/png", name: "r.png" }],
      },
    });
    assert.strictEqual(built.path, "/api/experimental/generate/video");
    assert.deepStrictEqual(built.body.model, { id: "veo-3.1", providerID: "opencode" });
    assert.strictEqual(built.body.prompt, "a paper boat");
    assert.strictEqual(built.body.aspect, "16:9");
    assert.strictEqual(built.body.resolution, "720p");
    assert.strictEqual(built.body.duration, 8);
    assert.strictEqual(built.body.sound, false);
    assert.deepStrictEqual(built.body.start, img);
    assert.deepStrictEqual(built.body.end, { data: "d29ybGQ=", mime: "image/jpeg" });
    assert.deepStrictEqual(built.body.references, [{ data: "cmVm", mime: "image/png", name: "r.png" }]);
    assert.throws(
      () => opencode.buildVideoRequest({ model: "opencode/veo-3.1", prompt: "p", options: { aspect_ratio: "tall" } }),
      /aspect_ratio must be a ratio/,
    );
    assert.throws(
      () => opencode.buildVideoRequest({ model: "opencode/veo-3.1", prompt: "p", options: { duration: 1.5 } }),
      /duration must be an integer/,
    );
    assert.throws(
      () => opencode.buildVideoRequest({ model: "opencode/veo-3.1", prompt: "p", options: { sound: "yes" } }),
      /sound must be a boolean/,
    );
  });

  await test("runImage: exactly one POST, returns the base64 images and extension", async () => {
    const server = fakeServer((method, path, body) => {
      assert.strictEqual(method, "POST");
      assert.strictEqual(path, "/api/experimental/generate/image");
      assert.strictEqual(body.prompt, "a lighthouse");
      return {
        ok: true,
        status: 200,
        json: { data: { images: [{ type: "image", data: "aGVsbG8=", mime: "image/png" }], cost: 0.04 } },
      };
    });
    const out = await opencode.runImage(
      server,
      {
        model: "opencode/gpt-image-2.5-sunburst",
        prompt: "a lighthouse",
        options: { aspect_ratio: "16:9" },
        confirmSpend: true,
      },
      { timeout: 300 },
    );
    assert.strictEqual(server.calls.length, 1, "one POST, no retry");
    assert.deepStrictEqual(server.calls[0].body, {
      model: { id: "gpt-image-2.5-sunburst", providerID: "opencode" },
      prompt: "a lighthouse",
      n: 1,
      aspect: "16:9",
    });
    assert.strictEqual(out.provider, "opencode");
    assert.strictEqual(out.status, "completed");
    assert.deepStrictEqual(out.b64Images, ["aGVsbG8="]);
    assert.strictEqual(out.ext, "png");
    assert.ok(server.calls[0].options.timeout <= 300 && server.calls[0].options.timeout >= 1);
  });

  await test("spend guard: confirmSpend must be the boolean true, and then no request exists", async () => {
    for (const bad of [undefined, false, "true", 1]) {
      const server = fakeServer(() => ({ ok: true, status: 200, json: { data: { images: [] } } }));
      await assert.rejects(
        () => opencode.runImage(server, { model: "opencode/x", prompt: "p", confirmSpend: bad }),
        /confirmSpend must be the boolean true/,
      );
      await assert.rejects(
        () => opencode.startVideo(server, { model: "opencode/veo-3.1", prompt: "p", confirmSpend: bad }),
        /confirmSpend must be the boolean true/,
      );
      assert.strictEqual(server.calls.length, 0);
    }
  });

  await test("errors: 401, 404 and 422 become short messages, one attempt, no retry", async () => {
    const cases = [
      [401, { error: { message: "no session" } }, /not signed in: connect it in OpenCode's Settings > Providers/],
      [404, { error: { message: "unknown model" } }, /this OpenCode has no such route or model/],
      [422, { data: { error: { message: "content policy" } } }, /refused by the provider: content policy/],
    ];
    for (const [status, json, pattern] of cases) {
      const server = fakeServer(() => ({ ok: false, status: status, json: json, text: JSON.stringify(json) }));
      await assert.rejects(
        () => opencode.runImage(server, { model: "opencode/x", prompt: "p", confirmSpend: true }),
        pattern,
      );
      assert.strictEqual(server.calls.length, 1, "HTTP " + status + " is not retried");
      const videoServer = fakeServer(() => ({ ok: false, status: status, json: json, text: JSON.stringify(json) }));
      await assert.rejects(
        () => opencode.startVideo(videoServer, { model: "opencode/veo-3.1", prompt: "p", confirmSpend: true }),
        pattern,
      );
      assert.strictEqual(videoServer.calls.length, 1, "video HTTP " + status + " is not retried");
    }
  });

  await test("unclear outcome: timeout, 5xx or a body without images says it may have been charged, marked unknown", async () => {
    const outcomes = [
      () => ({ status: 0, ok: false, error: "no answer within 300 s" }),
      () => ({ status: 502, ok: false, json: { error: "bad gateway" }, text: "{}" }),
      () => ({ status: 503, ok: false, json: null, text: "unavailable" }),
      () => ({ status: 200, ok: true, json: { data: { images: [] } } }),
    ];
    for (const answer of outcomes) {
      const server = fakeServer(answer);
      let caught = null;
      try {
        await opencode.runImage(server, { model: "opencode/x", prompt: "p", confirmSpend: true });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, "an error is thrown");
      assert.strictEqual(caught.unknownOutcome, true, "marked unknown");
      assert.ok(/may have been charged/.test(caught.message), caught.message);
      assert.ok(/nothing was retried/.test(caught.message), caught.message);
      assert.strictEqual(server.calls.length, 1, "one attempt");
    }
    const videoServer = fakeServer(() => ({ status: 0, ok: false, error: "timeout" }));
    await assert.rejects(
      () => opencode.startVideo(videoServer, { model: "opencode/veo-3.1", prompt: "p", confirmSpend: true }),
      (err) => err.unknownOutcome === true && /may have been charged/.test(err.message),
    );
    assert.strictEqual(videoServer.calls.length, 1);
    assert.strictEqual(generate.MAY_BE_CHARGED, generate.MAY_BE_CHARGED);
    const noId = fakeServer(() => ({ ok: true, status: 200, json: { data: { status: "running" } } }));
    await assert.rejects(
      () => opencode.startVideo(noId, { model: "opencode/veo-3.1", prompt: "p", confirmSpend: true }),
      (err) => err.unknownOutcome === true && /no usable video id/.test(err.message),
    );
  });

  await test("startVideo: one POST, returns the server's video id", async () => {
    const server = fakeServer((method, path, body) => {
      assert.strictEqual(method, "POST");
      assert.strictEqual(path, "/api/experimental/generate/video");
      assert.strictEqual(body.model.id, "veo-3.1");
      return { ok: true, status: 200, json: { data: { id: "video_abc123", status: "running" } } };
    });
    const out = await opencode.startVideo(server, {
      model: "opencode/veo-3.1",
      prompt: "a paper boat",
      options: { duration: 5 },
      confirmSpend: true,
    });
    assert.strictEqual(server.calls.length, 1);
    assert.strictEqual(out.provider, "opencode");
    assert.strictEqual(out.jobId, "video_abc123");
    assert.strictEqual(out.status, "queued");
  });

  await test("videoStatus: running -> processing, completed -> blobs, error -> failed with its reason", async () => {
    const server = fakeServer((method, path) => {
      assert.strictEqual(method, "GET");
      if (path === "/api/experimental/generate/video/video_abc123") {
        return { ok: true, status: 200, json: { data: { id: "video_abc123", status: "running" } } };
      }
      if (path === "/api/experimental/generate/video/video_done") {
        return {
          ok: true,
          status: 200,
          json: {
            data: {
              id: "video_done",
              status: "completed",
              blobs: [{ id: "blob_1", mime: "video/mp4", bytes: 2048 }],
            },
          },
        };
      }
      if (path === "/api/experimental/generate/video/video_bad") {
        return {
          ok: true,
          status: 200,
          json: { data: { id: "video_bad", status: "error", error: "safety", reason: "content refused" } },
        };
      }
      return { ok: false, status: 404, text: "no route" };
    });
    const running = await opencode.videoStatus(server, "video_abc123");
    assert.strictEqual(running.status, "processing");
    assert.strictEqual(running.providerStatus, "running");
    const done = await opencode.videoStatus(server, "video_done");
    assert.strictEqual(done.status, "completed");
    assert.deepStrictEqual(done.blobs, [{ id: "blob_1", mime: "video/mp4", bytes: 2048 }]);
    const bad = await opencode.videoStatus(server, "video_bad");
    assert.strictEqual(bad.status, "failed");
    assert.strictEqual(bad.note, "content refused");
    await assert.rejects(() => opencode.videoStatus(server, "../x"), /jobId must match/);
    assert.strictEqual(server.calls.length, 3, "no request for the refused jobId");
  });

  await test("downloadBlob: validates the id, passes it in env, uses Start-Process redirect and renames after size check", async () => {
    let seen = null;
    const fakeProcess = {
      RunAsync: async (spec) => {
        seen = spec;
        return { ok: true, code: 0, stdout: "NYX_SAVED:D:\\out\\clip.mp4\n", stderr: "" };
      },
    };
    const saved = await opencode.downloadBlob(fakeProcess, { id: "blob_1", mime: "video/mp4", bytes: 2048 }, "D:\\out\\clip.mp4");
    assert.strictEqual(saved, "D:\\out\\clip.mp4");
    assert.strictEqual(seen.program, "powershell.exe");
    assert.strictEqual(seen.env.NYX_BLOB, "blob_1");
    assert.strictEqual(seen.env.NYX_FILE, "D:\\out\\clip.mp4");
    assert.strictEqual(seen.env.NYX_BYTES, "2048");
    assert.ok(!seen.args.join(" ").includes("blob_1"), "the blob id never enters the command line text");
    assert.ok(opencode.BLOB_SCRIPT.includes("Start-Process -FilePath $cli.FullName"));
    assert.ok(opencode.BLOB_SCRIPT.includes("-RedirectStandardOutput $temp"));
    assert.ok(opencode.BLOB_SCRIPT.includes("Move-Item -LiteralPath $temp -Destination $dest -Force"));
    assert.ok(opencode.BLOB_SCRIPT.includes("LastWriteTimeUtc"));
    assert.ok(opencode.BLOB_SCRIPT.includes("rune-opencode"));
    assert.ok(opencode.BLOB_SCRIPT.includes("OpenCode Rune"));
    let calls = 0;
    const fakeBad = { RunAsync: async () => (calls += 1) };
    await assert.rejects(
      () => opencode.downloadBlob(fakeBad, { id: "../evil", bytes: 1 }, "D:\\out\\x.mp4"),
      /invalid blob id/,
    );
    assert.strictEqual(calls, 0, "a bad id never reaches the command line");
    const failing = {
      RunAsync: async () => ({ ok: false, code: 5, stdout: "NYX_ERR:size mismatch (10 of 20 bytes)\n", stderr: "" }),
    };
    await assert.rejects(
      () => opencode.downloadBlob(failing, { id: "blob_1", bytes: 20 }, "D:\\out\\x.mp4"),
      /size mismatch/,
    );
  });

  await test("catalog: a saved OpenCode default is kept before the list arrives", () => {
    const entry = catalog.catalogEntry("opencode", "video", "opencode/veo-3.1");
    assert.ok(entry, "taken as it is until the first answer");
    assert.strictEqual(catalog.catalogEntry("opencode", "video", "no-slash"), null);
  });

  await test("catalog: setOpenCodeModels makes live entries with only the controls capabilities allow", () => {
    const count = catalog.setOpenCodeModels(IMAGE_MODELS.concat(VIDEO_MODELS));
    assert.strictEqual(count, 4);
    const image = catalog.catalogEntry("opencode", "image", "opencode/gpt-image-2.5-sunburst");
    assert.ok(image);
    assert.strictEqual(image.provider, "opencode");
    assert.strictEqual(image.kind, "image");
    assert.deepStrictEqual(image.controlNames, ["aspect_ratio", "resolution", "image_urls"]);
    assert.strictEqual(image.hasPoll, false);
    assert.strictEqual(image.references.imageUrls, true);
    const textOnly = catalog.catalogEntry("opencode", "image", "opencode/text-only-image");
    assert.deepStrictEqual(textOnly.controlNames, ["aspect_ratio", "resolution"], "no image input, no image_urls");
    const video = catalog.catalogEntry("opencode", "video", "opencode/veo-3.1");
    assert.deepStrictEqual(video.controlNames, ["aspect_ratio", "resolution", "duration", "sound", "first_frame_image", "last_frame_image", "image_urls"]);
    assert.strictEqual(video.hasPoll, true);
    assert.strictEqual(catalog.catalogEntry("opencode", "video", "google/gemini-omni-1.2-flash").kind, "video");
    assert.strictEqual(catalog.catalogEntry("opencode", "image", "opencode/disabled-image"), null);
    assert.strictEqual(catalog.catalogEntry("opencode", "image", "opencode/unknown"), null);
    assert.strictEqual(catalog.listCatalog({ provider: "opencode" }).length, 4);
    assert.strictEqual(catalog.listCatalog({ provider: "opencode", kind: "video" }).length, 2);
    // The entries reference the builders; every control example builds.
    for (const entry of catalog.listCatalog({ provider: "opencode" })) {
      for (const name of entry.controlNames) {
        const options = {};
        options[name] =
          name === "image_urls"
            ? [{ data: "aGVsbG8=", mime: "image/png" }]
            : name === "first_frame_image" || name === "last_frame_image"
            ? { data: "aGVsbG8=", mime: "image/png" }
            : JSON.parse(JSON.stringify(entry.controls[name].example));
        if (name === "last_frame_image") options.first_frame_image = options[name];
        assert.doesNotThrow(
          () => providers.buildRequest({ provider: "opencode", kind: entry.kind, model: entry.model, prompt: "catalog check", options: options }),
          entry.model + " " + name,
        );
      }
    }
    // providers.buildRequest shapes the server routes without any Authorization header.
    const built = providers.buildRequest({
      provider: "opencode",
      kind: "video",
      model: "opencode/veo-3.1",
      prompt: "a paper boat",
      options: { duration: 5, sound: false },
    });
    assert.strictEqual(built.url, "/api/experimental/generate/video");
    assert.deepStrictEqual(built.headers, { "Content-Type": "application/json" });
    assert.ok(built.poll && built.poll.url.includes("{id}"));
    const imageBuilt = providers.buildRequest({
      provider: "opencode",
      kind: "image",
      model: "opencode/gpt-image-2.5-sunburst",
      prompt: "a fern",
    });
    assert.strictEqual(imageBuilt.url, "/api/experimental/generate/image");
    assert.strictEqual(imageBuilt.poll, null);
    assert.strictEqual(providers.PROVIDERS.includes("opencode"), true);
    // Defaults and choices pick up live OpenCode models with no extra code.
    const choice = defaults.providerChoices("opencode", "video");
    assert.ok(choice.some((c) => c.value === "opencode/veo-3.1"), "defaults providerChoices lists OpenCode models");
    let saved = defaults.setForProvider(defaults.EMPTY_DEFAULTS, "opencode", "video", "opencode/veo-3.1");
    assert.strictEqual(defaults.resolveForProvider(saved, "opencode", "video"), "opencode/veo-3.1");
    saved = defaults.setGlobal(saved, "image", "opencode", "opencode/gpt-image-2.5-sunburst");
    assert.strictEqual(defaults.resolveGlobal(saved, "image").model, "opencode/gpt-image-2.5-sunburst");
    catalog.setOpenCodeModels([]);
    assert.strictEqual(catalog.listCatalog({ provider: "opencode" }).length, 0);
  });

  await test("generate: the opencode provider needs no key and uses the Server service, one call each", async () => {
    catalog.setOpenCodeModels(IMAGE_MODELS.concat(VIDEO_MODELS));
    const server = fakeServer((method, path) => {
      if (path === "/api/experimental/generate/image") {
        return { ok: true, status: 200, json: { data: { images: [{ data: "aGVsbG8=", mime: "image/png" }] } } };
      }
      if (path === "/api/experimental/generate/video") {
        return { ok: true, status: 200, json: { data: { id: "video_abc123", status: "running" } } };
      }
      if (path === "/api/experimental/generate/video/video_abc123") {
        return { ok: true, status: 200, json: { data: { id: "video_abc123", status: "running" } } };
      }
      return { ok: false, status: 404, text: "no route" };
    });
    const image = await generate.runSyncJob(
      {
        provider: "opencode",
        kind: "image",
        model: "opencode/gpt-image-2.5-sunburst",
        prompt: "a fern",
        options: {},
        confirmSpend: true,
      },
      "",
      { server: server },
    );
    assert.strictEqual(image.provider, "opencode");
    assert.deepStrictEqual(image.b64Images, ["aGVsbG8="]);
    const video = await generate.createJob(
      {
        provider: "opencode",
        kind: "video",
        model: "opencode/veo-3.1",
        prompt: "a paper boat",
        options: {},
        confirmSpend: true,
      },
      "",
      { server: server },
    );
    assert.strictEqual(video.jobId, "video_abc123");
    const status = await generate.jobStatus({ provider: "opencode", jobId: "video_abc123" }, "", { server: server });
    assert.strictEqual(status.status, "processing");
    assert.strictEqual(server.calls.length, 3, "one call per action, no retry");
    // The spend guard still stands first.
    await assert.rejects(
      () =>
        generate.createJob(
          { provider: "opencode", kind: "video", model: "opencode/veo-3.1", prompt: "p", confirmSpend: false },
          "",
          { server: server },
        ),
      /confirmSpend must be the boolean true/,
    );
    assert.strictEqual(server.calls.length, 3);
    catalog.setOpenCodeModels([]);
  });

  await test("check and balance: OpenCode checks its model list without a key and has no balance", async () => {
    const server = fakeServer(listHandler());
    const checked = await check.checkKey("opencode", "", { server: server });
    assert.strictEqual(checked.provider, "opencode");
    assert.strictEqual(checked.configured, true);
    assert.strictEqual(checked.ok, true);
    assert.strictEqual(checked.status, 200);
    assert.ok(/4 image\/video model/.test(checked.note), checked.note);
    const bal = await balance.fetchBalance("opencode", "whatever");
    assert.strictEqual(bal.ok, false);
    assert.ok(/no balance/.test(bal.error), bal.error);
    assert.strictEqual(balance.SUPPORTED.includes("opencode"), false);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();
