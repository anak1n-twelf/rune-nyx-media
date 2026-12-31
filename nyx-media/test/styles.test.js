"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const panel = require("../lib/panel");
const sref = require("../lib/sref");
const followups = require("../lib/followups");

const NOW = 1800000000000;
const text = (content, props, ...args) => ({ type: "text", props: props || {}, text: args.reduce((s, a, i) => s.replace("{" + (i + 1) + "}", String(a)), String(content)), children: [] });
const ui = new Proxy({ text, shimmer: text, spacer: () => ({ type: "spacer", props: {}, children: [] }), icon: (name, props) => ({ type: "icon", props: { ...props, name }, children: [] }) }, {
  get: (own, type) => own[type] || ((props, children) => ({ type, props: props || {}, children: (children || []).filter(Boolean) })),
});
const walk = (node, fn) => { fn(node); (node.children || []).forEach((child) => walk(child, fn)); };
const all = (node, test) => { const out = []; walk(node, (n) => { if (test(n)) out.push(n); }); return out; };
const byKey = (node, key) => all(node, (n) => n.props.key === key)[0];
const byText = (node, word) => all(node, (n) => n.props.text === word || n.props.label === word)[0];
const words = (node) => all(node, (n) => n.type === "text").map((n) => n.text);
const T = (key, args, fallback) => fallback;

function job(extra) {
  return Object.assign({
    provider: "reapi", jobId: "task_1", kind: "image", model: "midjourney", state: "completed", createdAt: NOW - 60000, finishedAt: NOW,
    prompt: "a fox --sref 777", files: ["C:\\m\\1.png", "C:\\m\\2.png", "C:\\m\\3.png", "C:\\m\\4.png"],
    artifacts: [1, 2, 3, 4].map((n) => "https://cdn.example.com/" + n + ".png"),
    retryRequest: { kind: "image", model: "midjourney", prompt: "a fox --sref 777", options: { speed: "turbo" } },
  }, extra);
}

function setup(jobs, extra) {
  let raw = "[]";
  let prefs = {};
  const calls = { menus: [], studio: [], follow: [], removed: [] };
  let pick = null;
  const view = panel.create(Object.assign({
    ui, t: T, now: () => NOW,
    images: { FromEncoded: (b) => "img:" + b, State: () => ({ status: "loaded", width: 100, height: 100 }), FromSvg: () => "svg", Release: () => {} },
    requestImage: (path, done, size) => done(size === "full" ? "full:" + path : path, false, { width: 1024, height: 2048 }),
    theme: { Resolve: () => "#808080ff", IsDark: () => true, Current: () => ({ id: "t" }) },
    system: { CopyText: () => {}, Reveal: () => {} },
    watcher: { list: () => jobs, remove: (p, id) => calls.removed.push(id), clearFinished: () => 0 },
    prefs: { get: () => prefs, set: (next) => { prefs = next; } },
    menu: (spec) => { calls.menus.push(spec); return Promise.resolve(pick); },
    openStudio: (opts) => calls.studio.push(opts),
    followup: (one, index, id) => calls.follow.push([one.jobId, index, id]),
    styleRefs: { get: () => raw, set: (next) => { raw = next; } },
    useAsStyle: (one) => calls.style = one,
    createEditor: (initial) => ({ value: initial || "", Text() { return this.value; }, SetText(v) { this.value = v; } }),
  }, extra || {}));
  return { calls, draw: (props) => view.render(null, Object.assign({ width: 420 }, props)), choose: (id) => { pick = id; }, prefs: () => prefs, styles: () => sref.normalizeLibrary(raw) };
}

test("sref: the strength is read, written and removed", () => {
  assert.equal(sref.readWeight("a --sw 250 --ar 1:1"), 250);
  assert.equal(sref.readWeight("a --sword 3"), null);
  assert.equal(sref.withWeight("a --sw 250 --sref 1", 40), "a --sref 1 --sw 40");
  assert.equal(sref.withWeight("a --sw 250", 100), "a");
  assert.equal(sref.withWeight("a", 0), "a --sw 0");
  assert.throws(() => sref.withWeight("a", 1001));
});

test("sref: styles are found in the history, a random one by the code the provider gave it", () => {
  const found = sref.discover([
    job({ jobId: "old" }),
    job({ jobId: "r", prompt: "b --sref random", retryRequest: { prompt: "b --sref random" }, wirePrompt: "b --sref 4242 --v 8.2", files: ["C:\\m\\r.png"] }),
    job({ jobId: "url", prompt: "c --sref https://x.example/a.png", retryRequest: null }),
    job({ jobId: "new", state: "failed", files: [] }),
  ]);
  assert.deepEqual(found.map((f) => [f.code, f.count, f.files.length]), [["777", 2, 4], ["4242", 1, 1]]);
});

test("sref: a style keeps the path of its picture, and never a URL", () => {
  assert.equal(sref.upsertStyle([], { name: "a", code: "1", thumb: "C:\\m\\1.png" })[0].thumb, "C:\\m\\1.png");
  assert.equal(sref.upsertStyle([], { name: "a", code: "1", thumb: "https://x/1.png" })[0].thumb, undefined);
});

test("follow-ups: only of a finished Midjourney image, with its place, speed and price", () => {
  const list = followups.list(job(), 2);
  assert.deepEqual(list.find((i) => i.id === "vary-subtle").request.options, { task_id: "task_1", action: "low_variation", index: 3, speed: "turbo" });
  assert.equal(list.find((i) => i.id === "vary-subtle").usd, 0.115);
  assert.equal(list.find((i) => i.id === "reroll").request.options.index, undefined);
  assert.deepEqual(list.find((i) => i.id === "animate").request.options, { task_id: "task_1", index: 2 });
  assert.equal(followups.list(job({ model: "gpt-image-2.6" }), 0).length, 0);
  assert.equal(followups.list(job({ state: "failed" }), 0).length, 0);
  assert.equal(followups.list(job({ provider: "local" }), 0).length, 0);
  // One file was not saved: places no longer match, so only what needs no place is left.
  assert.deepEqual(followups.list(job({ files: ["C:\\m\\1.png"] }), 0).map((i) => i.id), ["reroll"]);
});

test("follow-ups: every request is one the builder accepts", () => {
  const providers = require("../lib/providers");
  for (const item of followups.list(job(), 0)) providers.buildRequest(item.request);
});

test("detail: a press on one of four opens that one, large, and its actions are about it", () => {
  const p = setup([job()]);
  const cells = all(p.draw(), (n) => n.props.role === "button" && n.children[0] && n.children[0].type === "image");
  assert.equal(cells.length, 4);
  cells[2].props.onPress();
  let tree = p.draw();
  assert.equal(all(tree, (n) => n.type === "image" && n.props.fit === "contain")[0].props.image, "img:full:C:\\m\\3.png");
  byKey(tree, "nyx-viewer-layout-right").props.onPress();
  tree = p.draw();
  assert.ok(words(tree).includes("1024 × 2048"));
  byText(tree, "Use as style").props.onPress();
  assert.deepEqual(p.calls.style.artifacts, ["https://cdn.example.com/3.png"]);
  byKey(tree, "film:0").props.onPress();
  tree = p.draw();
  assert.equal(all(tree, (n) => n.type === "image" && n.props.fit === "contain")[0].props.image, "img:full:C:\\m\\1.png");
  // A follow-up is a draft in the list: the detail makes way for it.
  byKey(tree, "followup:upscale").props.onPress();
  assert.deepEqual(p.calls.follow, [["task_1", 0, "upscale"]]);
  assert.ok(!byKey(p.draw(), "film:0"));
});

test("detail: at full screen the picture takes the height the panel leaves free", () => {
  const p = setup([job()]);
  byText(p.draw(), "Details").props.onPress();
  const high = (props) => all(p.draw(props), (n) => n.type === "image" && n.props.fit === "contain")[0].props.h;
  // 56 over it, 84 for its strip and 190 for the composer that floats over the foot.
  assert.equal(high({ width: 1400, height: 1200 }), 870);
  assert.equal(high({ width: 1400, height: 700 }), 370);
  assert.equal(high({ width: 1400, height: 400 }), 280, "never less than this");
  assert.equal(high({ width: 420, height: 1200 }), high({ width: 420, height: 700 }), "beside the chat it is as before");
});

test("detail: the arrows walk the view it was opened from", () => {
  const p = setup([job({ jobId: "a", prompt: "first" }), job({ jobId: "b", prompt: "second" })]);
  byText(p.draw(), "Details").props.onPress();
  assert.ok(words(p.draw()).includes("a fox --sref 777"));
  assert.equal(byText(p.draw(), "Previous").props.disabled, true);
  byText(p.draw(), "Next").props.onPress();
  assert.equal(byText(p.draw(), "Next").props.disabled, true);
});

test("menus: what is seldom needed is in them, and does its thing", async () => {
  const p = setup([job()]);
  const tree = p.draw();
  assert.equal(byText(tree, "Remove from the list"), undefined);
  p.choose("dismiss");
  byKey(tree, "more:row:reapi:task_1").props.onPress();
  await null; await null;
  assert.deepEqual(p.calls.removed, ["task_1"]);
  const ids = p.calls.menus[0].items.map((i) => i.id || i.kind);
  assert.deepEqual(ids, ["copyPrompt", "copyId", "separator", "dismiss", "delete"]);
  p.choose("state:completed");
  byKey(tree, "nyx-filter").props.onPress();
  await null; await null;
  assert.equal(p.prefs().state, "completed");
  assert.ok(byText(p.draw(), "Ready ×"), "an active filter is on show, to take it away");
});

test("styles: found, saved with a picture, renamed and used", () => {
  const p = setup([job()]);
  byKey(p.draw(), "nyx-open-styles").props.onPress();
  let tree = p.draw();
  assert.ok(words(tree).includes("--sref 777"));
  all(tree, (n) => n.type === "button" && n.props.text === "Save")[0].props.onPress();
  assert.deepEqual(p.styles().map((s) => [s.name, s.code, s.thumb]), [["Style 777", "777", "C:\\m\\1.png"]]);
  tree = p.draw();
  byKey(tree, "nyx-style-name").props.editor.SetText("Foxes");
  byKey(tree, "nyx-style-save").props.onPress();
  assert.equal(p.styles()[0].name, "Foxes");
  assert.equal(p.styles()[0].thumb, "C:\\m\\1.png");
  all(p.draw(), (n) => n.type === "button" && n.props.text === "Use")[0].props.onPress();
  assert.deepEqual(p.calls.studio[0], { kind: "image", provider: "reapi", model: "midjourney", prompt: "--sref 777" });
  byKey(p.draw(), "nyx-styles-back").props.onPress();
  assert.ok(byKey(p.draw(), "nyx-open-styles"));
});

test("styles: a job's own style is saved from its detail, with the picture on show", () => {
  const p = setup([job()]);
  all(p.draw(), (n) => n.props.role === "button" && n.children[0] && n.children[0].type === "image")[1].props.onPress();
  byKey(p.draw(), "nyx-viewer-layout-right").props.onPress();
  byKey(p.draw(), "nyx-style-keep").props.onPress();
  assert.equal(p.styles()[0].thumb, "C:\\m\\2.png");
  assert.ok(byKey(p.draw(), "nyx-styles"));
});

test("studio data: prices follow the options, and unknown ones have none", () => {
  const prices = require("../lib/prices");
  assert.equal(prices.money(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney", options: { speed: "turbo" } })), "0.115");
  assert.equal(prices.usdOf({ provider: "reapi", kind: "image", model: "midjourney", options: { speed: "warp" } }), null);
  assert.equal(prices.money(prices.usdOf({ provider: "reapi", kind: "image", model: "doubao-seedream-5-5", options: { image_urls: ["https://cdn.example.com/a.png"] } })), "0.037");
  assert.equal(prices.usdOf(null), null);
});

test("a draft that goes on from an image shows that image and says what it does", () => {
  const next = followups.list(job(), 1).find((one) => one.id === "upscale");
  const draft = { provider: "reapi", jobId: "draft-1", draftId: "draft-1", kind: "image", model: "midjourney", state: "approval", createdAt: NOW, prompt: "a fox", request: next.request };
  const p = setup([job(), draft]);
  const card = byKey(p.draw(), "job:reapi:draft-1");
  assert.equal(all(card, (n) => n.type === "image")[0].props.image, "img:C:\\m\\2.png");
  assert.ok(words(card).includes("Upscale · Image 2 · turbo"), words(card).join(" | "));
  for (const one of followups.list(job(), 1)) {
    const read = followups.read({ model: one.request.model, request: one.request });
    assert.equal(read.id, one.id);
    assert.equal(read.index, one.id === "reroll" ? null : 1);
  }
});
