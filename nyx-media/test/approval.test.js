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
  const ui = new Proxy({}, {
    get: (t, type) =>
      type === "text"
        ? (fmt, props, ...values) => ({ type, props: props || {}, text: String(fmt).replace("{1}", String(values[0])) })
        : (props, children) => ({ type, props: props || {}, children: children || [] }),
  });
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
    const confirmations = [];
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
        if (name === "Dialog") {
          return {
            ConfirmAsync: async (spec) => {
              confirmations.push(spec);
              return opts.confirmAnswer !== false;
            },
          };
        }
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
    if (opts.folder !== undefined) {
      values.set("downloadFolder", opts.folder);
    }
    // Approval is on unless a test asks for off: the store default ("on") is part of what is being checked.
    values.set("approval", opts.approval !== undefined ? opts.approval : "on");
    delete require.cache[require.resolve("../init.js")];
    require("../init.js")(ctx);
    return { tools, http, runs, notices, toasts, confirmations, values, secrets, panels, codeBlocks };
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
    assert.ok(out.note.includes("Nyx Studio side panel") && !out.note.includes(out.card), out.note);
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

  await test("sync model (cometapi gpt-image-2): approval card completes inline and writes b64 via stdin", async () => {
    const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: "{}" }) });
    h.secrets.set("nyx.cometapi.apiKey", SECRET);
    // >100 KB payload to ensure runSyncJob parses responses larger than http.js's default 64 KB JSON_LIMIT.
    const pngB64 = "A".repeat(100000);
    h.http.FetchAsync = async (req) => {
      h.http.calls.push(req);
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({ data: [{ b64_json: pngB64 }] }),
      };
    };
    const out = await h.tools.nyx_media_generate.call({
      provider: "cometapi",
      kind: "image",
      model: "gpt-image-2",
      prompt: "red fox on mossy rock",
      options: { size: "1024x1024", quality: "high" },
    });
    assert.strictEqual(out.status, "awaiting_approval");
    assert.strictEqual(out.provider, "cometapi");
    assert.strictEqual(out.model, "gpt-image-2");
    assert.strictEqual(h.http.calls.length, 0);

    const code = JSON.stringify({ provider: "cometapi", jobId: out.draftId });
    const tree = h.codeBlocks[0].render(null, { code: code });
    const button = findGenerateButton(tree);
    assert.ok(button, "sync draft shows a Generate button");
    button.props.onPress({});
    await settleTasks();

    const posts = h.http.calls.filter((c) => c.method === "POST");
    assert.strictEqual(posts.length, 1, "one POST sent to CometAPI");
    assert.ok(posts[0].url.endsWith("/v1/images/generations"), posts[0].url);
    assert.strictEqual(posts[0].headers.Authorization, "Bearer " + SECRET, "uses the Authorization header");
    const writes = h.runs.filter((r) => r && r.stdin === pngB64);
    assert.strictEqual(writes.length, 1, "wrote the inline PNG via Process.RunAsync stdin");

    const stored = storedJobs(h);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].state, "completed", "sync draft transitions directly to completed");
    assert.strictEqual(stored[0].draftId, out.draftId);
    assert.strictEqual(stored[0].files.length, 1);
    assert.ok(stored[0].files[0].endsWith(".png"));
    assert.ok(h.notices.some((n) => /is ready/.test(n.title)), "a synchronous result announces completion: " + JSON.stringify(h.notices));
    assert.strictEqual(writes[0].env.NYX_FILE, stored[0].files[0], "the output path travels in the environment");
    assert.ok(!writes[0].args.join(" ").includes(stored[0].files[0]), "the output path never enters the PowerShell command");
    assert.ok(stored[0].retryRequest, "preserves retryRequest for Repeat/Vary");
    assert.ok(!JSON.stringify(stored).includes(SECRET), "secret never stored");
  });

  await test("sync model (cometapi gpt-image-2): approval off + confirmSpend completes directly", async () => {
    const h = host({ approval: "off", pollAnswer: () => ({ ok: true, status: 200, text: "{}" }) });
    h.secrets.set("nyx.cometapi.apiKey", SECRET);
    const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    h.http.FetchAsync = async (req) => {
      h.http.calls.push(req);
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({ data: [{ b64_json: pngB64 }] }),
      };
    };
    const out = await h.tools.nyx_media_generate.call({
      provider: "cometapi",
      kind: "image",
      model: "gpt-image-2",
      prompt: "red fox direct",
      confirmSpend: true,
    });
    assert.strictEqual(out.status, "completed");
    assert.strictEqual(out.provider, "cometapi");
    assert.strictEqual(out.model, "gpt-image-2");
    assert.strictEqual(out.files.length, 1);
    const writes = h.runs.filter((r) => r && r.stdin === pngB64);
    assert.strictEqual(writes.length, 1);
    const stored = storedJobs(h);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].state, "completed");
    assert.strictEqual(stored[0].provider, "cometapi");
    assert.strictEqual(stored[0].model, "gpt-image-2");
  });

  await test("local reference paths: allowed for opencode only", () => {
    const providersMod = require("../lib/providers");
    const localPng = "D:\\Opencode\\MediaGenerated\\kf01.png";
    assert.throws(
      () =>
        providersMod.buildRequest({
          provider: "reapi",
          kind: "image",
          model: "gpt-image-2.6-flare",
          prompt: "x",
          options: { image_urls: [localPng] },
        }),
      /only public HTTPS/,
    );
    const ok = providersMod.buildRequest({
      provider: "opencode",
      kind: "image",
      model: "openai/gpt-image-2",
      prompt: "x",
      options: { image_urls: [localPng] },
    });
    assert.ok(JSON.stringify(ok.body).includes(localPng.replace(/\\/g, "\\\\")) || JSON.stringify(ok.body).includes(localPng));
  });

  await test("nyx_media_delete_key asks with a destructive dialog and deletes only when confirmed", async () => {
    let h = host({ confirmAnswer: false });
    h.secrets.set("nyx.reapi.apiKey", SECRET);
    let out = await h.tools.nyx_media_delete_key.call({ provider: "reapi" });
    assert.strictEqual(out.deleted, false);
    assert.ok(h.secrets.has("nyx.reapi.apiKey"), "a declined delete keeps the key");
    assert.strictEqual(h.confirmations.length, 1);
    assert.strictEqual(h.confirmations[0].destructive, true);
    h = host({ confirmAnswer: true });
    h.secrets.set("nyx.reapi.apiKey", SECRET);
    out = await h.tools.nyx_media_delete_key.call({ provider: "reapi" });
    assert.strictEqual(out.deleted, true);
    assert.strictEqual(h.secrets.has("nyx.reapi.apiKey"), false);
  });

  await test("sync URL result: saved files and stored jobs keep path strings, never { url, path, ok } objects", async () => {
    const h = host({ approval: "off", pollAnswer: () => new Promise(() => {}) });
    h.secrets.set("nyx.cometapi.apiKey", SECRET);
    h.http.FetchAsync = async (req) => {
      h.http.calls.push(req);
      if (req.method === "POST") {
        return { ok: true, status: 200, text: JSON.stringify({ data: [{ url: CDN }] }) };
      }
      return new Promise(() => {});
    };
    const out = await h.tools.nyx_media_generate.call({
      provider: "cometapi",
      kind: "image",
      model: "gpt-image-2",
      prompt: "a red apple",
      confirmSpend: true,
    });
    assert.strictEqual(out.status, "completed");
    assert.strictEqual(out.files.length, 1);
    assert.strictEqual(typeof out.files[0], "string", "the tool returns file paths: " + JSON.stringify(out.files));
    const stored = storedJobs(h);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].state, "completed");
    assert.strictEqual(stored[0].files.length, 1);
    assert.strictEqual(typeof stored[0].files[0], "string", "the stored job keeps paths: " + JSON.stringify(stored[0].files));
    assert.ok(/[.]png$/.test(stored[0].files[0]), stored[0].files[0]);
    assert.ok(!JSON.stringify(stored).includes('"ok":'), "no download entry objects in the job");
  });

  await test("nyx_media_download imports the saved paths and two unnamed calls do not share a key", async () => {
    const h = host({ approval: "on", pollAnswer: () => new Promise(() => {}) });
    const first = await h.tools.nyx_media_download.call({ urls: [CDN], name: "saved" });
    assert.strictEqual(first.saved, 1);
    assert.strictEqual(typeof first.files[0].path, "string");
    const imported = storedJobs(h).filter((job) => job.provider === "local");
    assert.strictEqual(imported.length, 1, "the saved file reaches the gallery as a local job");
    assert.strictEqual(imported[0].files[0], first.files[0].path);

    const before = h.runs.length;
    const [a, b] = await Promise.all([
      h.tools.nyx_media_download.call({ urls: [CDN] }),
      h.tools.nyx_media_download.call({ urls: ["https://file.deepytb.com/media/tasks/task_abc/1.png"] }),
    ]);
    assert.ok(h.runs.length - before >= 2, "both downloads ran, not one shared result: " + (h.runs.length - before));
    assert.strictEqual(a.saved, 1);
    assert.strictEqual(b.saved, 1);
    assert.notStrictEqual(a.files[0].url, b.files[0].url, "each answer belongs to its own URL list");
    assert.ok(a.files[0].url.endsWith("0.png") && b.files[0].url.endsWith("1.png"));
  });

  await test("writeInlineFiles: sync b64 prefix is shortened and the folder keeps its own separator", async () => {
    const longId = "a".repeat(120);
    const h = host({ approval: "off", folder: "D:/slash [out]/media", pollAnswer: () => new Promise(() => {}) });
    h.secrets.set("nyx.cometapi.apiKey", SECRET);
    h.http.FetchAsync = async (req) => {
      h.http.calls.push(req);
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({ id: longId, data: [{ b64_json: "AAAA" }] }),
      };
    };
    const out = await h.tools.nyx_media_generate.call({
      provider: "cometapi",
      kind: "image",
      model: "gpt-image-2",
      prompt: "inline",
      confirmSpend: true,
    });
    assert.strictEqual(out.status, "completed");
    const write = h.runs.find((r) => r && r.env && r.env.NYX_FILE);
    assert.ok(write, "the inline file was written");
    const written = write.env.NYX_FILE;
    assert.ok(written.startsWith("D:/slash [out]/media/"), "the folder separator is kept: " + written);
    assert.ok(!written.includes("\\"), "no backslash is added to a slash folder: " + written);
    const name = written.slice("D:/slash [out]/media/".length);
    assert.ok(name.length <= 80 + 4, "the long prefix is shortened: " + name);
    assert.ok(!name.includes(longId), "the full prefix is not used: " + name);
    assert.ok(name.endsWith(".png"), name);
  });

  await test("retired providers: every provider tool answers with a clear error and never touches stored keys", async () => {
    const toolNames = [
      "nyx_media_key_status",
      "nyx_media_delete_key",
      "nyx_media_check_key",
      "nyx_media_generate",
      "nyx_media_job_status",
      "nyx_media_download",
      "nyx_media_watch",
      "nyx_media_build_request",
    ];
    for (const retired of ["openai", "google"]) {
      for (const name of toolNames) {
        const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
        h.secrets.set("nyx." + retired + ".apiKey", SECRET);
        const args = { provider: retired };
        if (name === "nyx_media_job_status" || name === "nyx_media_watch" || name === "nyx_media_download") args.jobId = "old_1";
        if (name === "nyx_media_download") args.model = "gpt-image-2";
        if (name === "nyx_media_generate") {
          Object.assign(args, { kind: "image", model: "gpt-image-2", prompt: "x", confirmSpend: true });
        }
        if (name === "nyx_media_build_request") Object.assign(args, { kind: "image", model: "gpt-image-2", prompt: "x" });
        let caught = null;
        try {
          await h.tools[name].call(args);
        } catch (err) {
          caught = err;
        }
        assert.ok(caught, name + " " + retired + " must throw");
        assert.ok(/opencode/.test(caught.message), name + " " + retired + ": " + caught.message);
        assert.ok(/Settings > Providers/.test(caught.message), name + " " + retired + ": " + caught.message);
        assert.ok(/removed/.test(caught.message), name + " " + retired + ": " + caught.message);
        assert.strictEqual(h.http.calls.length, 0, name + " sends nothing");
        assert.strictEqual(h.confirmations.length, 0, name + " asks nothing");
        assert.strictEqual(h.secrets.get("nyx." + retired + ".apiKey"), SECRET, name + " keeps the old key untouched");
        assert.ok(!h.runs.some((r) => r && r.env && r.env.NYX_FILE), name + " writes nothing");
      }
    }
  });

  await test("old unfinished openai/google jobs end failed with a short reason and are not polled", async () => {
    for (const provider of ["openai", "google"]) {
      const oldJob = {
        provider: provider,
        jobId: "old_watch",
        kind: "image",
        model: provider === "google" ? "gemini-nano-banana-3" : "gpt-image-2",
        state: "watching",
        createdAt: Date.now() - 5000,
        prompt: "an old job",
      };
      const h = host({ jobs: JSON.stringify([oldJob]), pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
      for (let i = 0; i < 30; i++) await tick();
      await settleTasks();
      const job = storedJobs(h).find((one) => one.jobId === "old_watch");
      assert.ok(job, provider + " old job is kept");
      assert.strictEqual(job.state, "failed", provider + " old unfinished job ends failed");
      assert.ok(/opencode/i.test(job.error || job.lastError || ""), provider + " reason names opencode: " + (job.error || job.lastError));
      assert.ok(!/failed|GET/i.test(h.http.calls.filter((c) => !c.url.endsWith("/balance")).map((c) => c.method).join(",")));
    }
  });

  await test("old finished openai/google jobs load, show their name, can be favorited/removed, and Repeat/Retry/Edit only explain", async () => {
    const view = { Memo: (key, version, fn) => fn() };
    const labels = (tree) => {
      const out = [];
      walk(tree, (node) => {
        if (typeof node.text === "string") out.push(node.text);
        if (node.props && typeof node.props.text === "string") out.push(node.props.text);
        if (node.props && typeof node.props.label === "string") out.push(node.props.label);
      });
      return out.join(" | ");
    };
    for (const provider of ["openai", "google"]) {
      const model = provider === "google" ? "gemini-nano-banana-3" : "gpt-image-2";
      const doneJob = {
        provider: provider,
        jobId: "old_done",
        kind: "image",
        model: model,
        state: "completed",
        createdAt: Date.now() - 20000,
        finishedAt: Date.now() - 10000,
        prompt: "an old apple",
        files: ["D:\\out\\old.png"],
        artifacts: [CDN],
        favorite: false,
        retryRequest: { provider: provider, kind: "image", model: model, prompt: "an old apple", options: {} },
      };
      const h = host({ jobs: JSON.stringify([doneJob]), folder: "D:\\out", pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
      const pending = await h.tools.nyx_media_pending.call({});
      assert.strictEqual(pending.jobs.length, 1, provider + " old job loads");
      let tree = h.panels[0].render(view, { width: 380 });
      const label = provider === "google" ? "Google Gemini" : "OpenAI";
      assert.ok(labels(tree).includes(label), provider + " label is readable: " + labels(tree).slice(0, 300));
      const heart = [];
      walk(tree, (node) => {
        if (node.type === "iconButton" && node.props && node.props.label === "Mark as favorite") heart.push(node);
      });
      assert.ok(heart.length >= 1, "old job can be favorited");
      heart[0].props.onPress();
      assert.strictEqual(storedJobs(h).find((j) => j.jobId === "old_done").favorite, true, "favorite stored");
      tree = h.panels[0].render(view, { width: 380 });
      assert.ok(labels(tree).includes("Remove from favorites"), "favorited old job can be unfavorited");
      const details = [];
      walk(tree, (node) => {
        if (node.type === "iconButton" && node.props && node.props.label === "Details") details.push(node);
      });
      assert.ok(details.length >= 1, "detail opens for an old job");
      details[0].props.onPress();
      tree = h.panels[0].render(view, { width: 380 });
      const button = (text) => {
        const found = [];
        walk(tree, (node) => {
          if (node.type === "button" && node.props && node.props.text === text) found.push(node);
        });
        return found;
      };
      const toastCount = h.toasts.length;
      for (const text of ["Repeat", "Edit in Studio"]) {
        const found = button(text);
        assert.ok(found.length >= 1, text + " is offered on an old finished job");
        found[0].props.onPress();
      }
      assert.strictEqual(h.toasts.length, toastCount + 2, "Repeat and Edit explain instead of sending");
      assert.ok(h.toasts.every((t) => t[0] !== "error" || /OpenCode/.test(t[2] || "")), JSON.stringify(h.toasts));
      assert.strictEqual(storedJobs(h).length, 1, "nothing drafted");
      button("Back")[0].props.onPress();
      tree = h.panels[0].render(view, { width: 380 });
      const trash = [];
      walk(tree, (node) => {
        if (node.type === "iconButton" && node.props && node.props.label === "Delete files") trash.push(node);
      });
      assert.ok(trash.length >= 1, "old job files can be deleted");
      trash[0].props.onPress();
      tree = h.panels[0].render(view, { width: 380 });
      const confirmDelete = button("Move to Recycle Bin");
      assert.ok(confirmDelete.length >= 1, "delete asks first");
      confirmDelete[0].props.onPress();
      await settleTasks();
      assert.strictEqual(storedJobs(h).length, 0, "deleted old job leaves the list");
      assert.strictEqual(h.http.calls.filter((c) => !c.url.endsWith("/balance")).length, 0, "nothing was sent");

      const failedJob = {
        provider: provider,
        jobId: "old_failed",
        kind: "image",
        model: model,
        state: "failed",
        createdAt: Date.now() - 15000,
        finishedAt: Date.now() - 12000,
        prompt: "an old pear",
        error: "old error",
        retryRequest: { provider: provider, kind: "image", model: model, prompt: "an old pear", options: {} },
      };
      const hf = host({ jobs: JSON.stringify([failedJob]), pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
      const failedTree = hf.panels[0].render(view, { width: 380 });
      const retry = [];
      walk(failedTree, (node) => {
        if (node.type === "iconButton" && node.props && node.props.label === "Retry generation") retry.push(node);
      });
      assert.ok(retry.length >= 1, "Retry is offered on an old failed job");
      const beforeRetry = hf.toasts.length;
      retry[0].props.onPress();
      assert.strictEqual(hf.toasts.length, beforeRetry + 1, "Retry explains");
      assert.ok(/OpenCode/.test(hf.toasts[hf.toasts.length - 1][2] || ""));
      assert.strictEqual(hf.http.calls.filter((c) => !c.url.endsWith("/balance")).length, 0, "Retry sent nothing");
    }
  });

  Date.now = realNow;
  delete global.task;
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();
