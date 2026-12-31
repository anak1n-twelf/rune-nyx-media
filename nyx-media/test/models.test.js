"use strict";

// Node-only checks for lib/models.js. Run with: node --test test/models.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const catalog = require("../lib/catalog");
const models = require("../lib/models");

const KINDS = ["image", "video", "music"];
const ALL = models.TAG_KEYS;

function byId(list, provider, id) {
  return list.find((item) => item.provider === provider && item.id === id) || null;
}

test("describe returns clean names, makers and catalog tags", () => {
  const flare = models.describe("reapi", "image", "gpt-image-2.6-flare");
  assert.equal(flare.id, "gpt-image-2.6-flare");
  assert.equal(flare.provider, "reapi");
  assert.equal(flare.name, "GPT Image 2.6 Flare");
  assert.equal(flare.maker, "OpenAI");
  assert.ok(flare.tags.includes("refs"));
  assert.ok(flare.tags.includes("transparent"));

  const face = models.describe("reapi", "video", "doubao-seedance-2.5-face");
  assert.equal(face.name, "Seedance 2.5 Face");
  assert.equal(face.maker, "ByteDance");
  assert.deepEqual(face.tags, ["refs", "audio"]);

  const nb3 = models.describe("reapi", "image", "nano-banana-3");
  assert.equal(nb3.name, "Nano Banana 3");
  assert.equal(nb3.maker, "Google");
  assert.deepEqual(nb3.tags, ["refs", "4k", "transparent"]);

  const mj = models.describe("reapi", "image", "midjourney");
  assert.equal(mj.name, "Midjourney");
  assert.equal(mj.maker, "Midjourney");
  assert.ok(mj.tags.includes("styles"));

  const kling = models.describe("reapi", "video", "kling-4-5-preview");
  assert.equal(kling.name, "Kling 4.5 Preview");
  assert.equal(kling.maker, "Kuaishou");

  const veo = models.describe("reapi", "video", "veo3.1-fast");
  assert.equal(veo.name, "Veo 3.1 Fast");
  assert.equal(veo.maker, "Google");
  assert.deepEqual(veo.tags, ["4k"]);

  const seed = models.describe("reapi", "image", "doubao-seedream-5-0-pro");
  assert.equal(seed.name, "Seedream 5.0 Pro");
  assert.equal(seed.maker, "ByteDance");

  const mj9 = models.describe("beatapi", "image", "mj-v9");
  assert.equal(mj9.name, "Midjourney V9");
  assert.equal(mj9.maker, "Midjourney");
  assert.ok(mj9.tags.includes("styles"));
  assert.ok(mj9.tags.includes("4k"));
  assert.ok(mj9.tags.includes("refs"));
});

test("unknown ids become readable names and makers stay empty when unsure", () => {
  const unknown = models.describe("x", "image", "acme-image-2-0-max");
  assert.equal(unknown.name, "Acme Image 2.0 Max");
  assert.equal(unknown.maker, "");
  assert.deepEqual(unknown.tags, []);

  assert.equal(models.describe("x", "image", "my-model-260628").name, "My Model");
  assert.equal(models.describe("x", "image", "seedream-5-0-pro-260628").name, "Seedream 5.0 Pro");
  assert.equal(models.describe("x", "image", "gpt-image-2").name, "GPT Image 2");
  assert.equal(models.describe("x", "video", "veo4.2-turbo").name, "Veo 4.2 Turbo");
  assert.equal(models.describe("x", "image", "some_words-here").name, "Some Words Here");

  const muse = models.describe("reapi", "image", "muse-image-2");
  assert.equal(muse.name, "Muse Image 2");
  assert.equal(muse.maker, "");
});

test("whole catalog: no empty names, no raw id as name, no duplicate names per provider", () => {
  for (const kind of KINDS) {
    const list = models.listFor(kind);
    assert.ok(list.length > 0, "models for " + kind);
    const keys = new Set();
    const namesByProvider = new Map();
    for (const item of list) {
      assert.equal(typeof item.name, "string");
      assert.ok(item.name.trim() !== "", "empty name for " + item.key);
      assert.notEqual(item.name, item.id, "raw id used as name: " + item.key);
      assert.equal(item.key, item.provider + ":" + item.id);
      assert.equal(typeof item.maker, "string");
      assert.ok(Array.isArray(item.tags));
      for (const tag of item.tags) assert.ok(ALL.includes(tag), "unknown tag " + tag + " on " + item.key);
      assert.equal(new Set(item.tags).size, item.tags.length, "duplicate tag on " + item.key);
      assert.equal(keys.has(item.key), false, "duplicate key " + item.key);
      keys.add(item.key);
      if (!namesByProvider.has(item.provider)) namesByProvider.set(item.provider, new Set());
      const used = namesByProvider.get(item.provider);
      const lower = item.name.toLowerCase();
      assert.equal(used.has(lower), false, "duplicate name in " + item.provider + ": " + item.name);
      used.add(lower);
    }
  }
});

test("listFor follows studio aliases and gives a stable order", () => {
  const reapi = models.listFor("image").filter((item) => item.provider === "reapi");
  const comet = models.listFor("image").filter((item) => item.provider === "cometapi");
  assert.ok(byId(reapi, "reapi", "nano-banana-3"));
  assert.equal(byId(reapi, "reapi", "gemini-nano-banana-3"), null, "reapi alias skipped");
  assert.ok(byId(comet, "cometapi", "gemini-nano-banana-3"));
  assert.equal(byId(comet, "cometapi", "nano-banana-3"), null, "cometapi alias skipped");

  const once = models.listFor("video");
  const twice = models.listFor("video");
  assert.deepEqual(once, twice, "same order on every call");

  // Every catalog id of that kind appears once per provider.
  for (const kind of KINDS) {
    const list = models.listFor(kind);
    for (const item of list) {
      assert.ok(catalog.catalogEntry(item.provider, kind, item.id), "catalog entry exists: " + item.key);
    }
  }
  assert.equal(models.listFor("music").length, 2);
});

test("tag facts come from the catalog", () => {
  const image = models.listFor("image");
  const video = models.listFor("video");
  const music = models.listFor("music");

  assert.deepEqual(byId(image, "reapi", "midjourney").tags, ["refs", "styles"]);
  assert.deepEqual(byId(image, "reapi", "nano-banana-3").tags, ["refs", "4k", "transparent"]);
  assert.deepEqual(byId(image, "cometapi", "gemini-nano-banana-3").tags, ["refs", "transparent"]);
  assert.deepEqual(byId(image, "reapi", "z-image-pro").tags, []);
  assert.deepEqual(byId(video, "reapi", "seedance-2-6").tags, ["refs", "audio", "4k"]);
  assert.deepEqual(byId(video, "reapi", "kling-3-0").tags, ["audio", "4k"]);
  assert.deepEqual(byId(video, "reapi", "veo3.1-fast").tags, ["4k"]);
  assert.deepEqual(byId(video, "reapi", "veo3.1-fast-official").tags, ["audio", "4k"]);
  assert.deepEqual(byId(video, "reapi", "kling-4-5-preview").tags, ["refs"]);
  assert.deepEqual(byId(music, "reapi", "suno-music").tags, []);
});

test("search matches name, id, maker and provider, ignoring case, accents, spaces, dots and dashes", () => {
  const image = models.listFor("image");
  assert.equal(models.search(image, "").length, image.length);
  assert.equal(models.search(image, "   ").length, image.length);

  const banana = models.search(image, "nano banana");
  assert.ok(banana.length >= 3);
  assert.ok(banana.every((item) => /nano banana/i.test(item.name)));

  assert.ok(models.search(image, "GPT-IMAGE-2.6").length >= 2);
  assert.ok(models.search(image, "gptimage26").length >= 2);
  assert.ok(models.search(image, "openai").length >= 4, "maker match");
  assert.ok(models.search(image, "cometapi").every((item) => item.provider === "cometapi"), "provider match");
  assert.deepEqual(models.search(image, "gpt banana"), [], "every typed word must match");
  assert.equal(models.search(models.listFor("video"), "Kling 4.5").length >= 2, true);

  const accents = [{ key: "p:cafe", provider: "p", id: "cafe", name: "Café Crème", maker: "Éditeur", tags: [] }];
  assert.equal(models.search(accents, "cafe creme").length, 1);
  assert.equal(models.search(accents, "editeur").length, 1);
});

test("groups keeps order of appearance and labels providers", () => {
  const list = models.listFor("video");
  const grouped = models.groups(list, (p) => p.toUpperCase());
  const order = [];
  for (const item of list) {
    if (!order.includes(item.provider)) order.push(item.provider);
  }
  assert.deepEqual(grouped.map((g) => g.provider), order);
  for (const group of grouped) {
    assert.equal(group.label, group.provider.toUpperCase());
    assert.ok(group.items.length > 0);
    assert.ok(group.items.every((item) => item.provider === group.provider));
  }
  const plain = models.groups(list);
  assert.equal(plain[0].label, plain[0].provider);
  const mapped = models.groups(list, { reapi: "reAPI" });
  assert.equal(mapped[0].label, "reAPI");
  assert.equal(mapped[1].label, mapped[1].provider);
});

test("recent keeps used order, skips repeats and missing keys, and respects max", () => {
  const list = models.listFor("image");
  const a = list[0];
  const b = list[1];
  const c = list[2];
  assert.deepEqual(models.recent(list, [c.key, a.key], 10).map((item) => item.key), [c.key, a.key]);
  assert.deepEqual(models.recent(list, [c.key, a.key, c.key], 10).map((item) => item.key), [c.key, a.key]);
  assert.deepEqual(models.recent(list, [c.key, a.key, b.key], 2).map((item) => item.key), [c.key, a.key]);
  assert.deepEqual(models.recent(list, ["nope:" + a.id, a.key, b.key], 10).map((item) => item.key), [a.key, b.key]);
  assert.deepEqual(models.recent(list, [], 10), []);
  assert.deepEqual(models.recent(list, [a.key], 0), []);
  assert.deepEqual(models.recent(list, new Set([b.key, a.key]), 5).map((item) => item.key), [b.key, a.key]);
});

test("describe exports and the module shape", () => {
  for (const name of ["describe", "listFor", "search", "groups", "recent"]) {
    assert.equal(typeof models[name], "function", name);
  }
});
