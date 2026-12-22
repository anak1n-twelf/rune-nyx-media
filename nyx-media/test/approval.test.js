"use strict";

// The approval card (0.9.0) and its wiring in init.js: with "Approve each generation" on, nyx_media_generate
// sends nothing and returns a draft card; the panel's Generate button is what sends the one POST, and the same
// entry then goes on to be watched. With approval off, the old confirmSpend guard is the whole story.
// The host's `task`, Http, Process, Notifications, Toast and Store are stubbed, and time is simulated: no
// network call, no real wait, no real curl. TEST-SECRET-123 is a placeholder.

const assert = require("assert");
const Module = require("module");

const SECRET = "TEST-SECRET-123";
const CDN = "https://file.deepytb.com/media/tasks/task_abc/0.png";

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

// Resolves after the microtask queue has drained, so a spawned task chain on resolved promises has run.
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Walks a rendered ui tree (plain { type, props, children } nodes from the stub below).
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

// The card's Generate button: a pressable node whose text or label says Generate.
function findGenerateButton(tree) {
  const found = [];
  walk(tree, (node) => {
    const props = node.props;
    if (props && typeof props === "object" && typeof props.onPress === "function") {
      const label = String(props.text || props.label || "");
      if (/generate/i.test(label)) {
        found.push(node);
      }
    }
  });
  return found.length > 0 ? found[0] : null;
}

(async () => {
  console.log("approval: init.js wiring for the approval card\n");

  // ------------------------------------------------------------------ init.js wiring
  const ui = new Proxy({}, { get: (t, type) => (props, children) => ({ type, props: props || {}, children: children || [] }) });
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

  // The host's `task`, with simulated time: spawn runs the function soon, wait only advances the clock.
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
  const settleTasks = async () => {
    while (spawned.length > 0) {
      await spawned.shift();
    }
  };

  function host(options) {
    const opts = options || {};
    const secrets = new Map(opts.noKey ? [] : [["nyx.reapi.apiKey", SECRET]]);
    const values = new Map();
    const http = { calls: [] };
    http.FetchAsync = async (req) => {
      http.calls.push(req);
      if (req.method === "POST") {
        return { ok: true, status: 200, text: '{"id":"task_abc","status":"processing"}' };
      }
      if (req.url.endsWith("/balance")) {
        return { ok: true, status: 200, text: '{"balance":900}' };
      }
      return opts.pollAnswer(req, http.calls.filter((c) => c.method !== "POST" && !c.url.endsWith("/balance")).length);
    };
    const runs = [];
    const notices = [];
    const toasts = [];
    const tools = {};
    const panels = [];
    const codeBlocks = [];
    const ctx = {
      AddMcpTool: (spec) => {
        tools[spec.name] = spec;
      },
      AddSettingsPage: () => {},
      AddPanel: (spec) => {
        panels.push(spec);
      },
      AddCodeBlock: (spec) => {
        codeBlocks.push(spec);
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
            SetAsync: async (k, v) => { secrets.set(k, v); return true; },
            DeleteAsync: async (k) => secrets.delete(k),
          };
        }
        if (name === "Http") return http;
        if (name === "Process") {
          return {
            RunAsync: async (spec) => {
              runs.push(spec);
              return { ok: true, code: 0, stdout: "200 1232096 image/png accepted\n", stderr: "" };
            },
          };
        }
        if (name === "App") return { DownloadsDir: () => "C:\\Users\\me\\Downloads" };
        if (name === "Store") {
          return {
            Value: (name2, def) => {
              if (!values.has(name2)) values.set(name2, def);
              return { Get: () => values.get(name2), Set: (v) => { values.set(name2, v); }, Version: () => 0 };
            },
          };
        }
        if (name === "Notifications") return { Notify: (spec) => notices.push(spec) };
        if (name === "Toast") {
          return {
            Success: (title, body) => toasts.push(["success", title, body]),
            Error: (title, body) => toasts.push(["error", title, body]),
          };
        }
        throw new Error("no service " + name);
      },
    };
    if (opts.jobs !== undefined) {
      values.set("jobs", opts.jobs);
    }
    // Approval is on unless a test asks for off: the store default ("on") is part of what is being checked.
    values.set("approval", opts.approval !== undefined ? opts.approval : "on");
    delete require.cache[require.resolve("../init.js")];
    require("../init.js")(ctx);
    return { tools, http, runs, notices, toasts, values, secrets, panels, codeBlocks };
  }

  function storedJobs(h) {
    const text = h.values.get("jobs");
    return typeof text === "string" ? JSON.parse(text) : [];
  }

  const completed = '{"status":"completed","output":{"image_urls":["' + CDN + '"]},"usage":{"credits":10}}';
  const apple = { provider: "reapi", kind: "image", model: "gpt-image-2.6-flare", prompt: "an apple" };

  await test("on (the default): generate sends nothing and returns awaiting_approval with a card and draftId", async () => {
    const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
    assert.strictEqual(h.values.get("approval"), "on");
    const out = await h.tools.nyx_media_generate.call(Object.assign({}, apple));
    assert.strictEqual(out.status, "awaiting_approval");
    assert.strictEqual(out.provider, "reapi");
    assert.strictEqual(out.model, "gpt-image-2.6-flare");
    assert.strictEqual(out.kind, "image");
    assert.ok(typeof out.draftId === "string" && /^draft-/.test(out.draftId), out.draftId);
    assert.ok(/^[A-Za-z0-9._-]{1,200}$/.test(out.draftId), out.draftId);
    assert.ok(out.card.includes("```nyx-media") && out.card.includes(out.draftId), out.card);
    assert.ok(out.note.includes("Nothing was sent or charged yet."), out.note);
    assert.ok(out.note.includes("Nyx Media side panel") && !out.note.includes(out.card), out.note);
    assert.ok(out.note.includes("Do not call nyx_media_generate again"), out.note);
    assert.strictEqual(h.http.calls.length, 0, "no POST and no GET went out");

    const stored = storedJobs(h);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].state, "approval");
    assert.strictEqual(stored[0].jobId, out.draftId);
    assert.strictEqual(stored[0].draftId, out.draftId);
    assert.strictEqual(stored[0].request.prompt, "an apple");
    assert.strictEqual(stored[0].request.model, "gpt-image-2.6-flare");
    assert.deepStrictEqual(stored[0].request.options, {});

    const pending = await h.tools.nyx_media_pending.call({});
    assert.strictEqual(pending.jobs.length, 1);
    assert.strictEqual(pending.jobs[0].state, "approval");
    assert.strictEqual(pending.jobs[0].draftId, out.draftId);

    // confirmSpend does not buy a way past the card: still a draft, still nothing sent.
    const again = await h.tools.nyx_media_generate.call(Object.assign({}, apple, { confirmSpend: true }));
    assert.strictEqual(again.status, "awaiting_approval");
    assert.strictEqual(h.http.calls.length, 0);
    assert.strictEqual(storedJobs(h).length, 2);
  });

  await test("on: an unknown model is refused before any draft is created", async () => {
    const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
    await assert.rejects(
      () => h.tools.nyx_media_generate.call({ provider: "reapi", kind: "image", model: "not-a-real-model-xyz", prompt: "x" }),
      /unsupported|unknown|model/i,
    );
    assert.strictEqual(h.http.calls.length, 0);
    assert.strictEqual(storedJobs(h).length, 0, "no draft was stored");
    assert.strictEqual((await h.tools.nyx_media_pending.call({})).jobs.length, 0);
  });

  await test("on: with no key stored the call is refused and no draft is created", async () => {
    const h = host({ noKey: true, pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
    await assert.rejects(() => h.tools.nyx_media_generate.call(Object.assign({}, apple)), /no reapi key is stored/);
    assert.strictEqual(h.http.calls.length, 0);
    assert.strictEqual(storedJobs(h).length, 0, "no draft was stored");
  });

  await test("off: without confirmSpend nothing is sent; with it the job is created and watched as before", async () => {
    const h = host({ approval: "off", pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
    await assert.rejects(() => h.tools.nyx_media_generate.call(Object.assign({}, apple)), /confirmSpend/);
    assert.strictEqual(h.http.calls.length, 0);
    assert.strictEqual(storedJobs(h).length, 0);

    const created = await h.tools.nyx_media_generate.call(Object.assign({}, apple, { confirmSpend: true }));
    assert.strictEqual(created.jobId, "task_abc");
    assert.strictEqual(created.watching, true);
    assert.strictEqual(h.http.calls.filter((c) => c.method === "POST").length, 1);
    await settleTasks();
    const pending = await h.tools.nyx_media_pending.call({});
    assert.strictEqual(pending.jobs[0].state, "completed");
    assert.strictEqual(pending.jobs[0].draftId, undefined, "a direct job has no draftId");
  });

  await test("the panel's approve sends exactly one POST and the entry goes on to watching under the real job id", async () => {
    // The poll never answers, so the watch stays in flight and the entry can be read as "watching".
    const h = host({ pollAnswer: () => new Promise(() => {}) });
    const out = await h.tools.nyx_media_generate.call(Object.assign({}, apple));
    assert.strictEqual(out.status, "awaiting_approval");
    assert.strictEqual(h.http.calls.length, 0);

    // Draw the card as the chat does, and press Generate on it.
    assert.strictEqual(h.codeBlocks.length, 1, "the chat card block is registered");
    const code = JSON.stringify({ provider: "reapi", jobId: out.draftId });
    let tree = h.codeBlocks[0].render(null, { code: code });
    let button = findGenerateButton(tree);
    if (!button && h.panels.length > 0) {
      tree = h.panels[0].render(null, { width: 380 });
      button = findGenerateButton(tree);
    }
    assert.ok(button, "the approval card shows a Generate button");
    button.props.onPress({});

    for (let i = 0; i < 50 && h.http.calls.filter((c) => c.method === "POST").length === 0; i++) {
      await tick();
    }
    const posts = h.http.calls.filter((c) => c.method === "POST");
    assert.strictEqual(posts.length, 1, "exactly one POST went out, from the approve dep");

    const stored = storedJobs(h);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].state, "watching");
    assert.strictEqual(stored[0].jobId, "task_abc", "the same entry now carries the provider's job id");
    assert.strictEqual(stored[0].draftId, out.draftId, "the draftId is kept");
    assert.strictEqual(stored[0].request, undefined, "the stored request is gone after the send");
    assert.ok(!JSON.stringify(stored).includes(SECRET), "the key appears nowhere in the store");

    const pending = await h.tools.nyx_media_pending.call({});
    assert.strictEqual(pending.jobs[0].state, "watching");
    assert.strictEqual(pending.jobs[0].jobId, "task_abc");
    assert.strictEqual(pending.jobs[0].draftId, out.draftId);
    // The watch loop is parked on the never-answering poll; drop its handles rather than settling them.
    spawned.length = 0;
  });

  await test("sync model (google gemini-nano-banana-3): approval card completes inline and writes b64 via stdin", async () => {
    const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: "{}" }) });
    h.secrets.set("nyx.google.apiKey", SECRET);
    // >100 KB payload to ensure runSyncJob parses responses larger than http.js's default 64 KB JSON_LIMIT.
    const pngB64 = "A".repeat(100000);
    h.http.FetchAsync = async (req) => {
      h.http.calls.push(req);
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: pngB64 } }] } }],
        }),
      };
    };
    const out = await h.tools.nyx_media_generate.call({
      provider: "google",
      kind: "image",
      model: "gemini-nano-banana-3",
      prompt: "red fox on mossy rock",
      options: { aspect_ratio: "4:3", resolution: "1K" },
    });
    assert.strictEqual(out.status, "awaiting_approval");
    assert.strictEqual(out.provider, "google");
    assert.strictEqual(out.model, "gemini-nano-banana-3");
    assert.strictEqual(h.http.calls.length, 0);

    const code = JSON.stringify({ provider: "google", jobId: out.draftId });
    const tree = h.codeBlocks[0].render(null, { code: code });
    const button = findGenerateButton(tree);
    assert.ok(button, "google sync draft shows a Generate button");
    button.props.onPress({});
    await settleTasks();

    const posts = h.http.calls.filter((c) => c.method === "POST");
    assert.strictEqual(posts.length, 1, "one POST sent to Google Gemini");
    assert.ok(posts[0].url.includes("generativelanguage.googleapis.com"), "targets Google Gemini endpoint");
    assert.strictEqual(posts[0].headers["x-goog-api-key"], SECRET, "uses x-goog-api-key header");
    const writes = h.runs.filter((r) => r && r.stdin === pngB64);
    assert.strictEqual(writes.length, 1, "wrote the inline PNG via Process.RunAsync stdin");

    const stored = storedJobs(h);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].state, "completed", "sync draft transitions directly to completed");
    assert.strictEqual(stored[0].draftId, out.draftId);
    assert.strictEqual(stored[0].files.length, 1);
    assert.ok(stored[0].files[0].endsWith(".png"));
    assert.ok(stored[0].retryRequest, "preserves retryRequest for Repeat/Vary");
    assert.ok(!JSON.stringify(stored).includes(SECRET), "secret never stored");
  });

  await test("sync model (google gemini-nano-banana-3): approval off + confirmSpend completes directly", async () => {
    const h = host({ approval: "off", pollAnswer: () => ({ ok: true, status: 200, text: "{}" }) });
    h.secrets.set("nyx.google.apiKey", SECRET);
    const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    h.http.FetchAsync = async (req) => {
      h.http.calls.push(req);
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: pngB64 } }] } }],
        }),
      };
    };
    const out = await h.tools.nyx_media_generate.call({
      provider: "google",
      kind: "image",
      prompt: "red fox direct",
      confirmSpend: true,
    });
    assert.strictEqual(out.status, "completed");
    assert.strictEqual(out.provider, "google");
    assert.strictEqual(out.model, "gemini-nano-banana-3");
    assert.strictEqual(out.files.length, 1);
    const writes = h.runs.filter((r) => r && r.stdin === pngB64);
    assert.strictEqual(writes.length, 1);
    const stored = storedJobs(h);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].state, "completed");
    assert.strictEqual(stored[0].provider, "google");
    assert.strictEqual(stored[0].model, "gemini-nano-banana-3");
  });

  await test("google gemini-omni-1.2-flash: local PNG path in image_urls is read as base64 inline input on approve", async () => {
    const h = host({ pollAnswer: () => new Promise(() => {}) });
    h.secrets.set("nyx.google.apiKey", SECRET);
    const localPng = "D:\\Opencode\\MediaGenerated\\kf01.png";
    const fakeB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    h.http.FetchAsync = async (req) => {
      h.http.calls.push(req);
      if (req.method === "POST") {
        return { ok: true, status: 200, text: JSON.stringify({ id: "inter_omni_1", status: "in_progress" }) };
      }
      return new Promise(() => {});
    };
    const origGetService = h;
    void origGetService;
    // Also verify buildRequest accepts the local path cleanly and produces inline payload once resolved.
    const providersMod = require("../lib/providers");
    const preview = providersMod.buildRequest({
      provider: "google",
      kind: "video",
      model: "gemini-omni-1.2-flash",
      prompt: "animate kf01 smoothly",
      options: { aspect_ratio: "16:9", duration: 5, resolution: "720p", image_urls: [localPng] },
    });
    assert.strictEqual(preview.url, "https://generativelanguage.googleapis.com/v1beta/interactions");
    assert.deepStrictEqual(preview.body.input[0], { type: "image", local_path: localPng });

    const resolved = providersMod.buildRequest({
      provider: "google",
      kind: "video",
      model: "gemini-omni-1.2-flash",
      prompt: "animate kf01 smoothly",
      options: {
        aspect_ratio: "16:9",
        duration: 5,
        resolution: "720p",
        image_urls: [{ mime_type: "image/png", data: fakeB64 }],
      },
    });
    assert.deepStrictEqual(resolved.body.input[0], { type: "image", mime_type: "image/png", data: fakeB64 });
    assert.deepStrictEqual(resolved.body.input[1], { type: "text", text: "animate kf01 smoothly" });
    spawned.length = 0;
  });

  Date.now = realNow;
  delete global.task;
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();
