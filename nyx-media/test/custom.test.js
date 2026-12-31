"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const catalog = require("../lib/catalog");
const check = require("../lib/check");
const custom = require("../lib/custom");
const generate = require("../lib/generate");
const providers = require("../lib/providers");
const trouble = require("../lib/trouble");

const keep = (url, models) => custom.load(JSON.stringify(custom.parse(url, models)));
const job = (more) => ({ provider: "custom", kind: "image", model: "flux-dev", prompt: "a cat", options: {}, confirmSpend: true, ...more });
function server(answer) {
  const calls = [];
  return { calls: calls, FetchAsync: async (call) => (calls.push(call), answer) };
}

test("the address: https anywhere, http only at home, and nothing odd", () => {
  assert.equal(custom.parse(" https://api.example.com/v1/ ", "a").url, "https://api.example.com/v1");
  assert.equal(custom.parse("https://api.example.com/v1/images/generations", "a").url, "https://api.example.com/v1");
  for (const near of ["http://localhost:4000/v1", "http://127.0.0.1:1234", "http://192.168.1.20/v1", "http://[::1]:80/v1", "http://nas:8080", "http://box.local/v1"]) {
    assert.equal(custom.parse(near, "a").url, near);
  }
  for (const far of ["http://api.example.com/v1", "http://8.8.8.8/v1", "http://172.32.0.1"]) assert.throws(() => custom.parse(far, "a"), { code: "http" });
  for (const bad of ["", "ftp://x.com", "https://user:pw@x.com", "https://x.com/v1?key=1", "https://x.com/#a", "https://x.com/a b", 'https://x.com/"', "https://x.com/../a", "javascript:1"]) {
    assert.throws(() => custom.parse(bad, "a"), { code: "address" }, bad);
  }
  assert.throws(() => custom.parse("https://x.com", " , "), { code: "model" });
  assert.deepEqual(custom.parse("https://x.com", "org/a:b, c\nc").models, ["org/a:b", "c"]);
  assert.deepEqual(custom.load("{broken"), { url: "", models: [] });
});

test("without an address it offers nothing and sends nothing", async () => {
  custom.load("");
  const http = server({ status: 200, text: "{}" });
  assert.equal(catalog.listCatalog({ provider: "custom" }).length, 0);
  await assert.rejects(generate.runSyncJob(job(), "k", { http: http }), /no address yet/);
  assert.equal(http.calls.length, 0);
});

test("one request to its own address, and the picture comes in the answer", async () => {
  keep("https://api.example.com/v1", "flux-dev, gpt-image-2.6");
  assert.deepEqual(catalog.listCatalog({ provider: "custom", kind: "image" }).map((one) => one.model), ["flux-dev", "gpt-image-2.6"]);
  const http = server({ status: 200, text: JSON.stringify({ data: [{ b64_json: "/9j/4AAQ" }] }) });
  const out = await generate.runSyncJob(job({ options: { size: "1536x1024" } }), "secret", { http: http });
  assert.equal(http.calls.length, 1);
  const call = http.calls[0];
  assert.equal(call.url, "https://api.example.com/v1/images/generations");
  assert.equal(call.headers.Authorization, "Bearer secret");
  assert.deepEqual(call.json, { model: "flux-dev", prompt: "a cat", n: 1, size: "1536x1024", response_format: "b64_json" });
  assert.deepEqual([out.b64Images.length, out.ext], [1, "jpg"], "a JPEG is saved as one");
  assert.equal(providers.buildRequest(job({ model: "gpt-image-2.6" })).body.response_format, undefined);
  for (const wrong of [{ model: "other" }, { kind: "video" }, { options: { quality: "hd" } }, { options: { size: "1x1" } }]) {
    assert.throws(() => providers.buildRequest(job(wrong)));
  }
});

test("a server that needs no key gets no authorization header", async () => {
  keep("http://127.0.0.1:4000/v1", "flux-dev");
  const http = server({ status: 200, text: JSON.stringify({ data: [{ b64_json: "iVBORw0K" }] }) });
  await generate.runSyncJob(job(), "", { http: http });
  const checked = await check.checkKey("custom", "", { http: server({ status: 200, text: '{"data":[{"id":"other"}]}' }) });
  assert.equal("Authorization" in http.calls[0].headers, false);
  assert.match(checked.note, /does not have: flux-dev/);
  custom.load("");
});

test("each problem is told apart, and what is not known keeps its own words", () => {
  const said = {
    balance: ["the reapi create call failed with HTTP 402: Payment required", "HTTP 429: insufficient_quota", "HTTP 403: Insufficient credits", "there is no balance left. Nothing was made"],
    key: ["HTTP 401: Unauthorized", "the key was refused. Nothing was made", "Incorrect API key provided", "not signed in: connect it in OpenCode's Settings > Providers"],
    blocked: ["HTTP 400: Your request was rejected by our content policy", "blocked by moderation"],
    busy: ["HTTP 429", "OpenCode is rate limited (HTTP 429)"],
    offline: ["the provider could not be reached; nothing was sent"],
    model: ["this OpenCode has no such route or model"],
    down: ["the provider failed (HTTP 503)"],
    settings: ["HTTP 422: size", "option size must be one of 1x1"],
    "": ["boom", "", undefined],
  };
  for (const code of Object.keys(said)) for (const text of said[code]) assert.equal(trouble.codeOf(text), code, String(text));
  assert.deepEqual(trouble.read({ state: "unknown", error: "HTTP 401" }), { code: "unsure", help: "" });
  assert.equal(trouble.read({ state: "timeout", error: "HTTP 401" }).code, "", "a wait that ended keeps its own words");
  assert.equal(trouble.detail("the custom create call failed with HTTP 402: Insufficient credits. Please top up.; nothing was retried"), "HTTP 402 · Insufficient credits. Please top up");
  assert.equal(trouble.detail("the reapi create call failed with HTTP 500; it may have been charged, so look"), "HTTP 500");
  assert.equal(trouble.detail("boom"), "boom");
  assert.equal(trouble.words({ state: "failed", error: "boom" }, () => "x"), "boom");
  for (const file of ["en", "es"]) {
    const locale = require("../locales/" + file + ".json");
    for (const code of Object.keys(said).filter(Boolean).concat("unsure")) assert.ok(locale["trouble." + code], file + " " + code);
  }
});
