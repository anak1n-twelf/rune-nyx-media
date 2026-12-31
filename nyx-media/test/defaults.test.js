"use strict";

const assert = require("node:assert/strict");
const defaults = require("../lib/defaults");
const catalog = require("../lib/catalog");

// EMPTY_DEFAULTS
assert.deepEqual(defaults.EMPTY_DEFAULTS, { global: {}, byProvider: {} });

// normalize: invalid shapes
assert.deepEqual(defaults.normalize(null), { global: {}, byProvider: {} });
assert.deepEqual(defaults.normalize(undefined), { global: {}, byProvider: {} });
assert.deepEqual(defaults.normalize(42), { global: {}, byProvider: {} });
assert.deepEqual(defaults.normalize("not json"), { global: {}, byProvider: {} });
assert.deepEqual(defaults.normalize("[]"), { global: {}, byProvider: {} });
assert.deepEqual(defaults.normalize({ global: [], byProvider: null }), { global: {}, byProvider: {} });

// normalize: accepts an object and discards invalid entries
const raw = {
  global: {
    image: { provider: "reapi", model: "midjourney" },
    video: { provider: "nope", model: "whatever" },
    music: { provider: "cometapi", model: "suno-music" },
    bogus: { provider: "reapi", model: "midjourney" },
  },
  byProvider: {
    reapi: {
      image: "reapi-midjourney",
      video: "not-a-real-video",
      music: "suno-sounds",
    },
    cometapi: { video: "bogus-video-model", music: "suno-music" },
    openai: { image: "gpt-image-1" },
    google: { image: "gemini-nano-banana-3" },
    unknown: { image: "x" },
  },
};
const normalized = defaults.normalize(raw);
assert.deepEqual(normalized, {
  global: { image: { provider: "reapi", model: "midjourney" } },
  byProvider: {
    reapi: { image: "midjourney", music: "suno-sounds" },
  },
});
// input untouched
assert.equal(raw.global.music.provider, "cometapi");

// normalize: accepts a JSON string, same result
const fromString = defaults.normalize(JSON.stringify(raw));
assert.deepEqual(fromString, normalized);
assert.notStrictEqual(fromString, normalized);

// normalize: returns fresh objects each call
const emptyA = defaults.normalize({});
const emptyB = defaults.normalize({});
assert.deepEqual(emptyA, { global: {}, byProvider: {} });
assert.notStrictEqual(emptyA, emptyB);
assert.notStrictEqual(emptyA.global, emptyB.global);

// normalize: valid byProvider entry for a non-default provider survives
const withProvider = defaults.normalize({
  byProvider: { beatapi: { image: "mj-v9", video: "muse-video-2" } },
});
assert.deepEqual(withProvider.byProvider, {
  beatapi: { image: "mj-v9", video: "muse-video-2" },
});
// normalize: saved defaults naming the retired providers openai or google are ignored without error
const retiredDefaults = defaults.normalize({
  global: { image: { provider: "openai", model: "gpt-image-2" } },
  byProvider: { openai: { image: "gpt-image-2" }, google: { image: "gemini-nano-banana-3", video: "gemini-omni-1.2-flash" } },
});
assert.deepEqual(retiredDefaults, { global: {}, byProvider: {} });

// resolveGlobal: configured valid default
assert.deepEqual(
  defaults.resolveGlobal({ global: { image: { provider: "reapi", model: "midjourney" } }, byProvider: {} }, "image"),
  { provider: "reapi", model: "midjourney" }
);
assert.deepEqual(
  defaults.resolveGlobal({ global: { music: { provider: "reapi", model: "suno-sounds" } }, byProvider: {} }, "music"),
  { provider: "reapi", model: "suno-sounds" }
);

// resolveGlobal: invalid or missing falls back to first catalog model per kind
for (const kind of ["image", "video", "music"]) {
  const first = catalog.listCatalog({ kind: kind })[0];
  const expected = { provider: first.provider, model: first.model };
  assert.deepEqual(defaults.resolveGlobal(defaults.EMPTY_DEFAULTS, kind), expected);
  assert.deepEqual(
    defaults.resolveGlobal({ global: { [kind]: { provider: "nope", model: "nope" } }, byProvider: {} }, kind),
    expected
  );
  assert.deepEqual(defaults.resolveGlobal(null, kind), expected);
}
assert.deepEqual(defaults.resolveGlobal(defaults.EMPTY_DEFAULTS, "image"), {
  provider: "reapi",
  model: "midjourney",
});
assert.deepEqual(defaults.resolveGlobal(defaults.EMPTY_DEFAULTS, "bogus"), { provider: "", model: "" });

// resolveForProvider: configured valid model
assert.equal(
  defaults.resolveForProvider({ global: {}, byProvider: { reapi: { video: "seedance-2-6-flash" } } }, "reapi", "video"),
  "seedance-2-6-flash"
);
assert.equal(
  defaults.resolveForProvider({ global: {}, byProvider: { cometapi: { image: "gpt-image-2" } } }, "cometapi", "image"),
  "gpt-image-2"
);
// A saved default naming a retired provider is ignored without error.
assert.equal(
  defaults.resolveForProvider({ global: {}, byProvider: { google: { image: "gemini-2.5-flash-image" } } }, "google", "image"),
  ""
);

// resolveForProvider: fallback to examples[0], or ""
assert.equal(defaults.resolveForProvider(defaults.EMPTY_DEFAULTS, "reapi", "image"), "midjourney");
assert.equal(defaults.resolveForProvider(defaults.EMPTY_DEFAULTS, "google", "image"), "");
assert.equal(defaults.resolveForProvider(defaults.EMPTY_DEFAULTS, "reapi", "music"), "suno-music");
assert.equal(defaults.resolveForProvider(defaults.EMPTY_DEFAULTS, "openai", "video"), "");
assert.equal(defaults.resolveForProvider(defaults.EMPTY_DEFAULTS, "unknown", "image"), "");
assert.equal(defaults.resolveForProvider(null, "reapi", "video"), "doubao-seedance-2.5-face");
assert.equal(
  defaults.resolveForProvider({ global: {}, byProvider: { reapi: { video: "invalid-model" } } }, "reapi", "video"),
  "doubao-seedance-2.5-face"
);

// setGlobal: sets on a new copy, never mutates the source
const base = defaults.normalize({ global: { video: { provider: "reapi", model: "seedance-2-6" } }, byProvider: {} });
const setImage = defaults.setGlobal(base, "image", "reapi", "midjourney");
assert.deepEqual(setImage.global.image, { provider: "reapi", model: "midjourney" });
assert.equal(base.global.image, undefined);
assert.notStrictEqual(setImage, base);
assert.notStrictEqual(setImage.global, base.global);
assert.deepEqual(base.global.video, { provider: "reapi", model: "seedance-2-6" });

// setGlobal: overwrite existing kind
const overwritten = defaults.setGlobal(setImage, "image", "cometapi", "gpt-image-2");
assert.deepEqual(overwritten.global.image, { provider: "cometapi", model: "gpt-image-2" });
assert.deepEqual(setImage.global.image, { provider: "reapi", model: "midjourney" });

// setGlobal: invalid entries leave a copy unchanged
const invalidGlobal = defaults.setGlobal(base, "image", "nope", "nope");
assert.deepEqual(invalidGlobal, base);
assert.notStrictEqual(invalidGlobal, base);
assert.deepEqual(defaults.setGlobal(base, "video", "reapi", "not-real").global, base.global);
assert.deepEqual(defaults.setGlobal(base, "bogus", "reapi", "midjourney").global, base.global);

// setGlobal: delete with empty provider or empty model
const deleteByProvider = defaults.setGlobal(setImage, "image", "", "");
assert.equal(deleteByProvider.global.image, undefined);
assert.deepEqual(setImage.global.image, { provider: "reapi", model: "midjourney" });
const deleteByEmptyProvider = defaults.setGlobal(base, "video", "", "seedance-2-6");
assert.equal(deleteByEmptyProvider.global.video, undefined);
const deleteByEmptyModel = defaults.setGlobal(base, "video", "reapi", "");
assert.equal(deleteByEmptyModel.global.video, undefined);
assert.deepEqual(base.global.video, { provider: "reapi", model: "seedance-2-6" });

// setForProvider: sets on a new copy, never mutates the source
const providerBase = defaults.normalize({ global: {}, byProvider: { reapi: { image: "midjourney" } } });
const setModel = defaults.setForProvider(providerBase, "beatapi", "image", "mj-v9");
assert.deepEqual(setModel.byProvider.beatapi, { image: "mj-v9" });
assert.equal(providerBase.byProvider.beatapi, undefined);
assert.notStrictEqual(setModel, providerBase);
assert.notStrictEqual(setModel.byProvider, providerBase.byProvider);
assert.deepEqual(providerBase.byProvider.reapi, { image: "midjourney" });

// setForProvider: overwrite existing model
const overwriteModel = defaults.setForProvider(setModel, "beatapi", "image", "muse-image-2");
assert.equal(overwriteModel.byProvider.beatapi.image, "muse-image-2");
assert.equal(setModel.byProvider.beatapi.image, "mj-v9");

// setForProvider: invalid entries leave a copy unchanged
const invalidProvider = defaults.setForProvider(providerBase, "reapi", "video", "bogus");
assert.deepEqual(invalidProvider, providerBase);
assert.notStrictEqual(invalidProvider, providerBase);
assert.deepEqual(defaults.setForProvider(providerBase, "openai", "image", "gpt-image-1").byProvider, providerBase.byProvider);
assert.deepEqual(defaults.setForProvider(providerBase, "google", "image", "gemini-nano-banana-3").byProvider, providerBase.byProvider);
assert.deepEqual(defaults.setForProvider(providerBase, "unknown", "image", "x").byProvider, providerBase.byProvider);

// setForProvider: delete with empty model
const deleteModel = defaults.setForProvider(setModel, "beatapi", "image", "");
assert.equal(deleteModel.byProvider.beatapi, undefined);
assert.equal(setModel.byProvider.beatapi.image, "mj-v9");
const deleteOneKind = defaults.setForProvider(
  defaults.setForProvider(providerBase, "reapi", "video", "seedance-2-6"),
  "reapi",
  "image",
  ""
);
assert.deepEqual(deleteOneKind.byProvider.reapi, { video: "seedance-2-6" });
const deleteLastKind = defaults.setForProvider(providerBase, "reapi", "image", "");
assert.equal(deleteLastKind.byProvider.reapi, undefined);
assert.deepEqual(providerBase.byProvider.reapi, { image: "midjourney" });

// globalChoices: expands every example without duplicates
for (const kind of ["image", "video", "music"]) {
  const choices = defaults.globalChoices(kind);
  const seen = new Set();
  for (const entry of catalog.listCatalog({ kind: kind })) {
    for (const model of entry.examples) seen.add(entry.provider + "::" + model);
  }
  assert.equal(choices.length, seen.size);
  const choiceValues = new Set();
  for (const choice of choices) {
    assert.deepEqual(Object.keys(choice).sort(), ["label", "model", "provider", "value"]);
    assert.equal(choice.value, choice.provider + "::" + choice.model);
    assert.equal(choice.label, choice.provider + " · " + choice.model);
    assert.ok(seen.has(choice.value));
    assert.ok(catalog.catalogEntry({ provider: choice.provider, kind: kind, model: choice.model }));
    assert.equal(choiceValues.has(choice.value), false);
    choiceValues.add(choice.value);
  }
}
const musicGlobal = defaults.globalChoices("music");
assert.deepEqual(musicGlobal, [
  { value: "reapi::suno-music", label: "reapi · suno-music", provider: "reapi", model: "suno-music" },
  { value: "reapi::suno-sounds", label: "reapi · suno-sounds", provider: "reapi", model: "suno-sounds" },
]);
assert.deepEqual(defaults.globalChoices("bogus"), []);
assert.ok(defaults.globalChoices("image").some((c) => c.value === "reapi::gemini-nano-banana-3"));
assert.ok(defaults.globalChoices("image").some((c) => c.value === "cometapi::gemini-nano-banana-3"));

// providerChoices: expands every example for that provider and kind, no duplicates
assert.deepEqual(defaults.providerChoices("google", "image"), []);
assert.deepEqual(defaults.providerChoices("openai", "image"), []);
const reapiImages = defaults.providerChoices("reapi", "image");
const reapiImageSet = new Set();
for (const entry of catalog.listCatalog({ provider: "reapi", kind: "image" })) {
  for (const model of entry.examples) reapiImageSet.add(model);
}
assert.equal(reapiImages.length, reapiImageSet.size);
assert.equal(new Set(reapiImages.map((c) => c.value)).size, reapiImages.length);
for (const choice of reapiImages) {
  assert.deepEqual(Object.keys(choice).sort(), ["label", "value"]);
  assert.equal(choice.value, choice.label);
  assert.ok(reapiImageSet.has(choice.value));
  assert.ok(catalog.catalogEntry({ provider: "reapi", kind: "image", model: choice.value }));
}
assert.ok(reapiImages.some((c) => c.value === "nano-banana-3-official"));
assert.ok(reapiImages.some((c) => c.value === "gpt-image-2.6-flare"));
assert.deepEqual(defaults.providerChoices("reapi", "music"), [
  { value: "suno-music", label: "suno-music" },
  { value: "suno-sounds", label: "suno-sounds" },
]);
assert.deepEqual(defaults.providerChoices("google", "music"), []);
assert.deepEqual(defaults.providerChoices("unknown", "image"), []);

console.log("defaults tests: ok");
