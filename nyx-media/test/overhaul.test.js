"use strict";

// Regression checks for the 2026-12-22 overhaul: http failure shapes, bytes bodies, unknown billing outcomes,
// CometAPI Kling/Flux and Google Omni shapes, download secrets, and watcher save retries and claims.
// No network, no real key, no paid call. TEST-SECRET-123 is a placeholder.

const assert = require("assert");
const http = require("../lib/http");
const generate = require("../lib/generate");
const watch = require("../lib/watch");
const download = require("../lib/download");
const providers = require("../lib/providers");

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (err) {
    failed += 1;
    console.log("FAIL " + name + "\n     " + String(err && err.stack ? err.stack : err).split("\n").join("\n     "));
  }
}

(async () => {
  console.log("overhaul: http, generation, providers, download and watch regressions\n");

  await test("http: status 0 with error is a failure, bytes decode as UTF-8, largeBody asks for bytes", async () => {
    const calls = [];
    const host = {
      FetchAsync: async (call) => {
        calls.push(call);
        if (call.url.endsWith("/fail")) {
          return { ok: false, status: 0, error: "timed out after 120 s", text: "" };
        }
        if (call.url.endsWith("/cut")) {
          return { ok: false, status: 200, error: "the body was cut", text: "" };
        }
        return { ok: true, status: 200, bytes: Buffer.from(JSON.stringify({ say: "ni\u00f1o \ud83d\ude00" }), "utf8") };
      },
    };
    const failedAnswer = await http.request({ method: "POST", url: "https://api.example/fail", secret: "S" }, host);
    assert.strictEqual(failedAnswer.status, 0);
    assert.ok(/timed out/.test(failedAnswer.error), failedAnswer.error);
    const bytes = await http.request({ method: "POST", url: "https://api.example/bytes", largeBody: true }, host);
    assert.strictEqual(calls[1].responseType, "bytes");
    assert.deepStrictEqual(bytes.json, { say: "ni\u00f1o \ud83d\ude00" });
    const cut = await http.request({ method: "GET", url: "https://api.example/cut", largeBody: true }, host);
    assert.ok(/body was cut/.test(cut.error), cut.error);
  });

  const base = { provider: "reapi", kind: "image", model: "gpt-image-2.6-flare", prompt: "a fox", confirmSpend: true };

  await test("generate: an unanswered, 5xx or id-less create is unknown and is never retried", async () => {
    for (const [label, answer, unknown] of [
      ["no answer", { ok: false, status: 0, error: "no answer within 120000 ms", text: "" }, true],
      ["HTTP 503", { ok: false, status: 503, text: '{"error":"down"}' }, true],
      ["HTTP 400", { ok: false, status: 400, text: '{"error":"bad prompt"}' }, false],
      ["HTTP 200 without id", { ok: true, status: 200, text: '{"status":"queued"}' }, true],
    ]) {
      let posts = 0;
      let lastCall = null;
      const host = {
        FetchAsync: async (call) => {
          posts += 1;
          lastCall = call;
          return answer;
        },
      };
      let caught = null;
      try {
        await generate.createJob(base, "TEST-SECRET-123", { http: host, timeoutMs: 120000 });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, label + " must fail");
      assert.strictEqual(posts, 1, label + ": exactly one POST");
      assert.strictEqual(lastCall.timeout, 120, label + ": the create gets 120 s");
      assert.strictEqual(Boolean(caught.unknownOutcome), unknown, label + ": " + caught.message);
      if (unknown) {
        assert.ok(/may still have created|may exist and be charged/.test(caught.message), caught.message);
        if (label !== "HTTP 200 without id") {
          assert.ok(/nothing was retried/.test(caught.message), caught.message);
        }
      }
      assert.ok(!caught.message.includes("TEST-SECRET-123"), "the key never appears in an error");
    }
    const okHost = { FetchAsync: async () => ({ ok: true, status: 200, text: '{"task_id":"task_1","status":"queued"}' }) };
    const created = await generate.createJob(base, "TEST-SECRET-123", { http: okHost });
    assert.strictEqual(created.jobId, "task_1");
    assert.strictEqual(created.status, "queued");
  });

  const syncBase = { provider: "openai", kind: "image", model: "gpt-image-2.6-flare", prompt: "a fox", confirmSpend: true };

  await test("generate: sync bodies travel as bytes and unreadable bodies are unknown", async () => {
    const seen = [];
    const okHost = {
      FetchAsync: async (call) => {
        seen.push(call);
        return { ok: true, status: 200, bytes: Buffer.from(JSON.stringify({ data: [{ b64_json: "QUJD" }] }), "utf8") };
      },
    };
    const out = await generate.runSyncJob(syncBase, "TEST-SECRET-123", { http: okHost });
    assert.strictEqual(seen[0].responseType, "bytes");
    assert.strictEqual(seen[0].timeout, 60);
    assert.deepStrictEqual(out.b64Images, ["QUJD"]);
    assert.strictEqual(out.ext, "png");
    for (const [label, answer, unknown] of [
      ["unparseable", { ok: true, status: 200, bytes: Buffer.from("{cut", "utf8") }, true],
      ["HTTP 502", { ok: false, status: 502, text: "bad gateway" }, true],
      ["HTTP 400", { ok: false, status: 400, text: '{"error":"no"}' }, false],
    ]) {
      const host = { FetchAsync: async () => answer };
      let caught = null;
      try {
        await generate.runSyncJob(syncBase, "TEST-SECRET-123", { http: host, timeoutMs: 300000 });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, label);
      assert.strictEqual(Boolean(caught.unknownOutcome), unknown, label + ": " + caught.message);
    }
  });

  await test("generate: Kling task_result, Flux sample and Google Omni steps are read", async () => {
    const ask = (answer) => {
      const html = { calls: [] };
      const host = {
        FetchAsync: async (call) => {
          html.calls.push(call);
          return answer;
        },
      };
      return { host, html };
    };
    let a = ask({ ok: true, status: 200, text: '{"code":0,"message":"SUCCEED","data":{"task_status":"succeed","task_result":{"videos":[{"url":"https://cdn.example/k.mp4"}]}}}' });
    let out = await generate.jobStatus({ provider: "cometapi", kind: "video", model: "kling-v2-1", jobId: "t1" }, "K", { http: a.host });
    assert.strictEqual(out.status, "completed");
    assert.deepStrictEqual(out.artifacts, ["https://cdn.example/k.mp4"]);
    assert.ok(a.html.calls[0].url.endsWith("/kling/v1/videos/text2video/t1"));

    a = ask({ ok: true, status: 200, text: '{"status":"Ready","result":{"sample":"https://cdn.example/f.png"}}' });
    out = await generate.jobStatus({ provider: "cometapi", kind: "image", model: "flux-1.1-pro", jobId: "t2" }, "K", { http: a.host });
    assert.strictEqual(out.status, "completed");
    assert.deepStrictEqual(out.artifacts, ["https://cdn.example/f.png"]);
    assert.ok(a.html.calls[0].url.includes("/flux/v1/get_result?id=t2"));

    a = ask({ ok: true, status: 200, text: '{"status":"Request Moderated"}' });
    out = await generate.jobStatus({ provider: "cometapi", kind: "image", model: "flux-1.1-pro", jobId: "t3" }, "K", { http: a.host });
    assert.strictEqual(out.status, "failed");

    a = ask({ ok: true, status: 200, text: '{"done":true,"response":{"generateVideoResponse":{"generatedSamples":[{"video":{"uri":"https://generativelanguage.googleapis.com/v1beta/files/f:download"}}]}}}' });
    out = await generate.jobStatus({ provider: "google", kind: "video", model: "veo-3.1-generate-preview", jobId: "op1" }, "K", { http: a.host });
    assert.strictEqual(a.html.calls[0].url, "https://generativelanguage.googleapis.com/v1beta/models/veo-3.1-generate-preview/operations/op1");
    assert.strictEqual(out.status, "completed");
    assert.deepStrictEqual(out.artifacts, ["https://generativelanguage.googleapis.com/v1beta/files/f:download"]);

    a = ask({ ok: true, status: 200, bytes: Buffer.from(JSON.stringify({ id: "inter_1", status: "completed", steps: [{ type: "user_input", content: [{ type: "image", data: "USER" }] }, { type: "model_output", content: [{ type: "video", mime_type: "video/mp4", data: "AAAA" }] }] }), "utf8") });
    out = await generate.jobStatus({ provider: "google", kind: "video", model: "gemini-omni-1.2-flash", jobId: "inter_1" }, "K", { http: a.host });
    assert.strictEqual(out.status, "completed");
    assert.deepStrictEqual(out.artifacts, []);
    assert.strictEqual(out.inline.length, 1);
    assert.strictEqual(out.inline[0].data, "AAAA");
    assert.strictEqual(out.inline[0].mimeType, "video/mp4");
  });

  await test("providers: UNC image paths are refused, drive and POSIX paths stay accepted", () => {
    assert.strictEqual(providers.isLocalImagePath("//server/share/a.png"), false);
    assert.strictEqual(providers.isLocalImagePath("\\\\server\\share\\a.png"), false);
    assert.strictEqual(providers.isLocalImagePath("C:\\media\\a.png"), true);
    assert.strictEqual(providers.isLocalImagePath("/home/me/a.png"), true);
  });

  await test("download: Google key and proxy travel on stdin, never to another host, and redirects drop the key", async () => {
    const runs = [];
    const proc = {
      RunAsync: async (spec) => {
        runs.push(spec);
        const url = spec.args[spec.args.length - 1];
        if (url.includes("redirect.example")) {
          return { ok: true, code: 0, stdout: "302 0 https://cdn.example.com/file.mp4", stderr: "", timedOut: false };
        }
        return { ok: true, code: 0, stdout: "200 100 ", stderr: "", timedOut: false };
      },
    };
    const googleUrl = "https://generativelanguage.googleapis.com/v1beta/files/f:download";
    const out = await download.downloadAll(
      { urls: [googleUrl], folder: "D:\\out", proxy: "", prefix: "p", budgetSec: 20, googleKey: "AIzaTESTKEY", defaultExt: ".mp4" },
      { process: proc },
    );
    assert.strictEqual(out.files[0].ok, true);
    assert.strictEqual(runs[0].args[0], "-q");
    assert.strictEqual(runs[0].args[runs[0].args.indexOf("--config") + 1], "-");
    assert.strictEqual(runs[0].stdin, 'header = "x-goog-api-key: AIzaTESTKEY"\n');
    assert.ok(!JSON.stringify(runs[0].args).includes("AIzaTESTKEY"), "the key is never in argv");
    assert.ok(runs[0].args.includes("D:\\out\\p.mp4"), "a Google :download URL gets the default .mp4 name");

    runs.length = 0;
    await download.downloadAll(
      { urls: ["https://cdn.example.com/a.png"], folder: "D:\\out", proxy: "", prefix: "q", budgetSec: 20, googleKey: "AIzaTESTKEY" },
      { process: proc },
    );
    assert.strictEqual(runs[0].stdin, undefined, "another host never receives the Google key");
    assert.ok(!runs[0].args.includes("--config"));
    assert.ok(!JSON.stringify(runs[0]).includes("AIzaTESTKEY"));

    runs.length = 0;
    const redirected = await download.downloadAll(
      { urls: [googleUrl], folder: "D:\\out", proxy: "", prefix: "r", budgetSec: 20, googleKey: "AIzaTESTKEY", defaultExt: ".mp4" },
      { process: { RunAsync: async (spec) => { runs.push(spec); const url = spec.args[spec.args.length - 1]; if (url.includes("generativelanguage")) { return { ok: true, code: 0, stdout: "302 0 https://cdn.example.com/file.mp4", stderr: "", timedOut: false }; } return { ok: true, code: 0, stdout: "200 500 video/mp4", stderr: "", timedOut: false }; } } },
    );
    assert.strictEqual(runs.length, 2);
    assert.strictEqual(runs[0].stdin, 'header = "x-goog-api-key: AIzaTESTKEY"\n');
    assert.strictEqual(runs[1].stdin, undefined, "the redirect target never receives the key");
    assert.ok(runs[1].args[runs[1].args.length - 1].includes("cdn.example.com/file.mp4"));
    assert.strictEqual(redirected.files[0].ok, true);

    runs.length = 0;
    const proxied = await download.downloadAll(
      { urls: ["https://file.deepytb.com/media/a.png", "https://file.deepytb.com/media/b.png"], folder: "D:\\out", proxy: "http://u:p\"w@10.0.0.5:3128", prefix: "s", budgetSec: 20, only: [1] },
      { process: proc },
    );
    assert.strictEqual(runs.length, 1, "only the requested file position is downloaded");
    assert.ok(runs[0].args.includes("D:\\out\\s-2.png"), "the missing file keeps its position number");
    assert.strictEqual(runs[0].stdin, 'proxy = "http://u:p\\"w@10.0.0.5:3128"\n');
    assert.strictEqual(proxied.saved, 1);
    assert.ok(/1 of 1 file/.test(proxied.note), proxied.note);
  });

  function makeWatch(extra) {
    const opts = extra || {};
    let clock = 1000000;
    let saved = JSON.stringify(opts.initial || []);
    const spawned = [];
    const state = { sleeps: [], polls: [], finished: [], notified: [], only: [], clock: () => clock };
    const deps = Object.assign(
      {
        store: { get: () => JSON.parse(saved), read: () => JSON.parse(saved), set: (list) => { saved = JSON.stringify(list); } },
        sleep: async (seconds) => { state.sleeps.push(seconds); clock += seconds * 1000; },
        spawn: (fn) => { spawned.push(Promise.resolve().then(fn)); },
        now: () => clock,
        poll: async (job) => { state.polls.push(job.jobId); return opts.poll ? opts.poll(job, state.polls.length, state) : { status: "processing" }; },
        finish: async (job, outcome, only) => { state.only.push(only); return opts.finish ? opts.finish(job, outcome, only, state) : { folder: "D:\\out", files: ["D:\\out\\a.png"] }; },
        notify: (job) => { state.notified.push(job.state); },
      },
      opts.deps || {},
    );
    const watcher = watch.create(deps);
    return {
      watcher, state, deps, saved: () => JSON.parse(saved),
      settle: async () => { let guard = 0; while (spawned.length > 0 && guard < 200) { guard += 1; await spawned.shift(); } },
    };
  }

  await test("watch: a finished job missing files retries in the background with fresh links, then clears the error", async () => {
    let attempts = 0;
    const h = makeWatch({
      initial: [{ provider: "reapi", jobId: "j1", kind: "image", model: "m", state: "watching", createdAt: 1000000, prompt: "p", request: { kind: "image", model: "m", prompt: "p", options: {} } }],
      poll: () => ({ status: "completed", artifacts: ["https://cdn.example/a.png"], credits: 2 }),
      finish: (job, outcome, only) => {
        attempts += 1;
        if (attempts === 1) {
          return { folder: "D:\\out", files: [], missing: [0], error: "timed out" };
        }
        return { folder: "D:\\out", files: ["D:\\out\\a.png"] };
      },
    });
    h.watcher.resume();
    await h.settle();
    const done = h.saved()[0];
    assert.strictEqual(done.state, "completed");
    assert.deepStrictEqual(done.files, ["D:\\out\\a.png"]);
    assert.strictEqual(done.downloadError, undefined);
    assert.strictEqual(done.saveState, undefined);
    assert.strictEqual(h.state.polls.length, 2, "watch poll plus one fresh status GET for the retry");
    assert.deepStrictEqual(h.state.only[1], [0], "the retry asks only for the missing position");
    assert.deepStrictEqual(h.state.sleeps, [30]);
    assert.strictEqual(h.watcher.canSaveAgain(done), false);
  });

  await test("watch: retries stop with a Save again path, and saveAgain recovers the paid result for free", async () => {
    let allow = false;
    const h = makeWatch({
      initial: [{ provider: "reapi", jobId: "j2", kind: "image", model: "m", state: "watching", createdAt: 1000000, prompt: "p", request: { kind: "image", model: "m", prompt: "p", options: {} } }],
      poll: () => ({ status: "completed", artifacts: ["https://cdn.example/b.png"] }),
      finish: () => (allow ? { folder: "D:\\out", files: ["D:\\out\\b.png"] } : { folder: "D:\\out", files: [], missing: [0], error: "offline" }),
    });
    h.watcher.resume();
    await h.settle();
    let job = h.saved()[0];
    assert.strictEqual(job.saveState, "failed");
    assert.strictEqual(job.downloadError, "offline");
    assert.strictEqual(h.watcher.canSaveAgain(job), true);
    assert.deepStrictEqual(h.state.sleeps, [30, 120, 600]);
    allow = true;
    assert.ok(h.watcher.saveAgain("reapi", "j2"));
    await h.settle();
    job = h.saved()[0];
    assert.deepStrictEqual(job.files, ["D:\\out\\b.png"]);
    assert.strictEqual(job.saveState, undefined);
    assert.strictEqual(job.downloadError, undefined);
    assert.strictEqual(h.watcher.canSaveAgain(job), false);
  });

  await test("watch: two windows sharing claims poll and save a job once", async () => {
    let saved = JSON.stringify([{ provider: "reapi", jobId: "j3", kind: "image", model: "m", state: "watching", createdAt: 1000000, prompt: "p", request: { kind: "image", model: "m", prompt: "p", options: {} } }]);
    let claims = {};
    const listeners = [];
    const store = { get: () => JSON.parse(saved), read: () => JSON.parse(saved), set: (list) => { saved = JSON.stringify(list); } };
    const claimsApi = { get: () => claims, set: (map) => { claims = map; for (const fn of listeners.slice()) fn(); } };
    const make = (owner) => {
      const stats = { polls: 0, finished: 0, notified: 0 };
      const w = watch.create({
        store, claims: claimsApi, owner,
        sleep: async () => {}, spawn: (fn) => { Promise.resolve().then(fn); }, now: () => 1000000,
        poll: async () => { stats.polls += 1; return { status: "completed", artifacts: ["https://cdn.example/c.png"] }; },
        finish: async () => { stats.finished += 1; return { folder: "D:\\out", files: ["D:\\out\\c.png"] }; },
        notify: () => { stats.notified += 1; },
      });
      return { w, stats };
    };
    const one = make("win-1");
    const two = make("win-2");
    listeners.push(() => one.w.resume(), () => two.w.resume());
    one.w.resume();
    two.w.resume();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(one.stats.polls + two.stats.polls, 1, "one poll between both windows");
    assert.strictEqual(one.stats.finished + two.stats.finished, 1, "one save between both windows");
    assert.strictEqual(one.stats.notified + two.stats.notified, 1, "one notification between both windows");
    assert.strictEqual(JSON.parse(saved)[0].state, "completed");
  });

  await test("watch: a direct send keeps its pending id only as a card alias, never as draftId", async () => {
    const h = makeWatch({});
    const sent = h.watcher.send({ provider: "reapi", kind: "image", model: "m", prompt: "p" }, async () => ({
      provider: "reapi", model: "m", jobId: "sync-x", completed: true, files: ["D:\\out\\x.png"], artifacts: [],
    }));
    const pendingId = sent.job.jobId;
    const done = await sent.done;
    assert.strictEqual(done.state, "completed");
    assert.strictEqual(done.jobId, "sync-x");
    assert.strictEqual(done.draftId, undefined, "a direct job has no draftId");
    assert.strictEqual(done.pendingId, pendingId);
    assert.strictEqual(h.watcher.findCard("reapi", pendingId).jobId, "sync-x", "the in-flight card still resolves");
  });

  await test("watch: a send that may have been charged ends unknown, notifies, and needs confirmation to retry", async () => {
    const h = makeWatch({});
    const sent = h.watcher.send({ provider: "reapi", kind: "image", model: "m", prompt: "p" }, async () => {
      const err = new Error("no answer from reapi: timeout; nothing was retried. The provider may still have created (and charged) the job");
      err.unknownOutcome = true;
      throw err;
    });
    const done = await sent.done;
    assert.strictEqual(done.state, "unknown");
    assert.ok(/may still have created/.test(done.error));
    assert.deepStrictEqual(h.state.notified, ["unknown"]);
    assert.strictEqual(h.watcher.canRetry(done), true);
    assert.strictEqual(h.watcher.retry("reapi", done.jobId), null, "unknown retry needs explicit confirmation");
    const fresh = h.watcher.retry("reapi", done.jobId, { confirmed: true });
    assert.ok(fresh && fresh.state === "approval");
  });

  console.log(`\noverhaul: ${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();