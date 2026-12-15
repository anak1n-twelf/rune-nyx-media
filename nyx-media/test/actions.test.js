"use strict";

// Gallery actions wiring in init.js (steps 4-5): the panel's selection bar calls useAsReference (the host
// Composer service when there is one, the clipboard otherwise) and edit (the native Edit dialog, which
// creates an approval draft through watcher.draft and never POSTs), favorites persist through the watcher,
// and the commands / composer pill / menu item only filter and open the panel. The host's task, Http,
// Process, Secrets, Store, Composer, Clipboard, Dialog and Layout are stubbed; TEST-SECRET-123 is a
// placeholder and no network call is made.

const assert = require("assert");
const Module = require("module");

const SECRET = "TEST-SECRET-123";
const URL_A = "https://cdn.example.com/a.png";
const URL_B = "https://cdn.example.com/b.png";

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (err) {
    failed += 1;
    console.log("FAIL " + name + "\n     " + String(err && err.message).split("\n").join("\n     "));
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await tick();
  }
}

// A recording ui like test/panel.test.js: ui.x(props, children) -> { type, props, children }.
function recorder() {
  const handler = {
    get(target, name) {
      if (name === "text") {
        return (fmt, props, ...values) => ({ type: "text", props: props || {}, text: String(fmt).replace("{1}", String(values[0])) });
      }
      if (name === "each") {
        return (items, key, version, build) => items.map(build);
      }
      if (name === "icon") {
        return (iconName, props) => ({ type: "icon", props: Object.assign({ name: iconName }, props || {}) });
      }
      return (props, children) => ({ type: String(name), props: props || {}, children: children || [] });
    },
  };
  return new Proxy({}, handler);
}

function walk(node, visit, seen) {
  if (!node || typeof node !== "object") {
    return;
  }
  const visited = seen || new Set();
  if (visited.has(node)) {
    return;
  }
  visited.add(node);
  visit(node);
  for (const value of Object.values(node)) {
    walk(value, visit, visited);
  }
}

function find(node, predicate) {
  const out = [];
  walk(node, (item) => {
    if (predicate(item)) {
      out.push(item);
    }
  });
  return out;
}

function pressButton(tree, text) {
  const found = find(tree, (n) => n.type === "button" && n.props.text === text);
  assert(found.length === 1, "button " + JSON.stringify(text) + " found once, got " + found.length);
  found[0].props.onPress();
}

const realNow = Date.now;
let clock = 5000000;
const spawned = [];
global.task = {
  spawn: (fn) => {
    spawned.push(Promise.resolve().then(fn));
  },
  wait: async (seconds) => {
    clock += seconds * 1000;
  },
};
Date.now = () => clock;

const ui = recorder();
const load = Module._load;
Module._load = function (request) {
  if (request === "@opencode/plugin") {
    return { defineWindow: (fn) => fn };
  }
  if (request === "@opencode/ui") {
    return ui;
  }
  return load.apply(this, arguments);
};

function host(options) {
  const opts = options || {};
  const secrets = new Map(opts.noKey ? [] : [["nyx.reapi.apiKey", SECRET], ["nyx.cometapi.apiKey", SECRET]]);
  const values = new Map();
  const http = { calls: [] };
  http.FetchAsync = async (req) => {
    http.calls.push(req);
    if (req.url && req.url.endsWith("/balance")) {
      return { ok: true, status: 200, text: '{"balance":900}' };
    }
    return { ok: true, status: 200, text: '{"id":"task_x","status":"processing"}' };
  };
  const toasts = [];
  const tools = {};
  const panels = [];
  const dialogs = {};
  const commands = {};
  const menuItems = [];
  let pill = null;
  const composer = { inserts: [], focuses: [] };
  const clipboard = { copies: [] };
  const dialogRec = { opens: [], closed: 0 };
  const layout = { opens: [] };
  const ctx = {
    AddMcpTool: (spec) => {
      tools[spec.name] = spec;
    },
    AddSettingsPage: () => {},
    AddPanel: (spec) => {
      panels.push(spec);
    },
    AddCodeBlock: () => {},
    AddDialog: (spec) => {
      dialogs[spec.id] = spec;
    },
    AddCommand: (spec) => {
      commands[spec.id] = spec;
    },
    AddComposerPill: (spec) => {
      pill = spec;
    },
    AddMenuItem: (spec) => {
      menuItems.push(spec);
    },
    CreateEditor: (text) => ({ t: text || "", Text() { return this.t; }, SetText(v) { this.t = v; } }),
    CreateSignal: () => {
      let v = 0;
      return { Fire() { v += 1; }, Version() { return v; } };
    },
    GetService: (name) => {
      if (name === "Secrets") {
        return {
          GetAsync: async (k) => (secrets.has(k) ? secrets.get(k) : null),
          SetAsync: async (k2, v) => { secrets.set(k2, v); return true; },
          DeleteAsync: async (k) => secrets.delete(k),
        };
      }
      if (name === "Http") return http;
      if (name === "Process") {
        return { RunAsync: async () => ({ ok: true, code: 0, stdout: "200 10 image/png accepted\n", stderr: "" }) };
      }
      if (name === "App") return { DownloadsDir: () => "C:\\Users\\me\\Downloads" };
      if (name === "Store") {
        return {
          Value: (n2, def) => {
            if (!values.has(n2)) values.set(n2, def);
            return { Get: () => values.get(n2), Set: (v) => { values.set(n2, v); }, Version: () => 0 };
          },
        };
      }
      if (name === "Toast") {
        return {
          Success: (title, body) => toasts.push(["success", title, body]),
          Error: (title, body) => toasts.push(["error", title, body]),
        };
      }
      if (name === "Layout") {
        return {
          OpenPanel: (id, o) => layout.opens.push([id, o || null]),
          PanelState: () => "closed",
          RegionOpen: () => false,
        };
      }
      if (name === "Composer" && opts.composer) {
        return {
          InsertText: (text) => { composer.inserts.push(text); },
          Focus: () => { composer.focuses.push(true); },
        };
      }
      if (name === "Clipboard" && opts.clipboard) {
        return { CopyText: (text) => { clipboard.copies.push(text); } };
      }
      if (name === "Dialog") {
        return {
          Open: (id, props) => dialogRec.opens.push({ id: id, props: props || {} }),
          Close: () => { dialogRec.closed += 1; },
        };
      }
      throw new Error("no service " + name);
    },
  };
  if (opts.jobs !== undefined) {
    values.set("jobs", JSON.stringify(opts.jobs));
  }
  values.set("approval", "on");
  delete require.cache[require.resolve("../init.js")];
  require("../init.js")(ctx);
  return {
    ctx,
    tools,
    http,
    toasts,
    values,
    secrets,
    panels,
    dialogs,
    commands,
    menuItems,
    pill: () => pill,
    composer,
    clipboard,
    dialogRec,
    layout,
  };
}

function storedJobs(h) {
  const text = h.values.get("jobs");
  return typeof text === "string" ? JSON.parse(text) : [];
}

function storedPrefs(h) {
  const text = h.values.get("panelPrefs");
  return typeof text === "string" && text !== "" ? JSON.parse(text) : {};
}

const view = { Memo: (key, version, fn) => fn() };

function renderPanel(h) {
  assert(h.panels.length === 1, "one panel registered");
  return h.panels[0].render(view, { width: 380, sessionId: "ses_test" });
}

function selectJob(h, jobId) {
  let tree = renderPanel(h);
  const selects = find(tree, (n) => n.type === "iconButton" && n.props.label === "Select image" && n.props.pressed === false);
  assert(selects.length > 0, "an unselected image to select");
  selects[0].props.onPress();
  tree = renderPanel(h);
  return tree;
}

function imageJob(jobId, url) {
  return {
    provider: "reapi",
    jobId: jobId,
    kind: "image",
    model: "gpt-image-2.6-flare",
    prompt: "a blue apple",
    state: "completed",
    createdAt: 1000,
    finishedAt: 2000,
    files: ["C:\\out\\" + jobId + ".png"],
    artifacts: [url],
    sessionId: "ses_test",
  };
}

(async () => {
  console.log("actions: init.js gallery wiring (reference, edit dialog, commands)\n");

  await test("use as reference: with a Composer service the text lands in the composer, focused, and nothing is generated", async () => {
    const h = host({ composer: true, clipboard: true, jobs: [imageJob("task_a", URL_A), imageJob("task_b", URL_B)] });
    selectJob(h, "task_a");
    let tree = selectJob(h, "task_b");
    pressButton(tree, "Use as reference");
    await settle();
    assert.strictEqual(h.composer.inserts.length, 1, "one insert");
    const text = h.composer.inserts[0];
    assert.ok(text.includes("nyx_media_generate") && text.includes("image_urls"), "the text names the tool and image_urls: " + text);
    assert.ok(text.includes(URL_A) && text.includes(URL_B), "both selected urls are in the text");
    assert.strictEqual(h.composer.focuses.length, 1, "the composer is focused after inserting");
    assert.strictEqual(h.clipboard.copies.length, 0, "the clipboard is not used when the composer worked");
    assert.ok(h.toasts.some((t) => t[0] === "success"), "a success toast: " + JSON.stringify(h.toasts));
    assert.strictEqual(h.http.calls.length, 0, "nothing was sent to a provider");
    assert.strictEqual(storedJobs(h).length, 2, "no draft or job was created");
  });

  await test("use as reference: without a Composer the urls are copied to the clipboard with a toast", async () => {
    const h = host({ clipboard: true, jobs: [imageJob("task_a", URL_A)] });
    const tree = selectJob(h, "task_a");
    pressButton(tree, "Use as reference");
    await settle();
    assert.deepStrictEqual(h.clipboard.copies, [URL_A], "the selected urls were copied");
    assert.ok(h.toasts.some((t) => t[0] === "success"), "a success toast: " + JSON.stringify(h.toasts));
    assert.strictEqual(h.http.calls.length, 0);
  });

  await test("use as reference: more than 16 urls is refused with the limit, nothing inserted or copied", async () => {
    const many = imageJob("task_many", URL_A);
    many.artifacts = Array.from({ length: 17 }, (_, i) => "https://cdn.example.com/m" + i + ".png");
    const h = host({ composer: true, clipboard: true, jobs: [many] });
    const tree = selectJob(h, "task_many");
    pressButton(tree, "Use as reference");
    await settle();
    assert.strictEqual(h.composer.inserts.length, 0, "nothing was inserted into the composer");
    assert.strictEqual(h.clipboard.copies.length, 0, "nothing was copied either");
    assert.ok(
      h.toasts.some((t) => t[0] === "error" && /16/.test(t[2] || "")),
      "an error toast naming the limit: " + JSON.stringify(h.toasts),
    );
    assert.strictEqual(h.http.calls.length, 0, "nothing was generated or sent");
  });

  await test("edit: the dialog creates an approval draft with image_urls and the validated preset, sends nothing, and closes", async () => {
    const h = host({ jobs: [imageJob("task_a", URL_A)] });
    const tree = selectJob(h, "task_a");
    pressButton(tree, "Edit");
    assert.strictEqual(h.dialogRec.opens.length, 1, "the edit dialog opened");
    assert.strictEqual(h.dialogRec.opens[0].id, "edit");
    assert.deepStrictEqual(h.dialogRec.opens[0].props.urls, [URL_A]);
    assert.ok(h.dialogs.edit, "the edit dialog was registered with AddDialog");
    const renderDialog = () => h.dialogs.edit.render(view, { data: h.dialogRec.opens[0].props });
    let dlg = renderDialog();
    const field = find(dlg, (n) => n.type === "field" && n.props.key === "nyx-edit-prompt");
    assert.strictEqual(field.length, 1, "the prompt field");
    field[0].props.editor.SetText("make it blue at dawn");
    const modelSelect = find(dlg, (n) => n.type === "select" && n.props.key === "nyx-edit-model");
    assert.strictEqual(modelSelect.length, 1, "the model select");
    assert.ok(modelSelect[0].props.options.some((o) => o.value === "gpt-image-2.4"), "a reference-capable poll model is offered: " + modelSelect[0].props.options.map((o) => o.value).join(","));
    modelSelect[0].props.onChange({ value: "gpt-image-2.4" });
    dlg = renderDialog();
    const presetSelect = find(dlg, (n) => n.type === "select" && n.props.key === "nyx-edit-preset");
    assert.strictEqual(presetSelect.length, 1, "the preset select");
    presetSelect[0].props.onChange({ value: "wallpaper" });
    dlg = renderDialog();
    pressButton(dlg, "Create draft");
    await settle();
    const stored = storedJobs(h);
    assert.strictEqual(stored.length, 2, "one new draft next to the seeded job");
    const draft = stored.find((j) => j.state === "approval");
    assert.ok(draft, "the new entry waits for the approval click: " + JSON.stringify(stored.map((j) => j.state)));
    assert.strictEqual(draft.kind, "image");
    assert.strictEqual(draft.model, "gpt-image-2.4");
    assert.deepStrictEqual(draft.request.options.image_urls, [URL_A], "the selected image is the reference");
    assert.strictEqual(draft.request.options.size, "2048x1152", "the wallpaper preset was applied and validated");
    assert.strictEqual(draft.preset, "wallpaper", "the preset id rides on the draft for the approval card");
    assert.strictEqual(draft.sessionId, "ses_test", "the draft belongs to the session the panel was drawn for");
    assert.strictEqual(h.http.calls.length, 0, "no POST and no GET: a draft spends nothing");
    assert.strictEqual(h.dialogRec.closed, 1, "the dialog closed after creating the draft");
    assert.ok(h.layout.opens.some((o) => o[0] === "jobs"), "the panel was brought to the front");
    assert.ok(h.toasts.some((t) => t[0] === "success"), "a success toast: " + JSON.stringify(h.toasts));
    assert.ok(!JSON.stringify(stored).includes(SECRET), "no key material in the store");
  });

  await test("edit: with no stored key the create is refused with an explanation and no draft", async () => {
    const h = host({ noKey: true, jobs: [imageJob("task_a", URL_A)] });
    const tree = selectJob(h, "task_a");
    pressButton(tree, "Edit");
    const renderDialog = () => h.dialogs.edit.render(view, { data: h.dialogRec.opens[0].props });
    let dlg = renderDialog();
    find(dlg, (n) => n.type === "field" && n.props.key === "nyx-edit-prompt")[0].props.editor.SetText("make it blue");
    pressButton(dlg, "Create draft");
    await settle();
    assert.strictEqual(storedJobs(h).length, 1, "no draft without a key: " + JSON.stringify(storedJobs(h).map((j) => j.state)));
    assert.strictEqual(h.http.calls.length, 0, "nothing was sent");
    assert.strictEqual(h.dialogRec.closed, 0, "the dialog stays open so the user can fix it");
    assert.ok(h.toasts.some((t) => t[0] === "error" && /key/i.test(t[2] || "")), "an error toast naming the missing key: " + JSON.stringify(h.toasts));
  });

  await test("entries: commands, pill and menu item filter the panel and open it, without routing any text", async () => {
    const h = host({ composer: true, jobs: [imageJob("task_a", URL_A)] });
    assert.ok(h.commands["open-images"] && h.commands["open-video"] && h.commands["open-music"], "kind commands registered");
    assert.ok(h.commands["open-preset-wallpaper"] && h.commands["open-preset-mobile"] && h.commands["open-preset-post"], "preset commands registered");
    h.commands["open-video"].run();
    assert.strictEqual(storedPrefs(h).kind, "video");
    assert.strictEqual(storedPrefs(h).preset, "");
    h.commands["open-preset-wallpaper"].run();
    assert.strictEqual(storedPrefs(h).kind, "image");
    assert.strictEqual(storedPrefs(h).preset, "wallpaper");
    const pill = h.pill();
    assert.ok(pill, "the composer pill was registered");
    const shown = pill.show({});
    assert.ok(shown && shown.label && shown.icon, "the pill shows: " + JSON.stringify(shown));
    pill.run();
    assert.strictEqual(h.menuItems.length, 1, "one menu item");
    assert.strictEqual(h.menuItems[0].menu, "session.panel");
    h.menuItems[0].run();
    assert.ok(h.layout.opens.length >= 3 && h.layout.opens.every((o) => o[0] === "jobs"), "every entry point opened the panel: " + JSON.stringify(h.layout.opens));
    assert.strictEqual(h.composer.inserts.length, 0, "no text was routed into the composer");
    assert.strictEqual(h.http.calls.length, 0, "nothing was generated or sent");
    assert.strictEqual(storedJobs(h).length, 1, "no draft was created");
  });

  await test("favorites: the panel toggle persists through the watcher into the jobs store", async () => {
    const h = host({ jobs: [imageJob("task_a", URL_A)] });
    let tree = renderPanel(h);
    let fav = find(tree, (n) => n.type === "iconButton" && n.props.label === "Mark as favorite");
    assert.strictEqual(fav.length, 1, "the favorite toggle");
    fav[0].props.onPress();
    assert.strictEqual(storedJobs(h)[0].favorite, true, "favorite persisted in the store");
    tree = renderPanel(h);
    fav = find(tree, (n) => n.type === "iconButton" && n.props.label === "Remove from favorites");
    assert.strictEqual(fav.length, 1, "one unfavorite toggle");
    assert.strictEqual(fav[0].props.pressed, true, "pressed once stored");
    fav[0].props.onPress();
    assert.strictEqual(storedJobs(h)[0].favorite, false, "unfavorite persists too");
  });

  Date.now = realNow;
  delete global.task;
  console.log("\n" + passed + " passed, " + failed + " failed");
  process.exitCode = failed === 0 ? 0 : 1;
})();