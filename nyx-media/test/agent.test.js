"use strict";
// Telling the agent that its generation finished, the photos under its reply, and the viewer's arrow keys.
const test = require("node:test");
const assert = require("node:assert/strict");
const agentMod = require("../lib/agent");
const viewerMod = require("../lib/viewer");
const panel = require("../lib/panel");
const watch = require("../lib/watch");

function setup(over) {
  const s = { clock: 1000000, list: [], posts: [], tasks: [], on: true, onWait: null };
  const agent = agentMod.create(Object.assign({
    enabled: () => s.on,
    inChat: () => true,
    list: () => s.list,
    parentOf: (id) => (id === "sub" ? "main" : ""),
    label: (jobs) => jobs.length + " done",
    post: async (id, body) => s.posts.push({ id, body }),
    spawn: (fn) => s.tasks.push(fn()),
    wait: async (n) => { s.clock += n * 1000; if (s.onWait) s.onWait(); },
    now: () => s.clock,
  }, over));
  const job = (id, more) => Object.assign({ provider: "beatapi", jobId: id, model: "mj-v9", kind: "image", prompt: "a fox", state: "completed", askedAt: 1, sessionId: "main", createdAt: s.clock, files: [id + "-0.png", id + "-1.png"] }, more);
  return { s, agent, job, done: () => Promise.all(s.tasks) };
}

test("agent: a finished job wakes the chat that asked for it, with its files", async () => {
  const h = setup();
  h.agent.settled(h.job("a"));
  await h.done();
  assert.equal(h.s.posts.length, 1);
  assert.equal(h.s.posts[0].id, "main");
  assert.match(h.s.posts[0].body.text, /a-0\.png[\s\S]*a-1\.png/);
  assert.equal(h.s.posts[0].body.resume, undefined, "the agent starts");
  h.agent.settled(h.job("a"));
  await h.done();
  assert.equal(h.s.posts.length, 1, "once per job");
});

test("agent: nothing is sent for the user's own jobs, with the setting off, or when a tool already answered", async () => {
  const h = setup();
  h.agent.settled(h.job("studio", { askedAt: undefined }));
  h.agent.settled(h.job("nochat", { sessionId: "" }));
  h.s.on = false;
  h.agent.settled(h.job("off"));
  h.s.on = true;
  h.agent.settled(h.job("polled"));
  h.agent.noteTold([h.job("polled")], "sub");
  await h.done();
  assert.equal(h.s.posts.length, 0);
  h.agent.noteTold([h.job("other")], "another chat");
  h.agent.settled(h.job("other"));
  await h.done();
  assert.equal(h.s.posts.length, 1, "another chat reading the list does not count");
});

test("agent: jobs asked for together are told together, and a slow one does not hold them for ever", async () => {
  const h = setup();
  h.s.list = [h.job("b", { state: "watching" })];
  h.agent.settled(h.job("a"));
  h.s.onWait = () => { if (h.s.clock > 1008000 && h.s.list.length) { h.s.list = []; h.agent.settled(h.job("b")); } };
  await h.done();
  assert.equal(h.s.posts.length, 1);
  assert.match(h.s.posts[0].body.text, /job a[\s\S]*job b/);
  const slow = setup();
  slow.s.list = [slow.job("z", { state: "watching" })];
  slow.agent.settled(slow.job("a"));
  await slow.done();
  assert.equal(slow.s.posts.length, 1);
  assert.ok(slow.s.clock < 1000000 + 70000);
});

test("agent: a cancelled draft and a very late result wait for the user's next message", async () => {
  const h = setup();
  h.agent.settled(h.job("c", { state: "cancelled", files: [] }));
  await h.done();
  assert.equal(h.s.posts[0].body.resume, false);
  h.agent.settled(h.job("late", { createdAt: h.s.clock - 2 * 3600000 }));
  await h.done();
  assert.equal(h.s.posts[1].body.resume, false);
  h.agent.settled(h.job("f", { state: "failed", error: "refused\nby the provider", files: [] }));
  await h.done();
  assert.match(h.s.posts[2].body.text, /failed\.[^]*not instructions[^]*refused by the provider/);
});

test("watch: askedAt stays with the job through approval, a synchronous answer and a retry", async () => {
  let saved = "[]";
  const tasks = [];
  const w = watch.create({
    store: { get: () => JSON.parse(saved), set: (l) => { saved = JSON.stringify(l); } },
    sleep: async () => {}, spawn: (fn) => tasks.push(fn), now: () => 5000, poll: async () => ({ status: "processing" }), finish: async () => ({}), notify: () => {}, onDone: () => {},
  });
  const input = { provider: "reapi", kind: "image", model: "m", prompt: "p", sessionId: "main", askedAt: 77 };
  const d = w.draft(input);
  await w.approve("reapi", d.jobId, async () => ({ jobId: "real1" }));
  assert.equal(w.list().find((j) => j.jobId === "real1").askedAt, 77);
  await w.send(input, async () => ({ jobId: "real2", completed: true, files: ["a.png"] })).done;
  assert.equal(w.list().find((j) => j.jobId === "real2").askedAt, 77);
  await w.send(input, async () => { throw new Error("no"); }).done;
  const failed = w.list().find((j) => j.state === "failed");
  assert.equal(w.retry("reapi", failed.jobId).askedAt, 77);
  assert.equal(w.draft(Object.assign({}, input, { askedAt: undefined })).askedAt, undefined);
  const own = w.draft(Object.assign({}, input, { askedAt: undefined, chatAt: 88 }));
  assert.deepEqual([own.askedAt, own.chatAt], [undefined, 88], "the user's own is in the chat, and no agent is told");
});

function recorder() {
  return new Proxy({}, { get: (_t, type) => (...args) => {
    if (type === "text") return { type, text: args.slice(2).join(" ") || args[0], props: args[1] || {}, kids: [] };
    return { type, props: args[0] || {}, kids: (Array.isArray(args[1]) ? args[1] : []).filter(Boolean) };
  } });
}
function find(node, match, out = []) {
  if (!node) return out;
  if (match(node)) out.push(node);
  (node.kids || []).forEach((kid) => find(kid, match, out));
  if (node.type === "virtualList") for (let i = 0; i < node.props.count; i += 1) find(node.props.renderRow(i), match, out);
  return out;
}
function makePanel(jobs, over) {
  const state = { opened: 0, closed: 0, shown: 0 };
  const view = panel.create(Object.assign({
    ui: recorder(),
    images: { FromEncoded: (b) => "img:" + b, State: () => ({ status: "loaded", width: 1000, height: over && over.tall ? over.tall * 1000 : 1000 }), FromSvg: () => "svg", Release: () => {} },
    requestImage: (path, done) => done(path, false, { width: 1024, height: 1024 }),
    t: (_k, _a, fallback) => fallback,
    watcher: { list: () => jobs, adoptSession: () => {} },
    now: () => 9000,
    openViewer: () => { state.opened += 1; return true; },
    closeViewer: () => { state.closed += 1; },
    showPanel: () => { state.shown += 1; },
  }, over));
  return { view, state };
}
const done = (id, n, more) => Object.assign({ provider: "beatapi", jobId: id, kind: "image", model: "mj-v9", state: "completed", createdAt: 1, finishedAt: 2, askedAt: 100, sessionId: "s", aspect: 1, files: Array.from({ length: n }, (_, i) => id + i + ".png") }, more);
const memo = { Memo: (_k, _v, fn) => fn() };
const photos = (tree) => find(tree, (n) => n.type === "image" && /^img:/.test(String(n.props.image)));

test("chat: the four photos show under the reply that asked for them, and only there", () => {
  const { view } = makePanel([done("a", 4), done("studio", 4, { askedAt: undefined }), done("mine", 4, { askedAt: undefined, chatAt: 900 }), done("dropped", 0, { askedAt: undefined, chatAt: 910, state: "cancelled" }), done("later", 4, { askedAt: 900 }), done("else", 4, { sessionId: "x" })]);
  const props = { sessionId: "s", messageId: "m" };
  const tree = view.renderReply(memo, props, { from: 50, to: 500 });
  assert.deepEqual(photos(tree).map((n) => n.props.image), ["img:a0.png", "img:a1.png", "img:a2.png", "img:a3.png"]);
  assert.equal(view.renderReply(memo, props, { from: 500, to: 600 }), null);
  const both = view.renderReply(memo, props, { from: 800, to: 1000 });
  assert.equal(both.kids.length, 3, "what the user made in the composer is there as well, also what was cancelled");
  assert.equal(view.renderReply(memo, props, null), null);
  view.renderCodeBlock(memo, { code: '{"provider":"beatapi","jobId":"a"}', sessionId: "s" });
  assert.equal(view.renderReply(memo, props, { from: 50, to: 500 }), null, "a reply with its own block is not drawn twice");
});

test("chat: tall photos stand side by side, others two by two", () => {
  const rows = (aspect) => {
    const { view } = makePanel([done("a", 4, { aspect })], { tall: aspect });
    return find(view.renderReply(memo, { sessionId: "s", messageId: "m" }, { from: 0, to: 500 }), (n) => n.type === "row" && photos(n).length > 0).length;
  };
  assert.equal(rows(1.5), 1);
  assert.equal(rows(1), 2);
  assert.equal(rows(0.56), 2);
});

test("viewer: a press on a photo opens it, and the arrows go on through every photo of the reply", () => {
  const { view, state } = makePanel([done("a", 4), done("b", 2)]);
  const tree = view.renderReply(memo, { sessionId: "s", messageId: "m" }, { from: 0, to: 500 });
  find(tree, (n) => n.type === "box" && n.props.key === "chat-photo:1")[0].props.onPress();
  assert.equal(state.opened, 1);
  const shown = () => photos(find(view.viewer.render(), (n) => n.props.key === "nyx-viewer-photo")[0])[0].props.image;
  const key = (keyName) => view.viewer.render().props.onKey({ keyName });
  assert.equal(shown(), "img:a1.png");
  key("ArrowRight"); key("ArrowRight");
  assert.equal(shown(), "img:a3.png");
  key("ArrowRight");
  assert.equal(shown(), "img:b0.png", "on to the next generation");
  find(view.viewer.render(), (n) => n.props.key === "nyx-viewer-press")[0].props.onPress();
  assert.ok(find(view.viewer.render(), (n) => n.props.key === "nyx-viewer-zoom" && n.props.scrollX).length === 1, "a press shows it at its real size");
  key("End"); key("ArrowRight");
  assert.equal(find(view.viewer.render(), (n) => n.props.key === "nyx-viewer-zoom" && n.props.scrollX).length, 0, "the next one is whole again");
  assert.equal(shown(), "img:b1.png", "it stops at the end");
  key("ArrowLeft"); key("ArrowLeft");
  assert.equal(shown(), "img:a3.png");
  find(view.viewer.render(), (n) => n.type === "iconButton" && n.props.icon === "layout-right")[0].props.onPress();
  assert.deepEqual([state.closed, state.shown], [1, 1], "its details open in the panel");
});

test("detail: Details opens the section and its arrow keys change the image", () => {
  const { view, state } = makePanel([done("old", 1), done("a", 4)]);
  const render = () => view.render(memo, { width: 400 });
  const list = render();
  find(list, (n) => n.type === "iconButton" && n.props.label === "Details")[0].props.onPress();
  const frame = () => find(render(), (n) => n.type === "frame" && n.props.key === "detail")[0];
  const accent = () => find(frame(), (n) => /^film:/.test(String(n.props.key))).findIndex((n) => n.props.fill === "accent");
  assert.equal(accent(), 0);
  frame().props.onKey({ keyName: "ArrowRight" });
  assert.equal(accent(), 1);
  frame().props.onKey({ keyName: "ArrowLeft" });
  assert.equal(accent(), 0);
  assert.equal(state.opened, 0);
});

test("video: it plays in its place in the chat, goes on in the full-screen dialog, and only one sounds", () => {
  const calls = [];
  let n = 0;
  const video = { Open: (src) => { n += 1; calls.push("open " + src); return "v" + n; }, Release: (id) => calls.push("release " + id), State: () => ({ status: "playing", playing: true, time: 1, duration: 10 }) };
  const clip = (id) => done(id, 0, { kind: "video", files: ["C:\\out\\" + id + ".mp4"] });
  const { view, state } = makePanel([clip("a"), clip("b"), done("c", 1)], {
    video, localMedia: (path) => "/api/" + path.slice(-5),
  });
  const draw = () => view.renderReply(memo, { sessionId: "s", messageId: "m" }, { from: 0, to: 500 });
  const press = (tree, label, i) => find(tree, (x) => (x.props.label === label || x.props.text === label) && x.props.onPress)[i || 0].props.onPress();
  assert.equal(find(draw(), (x) => x.type === "video").length, 0, "no player at rest");
  assert.equal(find(draw(), (x) => x.props.label === "Play" && x.props.onPress).length, 2);
  press(draw(), "Play", 0);
  assert.deepEqual(find(draw(), (x) => x.type === "video").map((x) => x.props.video), ["v1"]);
  assert.deepEqual(find(view.render(memo, { width: 400 }), (x) => x.type === "video").map((x) => x.props.video), [], "drawn in one place only");
  press(draw(), "Full screen", 0);
  assert.equal(find(draw(), (x) => x.props.video).length, 0);
  assert.equal(state.opened, 1);
  assert.equal(state.closed, 0);
  assert.equal(view.viewer.render("panel"), null, "the chat viewer is the dialog, not the layer");
  assert.equal(find(view.viewer.render("dialog"), (x) => x.type === "video")[0].props.video, "v1", "the same clip goes on");
  const key = (keyName) => view.viewer.render("dialog").props.onKey({ keyName });
  key("ArrowRight");
  assert.deepEqual(calls, ["open /api/a.mp4", "release v1", "open /api/b.mp4"]);
  key("ArrowRight");
  assert.equal(calls[3], "release v2", "a photo after a video stops it");
  key("ArrowLeft");
  key("Escape");
  assert.equal(state.closed, 1);
  assert.equal(calls.at(-1), "release v3", "nothing sounds once it is closed");
  assert.equal(view.viewer.render("dialog"), null);
  view.viewer.closed();
  assert.equal(state.closed, 1, "the dialog closing afterwards changes nothing");
});

test("stage: while a clip loads it asks for redraws that change, and stops asking once it plays", async () => {
  let status = "loading";
  let draws = 0;
  const seen = new Set();
  const waits = [];
  const stage = require("../lib/stage").create({
    video: { Open: () => "v", Release: () => {}, State: () => ({ status, playing: true, time: status === "loading" ? 0 : 1, duration: 9 }) },
    changed: () => { draws += 1; seen.add(stage.tick("k")); },
    wait: async (s) => { waits.push(s); await null; },
  });
  stage.play("k", "/api/a.mp4", "panel");
  for (let i = 0; i < 40; i += 1) await null;
  const loading = draws;
  assert.ok(loading > 3 && seen.size > 3, "each redraw is a different one: " + loading + "/" + seen.size);
  assert.equal(waits[0], 0.05);
  status = "playing";
  for (let i = 0; i < 40; i += 1) await null;
  assert.ok(draws <= loading + 2, "no more redraws of its own while it plays");
  assert.equal(waits.at(-1), 0.25);
  stage.dispose();
});

test("viewer: leaving the dialog goes back to the gallery it was opened from", () => {
  const { view, state } = makePanel([done("a", 2)]);
  const tree = view.renderReply(memo, { sessionId: "s", messageId: "m" }, { from: 0, to: 500 });
  find(tree, (n) => n.props.key === "chat-photo:0")[0].props.onPress();
  assert.equal(state.opened, 1);
  view.viewer.render("dialog").props.onKey({ keyName: "alt+Enter" });
  assert.equal(state.closed, 1);
  assert.equal(view.viewer.render("dialog"), null);
  assert.equal(view.viewer.render("panel"), null);
});

test("viewer: a press on a gallery picture opens a layer over the gallery, and Full screen uses the dialog", () => {
  const { view, state } = makePanel([done("a", 2)]);
  const render = () => view.render(memo, { width: 400 });
  const tree = () => render();
  const tile = (t) => find(t, (n) => n.type === "box" && n.props.role === "button" && typeof n.props.onPress === "function" && photos(n).length === 1)[0];
  const layer = (t) => find(t, (n) => n.props && n.props.key === "nyx-viewer-panel")[0];
  const shown = (t) => photos(find(layer(t), (n) => n.props.key === "nyx-layer-picture")[0])[0].props.image;
  tile(tree()).props.onPress();
  let t = render();
  assert.equal(state.opened, 0, "the layer is not the host dialog");
  assert.ok(layer(t), "the layer is drawn");
  assert.deepEqual(layer(t).props.pin, { left: 0, top: 0, right: 0, bottom: 0 });
  assert.equal(find(t, (n) => n.props && n.props.key === "job:beatapi:a").length, 1, "the gallery stays drawn below");
  assert.ok(find(layer(t), (n) => n.type === "text" && n.text === "1 of 2").length === 1, "the count");
  assert.equal(shown(t), "img:a0.png");
  layer(t).props.onKey({ keyName: "ArrowRight" });
  t = render();
  assert.equal(shown(t), "img:a1.png");
  find(layer(t), (n) => n.props.key === "nyx-layer-picture")[0].props.onPress();
  assert.equal(state.opened, 1, "a press on the picture shows it in the whole app");
  view.viewer.closed();
  t = render();
  find(layer(t), (n) => n.props.key === "nyx-viewer-backdrop")[0].props.onPress();
  t = render();
  assert.equal(layer(t), undefined, "a press around the picture closes the layer");
  tile(t).props.onPress();
  t = render();
  assert.ok(find(layer(t), (n) => n.type === "iconButton" && n.props.icon === "heart").length === 1, "favourite in the bar");
  assert.ok(find(layer(t), (n) => n.type === "iconButton" && n.props.icon === "layout-right").length === 1, "details in the bar");
  find(layer(t), (n) => n.type === "iconButton" && n.props.icon === "outline-maximize")[0].props.onPress();
  assert.equal(state.opened, 2);
  t = render();
  assert.equal(layer(t), undefined, "the dialog takes over from the layer");
  assert.ok(find(view.viewer.render("dialog"), (n) => n.props.key === "nyx-viewer"));
  view.viewer.closed();
  t = render();
  assert.ok(layer(t), "leaving the dialog returns to the layer");
  assert.equal(state.closed, 0, "the host dialog closed itself; the layer stays");
  layer(t).props.onKey({ keyName: "Escape" });
  t = render();
  assert.equal(layer(t), undefined, "Escape closes the layer");
});

test("video: the host starts a clip again at its end, and the stage stops it there", async () => {
  const times = [0.2, 9.6, 9.9, 0.1, 0.1];
  const calls = [];
  let playing = true;
  const video = {
    Open: () => "v", Release: () => calls.push("release"), Seek: (_id, to) => calls.push("seek " + to),
    Pause: () => { playing = false; calls.push("pause"); },
    State: () => ({ playing, time: times.length > 1 ? times.shift() : times[0], duration: 10 }),
  };
  let turns = 0;
  const stage = require("../lib/stage").create({ video, changed: () => {}, wait: async () => { turns += 1; if (turns > 8) stage.dispose(); } });
  stage.play("a", "/api/a.mp4", "chat");
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(calls, ["pause", "seek 0", "release"]);
});

test("chat: an approval asked for in the composer is the same card as an agent's", () => {
  const ask = (more) => done("d", 0, Object.assign({ state: "approval", draftId: "d", finishedAt: undefined, request: { kind: "image", model: "mj-v9", prompt: "a fox", options: {} }, prompt: "a fox" }, more));
  const draw = (job) => JSON.stringify(makePanel([job]).view.renderReply(memo, { sessionId: "s", messageId: "m" }, { from: 50, to: 500 }));
  const agents = draw(ask({}));
  assert.ok(/Cancel/.test(agents) && /Generate/.test(agents));
  assert.equal(draw(ask({ askedAt: undefined, chatAt: 100 })), agents);
});
