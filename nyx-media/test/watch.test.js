"use strict";

// lib/watch.js (the background watcher) and its wiring in init.js: nyx_media_generate registers the job, a task
// polls it, the files are saved and a notification is shown, and nyx_media_pending / nyx_media_watch read it back.
// The host's `task`, Http, Process, Notifications, Toast and Store are stubbed, and time is simulated: no network
// call, no real wait, no real curl. TEST-SECRET-123 is a placeholder.

const assert = require("assert");
const Module = require("module");
const watch = require("../lib/watch");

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

// A watcher over fake deps and a simulated clock. sleep() advances the clock and records the wait.
function harness(options) {
  const opts = options || {};
  let clock = 1000000;
  let saved = opts.initial ? JSON.stringify(opts.initial) : "[]";
  const spawned = [];
  const state = {
    sleeps: [],
    polls: [],
    finished: [],
    notified: [],
    clock: () => clock,
  };
  const deps = {
    store: {
      get: () => JSON.parse(saved),
      set: (list) => {
        saved = JSON.stringify(list);
      },
    },
    sleep: async (seconds) => {
      state.sleeps.push(seconds);
      clock += seconds * 1000;
    },
    spawn: (fn) => {
      spawned.push(Promise.resolve().then(fn));
    },
    now: () => clock,
    poll: async (job) => {
      state.polls.push(job.jobId);
      return opts.poll(state.polls.length, job);
    },
    finish: async (job, outcome) => {
      state.finished.push(job.jobId);
      return opts.finish ? opts.finish(job, outcome) : { folder: "D:\\out", files: ["D:\\out\\a.png"] };
    },
    notify: (job) => {
      state.notified.push(job.state);
      if (opts.notifyThrows) {
        throw new Error("no notification service");
      }
    },
  };
  const watcher = watch.create(deps);
  return {
    watcher,
    state,
    stored: () => JSON.parse(saved),
    settle: async () => {
      while (spawned.length > 0) {
        await spawned.shift();
      }
    },
  };
}

(async () => {
  console.log("watch: lib/watch.js and the init.js wiring\n");

  await test("interval: often at first, then less", () => {
    assert.strictEqual(watch.intervalFor(0), 3);
    assert.strictEqual(watch.intervalFor(29), 3);
    assert.strictEqual(watch.intervalFor(30), 6);
    assert.strictEqual(watch.intervalFor(119), 6);
    assert.strictEqual(watch.intervalFor(120), 15);
  });

  await test("completed: polls until done, saves the files, notifies once, and stores the result", async () => {
    const h = harness({
      poll: (n) => (n < 3 ? { status: "processing" } : { status: "completed", artifacts: [CDN], credits: 66 }),
    });
    const job = h.watcher.track({ provider: "reapi", jobId: "task_1", model: "suno-music", kind: "music" });
    assert.strictEqual(job.state, "watching");
    await h.settle();
    assert.strictEqual(h.state.polls.length, 3);
    assert.deepStrictEqual(h.state.sleeps, [3, 3], "it waits between polls, not after the last one");
    assert.deepStrictEqual(h.state.finished, ["task_1"]);
    assert.deepStrictEqual(h.state.notified, ["completed"]);
    const stored = h.stored()[0];
    assert.strictEqual(stored.state, "completed");
    assert.strictEqual(stored.credits, 66);
    assert.deepStrictEqual(stored.files, ["D:\\out\\a.png"]);
    assert.strictEqual(stored.folder, "D:\\out");
    assert.deepStrictEqual(stored.artifacts, [CDN]);
    assert.strictEqual(h.watcher.watchingCount(), 0);
  });

  await test("completed: a download failure is stored and notified, and the job is still completed", async () => {
    const h = harness({
      poll: () => ({ status: "completed", artifacts: [CDN] }),
      finish: () => {
        throw new Error("the folder is not writable");
      },
    });
    h.watcher.track({ provider: "reapi", jobId: "task_2", kind: "image" });
    await h.settle();
    const stored = h.stored()[0];
    assert.strictEqual(stored.state, "completed");
    assert.strictEqual(stored.downloadError, "the folder is not writable");
    assert.deepStrictEqual(h.state.notified, ["completed"]);
  });

  await test("failed: the provider's failure is stored, nothing is saved, and the user is told", async () => {
    const h = harness({ poll: () => ({ status: "failed", note: "the content was blocked" }) });
    h.watcher.track({ provider: "reapi", jobId: "task_3", kind: "image" });
    await h.settle();
    assert.strictEqual(h.stored()[0].state, "failed");
    assert.strictEqual(h.stored()[0].error, "the content was blocked");
    assert.deepStrictEqual(h.state.finished, []);
    assert.deepStrictEqual(h.state.notified, ["failed"]);
  });

  await test("timeout: an image job is dropped after 15 minutes, a music job after 30", async () => {
    const image = harness({ poll: () => ({ status: "processing" }) });
    image.watcher.track({ provider: "reapi", jobId: "slow", kind: "image" });
    await image.settle();
    assert.strictEqual(image.stored()[0].state, "timeout");
    assert.ok(image.state.clock() - 1000000 > 900 * 1000);
    assert.ok(image.state.clock() - 1000000 < 900 * 1000 + 20000, "it stops soon after the budget");
    assert.deepStrictEqual(image.state.notified, ["timeout"]);
    const music = harness({ poll: () => ({ status: "processing" }) });
    music.watcher.track({ provider: "reapi", jobId: "slow-song", kind: "music" });
    await music.settle();
    assert.ok(music.state.clock() - 1000000 > 1800 * 1000);
  });

  await test("errors: a failed poll is retried and cleared by a good one; eight in a row stop the watch", async () => {
    const flaky = harness({
      poll: (n) => {
        if (n <= 3) {
          throw new Error("no answer from reapi: timeout");
        }
        return { status: "completed", artifacts: [CDN] };
      },
    });
    flaky.watcher.track({ provider: "reapi", jobId: "flaky", kind: "image" });
    await flaky.settle();
    assert.strictEqual(flaky.stored()[0].state, "completed");
    const dead = harness({
      poll: () => {
        throw new Error("the reapi job lookup failed with HTTP 404");
      },
    });
    dead.watcher.track({ provider: "reapi", jobId: "gone", kind: "image" });
    await dead.settle();
    assert.strictEqual(dead.state.polls.length, watch.MAX_ERRORS);
    assert.strictEqual(dead.stored()[0].state, "error");
    assert.ok(/HTTP 404/.test(dead.stored()[0].error), dead.stored()[0].error);
    assert.deepStrictEqual(dead.state.notified, ["error"]);
  });

  await test("tracking the same job twice runs one loop", async () => {
    const h = harness({ poll: (n) => (n < 2 ? { status: "processing" } : { status: "completed", artifacts: [] }) });
    h.watcher.track({ provider: "reapi", jobId: "same", kind: "image" });
    h.watcher.track({ provider: "reapi", jobId: "same", kind: "image" });
    await h.settle();
    assert.strictEqual(h.state.polls.length, 2);
    assert.strictEqual(h.stored().length, 1);
    assert.deepStrictEqual(h.state.notified, ["completed"]);
  });

  await test("resume: a restart picks up watching jobs and leaves finished ones alone", async () => {
    const h = harness({
      initial: [
        { provider: "reapi", jobId: "old-done", state: "completed", createdAt: 1 },
        { provider: "reapi", jobId: "still", model: "m", kind: "image", state: "watching", createdAt: 1000000 },
      ],
      poll: () => ({ status: "completed", artifacts: [CDN] }),
    });
    h.watcher.resume();
    await h.settle();
    assert.deepStrictEqual(h.state.polls, ["still"]);
    assert.strictEqual(h.stored().find((j) => j.jobId === "still").state, "completed");
    assert.strictEqual(h.stored().find((j) => j.jobId === "old-done").state, "completed");
  });

  await test("a notification that throws does not lose the stored result", async () => {
    const h = harness({ poll: () => ({ status: "completed", artifacts: [CDN] }), notifyThrows: true });
    h.watcher.track({ provider: "reapi", jobId: "quiet", kind: "image" });
    await h.settle();
    assert.strictEqual(h.stored()[0].state, "completed");
  });

  await test("validation and history: a bad id is refused, and only the newest 50 jobs are kept", async () => {
    const h = harness({ poll: () => ({ status: "completed", artifacts: [] }) });
    assert.throws(() => h.watcher.track({ provider: "reapi", jobId: "../x" }), /jobId must match/);
    assert.throws(() => h.watcher.track({ provider: "reapi", jobId: "" }), /jobId must match/);
    assert.throws(() => h.watcher.track({ provider: "", jobId: "a" }), /provider/);
    for (let i = 0; i < watch.HISTORY_MAX + 5; i++) {
      h.watcher.track({ provider: "reapi", jobId: "job" + i, kind: "image" });
    }
    await h.settle();
    const ids = h.stored().map((j) => j.jobId);
    assert.strictEqual(ids.length, watch.HISTORY_MAX);
    assert.strictEqual(ids[ids.length - 1], "job" + (watch.HISTORY_MAX + 4));
  });

  await test("history: a job still being watched is never dropped by the 50-job limit", async () => {
    const saved = [{ provider: "reapi", jobId: "slow", kind: "video", state: "watching", createdAt: 1000000 }];
    for (let i = 0; i < watch.HISTORY_MAX; i++) {
      saved.push({ provider: "reapi", jobId: "done" + i, state: "completed", createdAt: 1 });
    }
    // The store already holds 51 jobs, the oldest one still watching; one more makes 52, trimmed to 50.
    const before = harness({ initial: saved, poll: () => ({ status: "processing" }) });
    before.watcher.track({ provider: "reapi", jobId: "new", kind: "image" });
    const ids = before.stored().map((j) => j.jobId);
    assert.ok(ids.includes("slow"), "the watching job is kept");
    assert.ok(ids.includes("new"));
    assert.ok(!ids.includes("done0") && !ids.includes("done1"), "the oldest finished jobs go first");
    assert.ok(ids.includes("done2"));
    assert.strictEqual(ids.length, watch.HISTORY_MAX);
  });

  await test("resume past the budget: the job is polled once, and a ready result is saved, not dropped", async () => {
    const ready = harness({
      initial: [{ provider: "reapi", jobId: "late", kind: "image", state: "watching", createdAt: 1 }],
      poll: () => ({ status: "completed", artifacts: [CDN] }),
    });
    ready.watcher.resume();
    await ready.settle();
    assert.strictEqual(ready.state.polls.length, 1);
    assert.strictEqual(ready.stored()[0].state, "completed");
    const stillRunning = harness({
      initial: [{ provider: "reapi", jobId: "late", kind: "image", state: "watching", createdAt: 1 }],
      poll: () => ({ status: "processing" }),
    });
    stillRunning.watcher.resume();
    await stillRunning.settle();
    assert.strictEqual(stillRunning.state.polls.length, 1);
    assert.strictEqual(stillRunning.stored()[0].state, "timeout");
  });

  await test("transient errors: no answer or HTTP 5xx is retried until the budget, then a timeout names the error", async () => {
    const h = harness({
      poll: () => {
        throw new Error("the reapi job lookup failed with HTTP 503");
      },
    });
    h.watcher.track({ provider: "reapi", jobId: "busy", kind: "image" });
    await h.settle();
    assert.ok(h.state.polls.length > watch.MAX_ERRORS, "more than " + watch.MAX_ERRORS + " tries");
    assert.strictEqual(h.stored()[0].state, "timeout");
    assert.ok(/HTTP 503/.test(h.stored()[0].error), h.stored()[0].error);
    assert.deepStrictEqual(h.state.notified, ["timeout"]);
  });

  await test("a failure outside the poll ends the watch with an error instead of leaving it watching", async () => {
    // The first wait throws, as a refused task.wait would.
    const broken = watch.create({
      store: (() => {
        let saved = "[]";
        return { get: () => JSON.parse(saved), set: (l) => { saved = JSON.stringify(l); } };
      })(),
      sleep: async () => {
        throw new Error("task.wait refused");
      },
      spawn: (fn) => {
        broken.done = Promise.resolve().then(fn);
      },
      now: () => 1000000,
      poll: async () => ({ status: "processing" }),
      finish: async () => ({}),
      notify: () => {},
    });
    broken.track({ provider: "reapi", jobId: "x2", kind: "image" });
    await broken.done;
    const job = broken.list()[0];
    assert.strictEqual(job.state, "error");
    assert.ok(/task.wait refused/.test(job.error), job.error);
  });

  await test("jobId: only dots are refused, and watching again fills in a missing kind", async () => {
    const h = harness({ poll: (n) => (n < 2 ? { status: "processing" } : { status: "completed", artifacts: [] }) });
    assert.throws(() => h.watcher.track({ provider: "reapi", jobId: ".." }), /jobId must match/);
    assert.throws(() => h.watcher.track({ provider: "reapi", jobId: "." }), /jobId must match/);
    h.watcher.track({ provider: "reapi", jobId: "a".repeat(150) });
    const job = h.watcher.track({ provider: "reapi", jobId: "a".repeat(150), kind: "video" });
    assert.strictEqual(job.kind, "video");
    await h.settle();
  });

  await test("adoptSession: a job without a session takes one, is never overwritten, and fires onChange", async () => {
    const h = harness({
      initial: [
        { provider: "reapi", jobId: "old", kind: "image", state: "completed", createdAt: 1, finishedAt: 2 },
        { provider: "reapi", jobId: "kept", kind: "image", state: "completed", createdAt: 1, finishedAt: 2, sessionId: "ses_first" },
      ],
      poll: () => ({ status: "completed" }),
    });
    let changes = 0;
    h.watcher.onChange(() => {
      changes += 1;
    });
    assert.strictEqual(h.watcher.adoptSession("reapi", "old", "ses_a"), true);
    assert.strictEqual(h.watcher.adoptSession("reapi", "old", "ses_b"), false, "a session is never overwritten");
    assert.strictEqual(h.watcher.adoptSession("reapi", "kept", "ses_b"), false, "an existing session stays");
    assert.strictEqual(h.watcher.adoptSession("reapi", "missing", "ses_a"), false, "an unknown job is left alone");
    assert.strictEqual(h.watcher.adoptSession("reapi", "old", ""), false, "an empty session is not adopted");
    assert.deepStrictEqual(h.stored().map((job) => job.sessionId), ["ses_a", "ses_first"]);
    assert.strictEqual(changes, 1, "one change fired for the one write");
  });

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
    const secrets = new Map([["nyx.reapi.apiKey", SECRET]]);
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
    const ctx = {
      AddMcpTool: (spec) => {
        tools[spec.name] = spec;
      },
      AddSettingsPage: () => {},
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
    // These tests check the direct path: approval off unless a test asks otherwise, so generate sends the POST
    // with confirmSpend as it did before the approval card existed.
    values.set("approval", opts.approval !== undefined ? opts.approval : "off");
    delete require.cache[require.resolve("../init.js")];
    require("../init.js")(ctx);
    return { tools, http, runs, notices, toasts, values, secrets };
  }

  const completed = '{"status":"completed","output":{"image_urls":["' + CDN + '"]},"usage":{"credits":10}}';

  await test("generate: the new job is watched, finishes by itself, is saved, and the user gets a notification", async () => {
    const h = host({
      pollAnswer: (req, n) => ({ ok: true, status: 200, text: n < 3 ? '{"status":"processing"}' : completed }),
    });
    const created = await h.tools.nyx_media_generate.call({
      provider: "reapi",
      kind: "image",
      model: "reapi-gpt-image-2.6-flare",
      prompt: "an apple",
      confirmSpend: true,
    });
    assert.strictEqual(created.jobId, "task_abc");
    assert.strictEqual(created.watching, true);
    assert.ok(/nyx_media_pending/.test(created.note));
    await settleTasks();
    const pending = await h.tools.nyx_media_pending.call({});
    assert.strictEqual(pending.watching, 0);
    assert.strictEqual(pending.jobs.length, 1);
    const job = pending.jobs[0];
    assert.strictEqual(job.state, "completed");
    assert.strictEqual(job.credits, 10);
    assert.deepStrictEqual(job.files, ["C:\\Users\\me\\Downloads\\nyx-media\\reapi-task_abc.png"]);
    assert.strictEqual(h.notices.length, 1);
    assert.strictEqual(h.notices[0].sound, true);
    assert.ok(/gpt-image-2\.6-flare/.test(h.notices[0].title), h.notices[0].title);
    assert.ok(/1 file\(s\) saved in C:\\Users\\me\\Downloads\\nyx-media/.test(h.notices[0].body), h.notices[0].body);
    assert.strictEqual(h.toasts[0][0], "success");
    assert.ok(h.http.calls.some((c) => c.url.endsWith("/balance")), "the balance was refreshed when the job finished");
    const everything = JSON.stringify([created, pending, h.notices, h.toasts, h.runs]);
    assert.ok(!everything.includes(SECRET), "the key appears nowhere");
    assert.ok(!JSON.stringify(h.runs).includes("Bearer"), "no credential reaches the downloader");
  });

  await test("generate: a failed job is stored and reported as an error notification", async () => {
    const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: '{"status":"failed"}' }) });
    await h.tools.nyx_media_generate.call({
      provider: "reapi", kind: "image", model: "gpt-image-2.6-flare", prompt: "x", confirmSpend: true,
    });
    await settleTasks();
    const pending = await h.tools.nyx_media_pending.call({});
    assert.strictEqual(pending.jobs[0].state, "failed");
    assert.strictEqual(h.toasts[0][0], "error");
    assert.ok(/failed/i.test(h.notices[0].title), h.notices[0].title);
  });

  await test("generate: the spend guard still refuses without confirmSpend, and no job is created or watched", async () => {
    const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
    await assert.rejects(
      () => h.tools.nyx_media_generate.call({ provider: "reapi", kind: "image", model: "gpt-image-2.6-flare", prompt: "x" }),
      /confirmSpend/,
    );
    assert.strictEqual(h.http.calls.length, 0);
    assert.strictEqual((await h.tools.nyx_media_pending.call({})).jobs.length, 0);
  });

  await test("pending: waitSeconds waits for a watching job, up to its limit, and returns the state", async () => {
    // The task never runs the poll while the tool waits, so the job is still watching when the wait ends.
    const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: '{"status":"processing"}' }) });
    await h.tools.nyx_media_generate.call({
      provider: "reapi", kind: "image", model: "gpt-image-2.6-flare", prompt: "x", confirmSpend: true,
    });
    // The poll loop runs while the tool waits and also advances the simulated clock, so count the tool's own
    // one-second waits instead of the clock.
    const realWait = global.task.wait;
    let oneSecondWaits = 0;
    global.task.wait = async (seconds) => {
      if (seconds === 1) {
        oneSecondWaits += 1;
      }
      return realWait(seconds);
    };
    let out;
    try {
      out = await h.tools.nyx_media_pending.call({ waitSeconds: 500 });
    } finally {
      global.task.wait = realWait;
    }
    assert.strictEqual(oneSecondWaits, 20, "the wait is capped at 20 s");
    assert.strictEqual(out.watching, 1);
    assert.strictEqual(out.jobs[0].state, "watching");
    assert.ok(typeof out.jobs[0].elapsedSeconds === "number");
    const only = await h.tools.nyx_media_pending.call({ onlyWatching: true });
    assert.strictEqual(only.jobs.length, 1);
    await settleTasks();
  });

  await test("watch: an existing job is watched and saved; cometapi needs its model", async () => {
    const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
    const out = await h.tools.nyx_media_watch.call({ provider: "reapi", jobId: "task_old", kind: "image" });
    assert.strictEqual(out.state, "watching");
    await settleTasks();
    const pending = await h.tools.nyx_media_pending.call({});
    assert.strictEqual(pending.jobs[0].jobId, "task_old");
    assert.strictEqual(pending.jobs[0].state, "completed");
    await assert.rejects(() => h.tools.nyx_media_watch.call({ provider: "cometapi", jobId: "x" }), /model is required/);
    await assert.rejects(() => h.tools.nyx_media_watch.call({ provider: "reapi", jobId: "../x" }), /jobId must match/);
  });

  await test("restart: a job left watching is resumed when the plugin loads again", async () => {
    const first = host({ pollAnswer: () => ({ ok: true, status: 200, text: '{"status":"processing"}' }) });
    await first.tools.nyx_media_generate.call({
      provider: "reapi", kind: "image", model: "gpt-image-2.6-flare", prompt: "x", confirmSpend: true,
    });
    // The window closes before the poll runs: only the store survives. The old loop is simply never awaited.
    spawned.length = 0;
    const saved = first.values.get("jobs");
    assert.strictEqual(JSON.parse(saved)[0].state, "watching");
    // The plugin loads again with the saved list: the job is resumed, finishes, and is saved.
    const second = host({ jobs: saved, pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
    await settleTasks();
    const pending = await second.tools.nyx_media_pending.call({});
    assert.strictEqual(pending.jobs.length, 1);
    assert.strictEqual(pending.jobs[0].jobId, "task_abc");
    assert.strictEqual(pending.jobs[0].state, "completed");
    assert.strictEqual(second.notices.length, 1);
  });

  await test("pending: a tool call with a context adopts nothing, since the list spans every session", async () => {
    const saved = JSON.stringify([
      { provider: "reapi", jobId: "task_old", kind: "image", state: "completed", createdAt: 100, finishedAt: 200, files: [] },
    ]);
    const h = host({ jobs: saved, pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
    const out = await h.tools.nyx_media_pending.call({}, { sessionId: "ses_ctx" });
    assert.strictEqual(out.jobs.length, 1);
    assert.strictEqual(JSON.parse(h.values.get("jobs"))[0].sessionId, undefined, "no session is claimed by pending");
    await h.tools.nyx_media_pending.call({}, { sessionId: "ses_other" });
    assert.strictEqual(JSON.parse(h.values.get("jobs"))[0].sessionId, undefined, "still none after a second call");
  });

  await test("job_status: a tool call with a context adopts an old job into that session", async () => {
    const saved = JSON.stringify([
      { provider: "reapi", jobId: "task_old", kind: "image", state: "completed", createdAt: 100, finishedAt: 200, files: [] },
    ]);
    const h = host({ jobs: saved, pollAnswer: () => ({ ok: true, status: 200, text: '{"status":"processing"}' }) });
    const out = await h.tools.nyx_media_job_status.call(
      { provider: "reapi", jobId: "task_old", model: "gpt-image-2.6-flare", kind: "image" },
      { sessionId: "ses_ctx" },
    );
    assert.notStrictEqual(out.status, "completed");
    assert.strictEqual(JSON.parse(h.values.get("jobs"))[0].sessionId, "ses_ctx");
    await h.tools.nyx_media_job_status.call(
      { provider: "reapi", jobId: "task_old", model: "gpt-image-2.6-flare", kind: "image" },
      { sessionId: "ses_other" },
    );
    assert.strictEqual(JSON.parse(h.values.get("jobs"))[0].sessionId, "ses_ctx", "a stored session is never overwritten");
  });

  await test("no host task: there is no watcher, generate is unchanged, and pending says so", async () => {
    const saved = global.task;
    delete global.task;
    try {
      const h = host({ pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
      const created = await h.tools.nyx_media_generate.call({
        provider: "reapi", kind: "image", model: "gpt-image-2.6-flare", prompt: "x", confirmSpend: true,
      });
      assert.strictEqual(created.watching, undefined);
      await assert.rejects(() => h.tools.nyx_media_pending.call({}), /not available in this host/);
    } finally {
      global.task = saved;
    }
  });

  Date.now = realNow;
  delete global.task;
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();
