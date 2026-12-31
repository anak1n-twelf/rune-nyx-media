"use strict";

// Node-only checks for the music builders in lib/providers.js (reAPI Suno).
// No network, no POST, no real key: the placeholder TEST-SECRET-123 stands in for one.
// Run with: node test/music.test.js

const assert = require("assert");
const { buildRequest } = require("../lib/providers");

const PLACEHOLDER = "TEST-SECRET-123";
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

function build(model, prompt, options) {
  return buildRequest({ provider: "reapi", kind: "music", model, prompt, options });
}

console.log("music: lib/providers.js (reAPI Suno)\n");

test("song: a valid custom song carries every field and the 1800 s budget", () => {
  const r = build("suno-music", "blue horizon, morning light", {
    version: "V6",
    custom_mode: true,
    instrumental: false,
    style: "dream pop",
    title: "Blue Horizon",
    negative_tags: "muddy mix",
    vocal_gender: "f",
    style_weight: 0.65,
    weirdness_constraint: 0.2,
    audio_weight: 0.5,
    duration: 180,
  });
  assert.strictEqual(r.kind, "music");
  assert.strictEqual(r.model, "suno-music");
  assert.strictEqual(r.method, "POST");
  assert.strictEqual(r.url, "https://reapi.ai/api/v1/audio/generations");
  assert.strictEqual(r.headers.Authorization, "Bearer <redacted>");
  assert.deepStrictEqual(r.poll, { method: "GET", url: "https://reapi.ai/api/v1/tasks/{id}" });
  assert.strictEqual(r.budgetSeconds, 1800);
  assert.deepStrictEqual(r.body, {
    model: "suno-music",
    version: "V6",
    custom_mode: true,
    instrumental: false,
    prompt: "blue horizon, morning light",
    style: "dream pop",
    title: "Blue Horizon",
    negative_tags: "muddy mix",
    vocal_gender: "f",
    style_weight: 0.65,
    weirdness_constraint: 0.2,
    audio_weight: 0.5,
    duration: 180,
  });
});

test("song: inspiration mode ignores style and title and takes a 3000 char prompt", () => {
  const r = build("suno-music", "a slow song about rain on a tin roof", {
    version: "V6_MINI",
    custom_mode: false,
    instrumental: false,
    style: "synthwave",
    title: "Rain",
  });
  assert.strictEqual(r.body.prompt, "a slow song about rain on a tin roof");
  assert.strictEqual(r.body.style, undefined);
  assert.strictEqual(r.body.title, undefined);
  assert.strictEqual(r.body.version, "V6_MINI");
});

test("song: instrumental in custom mode needs no prompt, while style and title stay required", () => {
  const r = build("suno-music", undefined, {
    version: "V6_WILD",
    custom_mode: true,
    instrumental: true,
    style: "ambient drone",
    title: "Cold Room",
  });
  assert.deepStrictEqual(r.body, {
    model: "suno-music",
    version: "V6_WILD",
    custom_mode: true,
    instrumental: true,
    style: "ambient drone",
    title: "Cold Room",
  });
  // With a prompt present it is still capped at the lyrics limit.
  assert.throws(
    () =>
      build("suno-music", "x".repeat(5001), {
        version: "V6",
        custom_mode: true,
        instrumental: true,
        style: "ambient drone",
        title: "Cold Room",
      }),
    /at most 5000/,
  );
});

test("song: V5 and V4 are refused with a clear error", () => {
  assert.throws(
    () => build("suno-music", "a waltz", { version: "V5", custom_mode: false, instrumental: false }),
    /V5.*refused.*V6, V6_MINI, V6_WILD/,
  );
  assert.throws(
    () => build("suno-music", "a waltz", { version: "V4", custom_mode: false, instrumental: false }),
    /V4.*refused/,
  );
  assert.throws(() => build("suno-music", "x", { version: "V7", custom_mode: false, instrumental: false }), /one of V6/);
});

test("song: a title over 80 characters is refused", () => {
  assert.throws(
    () =>
      build("suno-music", "words", {
        version: "V6",
        custom_mode: true,
        instrumental: false,
        style: "folk",
        title: "t".repeat(81),
      }),
    /title must be at most 80 characters/,
  );
  const r = build("suno-music", "words", {
    version: "V6",
    custom_mode: true,
    instrumental: false,
    style: "s".repeat(1000),
    title: "t".repeat(80),
  });
  assert.strictEqual(r.body.title.length, 80);
});

test("song: duration is refused in inspiration mode and must be 10 to 360", () => {
  assert.throws(
    () => build("suno-music", "a march", { version: "V6", custom_mode: false, instrumental: false, duration: 60 }),
    /duration is custom mode only/,
  );
  assert.throws(
    () =>
      build("suno-music", "x", {
        version: "V6",
        custom_mode: true,
        instrumental: true,
        style: "pop",
        title: "T",
        duration: 361,
      }),
    /integer from 10 to 360/,
  );
});

test("song: the required flags must be explicit, and the prompt is required in inspiration mode", () => {
  assert.throws(() => build("suno-music", "x", { custom_mode: false, instrumental: false }), /version is required/);
  assert.throws(() => build("suno-music", "x", { version: "V6", instrumental: false }), /custom_mode is required/);
  assert.throws(() => build("suno-music", "x", { version: "V6", custom_mode: false }), /instrumental is required/);
  assert.throws(
    () => build("suno-music", undefined, { version: "V6", custom_mode: false, instrumental: false }),
    /prompt is required .*inspiration mode/,
  );
  assert.throws(
    () => build("suno-music", "   ", { version: "V6", custom_mode: true, instrumental: false, style: "pop", title: "T" }),
    /prompt is required .*custom mode/,
  );
  // style and title stay required in custom mode even with an instrumental and no prompt.
  assert.throws(
    () => build("suno-music", undefined, { version: "V6", custom_mode: true, instrumental: true }),
    /style must be a non-empty string/,
  );
});

test("song: weights, vocal_gender and unknown options are validated", () => {
  const base = { version: "V6", custom_mode: true, instrumental: true, style: "pop", title: "T" };
  assert.throws(() => build("suno-music", "x", { ...base, style_weight: 1.5 }), /from 0 to 1/);
  assert.throws(() => build("suno-music", "x", { ...base, audio_weight: 0.123 }), /at most 2 decimals/);
  assert.throws(() => build("suno-music", "x", { ...base, weirdness_constraint: "0.5" }), /number from 0 to 1/);
  assert.throws(
    () => build("suno-music", "x", { version: "V6", custom_mode: false, instrumental: false, vocal_gender: "m" }),
    /vocal_gender is custom mode only/,
  );
  assert.throws(() => build("suno-music", "x", { ...base, vocal_gender: "x" }), /one of m, f/);
  assert.throws(() => build("suno-music", "x", { ...base, seed: 7 }), /unknown option "seed"/);
});

test("sounds: a valid sound carries its options and the 900 s budget", () => {
  const r = build("suno-sounds", "rain on a metal roof, steady", {
    version: "V6",
    sound_loop: true,
    sound_tempo: 90,
    sound_key: "Am",
    grab_lyrics: false,
  });
  assert.strictEqual(r.url, "https://reapi.ai/api/v1/audio/generations");
  assert.strictEqual(r.budgetSeconds, 900);
  assert.deepStrictEqual(r.body, {
    model: "suno-sounds",
    version: "V6",
    prompt: "rain on a metal roof, steady",
    sound_loop: true,
    sound_tempo: 90,
    sound_key: "Am",
    grab_lyrics: false,
  });
  assert.strictEqual(build("suno-sounds", "wind", { version: "V6", sound_key: "Any" }).body.sound_key, "Any");
  assert.strictEqual(build("suno-sounds", "wind", { version: "V6", sound_key: "B" }).body.sound_key, "B");
});

test("sounds: prompt capped at 500, tempo 1 to 300, version list checked", () => {
  assert.throws(() => build("suno-sounds", "x".repeat(501), { version: "V6" }), /at most 500/);
  assert.throws(() => build("suno-sounds", undefined, { version: "V6" }), /prompt is required/);
  assert.throws(() => build("suno-sounds", "wind", { version: "V6", sound_tempo: 0 }), /integer from 1 to 300/);
  assert.throws(() => build("suno-sounds", "wind", { version: "V6", sound_tempo: 301 }), /integer from 1 to 300/);
  assert.throws(() => build("suno-sounds", "wind", { version: "V5" }), /refused/);
  assert.throws(() => build("suno-sounds", "wind", { version: "V6", sound_loop: "yes" }), /must be a boolean/);
  assert.throws(() => build("suno-sounds", "wind", { version: "V6", sound_key: "H" }), /sound_key must be one of/);
});

test("cometapi and beatapi music are refused: they have no music models", () => {
  assert.throws(
    () => buildRequest({ provider: "cometapi", kind: "music", model: "suno-music", prompt: "x" }),
    /cometapi has no music models.*reapi Suno only/,
  );
  assert.throws(
    () => buildRequest({ provider: "beatapi", kind: "music", model: "suno-sounds", prompt: "x" }),
    /beatapi has no music models.*reapi Suno only/,
  );
  assert.throws(
    () => buildRequest({ provider: "openai", kind: "music", model: "suno-sounds", prompt: "x" }),
    /unknown provider/,
  );
});

test("song: persona_id and persona_model are both or neither", () => {
  const base = { version: "V6", custom_mode: true, instrumental: true, style: "pop", title: "T" };
  assert.throws(() => build("suno-music", "x", { ...base, persona_id: "abc" }), /persona_id and persona_model must be given together/);
  assert.throws(() => build("suno-music", "x", { ...base, persona_model: "style_persona" }), /must be given together/);
  assert.throws(
    () => build("suno-music", "x", { ...base, persona_id: "a".repeat(257), persona_model: "voice_persona" }),
    /persona_id must be at most 256/,
  );
  assert.throws(
    () => build("suno-music", "x", { ...base, persona_id: "abc", persona_model: "other" }),
    /style_persona, voice_persona/,
  );
  const r = build("suno-music", "x", { ...base, persona_id: "abc", persona_model: "voice_persona" });
  assert.strictEqual(r.body.persona_id, "abc");
  assert.strictEqual(r.body.persona_model, "voice_persona");
});

test("unsupported music model is refused with the known list", () => {
  assert.throws(() => build("suno-v7", "x", { version: "V6" }), /unsupported reapi music model.*suno-music/);
});

test("redaction: the placeholder key appears in no music result", () => {
  const results = [
    build("suno-music", "x", { version: "V6", custom_mode: false, instrumental: false }),
    build("suno-sounds", "x", { version: "V6" }),
  ];
  for (const r of results) {
    assert.strictEqual(r.headers.Authorization, "Bearer <redacted>");
    assert.ok(!JSON.stringify(r).includes(PLACEHOLDER));
    assert.ok(!JSON.stringify(r).includes("Bearer ey"));
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exitCode = 1;
}
