"use strict";

// Node-only checks for lib/formats.js: no npm install, no network, no key.
// Run with: node --test test/formats.test.js or node test/formats.test.js
//
// Walks the whole catalog (image and video, every id in entry.examples) and a set of OpenCode
// models, and proves every shape, tier and shape+tier combination against providers.buildRequest.

const assert = require("assert");
const providers = require("../lib/providers");
const catalog = require("../lib/catalog");
const formats = require("../lib/formats");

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

const ORDER = {
  "1:1": 0, "4:5": 1, "5:4": 2, "3:4": 3, "4:3": 4, "2:3": 5, "3:2": 6,
  "9:16": 7, "16:9": 8, "1:2": 9, "2:1": 10, "9:21": 11, "21:9": 12,
};

function build(entry, options) {
  return providers.buildRequest({
    provider: entry.provider,
    kind: entry.kind,
    model: entry.model,
    prompt: "check",
    options: JSON.parse(JSON.stringify(options || {})),
  });
}

function pixelsOf(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d+)x(\d+)$/i.exec(value.trim());
  if (!m) return null;
  return { w: Number(m[1]), h: Number(m[2]) };
}

function tierOfPixels(p) {
  const long = Math.max(p.w, p.h);
  if (long <= 1024) return "1K";
  if (long <= 2048) return "2K";
  return "4K";
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

// What kind of shape/tier ownership a catalog entry has, read straight from its controls.
function infoOf(entry) {
  const c = entry.controls || {};
  const ar = Boolean(c.aspect_ratio);
  const hasSize = Boolean(c.size);
  const res = Boolean(c.resolution);
  const wh = Boolean(c.width && c.height);
  const sizeEnumPixels = hasSize && c.size.type === "enum" && Array.isArray(c.size.values) && c.size.values.some((v) => pixelsOf(v));
  const sizeTextPixels = hasSize && c.size.type === "string" && /WIDTHXHEIGHT/i.test(String(c.size.pattern || "")) && !ar;
  const pixelCarry = !ar && hasSize && (sizeEnumPixels || sizeTextPixels);
  const mixed = !ar && !hasSize && !wh && res && Array.isArray(c.resolution.values) &&
    c.resolution.values.some((v) => pixelsOf(v)) && c.resolution.values.some((v) => /^\d+(?:\.\d+)?(k|p|mp)$/i.test(String(v)));
  return { pixelCarry: pixelCarry, mixed: mixed, sizeEnumPixels: sizeEnumPixels, sizeTextPixels: sizeTextPixels };
}

function pickOther(entry, keys) {
  const pref = [
    "quality", "output_format", "background", "mode", "seconds", "duration",
    "generate_audio", "audio", "sound", "seed", "content_filter", "stylize", "watermark",
  ];
  for (const name of pref) {
    if (keys.includes(name)) continue;
    // Midjourney V9's mode belongs to its upscale and variation actions, not to imagine.
    if (entry.family === "midjourney-v9" && name === "mode") continue;
    const c = entry.controls[name];
    if (!c || c.type === "url" || c.type === "url-list" || c.aliasFor) continue;
    if (c.example === undefined) continue;
    return { key: name, value: clone(c.example) };
  }
  return null;
}

function checkShapeOrder(shapes, label) {
  let seenOther = false;
  let lastStd = -1;
  let lastRatio = -1;
  const ids = {};
  for (const s of shapes) {
    assert.ok(typeof s.id === "string" && s.id !== "", label + " shape id");
    assert.ok(typeof s.w === "number" && s.w > 0 && typeof s.h === "number" && s.h > 0, label + " shape w/h " + s.id);
    assert.ok(!ids[s.id], label + " duplicate shape " + s.id);
    assert.ok(!/^(auto|adaptive|match_first_image)$/i.test(s.id), label + " non-ratio shape " + s.id);
    ids[s.id] = true;
    if (Object.prototype.hasOwnProperty.call(ORDER, s.id)) {
      assert.ok(!seenOther, label + " standard shape after other shapes: " + s.id);
      assert.ok(ORDER[s.id] > lastStd, label + " standard shape order at " + s.id);
      lastStd = ORDER[s.id];
    } else {
      seenOther = true;
      const ratio = s.w / s.h;
      assert.ok(ratio >= lastRatio - 1e-9, label + " other shapes must be by ratio at " + s.id);
      lastRatio = ratio;
    }
  }
}

function checkTierShape(tiers, label) {
  const ids = {};
  for (const t of tiers) {
    assert.ok(/^(\d+(?:\.\d+)?)(K|p|MP)$/.test(t.label), label + " tier label " + t.label);
    assert.strictEqual(t.id, t.label, label + " tier id equals label");
    assert.ok(!ids[t.id], label + " duplicate tier " + t.id);
    ids[t.id] = true;
    // Pixel-carry models (gpt-image) do put pixels in a tier's options by design;
    // the tier id/label itself never is a pixel value or "auto".
    assert.ok(!/^\d+x\d+$/i.test(t.id) && !/^auto$/i.test(t.id), label + " tier id is not pixels or auto: " + t.id);
  }
}

function checkEntry(entry, label) {
  const shapes = formats.shapesFor(entry);
  const tiers = formats.tiersFor(entry);
  const keys = formats.keysOf(entry);
  const info = infoOf(entry);

  assert.ok(Array.isArray(shapes) && Array.isArray(tiers) && Array.isArray(keys), label + " arrays");
  const uniqueKeys = {};
  for (const k of keys) {
    assert.ok(!uniqueKeys[k], label + " duplicate key " + k);
    uniqueKeys[k] = true;
  }
  checkShapeOrder(shapes, label);
  checkTierShape(tiers, label);

  // Nothing shape/tier related to check (for example midjourney-video, which needs references).
  if (shapes.length === 0 && tiers.length === 0 && keys.length === 0) return;

  for (const s of shapes) {
    assert.ok(s.options && typeof s.options === "object" && !Array.isArray(s.options), label + " shape options object " + s.id);
    for (const k of Object.keys(s.options)) assert.ok(uniqueKeys[k], label + " shape key " + k + " hidden");
    assert.doesNotThrow(() => build(entry, s.options), label + " shape " + s.id + " builds");
  }
  for (const t of tiers) {
    assert.ok(t.options && typeof t.options === "object" && !Array.isArray(t.options), label + " tier options object " + t.id);
    for (const k of Object.keys(t.options)) assert.ok(uniqueKeys[k], label + " tier key " + k + " hidden");
    assert.doesNotThrow(() => build(entry, t.options), label + " tier " + t.id + " builds");
  }

  const other = pickOther(entry, keys);
  const base = {};
  if (other) base[other.key] = clone(other.value);

  // Shape alone.
  for (const s of shapes) {
    const input = clone(base);
    const before = JSON.stringify(input);
    const res = formats.choose(entry, input, { shape: s.id, tier: "" });
    assert.strictEqual(JSON.stringify(input), before, label + " choose must not mutate values");
    if (other) assert.deepStrictEqual(res[other.key], other.value, label + " other key survives shape " + s.id);
    assert.doesNotThrow(() => build(entry, res), label + " shape-only choose builds " + s.id);
    const cur = formats.current(entry, res);
    assert.strictEqual(cur.shape, s.id, label + " shape-only current " + s.id + " got " + JSON.stringify(cur));
    if (info.pixelCarry) {
      assert.ok(cur.tier === "" || tiers.some((t) => t.id === cur.tier), label + " pixel shape-only tier valid " + s.id);
    } else {
      assert.strictEqual(cur.tier, "", label + " shape-only tier empty " + s.id);
    }
  }

  // Tier alone.
  for (const t of tiers) {
    const input = clone(base);
    const res = formats.choose(entry, input, { shape: "", tier: t.id });
    if (other) assert.deepStrictEqual(res[other.key], other.value, label + " other key survives tier " + t.id);
    assert.doesNotThrow(() => build(entry, res), label + " tier-only choose builds " + t.id);
    const cur = formats.current(entry, res);
    assert.strictEqual(cur.tier, t.id, label + " tier-only current " + t.id + " got " + JSON.stringify(cur));
    if (info.pixelCarry) {
      assert.ok(shapes.some((s) => s.id === cur.shape), label + " pixel tier-only shape valid " + t.id + " got " + cur.shape);
    } else {
      assert.strictEqual(cur.shape, "", label + " tier-only shape empty " + t.id + " got " + cur.shape);
    }
  }

  // Every shape + tier pair.
  for (const s of shapes) {
    for (const t of tiers) {
      const input = clone(base);
      const res = formats.choose(entry, input, { shape: s.id, tier: t.id });
      if (other) assert.deepStrictEqual(res[other.key], other.value, label + " other key survives pair " + s.id + "+" + t.id);
      assert.doesNotThrow(() => build(entry, res), label + " pair builds " + s.id + "+" + t.id);
      const cur = formats.current(entry, res);
      if (!info.pixelCarry && !info.mixed) {
        // Separate keys: the combination always exists and must read back exactly.
        assert.strictEqual(cur.shape, s.id, label + " pair shape " + s.id + "+" + t.id + " got " + JSON.stringify(cur));
        assert.strictEqual(cur.tier, t.id, label + " pair tier " + s.id + "+" + t.id + " got " + JSON.stringify(cur));
      } else if (info.mixed) {
        // Resolution mixes pixel shapes and tier strings: a shape keeps its pixels.
        assert.strictEqual(cur.shape, s.id, label + " mixed shape " + s.id + "+" + t.id + " got " + JSON.stringify(cur));
        assert.ok(cur.tier === "" || tiers.some((x) => x.id === cur.tier), label + " mixed tier valid");
      } else if (info.sizeTextPixels) {
        // Free pixel size: every shape+tier computes and reads back exactly.
        assert.strictEqual(cur.shape, s.id, label + " free-pixel shape " + s.id + "+" + t.id + " got " + JSON.stringify(cur));
        assert.strictEqual(cur.tier, t.id, label + " free-pixel tier " + s.id + "+" + t.id + " got " + JSON.stringify(cur));
      } else {
        // Pixel enum: exact only when a listed size carries that shape and tier; else nearest.
        let exists = false;
        for (const v of entry.controls.size.values) {
          const p = pixelsOf(v);
          if (!p) continue;
          if (Math.abs(p.w / p.h - s.w / s.h) < 1e-6 && tierOfPixels(p) === t.id) exists = true;
        }
        assert.strictEqual(cur.shape, s.id, label + " enum-pixel shape " + s.id + "+" + t.id + " got " + JSON.stringify(cur));
        if (exists) assert.strictEqual(cur.tier, t.id, label + " enum-pixel exact " + s.id + "+" + t.id + " got " + JSON.stringify(cur));
        else assert.ok(tiers.some((x) => x.id === cur.tier), label + " enum-pixel nearest tier valid " + s.id + "+" + t.id);
      }
    }
  }

  // Clearing both removes the owned keys, keeps the rest and reads back empty (fixed shape stays).
  const cleared = formats.choose(entry, base, { shape: "", tier: "" });
  if (other) assert.deepStrictEqual(cleared[other.key], other.value, label + " other key survives clear");
  for (const k of keys) assert.ok(!(k in cleared), label + " cleared key " + k);
  assert.doesNotThrow(() => build(entry, cleared), label + " cleared options build");
  const curClear = formats.current(entry, cleared);
  if (entry.fixedAspectRatio) {
    assert.strictEqual(curClear.shape, shapes.length > 0 ? shapes[0].id : "", label + " fixed shape stays");
  } else {
    assert.strictEqual(curClear.shape, "", label + " cleared shape");
  }
  assert.strictEqual(curClear.tier, "", label + " cleared tier");

  // No cached array is shared: callers may mutate what they get.
  const again = formats.shapesFor(entry);
  if (shapes.length > 0) again[0].id = "MUTATED";
  assert.deepStrictEqual(formats.shapesFor(entry).map((x) => x.id), shapes.map((x) => x.id), label + " shapesFor returns fresh copies");
  const tiersAgain = formats.tiersFor(entry);
  if (tiersAgain.length > 0) tiersAgain[0].id = "MUTATED";
  assert.deepStrictEqual(formats.tiersFor(entry).map((x) => x.id), tiers.map((x) => x.id), label + " tiersFor returns fresh copies");
}

const OPENCODE_MODELS = [
  {
    id: "gpt-image-2.5-sunburst", providerID: "opencode", name: "GPT Image 2.5 Sunburst", type: "image",
    enabled: true, status: "available", capabilities: { input: ["text", "image/png"], output: ["image/png"] },
    variants: [{ id: "default" }],
  },
  {
    id: "tuned-image", providerID: "opencode", name: "Tuned image", type: "image", enabled: true,
    capabilities: { aspect_ratio: true, aspect_ratios: ["1:1", "4:5", "16:9", "auto"], resolutions: ["1k", "2k"] },
  },
  {
    id: "veo-3.1", providerID: "google", name: "Veo 3.1", type: "video", enabled: true,
    capabilities: { input: ["text", "image/jpeg"], output: ["video/mp4"] }, variants: [{ id: "fast" }],
  },
  {
    id: "tuned-video", providerID: "opencode", name: "Tuned video", type: "video", enabled: true,
    capabilities: { aspect_ratios: ["9:16", "16:9", "auto", "32:9"], resolutions: ["480p", "720p", "4k"], durations: [5, 10, 20] },
  },
];

console.log("formats: lib/formats.js\n");

test("walk the whole catalog: every image/video model and every example id", () => {
  const all = catalog.listCatalog({});
  let models = 0;
  for (const e of all) {
    if (e.kind !== "image" && e.kind !== "video") continue;
    for (const id of e.examples) {
      const entry = catalog.catalogEntry(e.provider, e.kind, id);
      assert.ok(entry, "expected catalog entry for " + e.provider + " " + e.kind + " " + id);
      checkEntry(entry, e.provider + " " + e.kind + " " + id);
      models += 1;
    }
  }
  assert.ok(models >= 40, "walked only " + models + " models");
});

test("OpenCode models through setOpenCodeModels use their capability lists", () => {
  const count = catalog.setOpenCodeModels(OPENCODE_MODELS);
  assert.strictEqual(count, OPENCODE_MODELS.length, "normalized OpenCode models");
  const list = catalog.listCatalog({ provider: "opencode" });
  assert.strictEqual(list.length, OPENCODE_MODELS.length, "OpenCode catalog entries");
  for (const e of list) {
    const entry = catalog.catalogEntry(e.provider, e.kind, e.model);
    assert.ok(entry, "OpenCode entry " + e.model);
    checkEntry(entry, "opencode " + e.kind + " " + e.model);
  }
  const tuned = catalog.catalogEntry("opencode", "image", "opencode/tuned-image");
  assert.deepStrictEqual(formats.shapesFor(tuned).map((s) => s.id), ["1:1", "4:5", "16:9"], "capability shapes");
  assert.deepStrictEqual(formats.tiersFor(tuned).map((t) => t.id), ["1K", "2K"], "capability tiers");
  const tunedVideo = catalog.catalogEntry("opencode", "video", "opencode/tuned-video");
  assert.deepStrictEqual(formats.shapesFor(tunedVideo).map((s) => s.id), ["9:16", "16:9", "32:9"], "custom ratio kept, auto dropped");
  assert.deepStrictEqual(formats.tiersFor(tunedVideo).map((t) => t.label), ["480p", "720p", "4K"], "video tiers");
  catalog.setOpenCodeModels([]);
});

test("shapesFor: midjourney free text ratio and z-image-pro width/height", () => {
  const mj = catalog.catalogEntry("reapi", "image", "midjourney");
  const shapes = formats.shapesFor(mj);
  assert.strictEqual(shapes.length, 13);
  assert.deepStrictEqual(shapes.find((s) => s.id === "16:9").options, { aspect_ratio: "16:9" });
  assert.deepStrictEqual(formats.keysOf(mj), ["aspect_ratio", "size"], "the size alias is owned too");
  assert.strictEqual(formats.current(mj, { size: "16:9" }).shape, "16:9", "alias is read back");
  const chose = formats.choose(mj, { size: "16:9", quality: 2 }, { shape: "9:16", tier: "" });
  assert.deepStrictEqual(chose, { quality: 2, aspect_ratio: "9:16" }, "alias replaced, other key kept");

  const z = catalog.catalogEntry("reapi", "image", "z-image-pro");
  const zShapes = formats.shapesFor(z);
  assert.strictEqual(zShapes.length, 13);
  for (const s of zShapes) {
    assert.ok(s.options.width >= 256 && s.options.width <= 2560 && s.options.height >= 256 && s.options.height <= 2560, "z bounds " + s.id);
    assert.ok(Math.abs(s.options.width / s.options.height - s.w / s.h) < 1e-9, "z exact ratio " + s.id);
  }
  assert.deepStrictEqual(formats.keysOf(z), ["width", "height"]);
  const zRes = formats.choose(z, { seed: 7 }, { shape: "16:9", tier: "" });
  assert.deepStrictEqual(zRes, { seed: 7, width: 1024, height: 576 });
  assert.deepStrictEqual(formats.current(z, zRes), { shape: "16:9", tier: "" });
});

test("shapesFor/tiersFor: gpt-image pixels, doubao mixed resolution, fixed square", () => {
  // CometAPI gpt-image: enum pixel sizes carry both shape and tier.
  const gptEnum = catalog.catalogEntry("cometapi", "image", "gpt-image-2");
  assert.deepStrictEqual(formats.shapesFor(gptEnum).map((s) => s.id), ["1:1", "2:3", "3:2", "9:16", "16:9"]);
  assert.strictEqual(formats.shapesFor(gptEnum).find((s) => s.id === "9:16").options.size, "2160x3840");
  assert.deepStrictEqual(formats.shapesFor(gptEnum).find((s) => s.id === "16:9").options, { size: "2048x1152" });
  assert.deepStrictEqual(formats.tiersFor(gptEnum).map((t) => t.id), ["1K", "2K", "4K"]);
  assert.deepStrictEqual(formats.keysOf(gptEnum), ["size"]);
  const combo = formats.choose(gptEnum, { quality: "high", size: "1024x1024" }, { shape: "16:9", tier: "4K" });
  assert.deepStrictEqual(combo, { quality: "high", size: "3840x2160" });
  assert.deepStrictEqual(formats.current(gptEnum, combo), { shape: "16:9", tier: "4K" });
  // 3:2 only exists at 1536x1024 (2K): asking 1K falls to the nearest that builds.
  const near = formats.choose(gptEnum, {}, { shape: "3:2", tier: "1K" });
  assert.deepStrictEqual(formats.current(gptEnum, near), { shape: "3:2", tier: "2K" });

  // reAPI gpt-image: free WIDTHxHEIGHT text carries both.
  const gptText = catalog.catalogEntry("reapi", "image", "gpt-image-2.4");
  assert.deepStrictEqual(formats.tiersFor(gptText).map((t) => t.id), ["1K", "2K", "4K"]);
  const free = formats.choose(gptText, { quality: "high" }, { shape: "1:1", tier: "4K" });
  assert.deepStrictEqual(free, { quality: "high", size: "3840x3840" });
  assert.deepStrictEqual(formats.current(gptText, free), { shape: "1:1", tier: "4K" });

  // doubao-seedream-5-5: resolution mixes pixel shapes and tier names.
  const doubao = catalog.catalogEntry("reapi", "image", "doubao-seedream-5-5");
  assert.deepStrictEqual(formats.shapesFor(doubao).map((s) => s.id), ["1:1", "9:16", "16:9"]);
  assert.deepStrictEqual(formats.shapesFor(doubao).find((s) => s.id === "16:9").options, { resolution: "3840x2160" });
  assert.deepStrictEqual(formats.tiersFor(doubao).map((t) => t.label), ["1K", "1.5K", "2K"]);
  assert.deepStrictEqual(formats.keysOf(doubao), ["resolution"]);
  assert.deepStrictEqual(formats.choose(doubao, { background: "auto" }, { shape: "16:9", tier: "2K" }), { background: "auto", resolution: "3840x2160" });
  assert.deepStrictEqual(formats.choose(doubao, {}, { shape: "", tier: "2K" }), { resolution: "2K" });

  // Fixed square: one shape, no option to send.
  const fixed = catalog.catalogEntry("cometapi", "image", "gpt-image-2.6-flare");
  assert.deepStrictEqual(formats.shapesFor(fixed), [{ id: "1:1", w: 1, h: 1, options: {} }]);
  assert.deepStrictEqual(formats.tiersFor(fixed), []);
  assert.deepStrictEqual(formats.keysOf(fixed), []);
  assert.deepStrictEqual(formats.choose(fixed, { quality: "high" }, { shape: "16:9", tier: "" }), { quality: "high" });
  assert.deepStrictEqual(formats.current(fixed, { quality: "high" }), { shape: "1:1", tier: "" });
});

test("models with no shape control return empty shapes and hide no option", () => {
  const empties = [];
  for (const e of catalog.listCatalog({})) {
    if (e.kind === "speech") continue;
    for (const id of e.examples) {
      const entry = catalog.catalogEntry(e.provider, e.kind, id);
      if (formats.shapesFor(entry).length === 0) empties.push(e.provider + " " + e.kind + " " + id);
    }
  }
  assert.deepStrictEqual(empties.sort(), [
    "cometapi image flux-1.1-pro",
    "cometapi image seedream-5-0-pro-260628",
    "reapi music suno-music",
    "reapi music suno-sounds",
    "reapi video midjourney-video",
  ]);
  for (const line of empties) {
    const parts = line.split(" ");
    const entry = catalog.catalogEntry(parts[0], parts[1], parts[2]);
    assert.deepStrictEqual(formats.keysOf(entry), [], line + " hides no option without shapes");
  }
  // A music entry keeps its controls visible (version stays an ordinary option).
  const song = catalog.catalogEntry("reapi", "music", "suno-music");
  assert.deepStrictEqual(formats.shapesFor(song), []);
  assert.deepStrictEqual(formats.tiersFor(song), []);
  assert.deepStrictEqual(formats.keysOf(song), []);
});

test("cached result follows a changed OpenCode capability list", () => {
  catalog.setOpenCodeModels([
    { id: "switcher", providerID: "opencode", type: "image", enabled: true, capabilities: { aspect_ratios: ["1:1", "16:9"], resolutions: ["1K"] } },
  ]);
  const first = catalog.catalogEntry("opencode", "image", "opencode/switcher");
  assert.deepStrictEqual(formats.shapesFor(first).map((s) => s.id), ["1:1", "16:9"]);
  assert.deepStrictEqual(formats.tiersFor(first).map((t) => t.label), ["1K"]);
  catalog.setOpenCodeModels([
    { id: "switcher", providerID: "opencode", type: "image", enabled: true, capabilities: { aspect_ratios: ["1:1", "9:16"], resolutions: ["2K"] } },
  ]);
  const second = catalog.catalogEntry("opencode", "image", "opencode/switcher");
  assert.deepStrictEqual(formats.shapesFor(second).map((s) => s.id), ["1:1", "9:16"], "cache refreshes on capability change");
  assert.deepStrictEqual(formats.tiersFor(second).map((t) => t.label), ["2K"]);
  catalog.setOpenCodeModels([]);
});

console.log("\n" + passed + " passed, " + failed + " failed");
if (failed > 0) process.exitCode = 1;
