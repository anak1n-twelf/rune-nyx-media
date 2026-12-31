"use strict";

// The designs of a generation in the chat: every one says the progress, keeps the pictures' room, and the choice is
// saved and used. No host, no network.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const inline = require("../lib/inline");
const reveal = require("../lib/reveal");
const panel = require("../lib/panel");

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log("ok   " + name);
  } catch (err) {
    failed += 1;
    console.log("FAIL " + name + "\n     " + (err && err.stack ? err.stack : err));
  }
}

const allowed = JSON.parse(fs.readFileSync(path.join(__dirname, "host-props.json"), "utf8"));
const ui = new Proxy({}, {
  get(_t, name) {
    if (name === "hex") return (v) => v;
    if (name === "text" || name === "shimmer") return (fmt, props, ...v) => ({ type: String(name), props: props || {}, text: fmt.replace("{1}", String(v[0])) });
    if (name === "icon") return (icon, props) => ({ type: "icon", props: props || {}, icon });
    return (props, children) => ({ type: String(name), props: props || {}, children: children || [] });
  },
});
function walk(node, visit) {
  if (Array.isArray(node)) return node.forEach((one) => walk(one, visit));
  if (!node || typeof node !== "object") return;
  visit(node);
  walk(node.children, visit);
}
const find = (tree, want) => { const out = []; walk(tree, (n) => { if (want(n)) out.push(n); }); return out; };
const words = (tree) => find(tree, (n) => n.text !== undefined).map((n) => n.text);
function checkProps(tree) {
  walk(tree, (n) => {
    for (const [key, value] of Object.entries(n.props)) {
      assert.notEqual(value, undefined, n.type + "." + key + " is undefined");
      if (allowed[n.type]) assert.ok(allowed[n.type].includes(key), n.type + " does not take " + key);
    }
  });
}

const memo = { Memo: (_k, _v, fn) => fn() };
function make(jobs, style, over) {
  return panel.create(Object.assign({
    ui,
    images: { FromEncoded: (b) => "img:" + b, State: () => ({ status: "loaded", width: 1000, height: 1000 }), FromSvg: (svg) => "svg:" + svg.length, Release: () => {} },
    requestImage: (file, done) => done(file, false, { width: 1024, height: 1024 }),
    t: (_k, _a, fallback) => fallback,
    watcher: { list: () => jobs, adoptSession: () => {}, stopWatching: () => {}, retry: () => {} },
    theme: { IsDark: () => true },
    now: () => 100000,
    showPanel: () => {},
    chatStyle: () => style,
  }, over));
}
const draw = (view) => view.renderReply(memo, { sessionId: "s", messageId: "m" }, { from: 0, to: 500 });
const job = (more) => Object.assign({ provider: "reapi", jobId: "j1", kind: "image", model: "midjourney-v9", prompt: "dunes", state: "watching", createdAt: 60000, askedAt: 100, sessionId: "s", aspect: 1.33, progress: 42, files: [] }, more);

for (const style of inline.STYLES) {
  test(style + ": a running job says its measured percentage, in props the host takes", () => {
    const tree = draw(make([job()], style));
    checkProps(tree);
    assert.ok(words(tree).includes("42%"), words(tree).join(" | "));
  });
  test(style + ": the four pictures show once they are saved", () => {
    const tree = draw(make([job({ state: "completed", finishedAt: 90000, files: [1, 2, 3, 4].map((n) => n + ".png") })], style));
    checkProps(tree);
    assert.equal(find(tree, (n) => n.type === "image" && /^img:/.test(n.props.image)).length, 4);
  });
}

test("an estimate keeps its ~ in every design", () => {
  for (const style of inline.STYLES) assert.ok(words(draw(make([job({ progress: undefined })], style))).some((w) => /^~\d+%$/.test(w)), style);
});

test("an approval shows the prompt, the cost line and both buttons, whatever the design", () => {
  for (const style of inline.STYLES) {
    const tree = draw(make([job({ state: "approval", jobId: "d1", draftId: "d1", request: { prompt: "dunes", options: { sref: "https://example.com/a.png" } } })], style));
    checkProps(tree);
    const buttons = find(tree, (n) => n.type === "button").map((n) => n.props.text);
    assert.ok(buttons.includes("Generate") && buttons.includes("Cancel"), style + ": " + buttons);
    assert.ok(words(tree).includes("dunes"), style);
    assert.ok(words(tree).some((w) => /Estimated cost/.test(w)), style);
    assert.ok(words(tree).some((w) => /example\.com/.test(w)), style + " names what is sent");
  }
});

test("every other end says what happened, and a possible charge is never hidden", () => {
  for (const state of ["failed", "timeout", "error", "unknown", "stopped", "cancelled"]) {
    const tree = draw(make([job({ state, finishedAt: 90000, error: "HTTP 402 insufficient balance" })], "dots"));
    checkProps(tree);
    assert.ok(words(tree).length > 0, state);
    if (state === "unknown") assert.ok(words(tree).some((w) => /may have made and charged/.test(w)));
    if (state === "stopped") assert.ok(words(tree).some((w) => /may still finish or be charged/.test(w)));
  }
});

test("sound is one line while it is made, and its tracks after", () => {
  const song = { kind: "music", model: "suno-music" };
  const running = draw(make([job(song)], "mist"));
  checkProps(running);
  assert.equal(find(running, (n) => n.props.key === "nyx-mark").length, 1);
  checkProps(draw(make([job(Object.assign({ state: "completed", finishedAt: 90000 }, song, { files: ["a.mp3"] }))], "mist")));
});

test("files still being saved keep the room, and ones that never came say so", () => {
  const late = { state: "completed", saveState: "saving" };
  assert.ok(words(draw(make([job(Object.assign({ finishedAt: 90000 }, late))], "dots"))).includes("100%"));
  const lost = draw(make([job({ state: "completed", finishedAt: 90000, downloadError: "disk full" })], "dots"));
  assert.ok(words(lost).some((w) => /disk full/.test(w)), words(lost).join(" | "));
});

test("the frame keeps its key from the draft to the pictures", () => {
  const keyOf = (one) => find(draw(make([one], "dots")), (n) => /^nyx-inline:/.test(String(n.props.key)))[0].props.key;
  const first = keyOf(job({ state: "approval", jobId: "d1", draftId: "d1", request: { prompt: "dunes" } }));
  assert.equal(keyOf(job({ jobId: "real", draftId: "d1" })), first);
  assert.equal(keyOf(job({ jobId: "real", draftId: "d1", state: "completed", finishedAt: 90000, files: ["1.png"] })), first);
});

test("how many pictures will come: asked for, brought last time, or usual", () => {
  const base = { provider: "reapi", kind: "image", model: "gpt-image" };
  assert.equal(inline.countOf(Object.assign({ request: { options: { n: 3 } } }, base), []), 3);
  assert.equal(inline.countOf(base, []), 1);
  assert.equal(inline.countOf(Object.assign({}, base, { model: "midjourney-v9" }), []), 4);
  assert.equal(inline.countOf(Object.assign({}, base, { model: "midjourney-v9", retryRequest: { options: { action: "upscale" } } }), []), 1);
  assert.equal(inline.countOf(base, [Object.assign({ state: "completed", finishedAt: 1, files: ["a", "b"] }, base)]), 2);
  assert.equal(inline.countOf({ kind: "video" }, []), 1);
});

test("the room is the pictures' own size", () => {
  const four = inline.boxesOf(inline.plan(4, 1));
  assert.equal(four.list.length, 4);
  assert.equal(four.w, 520);
  assert.equal(four.h, 520);
  assert.equal(inline.plan(4, 1.4).across, 4);
});

test("the dots: more of them with the progress, all of them at the end, never outside a picture", () => {
  const room = inline.boxesOf(inline.plan(4, 1.33));
  const spec = (percent) => ({ look: "dots", seed: "a", w: room.w, h: room.h, pitch: 10, boxes: room.list, percent, dark: true });
  const cells = reveal.layoutOf(spec(0));
  for (const cell of cells) assert.ok(room.list.some((b) => cell.x > b.x && cell.x < b.x + b.w && cell.y > b.y && cell.y < b.y + b.h));
  const grown = (percent) => (reveal.dotSvg(spec(percent), cells, false).match(/r="2\.70"/g) || []).length;
  assert.ok(grown(0) === 0 && grown(30) < grown(60) && grown(100) === cells.length, [grown(0), grown(30), grown(60), grown(100), cells.length].join());
});

test("the outline goes round once", () => {
  const all = inline.framePath(520, 200, 10, 1);
  assert.ok(Math.hypot(all[0][0] - all.at(-1)[0], all[0][1] - all.at(-1)[1]) < 0.01);
  assert.ok(inline.framePath(520, 200, 10, 0.1).every((p) => p[1] <= 1.01), "it starts along the top");
});

test("the buttons of a line come with the pointer, and leave its room to the text", () => {
  const view = make([job({ state: "completed", finishedAt: 90000, files: ["1.png"] })], "dots");
  const buttons = () => find(draw(view), (n) => n.type === "button" || n.type === "iconButton").map((n) => n.props.text || n.props.label);
  const frame = () => find(draw(view), (n) => /^nyx-inline:/.test(String(n.props.key)))[0];
  assert.ok(!buttons().includes("Show in folder"));
  frame().props.onHover({ entered: true });
  assert.ok(buttons().includes("Full screen") && buttons().includes("Show in folder"), buttons().join());
  frame().props.onHover({ entered: false });
  assert.ok(!buttons().includes("Show in folder"));
});

test("the pictures land step by step where the job was seen running, and at once in a chat opened later", () => {
  for (const style of ["dots", "line", "thumbs", "mist", "outline"]) {
    let time = 100000;
    let one = job();
    const waits = [];
    const view = make([], style, { now: () => time, defer: (_ms, fn) => waits.push(fn), tick: () => {}, watcher: { list: () => [one], adoptSession: () => {} } });
    draw(view);
    one = job({ state: "completed", finishedAt: time, files: ["1.png", "2.png", "3.png", "4.png"] });
    const seen = () => { const tree = draw(view); checkProps(tree); const box = find(tree, (n) => n.props.key === "photos-in")[0]; return box ? box.props.opacity : null; };
    const steps = [seen()];
    for (const ms of [240, 200, 200]) { time += ms; steps.push(seen()); }
    assert.equal(steps[0], 0.01, style + " warms the pictures first");
    assert.ok(steps[1] < steps[2] && steps[2] > 0.5, style + ": " + steps);
    time += 200;
    assert.equal(seen(), null, style + " ends in the plain pictures");
    assert.ok(waits.length > 0);
    const asked = waits.length;
    seen();
    assert.equal(waits.length, asked, "no more frames are asked for at rest");
    assert.equal(find(draw(make([one], style, { now: () => time, defer: () => {}, tick: () => {} })), (n) => n.props.key === "photos-in").length, 0);
  }
});

test("a running line shows every one of its buttons with the pointer, the stop one too", () => {
  const view = make([job()], "dots");
  find(draw(view), (n) => /^nyx-inline:/.test(String(n.props.key)))[0].props.onHover({ entered: true });
  const row = find(draw(view), (n) => n.props.key === "do")[0];
  assert.ok(find(row, (n) => n.type === "button" || n.type === "iconButton").length > 1);
  assert.equal(find(row, (n) => n.props.revealOnHover !== undefined).length, 0);
});

test("an unknown stored design falls back to the first", () => {
  assert.equal(inline.styleOf("x"), "dots");
  for (const name of ["en", "es"]) {
    const texts = JSON.parse(fs.readFileSync(path.join(__dirname, "../locales", name + ".json"), "utf8"));
    for (const id of inline.STYLES) assert.ok(texts["chat.style." + id] && texts["chat.style." + id + ".help"], name + " " + id);
  }
});

process.exit(failed ? 1 : 0);

test("a tile of the panel takes the design of the chat, and only the card keeps its colours", () => {
  const made = [];
  const field = { draw: (key, spec) => { made.push(spec); return { base: null, lit: 1, next: 2, warm: [] }; } };
  const one = require("../lib/inline").create({ ui, field, dark: () => true, still: () => false });
  const clear = { rx: 60, ry: 30 };
  for (const style of ["dots", "line", "thumbs"]) one.tile(style, job(), 200, 160, 50, clear).forEach(checkProps);
  assert.deepEqual(made.map((spec) => [spec.look, spec.clear]), Array(3).fill(["dots", clear]));
  for (const style of ["mist", "outline"]) assert.ok(one.tile(style, job(), 200, 160, 50, clear).length > 0);
  assert.equal(made.length, 3);
  const cells = require("../lib/reveal").layoutOf(Object.assign({ seed: "a" }, made[0]));
  assert.ok(cells.length > 50 && cells.every((cell) => Math.hypot((cell.x - 100) / 60, (cell.y - 80) / 30) >= 1), "the middle is free for the percentage");
});

test("an approval shows every option that is sent, lists too, and the price beside its buttons", () => {
  const tree = draw(make([job({ state: "approval", jobId: "d2", draftId: "d2", estimatedCostUsd: 0.085, request: { prompt: "dunes", options: { quality: "standard", aspect_ratio: "2:3", sref: ["111", "222"], style_references: ["333"], extra: { seed: 7 } } } })], "dots"));
  checkProps(tree);
  const words = find(tree, (n) => n.type === "text").map((n) => n.text || n.args && n.args.join(" ") || "").join("|") + JSON.stringify(tree);
  for (const one of ["111, 222", "style_references 333", "extra seed 7", "standard", "2:3"]) assert.ok(words.includes(one), one);
  const row = find(tree, (n) => n.props.key === "decide")[0];
  assert.ok(JSON.stringify(row).includes("$0.085"));
  assert.equal(find(row, (n) => n.type === "button").length, 2);
});
