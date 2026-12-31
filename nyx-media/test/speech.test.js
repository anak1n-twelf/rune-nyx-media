"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const speech = require("../lib/speech");

const FOLDER = "D:\\Media";
const input = (more) => ({ provider: "xai", model: "grok-tts", prompt: "Hola, ¿qué tal? \"bien\"\nadiós 😀", options: { voice: "eve" }, folder: FOLDER, confirmSpend: true, ...more });

function host(answers) {
  const calls = [];
  return { calls: calls, process: { RunAsync: async (spec) => (calls.push(spec), answers.shift()) } };
}

test("every model builds its own examples, and nothing it does not know", () => {
  for (const provider of speech.NAMES) {
    for (const model of Object.keys(speech.PROVIDERS[provider].models)) {
      const controls = speech.modelOf(provider, model).controls;
      const options = Object.fromEntries(Object.keys(controls).map((name) => [name, controls[name].example]));
      const made = speech.build(provider, model, "hello", options);
      assert.ok(made.url.startsWith(speech.PROVIDERS[provider].host + "/"));
      assert.ok(JSON.stringify(made.headers).includes("<redacted>"));
      assert.throws(() => speech.build(provider, model, "hello", { ...options, nope: 1 }), /unknown option/);
      assert.throws(() => speech.build(provider, model, " ", options), /empty/);
    }
  }
  assert.throws(() => speech.build("elevenlabs", "eleven_v3", "x".repeat(5001), { voice: "a" }), /5000/);
  assert.throws(() => speech.build("elevenlabs", "eleven_v3", "hi", {}), /voice/);
  assert.throws(() => speech.build("elevenlabs", "eleven_v3", "hi", { voice: "../../v1/user" }), /voice id/);
});

test("the key and the text go in on stdin, to the provider's host, without redirects", async () => {
  const h = host([{ ok: true, code: 0, stdout: "200 5000 audio/mpeg" }]);
  const out = await speech.run(input(), "xai-secret", h);
  assert.equal(h.calls.length, 1);
  const { args, stdin } = h.calls[0];
  assert.ok(!args.join(" ").includes("secret") && !args.includes("-L") && args[0] === "-q");
  assert.match(stdin, /^url = "https:\/\/api\.grok\.com\/v1\/tts"\n/);
  assert.match(stdin, /header = "Authorization: Bearer xai-secret"/);
  assert.equal(stdin.trim().split("\n").length, 4, "one line each: address, two headers and the body");
  const line = stdin.split("\n").find((one) => one.startsWith("data-binary"));
  const body = JSON.parse(line.slice('data-binary = "'.length, -1).replace(/\\(["\\])/g, "$1"));
  assert.equal(body.text, input().prompt);
  assert.match(out.files[0], /^D:\\Media\\speech-[a-z0-9-]+\.mp3$/);
});

test("without an explicit yes, or with a broken key, nothing is sent", async () => {
  const h = host([]);
  await assert.rejects(speech.run(input({ confirmSpend: "true" }), "k", h), /confirmSpend/);
  await assert.rejects(speech.run(input(), 'k"\nurl = "https://evil.example', h), /key/);
  assert.equal(h.calls.length, 0);
});

test("a refusal says why, without the key; a cut may have been charged; neither is repeated", async () => {
  const refused = host([{ ok: true, code: 0, stdout: "401 80 application/json" }, { ok: true, stdout: '{"detail":{"message":"bad key abc123"}}' }]);
  await assert.rejects(speech.run(input(), "abc123", refused), (err) => /key was refused: bad key <redacted>/.test(err.message) && !err.unknownOutcome);
  const cut = host([{ ok: false, code: 28, stdout: "200 1000 audio/mpeg" }, { ok: true, stdout: "" }]);
  await assert.rejects(speech.run(input(), "k", cut), (err) => err.unknownOutcome === true);
  const offline = host([{ ok: false, code: 6, stdout: "000 0 " }, { ok: true, stdout: "" }]);
  await assert.rejects(speech.run(input(), "k", offline), (err) => /nothing was sent/.test(err.message) && !err.unknownOutcome);
  for (const h of [refused, cut, offline]) assert.equal(h.calls.filter((one) => /curl/.test(one.program)).length, 1);
});

test("prices follow the length, in bytes for Fish", () => {
  assert.equal(speech.usd("elevenlabs", "eleven_v4", "x".repeat(1000)), 0.08);
  assert.equal(speech.usd("fishaudio", "s3-pro", "ñ".repeat(1000)), 0.03);
  assert.equal(speech.usd("fishaudio", "s3-pro-free", "hi"), 0);
  assert.equal(speech.usd("xai", "grok-tts", ""), null);
});

test("voices: the user's own first, no repeats, only safe ids and samples", async () => {
  const item = (id, title, audio) => ({ _id: id, type: "tts", state: "trained", title: title, languages: ["es"], samples: [{ audio: audio }] });
  const pages = [{ items: [item("mine", "Mía", "https://a.b/c.mp3")] }, { items: [item("mine", "Mía"), item("pub", "Sarah", "http://a.b/c.mp3"), item("a/b", "Bad")] }];
  const paths = [];
  const out = await speech.loadVoices("fishaudio", "sa ra", async (path) => (paths.push(path), { ok: true, json: pages.shift() }));
  assert.ok(paths[0].includes("self=true") && paths.every((path) => path.endsWith("title=sa%20ra")));
  assert.deepEqual(out.list.map((one) => [one.id, one.sample]), [["mine", "https://a.b/c.mp3"], ["pub", ""]]);
  speech.keepVoices("fishaudio", "sa ra", out);
  assert.equal(speech.voiceName("fishaudio", "pub"), "Sarah");
  speech.forgetVoices("fishaudio");
  assert.equal(speech.voiceName("fishaudio", "pub"), "");
  assert.equal((await speech.loadVoices("xai", "", async () => ({ ok: false, status: 401 }))).status, "failed");
});
