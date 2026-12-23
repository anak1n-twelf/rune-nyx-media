"use strict";

// Strict Rune @opencode/ui contract test for lib/studio.js.
// Enforces real Rune node signatures so invalid props or raw non-UI children fail immediately.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const studioMod = require("../lib/studio");

const NODE_TAG = Symbol("rune-ui-node");

function makeNode(type, props, children) {
  if (children !== undefined) {
    assert.ok(Array.isArray(children), type + " children must be an array");
    children.forEach((child, idx) => {
      assert.ok(child && child[NODE_TAG] === true, type + " child " + idx + " is not a ui node");
    });
  }
  return { [NODE_TAG]: true, type, props: props || {}, children: children || [] };
}

const strictUi = {
  col: (props, children) => makeNode("col", props, children),
  row: (props, children) => makeNode("row", props, children),
  box: (props, children) => makeNode("box", props, children),
  scroll: (props, children) => makeNode("scroll", props, children),
  divider: () => makeNode("divider"),
  spacer: () => makeNode("spacer"),
  dialogHeader: (props) => {
    assert.equal(typeof props.title, "string", "dialogHeader requires string title");
    return makeNode("dialogHeader", props);
  },
  text: (content, props, ...args) => {
    assert.equal(typeof content, "string", "ui.text first arg must be a string");
    const rendered = args.reduce((acc, a, i) => acc.replace("{" + (i + 1) + "}", String(a)), content);
    return makeNode("text", Object.assign({}, props, { rendered }));
  },
  icon: (name, props) => {
    assert.equal(typeof name, "string", "ui.icon first arg must be an icon name string");
    return makeNode("icon", Object.assign({}, props, { name }));
  },
  field: (props) => {
    assert.ok(props && props.editor && typeof props.editor.Text === "function", "ui.field requires a real editor");
    return makeNode("field", props);
  },
  select: (props) => {
    assert.ok(Array.isArray(props.options), "ui.select requires options array");
    return makeNode("select", props);
  },
  switch: (props) => makeNode("switch", props),
  button: (props) => {
    assert.equal(typeof props.text, "string", "ui.button requires text string");
    return makeNode("button", props);
  },
  iconButton: (props) => {
    assert.equal(typeof props.icon, "string", "ui.iconButton requires icon string");
    return makeNode("iconButton", props);
  },
};

function makeEditor(initial) {
  let value = typeof initial === "string" ? initial : "";
  return {
    Text: () => value,
    SetText: (next) => {
      value = typeof next === "string" ? next : "";
    },
  };
}

function findAll(node, pred, out = []) {
  if (!node || typeof node !== "object") return out;
  if (pred(node)) out.push(node);
  for (const child of node.children || []) findAll(child, pred, out);
  return out;
}

function byKey(tree, key) {
  return findAll(tree, (n) => n.props && n.props.key === key)[0] || null;
}

function harness(extra) {
  let storedSrefs = "[]";
  const drafts = [];
  const generated = [];
  let refreshes = 0;
  let closed = 0;
  const studio = studioMod.create(
    Object.assign(
      {
        ui: strictUi,
        t: (_k, _a, fallback) => fallback,
        createEditor: makeEditor,
        refresh: () => {
          refreshes += 1;
        },
        close: () => {
          closed += 1;
        },
        galleryItems: () => [{ url: "https://cdn.example.com/a.png", label: "[gpt] cat" }],
        styleRefsStore: {
          get: () => storedSrefs,
          set: (val) => {
            storedSrefs = val;
          },
        },
        createDraft: (req) => {
          drafts.push(req);
          return true;
        },
        generateNow: (req) => {
          generated.push(req);
          return true;
        },
      },
      extra || {},
    ),
  );
  return { studio, drafts, generated, getRefreshes: () => refreshes, getClosed: () => closed, getStoredSrefs: () => storedSrefs };
}

// 1. Initial image render + switch to video renders dynamic video controls & reference slots.
{
  const h = harness();
  h.studio.open({ kind: "image" });
  let tree = h.studio.render();
  assert.equal(byKey(tree, "studio-kind").props.value, "image");

  byKey(tree, "studio-kind").props.onChange({ value: "video" });
  tree = h.studio.render();
  assert.equal(byKey(tree, "studio-kind").props.value, "video");
  assert.ok(byKey(tree, "ctl-duration") || byKey(tree, "ctl-seconds"), "video duration control rendered");
  assert.ok(byKey(tree, "studio-ref-url"), "video reference input rendered");
}

// 2. Midjourney SREF: save style, inject into prompt, and warn on V8.2 + --sv 4.
{
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "midjourney", prompt: "neon cat" });
  let tree = h.studio.render();
  assert.ok(byKey(tree, "studio-sref-select"), "SREF select rendered for Midjourney");

  byKey(tree, "studio-sref-toggle").props.onPress();
  tree = h.studio.render();
  byKey(tree, "studio-sref-name").props.editor.SetText("Cyber");
  byKey(tree, "studio-sref-code").props.editor.SetText("3193102811");
  byKey(tree, "studio-sref-sv").props.onChange({ value: "4" });
  byKey(tree, "studio-sref-save").props.onPress();

  tree = h.studio.render();
  assert.equal(byKey(tree, "studio-prompt").props.editor.Text(), "neon cat --sref 3193102811 --sv 4");

  byKey(tree, "ctl-version").props.onChange({ value: "8.2" });
  tree = h.studio.render();
  const warnings = findAll(tree, (n) => n.type === "icon" && n.props.name === "outline-hexagonal-warning");
  assert.ok(warnings.length >= 1, "V8.2 + --sv 4 renders warning icon");
}

// 3. Kling 4.5 video: first_frame + last_frame submit builds exact provider options.
{
  const h = harness();
  h.studio.open({ kind: "video", provider: "reapi", model: "kling-4-5-preview", prompt: "Animate smoothly" });
  let tree = h.studio.render();

  byKey(tree, "studio-ref-url").props.editor.SetText("https://cdn.example.com/start.png");
  byKey(tree, "studio-ref-add-url").props.onPress();
  tree = h.studio.render();

  byKey(tree, "studio-ref-url").props.editor.SetText("https://cdn.example.com/end.png");
  byKey(tree, "studio-ref-add-url").props.onPress();
  tree = h.studio.render();
  byKey(tree, "studio-ref-role-1").props.onChange({ value: "last_frame" });

  tree = h.studio.render();
  byKey(tree, "studio-create").props.onPress();

  assert.equal(h.generated.length, 1);
  assert.equal(h.generated[0].model, "kling-4-5-preview");
  assert.equal(h.generated[0].options.first_frame_image, "https://cdn.example.com/start.png");
  assert.equal(h.generated[0].options.last_frame_image, "https://cdn.example.com/end.png");
  assert.equal(h.getClosed(), 1);
}

// 3b. CometAPI shows all image models (including instant/sync models) and OpenAI is listed; Advanced collapses cleanly.
{
  const h = harness();
  h.studio.open({ kind: "image", provider: "cometapi" });
  let tree = h.studio.render();
  const provs = byKey(tree, "studio-provider").props.options.map((o) => o.value);
  assert.ok(provs.includes("openai"), "openai provider is listed");
  const cometModels = byKey(tree, "studio-model").props.options.map((o) => o.value);
  assert.ok(cometModels.length >= 5, "all CometAPI image models are shown: " + cometModels.join(", "));
  assert.ok(cometModels.includes("gpt-image-2"), "gpt-image-2 included");
  assert.ok(cometModels.includes("gemini-nano-banana-3"), "gemini-nano-banana-3 included");

  h.studio.open({ kind: "image", provider: "reapi", model: "midjourney" });
  tree = h.studio.render();
  assert.equal(byKey(tree, "ctl-aspect_ratio").type, "select", "Midjourney aspect_ratio is a select dropdown");
  assert.ok(byKey(tree, "studio-advanced-toggle"), "Midjourney collapses extra controls into Advanced");
  assert.equal(byKey(tree, "ctl-stylize"), null, "Advanced controls hidden by default");
  byKey(tree, "studio-advanced-toggle").props.onPress();
  tree = h.studio.render();
  assert.ok(byKey(tree, "ctl-stylize"), "Advanced controls expand on toggle");
}

// 4. Empty prompt shows error and never calls createDraft.
{
  const h = harness();
  h.studio.open({ kind: "image", prompt: "   " });
  let tree = h.studio.render();
  byKey(tree, "studio-create").props.onPress();
  tree = h.studio.render();
  assert.equal(h.drafts.length, 0);
  const danger = findAll(tree, (n) => n.type === "text" && n.props.color === "status-danger");
  assert.ok(danger.length >= 1, "empty prompt renders error text");
}

// 5. Official Rune icons only in lib/studio.js.
{
  const allowed = new Set([
    "outline-photo",
    "outline-video",
    "outline-audio",
    "outline-trash",
    "plus",
    "close",
    "outline-hexagonal-warning",
  ]);
  const src = fs.readFileSync(path.join(__dirname, "../lib/studio.js"), "utf8");
  for (const m of src.matchAll(/icon:\s*"([a-z0-9-]+)"/g)) {
    assert.ok(allowed.has(m[1]), "non-official icon: " + m[1]);
  }
  for (const m of src.matchAll(/ui\.icon\(\s*"([a-z0-9-]+)"/g)) {
    assert.ok(allowed.has(m[1]), "non-official icon: " + m[1]);
  }
}

// 6. Presets: available shapes are offered, applied on Generate, and unbuildable shapes are hidden.
{
  const presets = require("../lib/presets");
  const h = harness();
  h.studio.open({ kind: "image", provider: "reapi", model: "nano-banana-2.1", prompt: "a fern" });
  let tree = h.studio.render();
  const select = byKey(tree, "studio-preset");
  assert.ok(select, "preset select rendered for a model with shapes");
  assert.ok(select.props.options.some((o) => o.value === "wallpaper"), "wallpaper is offered");
  select.props.onChange({ value: "wallpaper" });
  tree = h.studio.render();
  byKey(tree, "studio-create").props.onPress();
  assert.equal(h.generated.length, 1);
  assert.equal(h.generated[0].preset, "wallpaper");
  assert.deepEqual(
    h.generated[0].options,
    presets.applyPreset("wallpaper", "reapi", "nano-banana-2.1", {}, "a fern"),
    "the chosen shape is really in the request options",
  );

  const fixed = harness();
  fixed.studio.open({ kind: "image", provider: "cometapi", model: "gpt-image-2.6-flare", prompt: "a square" });
  tree = fixed.studio.render();
  const fixedSelect = byKey(tree, "studio-preset");
  assert.ok(fixedSelect, "a model with only some shapes still has the select");
  const values = fixedSelect.props.options.map((o) => o.value);
  assert.equal(values.includes("wallpaper"), false, "an unavailable shape is not offered");
  assert.equal(values.includes("mobile"), false, "an unavailable shape is not offered");
  assert.ok(values.includes("post") && values.includes(""), "post and Auto stay offered: " + values.join(","));
}

// 7. A draft that fails validation keeps the dialog open with the prompt intact, and a pending press disables repeats.
(async () => {
  const drafts = [];
  let rejectDraft = null;
  const h = harness({
    createDraft: (req) => {
      drafts.push(req);
      return new Promise((_resolve, reject) => {
        rejectDraft = reject;
      });
    },
  });
  h.studio.open({ kind: "image", provider: "reapi", model: "nano-banana-2.1", prompt: "keep me" });
  let tree = h.studio.render();
  const first = byKey(tree, "studio-save-draft").props.onPress();
  tree = h.studio.render();
  assert.equal(byKey(tree, "studio-save-draft").props.disabled, true, "the buttons are disabled while checking");
  assert.equal(byKey(tree, "studio-save-draft").props.onPress(), false, "a second press is ignored");
  assert.equal(drafts.length, 1);
  rejectDraft(new Error("no reapi key is stored"));
  await first;
  tree = h.studio.render();
  assert.equal(h.getClosed(), 0, "the dialog stays open after a refused draft");
  assert.equal(byKey(tree, "studio-prompt").props.editor.Text(), "keep me", "the prompt is not lost");
  assert.ok(findAll(tree, (n) => n.type === "text" && String(n.props.rendered || "").includes("no reapi key is stored")).length >= 1, "the error is shown in the dialog");
  assert.equal(byKey(tree, "studio-save-draft").props.disabled, false, "the buttons work again");
  console.log("studio.test.js: all tests passed");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
