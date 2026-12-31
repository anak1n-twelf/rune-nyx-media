"use strict";

// The creation bar: lib/studio.js (what is made) and lib/creator.js (the bar), pressed as a person would.

const test = require("node:test");
const assert = require("node:assert/strict");
const catalog = require("../lib/catalog");
const contracts = require("../lib/contracts");
const formats = require("../lib/formats");
const models = require("../lib/models");
const providers = require("../lib/providers");
const studioMod = require("../lib/studio");
const creatorMod = require("../lib/creator");
const modeMod = require("../lib/mode");

const refused = new Set();
const ui = new Proxy({}, {
  get: (_, type) => {
    if (type === "text") return (format, props, ...args) => ({ type, props: props || {}, text: args.reduce((out, a, i) => out.replace("{" + (i + 1) + "}", String(a)), format), children: [] });
    if (type === "icon") return (name, props) => ({ type, name, props: props || {}, children: [] });
    if (type === "hex") return (value) => value;
    return (props, children) => {
      for (const key of refused) if (type === "field" && key in props) throw new Error("ui.field: unknown prop `" + key + "`");
      (children || []).forEach((child, i) => assert.ok(child && child.type, type + " child " + i + " is not a node"));
      return { type, props: props || {}, children: children || [] };
    };
  },
});

function makeEditor(initial) {
  let value = initial || "";
  const heard = [];
  return { Text: () => value, SetText: (next) => { value = String(next); }, Version: () => value, Insert: (more) => { value += more; }, focused: 0, Focus() { this.focused += 1; }, KeyPressed: { Connect: (fn) => heard.push(fn) }, press: (key) => heard.forEach((fn) => fn(key)) };
}

function fakeComposer() {
  const signal = () => { const fns = []; return { Connect: (fn) => fns.push(fn), fire: (v) => fns.forEach((fn) => fn(v)) }; };
  return {
    value: "", texts: {}, active: true, focused: 0, TextChanged: signal(), FocusChanged: signal(),
    Active() { return this.active; }, Text() { return this.value; }, Focus() { this.focused += 1; },
    SetText(text) { this.value = text; this.TextChanged.fire(text); },
  };
}

function find(node, pred, out = []) {
  if (!node) return out;
  if (pred(node)) out.push(node);
  (node.children || []).forEach((child) => find(child, pred, out));
  return out;
}
const byKey = (tree, key) => find(tree, (n) => n.props && n.props.key === key)[0];
const texts = (tree) => find(tree, (n) => n.type === "text").map((n) => n.text);

function harness(extra) {
  const sent = [];
  const drafts = [];
  const opened = [];
  let stored = "[]";
  const t = (_key, _args, fallback) => fallback;
  const studio = studioMod.create(Object.assign({
    t, createEditor: makeEditor, refresh: () => {}, close: () => {},
    galleryItems: () => [{ url: "https://cdn.example.com/a.png", kind: "image", path: "a.png", label: "a cat" }],
    styleRefsStore: { get: () => stored, set: (v) => { stored = v; } },
    generateNow: (req) => { sent.push(req); return true; },
    createDraft: (req) => { drafts.push(req); return true; },
    providerLabel: (p) => p,
  }, extra));
  const composer = fakeComposer();
  let session = "ses_a";
  let drafts2 = "{}";
  const store = { get: () => drafts2, set: (v) => { drafts2 = v; } };
  let creator;
  const size = { w: 794 };
  const makeMode = () => modeMod.create({ composer, editor: () => studio.api.promptEditor(), session: () => session, extraLines: () => creator.extraLines(), width: () => size.w, refresh: () => {}, store });
  const mode = makeMode();
  creator = creatorMod.create({ ui, t, studio, mode, popover: { Toggle: (spec) => opened.push(spec), Close: () => opened.push("closed") }, imageFor: () => null, providerLabel: (p) => p });
  const pop = (name) => creator.popovers.find((one) => one.id === "create-" + name).render();
  return { studio, creator, composer, mode, size, makeMode, goTo: (id, text) => { composer.texts[session] = composer.value; session = id; composer.value = composer.texts[id] || text || ""; }, tools: () => creator.tools(), over: () => creator.over(), pop, sent, drafts, opened, bar: () => creator.render(), stored: () => stored };
}

test("bar: what is chosen can be read on it, and each button opens its own popover", () => {
  const h = harness({ price: () => 0.08 });
  h.studio.open({ kind: "image", provider: "reapi", model: "nano-banana-2.1", prompt: "a fern" });
  let tree = h.bar();
  assert.ok(texts(tree).includes("Nano Banana 2.1"));
  assert.ok(texts(tree).some((one) => one.includes("0.08")), "the price: " + texts(tree).join("|"));
  for (const name of ["model", "format", "options", "refs"]) {
    byKey(tree, name === "refs" ? "nyx-create-refs" : "nyx-tool-" + name).props.onPress();
    assert.equal(h.opened.at(-1).id, "create-" + name);
    assert.ok(byKey(tree, h.opened.at(-1).anchorKey), "it opens beside something that is there");
  }
  byKey(h.pop("format"), "nyx-pick-shape:16:9").props.onPress();
  byKey(h.pop("format"), "nyx-pick-tier:2K").props.onPress();
  tree = h.bar();
  assert.ok(texts(tree).includes("16:9 2K"), texts(tree).join("|"));
  byKey(tree, "nyx-create-go").props.onPress();
  assert.deepEqual(h.sent[0].options, { aspect_ratio: "16:9", resolution: "2k" });
  assert.equal(byKey(h.bar(), "nyx-create-prompt").props.editor.Text(), "", "what was sent leaves the box");
  assert.ok(texts(h.bar()).includes("16:9 2K"), "its options stay");
});

test("format: it follows from one model to the next, each in its own words, also through one that has none", () => {
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "nano-banana-2.1", prompt: "a fern" });
  h.studio.api.pickShape("16:9");
  h.studio.api.pickModel("reapi", "gpt-image-2.4");
  assert.match(String(h.studio.state.draftValues.size), /^\d+x\d+$/);
  assert.equal(h.studio.api.format().shape, "16:9");
  h.studio.api.pickModel("cometapi", "flux-1.1-pro");
  assert.deepEqual(h.studio.state.draftValues, {});
  h.studio.api.pickModel("reapi", "midjourney");
  assert.equal(h.studio.state.draftValues.aspect_ratio, "16:9");
  h.studio.open({ kind: "image", provider: "reapi", model: "nano-banana-2.1", preset: "mobile" });
  assert.equal(h.studio.api.format().shape, "9:16", "a named preset is a shape");
});

test("every model: the bar and its popovers draw, and what they offer builds a request", () => {
  for (const kind of ["image", "video", "music"]) {
    const h = harness();
    h.studio.open({ kind });
    for (const item of models.listFor(kind)) {
      h.studio.api.pickModel(item.provider, item.id);
      h.bar();
      for (const name of ["model", "format", "style", "time", "options", "refs"]) h.pop(name);
      const entry = catalog.catalogEntry({ provider: item.provider, kind, model: item.id });
      if (kind !== "music") {
        for (const shape of formats.shapesFor(entry)) {
          h.studio.api.pickShape(shape.id);
          providers.buildRequest({ provider: item.provider, kind, model: item.id, prompt: "a fern", options: contracts.buildOptions(entry, h.studio.state.draftValues, []) });
        }
        h.studio.api.pickShape("");
      }
      assert.equal(h.studio.state.error, "", item.key + ": " + h.studio.state.error);
    }
  }
});

test("a finished job opens as it was made; another model keeps only the references it takes", () => {
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "midjourney", prompt: "a fern", options: { version: "8.2", speed: "turbo", image_urls: ["https://cdn.example.com/a.png"], sref: "https://cdn.example.com/style.png", unknown: 1 } });
  assert.deepEqual(h.studio.state.refs, [{ role: "reference", url: "https://cdn.example.com/a.png" }, { role: "style", url: "https://cdn.example.com/style.png" }]);
  assert.equal(h.studio.state.draftValues.speed, "turbo");
  h.studio.api.pickModel("reapi", "nano-banana-2.1");
  assert.deepEqual(h.studio.state.refs, [{ role: "reference", url: "https://cdn.example.com/a.png" }]);
});

test("references: picked from the gallery, shown on the bar, taken off again; one the model refuses is not kept", () => {
  const h = harness();
  h.studio.open({ kind: "video", provider: "beatapi", model: "kling-v4.5-preview", prompt: "it walks" });
  byKey(h.pop("refs"), "nyx-pick-ref-gallery:0").props.onPress();
  assert.deepEqual(h.studio.state.refs, [{ role: "first_frame", url: "https://cdn.example.com/a.png" }]);
  h.studio.api.addRef("https://cdn.example.com/b.png");
  assert.equal(h.studio.state.refs[1].role, "last_frame");
  h.studio.api.addRef("C:\\secret.png");
  assert.equal(h.studio.state.refs.length, 2);
  assert.match(h.studio.state.error, /public link/);
  const remove = find(h.bar(), (n) => n.props.label === "Remove");
  assert.equal(remove.length, 2);
  remove[1].props.onPress();
  assert.equal(h.studio.state.refs.length, 1);
});

test("voice: chosen from its list, sent with the text, remembered; without one nothing is sent", () => {
  let last = "{}";
  const played = [];
  const h = harness({
    lastStore: { get: () => last, set: (text) => { last = text; } },
    voices: (_provider, query) => ({ status: "ready", error: "", list: [{ id: "v1", name: "Aria", about: "Calm", sample: "https://x.example/a.mp3" }, { id: "v2", name: "Bruno", about: "", sample: "" }].filter((one) => one.name.includes(query)) }),
    playSample: (url) => played.push(url),
  });
  h.studio.open({ kind: "speech", provider: "elevenlabs", model: "eleven_v4", prompt: "Good morning" });
  h.bar();
  h.pop("options");
  assert.equal(h.studio.api.submit("generate"), false);
  assert.match(h.studio.state.error, /Choose a voice/);
  byKey(h.pop("voice"), "nyx-pick-voice-play:v1").props.onPress();
  assert.deepEqual(played, ["https://x.example/a.mp3"]);
  byKey(h.pop("voice"), "nyx-pick-voice:v1").props.onPress();
  assert.ok(texts(h.bar()).includes("Aria"));
  h.pop("options");
  assert.equal(h.studio.api.submit("generate"), true);
  assert.equal(h.sent[0].options.voice, "v1");
  assert.equal(JSON.parse(last).voices.elevenlabs.name, "Aria");
  h.studio.open({ kind: "speech", provider: "elevenlabs", model: "eleven_v3", prompt: "Again" });
  h.studio.api.pickModel("elevenlabs", "eleven_v4");
  assert.equal(h.studio.state.draftValues.voice, "v1", "the last one of this provider");
});

test("only what can run is offered, and a picture finds a model that takes it", () => {
  const h = harness({ ready: (provider) => provider === "cometapi" });
  h.studio.show({ kind: "image" });
  assert.equal(h.studio.state.provider, "cometapi");
  assert.ok(h.studio.api.models().groups.every((group) => group.provider === "cometapi"));
  assert.equal(h.studio.start("image", [{ url: "https://cdn.example.com/a.png", path: "" }]), true);
  assert.equal(h.studio.state.refs.length, 1);
  assert.equal(h.studio.start("image", [{ url: "", path: "C:\\a.png" }]), false, "a file with no link needs OpenCode");
  assert.match(h.studio.state.error, /None of your models/);
});

test("styles: pressed, weighed and saved, always written in the prompt; only where Midjourney is", () => {
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "midjourney", prompt: "a fern --sref 123" });
  assert.ok(byKey(h.bar(), "nyx-tool-style"));
  byKey(h.pop("style"), "nyx-pick-style-add").props.onPress();
  byKey(h.pop("style"), "nyx-pick-style-name").props.editor.SetText("Ink");
  byKey(h.pop("style"), "nyx-pick-style-save").props.onPress();
  assert.match(h.stored(), /"Ink"/);
  assert.ok(texts(h.bar()).includes("Ink"));
  h.studio.api.setWeight(300);
  assert.match(h.studio.api.promptEditor().Text(), /a fern.*--sref 123.*--sw 300/);
  byKey(h.pop("style"), "nyx-pick-style:none").props.onPress();
  assert.equal(h.studio.api.promptEditor().Text().trim(), "a fern");
  h.studio.api.pickModel("reapi", "nano-banana-2.1");
  assert.equal(byKey(h.bar(), "nyx-tool-style"), undefined);
});

test("Enter generates once; an empty prompt or a style alone sends nothing", () => {
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "midjourney", prompt: "" });
  h.bar();
  h.bar();
  const editor = h.studio.api.promptEditor();
  editor.press("Enter");
  editor.SetText("--sref random --sw 200");
  editor.press("Enter");
  assert.equal(h.sent.length, 0);
  assert.ok(texts(h.bar()).some((one) => one.includes("Nothing was sent")));
  editor.SetText("a fern");
  editor.press("Shift+Enter");
  assert.equal(h.sent.length, 0);
  assert.equal(editor.Text(), "a fern\n");
  editor.press("Enter");
  assert.equal(h.sent.length, 1);
});

test("New does not wipe what was being written, and a list closes with its choice", () => {
  const h = harness();
  h.studio.show({ kind: "image" });
  h.studio.api.promptEditor().SetText("half a thought");
  h.studio.close();
  h.studio.show({ kind: "video" });
  assert.equal(h.studio.state.kind, "video");
  assert.equal(h.studio.api.promptEditor().Text(), "half a thought");
  find(h.pop("model"), (n) => String(n.props.key).startsWith("nyx-pick-model-row:"))[1].props.onPress();
  assert.equal(h.opened.at(-1), "closed");
  h.studio.show({ kind: "image", prompt: "from a job" });
  assert.equal(h.studio.api.promptEditor().Text(), "from a job");
});

test("a refused request keeps everything and says why; a second press while it is checked does nothing", async () => {
  const asked = [];
  let refuse;
  const h = harness({ createDraft: (req) => { asked.push(req); return new Promise((_, no) => { refuse = no; }); } });
  h.studio.open({ kind: "image", provider: "reapi", model: "nano-banana-2.1", prompt: "keep me" });
  const first = byKey(h.pop("options"), "nyx-create-draft").props.onPress();
  assert.equal(byKey(h.bar(), "nyx-create-go").props.disabled, true);
  assert.equal(h.studio.submit("generate"), false);
  refuse(new Error("no reapi key is stored"));
  await first;
  assert.equal(asked.length, 1);
  assert.equal(h.sent.length, 0);
  assert.ok(texts(h.bar()).includes("no reapi key is stored"));
  assert.equal(h.studio.api.promptEditor().Text(), "keep me");
  assert.equal(byKey(h.bar(), "nyx-create-go").props.disabled, false);
});

test("composer: one icon turns it over, each choice with its name and its own popover, and quiet until something is chosen", () => {
  const h = harness({ price: () => 0.08 });
  h.studio.open({ kind: "image", provider: "reapi", model: "midjourney", prompt: "" });
  let tree = h.tools();
  assert.deepEqual(find(tree, (n) => n.type === "icon").map((n) => n.name), ["models"]);
  byKey(tree, "nyx-mode").props.onPress();
  assert.equal(find(h.tools(), (n) => n.type === "icon").length, 1, "the host's toolbar gets the one icon");
  tree = byKey(h.over(), "nyx-over-tools");
  assert.deepEqual(texts(tree).filter((one) => !/0\.08/.test(one)), ["Midjourney"], "only the model has a word before anything is chosen");
  const icons = find(tree, (n) => n.type === "icon").map((n) => n.name);
  assert.deepEqual(icons, ["outline-photo", "brain", "outline-maximize", "appearance", "cloud-upload", "outline-sliders"]);
  for (const name of ["kind", "model", "format", "style", "refs", "options"]) {
    const one = byKey(tree, "nyx-tool-" + name);
    assert.ok(one.props.help, name + " says what it is");
    one.props.onPress();
    assert.equal(h.opened.at(-1).id, "create-" + name);
    assert.ok(byKey(tree, h.opened.at(-1).anchorKey));
    h.pop(name);
  }
  assert.match(byKey(tree, "nyx-tool-model").props.help, /Midjourney/);
  assert.ok(texts(tree).some((one) => /0\.08/.test(one)), "the price is in sight");
  byKey(h.pop("kind"), "nyx-pick-kind:video").props.onPress();
  assert.equal(h.studio.state.kind, "video");
  byKey(h.tools(), "nyx-mode").props.onPress();
  assert.equal(find(h.tools(), (n) => n.type === "icon").length, 1);
});

test("composer: the chat's draft comes back; the prompt never goes to it", () => {
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "nano-banana-2.1", prompt: "" });
  h.composer.value = "my draft\nin two lines";
  assert.equal(h.mode.enter(), true);
  assert.equal(h.composer.value, " \n ", "a line for the prompt and one for the choices");
  const editor = h.studio.api.promptEditor();
  assert.ok(editor.focused > 0);
  h.over();
  editor.SetText("a fern\nat night");
  h.mode.fit();
  assert.equal(h.composer.value, " \n \n ", "as tall as the prompt");
  editor.press("Escape");
  assert.equal(h.composer.value, "my draft\nin two lines");
  assert.equal(h.mode.on(), false);
  h.mode.enter();
  assert.equal(editor.Text(), "a fern\nat night", "the prompt waits as well");
  editor.press("Enter");
  editor.press("Enter");
  assert.equal(h.sent.length, 1, "a double press is one");
  assert.equal(editor.Text(), "");
  assert.equal(h.studio.state.error, "", "and no complaint about an empty prompt");
});

test("sent: a refused request keeps its prompt", async () => {
  const h = harness({ generateNow: () => Promise.reject(new Error("no key")) });
  h.studio.open({ kind: "image", provider: "reapi", model: "nano-banana-2.1", prompt: "a fern" });
  await h.studio.submit("generate");
  assert.equal(h.studio.api.promptEditor().Text(), "a fern");
  assert.equal(h.studio.state.error, "no key");
});

test("composer: what lands in the host's own field goes to the prompt, and the caret comes back", () => {
  const h = harness();
  h.studio.open({ kind: "image", prompt: "" });
  h.mode.enter();
  const editor = h.studio.api.promptEditor();
  const before = editor.focused;
  h.composer.FocusChanged.fire(true);
  assert.ok(editor.focused > before);
  h.composer.SetText(" a");
  assert.equal(editor.Text(), "a");
  assert.equal(h.composer.value, " \n ");
});

test("composer: each chat has its own mode and draft, also after a restart", () => {
  const h = harness();
  h.studio.open({ kind: "image", prompt: "" });
  h.composer.value = "for A";
  h.mode.enter();
  h.goTo("ses_b", "for B");
  assert.equal(h.mode.on(), false);
  h.composer.TextChanged.fire("for B");
  h.mode.enter();
  h.mode.leave();
  assert.equal(h.composer.value, "for B");
  h.goTo("ses_a");
  assert.equal(h.mode.on(), true);
  // The app closed: nobody listens any more.
  h.composer.TextChanged = { Connect() {}, fire() {} };
  const again = h.makeMode();
  assert.equal(again.waiting("ses_a"), true);
  again.settle("ses_a");
  assert.equal(h.composer.value, "for A");
  assert.equal(again.waiting("ses_a"), false);
  h.composer.active = false;
  assert.equal(again.enter(), false, "no composer on screen: the dialog opens instead");
});

test("composer: the caret is asked for until our field has it, and the host's waits at the start", () => {
  const waits = [];
  const composer = Object.assign(fakeComposer(), { at: null, has: true, Focused() { return this.has; }, SetSelection(a, b) { this.at = [a, b]; } });
  const editor = Object.assign(makeEditor("a"), { has: false, Focused() { return this.has; } });
  const mode = modeMod.create({ composer, editor: () => editor, session: () => "s", extraLines: () => 0, width: () => 794, refresh: () => {}, store: { get: () => "{}", set: () => {} }, soon: (fn) => waits.push(fn) });
  mode.enter();
  assert.deepEqual(composer.at, [0, 0]);
  for (let i = 0; i < 3; i++) waits.shift()();
  assert.equal(editor.focused, 4, "the first ones came before the field was drawn");
  editor.has = true;
  composer.has = false;
  waits.shift()();
  assert.equal(waits.length, 0);
  mode.leave();
  const before = editor.focused;
  waits.forEach((fn) => fn());
  assert.equal(editor.focused, before, "never after leaving");
});

test("composer: Generate is the host's own send button, under as many of its lines as the box has", () => {
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "gpt-image-2.4", prompt: "a fern ".repeat(60) });
  h.mode.enter();
  const place = byKey(h.over(), "nyx-over-go");
  const go = byKey(place, "nyx-over-send");
  assert.equal(go.type, "button");
  assert.equal(go.props.variant, "submit");
  assert.equal(find(place, (n) => n.type === "text")[0].text.split("\n").length, h.composer.value.split("\n").length);
  go.props.onPress();
  assert.equal(h.sent.length, 1);
});

test("composer: long lines and references make the box taller, up to a limit", () => {
  assert.equal(modeMod.linesOf("x".repeat(200), 96), 3);
  assert.deepEqual([1, 2, 6].map(modeMod.hostLines), [1, 2, 6].map((n) => Math.ceil(n * 17.8 / 22.4)));
  assert.equal(modeMod.linesOf("a\n".repeat(30), 96), modeMod.MAX_LINES);
  const h = harness();
  h.studio.open({ kind: "video", provider: "beatapi", model: "kling-v4.5-preview", prompt: "it walks" });
  h.mode.enter();
  h.studio.api.addRef("https://cdn.example.com/a.png");
  h.mode.fit();
  assert.equal(h.composer.value.split("\n").length, 4);
  assert.ok(byKey(h.over(), "nyx-over-above"));
});

test("composer: what is chosen shows beside its icon, the shape as it is, and goes when it is taken back", () => {
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "gpt-image-2.4", prompt: "" });
  h.mode.enter();
  const row = (name) => byKey(h.over(), "nyx-tool-" + name);
  assert.deepEqual(texts(row("format")), []);
  byKey(h.pop("format"), "nyx-pick-shape:16:9").props.onPress();
  byKey(h.pop("format"), "nyx-pick-opt:quality:v:high").props.onPress();
  assert.deepEqual(texts(row("format")), ["16:9 1K High"]);
  assert.equal(find(row("format"), (n) => n.type === "icon").length, 0, "a rectangle of that shape in place of the icon");
  assert.equal(h.studio.state.draftValues.quality, "high");
  byKey(h.pop("format"), "nyx-pick-opt:quality:v:high").props.onPress();
  assert.deepEqual(texts(row("format")), ["16:9 1K"], "pressed again it is the model's own once more");
  // Whatever the format asks is not asked again with the rest.
  assert.equal(byKey(h.pop("options"), "nyx-pick-opt-row:quality"), undefined);
  byKey(h.pop("options"), "nyx-pick-opt:background:v:transparent").props.onPress();
  assert.deepEqual(texts(row("options")), ["1"]);

  h.studio.open({ kind: "video", provider: "cometapi", model: "veo3.1", prompt: "" });
  const popover = h.pop("time");
  assert.deepEqual(texts(popover), ["Auto", "4 s", "6 s", "8 s"]);
  byKey(popover, "nyx-pick-opt:seconds:v:8").props.onPress();
  assert.deepEqual(texts(row("time")), ["8 s"]);
});

test("options: one Auto only, and no field for what has its own answers", () => {
  const h = harness();
  for (const kind of ["image", "video", "music"]) {
    for (const item of models.listFor(kind)) {
      h.studio.open({ kind, provider: item.provider, model: item.id, prompt: "" });
      for (const control of h.studio.api.controls()) {
        const where = item.id + " " + control.key;
        if (control.type === "choice") assert.ok(!control.values.some((one) => /^auto$/i.test(one)), where + " says auto twice");
        assert.ok(control.type !== "text" || !["quality", "complexity", "thinking_level", "size", "sound"].includes(control.key), where + " is a field");
      }
    }
  }
});

test("options: a long list shows the first ones and what has been set, and all of it when asked", () => {
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "midjourney", prompt: "" });
  const rows = () => find(h.pop("options"), (n) => String((n.props || {}).key || "").startsWith("nyx-pick-opt-row:")).map((n) => n.props.key.split(":")[1]);
  assert.equal(rows().length, 6);
  assert.ok(!rows().includes("weird"));
  h.studio.api.setControl("weird", 20);
  assert.ok(rows().includes("weird"), "what is set never hides");
  byKey(h.pop("options"), "nyx-pick-options-all").props.onPress();
  assert.ok(rows().length > 10);
});

test("composer: a host that refuses the field's fill still gets a prompt", () => {
  const h = harness();
  h.studio.open({ kind: "image", prompt: "" });
  h.mode.enter();
  assert.ok(byKey(h.over(), "nyx-over-prompt").props.fill);
  refused.add("fill");
  assert.equal(byKey(h.over(), "nyx-over-prompt").props.variant, "bare");
  refused.clear();
});
