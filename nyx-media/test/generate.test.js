"use strict";

// Node-only checks for the generation path in lib/generate.js: a local mock on 127.0.0.1, no npm install,
// no real key, and no provider contacted. Run with: node test/generate.test.js
//
// TEST-SECRET-123 is the only credential here and it is a placeholder. NYX_BASE_REAPI and NYX_BASE_COMETAPI
// point lib/providers.js at the mock; the real defaults are never used by this file. The mock counts requests,
// so "nothing was sent" is checked rather than assumed.
//
// UNVERIFIED: the live create and poll answers, the job id field of each provider (reAPI task_id, CometAPI id)
// and the CometAPI poll URL per model. The mock covers the code paths only.

const assert = require("assert");
const nodeHttp = require("node:http");

const KEY = "TEST-SECRET-123";
const state = {
  create: "ok", // ok | 500 | noid
  job: "completed", // completed | processing | failed | modal | weird
  posts: 0,
  gets: 0,
  seen: [],
};

function json(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function handle(res, path, method, body) {
  state.seen.push({
    method: method,
    path: path,
    body: body,
  });
  if (method === "POST") {
    state.posts += 1;
  } else {
    state.gets += 1;
  }

  if (method === "POST" && path === "/reapi/images/generations") {
    if (state.create === "500") {
      // The body carries the key on purpose: no returned string may contain it.
      return json(res, 500, { error: "the provider failed for " + KEY });
    }
    if (state.create === "noid") {
      return json(res, 200, { status: "queued", note: "this answer has no id" });
    }
    return json(res, 200, { task_id: "reapi-job-1", status: "queued" });
  }
  if (method === "POST" && path === "/cometapi/v1/images/generations") {
    return json(res, 200, { id: "comet-job-1", status: "queued" });
  }

  if (path.startsWith("/reapi/tasks/")) {
    if (state.job === "processing") {
      return json(res, 200, Object.assign({ status: "IN_PROGRESS" }, state.progress === undefined ? {} : { progress: state.progress }));
    }
    if (state.job === "failed") {
      return json(res, 200, { status: "FAILURE", error: "the provider said no" });
    }
    if (state.job === "modal") {
      return json(res, 200, { status: "modal" });
    }
    if (state.job === "weird") {
      return json(res, 200, { status: "something-else" });
    }
    return json(res, 200, {
      status: "SUCCESS",
      output: {
        image_urls: ["https://cdn.example/a.png", "https://cdn.example/b.png"],
        video_urls: [],
        audio_urls: [],
        tracks: [{ url: "https://cdn.example/track.mp3", title: "t" }],
      },
      usage: { credits: 3 },
    });
  }
  if (path.startsWith("/cometapi/v1/images/generations/")) {
    return json(res, 200, {
      data: {
        status: "completed",
        output: { image_urls: ["https://cdn.example/c.png"] },
        usage: { credits: 1 },
      },
    });
  }
  // The Kling model-routes shapes: the id travels in the POST path, the poll wraps the job in a data array.
  if (method === "POST" && path === "/cometapi/text-to-video/kling-4.5") {
    return json(res, 200, { code: 0, message: "SUCCEED", data: { id: "kling-job-1", status: "submitted" } });
  }
  if (method === "GET" && path.startsWith("/cometapi/tasks?task_ids=")) {
    if (state.job === "processing") {
      return json(res, 200, { code: 0, message: "SUCCEED", data: [{ id: "kling-job-1", status: "processing" }] });
    }
    return json(res, 200, {
      code: 0,
      message: "SUCCEED",
      data: [
        {
          id: "kling-job-1",
          status: "succeeded",
          outputs: [{ type: "video", url: "https://cdn.example/kling.mp4", duration: 5 }],
        },
      ],
    });
  }
  return json(res, 404, { error: "no such route" });
}

// Every request is recorded with its body and headers before it is routed, so the POST itself is checked.
const server = nodeHttp.createServer((req, res) => {
  const path = req.url || "";
  const method = req.method || "GET";
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    const seen = { auth: req.headers.authorization || "", type: req.headers["content-type"] || "" };
    handle(res, path, method, body);
    const last = state.seen[state.seen.length - 1];
    last.auth = seen.auth;
    last.type = seen.type;
  });
});

server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  // Tests only. Set before require, because lib/providers.js resolves the bases at load.
  process.env.NYX_BASE_REAPI = `${base}/reapi`;
  process.env.NYX_BASE_COMETAPI = `${base}/cometapi`;

  const providers = require("../lib/providers");
  const http = require("../lib/http");
  const generate = require("../lib/generate");

  let passed = 0;
  let failed = 0;
  const results = [];
  const errors = [];

  function reset(create, job) {
    state.create = create || "ok";
    state.job = job || "completed";
    state.posts = 0;
    state.gets = 0;
    state.seen.length = 0;
  }

  async function test(name, fn) {
    try {
      await fn();
      passed += 1;
      console.log("ok   " + name);
    } catch (error) {
      failed += 1;
      console.log("FAIL " + name + "\n     " + (error && error.message ? error.message : String(error)));
    }
  }

  // A call that must be refused, with a message that names the reason.
  async function reject(fn, pattern) {
    try {
      await fn();
    } catch (error) {
      const message = String(error && error.message);
      errors.push(message);
      assert.ok(pattern.test(message), "refused with the wrong message: " + message);
      return message;
    }
    throw new Error("the call was not refused");
  }

  function create(extra) {
    return generate.createJob(
      Object.assign(
        { provider: "reapi", kind: "image", model: "gpt-image-2.4", prompt: "a lighthouse at dusk" },
        extra,
      ),
      KEY,
    );
  }

  console.log("generate: lib/generate.js against a local mock\n");

  await test("bases: the NYX_BASE_* overrides are in use", async () => {
    assert.strictEqual(providers.BASE_URLS.reapi, base + "/reapi");
    assert.strictEqual(providers.BASE_URLS.cometapi, base + "/cometapi");
  });

  await test("spend: a missing confirmSpend is refused and the mock sees 0 requests", async () => {
    reset();
    await reject(() => create(), /confirmSpend must be the boolean true/);
    assert.strictEqual(state.posts, 0);
    assert.strictEqual(state.gets, 0);
  });

  await test("spend: confirmSpend false is refused and the mock sees 0 requests", async () => {
    reset();
    await reject(() => create({ confirmSpend: false }), /confirmSpend must be the boolean true/);
    assert.strictEqual(state.posts, 0);
    assert.strictEqual(state.gets, 0);
  });

  await test("spend: confirmSpend \"true\" (a string) is not the boolean and is refused", async () => {
    reset();
    await reject(() => create({ confirmSpend: "true" }), /confirmSpend must be the boolean true/);
    assert.strictEqual(state.posts, 0);
  });

  await test("model: a model the builder refuses sends no request", async () => {
    reset();
    await reject(
      () => create({ kind: "video", model: "sora-9", prompt: "a wave" , confirmSpend: true }),
      /unsupported reapi video model/,
    );
    assert.strictEqual(state.posts, 0);
    assert.strictEqual(state.posts + state.gets, 0);
  });

  await test("reapi image: exactly one POST, with the Authorization header and a jobId", async () => {
    reset();
    const r = await create({ confirmSpend: true, options: { size: "1536x1024" } });
    results.push(r);
    assert.strictEqual(state.posts, 1, "exactly one POST");
    assert.strictEqual(state.gets, 0, "no poll inside the create call");
    assert.strictEqual(state.seen.length, 1);
    assert.strictEqual(state.seen[0].method, "POST");
    assert.strictEqual(state.seen[0].path, "/reapi/images/generations");
    assert.strictEqual(state.seen[0].auth, "Bearer " + KEY);
    assert.ok(/application\/json/.test(state.seen[0].type), state.seen[0].type);
    // The POST carries the builder's JSON body, not an empty one.
    const sent = JSON.parse(state.seen[0].body);
    assert.strictEqual(sent.model, "gpt-image-2.4");
    assert.strictEqual(sent.prompt, "a lighthouse at dusk");
    assert.strictEqual(sent.n, 1);
    assert.strictEqual(r.provider, "reapi");
    assert.strictEqual(r.model, "gpt-image-2.4");
    assert.strictEqual(r.jobId, "reapi-job-1");
    assert.strictEqual(r.status, "queued");
    assert.ok(/job created/.test(r.note), r.note);
    // Never the headers, never the body: the key cannot travel out.
    assert.deepStrictEqual(Object.keys(r).sort(), ["jobId", "model", "note", "provider", "status"]);
    assert.ok(!JSON.stringify(r).includes(KEY));
  });

  // The host transport: Rune plugins get an Http service instead of a global fetch. No network here either,
  // the service is a stub that records exactly what it was handed.
  function stubHost(answer) {
    const calls = [];
    return {
      calls: calls,
      service: {
        FetchAsync: async (req) => {
          calls.push(req);
          return answer;
        },
      },
    };
  }

  await test("host Http: the create POST reaches FetchAsync as POST with a json body, exactly once", async () => {
    reset();
    const stub = stubHost({
      ok: true,
      status: 200,
      text: JSON.stringify({ task_id: "reapi-job-1", status: "queued" }),
    });
    const r = await generate.createJob(
      {
        provider: "reapi",
        kind: "image",
        model: "gpt-image-2.4",
        prompt: "a lighthouse at dusk",
        confirmSpend: true,
      },
      KEY,
      { http: stub.service },
    );
    results.push(r);
    assert.strictEqual(stub.calls.length, 1, "one attempt, no retry");
    const sent = stub.calls[0];
    // The host defaults to GET: without an explicit method every POST was answered with HTTP 405.
    assert.strictEqual(sent.method, "POST", "the method must travel to the host");
    assert.ok(sent.json !== undefined || sent.body !== undefined, "the request carries a body or a json field");
    assert.strictEqual(sent.body, undefined, "a JSON body is not sent as a string");
    assert.strictEqual(sent.json.model, "gpt-image-2.4");
    assert.strictEqual(sent.json.prompt, "a lighthouse at dusk");
    assert.strictEqual(sent.url, base + "/reapi/images/generations");
    assert.strictEqual(sent.headers.Authorization, "Bearer " + KEY);
    assert.strictEqual(sent.timeout, 15, "the host timeout is in seconds");
    assert.strictEqual(r.jobId, "reapi-job-1");
    assert.ok(!JSON.stringify(r).includes(KEY), "the key never appears in the result");
    assert.strictEqual(state.posts + state.gets, 0, "the stub touches no socket");
  });

  await test("host Http: a string body (multipart) travels in body, not json", async () => {
    const stub = stubHost({ ok: true, status: 200, text: "{}" });
    const r = await http.request(
      { method: "post", url: base + "/reapi/anything", body: "--b\r\nContent-Disposition: form-data\r\n", secret: KEY },
      stub.service,
    );
    assert.strictEqual(r.status, 200);
    assert.strictEqual(stub.calls.length, 1);
    assert.strictEqual(stub.calls[0].method, "POST", "the method is uppercased");
    assert.strictEqual(stub.calls[0].body, "--b\r\nContent-Disposition: form-data\r\n");
    assert.strictEqual(stub.calls[0].json, undefined);
  });

  await test("cometapi image: the create reads the id field and returns its jobId", async () => {
    reset();
    const r = await generate.createJob(
      {
        provider: "cometapi",
        kind: "image",
        model: "seedream-5-0-pro-260628",
        prompt: "a red kite over the sea",
        options: { watermark: false },
        confirmSpend: true,
      },
      KEY,
    );
    results.push(r);
    assert.strictEqual(state.posts, 1);
    assert.strictEqual(state.seen[0].path, "/cometapi/v1/images/generations");
    assert.strictEqual(r.jobId, "comet-job-1");
    assert.strictEqual(r.provider, "cometapi");
  });

  await test("cometapi kling 4.5: model-routes create, poll and data[0].outputs parsing", async () => {
    reset();
    const created = await generate.createJob(
      { provider: "cometapi", kind: "video", model: "kling-4.5", prompt: "a paper boat", confirmSpend: true },
      KEY,
    );
    results.push(created);
    assert.strictEqual(state.posts, 1);
    assert.strictEqual(state.seen[0].path, "/cometapi/text-to-video/kling-4.5");
    // The model id travels in the URL path, the draft default in settings, and nothing else.
    const sent = JSON.parse(state.seen[0].body);
    assert.strictEqual(sent.prompt, "a paper boat");
    assert.deepStrictEqual(sent.settings, { resolution: "480p" });
    assert.ok(!("model" in sent) && !("model_name" in sent), "the body carries no model field");
    assert.strictEqual(created.jobId, "kling-job-1");
    // "submitted" maps to queued.
    assert.strictEqual(created.status, "queued");

    // The poll wraps the job in a data array: processing first, then succeeded.
    state.job = "processing";
    const running = await generate.jobStatus(
      { provider: "cometapi", kind: "video", model: "kling-4.5", jobId: "kling-job-1" },
      KEY,
    );
    results.push(running);
    assert.strictEqual(running.status, "processing");
    assert.strictEqual(running.providerStatus, "processing");

    state.job = "completed";
    const done = await generate.jobStatus(
      { provider: "cometapi", kind: "video", model: "kling-4.5", jobId: "kling-job-1" },
      KEY,
    );
    results.push(done);
    assert.strictEqual(done.status, "completed");
    assert.deepStrictEqual(done.artifacts, ["https://cdn.example/kling.mp4"]);
    const last = state.seen[state.seen.length - 1];
    assert.strictEqual(last.path, "/cometapi/tasks?task_ids=kling-job-1");
    assert.ok(!JSON.stringify(done).includes(KEY));
  });

  await test("500: the POST is not retried, and the error carries the status only", async () => {
    reset("500");
    const message = await reject(() => create({ confirmSpend: true }), /HTTP 500/);
    assert.strictEqual(state.posts, 1, "one attempt, no retry");
    assert.ok(!message.includes(KEY), "the error must not carry the key");
    assert.ok(!/provider failed for/.test(message), "the error must not carry the body");
  });

  await test("host Http 405: an error with status 405, not retried, and no key in the message", async () => {
    reset();
    const stub = stubHost({ ok: false, status: 405, text: '{"error":"method not allowed"}' });
    const message = await reject(
      () =>
        generate.createJob(
          { provider: "reapi", kind: "image", model: "gpt-image-2.4", prompt: "a lighthouse", confirmSpend: true },
          KEY,
          { http: stub.service },
        ),
      /HTTP 405/,
    );
    assert.strictEqual(stub.calls.length, 1, "one attempt, no retry");
    assert.ok(!message.includes(KEY), "the error must not carry the key");
    assert.ok(!/method not allowed/.test(message), "the error carries the status only");
  });

  await test("host Http 400: the error carries the provider's message and code, once, without the key", async () => {
    reset();
    const stub = stubHost({
      ok: false,
      status: 400,
      text: JSON.stringify({ error: { code: 20004, message: "model not supported: " + KEY } }),
    });
    const message = await reject(
      () =>
        generate.createJob(
          {
            provider: "reapi",
            kind: "image",
            model: "reapi-gpt-image-2.6-flare",
            prompt: "a comet over a bay",
            confirmSpend: true,
          },
          KEY,
          { http: stub.service },
        ),
      /HTTP 400/,
    );
    assert.strictEqual(stub.calls.length, 1, "one attempt, no retry");
    assert.strictEqual(state.posts + state.gets, 0, "the stub touches no socket");
    // The vendor name, not the catalog id, is what the body carries.
    assert.strictEqual(stub.calls[0].json.model, "gpt-image-2.6-flare");
    assert.ok(message.includes("400"), message);
    assert.ok(message.includes("20004"), message);
    assert.ok(message.includes("model not supported"), message);
    assert.ok(/nothing was retried/.test(message), message);
    assert.ok(!message.includes(KEY), "the error must not carry the key: " + message);
    assert.ok(!/Authorization/i.test(message), "no headers in the error");
  });

  await test("host Http 400: a non-JSON answer contributes its first 200 characters", async () => {
    reset();
    const page = "<html>upstream rejected the request</html>" + "x".repeat(400);
    const stub = stubHost({ ok: false, status: 400, text: page });
    const message = await reject(
      () =>
        generate.createJob(
          { provider: "reapi", kind: "image", model: "gpt-image-2.6-flare", prompt: "a bay", confirmSpend: true },
          KEY,
          { http: stub.service },
        ),
      /HTTP 400/,
    );
    assert.strictEqual(stub.calls.length, 1, "one attempt, no retry");
    assert.ok(message.includes("upstream rejected the request"), message);
    assert.ok(message.length < 400, "the text is clipped, not returned whole: " + message.length);
    assert.ok(!message.includes(KEY));
  });

  await test("no id: the create returns an error with the HTTP status and no jobId", async () => {
    reset("noid");
    const message = await reject(() => create({ confirmSpend: true }), /no job id/);
    assert.ok(/HTTP 200/.test(message), message);
    assert.strictEqual(state.posts, 1);
    assert.ok(!message.includes(KEY));
  });

  await test("sync model: the CometAPI openai-image family has no job and sends no request", async () => {
    reset();
    await reject(
      () =>
        generate.createJob(
          { provider: "cometapi", kind: "image", model: "gpt-image-2", prompt: "a fern", confirmSpend: true },
          KEY,
        ),
      /answers in the POST/,
    );
    assert.strictEqual(state.posts, 0);
  });

  await test("openai: no job to check, so the create is refused before any request", async () => {
    reset();
    await reject(
      () =>
        generate.createJob(
          { provider: "openai", kind: "image", model: "gpt-image-2", prompt: "a fern", confirmSpend: true },
          KEY,
        ),
      /answers in the POST/,
    );
    assert.strictEqual(state.posts, 0);
  });

  await test("no key: refused before any request", async () => {
    reset();
    await reject(() => generate.createJob({ provider: "reapi", kind: "image", model: "gpt-image-2.4", prompt: "x", confirmSpend: true }, ""), /non-empty key/);
    assert.strictEqual(state.posts, 0);
  });

  await test("job completed: one GET to /tasks/{id}, mapped to the artifact URLs and credits", async () => {
    reset();
    const r = await generate.jobStatus({ provider: "reapi", jobId: "reapi-job-1" }, KEY);
    results.push(r);
    assert.strictEqual(state.gets, 1, "one GET per call");
    assert.strictEqual(state.posts, 0);
    assert.strictEqual(state.seen.length, 1);
    assert.strictEqual(state.seen[0].method, "GET");
    assert.strictEqual(state.seen[0].path, "/reapi/tasks/reapi-job-1");
    assert.strictEqual(state.seen[0].auth, "Bearer " + KEY);
    assert.strictEqual(r.status, "completed");
    assert.strictEqual(r.providerStatus, "SUCCESS");
    assert.deepStrictEqual(r.artifacts, [
      "https://cdn.example/a.png",
      "https://cdn.example/b.png",
      "https://cdn.example/track.mp3",
    ]);
    assert.strictEqual(r.credits, 3);
    assert.ok(/no file was downloaded/.test(r.note), r.note);
    assert.ok(!JSON.stringify(r).includes(KEY));
  });

  await test("job processing: IN_PROGRESS maps to processing", async () => {
    reset("ok", "processing");
    const r = await generate.jobStatus({ provider: "reapi", jobId: "reapi-job-1" }, KEY);
    results.push(r);
    assert.strictEqual(r.status, "processing");
    assert.strictEqual(r.artifacts, undefined, "no artifacts before completion");
    assert.strictEqual(state.gets, 1);
  });

  await test("job progress: the provider's percentage is passed on, a number or a string, and nothing is invented", async () => {
    for (const [sent, expected] of [[42, 42], ["45%", 45], [0, 0], [undefined, undefined], ["soon", undefined], [900, undefined]]) {
      reset("ok", "processing");
      state.progress = sent;
      const r = await generate.jobStatus({ provider: "reapi", jobId: "reapi-job-1" }, KEY);
      assert.strictEqual(r.progress, expected, JSON.stringify(sent));
    }
    state.progress = undefined;
  });

  await test("job failed: FAILURE maps to failed", async () => {
    reset("ok", "failed");
    const r = await generate.jobStatus({ provider: "reapi", jobId: "reapi-job-1" }, KEY);
    results.push(r);
    assert.strictEqual(r.status, "failed");
    assert.strictEqual(r.credits, undefined);
  });

  await test("job modal: a pending action maps to modal", async () => {
    reset("ok", "modal");
    const r = await generate.jobStatus({ provider: "reapi", jobId: "reapi-job-1" }, KEY);
    results.push(r);
    assert.strictEqual(r.status, "modal");
  });

  await test("job other: an unrecognised status maps to other", async () => {
    reset("ok", "weird");
    const r = await generate.jobStatus({ provider: "reapi", jobId: "reapi-job-1" }, KEY);
    results.push(r);
    assert.strictEqual(r.status, "other");
    assert.strictEqual(r.providerStatus, "something-else");
  });

  await test("jobId \"../x\" is refused before any request", async () => {
    reset();
    await reject(() => generate.jobStatus({ provider: "reapi", jobId: "../x" }, KEY), /jobId must match/);
    assert.strictEqual(state.gets, 0);
    assert.strictEqual(state.posts, 0);
  });

  await test("jobId \"\" is refused before any request", async () => {
    reset();
    await reject(() => generate.jobStatus({ provider: "reapi", jobId: "" }, KEY), /non-empty/);
    assert.strictEqual(state.gets, 0);
  });

  await test("jobId \"a/b\" is refused before any request", async () => {
    reset();
    await reject(() => generate.jobStatus({ provider: "reapi", jobId: "a/b" }, KEY), /jobId must match/);
    assert.strictEqual(state.gets, 0);
  });

  await test("cometapi job: a poll URL needs the model and is refused without one", async () => {
    reset();
    await reject(
      () => generate.jobStatus({ provider: "cometapi", jobId: "comet-job-1" }, KEY),
      /model is required/,
    );
    assert.strictEqual(state.gets, 0);
  });

  await test("cometapi job: one GET to the model's poll URL, with the wrapped data", async () => {
    reset();
    const r = await generate.jobStatus(
      { provider: "cometapi", jobId: "comet-job-1", model: "seedream-5-0-pro-260628" },
      KEY,
    );
    results.push(r);
    assert.strictEqual(state.gets, 1);
    assert.strictEqual(state.seen[0].path, "/cometapi/v1/images/generations/comet-job-1");
    assert.strictEqual(r.status, "completed");
    assert.deepStrictEqual(r.artifacts, ["https://cdn.example/c.png"]);
    assert.strictEqual(r.credits, 1);
  });

  await test("redaction: the key appears in no result and no error", async () => {
    assert.ok(results.length >= 8, "results collected: " + results.length);
    assert.ok(errors.length >= 6, "errors collected: " + errors.length);
    const text = JSON.stringify(results) + "\n" + errors.join("\n");
    assert.ok(!text.includes(KEY), "the key leaked: " + text);
    assert.ok(!/Authorization/i.test(JSON.stringify(results)), "no headers in a result");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  server.closeAllConnections();
  server.close(() => {
    if (failed > 0) {
      process.exitCode = 1;
    }
  });
});
