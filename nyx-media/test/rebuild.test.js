"use strict";

// Tests for 0.12.0: the folder listing parser (lib/scan.js), watcher.importFiles, the protected clear
// (confirm + undo, favorites kept), local jobs never polled, and the startup auto-import guard.

const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");

const scan = require("../lib/scan");
const watch = require("../lib/watch");
// The limit the tests work with: the real one takes thousands of jobs.
const CAP = 60;
const panel = require("../lib/panel");

function watchHarness(initial) {
  let clock = 1000000;
  let saved = JSON.stringify(initial || []);
  const spawned = [];
  const polls = [];
  const deps = {
    store: {
      get: () => JSON.parse(saved),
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
    poll: async (job) => {
      polls.push(job.jobId);
      return { status: "completed", artifacts: [] };
    },
    finish: async () => ({}),
    notify: () => {},
  };
  const watcher = watch.create(Object.assign({ historyMax: CAP }, deps));
  return {
    watcher: watcher,
    polls: polls,
    spawned: spawned,
    stored: () => JSON.parse(saved),
    settle: async () => {
      while (spawned.length > 0) {
        await spawned.shift();
      }
    },
  };
}

function recorder() {
  const handler = {
    get(target, name) {
      if (name === "text") {
        return (fmt, props, ...values) => ({
          type: "text",
          props: props || {},
          text: String(fmt).replace("{1}", String(values[0])),
        });
      }
      if (name === "shimmer") {
        return (text, props) => ({ type: "shimmer", props: props || {}, text: text });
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

function walk(node, visit) {
  if (!node || typeof node !== "object") {
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit));
    return;
  }
  visit(node);
  walk(node.children, visit);
}

function find(node, predicate) {
  const out = [];
  walk(node, (n) => {
    if (predicate(n)) {
      out.push(n);
    }
  });
  return out;
}

function texts(node) {
  return find(node, (n) => n.type === "text" || n.type === "shimmer").map((n) => n.text);
}

function panelHarness(jobs, extra) {
  const calls = { removed: [], cleared: 0, undone: 0, rebuilds: 0, refreshed: 0 };
  const watcher =
    extra && extra.watcher
      ? extra.watcher
      : {
          list: () => jobs,
          remove: (provider, jobId) => calls.removed.push(jobId),
          clearFinished: () => {
            calls.cleared += 1;
            return extra && typeof extra.clearResult === "number" ? extra.clearResult : 0;
          },
          undoClear: () => {
            calls.undone += 1;
            return extra && typeof extra.undoResult === "number" ? extra.undoResult : 0;
          },
          adoptSession: () => {},
        };
  const deps = Object.assign(
    {
      ui: recorder(),
      images: {
        FromEncoded: (path) => "img:" + path,
        State: () => ({ status: "loaded", width: 100, height: 100 }),
        FromSvg: () => "svg",
      },
      t: (key, args, fallback) => fallback,
      watcher: watcher,
      prefs: { get: () => ({}), set: () => {} },
      changed: { Version: () => 1 },
      clock: { Version: () => 1 },
      now: () => 1800000000000,
      ensureTicker: () => {},
      refresh: () => {
        calls.refreshed += 1;
      },
      rebuild: () => {
        calls.rebuilds += 1;
        return Promise.resolve(1);
      },
    },
    extra || {},
    { watcher: watcher },
  );
  const view = panel.create(deps);
  const render = (props) => view.render({ Memo: (key, version, fn) => fn() }, props || { width: 380 });
  return { view: view, calls: calls, render: render, deps: deps };
}

test("scan: parseListing reads path|ms lines, skips malformed and blank lines", () => {
  const stdout = [
    "D:\\Media\\nyx-1700000000000-1.png|1700000000000",
    "",
    "D:\\Media\\clip.MP4|1700000000123\r",
    "not a listing line",
    "C:\\x\\bad.png|not-a-number",
    "C:\\x\\negative.png|-5",
  ].join("\n");
  assert.deepStrictEqual(scan.parseListing(stdout), [
    { path: "D:\\Media\\nyx-1700000000000-1.png", mtime: 1700000000000 },
    { path: "D:\\Media\\clip.MP4", mtime: 1700000000123 },
  ]);
  assert.deepStrictEqual(scan.parseListing(""), []);
});

test("scan: kinds come from the extension and non-media files get no kind", () => {
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.PNG"), "image");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.jpeg"), "image");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.webp"), "image");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.svg"), "image");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.mp4"), "video");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.webm"), "video");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.mov"), "video");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.mp3"), "music");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.wav"), "music");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.m4a"), "music");
  assert.strictEqual(scan.kindOfFile("D:\\m\\a.txt"), "");
  assert.strictEqual(scan.kindOfFile("D:\\m\\no-extension"), "");
  assert.strictEqual(scan.stemOf("D:\\m\\nyx-1.final.png"), "nyx-1.final");
});

test("scan: listFolder keeps the folder out of the script, rejects newlines and UTF-8 output, and parses it", async () => {
  assert.throws(() => scan.checkFolderForListing("D:\\bad\nfolder"), /newline/);
  assert.throws(() => scan.checkFolderForListing("relative\\folder"), /absolute/);
  assert.strictEqual(scan.checkFolderForListing("D:\\O'Brien"), "D:\\O'Brien", "a quote is data for the env, not code");
  assert.ok(scan.LISTING_SCRIPT.includes("$env:NYX_FOLDER"));
  assert.ok(scan.LISTING_SCRIPT.includes("UTF8Encoding"));
  assert.ok(scan.LISTING_SCRIPT.includes("LastWriteTimeUtc"));

  const runs = [];
  const proc = {
    RunAsync: async (spec) => {
      runs.push(spec);
      return {
        ok: true,
        code: 0,
        stdout: "D:\\MediaGenerated\\nyx-1.png|1700000000000\r\nD:\\MediaGenerated\\clip.mp4|1700000001000\r\n",
        stderr: "",
      };
    },
  };
  const entries = await scan.listFolder("D:\\MediaGenerated", proc);
  assert.strictEqual(runs.length, 1);
  assert.strictEqual(runs[0].program, "powershell.exe");
  assert.ok(runs[0].args.includes("-NoProfile"));
  assert.ok(runs[0].args.includes("-Command"));
  assert.strictEqual(runs[0].args[runs[0].args.length - 1], scan.LISTING_SCRIPT);
  assert.strictEqual(runs[0].env.NYX_FOLDER, "D:\\MediaGenerated");
  assert.ok(!runs[0].args.join(" ").includes("MediaGenerated"), "the folder never enters the script");
  assert.deepStrictEqual(entries, [
    { path: "D:\\MediaGenerated\\nyx-1.png", mtime: 1700000000000 },
    { path: "D:\\MediaGenerated\\clip.mp4", mtime: 1700000001000 },
  ]);

  const quoted = [];
  const entries2 = await scan.listFolder("D:\\O'Brien \u2019; Write-Output INJECTED #", {
    RunAsync: async (spec) => {
      quoted.push(spec);
      return { ok: true, code: 0, stdout: "", stderr: "" };
    },
  });
  assert.deepStrictEqual(entries2, []);
  assert.strictEqual(quoted.length, 1, "a folder with typographic quotes reaches the process as env data");
  assert.strictEqual(quoted[0].env.NYX_FOLDER, "D:\\O'Brien \u2019; Write-Output INJECTED #");
  assert.ok(!quoted[0].args.join(" ").includes("INJECTED"));
});

test("importFiles: dedupes by normalised path (case-insensitive on Windows), sets kinds and job shape", () => {
  const initial = [
    {
      provider: "reapi",
      jobId: "old",
      kind: "image",
      state: "completed",
      files: ["D:\\Media\\Exists.PNG"],
      createdAt: 1,
      finishedAt: 2,
    },
  ];
  const h = watchHarness(initial);
  const entries = [
    { path: "d:/media/exists.png", mtime: 5000 },
    { path: "D:\\Media\\nyx-1.png", mtime: 1700000000000 },
    { path: "D:\\Media\\clip.MP4", mtime: 1700000000001 },
    { path: "D:\\Media\\song.mp3", mtime: 1700000000002 },
    { path: "D:\\Media\\pic.svg", mtime: 1700000000003 },
    { path: "D:\\Media\\notes.txt", mtime: 1700000000004 },
    { path: "D:\\Media\\nyx-1.png", mtime: 1700000000000 },
  ];
  const added = h.watcher.importFiles(entries);
  assert.strictEqual(added, 4);
  const stored = h.stored();
  assert.strictEqual(stored.length, 5);

  const png = stored.find((job) => job.jobId === "file:nyx-1.png");
  assert.ok(png, "the png job exists");
  assert.strictEqual(png.provider, "local");
  assert.strictEqual(png.kind, "image");
  assert.strictEqual(png.state, "completed");
  assert.deepStrictEqual(png.files, ["D:\\Media\\nyx-1.png"]);
  assert.strictEqual(png.prompt, "nyx-1");
  assert.strictEqual(png.createdAt, 1700000000000);
  assert.strictEqual(png.finishedAt, 1700000000000);
  assert.strictEqual(png.imported, true);
  assert.strictEqual("sessionId" in png, false, "an imported job has no sessionId");

  assert.strictEqual(stored.find((job) => job.jobId === "file:clip.mp4").kind, "video");
  assert.strictEqual(stored.find((job) => job.jobId === "file:song.mp3").kind, "music");
  assert.strictEqual(stored.find((job) => job.jobId === "file:pic.svg").kind, "image");
  assert.strictEqual(stored.find((job) => job.jobId === "file:clip.mp4").prompt, "clip");
  assert.strictEqual(stored.filter((job) => job.provider === "local").length, 4, "the existing file and non-media are skipped, duplicate entry once");

  // A second identical run adds nothing.
  assert.strictEqual(h.watcher.importFiles(entries), 0);
  assert.strictEqual(h.stored().length, 5);
});

test("importFiles: missing modified time falls back to now, and a string entry is accepted", () => {
  const h = watchHarness([]);
  const added = h.watcher.importFiles(["D:\\Media\\no-time.wav"]);
  assert.strictEqual(added, 1);
  const job = h.stored()[0];
  assert.strictEqual(job.jobId, "file:no-time.wav");
  assert.strictEqual(job.kind, "music");
  assert.strictEqual(job.prompt, "no-time");
  assert.strictEqual(job.createdAt, 1000000);
  assert.strictEqual(job.finishedAt, 1000000);
  assert.strictEqual(job.imported, true);
});

test("importFiles: more than HISTORY_MAX files imports only the newest ones", () => {
  const h = watchHarness([]);
  const total = CAP + 5;
  const entries = Array.from({ length: total }, (_, i) => ({
    path: "D:\\Media\\f" + String(i).padStart(3, "0") + ".png",
    mtime: 1000 + i,
  }));
  const added = h.watcher.importFiles(entries);
  assert.strictEqual(added, CAP);
  const stored = h.stored();
  assert.strictEqual(stored.length, CAP);
  const ids = stored.map((job) => job.jobId);
  assert.ok(ids.includes("file:f054.png"), "the newest file is imported");
  assert.ok(ids.includes("file:f005.png"), "the oldest within the newest HISTORY_MAX is imported");
  assert.ok(!ids.includes("file:f000.png") && !ids.includes("file:f004.png"), "the oldest files over the cap are skipped");
});

test("clearFinished: favorites and in-flight jobs stay; undoClear restores the removed ones", () => {
  const initial = [
    { provider: "reapi", jobId: "fav", kind: "image", state: "completed", createdAt: 1, finishedAt: 2, favorite: true },
    { provider: "reapi", jobId: "done", kind: "image", state: "completed", createdAt: 1, finishedAt: 2 },
    { provider: "reapi", jobId: "bad", kind: "image", state: "failed", createdAt: 1, finishedAt: 2 },
    { provider: "reapi", jobId: "canc", draftId: "canc", kind: "image", state: "cancelled", createdAt: 1, finishedAt: 2 },
    { provider: "reapi", jobId: "watch", kind: "image", state: "watching", createdAt: 1 },
    { provider: "reapi", jobId: "appr", draftId: "appr", kind: "image", state: "approval", createdAt: 1 },
    { provider: "reapi", jobId: "send", draftId: "send", kind: "image", state: "sending", createdAt: 1 },
    { provider: "local", jobId: "file:a.png", kind: "image", state: "completed", createdAt: 1, finishedAt: 2, files: ["D:\\a.png"], imported: true },
  ];
  const h = watchHarness(initial);
  const removed = h.watcher.clearFinished();
  assert.strictEqual(removed, 4);
  assert.deepStrictEqual(
    h.stored().map((job) => job.jobId).sort(),
    ["appr", "fav", "send", "watch"],
    "favorite and unfinished jobs are never cleared",
  );
  assert.strictEqual(h.watcher.undoClear(), 4);
  const restored = h.stored();
  assert.strictEqual(restored.length, 8);
  for (const id of ["done", "bad", "canc", "file:a.png"]) {
    assert.ok(restored.some((job) => job.jobId === id), "restored " + id);
  }
  assert.strictEqual(restored.filter((job) => job.jobId === "fav").length, 1, "the favorite is not duplicated");
  assert.strictEqual(h.watcher.undoClear(), 0, "a second undo restores nothing");
  assert.strictEqual(h.watcher.clearFinished(), 4);
  assert.ok(h.stored().some((job) => job.jobId === "fav"), "favorites survive another clear");
});

test("panel clear: the header button uses a trash icon, asks first, and offers Undo after clearing", () => {
  const initial = [
    { provider: "reapi", jobId: "done", kind: "image", state: "completed", createdAt: 1, finishedAt: 2, files: ["D:\\a.png"] },
    { provider: "reapi", jobId: "bad", kind: "image", state: "failed", createdAt: 1, finishedAt: 2 },
    { provider: "reapi", jobId: "fav", kind: "image", state: "completed", createdAt: 1, finishedAt: 2, favorite: true },
    { provider: "reapi", jobId: "watch", kind: "image", state: "watching", createdAt: 3 },
  ];
  const h = watchHarness(initial);
  const p = panelHarness(h.watcher.list(), { watcher: h.watcher });
  let tree = p.render();
  const clear = find(tree, (n) => n.type === "iconButton" && n.props.label === "Remove finished jobs");
  assert.strictEqual(clear.length, 1);
  assert.strictEqual(clear[0].props.icon, "outline-trash", "the clear button is not a close icon");
  assert.strictEqual(clear[0].props.icon === "outline-xmark", false);

  clear[0].props.onPress();
  assert.strictEqual(h.stored().length, 4, "the first press clears nothing");
  tree = p.render();
  assert.ok(texts(tree).includes("Remove 2 finished?"), texts(tree).join(" | "));
  assert.strictEqual(find(tree, (n) => n.type === "button" && n.props.text === "Remove").length, 1);
  assert.strictEqual(find(tree, (n) => n.type === "button" && n.props.text === "Cancel").length, 1);

  find(tree, (n) => n.type === "button" && n.props.text === "Cancel")[0].props.onPress();
  assert.strictEqual(h.stored().length, 4, "Cancel clears nothing");
  tree = p.render();
  assert.ok(!texts(tree).some((t) => t.startsWith("Remove 2 finished")), "the confirm row closes");

  find(tree, (n) => n.type === "iconButton" && n.props.label === "Remove finished jobs")[0].props.onPress();
  tree = p.render();
  find(tree, (n) => n.type === "button" && n.props.text === "Remove")[0].props.onPress();
  assert.deepStrictEqual(h.stored().map((job) => job.jobId).sort(), ["fav", "watch"], "only finished non-favorites go");
  tree = p.render();
  assert.ok(texts(tree).includes("2 finished removed"), texts(tree).join(" | "));
  const undo = find(tree, (n) => n.type === "button" && n.props.text === "Undo");
  assert.strictEqual(undo.length, 1, "an Undo button is shown");
  undo[0].props.onPress();
  assert.strictEqual(h.stored().length, 4, "Undo restores the cleared jobs");
  tree = p.render();
  assert.strictEqual(find(tree, (n) => n.type === "button" && n.props.text === "Undo").length, 0, "the undo row is gone");
});

test("panel empty states: both invite to rebuild from the folder", () => {
  // Global empty state.
  const emptyJobs = [];
  const watcher = { list: () => emptyJobs, remove: () => {}, clearFinished: () => 0, undoClear: () => 0, adoptSession: () => {} };
  const p1 = panelHarness(emptyJobs, { watcher: watcher });
  let tree = p1.render();
  const rebuild1 = find(tree, (n) => n.type === "button" && n.props.text === "Rebuild from folder");
  assert.strictEqual(rebuild1.length, 1, "global empty state has the rebuild button");
  rebuild1[0].props.onPress();
  assert.strictEqual(p1.calls.rebuilds, 1);
  p1.calls.rebuilds = 0;

  // Session empty state: jobs exist only in another session.
  const otherJobs = [
    { provider: "reapi", jobId: "o1", kind: "image", state: "completed", createdAt: 1, finishedAt: 2, sessionId: "ses_b" },
  ];
  const watcher2 = { list: () => otherJobs, remove: () => {}, clearFinished: () => 0, undoClear: () => 0, adoptSession: () => {} };
  const p2 = panelHarness(otherJobs, { watcher: watcher2 });
  tree = p2.render({ width: 380, sessionId: "ses_a" });
  assert.ok(texts(tree).includes("Nothing from this session yet"), texts(tree).join(" | "));
  const rebuild2 = find(tree, (n) => n.type === "button" && n.props.text === "Rebuild from folder");
  assert.strictEqual(rebuild2.length, 1, "session empty state has the rebuild button");
  rebuild2[0].props.onPress();
  assert.strictEqual(p2.calls.rebuilds, 1);
});

test("local jobs: retry, recheck, resume and the watch loop never poll them", async () => {
  const snapshot = { kind: "image", model: "m", prompt: "x", options: {} };
  const initial = [
    { provider: "local", jobId: "file:a.png", kind: "image", state: "completed", createdAt: 1, files: ["D:\\a.png"], imported: true },
    // A provider-shaped jobId, so only the provider "local" blocks recheck/retry here.
    { provider: "local", jobId: "task_local", kind: "image", state: "timeout", createdAt: 1, finishedAt: 2, retryRequest: snapshot },
    { provider: "local", jobId: "file:c.png", kind: "image", state: "error", createdAt: 1, finishedAt: 2, retryRequest: snapshot },
    { provider: "local", jobId: "file:d.png", kind: "image", state: "watching", createdAt: 1 },
  ];
  const h = watchHarness(initial);
  for (const id of ["file:a.png", "task_local", "file:c.png", "file:d.png"]) {
    assert.strictEqual(await h.watcher.recheck("local", id), null, "no recheck for " + id);
    assert.strictEqual(h.watcher.retry("local", id), null, "no retry for " + id);
  }
  assert.strictEqual(h.watcher.canRetry({ provider: "local", state: "failed", retryRequest: snapshot }), false);
  assert.strictEqual(watch.canRetry({ provider: "local", state: "failed", retryRequest: snapshot }), false);
  assert.strictEqual(watch.canRecheck({ provider: "local", jobId: "task_1", state: "timeout" }), false);
  h.watcher.resume();
  await h.settle();
  assert.deepStrictEqual(h.polls, [], "no local job is ever polled");
  assert.strictEqual(h.spawned.length, 0, "resume spawns no loop for a local job");
  // Even a direct watch loop exits at once for a local provider.
  await h.watcher._watchLoop("local", "file:d.png");
  assert.deepStrictEqual(h.polls, [], "the loop never polls a local job");
});

test("startup auto-import: once per empty state, never over a non-empty list, with a toast", async () => {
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
  const realNow = Date.now;
  let clock = 5000000;
  const spawned = [];
  const savedTask = global.task;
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
    while (spawned.length > 0) {
      await spawned.shift();
    }
  };
  const listing = "D:\\Media\\nyx-1700000000000-1.png|1700000000000\nD:\\Media\\clip.mp4|1700000001000\n";

  function loadPlugin(values, listingAnswer) {
    const runs = [];
    const toasts = [];
    const ctx = {
      AddMcpTool: () => {},
      AddSettingsPage: () => {},
      AddPanel: () => {},
      AddCodeBlock: () => {},
      AddCommand: () => {},
      CreateEditor: (text) => ({ t: text || "", Text() { return this.t; }, SetText(v) { this.t = v; } }),
      CreateSignal: () => {
        let v = 0;
        return { Fire() { v += 1; }, Version() { return v; } };
      },
      GetService: (name) => {
        if (name === "Process") {
          return {
            RunAsync: async (spec) => {
              runs.push(spec);
              return { ok: true, code: 0, stdout: listingAnswer || "", stderr: "" };
            },
          };
        }
        if (name === "App") {
          return { DownloadsDir: () => "C:\\Users\\me\\Downloads", Route: () => ({ sessionId: "" }) };
        }
        if (name === "Store") {
          return {
            Value: (key, def) => {
              if (!values.has(key)) {
                values.set(key, def);
              }
              return { Get: () => values.get(key), Set: (v) => { values.set(key, v); }, Version: () => 0 };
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
    delete require.cache[require.resolve("../init.js")];
    require("../init.js")(ctx);
    return { runs: runs, toasts: toasts };
  }

  try {
    // Empty list + folder set: the startup rebuild imports the two files once and shows the count.
    const values = new Map();
    values.set("downloadFolder", "D:\\Media");
    values.set("jobs", "[]");
    const first = loadPlugin(values, listing);
    await settle();
    const jobs = JSON.parse(values.get("jobs"));
    assert.strictEqual(jobs.length, 2);
    assert.ok(jobs.every((job) => job.provider === "local" && job.imported === true && job.state === "completed"));
    assert.ok(
      first.toasts.some((toast) => toast[0] === "success" && /2 file\(s\) added/.test(toast[2] || "")),
      JSON.stringify(first.toasts),
    );
    assert.strictEqual(first.runs.filter((run) => run.program === "powershell.exe").length, 2, "one folder listing and one record read");
    // Importing filled the list, so the guard flag was cleared for the next empty state.
    assert.strictEqual(values.get("autoImport"), "");

    // Non-empty list: a fresh plugin load never lists or imports, even with the flag cleared.
    spawned.length = 0;
    const second = loadPlugin(values, listing);
    await settle();
    assert.strictEqual(JSON.parse(values.get("jobs")).length, 2, "no duplicates over a non-empty list");
    assert.strictEqual(second.runs.length, 0, "the folder was not listed over a non-empty list");
    assert.strictEqual(spawned.length, 0, "no auto-import task was spawned");

    // Empty list but the flag says this empty state was already handled: no rebuild.
    values.set("jobs", "[]");
    values.set("autoImport", "done");
    spawned.length = 0;
    const third = loadPlugin(values, listing);
    await settle();
    assert.strictEqual(JSON.parse(values.get("jobs")).length, 0, "the guard prevents a second automatic rebuild");
    assert.strictEqual(third.runs.length, 0, "the folder was not listed again for the same empty state");
    assert.strictEqual(third.toasts.length, 0);
  } finally {
    Module._load = load;
    Date.now = realNow;
    if (savedTask === undefined) {
      delete global.task;
    } else {
      global.task = savedTask;
    }
  }
});
