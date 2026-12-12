"use strict";

// Node-only checks for the key validation: a local mock server on 127.0.0.1, no npm install, no real key,
// no provider contacted. Run with: node test/check-key.test.js
//
// TEST-SECRET-123 is the only credential here and it is a placeholder. The NYX_BASE_* variables point
// lib/providers.js at the mock; the real defaults are never used by this file.

const assert = require("assert");
const nodeHttp = require("node:http");

const KEY = "TEST-SECRET-123";
const seenPaths = [];

const server = nodeHttp.createServer((req, res) => {
  const path = req.url || "";
  seenPaths.push(path);
  const auth = req.headers.authorization || "";

  if (path.endsWith("/slow")) {
    // Never answers: the client has to give up on its own.
    return;
  }
  if (path.endsWith("/echo")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ echoed: auth, note: "the provider echoed the header" }));
    return;
  }
  if (auth === "Bearer " + KEY) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, balance: 1 }));
    return;
  }
  res.writeHead(401, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "invalid token" }));
});

server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  // Tests only. Set before require, because lib/providers.js resolves the bases at load.
  process.env.NYX_BASE_REAPI = `${base}/reapi`;
  process.env.NYX_BASE_COMETAPI = `${base}/cometapi`;
  process.env.NYX_BASE_OPENAI = `${base}/openai`;

  const providers = require("../lib/providers");
  const http = require("../lib/http");
  const check = require("../lib/check");

  let passed = 0;
  let failed = 0;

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

  console.log("check-key: lib/http.js + lib/check.js against a local mock\n");

  await test("bases: the NYX_BASE_* overrides are in use, and the mock answered", async () => {
    assert.strictEqual(providers.BASE_URLS.reapi, base + "/reapi");
    assert.strictEqual(check.checkUrl("openai"), base + "/openai/models");
  });

  await test("200: a valid key is accepted", async () => {
    const r = await check.checkKey("reapi", KEY);
    assert.strictEqual(r.provider, "reapi");
    assert.strictEqual(r.configured, true);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.ok, true);
    assert.ok(/accepted/.test(r.note));
    assert.ok(seenPaths.includes("/reapi/balance"));
  });

  await test("cometapi: the request keeps the trailing slash on /api/usage/token/", async () => {
    const r = await check.checkKey("cometapi", KEY);
    assert.strictEqual(r.status, 200);
    assert.ok(seenPaths.includes("/cometapi/api/usage/token/"));
  });

  await test("401: a wrong key is refused, with its status", async () => {
    const r = await check.checkKey("openai", "WRONG-KEY-0");
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.configured, true);
    assert.ok(/refused/.test(r.note) && /401/.test(r.note));
  });

  await test("timeout: no answer within the budget is an error, not a crash", async () => {
    const r = await http.request({ url: base + "/slow", timeoutMs: 150 });
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.ok, false);
    assert.ok(r.error && /no answer within 150 ms/.test(r.error), "error was: " + r.error);
  });

  await test("redaction: the key never appears, even when the provider echoes it", async () => {
    const raw = await http.request({
      method: "GET",
      url: base + "/echo",
      headers: { Authorization: "Bearer " + KEY },
      secret: KEY,
    });
    assert.strictEqual(raw.status, 200);
    assert.ok(raw.text.includes("<redacted>"));
    assert.ok(!JSON.stringify(raw).includes(KEY));
    // No header field at all, so the Authorization header cannot travel back out.
    assert.deepStrictEqual(Object.keys(raw).sort(), ["error", "json", "ok", "status", "text"]);
    for (const provider of ["reapi", "cometapi", "openai"]) {
      const r = await check.checkKey(provider, KEY);
      assert.ok(!JSON.stringify(r).includes(KEY));
    }
  });

  await test("argument guard: an unknown provider is refused before any request", async () => {
    await assert.rejects(() => check.checkKey("dalle", KEY), /provider must be one of/);
  });

  // The host transport: Rune plugins get an Http service instead of a global fetch. No network here either,
  // the service is a stub that records what it was handed.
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

  await test("host Http: a 200 answers ok, with the Authorization header and 15 s timeout in seconds", async () => {
    const stub = stubHost({ ok: true, status: 200, text: "{}" });
    const r = await check.checkKey("reapi", KEY, { http: stub.service });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.status, 200);
    assert.ok(/accepted/.test(r.note), r.note);
    assert.strictEqual(stub.calls.length, 1, "one attempt, no retry");
    const sent = stub.calls[0];
    assert.strictEqual(sent.url, base + "/reapi/balance");
    assert.strictEqual(sent.headers.Authorization, "Bearer " + KEY);
    assert.strictEqual(sent.timeout, 15, "the host timeout is in seconds");
    assert.ok(!JSON.stringify(r).includes(KEY), "the key never appears in the result");
  });

  await test("host Http: the check GET sends method GET and no body or json", async () => {
    const stub = stubHost({ ok: true, status: 200, text: "{}" });
    const r = await check.checkKey("reapi", KEY, { http: stub.service });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(stub.calls.length, 1, "one attempt, no retry");
    const sent = stub.calls[0];
    assert.strictEqual(sent.method, "GET");
    assert.strictEqual(sent.body, undefined, "a GET carries no body");
    assert.strictEqual(sent.json, undefined, "a GET carries no json");
    assert.strictEqual(sent.url, base + "/reapi/balance");
    assert.ok(!JSON.stringify(r).includes(KEY), "the key never appears in the result");
  });

  await test("host Http: job_status keeps a GET with no body through the stub", async () => {
    const stub = stubHost({ ok: true, status: 200, text: '{"status":"SUCCESS"}' });
    const generate = require("../lib/generate");
    const r = await generate.jobStatus({ provider: "reapi", jobId: "reapi-job-1" }, KEY, { http: stub.service });
    assert.strictEqual(r.status, "completed");
    assert.strictEqual(stub.calls.length, 1, "one attempt, no retry");
    assert.strictEqual(stub.calls[0].method, "GET");
    assert.strictEqual(stub.calls[0].body, undefined);
    assert.strictEqual(stub.calls[0].json, undefined);
    assert.ok(!JSON.stringify(r).includes(KEY));
  });

  await test("host Http: a 401 answers ok:false with 401, and still no key in the result", async () => {
    const stub = stubHost({ ok: false, status: 401, text: '{"error":"invalid token"}' });
    const r = await check.checkKey("openai", KEY, { http: stub.service });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.status, 401);
    assert.ok(/refused/.test(r.note) && /401/.test(r.note), r.note);
    assert.strictEqual(stub.calls.length, 1);
    assert.strictEqual(stub.calls[0].headers.Authorization, "Bearer " + KEY);
    assert.strictEqual(stub.calls[0].timeout, 15);
    assert.ok(!JSON.stringify(r).includes(KEY), "the key never appears in the result");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  server.closeAllConnections(); // drop the /slow socket that was never answered
  server.close(() => {
    if (failed > 0) {
      process.exitCode = 1;
    }
  });
});
