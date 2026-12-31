"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const pickers = require("../lib/pickers");
const hostProps = require("./host-props.json");

const ALLOWED_ICONS = new Set([
  "outline-audio", "outline-hexagonal-warning", "outline-video", "play", "outline-trash", "check",
  "outline-photo", "outline-undo", "appearance", "arrow-left", "plus", "outline-dots", "pencil-line",
  "outline-copy", "close",
]);

const text = (content, props, ...args) => ({
  type: "text",
  props: props || {},
  text: args.reduce((s, a, i) => s.replace("{" + (i + 1) + "}", String(a)), String(content)),
  children: [],
});
const ui = new Proxy(
  {
    text,
    shimmer: text,
    spacer: () => ({ type: "spacer", props: {}, children: [] }),
    icon: (name, props) => ({ type: "icon", props: { ...props, name }, children: [] }),
  },
  {
    get: (own, type) => own[type] || ((props, children) => ({ type, props: props || {}, children: (children || []).filter(Boolean) })),
  },
);

const walk = (node, fn) => {
  if (!node) return;
  fn(node);
  (node.children || []).forEach((child) => walk(child, fn));
};
const all = (node, test) => {
  const out = [];
  walk(node, (n) => { if (test(n)) out.push(n); });
  return out;
};
const byKey = (node, key) => all(node, (n) => n.props.key === key)[0];
const words = (node) => all(node, (n) => n.type === "text").map((n) => n.text);
const T = (key, args, fallback) => fallback;

function editor(initial) {
  return {
    value: initial || "",
    Text() { return this.value; },
    SetText(v) { this.value = v; },
  };
}

function fakeApi(over) {
  const calls = [];
  const state = Object.assign({ kind: "image", provider: "reapi", model: "midjourney", draftValues: {}, refs: [], error: "" }, (over && over.state) || {});
  const api = {
    state,
    models: () => (over && over.models) || { query: "", editor: null, recent: [], groups: [] },
    pickModel: (provider, id) => calls.push(["pickModel", provider, id]),
    format: () => (over && over.format) || { shapes: [], tiers: [], shape: "", tier: "" },
    pickShape: (id) => calls.push(["pickShape", id]),
    pickTier: (id) => calls.push(["pickTier", id]),
    styles: () => (over && over.styles) || { items: [], none: true, weight: null, max: 1000, warning: "", adding: false, nameEditor: null, codeEditor: null, sv: "", error: "" },
    pickStyle: (key) => calls.push(["pickStyle", key]),
    setWeight: (n) => calls.push(["setWeight", n]),
    randomStyle: () => calls.push(["randomStyle"]),
    toggleAdd: () => calls.push(["toggleAdd"]),
    setSv: (v) => calls.push(["setSv", v]),
    saveStyle: () => calls.push(["saveStyle"]),
    controls: () => (over && over.controls) || [],
    setControl: (key, value) => calls.push(["setControl", key, value]),
    references: () => (over && over.references) || { items: [], roles: [], gallery: [], max: 0, full: false, urlEditor: null },
    addRef: (url) => calls.push(["addRef", url]),
    removeRef: (i) => calls.push(["removeRef", i]),
    setRole: (i, role) => calls.push(["setRole", i, role]),
  };
  return { api, calls };
}

function make(api) {
  const images = [];
  const imageFor = (path) => {
    images.push(path);
    return /missing/.test(path) ? null : { id: "img:" + path };
  };
  const view = pickers.create({ ui, t: T, api, imageFor, providerLabel: (p) => "Provider " + p, fields: {} });
  return { view, images };
}

function checkProps(node) {
  walk(node, (n) => {
    const allowed = hostProps[n.type];
    assert.ok(allowed, "unknown node type " + n.type);
    for (const prop of Object.keys(n.props)) {
      if (n.type === "icon" && prop === "name") {
        assert.ok(ALLOWED_ICONS.has(n.props.name), "icon name must already be used in lib: " + n.props.name);
        continue;
      }
      assert.ok(allowed.includes(prop), n.type + " has no prop " + prop);
    }
    if (n.props.role === "button") {
      assert.ok(n.props.key !== undefined, "pressable box needs key");
      assert.ok(n.props.label !== undefined && n.props.label !== "", "pressable box needs label");
      assert.equal(n.props.cursor, "pointer", "pressable box needs pointer cursor");
    }
  });
}

function modelData(empty) {
  const one = (provider, id, extra) => Object.assign({ key: provider + "/" + id, provider, id, name: "Model " + id, maker: "Maker", tags: ["refs", "audio"] }, extra || {});
  return {
    query: empty === "query" ? "zzz" : "",
    editor: editor(""),
    recent: empty ? [] : [one("reapi", "midjourney")],
    groups: empty === "all" ? [] : empty === "query" ? [] : [
      { provider: "reapi", label: "reAPI", items: [one("reapi", "midjourney"), one("reapi", "nano-banana-3")] },
      { provider: "cometapi", label: "Comet API", items: [one("cometapi", "gpt-image-2"), one("cometapi", "flux-1.1-pro", { maker: "", tags: [] })] },
      { provider: "empty", label: "Empty", items: [] },
    ],
  };
}

function formatData(empty) {
  if (empty) return { shapes: [], tiers: [], shape: "", tier: "" };
  return {
    shapes: [{ id: "16:9", w: 16, h: 9 }, { id: "9:16", w: 9, h: 16 }, { id: "1:1", w: 1, h: 1 }, { id: "21:9", w: 21, h: 9 }],
    shape: "16:9",
    tiers: [{ id: "1k", label: "1K" }, { id: "2k", label: "2K" }],
    tier: "",
  };
}

function styleData(mode) {
  const base = {
    items: mode === "empty" ? [] : [
      { key: "s1", name: "Foxes", thumb: "C:/t/1.png", active: true },
      { key: "s2", name: "Missing", thumb: "C:/t/missing.png", active: false },
      { key: "s3", name: "A very long style name that should truncate", thumb: "", active: false },
    ],
    none: mode === "empty",
    weight: mode === "empty" ? null : 300,
    max: 1000,
    warning: mode === "full" ? "Version 8.2 needs --sv 6" : "",
    adding: mode === "add",
    nameEditor: editor(""),
    codeEditor: editor(""),
    sv: "4",
    error: mode === "add" ? "Code is required" : "",
  };
  return base;
}

function controlData(empty) {
  if (empty) return [];
  return [
    { key: "speed", label: "Speed", type: "choice", value: "fast", values: ["relax", "fast", "turbo"], editor: null },
    { key: "quality", label: "Quality", type: "choice", value: undefined, values: ["auto", "low", "medium", "high", "ultra", "raw"], editor: null },
    { key: "raw", label: "Raw", type: "switch", value: true, values: [], min: undefined, max: undefined, step: undefined, editor: null },
    { key: "stylize", label: "Stylize", type: "number", value: 250, values: [], min: 0, max: 1000, step: 10, editor: editor("250"), hint: "0-1000" },
    { key: "duration", label: "Duration", type: "number", value: 5, values: [], min: 4, max: 30, step: 1, editor: null, hint: "4-30" },
    { key: "seed", label: "Seed", type: "number", value: undefined, values: [], min: 0, max: 4294967295, step: 1, editor: editor(""), hint: "42" },
    { key: "negative_prompt", label: "Negative prompt", type: "text", value: undefined, values: [], editor: editor(""), hint: "blurry" },
  ];
}

function refsData(mode) {
  if (mode === "empty") {
    return { items: [], roles: [{ value: "reference", label: "Reference" }], gallery: [], max: 4, full: false, urlEditor: editor("") };
  }
  const full = mode === "full";
  return {
    items: [
      { url: "https://x.example/a.png", role: "first_frame", kind: "image", path: "C:/r/a.png", label: "a.png" },
      { url: "https://x.example/b.mp4", role: "last_frame", kind: "video", path: "C:/r/missing.mp4", label: "b.mp4" },
    ],
    roles: [{ value: "first_frame", label: "First frame" }, { value: "last_frame", label: "Last frame" }],
    gallery: [
      { url: "https://x.example/g1.png", kind: "image", path: "C:/r/g1.png", label: "g1.png" },
      { url: "https://x.example/g2.mp3", kind: "music", path: "", label: "g2.mp3" },
      { url: "https://x.example/g3.mp4", kind: "video", path: "C:/r/missing.mp4", label: "g3.mp4" },
    ],
    max: 4,
    full: full,
    urlEditor: editor(""),
  };
}

test("model: full, empty, no match, long data; props valid; presses pick", () => {
  const fake = fakeApi({ models: modelData() });
  const { view } = make(fake.api);
  const tree = view.model({});
  checkProps(tree);
  assert.ok(byKey(tree, "nyx-pick-model-search"), "search field on top");
  const labels = all(tree, (n) => n.props.role === "button").map((n) => n.props.label);
  assert.ok(labels.includes("Model midjourney"));
  assert.ok(labels.includes("Model flux-1.1-pro"));
  assert.ok(words(tree).includes("reAPI"));
  assert.ok(words(tree).includes("Recent"));
  // Chosen row has a check, others do not.
  const chosenRows = all(tree, (n) => n.props.role === "button" && all(n, (c) => c.type === "icon" && c.props.name === "check").length > 0);
  assert.equal(chosenRows.length, 2, "recent and provider rows of the chosen model");
  const rows = all(tree, (n) => n.props.role === "button");
  rows.find((n) => n.props.key.startsWith("nyx-pick-model-row:reapi:midjourney")).props.onPress();
  assert.deepEqual(fake.calls[0], ["pickModel", "reapi", "midjourney"]);
  // Tags are quiet words.
  assert.ok(words(tree).includes("refs") && words(tree).includes("audio"));
  // Scrolls.
  assert.ok(all(tree, (n) => n.props.maxH === 340 && n.props.scrollY === true).length === 1);

  // No match: a clear line and a clear press.
  const none = fakeApi({ models: modelData("query") });
  const t2 = make(none.api).view.model({});
  checkProps(t2);
  assert.ok(words(t2).some((w) => /No models match/.test(w)));
  byKey(t2, "nyx-pick-model-clear").props.onPress();
  assert.equal(none.api.models().editor.Text(), "");

  // Completely empty.
  const empty = fakeApi({ models: modelData("all") });
  const t3 = make(empty.api).view.model({});
  checkProps(t3);
  assert.ok(words(t3).some((w) => /No provider is connected yet/.test(w)));

  // Long data and loading thumbs do not break.
  const long = modelData();
  long.groups[0].items = long.groups[0].items.concat(Array.from({ length: 40 }, (_, i) => ({ key: "reapi/m" + i, provider: "reapi", id: "m" + i, name: "Model " + i, maker: "Maker", tags: ["4k", "styles"] })));
  const t4 = make(fakeApi({ models: long }).api).view.model({});
  checkProps(t4);
});

test("format: tiles, Auto tiles, tiers; props valid; presses pick", () => {
  const fake = fakeApi({ format: formatData() });
  const tree = make(fake.api).view.format({});
  checkProps(tree);
  const tiles = all(tree, (n) => n.props.role === "button");
  assert.ok(byKey(tree, "nyx-pick-shape:auto"));
  assert.ok(byKey(tree, "nyx-pick-shape:16:9"));
  assert.ok(byKey(tree, "nyx-pick-shape:21:9"));
  assert.ok(words(tree).includes("Auto"));
  // The rectangle has the real proportion, inside 28 x 28.
  const tile = byKey(tree, "nyx-pick-shape:16:9");
  const rect = all(tile, (n) => n.type === "box" && n.props.border === "border-base")[0];
  assert.deepEqual([rect.props.w, rect.props.h], [28, 16]);
  byKey(tree, "nyx-pick-shape:9:16").props.onPress();
  byKey(tree, "nyx-pick-shape:auto").props.onPress();
  byKey(tree, "nyx-pick-tier:2k").props.onPress();
  byKey(tree, "nyx-pick-tier:auto").props.onPress();
  assert.deepEqual(fake.calls, [["pickShape", "9:16"], ["pickShape", ""], ["pickTier", "2k"], ["pickTier", ""]]);
  // Empty.
  const empty = make(fakeApi({ format: formatData(true) }).api).view.format({});
  checkProps(empty);
  assert.ok(words(empty).some((w) => /no format options/.test(w)));
});

test("style: grid with None, slider only with a style on, add form; props valid; presses call api", () => {
  const fake = fakeApi({ styles: styleData("full") });
  const tree = make(fake.api).view.style({});
  checkProps(tree);
  assert.ok(byKey(tree, "nyx-pick-style:none"));
  assert.ok(byKey(tree, "nyx-pick-style:s1"));
  assert.ok(byKey(tree, "nyx-pick-style-weight"), "strength slider is on with a style");
  byKey(tree, "nyx-pick-style:s2").props.onPress();
  byKey(tree, "nyx-pick-style:none").props.onPress();
  byKey(tree, "nyx-pick-style-weight").props.onChange({ numberValue: 400 });
  byKey(tree, "nyx-pick-style-random").props.onPress();
  byKey(tree, "nyx-pick-style-add").props.onPress();
  assert.deepEqual(fake.calls, [["pickStyle", "s2"], ["pickStyle", ""], ["setWeight", 400], ["randomStyle"], ["toggleAdd"]]);

  // No style on: no slider, no warning, None is active.
  const off = fakeApi({ styles: Object.assign(styleData("full"), { none: true, weight: null, warning: "" }) });
  const tOff = make(off.api).view.style({});
  checkProps(tOff);
  assert.equal(byKey(tOff, "nyx-pick-style-weight"), undefined);

  // Add form with an error.
  const add = fakeApi({ styles: styleData("add") });
  const tAdd = make(add.api).view.style({});
  checkProps(tAdd);
  assert.ok(byKey(tAdd, "nyx-pick-style-name"));
  assert.ok(byKey(tAdd, "nyx-pick-style-code"));
  byKey(tAdd, "nyx-pick-style-sv").props.onChange({ value: "6" });
  byKey(tAdd, "nyx-pick-style-save").props.onPress();
  byKey(tAdd, "nyx-pick-style-code").props.onSubmit();
  assert.deepEqual(add.calls, [["setSv", "6"], ["saveStyle"], ["saveStyle"]]);
  assert.ok(words(tAdd).some((w) => /Code is required/.test(w)));

  // Empty styles.
  const empty = fakeApi({ styles: styleData("empty") });
  const tEmpty = make(empty.api).view.style({});
  checkProps(tEmpty);
  assert.ok(words(tEmpty).some((w) => /No saved styles/.test(w)));
});

test("options: chips for few choices, select for many, switch, slider and field; Auto everywhere", () => {
  const fake = fakeApi({ controls: controlData() });
  const tree = make(fake.api).view.options({});
  checkProps(tree);
  assert.ok(byKey(tree, "nyx-pick-opt:speed:v:fast"), "chips for <= 5 values");
  assert.equal(byKey(tree, "nyx-pick-opt:speed"), undefined, "no select when chips are used");
  const quality = byKey(tree, "nyx-pick-opt:quality");
  assert.equal(quality.type, "select", "select for more than 5 values");
  assert.equal(quality.props.options[0].label, "Auto");
  assert.ok(byKey(tree, "nyx-pick-opt:raw"), "switch");
  assert.ok(byKey(tree, "nyx-pick-opt:raw:auto"), "switch has Auto");
  assert.equal(byKey(tree, "nyx-pick-opt:stylize").type, "slider", "range 0-1000 is one drag");
  assert.equal(byKey(tree, "nyx-pick-opt:duration").type, "slider", "range 4-30 is usable as a slider");
  assert.equal(byKey(tree, "nyx-pick-opt:seed").type, "field", "range 0..4294967295 is too wide for a slider");
  assert.equal(byKey(tree, "nyx-pick-opt:negative_prompt").type, "field", "text uses a field");

  byKey(tree, "nyx-pick-opt:speed:v:turbo").props.onPress();
  byKey(tree, "nyx-pick-opt:speed:auto").props.onPress();
  quality.props.onChange({ value: "high" });
  quality.props.onChange({ value: "" });
  byKey(tree, "nyx-pick-opt:raw").props.onChange({ checked: false });
  byKey(tree, "nyx-pick-opt:raw:auto").props.onPress();
  byKey(tree, "nyx-pick-opt:duration").props.onChange({ numberValue: 12 });
  const seed = byKey(tree, "nyx-pick-opt:seed");
  seed.props.editor.SetText("42");
  seed.props.onSubmit();
  assert.equal(byKey(tree, "nyx-pick-opt:seed:auto"), undefined, "nothing to undo yet");
  const filled = controlData();
  filled.find((one) => one.key === "seed").value = 42;
  const undo = make(fakeApi({ controls: filled }).api);
  const written = byKey(undo.view.options({}), "nyx-pick-opt:seed");
  written.props.editor.SetText("42");
  byKey(undo.view.options({}), "nyx-pick-opt:seed:auto").props.onPress();
  assert.equal(written.props.editor.Text(), "");
  assert.deepEqual(fake.calls, [
    ["setControl", "speed", "turbo"],
    ["setControl", "speed", undefined],
    ["setControl", "quality", "high"],
    ["setControl", "quality", undefined],
    ["setControl", "raw", false],
    ["setControl", "raw", undefined],
    ["setControl", "duration", 12],
    ["setControl", "seed", "42"],
  ]);

  const none = make(fakeApi({ controls: controlData(true) }).api).view.options({});
  checkProps(none);
  assert.ok(words(none).some((w) => /no extra options/.test(w)));
});

function refsCheck(mode) {
  const fake = fakeApi({ references: refsData(mode) });
  const tree = make(fake.api).view.refs({});
  checkProps(tree);
  return { fake, tree };
}

test("refs: chosen thumbs with remove and role, gallery grid, URL field; full and empty states", () => {
  const { fake, tree } = refsCheck("part");
  assert.ok(byKey(tree, "nyx-pick-ref:0") && byKey(tree, "nyx-pick-ref:1"));
  assert.ok(all(tree, (n) => n.type === "image" && n.props.w === 72).length >= 1, "72 pt thumbnails");
  assert.ok(all(tree, (n) => n.props.maxH === 260 && n.props.scrollY === true).length === 1, "gallery scrolls");
  byKey(tree, "nyx-pick-ref-remove:1").props.onPress();
  byKey(tree, "nyx-pick-ref-role:0").props.onChange({ value: "last_frame" });
  byKey(tree, "nyx-pick-ref-gallery:0").props.onPress();
  const field = byKey(tree, "nyx-pick-ref-url");
  field.props.editor.SetText("  https://x.example/new.png  ");
  field.props.onSubmit();
  assert.equal(field.props.editor.Text(), "", "Enter clears the field after Add");
  field.props.editor.SetText("https://x.example/button.png");
  byKey(tree, "nyx-pick-ref-add").props.onPress();
  byKey(tree, "nyx-pick-ref-add").props.onPress();
  assert.deepEqual(fake.calls, [
    ["removeRef", 1],
    ["setRole", 0, "last_frame"],
    ["addRef", "https://x.example/g1.png"],
    ["addRef", "https://x.example/new.png"],
    ["addRef", "https://x.example/button.png"],
  ]);

  // Not full: roles with several values still show, no full line.
  const part = refsCheck("part");
  assert.ok(byKey(part.tree, "nyx-pick-ref-role:0"));
  assert.ok(!words(part.tree).some((w) => /limit reached/.test(w)));

  // Full: it says so, and Add and gallery picks do not add.
  const full = refsCheck("full");
  assert.ok(words(full.tree).some((w) => /limit reached/.test(w)));
  assert.equal(byKey(full.tree, "nyx-pick-ref-add").props.disabled, true);
  const f = byKey(full.tree, "nyx-pick-ref-url");
  f.props.editor.SetText("https://x.example/x.png");
  f.props.onSubmit();
  byKey(full.tree, "nyx-pick-ref-gallery:0").props.onPress();
  assert.equal(full.fake.calls.length, 0, "full bars every add");

  // Empty: both empty lines, one role hides the select.
  const empty = refsCheck("empty");
  assert.ok(words(empty.tree).some((w) => /No references yet/.test(w)));
  assert.ok(words(empty.tree).some((w) => /gallery is empty/.test(w)));
  assert.equal(byKey(empty.tree, "nyx-pick-ref-role:0"), undefined);

  // Long gallery still draws.
  const long = refsData("part");
  long.gallery = Array.from({ length: 50 }, (_, i) => ({ url: "https://x.example/g" + i + ".png", kind: i % 2 ? "image" : "video", path: "C:/r/g" + i + ".png", label: "g" + i }));
  const tLong = make(fakeApi({ references: long }).api).view.refs({});
  checkProps(tLong);
});
