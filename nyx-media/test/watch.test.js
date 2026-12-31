"use strict";

// lib/watch.js (the background watcher) and its wiring in init.js: nyx_media_generate registers the job, a task
// polls it, the files are saved and a notification is shown, and nyx_media_pending / nyx_media_watch read it back.
// The host's `task`, Http, Process, Notifications, Toast and Store are stubbed, and time is simulated: no network
// call, no real wait, no real curl. TEST-SECRET-123 is a placeholder.

const assert = require("assert");
const Module = require("module");
const watch = require("../lib/watch");
// The limit the tests work with: the real one takes thousands of jobs.
const CAP = 60;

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
  const watcher = watch.create(Object.assign({ historyMax: CAP }, deps));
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

  await test("beginRunning: a synchronous generation is visible while it runs, then becomes the finished job", async () => {
    const h = harness({ poll: () => ({ status: "processing" }) });
    const pending = h.watcher.beginRunning({ provider: "opencode", kind: "image", model: "opencode/veo", prompt: "a fox", options: { aspect_ratio: "1:1" } });
    assert.strictEqual(pending.state, "sending");
    assert.strictEqual(h.watcher.runningCount(), 1);
    assert.strictEqual(h.watcher.watchingCount(), 0, "nothing is polled");
    const startedAt = pending.createdAt;
    const done = h.watcher.finishRunning("opencode", pending.jobId, {
      provider: "opencode", jobId: "gen-1", kind: "image", model: "opencode/veo", prompt: "a fox", files: ["D:\\out\\a.png"], folder: "D:\\out",
    });
    assert.strictEqual(done.state, "completed");
    const list = h.stored();
    assert.strictEqual(list.length, 1, "the pending entry is gone");
    assert.strictEqual(list[0].jobId, "gen-1");
    assert.strictEqual(list[0].createdAt, startedAt, "the run keeps its start time");
    assert.strictEqual(h.watcher.runningCount(), 0);
  });

  await test("failRunning: a synchronous generation that throws is stored as failed with its error", async () => {
    const h = harness({ poll: () => ({ status: "processing" }) });
    const pending = h.watcher.beginRunning({ provider: "opencode", kind: "image", model: "opencode/veo", prompt: "a fox" });
    h.watcher.failRunning("opencode", pending.jobId, "quota exceeded");
    const list = h.stored();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].state, "failed");
    assert.ok(/quota exceeded/.test(list[0].error));
    assert.strictEqual(h.watcher.runningCount(), 0);
  });

  await test("progress: the provider's percentage is stored while the job runs", async () => {
    let h = null;
    let seen = null;
    h = harness({
      poll: (n) => {
        if (n < 2) {
          return { status: "processing", progress: 30 };
        }
        seen = h.stored()[0].progress;
        return { status: "completed", artifacts: [CDN] };
      },
    });
    h.watcher.track({ provider: "cometapi", jobId: "v1", model: "seedance", kind: "video" });
    await h.settle();
    assert.strictEqual(seen, 30);
  });

  await test("completed: polls until done, saves the files, notifies once, and stores the result", async () => {
    const h = harness({
      poll: (n) => (n < 3 ? { status: "processing" } : { status: "completed", artifacts: [CDN], credits: 66, wirePrompt: "a --sref 42", gridUrl: CDN }),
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
    assert.strictEqual(stored.wirePrompt, "a --sref 42");
    assert.strictEqual(stored.gridUrl, CDN);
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
    for (let i = 0; i < CAP + 5; i++) {
      h.watcher.track({ provider: "reapi", jobId: "job" + i, kind: "image" });
    }
    await h.settle();
    const ids = h.stored().map((j) => j.jobId);
    assert.strictEqual(ids.length, CAP);
    assert.strictEqual(ids[ids.length - 1], "job" + (CAP + 4));
  });

  await test("history: a job still being watched is never dropped by the 50-job limit", async () => {
    const saved = [{ provider: "reapi", jobId: "slow", kind: "video", state: "watching", createdAt: 1000000 }];
    for (let i = 0; i < CAP; i++) {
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
    assert.strictEqual(ids.length, CAP);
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

  await test("stopWatching: stops a watched job locally, honestly, and the loop polls no more", async () => {
    const h = harness({ poll: () => ({ status: "processing" }) });
    h.watcher.track({ provider: "reapi", jobId: "task_stop", kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    assert.strictEqual(h.watcher.cancel("reapi", "task_stop"), false, "cancel() is the pre-spend draft cancel and does not stop a watched job");
    assert.strictEqual(h.stored()[0].state, "watching");
    assert.strictEqual(h.watcher.stopWatching("reapi", "task_stop"), true);
    const stopped = h.stored()[0];
    assert.strictEqual(stopped.state, "stopped");
    assert.strictEqual(stopped.watchStopped, true);
    assert.strictEqual(stopped.providerCancel, "not-requested", "no provider cancellation is claimed");
    assert.ok(/not cancelled/.test(stopped.stopNote), stopped.stopNote);
    assert.deepStrictEqual(stopped.retryRequest, { kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    assert.strictEqual(h.watcher.stopWatching("reapi", "task_stop"), false, "already stopped");
    assert.strictEqual(h.watcher.stopWatching("cometapi", "task_stop"), false, "wrong provider");
    await h.settle();
    assert.deepStrictEqual(h.state.polls, [], "the loop never polls a stopped job");
    assert.deepStrictEqual(h.state.notified, [], "a user-requested local stop sends no notification");
    assert.strictEqual(h.watcher.watchingCount(), 0);
    assert.strictEqual(h.watcher.cancel("reapi", "task_stop"), false, "and cancel() still does not apply");
  });

  await test("stopWatching: refused outside watching (approval draft, finished, unknown), and a stop racing a poll is not overwritten", async () => {
    const draftHarness = harness({});
    const draftJob = draftHarness.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "a cat" });
    assert.strictEqual(draftHarness.watcher.stopWatching("reapi", draftJob.draftId), false, "a draft is cancelled with cancel(), not stopped");
    assert.strictEqual(draftHarness.stored()[0].state, "approval");
    const done = harness({
      initial: [{ provider: "reapi", jobId: "done1", kind: "image", state: "completed", createdAt: 1, finishedAt: 2 }],
      poll: () => ({ status: "processing" }),
    });
    assert.strictEqual(done.watcher.stopWatching("reapi", "done1"), false);
    assert.strictEqual(done.watcher.stopWatching("reapi", "missing"), false);
    // The user stops watching while a poll GET is in flight; its completed answer must not resurrect the job.
    let racer;
    const race = harness({
      poll: () => {
        racer.watcher.stopWatching("reapi", "race1");
        return { status: "completed", artifacts: [CDN] };
      },
    });
    racer = race;
    race.watcher.track({ provider: "reapi", jobId: "race1", kind: "image" });
    await race.settle();
    assert.strictEqual(race.stored()[0].state, "stopped", "the in-flight answer did not overwrite the local stop");
    assert.deepStrictEqual(race.state.finished, [], "nothing was saved after the stop");
    assert.deepStrictEqual(race.state.notified, []);
  });

  await test("provider cancel: no verified endpoint exists, so none is offered for any provider", () => {
    for (const provider of ["reapi", "cometapi", "beatapi", "opencode", "whatever"]) {
      assert.strictEqual(watch.hasVerifiedProviderCancel(provider), false, provider);
    }
  });

  await test("sanitizeRequest: keeps builders' full sizes, drops credentials, and refuses an oversized request whole", () => {
    const longUrl = "https://cdn.example.com/" + "a".repeat(600) + ".png";
    const snap = watch.sanitizeRequest({
      kind: "image",
      model: "m1",
      prompt: "p".repeat(5000),
      options: {
        size: "1024x1024",
        apiKey: "TEST-SECRET-123",
        nested: { token: "TEST-SECRET-123", quality: "high", note: "Bearer abc.def" },
        list: Array.from({ length: 25 }, () => "x"),
        long: "y".repeat(600),
        longUrl: longUrl,
        bad: Infinity,
        fn: () => "no",
      },
    });
    assert.strictEqual(snap.prompt.length, 5000, "5000-character lyrics are not truncated");
    assert.deepStrictEqual(snap.options.size, "1024x1024");
    assert.ok(!JSON.stringify(snap).includes("TEST-SECRET-123"), "no secret survives sanitising");
    assert.ok(!JSON.stringify(snap).includes("Bearer"), "no Bearer string survives");
    assert.deepStrictEqual(snap.options.nested, { quality: "high" });
    assert.strictEqual(snap.options.list.length, 25);
    assert.strictEqual(snap.options.long.length, 600);
    assert.strictEqual(snap.options.longUrl, longUrl, "a long reference URL is kept whole");
    assert.strictEqual(snap.options.bad, undefined);
    assert.strictEqual(snap.options.fn, undefined);
    // Silent clipping would send the user a different request: too big means no snapshot, so Retry is not offered.
    assert.strictEqual(watch.sanitizeRequest({ kind: "image", model: "m", prompt: "p".repeat(watch.RETRY_PROMPT_MAX + 1) }), null);
    assert.strictEqual(
      watch.sanitizeRequest({ kind: "image", model: "m", prompt: "x", options: { long: "y".repeat(8001) } }),
      null,
    );
    assert.strictEqual(
      watch.sanitizeRequest({ kind: "image", model: "m", prompt: "x", options: { list: Array.from({ length: 65 }, () => "x") } }),
      null,
    );
    assert.strictEqual(
      watch.sanitizeRequest({ kind: "image", model: "m", prompt: "x", options: { deep: { a: { b: { c: { d: "too deep" } } } } } }),
      null,
    );
    assert.strictEqual(watch.sanitizeRequest({ kind: "audio", model: "m", prompt: "x" }), null);
    assert.strictEqual(watch.sanitizeRequest({ kind: "image", model: " ", prompt: "x" }), null);
    assert.strictEqual(watch.sanitizeRequest({ kind: "image", model: "m", prompt: "  " }), null);
    assert.strictEqual(watch.sanitizeRequest(null), null);
  });

  await test("retry: a failed tracked job keeps a sanitised snapshot and retry creates a NEW approval draft, spending nothing", async () => {
    const h = harness({ poll: () => ({ status: "failed", note: "blocked" }) });
    h.watcher.track({
      provider: "reapi", jobId: "task_fail", kind: "image", model: "m1", prompt: "a cat",
      options: { size: "1024x1024", apiKey: "TEST-SECRET-123" }, sessionId: "ses_1",
    });
    await h.settle();
    const failedJob = h.stored()[0];
    assert.strictEqual(failedJob.state, "failed");
    assert.deepStrictEqual(failedJob.retryRequest, { kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    assert.ok(!JSON.stringify(h.stored()).includes("TEST-SECRET-123"));
    assert.strictEqual(h.watcher.canRetry(failedJob), true);
    const pollsBefore = h.state.polls.length;
    const fresh = h.watcher.retry("reapi", "task_fail");
    assert.ok(fresh);
    assert.strictEqual(fresh.state, "approval", "retry lands in approval, never in a sent POST");
    assert.notStrictEqual(fresh.draftId, "task_fail");
    assert.strictEqual(fresh.retryOf, "task_fail");
    assert.strictEqual(fresh.sessionId, "ses_1");
    assert.deepStrictEqual(fresh.request, { kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    assert.strictEqual(h.state.polls.length, pollsBefore, "retry made no provider call");
    assert.strictEqual(h.stored().find((j) => j.jobId === "task_fail").state, "failed", "the original entry is untouched");
    assert.strictEqual(h.watcher.watchingCount(), 0);
    let sends = 0;
    const approved = await h.watcher.approve("reapi", fresh.draftId, async () => { sends += 1; return { jobId: "task_new" }; });
    assert.strictEqual(sends, 1, "only the explicit approval of the new draft sends");
    assert.strictEqual(approved.jobId, "task_new");
    await h.settle();
  });

  await test("retry: refused while watching, in approval, sending, completed, cancelled, or without a snapshot", async () => {
    const h = harness({ poll: () => ({ status: "processing" }) });
    h.watcher.track({ provider: "reapi", jobId: "live1", kind: "image", model: "m1", prompt: "x", options: {} });
    assert.strictEqual(h.watcher.retry("reapi", "live1"), null, "watching");
    const draftJob = h.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "x" });
    assert.strictEqual(h.watcher.retry("reapi", draftJob.draftId), null, "approval");
    assert.strictEqual(h.watcher.retry("reapi", "missing"), null);
    await h.settle();
    const seeded = harness({
      initial: [
        { provider: "reapi", jobId: "send1", draftId: "send1", model: "m", kind: "image", state: "sending", createdAt: 1, request: { kind: "image", model: "m", prompt: "x", options: {} } },
        { provider: "reapi", jobId: "done1", model: "m", kind: "image", state: "completed", createdAt: 1, finishedAt: 2, retryRequest: { kind: "image", model: "m", prompt: "x", options: {} } },
        { provider: "reapi", jobId: "canc1", draftId: "canc1", model: "m", kind: "image", state: "cancelled", createdAt: 1, finishedAt: 2, retryRequest: { kind: "image", model: "m", prompt: "x", options: {} } },
        { provider: "reapi", jobId: "bare1", model: "m", kind: "image", state: "failed", createdAt: 1, finishedAt: 2 },
      ],
      poll: () => ({ status: "processing" }),
    });
    for (const id of ["send1", "done1", "canc1", "bare1"]) {
      assert.strictEqual(seeded.watcher.retry("reapi", id), null, id);
      assert.strictEqual(seeded.watcher.canRetry(seeded.stored().find((j) => j.jobId === id)), false, id);
    }
    assert.strictEqual(seeded.stored().length, 4, "no draft was created by a refused retry");
  });

  await test("retry: a timed-out tracked job keeps its snapshot for a new draft", async () => {
    const h = harness({ poll: () => ({ status: "processing" }) });
    h.watcher.track({ provider: "reapi", jobId: "slow1", kind: "image", model: "m1", prompt: "a slow cat", options: { size: "512x512" } });
    await h.settle();
    assert.strictEqual(h.stored()[0].state, "timeout");
    assert.deepStrictEqual(h.stored()[0].retryRequest, { kind: "image", model: "m1", prompt: "a slow cat", options: { size: "512x512" } });
    const fresh = h.watcher.retry("reapi", "slow1");
    assert.ok(fresh);
    assert.strictEqual(fresh.state, "approval");
    assert.strictEqual(fresh.retryOf, "slow1");
  });

  await test("recheck: a timed-out job that completed settles completed, saves files and notifies; keeps snapshot for repeat", async () => {
    const h = harness({
      initial: [{ provider: "reapi", jobId: "late1", model: "m1", kind: "image", state: "timeout", createdAt: 1, finishedAt: 2, error: "still not finished", retryRequest: { kind: "image", model: "m1", prompt: "x", options: {} } }],
      poll: () => ({ status: "completed", artifacts: [CDN], credits: 12 }),
    });
    const out = await h.watcher.recheck("reapi", "late1");
    assert.strictEqual(out.state, "completed");
    assert.deepStrictEqual(h.state.polls, ["late1"], "exactly one GET");
    assert.deepStrictEqual(h.state.finished, ["late1"]);
    assert.deepStrictEqual(h.state.notified, ["completed"]);
    const stored = h.stored()[0];
    assert.strictEqual(stored.credits, 12);
    assert.deepStrictEqual(stored.retryRequest, { kind: "image", model: "m1", prompt: "x", options: {} }, "a completed job keeps its snapshot for repeat");
    assert.strictEqual(typeof stored.recheckedAt, "number");
    assert.strictEqual(h.watcher.retry("reapi", "late1"), null, "completed is not retryable");
    const again = await h.watcher.recheck("reapi", "late1");
    assert.strictEqual(again, null, "completed is not recheckable");
    assert.strictEqual(h.state.polls.length, 1);
  });

  await test("recheck: still running leaves the state untouched, a poll error is stored not thrown, and concurrency is refused", async () => {
    const stopped = harness({
      initial: [{ provider: "reapi", jobId: "stop1", model: "m1", kind: "image", state: "stopped", createdAt: 1, finishedAt: 2, watchStopped: true, providerCancel: "not-requested", retryRequest: { kind: "image", model: "m1", prompt: "x", options: {} } }],
      poll: () => ({ status: "processing" }),
    });
    const out = await stopped.watcher.recheck("reapi", "stop1");
    assert.strictEqual(out.state, "stopped", "still running at the provider: the local stop stands");
    assert.strictEqual(out.lastStatus, "processing");
    assert.strictEqual(typeof out.recheckedAt, "number");
    assert.deepStrictEqual(stopped.state.finished, []);
    assert.deepStrictEqual(stopped.state.notified, []);
    const broken = harness({
      initial: [{ provider: "reapi", jobId: "err1", model: "m1", kind: "image", state: "error", createdAt: 1, finishedAt: 2, retryRequest: { kind: "image", model: "m1", prompt: "x", options: {} } }],
      poll: () => { throw new Error("no answer from reapi: timeout"); },
    });
    const failedLook = await broken.watcher.recheck("reapi", "err1");
    assert.strictEqual(failedLook.state, "error");
    assert.ok(/timeout/.test(failedLook.recheckError), failedLook.recheckError);
    let release;
    const slow = harness({
      initial: [{ provider: "reapi", jobId: "slow1", model: "m1", kind: "image", state: "timeout", createdAt: 1, finishedAt: 2, retryRequest: { kind: "image", model: "m1", prompt: "x", options: {} } }],
      poll: () => new Promise((resolve) => { release = () => resolve({ status: "processing" }); }),
    });
    const first = slow.watcher.recheck("reapi", "slow1");
    const second = await slow.watcher.recheck("reapi", "slow1");
    assert.strictEqual(second, null, "a second concurrent recheck is refused");
    release();
    assert.strictEqual((await first).state, "timeout");
    assert.strictEqual(slow.state.polls.length, 1);
  });

  await test("recheck: refused outside timeout/error/stopped, and refused for a draft id that never became a provider job", async () => {
    const h = harness({
      initial: [
        { provider: "reapi", jobId: "watch1", model: "m", kind: "image", state: "watching", createdAt: 1 },
        { provider: "reapi", jobId: "appr1", draftId: "appr1", model: "m", kind: "image", state: "approval", createdAt: 1, request: { kind: "image", model: "m", prompt: "x", options: {} } },
        { provider: "reapi", jobId: "fail1", model: "m", kind: "image", state: "failed", createdAt: 1, finishedAt: 2 },
        { provider: "reapi", jobId: "sendfail", draftId: "sendfail", model: "m", kind: "image", state: "failed", createdAt: 1, finishedAt: 2, retryRequest: { kind: "image", model: "m", prompt: "x", options: {} } },
        { provider: "reapi", jobId: "canc1", draftId: "canc1", model: "m", kind: "image", state: "cancelled", createdAt: 1, finishedAt: 2 },
      ],
      poll: () => ({ status: "completed", artifacts: [] }),
    });
    for (const id of ["watch1", "appr1", "fail1", "sendfail", "canc1", "missing"]) {
      assert.strictEqual(await h.watcher.recheck("reapi", id), null, id);
    }
    assert.deepStrictEqual(h.state.polls, [], "a refused recheck spends no GET");
    assert.strictEqual(h.watcher.canRecheck(h.stored().find((j) => j.jobId === "canc1")), false);
  });

  await test("toggleFavorite: flips and persists in the store, finds by draftId, and favorites survive the trim", async () => {
    const initial = [];
    for (let i = 0; i < CAP + 1; i++) {
      initial.push({ provider: "reapi", jobId: "old" + i, kind: "image", model: "m", state: "completed", createdAt: i, finishedAt: i + 1 });
    }
    const h = harness({ initial: initial, poll: () => ({ status: "processing" }) });
    assert.strictEqual(h.watcher.isFavorite("reapi", "old0"), false);
    const marked = h.watcher.toggleFavorite("reapi", "old0");
    assert.strictEqual(marked.favorite, true);
    assert.strictEqual(h.stored().find((j) => j.jobId === "old0").favorite, true, "the flag is in the store, not only in memory");
    assert.strictEqual(h.watcher.isFavorite("reapi", "old0"), true);
    const unmarked = h.watcher.toggleFavorite("reapi", "old0");
    assert.strictEqual(unmarked.favorite, false);
    h.watcher.toggleFavorite("reapi", "old0");
    assert.strictEqual(h.watcher.toggleFavorite("reapi", "missing"), null);
    // A new draft pushes the list past the cap; the favorite oldest entry is kept, the next finished go.
    h.watcher.draft({ provider: "reapi", kind: "image", model: "m", prompt: "new", options: {} });
    const ids = h.stored().map((j) => j.jobId);
    assert.ok(ids.includes("old0"), "a favorite is never trimmed away");
    assert.strictEqual(ids.length, CAP);
    assert.strictEqual(h.watcher.isFavorite("reapi", "old0"), true, "still favorite after the trim");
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

  await test("no host task + approval on: generate refuses and sends nothing, confirmSpend is not user approval", async () => {
    const saved = global.task;
    delete global.task;
    try {
      const h = host({ approval: "on", pollAnswer: () => ({ ok: true, status: 200, text: completed }) });
      await assert.rejects(
        () =>
          h.tools.nyx_media_generate.call({
            provider: "reapi", kind: "image", model: "gpt-image-2.6-flare", prompt: "x", confirmSpend: true,
          }),
        /nothing was sent/,
      );
      assert.strictEqual(h.http.calls.filter((c) => c.method === "POST").length, 0, "no POST left the plugin");
    } finally {
      global.task = saved;
    }
  });

  await test("pathKey: UNC keeps its double slash and Windows paths are case-insensitive", () => {
    assert.strictEqual(watch.pathKey("\\\\SRV\\Share\\A.png"), "//srv/share/a.png");
    assert.strictEqual(watch.pathKey("\\\\SRV\\Share\\A.png"), watch.pathKey("//srv/share/a.png"));
    assert.strictEqual(watch.pathKey("C://Out//A.png"), watch.pathKey("c:/out/a.png"));
    assert.strictEqual(watch.pathKey("C:"), watch.pathKey("c:"));
    assert.strictEqual(watch.pathKey("/srv/share/A.png"), "/srv/share/A.png", "POSIX keeps its case");
  });

  Date.now = realNow;
  delete global.task;
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();
