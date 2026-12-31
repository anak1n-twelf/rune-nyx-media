"use strict";

// The durable media history: lib/library.js, the record-aware rebuild in lib/watch.js, and the record
// saving wiring in init.js. The real PowerShell scripts run on win32 in a temporary folder whose path has
// spaces, brackets and accents; the other host calls are stubbed.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const Module = require("node:module");

const library = require("../lib/library");
const watch = require("../lib/watch");
// The limit the tests work with: the real one takes thousands of jobs.
const CAP = 60;

function watchHarness(initial, pollAnswer) {
  let clock = 1000000;
  let saved = JSON.stringify(initial || []);
  const spawned = [];
  const deps = {
    store: {
      get: () => JSON.parse(saved),
      read: () => JSON.parse(saved),
      set: (list) => {
        saved = JSON.stringify(list);
      },
    },
    sleep: async (seconds) => {
      clock += seconds * 1000;
    },
    spawn: (fn) => {
      spawned.push(Promise.resolve().then(fn));
    },
    now: () => clock,
    poll: async (job) => (pollAnswer ? pollAnswer(job) : { status: "completed", artifacts: [] }),
    finish: async () => ({}),
    notify: () => {},
  };
  const watcher = watch.create(Object.assign({ historyMax: CAP }, deps));
  return {
    watcher,
    stored: () => JSON.parse(saved),
    settle: async () => {
      while (spawned.length > 0) {
        await spawned.shift();
      }
    },
  };
}

test("recordOf: full prompt, snapshot options, base file names, no keys/base64/data URLs, absent fields left out", () => {
  const longPrompt = "a full prompt ".repeat(200);
  const record = library.recordOf({
    provider: "reapi",
    jobId: "task_1",
    kind: "image",
    model: "model-x",
    prompt: "short display prompt",
    request: { kind: "image", model: "model-x", prompt: "request prompt", options: {} },
    retryRequest: {
      kind: "image",
      model: "model-x",
      prompt: longPrompt,
      options: {
        size: "1024x1024",
        apiKey: "TEST-SECRET-123",
        token: "TEST-SECRET-123",
        data: "AAAA",
        inlineData: "BBBB",
        note: "Bearer abc.def",
        dataUrl: "data:image/png;base64,AAAA",
        blob: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII".repeat(6),
        refs: ["https://cdn.example.com/a.png", "data:image/png;base64,AAAA"],
        nested: { quality: "high", password: "nope" },
      },
    },
    createdAt: 100,
    finishedAt: 200,
    credits: 7,
    costUsd: 0.007,
    aspect: 0.75,
    favorite: true,
    sessionId: "ses_1",
    artifacts: ["https://cdn.example.com/a.png", "data:image/png;base64,AAAA"],
    files: ["D:\\out\\a.png", "/posix/dir/b.mp4", "bad..name.png", "C:\\out\\a.png"],
    wirePrompt: "wire prompt",
    gridUrl: "https://cdn.example.com/grid.png",
  });
  assert.equal(record.v, 1);
  assert.equal(record.provider, "reapi");
  assert.equal(record.jobId, "task_1");
  assert.equal(record.kind, "image");
  assert.equal(record.model, "model-x");
  assert.equal(record.prompt, longPrompt, "the full prompt comes from the retry snapshot");
  assert.deepEqual(record.options, {
    size: "1024x1024",
    refs: ["https://cdn.example.com/a.png"],
    nested: { quality: "high" },
  });
  assert.deepEqual(record.files, ["a.png", "b.mp4"], "only safe base names, deduplicated");
  assert.deepEqual(record.artifacts, ["https://cdn.example.com/a.png"]);
  assert.equal(record.credits, 7);
  assert.equal(record.costUsd, 0.007);
  assert.equal(record.aspect, 0.75);
  assert.equal(record.favorite, true);
  assert.equal(record.sessionId, "ses_1");
  assert.equal(record.wirePrompt, "wire prompt");
  assert.equal(record.gridUrl, "https://cdn.example.com/grid.png");
  const text = JSON.stringify(record);
  assert.ok(!text.includes("TEST-SECRET-123"), "no key survives");
  assert.ok(!text.includes("Bearer"), "no Bearer string survives");
  assert.ok(!text.includes("AAAA"), "no base64 or data URL survives");
  assert.ok(!text.includes("BBBB"));
  assert.ok(!text.includes("iVBORw0KGgo"), "no base64 blob survives");
  assert.equal("options" in library.recordOf({ provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p" }), false);
  assert.equal("credits" in record, true);
  assert.equal("favorite" in library.recordOf({ provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p" }), false);
  assert.equal(library.recordOf(null), null);
  assert.equal(library.recordOf({ provider: "../x", jobId: "j" }), null);
  assert.equal(library.recordOf({ provider: "reapi", jobId: ".." }), null);
});

test("recordOf: fallback prompt comes from request.prompt, then job.prompt", () => {
  const fromRequest = library.recordOf({
    provider: "reapi",
    jobId: "j1",
    kind: "image",
    model: "m",
    prompt: "display",
    request: { kind: "image", model: "m", prompt: "full request prompt", options: { size: "512x512" } },
  });
  assert.equal(fromRequest.prompt, "full request prompt");
  assert.deepEqual(fromRequest.options, { size: "512x512" });
  const fromJob = library.recordOf({ provider: "reapi", jobId: "j2", kind: "image", model: "m", prompt: "job prompt" });
  assert.equal(fromJob.prompt, "job prompt");
  assert.equal("options" in fromJob, false);
});

test("fromRecord: validates untrusted input, joins existing files, keeps a retryRequest passing sanitizeRequest", () => {
  const record = {
    v: 1,
    provider: "reapi",
    jobId: "task_1",
    kind: "image",
    model: "model-x",
    prompt: "p".repeat(1000),
    options: { size: "1024x1024", apiKey: "TEST-SECRET-123" },
    createdAt: 100,
    finishedAt: 200,
    credits: 3,
    costUsd: 0.003,
    aspect: 1.5,
    favorite: true,
    sessionId: "ses_1",
    artifacts: ["https://cdn.example.com/a.png"],
    files: ["a.png", "B.PNG", "gone.png"],
    wirePrompt: "wire",
    gridUrl: "https://cdn.example.com/g.png",
  };
  const job = library.fromRecord(record, "D:\\Media [x] á", ["a.png", "b.png"]);
  assert.ok(job);
  assert.equal(job.state, "completed");
  assert.equal(job.provider, "reapi");
  assert.equal(job.jobId, "task_1");
  assert.equal(job.kind, "image");
  assert.equal(job.model, "model-x");
  assert.equal(job.prompt, "p".repeat(240), "the display prompt is short like a watcher job");
  assert.deepEqual(job.files, ["D:\\Media [x] á\\a.png", "D:\\Media [x] á\\B.PNG"]);
  assert.equal(job.folder, "D:\\Media [x] á");
  assert.equal(job.favorite, true);
  assert.equal(job.sessionId, "ses_1");
  assert.equal(job.credits, 3);
  assert.equal(job.costUsd, 0.003);
  assert.equal(job.aspect, 1.5);
  assert.equal(job.wirePrompt, "wire");
  assert.equal(job.gridUrl, "https://cdn.example.com/g.png");
  assert.equal(job.retryRequest.prompt, "p".repeat(1000));
  assert.deepEqual(job.retryRequest.options, { size: "1024x1024" });
  assert.ok(watch.sanitizeRequest(job.retryRequest), "the retryRequest passes watch.sanitizeRequest");
  assert.ok(!JSON.stringify(job).includes("TEST-SECRET-123"));

  const bad = [
    null,
    [],
    { v: 2, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["a.png"] },
    { v: 1, provider: "", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["a.png"] },
    { v: 1, provider: "reapi", jobId: "../j", kind: "image", model: "m", prompt: "p", files: ["a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "audio", model: "m", prompt: "p", files: ["a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "", prompt: "p", files: ["a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "  ", files: ["a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "x".repeat(20001), files: ["a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", options: [1], files: ["a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", options: { long: "x".repeat(8001) }, files: ["a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["../a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["dir/a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["dir\\a.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["a.png", "../b.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: [] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["nope.png"] },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["a.png"], credits: "3" },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["a.png"], favorite: "yes" },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["a.png"], gridUrl: "data:image/png;base64,AAAA" },
    { v: 1, provider: "reapi", jobId: "j", kind: "image", model: "m", prompt: "p", files: ["a.png"], artifacts: ["javascript:alert(1)"] },
  ];
  for (const item of bad) {
    assert.equal(library.fromRecord(item, "D:\\Media", ["a.png"]), null, JSON.stringify(item));
  }
  assert.equal(library.fromRecord(record, "", ["a.png"]), null);
  assert.equal(library.fromRecord(record, "D:\\bad\nfolder", ["a.png"]), null);
});

test("record file name: safe provider-jobId with no path escape", () => {
  assert.equal(library.recordFileName("reapi", "task_1"), "reapi-task_1.json");
  const name = library.recordFileName("../evil", "..\\x");
  assert.ok(!name.includes("/") && !name.includes("\\") && !name.includes(".."), name);
  assert.ok(name.endsWith(".json"));
});

test("watch: a completed job's snapshot over 24 KB is dropped whole, never cut", async () => {
  assert.ok(watch.HISTORY_MAX >= 1000);
  assert.equal(watch.RETRY_COMPLETED_MAX, 24 * 1024);
  const h = watchHarness([]);
  const options = { a: "x".repeat(8000), b: "y".repeat(8000), c: "z".repeat(8000), d: "w".repeat(8000) };
  const done = h.watcher.recordCompleted({
    provider: "reapi",
    jobId: "big_done",
    kind: "image",
    model: "m",
    prompt: "a prompt that fits",
    options: options,
    files: ["D:\\out\\a.png"],
  });
  assert.equal(done.state, "completed");
  assert.equal(done.retryRequest, undefined, "the oversized snapshot is dropped");
  assert.equal("retryRequest" in h.stored()[0], false);
  const failed = watchHarness([], () => ({ status: "failed", note: "blocked" }));
  failed.watcher.track({
    provider: "reapi",
    jobId: "big_failed",
    kind: "image",
    model: "m",
    prompt: "a prompt that fits",
    options: options,
  });
  await failed.settle();
  const failedJob = failed.stored()[0];
  assert.equal(failedJob.state, "failed");
  assert.ok(failedJob.retryRequest, "a failed job keeps its bounded snapshot");
  assert.equal(failedJob.retryRequest.options.a.length, 8000, "the snapshot is not cut");
});

test("watch importDetailed: restores whole jobs from records first, all files in one job, then remaining files", () => {
  const h = watchHarness([]);
  const entries = [
    { path: "D:\\Media\\a.png", mtime: 100 },
    { path: "D:\\Media\\b.png", mtime: 101 },
    { path: "D:\\Media\\c.png", mtime: 102 },
    { path: "D:\\Media\\notes.txt", mtime: 103 },
  ];
  const records = [
    {
      v: 1,
      provider: "reapi",
      jobId: "task_1",
      kind: "image",
      model: "model-x",
      prompt: "the full prompt",
      options: { size: "1024x1024" },
      createdAt: 50,
      finishedAt: 60,
      favorite: true,
      sessionId: "ses_1",
      files: ["a.png", "b.png"],
    },
  ];
  const result = h.watcher.importDetailed(entries, records);
  assert.deepEqual(result, { added: 2, skipped: 0 });
  const stored = h.stored();
  assert.equal(stored.length, 2);
  const restored = stored.find((job) => job.jobId === "task_1");
  assert.ok(restored, "the record job is restored with its own id");
  assert.equal(restored.provider, "reapi");
  assert.equal(restored.model, "model-x");
  assert.equal(restored.prompt, "the full prompt");
  assert.equal(restored.retryRequest.prompt, "the full prompt");
  assert.deepEqual(restored.files, ["D:\\Media\\a.png", "D:\\Media\\b.png"], "all record files are in ONE job");
  assert.equal(restored.favorite, true);
  assert.equal(restored.sessionId, "ses_1");
  assert.ok(watch.sanitizeRequest(restored.retryRequest));
  assert.equal(stored.filter((job) => job.provider === "local").length, 1, "only c.png becomes a local job");
  assert.equal(stored.find((job) => job.provider === "local").jobId, "file:c.png");
  // A second identical run adds nothing.
  assert.deepEqual(h.watcher.importDetailed(entries, records), { added: 0, skipped: 0 });
  assert.equal(h.stored().length, 2);
});

test("watch importDetailed: never removes an existing job and only imports the newest that fit", () => {
  const initial = [];
  for (let i = 0; i < CAP; i += 1) {
    initial.push({
      provider: "reapi",
      jobId: "old" + i,
      kind: "image",
      state: "completed",
      createdAt: i,
      finishedAt: i + 1,
      files: ["D:\\Media\\old" + i + ".png"],
    });
  }
  const h = watchHarness(initial);
  const entries = [
    { path: "D:\\Media\\new1.png", mtime: 5000 },
    { path: "D:\\Media\\new2.png", mtime: 6000 },
  ];
  const full = h.watcher.importDetailed(entries, []);
  assert.deepEqual(full, { added: 0, skipped: 2 }, "no room: nothing added, both skipped");
  const afterFull = h.stored();
  assert.equal(afterFull.length, CAP);
  assert.ok(afterFull.some((job) => job.jobId === "old0"), "the oldest real job was not trimmed away");
  assert.ok(!afterFull.some((job) => job.jobId === "file:new1.png"));

  // One room free: only the newest candidate fits.
  const oneRoom = watchHarness(initial.slice(0, CAP - 1));
  const partial = oneRoom.watcher.importDetailed(entries, []);
  assert.deepEqual(partial, { added: 1, skipped: 1 });
  const partialStored = oneRoom.stored();
  assert.equal(partialStored.length, CAP);
  assert.ok(partialStored.some((job) => job.jobId === "file:new2.png"), "the newest file fits");
  assert.ok(!partialStored.some((job) => job.jobId === "file:new1.png"));
  assert.ok(partialStored.some((job) => job.jobId === "old0"), "existing jobs stay");

  // Records take the room before old files, newest record first, and their files are not also local jobs.
  const records = [
    { v: 1, provider: "reapi", jobId: "rec_old", kind: "image", model: "m", prompt: "old", finishedAt: 10, files: ["new1.png"] },
    { v: 1, provider: "reapi", jobId: "rec_new", kind: "image", model: "m", prompt: "new", finishedAt: 20, files: ["new2.png"] },
  ];
  const half = watchHarness(initial.slice(0, CAP - 1));
  const mix = half.watcher.importDetailed(entries, records);
  assert.deepEqual(mix, { added: 1, skipped: 1 });
  const mixStored = half.stored();
  assert.ok(mixStored.some((job) => job.jobId === "rec_new"), "the newest record is restored");
  assert.ok(!mixStored.some((job) => job.jobId === "rec_old"), "the older record is skipped");
  assert.ok(!mixStored.some((job) => job.provider === "local"), "the file of a record never becomes a local job");
  assert.ok(mixStored.some((job) => job.jobId === "old0"));
});

// ------------------------------------------------------------------ PowerShell scripts

const realProcess = {
  RunAsync: async (spec) =>
    new Promise((resolve) => {
      const env = Object.assign({}, process.env, spec.env || {});
      const child = childProcess.spawn(spec.program, spec.args, { env: env, windowsHide: true });
      const out = [];
      const err = [];
      let timer = null;
      if (spec.timeout) {
        timer = setTimeout(() => {
          try {
            child.kill();
          } catch (e) {
            // ignore
          }
        }, spec.timeout * 1000);
      }
      child.stdout.on("data", (chunk) => out.push(chunk));
      child.stderr.on("data", (chunk) => err.push(chunk));
      child.on("error", (error) => {
        if (timer) clearTimeout(timer);
        resolve({ ok: false, code: null, stdout: "", stderr: String(error && error.message ? error.message : error) });
      });
      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        resolve({
          ok: code === 0,
          code: code,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        });
      });
      child.stdin.end(spec.stdin || "");
    }),
};

test("saveRecord/readRecords: scripts get values through env, use -EncodedCommand for quoted scripts", async () => {
  const runs = [];
  const proc = {
    RunAsync: async (spec) => {
      runs.push(spec);
      if (spec.env && spec.env.NYX_RECORD_FILE) {
        return { ok: true, code: 0, stdout: "", stderr: "" };
      }
      if (spec.env && spec.env.NYX_FOLDER) {
        const record = { v: 1, provider: "reapi", jobId: "t1", kind: "image", model: "m", prompt: "p", files: ["a.png"] };
        const bad = "{not json";
        return {
          ok: true,
          code: 0,
          stdout: "reapi-t1.json|" + JSON.stringify(record) + "\r\nbad.json|" + bad + "\r\n",
          stderr: "",
        };
      }
      return { ok: true, code: 0, stdout: "", stderr: "" };
    },
  };
  const job = {
    provider: "reapi",
    jobId: "t1",
    kind: "image",
    model: "m",
    prompt: "full prompt",
    retryRequest: { kind: "image", model: "m", prompt: "full prompt", options: { size: "1024x1024", apiKey: "TEST-SECRET-123" } },
    files: ["D:\\out\\a.png"],
    finishedAt: 10,
  };
  const saved = await library.saveRecord("D:\\Media [x] á", job, proc);
  assert.equal(runs.length, 1);
  const saveSpec = runs[0];
  assert.equal(saveSpec.program, "powershell.exe");
  assert.ok(saveSpec.args.includes("-EncodedCommand"), "a script with double quotes uses -EncodedCommand");
  assert.ok(!saveSpec.args.includes(library.SAVE_SCRIPT));
  assert.equal(saveSpec.env.NYX_RECORD_FILE, "D:\\Media [x] á\\.nyx-media\\reapi-t1.json");
  assert.deepEqual(JSON.parse(saveSpec.env.NYX_RECORD_JSON), saved);
  assert.ok(!saveSpec.env.NYX_RECORD_JSON.includes("TEST-SECRET-123"));
  assert.ok(!saveSpec.args.join(" ").includes("Media [x]"));
  assert.ok(!saveSpec.args.join(" ").includes("full prompt"));
  assert.ok(library.SAVE_SCRIPT.includes("UTF8Encoding"));
  assert.ok(library.SAVE_SCRIPT.includes("Move"));
  assert.ok(library.SAVE_SCRIPT.includes("$env:NYX_RECORD_FILE"));
  assert.ok(!library.SAVE_SCRIPT.includes("D:\\Media"));

  const records = await library.readRecords("D:\\Media [x] á", proc);
  assert.equal(runs.length, 2);
  const readSpec = runs[1];
  assert.ok(readSpec.args.includes("-EncodedCommand"));
  assert.equal(readSpec.env.NYX_FOLDER, "D:\\Media [x] á");
  assert.ok(!readSpec.args.join(" ").includes("Media [x]"));
  assert.ok(library.READ_SCRIPT.includes("262144"));
  assert.ok(library.READ_SCRIPT.includes("12582912"));
  assert.equal(records.length, 1);
  assert.equal(records[0].jobId, "t1");

  await assert.rejects(() => library.saveRecord("D:\\out", job, { RunAsync: async () => ({ ok: false, code: 1, stderr: "denied" }) }), /could not save/);
  await assert.rejects(() => library.readRecords("D:\\out", null), /no Process service/);
  assert.deepEqual(library.parseRecords('[{"v":1,"provider":"reapi","jobId":"j"}]'), [{ v: 1, provider: "reapi", jobId: "j" }]);
});

test(
  "real PowerShell: saveRecord/readRecords in a temp folder with spaces, brackets and accents",
  { skip: process.platform !== "win32" },
  async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "nyx media [áé] "));
    try {
      const job = {
        provider: "reapi",
        jobId: "task_a1",
        kind: "image",
        model: "model-x",
        prompt: "a full prompt with á and spaces",
        retryRequest: {
          kind: "image",
          model: "model-x",
          prompt: "a full prompt with á and spaces",
          options: { size: "1024x1024", apiKey: "TEST-SECRET-123" },
        },
        createdAt: 100,
        finishedAt: 200,
        credits: 5,
        favorite: false,
        sessionId: "ses_á",
        artifacts: ["https://cdn.example.com/a.png"],
        files: [path.join(temp, "a ñ.png")],
      };
      const record = await library.saveRecord(temp, job, realProcess);
      const recordPath = path.join(temp, ".nyx-media", "reapi-task_a1.json");
      assert.ok(fs.existsSync(recordPath), "the record file exists in .nyx-media");
      const bytes = fs.readFileSync(recordPath);
      assert.notDeepEqual(Array.from(bytes.slice(0, 3)), [0xef, 0xbb, 0xbf], "UTF-8 without BOM");
      assert.deepEqual(JSON.parse(bytes.toString("utf8")), record);
      assert.deepEqual(
        fs.readdirSync(path.join(temp, ".nyx-media")).filter((name) => name.includes(".tmp-")),
        [],
        "no temporary file is left behind",
      );

      // Overwriting the same record (a favorite change) replaces it whole.
      const changed = Object.assign({}, job, { favorite: true });
      changed.retryRequest = Object.assign({}, job.retryRequest, { prompt: "a changed full prompt" });
      await library.saveRecord(temp, changed, realProcess);
      assert.equal(fs.existsSync(recordPath), true);
      assert.deepEqual(
        fs.readdirSync(path.join(temp, ".nyx-media")).filter((name) => name.endsWith(".json")),
        ["reapi-task_a1.json"],
        "one file per job, no duplicates",
      );
      let records = await library.readRecords(temp, realProcess);
      assert.equal(records.length, 1);
      assert.equal(records[0].favorite, true);
      assert.equal(records[0].prompt, "a changed full prompt");
      assert.deepEqual(records[0].options, { size: "1024x1024" });
      assert.ok(
        watch.sanitizeRequest({
          kind: records[0].kind,
          model: records[0].model,
          prompt: records[0].prompt,
          options: records[0].options,
        }),
      );
      assert.ok(!JSON.stringify(records).includes("TEST-SECRET-123"));

      // A malformed file and a file over 256 KB are skipped; a good one after them is still read.
      const dir = path.join(temp, ".nyx-media");
      fs.writeFileSync(path.join(dir, "00 bad.json"), "{broken", "utf8");
      fs.writeFileSync(path.join(dir, "01 big.json"), JSON.stringify({ v: 1, provider: "reapi", jobId: "big", pad: "x".repeat(300 * 1024) }), "utf8");
      const second = Object.assign({}, job, { jobId: "task_a2" });
      await library.saveRecord(temp, second, realProcess);
      records = await library.readRecords(temp, realProcess);
      assert.deepEqual(records.map((item) => item.jobId).sort(), ["task_a1", "task_a2"]);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  },
);

// ------------------------------------------------------------------ init.js wiring

test("init.js: saves a record on completion and again when favorite changes, and backfills missing records once", async () => {
  const ui = new Proxy({}, { get: (t, type) => (props, children) => ({ type: type, props: props || {}, children: children || [] }) });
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
  const realNow = Date.now;
  let clock = 5000000;
  const spawned = [];
  const realTask = global.task;
  global.task = {
    spawn: (fn) => {
      spawned.push(Promise.resolve().then(fn));
    },
    wait: async (seconds) => {
      clock += seconds * 1000;
    },
  };
  Date.now = () => clock;
  const settle = async () => {
    let guard = 0;
    while (spawned.length > 0 && guard < 200) {
      guard += 1;
      await spawned.shift();
    }
  };
  function find(node, predicate, seen) {
    if (!node || typeof node !== "object") return null;
    const visited = seen || new Set();
    if (visited.has(node)) return null;
    visited.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = find(item, predicate, visited);
        if (found) return found;
      }
      return null;
    }
    if (predicate(node)) return node;
    for (const value of Object.values(node)) {
      const found = find(value, predicate, visited);
      if (found) return found;
    }
    return null;
  }
  const CDN = "https://file.deepytb.com/media/tasks/task_abc/0.png";

  function host(options) {
    const opts = options || {};
    const store = new Map();
    const files = new Map(); // record file name -> JSON text written by saveRecord
    const runs = [];
    const panels = [];
    let saveWrites = 0;
    if (opts.jobs !== undefined) store.set("jobs", JSON.stringify(opts.jobs));
    store.set("approval", "off");
    store.set("downloadFolder", "D:\\Media [x] á");
    const http = {
      calls: [],
      FetchAsync: async (req) => {
        http.calls.push(req);
        if (req.method === "POST") return { ok: true, status: 200, text: '{"id":"task_abc","status":"processing"}' };
        if (req.url.endsWith("/balance")) return { ok: true, status: 200, text: '{"balance":900}' };
        return { ok: true, status: 200, text: '{"status":"completed","output":{"image_urls":["' + CDN + '"]},"usage":{"credits":10}}' };
      },
    };
    const proc = {
      RunAsync: async (spec) => {
        runs.push(spec);
        if (spec.env && spec.env.NYX_RECORD_FILE) {
          saveWrites += 1;
          files.set(path.basename(spec.env.NYX_RECORD_FILE), spec.env.NYX_RECORD_JSON);
          return { ok: true, code: 0, stdout: "", stderr: "" };
        }
        if (spec.program === "powershell.exe" && spec.env && spec.env.NYX_FOLDER) {
          if (spec.args.includes("-EncodedCommand")) {
            const out = Array.from(files.entries())
              .map((entry) => entry[0] + "|" + entry[1].replace(/\r?\n/g, " "))
              .join("\n");
            return { ok: true, code: 0, stdout: out, stderr: "" };
          }
          return { ok: true, code: 0, stdout: "", stderr: "" };
        }
        if (/nyx-fetch\.exe$|curl\.exe$/i.test(spec.program)) {
          return { ok: true, code: 0, stdout: "200 10 image/png accepted\n", stderr: "" };
        }
        return { ok: true, code: 0, stdout: "", stderr: "" };
      },
    };
    const values = {
      Value: (key, def) => ({
        Get: () => (store.has(key) ? store.get(key) : def),
        Set: (value) => {
          store.set(key, value);
        },
        Version: () => 0,
      }),
    };
    const secrets = new Map([["nyx.reapi.apiKey", "TEST-SECRET-123"]]);
    const tools = {};
    const ctx = {
      AddMcpTool: (spec) => {
        tools[spec.name] = spec;
      },
      AddSettingsPage: () => {},
      AddPanel: (spec) => panels.push(spec),
      AddCodeBlock: () => {},
      AddCommand: () => {},
      AddMenuItem: () => {},
      CreateEditor: (text) => ({ t: text || "", Text() { return this.t; }, SetText(v) { this.t = v; } }),
      CreateSignal: () => {
        let v = 0;
        return { Fire() { v += 1; }, Version() { return v; } };
      },
      GetService: (name) => {
        if (name === "Secrets") {
          return {
            GetAsync: async (k) => (secrets.has(k) ? secrets.get(k) : null),
            SetAsync: async (k, v) => {
              secrets.set(k, v);
              return true;
            },
            DeleteAsync: async (k) => secrets.delete(k),
          };
        }
        if (name === "Http") return http;
        if (name === "Process") return proc;
        if (name === "App") return { DownloadsDir: () => "C:\\Users\\me\\Downloads" };
        if (name === "Store") return values;
        if (name === "Toast") return { Success: () => {}, Error: () => {} };
        if (name === "Notifications") return { Notify: () => {} };
        if (name === "Layout") {
          return { OpenPanel: () => {}, PanelState: () => "closed", RegionOpen: () => false };
        }
        throw new Error("no service " + name);
      },
    };
    delete require.cache[require.resolve("../init.js")];
    require("../init.js")(ctx);
    return {
      tools,
      panels,
      runs,
      files,
      writes: () => saveWrites,
      stored: () => JSON.parse(store.get("jobs") || "[]"),
    };
  }

  try {
    // Completion: the watcher finishes, saves files, and init writes one record in the background.
    const h = host({});
    const created = await h.tools.nyx_media_generate.call({
      provider: "reapi",
      kind: "image",
      model: "gpt-image-2.6-flare",
      prompt: "an apple",
      confirmSpend: true,
    });
    assert.equal(created.jobId, "task_abc");
    await settle();
    let jobs = h.stored();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].state, "completed");
    assert.equal(h.writes(), 1, "one record saved for the completed job");
    assert.ok(h.files.has("reapi-task_abc.json"), Array.from(h.files.keys()).join(","));
    const record = JSON.parse(h.files.get("reapi-task_abc.json"));
    assert.equal(record.provider, "reapi");
    assert.equal(record.jobId, "task_abc");
    assert.equal(record.prompt, "an apple");
    assert.equal(record.model, "gpt-image-2.6-flare");
    assert.deepEqual(record.files, ["reapi-task_abc.png"]);
    assert.ok(!JSON.stringify(record).includes("TEST-SECRET-123"));

    // Favorite change: the panel toggle persists through the watcher and init saves the record again.
    const view = { Memo: (key, version, fn) => fn() };
    let tree = h.panels[0].render(view, { width: 380 });
    const fav = find(tree, (node) => node && node.type === "iconButton" && node.props && node.props.label === "Mark as favorite");
    assert.ok(fav, "the favorite toggle is drawn");
    fav.props.onPress();
    await settle();
    assert.equal(h.writes(), 2, "the favorite change saved the record once more");
    const marked = JSON.parse(h.files.get("reapi-task_abc.json"));
    assert.equal(marked.favorite, true);

    // First start after update: completed non-local jobs without a record get one, existing records are kept.
    const initialJobs = [
      {
        provider: "reapi",
        jobId: "old_done",
        kind: "image",
        model: "m",
        prompt: "old prompt",
        state: "completed",
        createdAt: 10,
        finishedAt: 20,
        files: ["D:\\Media [x] á\\old.png"],
        retryRequest: { kind: "image", model: "m", prompt: "old prompt", options: {} },
      },
      {
        provider: "reapi",
        jobId: "has_record",
        kind: "image",
        model: "m",
        prompt: "kept prompt",
        state: "completed",
        createdAt: 10,
        finishedAt: 20,
        files: ["D:\\Media [x] á\\kept.png"],
        retryRequest: { kind: "image", model: "m", prompt: "kept prompt", options: {} },
      },
      {
        provider: "local",
        jobId: "file:local.png",
        kind: "image",
        state: "completed",
        createdAt: 1,
        finishedAt: 2,
        files: ["D:\\Media [x] á\\local.png"],
        imported: true,
      },
    ];
    const backfill = host({ jobs: initialJobs });
    const preexisting = JSON.stringify({
      v: 1,
      provider: "reapi",
      jobId: "has_record",
      kind: "image",
      model: "m",
      prompt: "kept prompt",
      files: ["kept.png"],
    });
    backfill.files.set("reapi-has_record.json", preexisting);
    await settle();
    assert.equal(backfill.writes(), 1, "only the job without a record is written");
    assert.ok(backfill.files.has("reapi-old_done.json"));
    assert.equal(backfill.files.get("reapi-has_record.json"), preexisting, "an existing record is left alone");
    assert.ok(!backfill.files.has("local-file:local.png.json"), "local file jobs get no record");
    const backfilled = JSON.parse(backfill.files.get("reapi-old_done.json"));
    assert.equal(backfilled.prompt, "old prompt");
    assert.deepEqual(backfilled.files, ["old.png"]);

    // A second start with the same records writes nothing more.
    const second = host({ jobs: initialJobs });
    for (const entry of backfill.files) second.files.set(entry[0], entry[1]);
    await settle();
    assert.equal(second.writes(), 0, "no record is rewritten when it already exists");
  } finally {
    Module._load = load;
    Date.now = realNow;
    if (realTask === undefined) {
      delete global.task;
    } else {
      global.task = realTask;
    }
  }
});
