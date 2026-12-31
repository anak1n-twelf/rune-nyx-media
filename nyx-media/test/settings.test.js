"use strict";

// Node-only checks for the Settings › Nyx Studio page: no Rune, no network, no real key.
// Run with: node test/settings.test.js
//
// @opencode/plugin and @opencode/ui are stubbed through Module._load, the Secrets service is an
// in-memory map that records every call, and the fake ctx records AddSettingsPage, CreateEditor and
// AddMcpTool. The I18n stub reads the real locales/en.json, so a missing key fails a check.
//
// TEST-SECRET-123 is the only credential-shaped string here and it is a placeholder. It is never typed
// into a field and never has to be: the placeholder text of a field is what the save test stores.

const assert = require("assert");
const Module = require("node:module");

const SECRET = "TEST-SECRET-123"; // placeholder only, never sent anywhere
const locale = require("../locales/en.json");
const esLocale = require("../locales/es.json");
const catalog = require("../lib/catalog");

// ---------------------------------------------------------------------------------------------------------------
// Stubs

function node(type, props, children) {
  return { type: type, props: props || {}, children: children || [] };
}

const ui = {
  col: (props, children) => node("col", props, children),
  row: (props, children) => node("row", props, children),
  box: (props, children) => node("box", props, children),
  text: (content, props) => node("text", props, [content]),
  field: (props) => node("field", props),
  button: (props) => node("button", props),
  switch: (props) => node("switch", props),
  divider: () => node("divider"),
  icon: (name, props) => node("icon", props),
};

const pluginStub = { defineWindow: (fn) => fn };
const load = Module._load;
Module._load = function (request) {
  if (request === "@opencode/plugin") {
    return pluginStub;
  }
  if (request === "@opencode/ui") {
    return ui;
  }
  return load.apply(this, arguments);
};

// The real English and Spanish strings, with {{name}} substituted.
const i18n = {
  T(key, args) {
    const value = locale[key];
    if (typeof value !== "string") {
      throw new Error("missing locale key " + JSON.stringify(key));
    }
    if (!args) {
      return value;
    }
    return value.replace(/\{\{(\w+)\}\}/g, (whole, name) =>
      args[name] !== undefined ? String(args[name]) : whole,
    );
  },
};

function makeCtx(options) {
  const opts = options || {};
  const pages = [];
  const tools = [];
  const editors = [];
  const store = new Map();
  const values = new Map();
  let version = 0;
  const signal = {
    Fire() {
      version += 1;
    },
    Version() {
      return version;
    },
  };
  const secrets = {
    calls: [],
    SetAsync: async (name, value) => {
      secrets.calls.push({ call: "SetAsync", name: name, value: value });
      if (opts.refuseWrite) {
        return false;
      }
      store.set(name, value);
      return true;
    },
    GetAsync: async (name) => {
      secrets.calls.push({ call: "GetAsync", name: name });
      return store.has(name) ? store.get(name) : null;
    },
    DeleteAsync: async (name) => {
      secrets.calls.push({ call: "DeleteAsync", name: name });
      return store.delete(name);
    },
  };
  const confirm = {
    calls: [],
    answer: opts.confirmAnswer !== false,
    ConfirmAsync: async (spec) => {
      confirm.calls.push(spec);
      return confirm.answer;
    },
  };
  const ctx = {
    contract: "1.15",
    AddSettingsPage: (spec) => {
      pages.push(spec);
    },
    AddMcpTool: (spec) => {
      tools.push(spec);
    },
    CreateEditor: () => {
      const editor = {
        text: "",
        Text() {
          return editor.text;
        },
        SetText(value) {
          editor.text = typeof value === "string" ? value : "";
        },
      };
      editors.push(editor);
      return editor;
    },
    CreateSignal: () => signal,
    GetService: (name) => {
      if (name === "Secrets") {
        if (opts.noSecrets) {
          throw new Error("no Secrets service");
        }
        return secrets;
      }
      if (name === "Http") {
        if (!opts.http) {
          throw new Error("no Http service");
        }
        return opts.http;
      }
      if (name === "Server") {
        if (!opts.server) {
          throw new Error("no Server service");
        }
        return opts.server;
      }
      if (name === "Process" && opts.process) return opts.process;
      if (name === "App" && opts.process) return { PluginDataDir: () => "C:\\data\\nyx-media" };
      if (name === "I18n") {
        return i18n;
      }
      if (name === "Store") {
        return {
          Value: (name2, def) => {
            if (!values.has(name2)) values.set(name2, def);
            return {
              Get: () => values.get(name2),
              Set: (v) => {
                if (opts.storeThrows === name2) throw new Error("store write refused");
                values.set(name2, v);
              },
              Version: () => 0,
            };
          },
        };
      }
      if (name === "Dialog") {
        return confirm;
      }
      throw new Error("no service " + name);
    },
  };
  return { ctx: ctx, pages: pages, tools: tools, editors: editors, secrets: secrets, store: store, values: values, signal: signal, confirm: confirm };
}

// ---------------------------------------------------------------------------------------------------------------
// Tree helpers

function walk(root, visit) {
  visit(root);
  for (const child of root.children || []) {
    walk(child, visit);
  }
}

function collect(root, type) {
  const found = [];
  walk(root, (n) => {
    if (n.type === type) {
      found.push(n);
    }
  });
  return found;
}

function texts(root) {
  const all = [];
  walk(root, (n) => {
    if (n.type === "text") {
      all.push(String(n.children[0]));
    }
  });
  return all;
}

function byKey(root, type, key) {
  for (const n of collect(root, type)) {
    if (n.props.key === key) {
      return n;
    }
  }
  return undefined;
}

// Resolves the microtask a spawn queued (task.spawn is absent here, so spawn uses Promise.resolve).
const tick = () => new Promise((resolve) => setImmediate(resolve));

// ---------------------------------------------------------------------------------------------------------------
// Tests

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (error) {
    failed += 1;
    console.log("FAIL " + name + "\n     " + (error && error.message ? error.message : String(error)));
  }
}

async function main() {
  console.log("settings: lib/settings.js with @opencode/plugin and @opencode/ui stubbed\n");

  const init = require("../init.js");
  const host = makeCtx();
  assert.strictEqual(typeof init, "function", "init.js must export the window factory");
  init(host.ctx);
  const pages = host.pages;
  const page = pages[0];
  // Presses a tab, and in Providers opens one of them, as the user does.
  const go = (p, tab, provider) => {
    const press = (key) => {
      const button = byKey(p.render(undefined, {}), "button", key);
      assert.ok(button, key + " is drawn");
      button.props.onPress();
    };
    press("nyx-tab-" + tab);
    if (provider && !byKey(p.render(undefined, {}), "col", "nyx-section-" + provider)) press("nyx-open-" + provider);
  };

  await test("page: registered once as nyx-media, with one section per provider", () => {
    assert.strictEqual(pages.length, 1);
    assert.strictEqual(page.id, "nyx-media");
    assert.strictEqual(page.title, locale["page.title"]);
    assert.strictEqual(typeof page.render, "function");
    assert.deepStrictEqual(
      page.entries.map((entry) => entry.id),
      ["interface", "downloads", "generation", "defaults-image", "reapi", "cometapi", "beatapi", "opencode", "elevenlabs", "xai", "fishaudio", "custom"],
    );
  });

  await test("tools: the five earlier tools still register, plus generate and job status", () => {
    assert.deepStrictEqual(
      host.tools.map((tool) => tool.name),
      [
        "nyx_media_key_status",
        "nyx_media_delete_key",
        "nyx_media_check_key",
        "nyx_media_generate",
        "nyx_media_pending",
        "nyx_media_watch",
        "nyx_media_job_status",
        "nyx_media_download",
        "nyx_media_build_request",
        "nyx_media_voices",
        "nyx_media_styles",
        "nyx_media_catalog",
      ],
    );
  });

  await test("tabs: one at a time, and one provider open at a time with its own secure field", async () => {
    let tree = page.render(undefined, {});
    await tick();
    tree = page.render(undefined, {});
    assert.deepStrictEqual(collect(tree, "button").filter((b) => b.props.key.startsWith("nyx-tab-")).map((b) => b.props.key), ["nyx-tab-providers", "nyx-tab-models", "nyx-tab-downloads", "nyx-tab-general"]);
    assert.strictEqual(collect(tree, "field").length, 0, "a list first, with no field");
    assert.ok(texts(tree).includes(locale["providers.more"]), "OpenCode is ready with no key, the rest ask for a key");
    assert.ok(texts(tree).includes(locale["provider.opencode"]), "OpenCode is listed without a key");
    for (const provider of ["reapi", "cometapi", "beatapi"]) {
      go(page, "providers", provider);
      const fields = collect(page.render(undefined, {}), "field");
      assert.deepStrictEqual(fields.map((f) => f.props.key), provider === "cometapi" ? ["nyx-field-cometapi", "nyx-field-usage-cometapi"] : ["nyx-field-" + provider]);
      for (const field of fields) {
        assert.strictEqual(field.props.secure, true, "every key field must be secure");
        assert.strictEqual(typeof field.props.label, "string");
        assert.strictEqual(typeof field.props.onSubmit, "function");
        assert.ok(host.editors.includes(field.props.editor), "each field uses an editor from CreateEditor");
      }
    }
    go(page, "downloads");
    assert.deepStrictEqual(
      collect(page.render(undefined, {}), "field").map((f) => [f.props.key, !!f.props.secure]),
      [["nyx-downloads-folder", false], ["nyx-downloads-proxy", true]],
    );
  });

  await test("search: an entry opens its tab once, and the user can leave it", () => {
    let tree = page.render(undefined, { target: "beatapi" });
    assert.ok(byKey(tree, "field", "nyx-field-beatapi"));
    byKey(tree, "button", "nyx-tab-general").props.onPress();
    tree = page.render(undefined, { target: "beatapi" });
    assert.ok(byKey(tree, "switch", "nyx-approval-switch"), "the tab chosen by hand stays");
    page.render(undefined, {});
  });

  await test("generation: the approval switch is on by default and saves on/off to the approval store", async () => {
    go(page, "general");
    let tree = page.render(undefined, 420);
    await tick();
    const shown = texts(tree).join("\n");
    assert.ok(shown.includes("Approve each generation"), shown);
    assert.ok(
      shown.includes(
        "Shows a card with Generate and Cancel before anything is charged. It applies to the composer and to the agent. Turn it off to generate at once.",
      ),
      shown,
    );
    let toggle = byKey(tree, "switch", "nyx-approval-switch");
    assert.ok(toggle, "the approval switch is drawn");
    assert.strictEqual(toggle.props.checked, true, "approval is on by default");
    assert.strictEqual(toggle.props.label, "Approve each generation");
    assert.strictEqual(host.values.get("approval"), "on");

    toggle.props.onChange({ checked: false });
    assert.strictEqual(host.values.get("approval"), "off", "turning it off saves off");
    tree = page.render(undefined, 420);
    await tick();
    toggle = byKey(tree, "switch", "nyx-approval-switch");
    assert.strictEqual(toggle.props.checked, false, "the redrawn page reads the saved off");

    toggle.props.onChange({ checked: true });
    assert.strictEqual(host.values.get("approval"), "on", "turning it back on saves on");
    tree = page.render(undefined, 420);
    await tick();
    assert.strictEqual(byKey(tree, "switch", "nyx-approval-switch").props.checked, true);
  });

  await test("composer pill: the switch is on by default and saves showComposerPill on/off", async () => {
    go(page, "general");
    let tree = page.render(undefined, 420);
    await tick();
    const shown = texts(tree).join("\n");
    assert.ok(shown.includes(locale["composer.pill"]), shown);
    assert.ok(shown.includes(locale["composer.pillHelp"]), shown);
    let toggle = byKey(tree, "switch", "nyx-composer-pill-switch");
    assert.ok(toggle, "the composer pill switch is drawn");
    assert.strictEqual(toggle.props.checked, true, "the composer pill is shown by default");
    assert.strictEqual(toggle.props.label, locale["composer.pill"]);
    assert.strictEqual(host.values.get("showComposerPill"), "on", "a store without the key defaults to on");

    toggle.props.onChange({ checked: false });
    assert.strictEqual(host.values.get("showComposerPill"), "off", "turning it off saves off");
    tree = page.render(undefined, 420);
    await tick();
    toggle = byKey(tree, "switch", "nyx-composer-pill-switch");
    assert.strictEqual(toggle.props.checked, false, "the redrawn page reads the saved off");

    toggle.props.onChange({ checked: true });
    assert.strictEqual(host.values.get("showComposerPill"), "on", "turning it back on saves on");
    tree = page.render(undefined, 420);
    await tick();
    assert.strictEqual(byKey(tree, "switch", "nyx-composer-pill-switch").props.checked, true);
  });

  await test("composer toolbar: the switch is on by default and saves showComposerToolbar on/off", async () => {
    go(page, "general");
    let tree = page.render(undefined, 420);
    await tick();
    const shown = texts(tree).join("\n");
    assert.ok(shown.includes(locale["composer.toolbarSwitch"]), shown);
    assert.ok(shown.includes(locale["composer.toolbarSwitchHelp"]), shown);
    let toggle = byKey(tree, "switch", "nyx-composer-toolbar-switch");
    assert.ok(toggle, "the composer toolbar switch is drawn");
    assert.strictEqual(toggle.props.checked, true, "the composer toolbar indicator is shown by default");
    assert.strictEqual(toggle.props.label, locale["composer.toolbarSwitch"]);
    assert.strictEqual(host.values.get("showComposerToolbar"), "on", "a store without the key defaults to on");

    toggle.props.onChange({ checked: false });
    assert.strictEqual(host.values.get("showComposerToolbar"), "off", "turning it off saves off");
    tree = page.render(undefined, 420);
    await tick();
    toggle = byKey(tree, "switch", "nyx-composer-toolbar-switch");
    assert.strictEqual(toggle.props.checked, false, "the redrawn page reads the saved off");

    toggle.props.onChange({ checked: true });
    assert.strictEqual(host.values.get("showComposerToolbar"), "on", "turning it back on saves on");
    tree = page.render(undefined, 420);
    await tick();
    assert.strictEqual(byKey(tree, "switch", "nyx-composer-toolbar-switch").props.checked, true);
  });

  await test("placeholder: it never carries TEST-SECRET-123", async () => {
    go(page, "providers", "reapi");
    const tree = page.render(undefined, 420);
    await tick();
    for (const field of collect(tree, "field")) {
      assert.ok(!field.props.placeholder.includes(SECRET), field.props.placeholder);
    }
    assert.ok(!JSON.stringify(texts(tree)).includes(SECRET));
  });

  await test("own provider: saved without a key, and another address never gets the old key", async () => {
    const custom = require("../lib/custom");
    const name = "nyx.custom.apiKey";
    const stored = () => host.secrets.calls.filter((call) => call.name === name && call.call !== "GetAsync").map((call) => call.call);
    go(page, "providers", "custom");
    const press = async (address, key, button) => {
      const tree = page.render(undefined, 420);
      byKey(tree, "field", "nyx-field-custom-address").props.editor.SetText(address);
      byKey(tree, "field", "nyx-field-custom-models").props.editor.SetText("flux-dev");
      byKey(tree, "field", "nyx-field-custom").props.editor.SetText(key);
      await byKey(tree, "button", button || "nyx-save-custom").props.onPress();
      await tick();
      return texts(page.render(undefined, 420)).join("\n");
    };
    const refused = await press("http://api.example.com/v1", "own-key-123456");
    assert.ok(refused.includes(locale["custom.error.http"]), refused);
    assert.deepStrictEqual([custom.ready(), stored()], [false, []], "nothing is kept of a wrong address");
    await press("https://one.example.com/v1", "own-key-123456");
    assert.deepStrictEqual([custom.get().url, stored()], ["https://one.example.com/v1", ["DeleteAsync", "SetAsync"]]);
    await press("https://one.example.com/v2", "");
    assert.strictEqual(stored().length, 2, "the same server keeps its key");
    await press("https://two.example.com/v1", "");
    assert.strictEqual(stored()[2], "DeleteAsync", "another server does not get it");
    await byKey(page.render(undefined, 420), "button", "nyx-delete-custom");
    custom.load("");
    host.secrets.calls.length = 0;
    page.render(undefined, 420);
  });

  await test("save: the typed text is validated, stored as nyx.<provider>.apiKey, then cleared", async () => {
    go(page, "providers", "reapi");
    const tree = page.render(undefined, 420);
    await tick();
    const field = byKey(tree, "field", "nyx-field-reapi");
    const editor = field.props.editor;
    const typed = field.props.placeholder; // a save with the placeholder value, not a key
    editor.SetText("  " + typed + " ");
    const save = byKey(tree, "button", "nyx-save-reapi");
    assert.strictEqual(typeof save.props.onPress, "function");
    await save.props.onPress();
    const writes = host.secrets.calls.filter((call) => call.call === "SetAsync");
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(writes[0].name, "nyx.reapi.apiKey");
    assert.strictEqual(writes[0].value, typed, "the trimmed editor text is what is stored");
    assert.strictEqual(editor.Text(), "", "the field is cleared after a save");
    const after = page.render(undefined, 420);
    await tick();
    assert.ok(texts(after).includes(locale["providers.yours"]), "the provider moves to the ready ones");
    assert.ok(!texts(after).join("\n").includes(typed), "the stored text is never shown");
  });

  await test("save: an empty field is refused before any write, with an error line", async () => {
    go(page, "providers", "cometapi");
    const tree = page.render(undefined, 420);
    await tick();
    const field = byKey(tree, "field", "nyx-field-cometapi");
    field.props.editor.SetText("   ");
    const before = host.secrets.calls.filter((call) => call.call === "SetAsync").length;
    await byKey(tree, "button", "nyx-save-cometapi").props.onPress();
    assert.strictEqual(host.secrets.calls.filter((call) => call.call === "SetAsync").length, before);
    const after = page.render(undefined, 420);
    await tick();
    const invalid = collect(after, "field").filter((f) => f.props.invalid === true);
    assert.strictEqual(invalid.length, 1, "one field is marked invalid");
    assert.ok(texts(after).join("\n").includes("apiKey must be 1 to 2560 bytes"));
  });

  await test("delete: asks first, and the key is removed through the Secrets service and the status reloads", async () => {
    go(page, "providers", "reapi");
    const tree = page.render(undefined, 420);
    await tick();
    host.confirm.answer = false;
    await byKey(tree, "button", "nyx-delete-reapi").props.onPress();
    await tick();
    assert.strictEqual(host.secrets.calls.filter((call) => call.call === "DeleteAsync").length, 0, "a declined dialog deletes nothing");
    assert.ok(host.confirm.calls.length >= 1 && host.confirm.calls[0].destructive === true, "the dialog is destructive");
    host.confirm.answer = true;
    await byKey(tree, "button", "nyx-delete-reapi").props.onPress();
    await tick();
    await tick();
    const deletes = host.secrets.calls.filter((call) => call.call === "DeleteAsync");
    assert.strictEqual(deletes.length, 1);
    assert.strictEqual(deletes[0].name, "nyx.reapi.apiKey");
    const after = page.render(undefined, 420);
    await tick();
    assert.strictEqual(byKey(after, "button", "nyx-delete-reapi"), undefined, "the deleted key takes Check and Delete away");
    assert.ok(texts(after).includes(locale["providers.more"]), "only OpenCode stays ready, so the rest are add-key rows");
  });

  await test("check: with no key there is nothing to check or delete, so neither is drawn", async () => {
    go(page, "providers", "beatapi");
    const tree = page.render(undefined, {});
    await tick();
    assert.ok(byKey(tree, "button", "nyx-save-beatapi"));
    assert.strictEqual(byKey(tree, "button", "nyx-check-beatapi"), undefined);
    assert.strictEqual(byKey(tree, "button", "nyx-delete-beatapi"), undefined);
  });

  await test("voice: the key saved in Bots is used until there is one here, and cannot be deleted from here", async () => {
    const runs = [];
    const h = makeCtx({
      process: { RunAsync: async (spec) => (runs.push(spec), { ok: true, code: 0, stdout: spec.program === "findstr.exe" ? "FISH_API_KEY=bots-fish\r\nELEVENLABS_API_KEY=bots-eleven\r\n" : "" }) },
      http: { FetchAsync: async (req) => (/elevenlabs/.test(req.url) ? { ok: false, status: 401, text: "{}" } : { ok: true, status: 200, text: '{"credit":"2"}' }) },
    });
    require("../init.js")(h.ctx);
    const own = h.pages[0];
    const draw = async () => {
      own.render(undefined, 420);
      for (let i = 0; i < 12; i += 1) await tick();
      return own.render(undefined, 420);
    };
    await draw();
    go(own, "providers", "fishaudio");
    let tree = await draw();
    assert.ok(byKey(tree, "button", "nyx-check-fishaudio"), "ready with the key of Bots");
    assert.strictEqual(byKey(tree, "button", "nyx-delete-fishaudio"), undefined);
    assert.ok(JSON.stringify(tree).includes(locale["field.fromBots"]));
    assert.ok(!JSON.stringify(tree).includes(locale["provider.review"]), "a key that may not see the balance has nothing to review");
    assert.ok(!JSON.stringify(tree).includes("bots-fish"));
    byKey(tree, "field", "nyx-field-fishaudio").props.editor.SetText("own-fish");
    await byKey(tree, "button", "nyx-save-fishaudio").props.onPress();
    tree = await draw();
    assert.ok(byKey(tree, "button", "nyx-delete-fishaudio"), "one of its own can be deleted");
    await byKey(tree, "button", "nyx-delete-fishaudio").props.onPress();
    tree = await draw();
    assert.ok(byKey(tree, "button", "nyx-check-fishaudio"), "back to the one of Bots");
    assert.deepStrictEqual(h.secrets.calls.filter((c) => c.call === "SetAsync").map((c) => c.value), ["own-fish"], "the key of Bots is never copied");
    const status = await h.tools.find((one) => one.name === "nyx_media_key_status").call({ provider: "elevenlabs" });
    assert.deepStrictEqual({ ...status }, { provider: "elevenlabs", configured: true, from: "the Bots plugin" });
  });

  await test("voice: the list of voices is read with that key, all the way", async () => {
    const asked = [];
    const h = makeCtx({
      process: { RunAsync: async () => ({ ok: true, code: 0, stdout: "XAI_API_KEY=bots-xai\r\n" }) },
      http: { FetchAsync: async (req) => (asked.push(req), { ok: true, status: 200, text: '{"voices":[{"voice_id":"eve","name":"Eve"}]}' }) },
    });
    require("../init.js")(h.ctx);
    const out = await h.tools.find((one) => one.name === "nyx_media_voices").call({ provider: "xai" });
    assert.ok(JSON.stringify(out).includes('"eve"'), JSON.stringify(out));
    assert.ok(JSON.stringify(asked[0]).includes("bots-xai"));
    assert.ok(!JSON.stringify(out).includes("bots-xai"));
  });

  await test("check: the Check button sends its GET through the host Http service", async () => {
    const calls = [];
    const httpStub = {
      FetchAsync: async (req) => {
        calls.push(req);
        return { ok: true, status: 200, text: "{}" };
      },
    };
    const withHttp = makeCtx({ http: httpStub });
    require("../init.js")(withHttp.ctx);
    const httpPage = withHttp.pages[0];

    httpPage.render(undefined, {});
    await tick();
    go(httpPage, "providers", "reapi");
    let tree = httpPage.render(undefined, 420);
    byKey(tree, "field", "nyx-field-reapi").props.editor.SetText(SECRET);
    await byKey(tree, "button", "nyx-save-reapi").props.onPress();
    tree = httpPage.render(undefined, 420);
    await tick();

    const checkButton = byKey(tree, "button", "nyx-check-reapi");
    assert.ok(checkButton, "a stored key enables Check");
    await checkButton.props.onPress();

    // The Check GET plus the balance reads (on first show and after Check): all the same free GET.
    assert.ok(calls.length >= 1, "at least the Check request went through the Http service");
    for (const call of calls) {
      assert.strictEqual(call.method, "GET", "only GETs");
      assert.ok(call.url.endsWith("/balance"), call.url);
      assert.strictEqual(call.headers.Authorization, "Bearer " + SECRET);
      assert.strictEqual(call.timeout, 15, "the host timeout is in seconds");
      assert.strictEqual(call.body, undefined);
      assert.strictEqual(call.json, undefined);
    }

    const after = httpPage.render(undefined, 420);
    await tick();
    const shown = texts(after).join("\n");
    assert.ok(shown.includes(locale["check.good"]), shown);
    assert.ok(!shown.includes(SECRET), "the key is never drawn");
  });

  await test("balance: shown for a configured reAPI key, and refreshBalance reads it again", async () => {
    let balance = 1234.5;
    const calls = [];
    const httpStub = {
      FetchAsync: async (req) => {
        calls.push(req);
        return { ok: true, status: 200, text: JSON.stringify({ balance: balance }) };
      },
    };
    const h = makeCtx({ http: httpStub });
    require("../init.js")(h.ctx);
    const p = h.pages[0];
    p.render(undefined, {});
    await tick();
    go(p, "providers", "reapi");
    let tree = p.render(undefined, 420);
    byKey(tree, "field", "nyx-field-reapi").props.editor.SetText(SECRET);
    await byKey(tree, "button", "nyx-save-reapi").props.onPress();
    p.render(undefined, 420); // the first show of a configured provider asks for its balance
    await tick();
    await tick();
    let shown = texts(p.render(undefined, 420)).join("\n");
    assert.ok(shown.includes("1,234.5 credits"), shown);
    balance = 1224.5; // a job spent 10 credits
    const before = calls.length;
    await byKey(p.render(undefined, 420), "button", "nyx-balance-refresh-reapi").props.onPress();
    shown = texts(p.render(undefined, 420)).join("\n");
    assert.ok(shown.includes("1,224.5 credits"), shown);
    assert.strictEqual(calls.length, before + 1, "one GET per refresh");
    assert.ok(!shown.includes(SECRET));
    // OpenCode has no balance endpoint, so no balance row.
    assert.strictEqual(collect(p.render(undefined, 420), "button").filter((b) => b.props.key === "nyx-balance-refresh-opencode").length, 0);
  });

  await test("balance: CometAPI reads data.balance with its usage token, raw, not the API key", async () => {
    const USAGE = "TEST-USAGE-456"; // placeholder only
    const calls = [];
    const httpStub = {
      FetchAsync: async (req) => {
        calls.push(req);
        return { ok: true, status: 200, text: JSON.stringify({ data: { balance: 5.42, month_usage: 1, month_req_count: 2 } }) };
      },
    };
    const h = makeCtx({ http: httpStub });
    require("../init.js")(h.ctx);
    const p = h.pages[0];
    p.render(undefined, {});
    await tick();
    go(p, "providers", "cometapi");
    let tree = p.render(undefined, 420);
    byKey(tree, "field", "nyx-field-cometapi").props.editor.SetText(SECRET);
    await byKey(tree, "button", "nyx-save-cometapi").props.onPress();
    // No usage token yet: the row says so, and nothing is sent.
    p.render(undefined, 420);
    await tick();
    let shown = texts(p.render(undefined, 420)).join("\n");
    assert.ok(shown.includes(locale["balance.noUsageToken"]), shown);
    assert.strictEqual(calls.length, 0, "no balance GET without the usage token");
    // Save the usage token through its own field.
    tree = p.render(undefined, 420);
    byKey(tree, "field", "nyx-field-usage-cometapi").props.editor.SetText(USAGE);
    await byKey(tree, "button", "nyx-usage-save-cometapi").props.onPress();
    await tick();
    await tick();
    shown = texts(p.render(undefined, 420)).join("\n");
    assert.ok(shown.includes("$5.42"), shown);
    const sent = calls[calls.length - 1];
    assert.strictEqual(sent.url, "https://api.cometapi.com/api/user/self/stats");
    assert.strictEqual(sent.headers.Authorization, USAGE, "raw token, no Bearer");
    assert.ok(!JSON.stringify(calls).includes(SECRET), "the API key is never sent to the balance endpoint");
    assert.strictEqual(h.store.get("nyx.cometapi.usageToken"), USAGE);
    assert.ok(!shown.includes(USAGE) && !shown.includes(SECRET), "no secret in the page");
  });

  await test("balance: an answer from the old key never overwrites the new key's balance", async () => {
    const resolvers = [];
    const httpStub = { FetchAsync: () => new Promise((resolve) => resolvers.push(resolve)) };
    const h = makeCtx({ http: httpStub });
    require("../init.js")(h.ctx);
    const p = h.pages[0];
    p.render(undefined, {});
    await tick();
    go(p, "providers", "reapi");
    let tree = p.render(undefined, 420);
    byKey(tree, "field", "nyx-field-reapi").props.editor.SetText(SECRET);
    await byKey(tree, "button", "nyx-save-reapi").props.onPress();
    tree = p.render(undefined, 420);
    await tick();
    await tick();
    assert.strictEqual(resolvers.length, 1, "the first balance read is pending");
    byKey(tree, "field", "nyx-field-reapi").props.editor.SetText(SECRET);
    await byKey(tree, "button", "nyx-save-reapi").props.onPress();
    tree = p.render(undefined, 420);
    await tick();
    await tick();
    assert.strictEqual(resolvers.length, 2, "saving a new key starts a new balance read");
    resolvers[1]({ ok: true, status: 200, text: JSON.stringify({ balance: 222 }) });
    await tick();
    await tick();
    let shown = texts(p.render(undefined, 420)).join("\n");
    assert.ok(shown.includes("222 credits"), shown);
    resolvers[0]({ ok: true, status: 200, text: JSON.stringify({ balance: 111 }) });
    await tick();
    await tick();
    shown = texts(p.render(undefined, 420)).join("\n");
    assert.ok(shown.includes("222 credits") && !shown.includes("111 credits"), "the old answer is ignored: " + shown);
  });

  await test("BeatAPI: its balance is dollars, read with the API key and a named client", async () => {
    const calls = [];
    const h = makeCtx({ http: { FetchAsync: async (req) => (calls.push(req), { ok: true, status: 200, text: JSON.stringify({ data: { credit_balance: 1234.5 } }) }) } });
    require("../init.js")(h.ctx);
    const p = h.pages[0];
    p.render(undefined, {});
    await tick();
    go(p, "providers", "beatapi");
    byKey(p.render(undefined, {}), "field", "nyx-field-beatapi").props.editor.SetText(SECRET);
    await byKey(p.render(undefined, {}), "button", "nyx-save-beatapi").props.onPress();
    p.render(undefined, {});
    await tick();
    await tick();
    const shown = texts(p.render(undefined, {}));
    assert.ok(shown.includes("$1,234.50"), shown.join("\n"));
    assert.ok(shown.includes(locale["providers.yours"]));
    assert.strictEqual(calls[0].url, "https://api.beatapi.io/v1/usage");
    assert.strictEqual(calls[0].headers.Authorization, "Bearer " + SECRET);
    assert.strictEqual(calls[0].headers["User-Agent"], "nyx-media");
  });

  await test("typing: a change in any field redraws the page, as the host's memo asks", async () => {
    // The host keeps a memo's drawing until its version changes, and the field with it.
    let version;
    let builds = 0;
    let kept;
    const view = { Memo: (key, next, build) => (next === version ? kept : ((version = next), (builds += 1), (kept = build()))) };
    const h = makeCtx();
    require("../init.js")(h.ctx);
    const p = h.pages[0];
    p.render(view, {});
    await tick();
    go(p, "providers", "beatapi");
    for (const target of [["providers", "cometapi"], ["providers", "beatapi"], ["downloads"]]) {
      go(p, target[0], target[1]);
      for (const field of collect(p.render(view, {}), "field")) {
        const before = builds;
        p.render(view, {});
        assert.strictEqual(builds, before, "nothing changed, nothing redrawn");
        field.props.editor.SetText("typed");
        p.render(view, {});
        assert.strictEqual(builds, before + 1, field.props.key + " shows what is typed");
      }
    }
  });

  await test("no keyring: the interface switches and one text line, and no key field at all", async () => {
    const bare = makeCtx({ noSecrets: true });
    const bareInit = require("../init.js");
    bareInit(bare.ctx);
    const barePage = bare.pages[0];
    assert.strictEqual(barePage.id, "nyx-media");
    const tree = barePage.render(undefined, 420);
    await tick();
    assert.strictEqual(collect(tree, "field").length, 0, "no key field is shown");
    const shown = texts(tree);
    // The pill switches stay reachable without the keyring; the keys are not.
    assert.ok(shown.includes(locale["interface.title"]), "interface section shown");
    assert.ok(shown.includes(locale["composer.pill"]), "pill switch shown");
    assert.strictEqual(collect(tree, "switch").length, 2, "the two interface switches");
    assert.ok(shown.includes(locale["page.unavailable"]));
  });

  await test("opencode: no key field, uses line, models grouped by providerID from the fake Server, and Refresh", async () => {
    const calls = [];
    const server = {
      RequestAsync: async (method, path, body, options) => {
        calls.push({ method: method, path: path, body: body, options: options });
        if (path === "/api/model?types=image") {
          return {
            ok: true,
            status: 200,
            json: {
              data: [
                { id: "gpt-image-2.5-sunburst", providerID: "opencode", name: "Sunburst", type: "image", enabled: true, capabilities: { input: ["text", "image/png"], output: ["image/png"] }, variants: [] },
                { id: "seedream-5.5", providerID: "opencode", name: "Seedream", type: "image", enabled: true, capabilities: { input: ["text"], output: ["image/png"] }, variants: [] },
              ],
            },
          };
        }
        if (path === "/api/model?types=video") {
          return {
            ok: true,
            status: 200,
            json: {
              data: [
                { id: "veo-3.1", providerID: "opencode", name: "Veo", type: "video", enabled: true, capabilities: { input: ["text", "image/png"], output: ["video/mp4"] }, variants: [] },
                { id: "gemini-omni-1.2-flash", providerID: "google", name: "Omni", type: "video", enabled: true, capabilities: { input: ["text", "image/png"], output: ["video/mp4"] }, variants: [] },
              ],
            },
          };
        }
        return { ok: false, status: 404, text: "no route" };
      },
    };
    const h = makeCtx({ server: server });
    require("../init.js")(h.ctx);
    const p = h.pages[0];
    p.render(undefined, {});
    await tick();
    await tick();
    go(p, "providers", "opencode");
    const tree = p.render(undefined, {});
    await tick();
    assert.strictEqual(byKey(tree, "field", "nyx-field-opencode"), undefined, "OpenCode has no key field");
    const shown = texts(p.render(undefined, {}));
    const joined = shown.join("\n");
    assert.ok(joined.includes(locale["opencode.uses"]), joined);
    assert.ok(/Gemini/.test(joined) && /OpenAI/.test(joined) && /Settings > Providers|Ajustes > Proveedores/.test(joined), joined);
    assert.ok(joined.includes("opencode") && joined.includes("google"), "grouped by providerID");
    assert.ok(joined.includes("Video: veo-3.1") && joined.includes("Video: gemini-omni-1.2-flash"), joined);
    assert.ok(joined.includes("Image: gpt-image-2.5-sunburst, seedream-5.5"), joined);
    const before = calls.length;
    const refresh = byKey(p.render(undefined, {}), "button", "nyx-opencode-refresh");
    assert.ok(refresh, "the Refresh button is drawn");
    await refresh.props.onPress();
    await tick();
    await tick();
    assert.strictEqual(calls.length, before + 2, "Refresh reads the image and video lists again");
    assert.ok(calls.every((c) => c.method === "GET"), "only free GETs");
    // Tools: no key is needed or read for OpenCode.
    const keyStatus = h.tools.find((t) => t.name === "nyx_media_key_status");
    assert.deepStrictEqual(await keyStatus.call({ provider: "opencode" }), { provider: "opencode", configured: true, mode: "opencode" });
    const checkTool = h.tools.find((t) => t.name === "nyx_media_check_key");
    const checked = await checkTool.call({ provider: "opencode" });
    assert.strictEqual(checked.ok, true);
    assert.strictEqual(checked.mode, "opencode");
    const deleted = await h.tools.find((t) => t.name === "nyx_media_delete_key").call({ provider: "opencode" });
    assert.strictEqual(deleted.deleted, false);
    assert.ok(/needs no key/.test(deleted.note), deleted.note);
    assert.ok(!h.secrets.calls.some((call) => call.name === "nyx.opencode.apiKey"), "OpenCode never touches a key slot");
    catalog.setOpenCodeModels([]);
  });

  await test("locales: es.json has every key of en.json", () => {
    assert.deepStrictEqual(Object.keys(esLocale).sort(), Object.keys(locale).sort());
  });

  await test("interface switch errors are shown in Interface, not Generation", async () => {
    const bad = makeCtx({ storeThrows: "showComposerPill" });
    require("../init.js")(bad.ctx);
    const badPage = bad.pages[0];
    go(badPage, "general");
    let tree = badPage.render(undefined, 420);
    await tick();
    byKey(tree, "switch", "nyx-composer-pill-switch").props.onChange({ checked: false });
    tree = badPage.render(undefined, 420);
    await tick();
    const sectionWith = (title) =>
      collect(tree, "col").find((n) => n.children[0] && n.children[0].type === "text" && n.children[0].children[0] === title);
    const iface = sectionWith(locale["interface.title"]);
    const gen = sectionWith(locale["generation.title"]);
    assert.ok(iface && gen, "both sections are rendered");
    assert.ok(texts(iface).includes("store write refused"), texts(iface).join("\n"));
    assert.ok(!texts(gen).includes("store write refused"), texts(gen).join("\n"));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main();
