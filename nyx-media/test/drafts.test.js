"use strict";

// lib/watch.js drafts: a generation can be stored waiting for the user's approval click (state "approval",
// with its full request attached) instead of sending its billable POST right away. Approving it sends the POST
// exactly once and turns the same entry into a watched job, cancelling it sends nothing, and an entry left
// "sending" by a closed app is failed on resume instead of being sent again. Time is simulated, as in
// watch.test.js: no network call and no real wait.

const assert = require("assert");
const watch = require("../lib/watch");
// The limit the tests work with: the real one takes thousands of jobs.
const CAP = 60;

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
    advance: (ms) => {
      clock += ms;
    },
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
      return opts.poll ? opts.poll(state.polls.length, job) : { status: "completed", artifacts: [] };
    },
    finish: async (job, outcome) => {
      state.finished.push(job.jobId);
      return opts.finish ? opts.finish(job, outcome) : { folder: "D:\\out", files: ["D:\\out\\a.png"] };
    },
    notify: (job) => {
      state.notified.push(job.state);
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
  console.log("drafts: lib/watch.js approval drafts\n");

  await test("draft: a valid draft is stored in approval with the full request and a short prompt copy", () => {
    const h = harness({});
    const longPrompt = "x".repeat(300);
    const job = h.watcher.draft({
      provider: "reapi",
      kind: "image",
      model: "m1",
      prompt: longPrompt,
      options: { size: "1024x1024" },
      sessionId: "ses_1",
    });
    assert.ok(/^draft-[a-z0-9]+-[a-z0-9]{4}$/.test(job.draftId), job.draftId);
    assert.ok(/^[A-Za-z0-9._-]{1,200}$/.test(job.draftId), job.draftId);
    assert.strictEqual(job.jobId, job.draftId);
    assert.strictEqual(job.provider, "reapi");
    assert.strictEqual(job.model, "m1");
    assert.strictEqual(job.kind, "image");
    assert.strictEqual(job.state, "approval");
    assert.strictEqual(job.createdAt, 1000000);
    assert.strictEqual(job.prompt.length, watch.PROMPT_MAX);
    assert.strictEqual(job.prompt, longPrompt.slice(0, watch.PROMPT_MAX));
    assert.deepStrictEqual(job.request, { kind: "image", model: "m1", prompt: longPrompt, options: { size: "1024x1024" } });
    assert.strictEqual(job.sessionId, "ses_1");
    assert.strictEqual(job.aspect, 1);
    assert.strictEqual(h.stored().length, 1);
    assert.strictEqual(h.stored()[0].state, "approval");
    assert.strictEqual(h.watcher.watchingCount(), 0, "a draft is not being watched yet");
    const bare = h.watcher.draft({ provider: "reapi", kind: "music", model: "m2", prompt: "a song" });
    assert.deepStrictEqual(bare.request.options, {}, "options default to an empty object");
    assert.strictEqual(bare.aspect, undefined);
    assert.strictEqual(bare.sessionId, undefined);
    assert.strictEqual(h.stored().length, 2);
  });

  await test("draft: an empty provider, model or prompt, or an unknown kind, is refused and nothing is stored", () => {
    const h = harness({});
    assert.throws(() => h.watcher.draft(), /provider/);
    assert.throws(() => h.watcher.draft(null), /provider/);
    assert.throws(() => h.watcher.draft({ provider: "", kind: "image", model: "m", prompt: "x" }), /provider/);
    assert.throws(() => h.watcher.draft({ provider: "   ", kind: "image", model: "m", prompt: "x" }), /provider/);
    assert.throws(() => h.watcher.draft({ provider: "reapi", kind: "image", model: "", prompt: "x" }), /model/);
    assert.throws(() => h.watcher.draft({ provider: "reapi", kind: "image", prompt: "x" }), /model/);
    assert.throws(() => h.watcher.draft({ provider: "reapi", kind: "image", model: "m", prompt: "" }), /prompt/);
    assert.throws(() => h.watcher.draft({ provider: "reapi", kind: "image", model: "m", prompt: "   " }), /prompt/);
    assert.throws(() => h.watcher.draft({ provider: "reapi", kind: "audio", model: "m", prompt: "x" }), /kind/);
    assert.throws(() => h.watcher.draft({ provider: "reapi", model: "m", prompt: "x" }), /kind/);
    assert.strictEqual(h.stored().length, 0);
  });

  await test("approve: sends the stored request once and the same entry becomes the watched job", async () => {
    const h = harness({ poll: () => ({ status: "completed", artifacts: [] }) });
    const draftJob = h.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    let calls = 0;
    let seenRequest = null;
    const approved = await h.watcher.approve("reapi", draftJob.draftId, async (request) => {
      calls += 1;
      seenRequest = request;
      h.state.advance(5000);
      return { jobId: "task_real", model: "m-real" };
    });
    assert.strictEqual(calls, 1);
    assert.deepStrictEqual(seenRequest, { kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    assert.strictEqual(approved.state, "watching");
    assert.strictEqual(approved.jobId, "task_real", "the jobId is now the provider's");
    assert.strictEqual(approved.draftId, draftJob.draftId, "the draftId is kept, so the chat card still finds it");
    assert.strictEqual(approved.model, "m-real", "the provider's model replaces the requested one");
    assert.strictEqual(approved.createdAt, 1005000, "the watch budget starts at approval");
    assert.strictEqual(approved.request, undefined);
    assert.strictEqual(h.stored()[0].state, "watching");
    assert.strictEqual(h.stored()[0].jobId, "task_real");
    assert.strictEqual(h.watcher.watchingCount(), 1);
    await h.settle();
    assert.deepStrictEqual(h.state.polls, ["task_real"], "the watch loop polls the real job");
    assert.strictEqual(h.stored()[0].state, "completed");
    assert.strictEqual(h.stored()[0].draftId, draftJob.draftId);
  });

  await test("approve: a second click, at once or later, returns null and send is never called again", async () => {
    const h = harness({ poll: () => ({ status: "completed", artifacts: [] }) });
    const draftJob = h.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "a cat" });
    let calls = 0;
    const send = async () => {
      calls += 1;
      await Promise.resolve();
      return { jobId: "task_once" };
    };
    const firstPromise = h.watcher.approve("reapi", draftJob.draftId, send);
    const secondPromise = h.watcher.approve("reapi", draftJob.draftId, send);
    const second = await secondPromise;
    const first = await firstPromise;
    assert.strictEqual(second, null, "the click that raced the first one finds the entry already sending");
    assert.strictEqual(first.state, "watching");
    assert.strictEqual(first.jobId, "task_once");
    assert.strictEqual(first.model, "m1", "without a model from the provider, the requested one stays");
    assert.strictEqual(calls, 1);
    await h.settle();
    const again = await h.watcher.approve("reapi", draftJob.draftId, send);
    assert.strictEqual(again, null, "once approved, the draftId no longer approves anything");
    const missing = await h.watcher.approve("reapi", "draft-nope-0000", send);
    assert.strictEqual(missing, null);
    assert.strictEqual(calls, 1);
  });

  await test("approve: a send that throws fails the entry with its message and drops the request", async () => {
    const h = harness({});
    const draftJob = h.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "a cat" });
    const failedJob = await h.watcher.approve("reapi", draftJob.draftId, async () => {
      throw new Error("the balance declined");
    });
    assert.strictEqual(failedJob.state, "failed");
    assert.strictEqual(failedJob.error, "the balance declined");
    assert.strictEqual(typeof failedJob.finishedAt, "number");
    assert.strictEqual(failedJob.request, undefined);
    const stored = h.stored()[0];
    assert.strictEqual(stored.state, "failed");
    assert.strictEqual(stored.error, "the balance declined");
    assert.strictEqual(stored.request, undefined);
    assert.strictEqual(h.watcher.watchingCount(), 0);
    let calls = 0;
    const retry = await h.watcher.approve("reapi", draftJob.draftId, async () => {
      calls += 1;
      return { jobId: "task_retry" };
    });
    assert.strictEqual(retry, null, "a failed draft cannot be approved again");
    assert.strictEqual(calls, 0);
    assert.strictEqual(h.watcher.cancel("reapi", draftJob.draftId), false, "nor cancelled once failed");
    await h.settle();
    assert.deepStrictEqual(h.state.polls, [], "nothing was ever watched");
  });

  await test("approve: an unusable jobId from the provider fails the entry instead of watching it", async () => {
    const h = harness({});
    const draftJob = h.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "a cat" });
    const failedJob = await h.watcher.approve("reapi", draftJob.draftId, async () => ({ jobId: "../evil" }));
    assert.strictEqual(failedJob.state, "unknown", "an unusable answer does not prove nothing was charged");
    assert.ok(/invalid jobId/.test(failedJob.error), failedJob.error);
    assert.strictEqual(failedJob.request, undefined);
    assert.strictEqual(h.stored()[0].jobId, draftJob.draftId, "the draft id stays until a real jobId replaces it");
    assert.strictEqual(h.watcher.retry("reapi", draftJob.draftId), null, "retrying an unknown outcome needs confirmation");
    assert.ok(h.watcher.retry("reapi", draftJob.draftId, { confirmed: true }));
    await h.settle();
    assert.strictEqual(h.watcher.watchingCount(), 0);
  });

  await test("cancel: a waiting draft is cancelled with nothing sent, and only from approval", async () => {
    const h = harness({});
    const draftJob = h.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "a cat" });
    assert.strictEqual(h.watcher.cancel("reapi", draftJob.draftId), true);
    const stored = h.stored()[0];
    assert.strictEqual(stored.state, "cancelled");
    assert.strictEqual(typeof stored.finishedAt, "number");
    assert.strictEqual(stored.request, undefined);
    assert.strictEqual(h.watcher.cancel("reapi", draftJob.draftId), false, "already cancelled");
    assert.strictEqual(h.watcher.cancel("reapi", "draft-nope-0000"), false, "unknown draft");
    assert.strictEqual(h.watcher.cancel("cometapi", draftJob.draftId), false, "wrong provider");
    let calls = 0;
    const approved = await h.watcher.approve("reapi", draftJob.draftId, async () => {
      calls += 1;
      return { jobId: "task_never" };
    });
    assert.strictEqual(approved, null, "a cancelled draft can no longer be approved");
    assert.strictEqual(calls, 0, "nothing was sent or charged");
    assert.strictEqual(h.watcher.watchingCount(), 0);
  });

  await test("findCard: finds the entry by draftId before and after approval, and by the real jobId", async () => {
    const h = harness({ poll: () => ({ status: "completed", artifacts: [] }) });
    const draftJob = h.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "a cat" });
    const before = h.watcher.findCard("reapi", draftJob.draftId);
    assert.strictEqual(before.jobId, draftJob.draftId);
    assert.strictEqual(before.state, "approval");
    assert.strictEqual(h.watcher.findCard("cometapi", draftJob.draftId), null, "the provider must match");
    assert.strictEqual(h.watcher.findCard("reapi", "draft-nope-0000"), null, "an unknown id finds nothing");
    await h.watcher.approve("reapi", draftJob.draftId, async () => ({ jobId: "task_card" }));
    const byDraft = h.watcher.findCard("reapi", draftJob.draftId);
    assert.strictEqual(byDraft.jobId, "task_card");
    assert.strictEqual(byDraft.draftId, draftJob.draftId);
    const byJob = h.watcher.findCard("reapi", "task_card");
    assert.strictEqual(byJob.draftId, draftJob.draftId, "both ids point at the same entry");
    await h.settle();
    assert.strictEqual(h.watcher.findCard("reapi", draftJob.draftId).state, "completed");
  });

  await test("trim: a draft waiting for approval (or sending) is never dropped by the history limit", () => {
    const saved = [
      {
        provider: "reapi",
        jobId: "draft-keep",
        draftId: "draft-keep",
        model: "m",
        kind: "image",
        state: "approval",
        createdAt: 1,
        prompt: "keep me",
        request: { kind: "image", model: "m", prompt: "keep me", options: {} },
      },
      {
        provider: "reapi",
        jobId: "draft-sending",
        draftId: "draft-sending",
        model: "m",
        kind: "image",
        state: "sending",
        createdAt: 1,
        prompt: "sending me",
        request: { kind: "image", model: "m", prompt: "sending me", options: {} },
      },
    ];
    for (let i = 0; i < CAP; i++) {
      saved.push({ provider: "reapi", jobId: "done" + i, state: "completed", createdAt: 1 });
    }
    // 52 jobs are stored; the new draft makes 53, trimmed back to HISTORY_MAX.
    const h = harness({ initial: saved });
    h.watcher.draft({ provider: "reapi", kind: "image", model: "m", prompt: "new" });
    const ids = h.stored().map((job) => job.jobId);
    assert.ok(ids.includes("draft-keep"), "the draft waiting for approval is kept");
    assert.ok(ids.includes("draft-sending"), "the draft being sent is kept");
    assert.ok(!ids.includes("done0") && !ids.includes("done1") && !ids.includes("done2"), "the oldest finished jobs go first");
    assert.ok(ids.includes("done3"));
    assert.strictEqual(ids.length, CAP);
  });

  await test("clearFinished and remove: finished jobs go, drafts in approval or sending stay", () => {
    const h = harness({
      initial: [
        { provider: "reapi", jobId: "draft-appr", draftId: "draft-appr", model: "m", kind: "image", state: "approval", createdAt: 1, request: { kind: "image", model: "m", prompt: "x", options: {} } },
        { provider: "reapi", jobId: "draft-send", draftId: "draft-send", model: "m", kind: "image", state: "sending", createdAt: 1, request: { kind: "image", model: "m", prompt: "x", options: {} } },
        { provider: "reapi", jobId: "watch-1", model: "m", kind: "image", state: "watching", createdAt: 1 },
        { provider: "reapi", jobId: "draft-canc", draftId: "draft-canc", model: "m", kind: "image", state: "cancelled", createdAt: 1, finishedAt: 2 },
        { provider: "reapi", jobId: "done-1", state: "completed", createdAt: 1, finishedAt: 2 },
        { provider: "reapi", jobId: "bad-1", state: "failed", createdAt: 1, finishedAt: 2 },
      ],
    });
    assert.strictEqual(h.watcher.watchingCount(), 1, "only watching counts, not approval or sending");
    assert.strictEqual(h.watcher.remove("reapi", "draft-appr"), false);
    assert.strictEqual(h.watcher.remove("reapi", "draft-send"), false);
    assert.strictEqual(h.watcher.remove("reapi", "watch-1"), false);
    assert.strictEqual(h.watcher.remove("reapi", "missing"), false);
    assert.strictEqual(h.watcher.remove("reapi", "draft-canc"), true, "a cancelled draft is finished and removable");
    const removed = h.watcher.clearFinished();
    assert.strictEqual(removed, 2, "the completed and failed jobs go; the draft and the cancelled one already went");
    assert.deepStrictEqual(h.stored().map((job) => job.state), ["approval", "sending", "watching"]);
  });

  await test("resume: an entry left sending is failed without sending, approval is left alone, watching resumes", async () => {
    const h = harness({
      initial: [
        {
          provider: "reapi",
          jobId: "draft-send",
          draftId: "draft-send",
          model: "m",
          kind: "image",
          state: "sending",
          createdAt: 1,
          prompt: "maybe sent",
          request: { kind: "image", model: "m", prompt: "maybe sent", options: {} },
        },
        {
          provider: "reapi",
          jobId: "draft-wait",
          draftId: "draft-wait",
          model: "m",
          kind: "image",
          state: "approval",
          createdAt: 1,
          prompt: "still waiting",
          request: { kind: "image", model: "m", prompt: "still waiting", options: {} },
        },
        { provider: "reapi", jobId: "still", model: "m", kind: "image", state: "watching", createdAt: 1000000 },
      ],
      poll: () => ({ status: "completed", artifacts: [] }),
    });
    h.watcher.resume();
    await h.settle();
    const sending = h.stored().find((job) => job.jobId === "draft-send");
    assert.strictEqual(sending.state, "unknown", "an interrupted send may have been charged, so it is not a plain failure");
    assert.strictEqual(
      sending.error,
      "the app or its window closed while this job was being sent; check the provider's dashboard or balance before generating it again",
    );
    assert.strictEqual(typeof sending.finishedAt, "number");
    assert.strictEqual(sending.request, undefined, "the interrupted request is dropped, never sent again");
    const waiting = h.stored().find((job) => job.jobId === "draft-wait");
    assert.strictEqual(waiting.state, "approval", "a draft still waiting for the click stays waiting");
    assert.deepStrictEqual(waiting.request, { kind: "image", model: "m", prompt: "still waiting", options: {} });
    assert.deepStrictEqual(h.state.polls, ["still"], "only the watching job was resumed");
    assert.strictEqual(h.stored().find((job) => job.jobId === "still").state, "completed");
  });

  await test("retry snapshot: a failed send keeps a sanitised snapshot, and retry drafts a NEW approval that spends nothing by itself", async () => {
    const h = harness({});
    const draftJob = h.watcher.draft({
      provider: "reapi", kind: "image", model: "m1", prompt: "a cat",
      options: { size: "1024x1024", apiKey: "TEST-SECRET-123" }, sessionId: "ses_9",
    });
    const failedJob = await h.watcher.approve("reapi", draftJob.draftId, async () => {
      throw new Error("the balance declined");
    });
    assert.strictEqual(failedJob.state, "failed");
    assert.strictEqual(failedJob.request, undefined, "the full request is still dropped");
    assert.deepStrictEqual(failedJob.retryRequest, { kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    assert.ok(!JSON.stringify(h.stored()).includes("TEST-SECRET-123"), "the secret left with the request");
    assert.strictEqual(h.watcher.canRetry(failedJob), true);
    const fresh = h.watcher.retry("reapi", draftJob.draftId);
    assert.ok(fresh);
    assert.strictEqual(fresh.state, "approval");
    assert.notStrictEqual(fresh.draftId, draftJob.draftId);
    assert.strictEqual(fresh.retryOf, draftJob.draftId);
    assert.strictEqual(fresh.sessionId, "ses_9");
    assert.deepStrictEqual(fresh.request, { kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    assert.strictEqual(h.stored().find((j) => j.draftId === draftJob.draftId).state, "failed", "the failed entry is untouched");
    let sends = 0;
    const approved = await h.watcher.approve("reapi", fresh.draftId, async () => { sends += 1; return { jobId: "task_again" }; });
    assert.strictEqual(sends, 1, "retry sent nothing; only approving the new draft sends");
    assert.strictEqual(approved.jobId, "task_again");
    await h.settle();
  });

  await test("retry snapshot: an approved draft whose watched job then fails keeps the snapshot, findable by draftId or jobId", async () => {
    const h = harness({ poll: () => ({ status: "failed", note: "blocked" }) });
    const draftJob = h.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    await h.watcher.approve("reapi", draftJob.draftId, async () => ({ jobId: "task_willfail" }));
    await h.settle();
    const failedJob = h.stored()[0];
    assert.strictEqual(failedJob.state, "failed");
    assert.strictEqual(failedJob.request, undefined);
    assert.deepStrictEqual(failedJob.retryRequest, { kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    const byDraft = h.watcher.retry("reapi", draftJob.draftId);
    assert.ok(byDraft);
    assert.strictEqual(byDraft.retryOf, "task_willfail");
    const byJob = h.watcher.retry("reapi", "task_willfail");
    assert.ok(byJob);
    assert.notStrictEqual(byJob.draftId, byDraft.draftId, "each retry is its own new draft, and none of them sent anything");
    assert.strictEqual(h.state.polls.length, 1, "the retries made no provider call");
  });

  await test("retry snapshot: an entry left sending at shutdown keeps a sanitised snapshot for a new draft (resume still sends nothing)", async () => {
    const h = harness({
      initial: [{
        provider: "reapi", jobId: "draft-send", draftId: "draft-send", model: "m", kind: "image", state: "sending", createdAt: 1,
        prompt: "maybe sent", request: { kind: "image", model: "m", prompt: "maybe sent", options: { size: "512x512", token: "TEST-SECRET-123" } },
      }],
      poll: () => ({ status: "completed", artifacts: [] }),
    });
    h.watcher.resume();
    await h.settle();
    const failedJob = h.stored()[0];
    assert.strictEqual(failedJob.state, "unknown");
    assert.strictEqual(failedJob.request, undefined);
    assert.deepStrictEqual(failedJob.retryRequest, { kind: "image", model: "m", prompt: "maybe sent", options: { size: "512x512" } });
    assert.ok(!JSON.stringify(h.stored()).includes("TEST-SECRET-123"));
    assert.strictEqual(h.watcher.retry("reapi", "draft-send"), null, "no retry of an interrupted send without confirmation");
    const fresh = h.watcher.retry("reapi", "draft-send", { confirmed: true });
    assert.ok(fresh);
    assert.strictEqual(fresh.state, "approval", "a fresh draft, never an automatic resend of the interrupted POST");
    assert.deepStrictEqual(h.state.polls, []);
  });

  await test("cancel is not retry: a cancelled draft drops its snapshot and cannot be retried or stopped", async () => {
    const h = harness({});
    const draftJob = h.watcher.draft({ provider: "reapi", kind: "image", model: "m1", prompt: "a cat", options: { size: "1024x1024" } });
    assert.strictEqual(h.watcher.cancel("reapi", draftJob.draftId), true);
    const stored = h.stored()[0];
    assert.strictEqual(stored.state, "cancelled");
    assert.strictEqual(stored.request, undefined);
    assert.strictEqual(stored.retryRequest, undefined, "a deliberate pre-spend decline keeps no snapshot");
    assert.strictEqual(h.watcher.canRetry(stored), false);
    assert.strictEqual(h.watcher.retry("reapi", draftJob.draftId), null);
    assert.strictEqual(h.watcher.stopWatching("reapi", draftJob.draftId), false, "stopWatching is for watched jobs, not drafts");
    assert.strictEqual(h.stored().length, 1, "no new draft was created");
  });

  await test("draft + retry: a preset id is stored for the approval card, and retry takes validated override options", () => {
    const h = harness({});
    const job = h.watcher.draft({
      provider: "reapi", kind: "image", model: "gpt-image-2.6", prompt: "a cat",
      options: { size: "2048x1152", image_urls: ["https://cdn.example.com/cat.png"] }, preset: "wallpaper",
    });
    assert.strictEqual(job.preset, "wallpaper");
    assert.strictEqual(h.stored()[0].preset, "wallpaper", "the preset persists with the draft");
    assert.strictEqual(h.stored()[0].request.options.preset, undefined, "the preset id is not smuggled into the request options");
    const failed = h.watcher.draft({ provider: "reapi", kind: "image", model: "gpt-image-2.6", prompt: "a cat", options: { size: "1024x1024" } });
    h.watcher.cancel("reapi", failed.draftId);
    const source = harness({
      initial: [{ provider: "reapi", jobId: "fail1", kind: "image", model: "gpt-image-2.6", state: "failed", createdAt: 1, finishedAt: 2, prompt: "a cat", retryRequest: { kind: "image", model: "gpt-image-2.6", prompt: "a cat", options: { size: "1024x1024" } } }],
    });
    const fresh = source.watcher.retry("reapi", "fail1", { options: { size: "2160x3840" }, preset: "mobile" });
    assert.ok(fresh);
    assert.strictEqual(fresh.state, "approval");
    assert.strictEqual(fresh.preset, "mobile");
    assert.deepStrictEqual(fresh.request.options, { size: "2160x3840" }, "the override options replace the snapshot ones");
    assert.strictEqual(source.watcher.retry("reapi", "fail1", { options: "nope", preset: 3 }).request.options.size, "1024x1024", "a malformed override falls back to the snapshot");
    const dirty = source.watcher.retry("reapi", "fail1", {
      options: { size: "1024x1024", apiKey: "TEST-SECRET-123", note: "Bearer abc.def" },
    });
    assert.ok(dirty, "an override retry still drafts");
    assert.strictEqual(dirty.request.options.apiKey, undefined, "retry overrides are sanitised too");
    assert.ok(!JSON.stringify(dirty.request).includes("TEST-SECRET-123"), "no secret from an override reaches the draft");
    assert.ok(!JSON.stringify(dirty.request).includes("Bearer"), "no Bearer string from an override reaches the draft");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();
