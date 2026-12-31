"use strict";

// Gallery actions wiring in init.js (steps 4-5): the panel's selection bar calls useAsReference (the host
// Composer service when there is one, the clipboard otherwise) and edit (the native Edit dialog, which
// creates an approval draft through watcher.draft and never POSTs), favorites persist through the watcher,
// and the commands / composer pill / composer menu items only filter and open the panel. The host's task,
// Http, Process, Secrets, Store, Composer, Clipboard, Dialog and Layout are stubbed; TEST-SECRET-123 is a
// placeholder and no network call is made.

const assert = require("assert");
const Module = require("module");
const locale = require("../locales/en.json");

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
global.task = {
  spawn: (fn) => {
    Promise.resolve().then(fn);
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
  const pages = [];
  const dialogs = {};
  const commands = {};
  const menuItems = [];
  const slots = [];
  const mentionProviders = [];
  let pill = null;
  const pillRefreshes = { count: 0 };
  const slotRefreshes = { count: 0 };
  const composer = { inserts: [], focuses: [] };
  const clipboard = { copies: [] };
  const dialogRec = { opens: [], closed: 0 };
  const layout = { opens: [] };
  const ctx = {
    AddMcpTool: (spec) => {
      tools[spec.name] = spec;
    },
    AddSettingsPage: (spec) => {
      pages.push(spec);
    },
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
      return {
        Withdraw: () => {},
        Refresh: () => {
          pillRefreshes.count += 1;
        },
      };
    },
    AddMenuItem: (spec) => {
      menuItems.push(spec);
    },
    AddSlot: (spec) => {
      slots.push(spec);
      return {
        Withdraw: () => {},
        Refresh: () => {
          slotRefreshes.count += 1;
        },
      };
    },
    AddMentionProvider: (spec) => {
      mentionProviders.push(spec);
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
      if (name === "App") {
        return {
          DownloadsDir: () => "C:\\Users\\me\\Downloads",
          Route: () =>
            opts.routeSessionId
              ? { kind: "session", sessionId: opts.routeSessionId }
              : { kind: "home", sessionId: "" },
          ReducedMotion: () => opts.reducedMotion === true,
        };
      }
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
      if (name === "I18n" && opts.i18n) {
        return { T: (key) => (typeof locale[key] === "string" ? locale[key] : key) };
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
  if (opts.showComposerPill !== undefined) {
    values.set("showComposerPill", opts.showComposerPill);
  }
  if (opts.showComposerToolbar !== undefined) {
    values.set("showComposerToolbar", opts.showComposerToolbar);
  }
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
    pages,
    dialogs,
    commands,
    menuItems,
    slots,
    mentionProviders,
    pill: () => pill,
    pillRefreshes: pillRefreshes,
    slotRefreshes: slotRefreshes,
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
  console.log("actions: init.js gallery wiring (reference, commands)\n");

  await test("use as reference: the composer opens with the pictures in a model that takes them; nothing is sent", async () => {
    const h = host({ composer: true, clipboard: true, jobs: [imageJob("task_a", URL_A), imageJob("task_b", URL_B)] });
    await settle();
    selectJob(h, "task_a");
    const tree = selectJob(h, "task_b");
    pressButton(tree, "Use as reference");
    await settle();
    const shown = JSON.stringify(h.dialogs.studio.render(view, {}));
    assert.strictEqual(h.dialogRec.opens[0].id, "studio", "the composer opened");
    assert.strictEqual(find(h.dialogs.studio.render(view, {}), (n) => n.props && n.props.label === "Remove").length, 2, "both pictures are in it: " + shown.slice(0, 200));
    assert.strictEqual(h.composer.inserts.length, 0, "nothing is written in the chat");
    assert.strictEqual(h.clipboard.copies.length, 0);
    assert.strictEqual(h.http.calls.length, 0, "nothing was sent to a provider");
    assert.strictEqual(storedJobs(h).length, 2, "no draft or job was created");
  });

  await test("entries: commands, pill and open-panel command filter the panel and open it, without routing any text", async () => {
    const h = host({ composer: true, jobs: [imageJob("task_a", URL_A)] });
    assert.ok(h.commands["open-images"] && h.commands["open-video"] && h.commands["open-music"], "kind commands registered");
    assert.ok(h.commands["open-preset-wallpaper"] && h.commands["open-preset-mobile"] && h.commands["open-preset-post"], "preset commands registered");
    assert.ok(h.commands["open-panel"], "the open-panel command stays registered");
    h.commands["open-panel"].run();
    assert.deepStrictEqual(h.layout.opens[h.layout.opens.length - 1][0], "jobs", "open-panel opens the panel");
    const panels = h.layout.opens.length;
    h.commands["open-video"].run();
    h.commands["open-speech"].run();
    h.commands["open-preset-wallpaper"].run();
    assert.strictEqual(h.dialogRec.opens.length, 3, "each kind and each shape opens the composer");
    assert.strictEqual(h.layout.opens.length, panels, "and leaves the panel alone");
    const pill = h.pill();
    assert.ok(pill, "the composer pill was registered");
    const shown = pill.show({});
    assert.ok(shown && shown.label && shown.icon, "the pill shows: " + JSON.stringify(shown));
    pill.run();
    const panelItems = h.menuItems.filter((item) => item.menu === "session.panel");
    assert.strictEqual(panelItems.length, 0, "no session.panel menu item duplicates the panel launcher");
    assert.ok(h.layout.opens.length >= 2 && h.layout.opens.every((o) => o[0] === "jobs"), "every entry point opened the panel: " + JSON.stringify(h.layout.opens));
    assert.strictEqual(h.composer.inserts.length, 0, "no text was routed into the composer");
    assert.strictEqual(h.http.calls.length, 0, "nothing was generated or sent");
    assert.strictEqual(storedJobs(h).length, 1, "no draft was created");
  });

  await test("new tab launcher: one entry with its name alone and its own icon, and no session.panel duplicate", async () => {
    const h = host({ i18n: true, jobs: [imageJob("task_a", URL_A)] });
    assert.strictEqual(h.panels.length, 1, "one panel registered");
    const launcher = h.panels[0];
    assert.strictEqual(launcher.id, "jobs");
    assert.strictEqual(launcher.title, "Nyx Studio");
    assert.strictEqual(launcher.description, undefined, "the launcher card shows the name alone, as the others");
    assert.strictEqual(launcher.icon, "models", "the launcher uses the app's sparkle");
    assert.strictEqual(launcher.launcher, undefined, "offered in the + menu and the New tab view by default");
    assert.ok(launcher.mobile && launcher.mobile.icon === "models", "the narrow view uses the same icon");
    const panelItems = h.menuItems.filter((item) => item.menu === "session.panel");
    assert.strictEqual(panelItems.length, 0, "no second New tab entry through session.panel");
    assert.ok(
      h.menuItems.every((item) => item.menu !== "session.panel" || item.id !== "nyx-open"),
      "the old nyx-open menu item is gone",
    );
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

  // The composer with a line written in it: ask() presses Generate in a fresh drawing.
  async function written(approval) {
    const h = host({});
    h.values.set("approval", approval);
    await settle();
    h.menuItems.find((item) => item.id === "nyx-composer-image").run();
    const draw = () => h.dialogs.studio.render(view, {});
    h.write = () => find(draw(), (n) => n.type === "field" && n.props.editor && n.props.label === "Prompt")[0].props.editor.SetText("a line meant for the chat");
    h.write();
    h.posts = () => h.http.calls.filter((c) => c.method === "POST").length;
    h.ask = async () => {
      pressButton(draw(), "Generate");
      await settle();
    };
    return h;
  }

  await test("composer: with approval on, Generate leaves one approval card and sends nothing", async () => {
    const h = await written("on");
    await h.ask();
    await h.ask();
    const jobs = storedJobs(h);
    assert.strictEqual(jobs.length, 1, "a second press asks for nothing more");
    assert.strictEqual(jobs[0].state, "approval");
    assert.ok(jobs[0].chatAt > 0 && !jobs[0].askedAt, "it is drawn in the chat, and no agent is told");
    assert.strictEqual(jobs[0].request.prompt, "a line meant for the chat");
    assert.strictEqual(h.posts(), 0, "nothing was sent");
    assert.ok(h.layout.opens.length > 0, "the panel with the card is shown");
  });

  await test("composer: with approval off, Generate sends at once, and a double press only once", async () => {
    const h = await written("off");
    // The watch loop's waits move the simulated clock: held, so both presses fall in the same moment.
    const wait = global.task.wait;
    global.task.wait = () => new Promise(() => {});
    await h.ask();
    await h.ask();
    assert.strictEqual(h.posts(), 1);
    clock += 5000;
    h.write();
    await h.ask();
    assert.strictEqual(h.posts(), 2, "pressing again later is a new generation");
    global.task.wait = wait;
  });

  await test("composer.add menu: each kind opens the composer", async () => {
    const h = host({ jobs: [imageJob("task_a", URL_A)] });
    const items = h.menuItems.filter((item) => item.menu === "composer.add");
    assert.deepStrictEqual(items.map((item) => item.id), ["nyx-composer-image", "nyx-composer-video", "nyx-composer-music", "nyx-composer-speech"]);
    items.forEach((item) => item.run());
    assert.strictEqual(h.dialogRec.opens.length, 4);
    assert.ok(h.dialogRec.opens.every((one) => one.id === "studio"));
    assert.strictEqual(h.http.calls.length, 0, "nothing was generated or sent");
  });

  await test("mention provider: completed image and video public URLs, synchronously, text is the URL and note the model", async () => {
    const manyUrls = Array.from({ length: 40 }, (_, i) => "https://cdn.example.com/m" + i + ".png");
    const jobs = [
      { provider: "reapi", jobId: "task_many", kind: "image", model: "bulk-model", state: "completed", createdAt: 1, finishedAt: 2, prompt: "many", artifacts: manyUrls },
      { provider: "reapi", jobId: "task_watch", kind: "image", model: "watching-model", state: "watching", createdAt: 1, prompt: "still making", artifacts: [URL_B] },
      {
        provider: "reapi",
        jobId: "task_video",
        kind: "video",
        model: "veo-3",
        state: "completed",
        createdAt: 3,
        finishedAt: 4,
        prompt: "a clip of waves",
        artifacts: ["https://cdn.example.com/v.mp4"],
      },
      imageJob("task_img", URL_A),
    ];
    const h = host({ jobs });
    assert.strictEqual(h.mentionProviders.length, 1, "one mention provider");
    const provider = h.mentionProviders[0];
    assert.strictEqual(provider.id, "nyx");
    assert.strictEqual(provider.prefix, "img:");
    const all = provider.query("", {});
    assert.ok(Array.isArray(all) && all.length === 32, "capped at 32 items: " + all.length);
    const urls = all.map((item) => item.text);
    assert.ok(urls.includes(URL_A), "the completed image URL is offered");
    assert.ok(urls.includes("https://cdn.example.com/v.mp4"), "the completed video URL is offered");
    assert.ok(!urls.includes(URL_B), "a job still watching is not offered");
    const image = all.find((item) => item.text === URL_A);
    assert.strictEqual(image.note, "gpt-image-2.6-flare");
    assert.strictEqual(image.label, "[gpt-image-2.6-flare] a blue apple");
    const video = all.find((item) => item.text === "https://cdn.example.com/v.mp4");
    assert.strictEqual(video.note, "veo-3");
    const filtered = provider.query("img:waves", {});
    assert.deepStrictEqual(filtered.map((item) => item.text), ["https://cdn.example.com/v.mp4"]);
  });

  await test("composer toolbar slot: hidden with nothing running, a spinner and a number that open the panel", async () => {
    const h = host({ jobs: [imageJob("task_a", URL_A)] });
    const slot = h.slots.find((entry) => entry.id === "nyx-composer-toolbar");
    assert.ok(slot, "slot registered");
    assert.strictEqual(slot.at, "composer.toolbar");
    assert.strictEqual(slot.render(view, { compact: false }), null, "nothing running hides the slot");
    // Seed a watching job after startup so the watcher polls nothing in this test.
    h.values.set(
      "jobs",
      JSON.stringify([
        { provider: "reapi", jobId: "task_run", model: "gpt-image-2.6", kind: "image", state: "watching", createdAt: 1000, prompt: "a cat", sessionId: "ses_test" },
      ]),
    );
    const full = slot.render(view, { compact: false });
    assert.strictEqual(full.props.help, "Nyx: 1 running", "its words are under the pointer");
    assert.deepStrictEqual(find(full, (n) => n.type === "text").map((n) => n.text), ["1"]);
    full.props.onPress();
    assert.ok(h.layout.opens.some((open) => open[0] === "jobs"), "pressing it opens the panel");
  });

  await test("composer pill: hidden when showComposerPill is off, and the settings switch refreshes it live", async () => {
    const h = host({});
    assert.ok(h.pill(), "the composer pill is registered");
    assert.ok(h.pill().show({}), "shown by default with no stored key");

    const off = host({ showComposerPill: "off" });
    assert.ok(off.pill(), "still registered when hidden");
    assert.strictEqual(off.pill().show({}), null, "off returns null from show");

    const page = h.pages[0];
    find(page.render(undefined, {}), (n) => n.type === "button" && n.props.key === "nyx-tab-general")[0].props.onPress();
    let tree = page.render(undefined, 420);
    let toggle = find(tree, (n) => n.type === "switch" && n.props.key === "nyx-composer-pill-switch");
    assert.strictEqual(toggle.length, 1, "the settings switch is drawn");
    const before = h.pillRefreshes.count;
    toggle[0].props.onChange({ checked: false });
    assert.strictEqual(h.values.get("showComposerPill"), "off");
    assert.strictEqual(h.pillRefreshes.count, before + 1, "the contribution was refreshed");
    assert.strictEqual(h.pill().show({}), null, "off hides the pill at once");

    tree = page.render(undefined, 420);
    toggle = find(tree, (n) => n.type === "switch" && n.props.key === "nyx-composer-pill-switch");
    toggle[0].props.onChange({ checked: true });
    assert.strictEqual(h.values.get("showComposerPill"), "on");
    assert.ok(h.pill().show({}), "back on shows the pill again");
  });

  await test("composer toolbar: shown by default, hidden when showComposerToolbar is off, and the switch refreshes it live", async () => {
    const h = host({});
    const slot = h.slots.find((entry) => entry.id === "nyx-composer-toolbar");
    assert.ok(slot, "slot registered");
    h.values.set(
      "jobs",
      JSON.stringify([
        { provider: "reapi", jobId: "task_run", model: "gpt-image-2.6", kind: "image", state: "watching", createdAt: 1000, prompt: "a cat", sessionId: "ses_test" },
      ]),
    );
    let tree = slot.render(view, { compact: false });
    assert.ok(tree, "shown by default with no stored key");
    assert.strictEqual(find(tree, (n) => n.type === "text" && n.text === "1").length, 1, "running count is rendered");

    const off = host({ showComposerToolbar: "off" });
    const offSlot = off.slots.find((entry) => entry.id === "nyx-composer-toolbar");
    assert.ok(offSlot, "still registered when hidden");
    off.values.set(
      "jobs",
      JSON.stringify([
        { provider: "reapi", jobId: "task_run", model: "gpt-image-2.6", kind: "image", state: "watching", createdAt: 1000, prompt: "a cat", sessionId: "ses_test" },
      ]),
    );
    assert.strictEqual(offSlot.render(view, { compact: false }), null, "off returns null from render");

    const page = off.pages[0];
    find(page.render(undefined, {}), (n) => n.type === "button" && n.props.key === "nyx-tab-general")[0].props.onPress();
    tree = page.render(undefined, 420);
    let toggle = find(tree, (n) => n.type === "switch" && n.props.key === "nyx-composer-toolbar-switch");
    assert.strictEqual(toggle.length, 1, "the settings switch is drawn");
    assert.strictEqual(toggle[0].props.checked, false, "the redrawn page reads the saved off");
    const before = off.slotRefreshes.count;
    toggle[0].props.onChange({ checked: true });
    assert.strictEqual(off.values.get("showComposerToolbar"), "on");
    assert.strictEqual(off.slotRefreshes.count, before + 1, "the contribution was refreshed");
    assert.ok(offSlot.render(view, { compact: false }), "back on shows the indicator again");

    const on = host({});
    const onSlot = on.slots.find((entry) => entry.id === "nyx-composer-toolbar");
    on.values.set(
      "jobs",
      JSON.stringify([
        { provider: "reapi", jobId: "task_run", model: "gpt-image-2.6", kind: "image", state: "watching", createdAt: 1000, prompt: "a cat", sessionId: "ses_test" },
      ]),
    );
    const onPage = on.pages[0];
    find(onPage.render(undefined, {}), (n) => n.type === "button" && n.props.key === "nyx-tab-general")[0].props.onPress();
    tree = onPage.render(undefined, 420);
    toggle = find(tree, (n) => n.type === "switch" && n.props.key === "nyx-composer-toolbar-switch");
    assert.strictEqual(toggle[0].props.checked, true, "on by default");
    toggle[0].props.onChange({ checked: false });
    assert.strictEqual(on.values.get("showComposerToolbar"), "off");
    assert.strictEqual(onSlot.render(view, { compact: false }), null, "off hides the indicator at once");
  });

  Date.now = realNow;
  delete global.task;
  console.log("\n" + passed + " passed, " + failed + " failed");
  process.exitCode = failed === 0 ? 0 : 1;
})();