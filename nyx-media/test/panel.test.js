"use strict";

// The side panel's cards, with @opencode/ui replaced by a recorder: every ui.* call returns a plain node, so the
// test can look for the skeleton, the image, the tracks and the cost without a host. No network, no key.

const panel = require("../lib/panel");
const watch = require("../lib/watch");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (err) {
    failed += 1;
    console.log("FAIL " + name + "\n     " + (err && err.stack ? err.stack : err));
  }
}
function assert(cond, message) {
  if (!cond) {
    throw new Error(message || "assertion failed");
  }
}

// A recording ui: ui.x(props, children) -> { type, props, children }; ui.text(fmt, props, ...values).
function recorder() {
  const handler = {
    get(target, name) {
      if (name === "text") {
        return (fmt, props, ...values) => ({ type: "text", props: props || {}, text: fmt.replace("{1}", String(values[0])) });
      }
      if (name === "shimmer") {
        return (text, props) => ({ type: "shimmer", props: props || {}, text: text });
      }
      if (name === "each") {
        return (items, key, version, build) => items.map(build);
      }
      // ui.icon(name, props): the host's official icons, so the name is recorded with the props.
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
  if (node.type === "virtualList" && !(node.children || []).length) for (let i = 0; i < node.props.count; i += 1) walk(node.props.renderRow(i), visit);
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
function noUndefinedProps(node) {
  walk(node, (n) => {
    for (const key of Object.keys(n.props || {})) {
      assert(n.props[key] !== undefined, `${n.type}.${key} is undefined`);
    }
  });
}

const NOW = 1_800_000_000_000;

function makePanel(jobs, extra) {
  const loaded = new Map();
  const removed = [];
  const adopted = [];
  const deps = Object.assign(
    {
      ui: recorder(),
      images: {
        FromEncoded: (bytes) => {
          loaded.set(bytes, "img:" + bytes);
          return "img:" + bytes;
        },
        State: (id) => ({ status: "loaded", width: 1024, height: 1536 }),
        FromSvg: (svg) => "svg:" + svg.length,
      },
      requestImage: (path, done) => done(path, false, { width: 3000, height: 4500 }),
      theme: { Resolve: () => "#808080ff", IsDark: () => true, Current: () => ({ id: "t" }) },
      system: { Reveal: () => {}, OpenExternal: () => {}, CopyText: () => {} },
      t: (key, args, fallback) => fallback,
      watcher: {
        list: () => jobs,
        remove: (provider, jobId) => removed.push(jobId),
        clearFinished: () => 0,
        adoptSession: (provider, jobId, sessionId) =>
          adopted.push({ provider: provider, jobId: jobId, sessionId: sessionId }),
      },
      changed: { Version: () => 1 },
      clock: { Version: () => 1 },
      now: () => NOW,
      ensureTicker: () => {},
    },
    extra || {},
  );
  return { view: panel.create(deps), loaded, removed, adopted, deps };
}

function render(p, width) {
  return p.view.render({ Memo: (key, version, fn) => fn() }, { width: width || 380 });
}

// A render with a routed session, for the scope chip.
function renderIn(p, props) {
  return p.view.render({ Memo: (key, version, fn) => fn() }, props);
}

// The panel's prefs store: a fake of the host's, kept as plain JSON so a test sees what was written.
function prefsStore(initial) {
  const state = { value: initial ? JSON.parse(JSON.stringify(initial)) : {} };
  return {
    state: state,
    prefs: {
      get: () => JSON.parse(JSON.stringify(state.value)),
      set: (value) => {
        state.value = JSON.parse(JSON.stringify(value));
      },
    },
  };
}

test("helpers: duration, progress, cost, kind, aspect", () => {
  assert(panel.formatDuration(42000) === "0:42", panel.formatDuration(42000));
  assert(panel.formatDuration(3723000) === "1:02:03", panel.formatDuration(3723000));
  const early = panel.progressOf({ kind: "image", createdAt: NOW - 1000 }, NOW);
  const late = panel.progressOf({ kind: "image", createdAt: NOW - 600000 }, NOW);
  assert(early >= 1 && early < 10, "early " + early);
  assert(late <= 99 && late > 90, "late " + late);
  assert(panel.costOf({ provider: "reapi", credits: 10 }) === "$0.010 · 10 cr", panel.costOf({ provider: "reapi", credits: 10 }));
  assert(panel.costOf({ provider: "reapi", credits: 660 }) === "$0.66 · 660 cr");
  assert(panel.costOf({ provider: "cometapi", credits: 3 }) === "3 cr");
  assert(panel.costOf({ provider: "reapi" }) === "");
  assert(panel.kindOf({ files: ["a\\x.mp3"] }) === "music");
  assert(panel.kindOf({ kind: "video" }) === "video");
  assert(watch.aspectOf({ size: "1024x1536" }) === 1.5);
  assert(Math.abs(watch.aspectOf({ aspect_ratio: "16:9" }) - 9 / 16) < 1e-9);
  assert(watch.aspectOf({ quality: "high" }) === undefined);
  assert(panel.fileUrl("C:\\a b\\x.png") === "file:///C:/a%20b/x.png", panel.fileUrl("C:\\a b\\x.png"));
  const w1 = panel.waveHeights("seed", 20);
  const w2 = panel.waveHeights("seed", 20);
  assert(w1.length === 20 && w1.every((v, i) => v === w2[i] && v > 0 && v <= 1), "waveform is stable and in range");
});

test("empty: an invitation, no cards", () => {
  const tree = render(makePanel([]));
  const all = texts(tree);
  assert(all.includes("Nothing generated yet"), all.join(" | "));
  assert(find(tree, (n) => n.props.key && String(n.props.key).startsWith("job:")).length === 0);
  noUndefinedProps(tree);
});

test("watching image: a skeleton the job's shape, a percentage, a shimmer and the elapsed time", () => {
  const job = { provider: "reapi", jobId: "task_1", model: "gpt-image-2.6", kind: "image", state: "watching", createdAt: NOW - 2000, prompt: "a blue apple", aspect: 1.5 };
  const tree = render(makePanel([job]));
  assert(find(tree, (n) => n.type === "shimmer" && n.text === "Creating your image…").length === 1, "shimmer");
  assert(find(tree, (n) => n.type === "progressBar").length === 0, "no bar");
  assert(texts(tree).includes("~4%"), "the estimated percentage: " + texts(tree).join(" | "));
  assert(texts(tree).includes("0:02 · about 0:43 left"), "elapsed and left");
  assert(texts(tree).includes("a blue apple"), "prompt");
  assert(texts(tree).includes("Generating"), "state pill");
  // 380 wide panel, 12 + 12 padding, 8 + 8 inside the card: the media is 340 wide, and its 510 pt of 1.5 aspect
  // are capped at 191, a 16:9 picture as wide as the card.
  const skeleton = find(tree, (n) => n.type === "box" && n.props.fill === "surface-2" && n.props.w === 340);
  assert(skeleton.length === 1 && skeleton[0].props.h === 191, JSON.stringify(skeleton.map((n) => n.props)));
  assert(find(tree, (n) => n.type === "image" && n.props.pin).length === 5, "the glow, the sweep and the three cell layers");
  assert(find(tree, (n) => n.props.icon === "outline-xmark").length === 0, "no dismiss while watching");
  noUndefinedProps(tree);
});

test("reduced motion: the cells about to light do not breathe", () => {
  const job = { provider: "reapi", jobId: "task_rm", model: "gpt-image-2.6", kind: "image", state: "watching", createdAt: NOW - 3000, prompt: "a still", aspect: 1 };
  const opacityAt = (at, reduced) =>
    find(render(makePanel([job], { reducedMotion: () => reduced, now: () => at })), (n) => n.type === "image" && n.props.opacity !== undefined).map((n) => n.props.opacity)[2];
  assert(opacityAt(NOW, true) === opacityAt(NOW + 500, true), "still");
  assert(opacityAt(NOW, false) !== opacityAt(NOW + 500, false), "breathing");
});

test("progress: the provider's percentage wins, the estimate learns from this model's own runs", () => {
  const job = { provider: "reapi", jobId: "n", model: "midjourney", kind: "image", state: "watching", createdAt: NOW - 100000 };
  const run = (s, extra) => Object.assign({ provider: "reapi", model: "midjourney", kind: "image", state: "completed", createdAt: NOW - 9e6, finishedAt: NOW - 9e6 + s * 1000 }, extra);
  const list = [run(190), run(200), run(210), run(5, { model: "other" }), run(5, { imported: true }), run(5000), run(3, { state: "failed" })];
  assert(panel.typicalSeconds(job, list) === 200, "median " + panel.typicalSeconds(job, list));
  const info = panel.progressInfo(job, NOW, list);
  assert(info.percent === 45 && info.measured === false && info.leftS === 100, JSON.stringify(info));
  let last = 0;
  for (let t = 0; t < 3000; t += 5) {
    const p = panel.progressOf(job, job.createdAt + t * 1000, list);
    assert(p >= last && p < 100, "never back, never 100: " + p);
    last = p;
  }
  const measured = Object.assign({}, job, { kind: "video", progress: 30 });
  assert(panel.progressInfo(measured, NOW, list).percent === 30 && panel.progressInfo(measured, NOW, list).measured === true);
  assert(texts(render(makePanel([measured]))).includes("30%"), "a measured percentage has no tilde");
  const late = render(makePanel([Object.assign({}, job, { createdAt: NOW - 600000 })]));
  assert(texts(late).includes("10:00 · longer than usual"), texts(late).join(" | "));
});

test("status phrases: the plain label first, then a seeded walk through the pool that never repeats in a lap", () => {
  const base = { provider: "reapi", jobId: "task_p", model: "gpt-image-2.6", kind: "image", state: "watching" };
  const at = (job, ms) => panel.phraseIndexOf(Object.assign({ createdAt: NOW }, job), NOW + ms);
  assert(at(base, 0) === -1 && at(base, panel.PHRASE_MS - 1) === -1, "the first step is the plain label");
  assert(at(base, panel.PHRASE_MS) >= 0, "the second step is a phrase");
  // Stable between redraws inside one step.
  assert(at(base, panel.PHRASE_MS + 10) === at(base, panel.PHRASE_MS + 3000), "stable inside a step");
  // A lap of 12 steps shows every phrase once, and no two neighbours are equal.
  const seen = new Set();
  for (let step = 1; step <= 12; step += 1) {
    const idx = at(base, step * panel.PHRASE_MS + 1);
    assert(idx >= 0 && idx < panel.PHRASES.image.length, "in range " + idx);
    seen.add(idx);
    assert(idx !== at(base, (step + 1) * panel.PHRASE_MS + 1), "no repeat in a row");
  }
  assert(seen.size === 12, "a lap visits every phrase, got " + seen.size);
  // The order belongs to the job: another id walks another path.
  const other = { jobId: "task_q" };
  let differs = false;
  for (let step = 1; step <= 12; step += 1) {
    differs = differs || at(base, step * panel.PHRASE_MS + 1) !== at(other, step * panel.PHRASE_MS + 1);
  }
  assert(differs, "two jobs do not share one order");
  for (const kind of ["image", "video", "music"]) {
    assert(panel.PHRASES[kind].length === 12, kind + " has 12 phrases");
  }
});

test("status phrases: a running card shows the phrase, in both the card and the chat block", () => {
  const job = { provider: "reapi", jobId: "task_p", model: "gpt-image-2.6", kind: "image", state: "watching", createdAt: NOW - 20000, aspect: 1 };
  const idx = panel.phraseIndexOf(job, NOW);
  assert(idx >= 0, "20 s in, a phrase is due");
  const tree = render(makePanel([job]));
  assert(find(tree, (n) => n.type === "shimmer" && n.text === panel.PHRASES.image[idx]).length === 1, "the phrase " + panel.PHRASES.image[idx]);
  assert(find(tree, (n) => n.type === "shimmer" && n.text === "Creating your image…").length === 0, "the plain label is gone");
  noUndefinedProps(tree);
});

test("locales: every phrase has a key in en and es, and en matches the built-in pool", () => {
  const en = require("../locales/en.json");
  const es = require("../locales/es.json");
  for (const kind of ["image", "video", "music"]) {
    for (let n = 0; n < panel.PHRASES[kind].length; n += 1) {
      const key = "panel.phrase." + kind + "." + n;
      assert(typeof en[key] === "string" && en[key] === panel.PHRASES[kind][n], "en " + key);
      assert(typeof es[key] === "string" && es[key] !== "" && es[key] !== en[key] || n === 0, "es " + key);
    }
  }
});

test("watching music: two track rows with a moving waveform", () => {
  const job = { provider: "reapi", jobId: "task_2", model: "suno-music", kind: "music", state: "watching", createdAt: NOW - 2000 };
  const tree = render(makePanel([job]));
  assert(find(tree, (n) => n.type === "shimmer" && n.text === "Composing your song…").length === 1);
  const rows = find(tree, (n) => n.type === "box" && n.props.h === 56);
  assert(rows.length === 2, "two rows, got " + rows.length);
  noUndefinedProps(tree);
});

test("completed image: the saved file is shown from disk, with the cost and the actions", () => {
  const job = {
    provider: "reapi",
    jobId: "task_3",
    model: "gpt-image-2.6",
    kind: "image",
    state: "completed",
    createdAt: NOW - 50000,
    finishedAt: NOW - 10000,
    credits: 10,
    folder: "D:\\out",
    files: ["D:\\out\\reapi-task_3.png"],
  };
  const p = makePanel([job]);
  const tree = render(p);
  const img = find(tree, (n) => n.type === "image" && n.props.image === "img:D:\\out\\reapi-task_3.png");
  assert(img.length === 1, "the image");
  assert(img[0].props.fit === "cover");
  assert(img[0].props.h === 191, "the image's height is capped: " + img[0].props.h);
  assert(texts(tree).includes("$0.010 · 10 cr"), texts(tree).join(" | "));
  assert(texts(tree).includes("Ready"));
  assert(texts(tree).some((t) => t.endsWith("0:40")), "duration from created to finished");
  const dismiss = find(tree, (n) => n.type === "iconButton" && n.props.label === "Remove from the list");
  assert(dismiss.length === 1 && dismiss[0].props.icon === "outline-xmark", JSON.stringify(dismiss.map((n) => n.props)));
  dismiss[0].props.onPress();
  assert(p.removed[0] === "task_3", "dismiss removes the job");
  noUndefinedProps(tree);
});

test("completed image, read in the background and handed to the host as bytes; no tooltip on the prompt", () => {
  const job = {
    provider: "reapi", jobId: "task_5", kind: "image", state: "completed",
    createdAt: NOW, finishedAt: NOW + 1000, prompt: "a long prompt", files: ["D:\\out\\x.png"],
  };
  const requests = [];
  let refreshed = 0;
  const p = makePanel([job], {
    images: {
      FromEncoded: (bytes) => "encoded:" + bytes,
      State: () => ({ status: "loaded", width: 100, height: 100 }),
      FromSvg: () => "svg",
    },
    requestImage: (path, done) => requests.push({ path, done }),
    refresh: () => (refreshed += 1),
  });
  let tree = render(p);
  assert(requests.length === 1 && requests[0].path === "D:\\out\\x.png", "one read requested");
  assert(!texts(tree).some((t) => t.includes("no file was saved")), "pending is a skeleton, not an error");
  render(p);
  assert(requests.length === 1, "not requested twice");
  requests[0].done("AAAA");
  assert(refreshed === 1, "the panel redraws when it lands");
  tree = render(p);
  assert(find(tree, (n) => n.type === "image" && n.props.image === "encoded:AAAA").length === 1, "shown");
  assert(find(tree, (n) => n.props.help === "a long prompt").length === 0, "no prompt tooltip");
  assert(texts(tree).includes("Image"), "a job without a model is titled by its kind");
  assert(texts(tree).includes("reAPI"), "a 1 s run time is not shown");
  noUndefinedProps(tree);
});

test("completed image, nothing readable: says it is saved but cannot be previewed", () => {
  const job = { provider: "reapi", jobId: "task_6", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\y.png"] };
  const p = makePanel([job], {
    images: { FromEncoded: () => "d", State: () => ({ status: "failed" }), FromSvg: () => "svg" },
    requestImage: (path, done) => done(null),
  });
  const tree = render(p);
  assert(texts(tree).some((t) => t.startsWith("Saved, but it cannot be previewed")), texts(tree).join(" | "));
});

test("completed music: one row per MP3 with play and reveal", () => {
  const job = {
    provider: "reapi",
    jobId: "task_4",
    model: "suno-music",
    kind: "music",
    state: "completed",
    createdAt: NOW - 90000,
    finishedAt: NOW,
    credits: 66,
    files: ["D:\\out\\a.mp3", "D:\\out\\b.mp3"],
  };
  const played = [];
  const revealed = [];
  const p = makePanel([job], {
    system: { Reveal: (path) => revealed.push(path), CopyText: () => {} },
    playAudio: (path) => {
      played.push(path);
      return true;
    },
  });
  const tree = render(p);
  assert(texts(tree).includes("Track 1") && texts(tree).includes("Track 2"));
  assert(texts(tree).includes("$0.066 · 66 cr"), texts(tree).join(" | "));
  const play = find(tree, (n) => n.props.role === "button" && n.props.label === "Play");
  assert(play.length === 2, "two play buttons");
  play[1].props.onPress();
  assert(played[0] === "D:\\out\\b.mp3", played[0]);
  find(tree, (n) => n.type === "iconButton" && n.props.label === "Show in folder")[0].props.onPress();
  assert(revealed[0] === "D:\\out\\a.mp3", revealed[0]);
  noUndefinedProps(tree);
});

test("music: the playing track shows pause, its time and the played part; the other one keeps play", () => {
  const job = {
    provider: "reapi", jobId: "task_4", kind: "music", state: "completed", createdAt: NOW, finishedAt: NOW,
    files: ["D:\\out\\a.mp3", "D:\\out\\b.mp3"],
  };
  let status = "playing";
  const p = makePanel([job], {
    playAudio: () => true,
    audioActive: () => job.files[1],
    audioState: (path) => (path === job.files[1] ? { status: status, time: 15, duration: 60 } : { status: "idle", time: 0, duration: 0 }),
  });
  const labels = (tree) => find(tree, (n) => n.props.role === "button" && ["Play", "Pause"].includes(n.props.label)).map((n) => n.props.label);
  let tree = render(p);
  assert(labels(tree).join() === "Play,Pause", labels(tree).join());
  assert(texts(tree).includes("0:15 / 1:00"), texts(tree).join(" | "));
  assert(find(tree, (n) => n.type === "box" && n.props.w === 3 && n.props.fill === "surface-4").length > 0, "the rest is dimmed");
  noUndefinedProps(tree);
  status = "paused";
  tree = render(p);
  assert(labels(tree).join() === "Play,Play", labels(tree).join());
  assert(texts(tree).includes("0:15 / 1:00"), "a paused track keeps its place");
});

test("failed and timeout: a tinted box with the reason", () => {
  const jobs = [
    { provider: "reapi", jobId: "f1", state: "failed", createdAt: NOW - 1000, finishedAt: NOW, error: "content policy" },
    { provider: "cometapi", jobId: "f2", state: "timeout", createdAt: NOW - 1000, finishedAt: NOW, error: "still not finished" },
  ];
  const tree = render(makePanel(jobs));
  assert(find(tree, (n) => n.props.fill === "status-danger-bg").length >= 1);
  assert(find(tree, (n) => n.props.fill === "status-warning-bg").length >= 1);
  assert(texts(tree).includes("content policy"));
  noUndefinedProps(tree);
});

test("completed without a file: says so instead of an empty card", () => {
  const job = { provider: "reapi", jobId: "n1", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, downloadError: "exit 35" };
  const tree = render(makePanel([job]));
  assert(texts(tree).includes("Not saved: exit 35"), texts(tree).join(" | "));
});

test("newest first, and the header counts", () => {
  const jobs = [
    { provider: "reapi", jobId: "old", state: "completed", createdAt: NOW - 9000, finishedAt: NOW },
    { provider: "reapi", jobId: "new", kind: "image", state: "watching", createdAt: NOW - 1000 },
  ];
  const tree = render(makePanel(jobs));
  const keys = find(tree, (n) => n.props.key && String(n.props.key).startsWith("job:")).map((n) => n.props.key);
  assert(keys[0] === "job:reapi:new" && keys[1] === "job:reapi:old", keys.join(","));
  assert(texts(tree).includes("1 in progress · 1 finished"), texts(tree).join(" | "));
});

test("official icons: the host's names in the theme's tokens, and no drawn glyph", () => {
  const jobs = [
    { provider: "reapi", jobId: "i1", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\i1.png"] },
    { provider: "reapi", jobId: "m1", kind: "music", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\m1.mp3"] },
    { provider: "reapi", jobId: "v1", kind: "video", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\v1.mp4"] },
    { provider: "reapi", jobId: "f1", state: "failed", createdAt: NOW, finishedAt: NOW, error: "content policy" },
  ];
  const tree = render(makePanel(jobs));
  const icons = find(tree, (n) => n.type === "icon");
  const names = icons.map((n) => n.props.name);
  for (const name of ["outline-photo", "outline-audio", "outline-video", "outline-hexagonal-warning", "play"]) {
    assert(names.includes(name), "missing icon " + name + ": " + names.join(", "));
  }
  // The actions keep a named icon on their buttons, not a drawn glyph.
  const buttonIcons = find(tree, (n) => n.type === "iconButton").map((n) => n.props.icon);
  const clear = find(tree, (n) => n.type === "iconButton" && n.props.label === "Remove finished jobs");
  assert(clear.length === 1 && clear[0].props.icon === "outline-trash", "the header clear uses outline-trash, not a close icon");
  for (const name of ["folder", "outline-copy", "outline-xmark", "outline-trash"]) {
    assert(buttonIcons.includes(name), "missing action icon " + name + ": " + buttonIcons.join(", "));
  }
  assert(find(tree, (n) => n.type === "iconButton" && n.props.icon === "close").length === 0, "no self-named close icon");
  assert(find(tree, (n) => n.type === "iconButton" && n.props.icon === "trash").length === 0, "no self-named trash icon");
  const tokens = ["icon-base", "icon-weak", "icon-on-accent", "status-danger", "status-warning"];
  for (const icon of icons) {
    assert(tokens.includes(icon.props.color), "icon " + icon.props.name + " has color " + icon.props.color);
    assert(typeof icon.props.size === "number" && icon.props.size > 0, "icon size");
  }
  // No self-drawn glyph: the only SVG image left is the skeleton's sweep, and no job here is watching.
  assert(find(tree, (n) => n.type === "image" && String(n.props.image).startsWith("svg:")).length === 0, "no SVG glyph");
  noUndefinedProps(tree);
});

test("empty state: the host's photo icon", () => {
  const tree = render(makePanel([]));
  const icons = find(tree, (n) => n.type === "icon" && n.props.name === "outline-photo");
  assert(icons.length === 1, "one photo icon, got " + icons.length);
  assert(icons[0].props.color === "icon-weak", String(icons[0].props.color));
});

test("delete: a trash button asks inside the card, and the job leaves only when done(true)", () => {
  const job = {
    provider: "reapi",
    jobId: "d1",
    kind: "image",
    state: "completed",
    createdAt: NOW,
    finishedAt: NOW,
    files: ["D:\\out\\a.png", "D:\\out\\b.png"],
  };
  const calls = [];
  let refreshed = 0;
  const p = makePanel([job], {
    deleteFiles: (paths, done) => calls.push({ paths: paths.slice(), done: done }),
    refresh: () => (refreshed += 1),
  });
  let tree = render(p);
  const trash = () => find(tree, (n) => n.type === "iconButton" && n.props.label === "Delete files");
  assert(!texts(tree).some((t) => t.startsWith("Move 2 file(s)")), "no confirm row before asking");
  assert(trash().length === 1, "one delete action on the card");
  trash()[0].props.onPress();
  assert(refreshed === 1, "asking redraws the card");
  tree = render(p);
  assert(texts(tree).includes("Move 2 file(s) to the Recycle Bin?"), texts(tree).join(" | "));
  assert(calls.length === 0, "nothing is deleted before the confirm");
  assert(p.removed.length === 0, "the job stays before the confirm");
  const cancel = find(tree, (n) => n.type === "button" && n.props.text === "Cancel");
  assert(cancel.length === 1, "a cancel button");
  cancel[0].props.onPress();
  tree = render(p);
  assert(!texts(tree).some((t) => t.startsWith("Move 2 file(s)")), "cancel closes the row");
  assert(calls.length === 0 && p.removed.length === 0, "cancel deletes nothing");
  // Confirm: the job's own files go to deps.deleteFiles, and the job leaves only when it reports ok.
  trash()[0].props.onPress();
  tree = render(p);
  const yes = find(tree, (n) => n.type === "button" && n.props.text === "Move to Recycle Bin");
  assert(yes.length === 1, "a move-to-recycle-bin button");
  yes[0].props.onPress();
  assert(calls.length === 1, "one deletion");
  assert(
    calls[0].paths.length === 2 && calls[0].paths[0] === "D:\\out\\a.png" && calls[0].paths[1] === "D:\\out\\b.png",
    JSON.stringify(calls[0].paths),
  );
  assert(p.removed.length === 0, "not removed until done(true)");
  calls[0].done(false);
  assert(p.removed.length === 0, "a refused deletion keeps the job");
  // A second confirm, this time accepted.
  tree = render(p);
  trash()[0].props.onPress();
  tree = render(p);
  find(tree, (n) => n.type === "button" && n.props.text === "Move to Recycle Bin")[0].props.onPress();
  assert(calls.length === 2, "asked again");
  calls[1].done(true);
  assert(p.removed.length === 1 && p.removed[0] === "d1", "done(true) removes the job");
});

test("delete: only a finished job with saved files can be deleted", () => {
  const jobs = [
    { provider: "reapi", jobId: "w1", kind: "image", state: "watching", createdAt: NOW, files: ["D:\\out\\w.png"] },
    { provider: "reapi", jobId: "c1", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW },
  ];
  const tree = render(makePanel(jobs));
  assert(find(tree, (n) => n.type === "iconButton" && n.props.label === "Delete files").length === 0, "no delete action");
});

test("code block: a watching job draws the same card, skeleton and all", () => {
  const job = { provider: "reapi", jobId: "cb1", kind: "image", state: "watching", createdAt: NOW - 20000, aspect: 1 };
  const p = makePanel([job]);
  const tree = p.view.renderCodeBlock(
    { Memo: (key, version, fn) => fn() },
    { code: '{"provider":"reapi","jobId":"cb1"}', language: "nyx-media" },
  );
  assert(tree && typeof tree === "object", "a node instead of the code");
  assert(find(tree, (n) => n.type === "shimmer").length >= 1, "the skeleton's shimmer");
  assert(texts(tree).includes("Generating"), texts(tree).join(" | "));
  assert(panel.cardBlock("reapi", "task_1") === '```nyx-media\n{"provider":"reapi","jobId":"task_1"}\n```', panel.cardBlock("reapi", "task_1"));
  assert(panel.parseJobRef('{"provider":"reapi","jobId":"x"}').jobId === "x");
  noUndefinedProps(tree);
});

test("code block: a completed job shows its photos and one line about them", () => {
  const job = {
    provider: "reapi",
    jobId: "cb2",
    kind: "image",
    state: "completed",
    createdAt: NOW - 50000,
    finishedAt: NOW - 10000,
    credits: 10,
    files: ["D:\\out\\cb2.png"],
  };
  const p = makePanel([job]);
  const tree = p.view.renderCodeBlock(
    { Memo: (key, version, fn) => fn() },
    { code: '{"provider":"reapi","jobId":"cb2"}', language: "nyx-media", streaming: false },
  );
  assert(find(tree, (n) => n.type === "image" && n.props.image === "img:D:\\out\\cb2.png").length === 1, "the photo");
  assert(texts(tree).some((t) => t.includes("reAPI")), texts(tree).join(" | "));
  noUndefinedProps(tree);
});

test("code block: a half-written block keeps the code while it streams", () => {
  const p = makePanel([]);
  const view = { Memo: (key, version, fn) => fn() };
  assert(
    p.view.renderCodeBlock(view, { code: '{"provider":"reapi","jobId":"ta', streaming: true }) === null,
    "a half-written block keeps the code",
  );
  assert(p.view.renderCodeBlock(view, { code: "", streaming: true }) === null, "an empty block keeps the code");
});

test("code block: an unknown job is a quiet row, and invalid JSON keeps the code", () => {
  const p = makePanel([{ provider: "reapi", jobId: "other", kind: "image", state: "watching", createdAt: NOW }]);
  const view = { Memo: (key, version, fn) => fn() };
  const tree = p.view.renderCodeBlock(view, { code: '{"provider":"reapi","jobId":"missing"}', language: "nyx-media" });
  assert(texts(tree).includes("Job not found in this app"), texts(tree).join(" | "));
  assert(p.view.renderCodeBlock(view, { code: "not json", streaming: false }) === null, "invalid JSON keeps the code");
  assert(p.view.renderCodeBlock(view, { code: "[]", streaming: false }) === null, "an array is not a job block");
  assert(p.view.renderCodeBlock(view, { code: '{"provider":"reapi"}', streaming: false }) === null, "an incomplete ref keeps the code");
  assert(p.view.renderCodeBlock(view, {}) === null, "no code keeps the code");
  noUndefinedProps(tree);
});

test("watcher: track keeps the prompt and the aspect; remove and clearFinished keep running jobs", () => {
  let stored = [];
  const w = watch.create({
    store: { get: () => JSON.parse(JSON.stringify(stored)), set: (list) => (stored = list) },
    sleep: async () => {},
    spawn: () => {},
    now: () => NOW,
    poll: async () => ({ status: "processing" }),
    finish: async () => ({}),
    notify: () => {},
  });
  w.track({ provider: "reapi", jobId: "a", kind: "image", prompt: "x".repeat(500), aspect: 1.5 });
  w.track({ provider: "reapi", jobId: "b", kind: "image" });
  assert(stored[0].prompt.length === watch.PROMPT_MAX && stored[0].aspect === 1.5);
  assert(w.remove("reapi", "a") === false, "a watching job is kept");
  stored[1].state = "completed";
  assert(w.remove("reapi", "b") === true && stored.length === 1);
  stored.push({ provider: "reapi", jobId: "c", state: "failed", createdAt: NOW });
  assert(w.clearFinished() === 1 && stored.length === 1 && stored[0].jobId === "a");
});

test("compact cards: a tall image is capped at 16:9 of its card, and its prompt at two lines", () => {
  const job = {
    provider: "reapi",
    jobId: "tall",
    kind: "image",
    model: "gpt-image-2.6",
    state: "completed",
    createdAt: NOW - 5000,
    finishedAt: NOW,
    prompt: "a very tall poster ".repeat(20),
    files: ["D:\\out\\tall.png"],
  };
  const tree = render(makePanel([job]));
  const img = find(tree, (n) => n.type === "image" && n.props.image === "img:D:\\out\\tall.png");
  assert(img.length === 1, "the image");
  assert(img[0].props.h === 191, "the media is capped: " + img[0].props.h);
  assert(img[0].props.w === 340 && img[0].props.fit === "cover" && img[0].props.radius === 12, JSON.stringify(img[0].props));
  const prompt = find(tree, (n) => n.type === "box" && n.props.maxH === 36 && n.props.clip === true);
  assert(prompt.length === 1, "the prompt keeps two lines of 18 pt");
  noUndefinedProps(tree);
});

test("views: cards, grid and list come from the header toggles", () => {
  const jobs = [
    { provider: "reapi", jobId: "g1", kind: "image", model: "gpt-image", state: "completed", createdAt: NOW - 5000, finishedAt: NOW, prompt: "a red fox", files: ["D:\\out\\g1.png"] },
    { provider: "reapi", jobId: "g2", kind: "video", model: "seedance", state: "completed", createdAt: NOW - 9000, finishedAt: NOW, prompt: "a wave", files: ["D:\\out\\g2.mp4"] },
    { provider: "reapi", jobId: "g3", kind: "music", model: "suno", state: "watching", createdAt: NOW - 3000 },
  ];
  const store = prefsStore();
  const opened = [];
  const revealed = [];
  const p = makePanel(jobs, {
    prefs: store.prefs,
    system: { Reveal: (path) => revealed.push(path), OpenExternal: (url) => opened.push(url), CopyText: () => {} },
  });
  let tree = render(p);
  const toggles = find(
    tree,
    (n) => n.type === "iconButton" && Object.values(panel.VIEW_ICON).includes(n.props.icon),
  );
  assert(toggles.length === 5, "five view toggles, got " + toggles.length);
  assert(toggles.find((n) => n.props.icon === "view-cards").props.pressed === true, "cards is the default");
  assert(texts(tree).filter((t) => /^~\d+%$/.test(t)).length === 1, "the cards' skeleton percentage");

  toggles.find((n) => n.props.icon === "view-grid").props.onPress();
  tree = render(p);
  assert(store.state.value.view === "grid", JSON.stringify(store.state.value));
  const tiles = find(tree, (n) => n.type === "box" && n.props.key && String(n.props.key).startsWith("job:"));
  assert(tiles.length === 3, "one tile per job, got " + tiles.length);
  assert(tiles[0].props.w === 174, "two columns at 380: " + tiles[0].props.w);
  assert(texts(tree).filter((t) => /^~\d+%$/.test(t)).length === 1, "the grid's percentage");
  const gridIcons = find(tree, (n) => n.type === "icon").map((n) => n.props.name);
  for (const name of ["outline-video", "outline-audio"]) {
    assert(gridIcons.includes(name), "the kind icon " + name + ": " + gridIcons.join(", "));
  }
  assert(find(tree, (n) => n.type === "box" && n.props.revealOnHover === true).length === 6, "actions, check and heart on hover");
  const wide = render(p, 560);
  const wideTiles = find(wide, (n) => n.type === "box" && n.props.key && String(n.props.key).startsWith("job:"));
  assert(wideTiles.length === 3 && wideTiles[0].props.w === 173, "three columns from 520: " + (wideTiles[0] && wideTiles[0].props.w));

  find(tree, (n) => n.type === "iconButton" && n.props.icon === "bullet-list")[0].props.onPress();
  tree = render(p);
  assert(store.state.value.view === "list", JSON.stringify(store.state.value));
  const rows = find(tree, (n) => n.type === "row" && n.props.key && String(n.props.key).startsWith("job:"));
  assert(rows.length === 3, "three dense rows, got " + rows.length);
  assert(find(tree, (n) => n.type === "image" && n.props.w === 48 && n.props.h === 48 && !n.props.pin).length === 1, "a 48 pt thumbnail");
  assert(texts(tree).filter((t) => /^~\d+%$/.test(t)).length === 1, "the list's percentage");
  const words = texts(tree);
  assert(words.includes("gpt-image") && words.includes("seedance") && words.includes("suno"), "model names: " + words.join(" | "));
  const prompt = find(tree, (n) => n.type === "text" && n.text === "a red fox");
  assert(prompt.length === 1 && prompt[0].props.truncate === true, "a one-line prompt");
  assert(words.includes("Ready") && words.includes("Generating"), "status pills");
  // The video's tile is its play button in the list, as in the grid and on a card.
  const playTile = find(tree, (n) => n.props.role === "button" && n.props.label === "Play");
  assert(playTile.length === 1, "one play tile, got " + playTile.length);
  playTile[0].props.onPress();
  assert(revealed[0] === "D:\\out\\g2.mp4", revealed[0]);
  assert(opened.length === 0, "a file: URL is never sent to OpenExternal");
  noUndefinedProps(tree);
});

test("kind filter: chips count each kind, hide the empty ones, and filter the view", () => {
  const jobs = [
    { provider: "reapi", jobId: "k1", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\k1.png"] },
    { provider: "reapi", jobId: "k2", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\k2.png"] },
    { provider: "reapi", jobId: "k3", kind: "video", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\k3.mp4"] },
  ];
  const store = prefsStore();
  const p = makePanel(jobs, { prefs: store.prefs });
  let tree = render(p);
  const words = texts(tree);
  for (const label of ["All 3", "Images 2", "Video 1"]) {
    assert(words.includes(label), "chip " + label + ": " + words.join(" | "));
  }
  assert(!words.some((word) => word.startsWith("Music")), "a chip with no items is hidden: " + words.join(" | "));

  find(tree, (n) => n.props.label === "Images 2")[0].props.onPress();
  assert(store.state.value.kind === "image", JSON.stringify(store.state.value));
  tree = render(p);
  const keys = find(tree, (n) => n.props.key && String(n.props.key).startsWith("job:")).map((n) => n.props.key);
  assert(keys.length === 2 && !keys.includes("job:reapi:k3"), keys.join(","));
  assert(texts(tree).includes("Video 1"), "the counts are of the scope, not of the filter");

  const empty = render(makePanel(jobs, { prefs: prefsStore({ kind: "music" }).prefs }));
  assert(texts(empty).includes("No jobs match this view."), texts(empty).join(" | "));
  noUndefinedProps(tree);
});

test("prefs: the view, the kind filter and the scope survive a new panel", () => {
  const jobs = [
    { provider: "reapi", jobId: "p1", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, sessionId: "ses_a" },
    { provider: "reapi", jobId: "p2", kind: "video", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\p2.mp4"], sessionId: "ses_a" },
  ];
  const store = prefsStore();
  const first = makePanel(jobs, { prefs: store.prefs });
  const routed = { width: 380, sessionId: "ses_a" };
  let tree = renderIn(first, routed);
  find(tree, (n) => n.type === "iconButton" && n.props.icon === "view-grid")[0].props.onPress();
  tree = renderIn(first, routed);
  find(tree, (n) => n.props.label === "Video 1")[0].props.onPress();
  find(tree, (n) => n.props.label === "This session")[0].props.onPress();
  assert(
    store.state.value.view === "grid" && store.state.value.kind === "video" && store.state.value.scope === "all",
    JSON.stringify(store.state.value),
  );

  const second = makePanel(jobs, { prefs: store.prefs });
  tree = renderIn(second, routed);
  const before = store.state.value;
  const pressed = find(tree, (n) => n.type === "iconButton" && n.props.pressed === true).map((n) => n.props.icon);
  assert(pressed.length === 1 && pressed[0] === "view-grid", pressed.join(","));
  const tiles = find(tree, (n) => n.type === "box" && n.props.key && String(n.props.key).startsWith("job:"));
  assert(tiles.length === 1 && tiles[0].props.key === "job:reapi:p2", JSON.stringify(tiles.map((n) => n.props.key)));
  const session = find(tree, (n) => n.props.label === "This session");
  assert(session.length === 1 && session[0].props.fill === "surface-1", "every session is the saved scope");
  assert(JSON.stringify(store.state.value) === JSON.stringify(before), "reading the prefs writes nothing");
  noUndefinedProps(tree);
});

test("scope: each job keeps its session, This session is the default, and All shows the rest", () => {
  let stored = [];
  const w = watch.create({
    store: { get: () => JSON.parse(JSON.stringify(stored)), set: (list) => (stored = list) },
    sleep: async () => {},
    spawn: () => {},
    now: () => NOW,
    poll: async () => ({ status: "processing" }),
    finish: async () => ({}),
    notify: () => {},
  });
  w.track({ provider: "reapi", jobId: "s1", kind: "image", sessionId: "ses_a" });
  w.track({ provider: "reapi", jobId: "s0", kind: "image" });
  assert(stored[0].sessionId === "ses_a", JSON.stringify(stored[0]));
  assert(stored[1].sessionId === undefined, "a job tracked without a session keeps none");

  const jobs = [
    { provider: "reapi", jobId: "s1", kind: "image", state: "watching", createdAt: NOW - 1000, sessionId: "ses_a" },
    { provider: "reapi", jobId: "s2", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, sessionId: "ses_b" },
    { provider: "reapi", jobId: "old", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW },
  ];
  const store = prefsStore();
  const p = makePanel(jobs, { prefs: store.prefs });
  const routed = { width: 380, sessionId: "ses_a" };
  let tree = renderIn(p, routed);
  let keys = find(tree, (n) => n.props.key && String(n.props.key).startsWith("job:")).map((n) => n.props.key);
  assert(keys.length === 1 && keys[0] === "job:reapi:s1", keys.join(","));
  const sessionChip = find(tree, (n) => n.props.label === "This session");
  assert(sessionChip.length === 1 && sessionChip[0].props.fill === "accent-subtle", "This session is on by default");
  find(tree, (n) => n.props.label === "This session")[0].props.onPress();
  assert(store.state.value.scope === "all", JSON.stringify(store.state.value));
  tree = renderIn(p, routed);
  keys = find(tree, (n) => n.props.key && String(n.props.key).startsWith("job:")).map((n) => n.props.key);
  assert(keys.length === 3, "All shows every job, the ones without a session included: " + keys.join(","));

  // No routed session: the toggle is left out and everything shows.
  tree = render(p);
  assert(find(tree, (n) => n.props.label === "This session").length === 0, "no scope toggle without a session");
  keys = find(tree, (n) => n.props.key && String(n.props.key).startsWith("job:")).map((n) => n.props.key);
  assert(keys.length === 3, keys.join(","));

  // Fresh prefs and a routed session: only that session's jobs.
  tree = renderIn(makePanel(jobs, { prefs: prefsStore().prefs }), routed);
  keys = find(tree, (n) => n.props.key && String(n.props.key).startsWith("job:")).map((n) => n.props.key);
  assert(keys.length === 1 && keys[0] === "job:reapi:s1", keys.join(","));
});

test("grid: delete confirms on the tile, and the actions keep working", () => {
  const job = {
    provider: "reapi",
    jobId: "gd1",
    kind: "image",
    state: "completed",
    createdAt: NOW,
    finishedAt: NOW,
    files: ["D:\\out\\a.png"],
  };
  const calls = [];
  const p = makePanel([job], {
    prefs: prefsStore({ view: "grid" }).prefs,
    deleteFiles: (paths, done) => calls.push({ paths: paths.slice(), done: done }),
  });
  let tree = render(p);
  const trash = find(tree, (n) => n.type === "iconButton" && n.props.label === "Delete files");
  assert(trash.length === 1, "a delete action on the tile");
  trash[0].props.onPress();
  tree = render(p);
  assert(texts(tree).includes("Move 1 file(s) to the Recycle Bin?"), texts(tree).join(" | "));
  assert(calls.length === 0, "nothing is deleted before the confirm");
  const yes = find(tree, (n) => n.type === "button" && n.props.text === "Move to Recycle Bin");
  assert(yes.length === 1, "the confirm's button");
  yes[0].props.onPress();
  assert(calls.length === 1 && calls[0].paths[0] === "D:\\out\\a.png", JSON.stringify(calls[0] && calls[0].paths));
  calls[0].done(true);
  assert(p.removed[0] === "gd1", "the tile leaves once the files are gone");
  const copy = find(tree, (n) => n.type === "iconButton" && n.props.label === "Copy job id");
  assert(copy.length === 1, "a copy action on the tile");
  copy[0].props.onPress();
  noUndefinedProps(tree);
});

test("views: each toggle has its own icon, shipped with the plugin, and the non-official names are gone", () => {
  const fs = require("fs");
  const path = require("path");
  const root = path.join(__dirname, "..");
  const icons = Object.values(panel.VIEW_ICON);
  assert(new Set(icons).size === 5, JSON.stringify(icons));
  // The app's own layout icons mean the panel's position, in the selector right above these.
  assert(!icons.some((name) => /^(layout-|split|monitor|outline-photo)/.test(name)), JSON.stringify(icons));
  for (const name of icons.filter((one) => one.startsWith("view-"))) assert(fs.existsSync(path.join(root, "icons", name + ".svg")), name);
  for (const file of ["lib/panel.js", "init.js", "locales/en.json", "locales/es.json"]) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    assert(!source.includes("playground-grid"), file + " still names the non-official icon");
    assert(!source.includes("media-play"), file + " still names the non-official icon");
  }
});

test("code block: the job is adopted into the message's session, once per job", () => {
  const jobs = [
    { provider: "reapi", jobId: "old", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\old.png"] },
    { provider: "reapi", jobId: "kept", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, sessionId: "ses_other" },
  ];
  const p = makePanel(jobs);
  const view = { Memo: (key, version, fn) => fn() };
  const code = (jobId) => ({ code: `{"provider":"reapi","jobId":"${jobId}"}`, language: "nyx-media", streaming: false });
  p.view.renderCodeBlock(view, Object.assign(code("old"), { sessionId: "ses_a" }));
  assert(
    p.adopted.length === 1 && p.adopted[0].provider === "reapi" && p.adopted[0].jobId === "old" && p.adopted[0].sessionId === "ses_a",
    JSON.stringify(p.adopted),
  );
  p.view.renderCodeBlock(view, Object.assign(code("old"), { sessionId: "ses_a" }));
  assert(p.adopted.length === 1, "only once per job: " + p.adopted.length);
  p.view.renderCodeBlock(view, Object.assign(code("kept"), { sessionId: "ses_a" }));
  assert(p.adopted.length === 1, "a job that already has a session is never adopted");
  p.view.renderCodeBlock(view, code("old"));
  assert(p.adopted.length === 1, "no session prop, no adoption");
});

test("session scope: no job from this session yet invites the other sessions", () => {
  const jobs = [
    { provider: "reapi", jobId: "o1", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, sessionId: "ses_b" },
    { provider: "reapi", jobId: "o2", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\o2.png"] },
  ];
  const store = prefsStore();
  const p = makePanel(jobs, { prefs: store.prefs });
  const routed = { width: 380, sessionId: "ses_a" };
  let tree = renderIn(p, routed);
  const words = texts(tree);
  assert(words.includes("Nothing from this session yet"), words.join(" | "));
  assert(words.includes("2 jobs from other sessions"), words.join(" | "));
  assert(!words.some((word) => word.startsWith("Everything")), "no kind chip row with nothing in scope: " + words.join(" | "));
  const showAll = find(tree, (n) => n.type === "button" && n.props.text === "Show all sessions");
  assert(showAll.length === 1, "the Show all sessions button");
  showAll[0].props.onPress();
  assert(store.state.value.scope === "all", JSON.stringify(store.state.value));
  tree = renderIn(p, routed);
  const keys = find(tree, (n) => n.props.key && String(n.props.key).startsWith("job:")).map((n) => n.props.key);
  assert(keys.length === 2, keys.join(","));
  assert(texts(tree).includes("All 2"), texts(tree).join(" | "));
  noUndefinedProps(tree);
});

test("approval: a static card with the options, the note and Generate/Cancel wired to deps", () => {
  const job = {
    provider: "reapi",
    jobId: "draft-abc1",
    draftId: "draft-abc1",
    model: "gpt-image-2.6",
    kind: "image",
    state: "approval",
    createdAt: NOW - 1000,
    prompt: "a blue apple",
    aspect: 1.5,
    request: {
      kind: "image",
      model: "gpt-image-2.6",
      prompt: "a blue apple, a full prompt",
      options: { size: "1024x1536", aspect_ratio: "2:3", duration: 5, version: "v6", speed: "fast", quality: "high" },
    },
  };
  const approved = [];
  const cancelled = [];
  const p = makePanel([job], {
    approve: (one) => approved.push(one),
    cancel: (one) => cancelled.push(one),
  });
  const tree = render(p);
  const words = texts(tree);
  assert(words.includes("gpt-image-2.6"), words.join(" | "));
  assert(words.includes("Awaiting approval"), words.join(" | "));
  assert(words.includes("a blue apple"), words.join(" | "));
  assert(
    words.includes("quality high · size 1024x1536 · aspect_ratio 2:3 · duration 5 · version v6 · speed fast"),
    words.join(" | "),
  );
  assert(words.includes("Nothing is charged until you press Generate."), words.join(" | "));
  // The still picture: the job's shape (340 wide, its 1.5 aspect capped at the card's 191), no animation at all.
  const tile = find(tree, (n) => n.type === "box" && n.props.fill === "surface-2" && n.props.w === 340 && n.props.h === 191);
  assert(tile.length === 1 && tile[0].children[0].props.name === "outline-photo" && tile[0].children[0].props.size === 28, JSON.stringify(tile.map((n) => n.props)));
  assert(find(tree, (n) => n.type === "shimmer").length === 0, "no shimmer while awaiting approval");
  assert(!texts(tree).some((t) => /^~?\d+%$/.test(t)), "no percentage while awaiting approval");
  const buttons = find(tree, (n) => n.type === "button");
  assert(buttons.length === 2, "exactly the Cancel and Generate buttons, got " + buttons.length);
  assert(buttons[0].props.text === "Cancel" && buttons[0].props.variant === "ghost", JSON.stringify(buttons[0].props));
  assert(buttons[1].props.text === "Generate" && buttons[1].props.variant === "primary", JSON.stringify(buttons[1].props));
  buttons[1].props.onPress();
  assert(approved.length === 1 && approved[0] === job, "Generate approves this job");
  buttons[0].props.onPress();
  assert(cancelled.length === 1 && cancelled[0] === job, "Cancel cancels this job");
  noUndefinedProps(tree);
});

test("sending: the running skeleton with a percentage and the elapsed time, and no buttons", () => {
  const job = {
    provider: "reapi",
    jobId: "draft-snd1",
    draftId: "draft-snd1",
    model: "gpt-image-2.6",
    kind: "image",
    state: "sending",
    createdAt: NOW - 1000,
    prompt: "a blue apple",
    aspect: 1,
    request: { kind: "image", model: "gpt-image-2.6", prompt: "a blue apple", options: {} },
  };
  const tree = render(makePanel([job], { approve: () => {}, cancel: () => {} }));
  assert(texts(tree).includes("Sending…"), texts(tree).join(" | "));
  assert(find(tree, (n) => n.type === "button").length === 0, "no Generate or Cancel while sending");
  assert(!texts(tree).some((t) => t === "Generate"), "Generate is gone while sending");
  assert(find(tree, (n) => n.type === "shimmer").length >= 1, "the skeleton runs while sending (a synchronous model shows nothing else)");
  assert(texts(tree).some((t) => /^~\d+%$/.test(t)), "the percentage runs while sending");
  noUndefinedProps(tree);
});

test("cancelled: the pill, the nothing-was-charged note, no animation, and the dismiss action", () => {
  const job = {
    provider: "reapi",
    jobId: "draft-can1",
    draftId: "draft-can1",
    model: "gpt-image-2.6",
    kind: "image",
    state: "cancelled",
    createdAt: NOW - 5000,
    finishedAt: NOW,
    prompt: "a blue apple",
    aspect: 1,
    request: { kind: "image", model: "gpt-image-2.6", prompt: "a blue apple", options: {} },
  };
  const p = makePanel([job]);
  const tree = render(p);
  assert(texts(tree).includes("Cancelled"), texts(tree).join(" | "));
  assert(texts(tree).includes("Cancelled. Nothing was charged."), texts(tree).join(" | "));
  assert(find(tree, (n) => n.type === "button").length === 0, "no buttons on a cancelled card");
  assert(find(tree, (n) => n.type === "shimmer").length === 0, "no shimmer on a cancelled card");
  assert(!texts(tree).some((t) => /^~?\d+%$/.test(t)), "no percentage on a cancelled card");
  const dismiss = find(tree, (n) => n.type === "iconButton" && n.props.label === "Remove from the list");
  assert(dismiss.length === 1, "the action to remove it from the list");
  dismiss[0].props.onPress();
  assert(p.removed[0] === "draft-can1", "dismiss removes the cancelled job");
  noUndefinedProps(tree);
});

test("code block: the draft id still finds the job after approval swaps in the provider jobId", () => {
  const job = {
    provider: "reapi",
    jobId: "task_real",
    draftId: "draft-xyz9",
    kind: "image",
    model: "gpt-image-2.6",
    state: "completed",
    createdAt: NOW - 50000,
    finishedAt: NOW - 10000,
    prompt: "a fox",
    credits: 10,
    files: ["D:\\out\\real.png"],
  };
  const p = makePanel([job]);
  let memoVersion = "";
  const tree = p.view.renderCodeBlock(
    {
      Memo: (key, version, fn) => {
        memoVersion = String(version);
        return fn();
      },
    },
    { code: '{"provider":"reapi","jobId":"draft-xyz9"}', language: "nyx-media", sessionId: "ses_a", streaming: false },
  );
  assert(!texts(tree).includes("Job not found in this app"), texts(tree).join(" | "));
  assert(texts(tree).some((t) => t.includes("gpt-image-2.6")), "the approved job's line: " + texts(tree).join(" | "));
  assert(memoVersion.includes("completed") && memoVersion.includes("task_real"), "the memo version carries state and jobId: " + memoVersion);
  assert(p.adopted.length === 1 && p.adopted[0].jobId === "task_real", "adopted under its real jobId: " + JSON.stringify(p.adopted));
  noUndefinedProps(tree);
});

test("gallery: four files in the side panel draw four cells, the two still being read included", () => {
  const files = ["D:\\out\\a.png", "D:\\out\\b.png", "D:\\out\\c.png", "D:\\out\\d.png"];
  const job = {
    provider: "reapi",
    jobId: "gal1",
    kind: "image",
    model: "midjourney",
    state: "completed",
    createdAt: NOW - 50000,
    finishedAt: NOW - 10000,
    prompt: "four foxes",
    files: files,
  };
  const requests = [];
  const p = makePanel([job], {
    images: {
      FromEncoded: (bytes) => "img:" + bytes,
      State: () => ({ status: "loaded", width: 100, height: 100 }),
      FromSvg: (svg) => "svg:" + svg.length,
    },
    requestImage: (path, done) => (/[bd]\.png$/.test(path) ? requests.push({ path: path, done: done }) : done(path)),
  });
  assert(panel.CODE_BLOCK_WIDTH === 520, "the chat card is wide enough for the grid: " + panel.CODE_BLOCK_WIDTH);
  const tree = render(p);
  const loadedCells = find(tree, (n) => n.type === "image" && !n.props.pin);
  assert(loadedCells.length === 2, "the two readable files as images, got " + loadedCells.length);
  const cellW = loadedCells[0].props.w;
  assert(
    loadedCells.every((n) => n.props.w === cellW && n.props.h >= cellW * 0.75),
    JSON.stringify(loadedCells.map((n) => n.props)),
  );
  const pendingCells = find(tree, (n) => n.type === "box" && n.props.fill === "surface-2" && n.props.w === cellW && n.props.h === loadedCells[0].props.h);
  assert(pendingCells.length === 2, "the two pending files keep their own cell, got " + pendingCells.length);
  assert(find(tree, (n) => n.type === "image" && n.props.pin).length === 2, "each pending cell sweeps");
  assert(requests.length === 2 && requests[0].path === files[1] && requests[1].path === files[3], JSON.stringify(requests.map((r) => r.path)));
  noUndefinedProps(tree);
});

test("gallery: a failed cell shows a small warning icon, and extra files are a +N line after the first four", () => {
  const failedJob = {
    provider: "reapi",
    jobId: "gal2",
    kind: "image",
    state: "completed",
    createdAt: NOW,
    finishedAt: NOW,
    prompt: "two foxes",
    files: ["D:\\out\\ok.png", "D:\\out\\bad.png"],
  };
  const failedPanel = makePanel([failedJob], {
    images: {
      FromEncoded: (path) => (path.endsWith("bad.png") ? "bad" : "img:" + path),
      State: (id) => (id === "bad" ? { status: "failed" } : { status: "loaded", width: 100, height: 100 }),
      FromSvg: () => "svg",
    },
  });
  let tree = render(failedPanel);
  assert(find(tree, (n) => n.type === "image" && !n.props.pin).length === 1, "the readable file");
  const warning = find(tree, (n) => n.type === "icon" && n.props.name === "outline-hexagonal-warning" && n.props.size === 18);
  assert(warning.length === 1, "the unreadable file keeps a cell with a small warning icon");

  const many = {
    provider: "reapi",
    jobId: "gal3",
    kind: "image",
    state: "completed",
    createdAt: NOW,
    finishedAt: NOW,
    prompt: "six foxes",
    files: ["1.png", "2.png", "3.png", "4.png", "5.png", "6.png"].map((name) => "D:\\out\\" + name),
  };
  tree = render(makePanel([many]));
  assert(find(tree, (n) => n.type === "image" && !n.props.pin).length === 4, "only the first four files are drawn");
  assert(find(tree, (n) => n.props.image === "img:D:\\out\\5.png").length === 0, "the fifth file is not drawn");
  assert(texts(tree).includes("+2"), texts(tree).join(" | "));
  noUndefinedProps(tree);
});

test("approval states: grid tiles and list rows hold them, and the header counts approval and sending as in progress", () => {
  const jobs = [
    { provider: "reapi", jobId: "draft-a1", draftId: "draft-a1", kind: "image", model: "img-model", state: "approval", createdAt: NOW - 1000, prompt: "waiting" },
    { provider: "reapi", jobId: "draft-s1", draftId: "draft-s1", kind: "video", model: "vid-model", state: "sending", createdAt: NOW - 1000, prompt: "sending" },
    { provider: "reapi", jobId: "draft-c1", draftId: "draft-c1", kind: "music", model: "song-model", state: "cancelled", createdAt: NOW - 1000, finishedAt: NOW, prompt: "cancelled" },
  ];
  let tree = render(makePanel(jobs, { prefs: prefsStore({ view: "grid" }).prefs }));
  assert(texts(tree).includes("2 in progress · 1 finished"), texts(tree).join(" | "));
  const tiles = find(tree, (n) => n.type === "box" && n.props.key && String(n.props.key).startsWith("job:"));
  assert(tiles.length === 3, "one tile per draft, got " + tiles.length);
  assert(!texts(tree).some((t) => /^~?\d+%$/.test(t)), "no skeleton tile for a draft");
  const dots = find(tree, (n) => n.type === "box" && n.props.pin && n.props.pin.right === 6 && n.props.w === 8).map((n) => n.props.fill);
  for (const fill of ["status-warning", "accent", "text-weaker"]) {
    assert(dots.includes(fill), "a state dot of " + fill + ": " + dots.join(", "));
  }
  noUndefinedProps(tree);

  tree = render(makePanel(jobs, { prefs: prefsStore({ view: "list" }).prefs }));
  const rows = find(tree, (n) => n.type === "row" && n.props.key && String(n.props.key).startsWith("job:"));
  assert(rows.length === 3, "one dense row per draft, got " + rows.length);
  const words = texts(tree);
  for (const word of ["Awaiting approval", "Sending…", "Cancelled"]) {
    assert(words.includes(word), "the list pill " + word + ": " + words.join(" | "));
  }
  noUndefinedProps(tree);
});

test("locales: the approval keys exist in en and es with the same values in the same order", () => {
  const en = require("../locales/en.json");
  const es = require("../locales/es.json");
  assert(JSON.stringify(Object.keys(en)) === JSON.stringify(Object.keys(es)), "en and es carry the same keys in the same order");
  const pairs = [
    ["panel.state.approval", "Awaiting approval", "Esperando aprobación"],
    ["panel.state.sending", "Sending…", "Enviando…"],
    ["panel.state.cancelled", "Cancelled", "Cancelado"],
    ["panel.approval.generate", "Generate", "Generar"],
    ["panel.approval.cancel", "Cancel", "Cancelar"],
    ["panel.approval.note", "Nothing is charged until you press Generate.", "No se cobra nada hasta que pulses Generar."],
    ["panel.cancelled.note", "Cancelled. Nothing was charged.", "Cancelado. No se cobró nada."],
  ];
  for (const [key, enValue, esValue] of pairs) {
    assert(en[key] === enValue, "en " + key + ": " + en[key]);
    assert(es[key] === esValue, "es " + key + ": " + es[key]);
  }
});

test("50 jobs: only the selected session and displayed cells acquire images", () => {
  const jobs = Array.from({ length: 50 }, (_, i) => ({
    provider: "reapi", jobId: "j" + i, kind: "image", sessionId: i < 45 ? "other" : "here",
    state: "completed", createdAt: NOW, finishedAt: NOW,
    files: Array.from({ length: 6 }, (_, j) => i + "-" + j + ".png"),
  }));
  for (const view of ["grid", "list", "cards"]) {
    const p = makePanel(jobs, { prefs: prefsStore({ view }).prefs });
    let states = 0;
    const released = [];
    p.deps.images.State = () => { states++; return { status: "loaded", width: 200, height: 200 }; };
    p.deps.images.Release = (id) => released.push(id);
    renderIn(p, { width: 380, sessionId: "here" });
    const expected = view === "cards" ? 20 : 5;
    assert(p.loaded.size === expected && states === expected, view + " " + states);
    assert([...p.loaded.keys()][0] === "49-0.png");
    renderIn(p, { width: 380, sessionId: "here" });
    assert(states === expected * 2, "read state again on the next render");
    // The store gives another list when a job changes, and the same one while none does.
    const all = p.deps.watcher.list;
    const fewer = jobs.slice(0, -1);
    p.deps.watcher.list = () => fewer;
    renderIn(p, { width: 380, sessionId: "here" });
    assert(released.length === expected / 5);
    p.deps.watcher.list = all;
  }
  const hidden = makePanel(jobs, { prefs: prefsStore({ kind: "music" }).prefs });
  render(hidden);
  assert(hidden.loaded.size === 0);
  hidden.view.renderCodeBlock(null, { code: '{"provider":"reapi","jobId":"j1"}' });
  assert(hidden.loaded.size === 6, "a finished block reads the photos of its own job, no others");
});

test("a filtered running job starts no panel animation", () => {
  let ticks = 0;
  const p = makePanel([{ provider: "reapi", jobId: "j", state: "watching", sessionId: "other", kind: "image", createdAt: NOW }],
    { ensureTicker: () => ticks++ });
  renderIn(p, { sessionId: "here" });
  assert(ticks === 0);
  renderIn(p, { sessionId: "other" });
  assert(ticks === 1);
});

test("filters: search (prompt/model), the state select and the favorites chip filter the gallery", () => {
  const j1 = { provider: "reapi", jobId: "s-blue", kind: "image", model: "gpt-image-2.6", prompt: "a blue apple", state: "completed", createdAt: NOW, finishedAt: NOW, favorite: true, files: ["D:\\out\\blue.png"] };
  const j2 = { provider: "reapi", jobId: "s-fox", kind: "image", model: "flux-1", prompt: "a red fox", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\fox.png"] };
  const j3 = { provider: "reapi", jobId: "s-wave", kind: "video", model: "veo3.1-fast", prompt: "a blue wave", state: "failed", createdAt: NOW, finishedAt: NOW, error: "nope" };
  const jobs = [j1, j2, j3];
  const keysOf = (tree) => find(tree, (n) => n.props.key && String(n.props.key).startsWith("job:")).map((n) => n.props.key);
  // Pure helpers.
  assert(panel.prefsOf({}).search === "" && panel.prefsOf({}).state === "all" && panel.prefsOf({}).favoritesOnly === false, "filter defaults");
  assert(panel.prefsOf({ state: "bogus", favoritesOnly: true }).state === "all", "an unknown state falls back to all");
  assert(panel.prefsOf({ state: "failed", favoritesOnly: true }).favoritesOnly === true, "saved filters survive");
  assert(panel.matchesSearch(j1, "BLUE") && !panel.matchesSearch(j1, "fox"), "search is case-insensitive over prompt/model");
  assert(panel.favoriteOf(j1) && !panel.favoriteOf(j2), "favoriteOf reads the stored flag");
  // Saved prefs drive the filter before any image is read.
  let tree = render(makePanel(jobs, { prefs: prefsStore({ search: "blue" }).prefs }));
  assert(keysOf(tree).sort().join(",") === "job:reapi:s-blue,job:reapi:s-wave", keysOf(tree).join(","));
  tree = render(makePanel(jobs, { prefs: prefsStore({ search: "flux" }).prefs }));
  assert(keysOf(tree).join(",") === "job:reapi:s-fox", keysOf(tree).join(","));
  tree = render(makePanel(jobs, { prefs: prefsStore({ favoritesOnly: true }).prefs }));
  assert(keysOf(tree).join(",") === "job:reapi:s-blue", keysOf(tree).join(","));
  // The state select writes the pref and filters.
  const store = prefsStore();
  const p = makePanel(jobs, { prefs: store.prefs });
  tree = render(p);
  assert(keysOf(tree).length === 3, "everything before filtering");
  const select = find(tree, (n) => n.type === "select" && n.props.key === "nyx-state-filter");
  assert(select.length === 1, "one state select");
  const values = select[0].props.options.map((o) => o.value);
  assert(values.includes("all") && values.includes("failed") && values.includes("completed"), "present states are offered: " + values.join(","));
  assert(!values.includes("timeout"), "absent states are not offered");
  select[0].props.onChange({ value: "failed" });
  assert(store.state.value.state === "failed", JSON.stringify(store.state.value));
  tree = render(p);
  assert(keysOf(tree).join(",") === "job:reapi:s-wave", keysOf(tree).join(","));
  // The favorites chip carries the heart and the count, and toggles.
  const favChip = find(tree, (n) => n.props.label === "Favorites 1");
  assert(favChip.length === 1 && find(favChip[0], (n) => n.type === "icon" && n.props.name === "heart").length === 1, "the favorites chip with its heart and count");
  // The search field: the editor's Changed signal writes the pref, and clear empties both. ui.field has no
  // onChange prop, and Changed is connected once when the editor is created.
  const store2 = prefsStore();
  const listeners = [];
  let editor = null;
  const p2 = makePanel(jobs, {
    prefs: store2.prefs,
    createEditor: (text) => {
      editor = {
        text: text || "",
        Text() {
          return editor.text;
        },
        SetText(value) {
          editor.text = typeof value === "string" ? value : "";
        },
        Changed: {
          Connect(callback) {
            listeners.push(callback);
            return { Connected: true, Disconnect() {} };
          },
        },
      };
      return editor;
    },
  });
  let tree2 = render(p2);
  assert(listeners.length === 1, "the editor's Changed signal is connected once");
  const field = find(tree2, (n) => n.type === "field" && n.props.key === "nyx-search");
  assert(field.length === 1, "the search field");
  assert(!("onChange" in field[0].props), "ui.field has no onChange prop");
  editor.SetText("fox");
  listeners[0]("fox");
  assert(store2.state.value.search === "fox", JSON.stringify(store2.state.value));
  tree2 = render(p2);
  assert(listeners.length === 1, "rendering does not connect Changed again");
  assert(keysOf(tree2).join(",") === "job:reapi:s-fox", keysOf(tree2).join(","));
  const field2 = find(tree2, (n) => n.type === "field" && n.props.key === "nyx-search")[0];
  assert(field2.props.editor === editor, "the same editor is reused across renders");
  field2.props.editor.SetText("blue");
  listeners[0]("blue");
  assert(store2.state.value.search === "blue", "the editor's Changed text is stored: " + JSON.stringify(store2.state.value));
  tree2 = render(p2);
  const clear = find(tree2, (n) => n.type === "button" && n.props.text === "Clear search");
  assert(clear.length === 1, "clear appears while searching");
  clear[0].props.onPress();
  assert(store2.state.value.search === "", "clear empties the search");
  tree2 = render(p2);
  assert(keysOf(tree2).length === 3, "everything again after clearing");
  noUndefinedProps(tree2);
});

test("favorites: the heart in the actions calls deps.toggleFavorite, disabled without it", () => {
  const job = { provider: "reapi", jobId: "fav1", kind: "image", model: "gpt-image-2.6", state: "completed", createdAt: NOW, finishedAt: NOW, favorite: false, files: ["D:\\out\\fav1.png"] };
  const calls = [];
  const p = makePanel([job], {
    toggleFavorite: (one) => {
      calls.push(one);
      one.favorite = !one.favorite;
    },
  });
  let tree = render(p);
  const btn = find(tree, (n) => n.type === "iconButton" && n.props.label === "Mark as favorite");
  assert(btn.length === 1 && btn[0].props.icon === "heart" && btn[0].props.pressed === false, JSON.stringify(btn.map((n) => n.props.icon)));
  assert(btn[0].props.disabled !== true, "enabled with a callback");
  btn[0].props.onPress();
  assert(calls.length === 1 && calls[0] === job, "the toggle receives the job");
  tree = render(p);
  const on = find(tree, (n) => n.type === "iconButton" && n.props.label === "Remove from favorites");
  assert(on.length === 1 && on[0].props.pressed === true && on[0].props.icon === "heart-filled", "pressed once favorite");
  noUndefinedProps(tree);
  // Without a callback: rendered, pressed from the flag, disabled.
  const bare = render(makePanel([{ provider: "reapi", jobId: "fav2", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, favorite: true, files: ["D:\\out\\fav2.png"] }]));
  const off = find(bare, (n) => n.type === "iconButton" && n.props.label === "Remove from favorites");
  assert(off.length === 1 && off[0].props.disabled === true && off[0].props.pressed === true, "disabled fallback keeps the state");
  noUndefinedProps(bare);
});

test("detail: Details opens the in-panel detail (prompt, meta, actions) and Back returns", () => {
  const job = {
    provider: "reapi",
    jobId: "det1",
    kind: "image",
    model: "gpt-image-2.6",
    prompt: "a blue apple orchard at dawn",
    state: "completed",
    createdAt: NOW - 50000,
    finishedAt: NOW - 10000,
    credits: 10,
    folder: "D:\\out",
    files: ["D:\\out\\blue.png"],
    artifacts: ["https://cdn.example.com/blue.png"],
    retryRequest: { kind: "image", model: "gpt-image-2.6", prompt: "a blue apple orchard at dawn", options: {} },
  };
  const copied = [];
  const revealed = [];
  const opened = [];
  const repeated = [];
  const varied = [];
  const referenced = [];
  const p = makePanel([job], {
    system: { Reveal: (path) => revealed.push(path), OpenExternal: (url) => opened.push(url), CopyText: (t) => copied.push(t) },
    repeat: (one) => repeated.push(one),
    vary: (one) => varied.push(one),
    useAsReference: (list) => referenced.push(list),
  });
  let tree = render(p);
  const details = find(tree, (n) => n.type === "iconButton" && n.props.label === "Details");
  assert(details.length === 1 && details[0].props.icon === "outline-expand", "the details action");
  details[0].props.onPress();
  tree = render(p);
  const words = texts(tree);
  assert(words.includes("a blue apple orchard at dawn"), "the full prompt: " + words.join(" | "));
  assert(words.some((t) => t.includes("reAPI · gpt-image-2.6")), "provider/model: " + words.join(" | "));
  assert(words.some((t) => t.includes("D:\\out\\blue.png")), "the path: " + words.join(" | "));
  const made = new Date(job.createdAt);
  const createdStr = String(made.getHours()).padStart(2, "0") + ":" + String(made.getMinutes()).padStart(2, "0");
  assert(words.some((t) => t.includes(createdStr)), "the date " + createdStr + ": " + words.join(" | "));
  assert(words.some((t) => t.includes("3000 × 4500")), "the known size: " + words.join(" | "));
  const btn = (txt) => find(tree, (n) => n.type === "button" && n.props.text === txt);
  for (const txt of ["Open", "Show in folder", "Copy path", "Repeat", "Vary", "Use as reference"]) {
    assert(btn(txt).length === 1, "detail button " + txt);
  }
  find(tree, (n) => n.type === "iconButton" && n.props.label === "Copy prompt")[0].props.onPress();
  btn("Copy path")[0].props.onPress();
  assert(copied.includes("a blue apple orchard at dawn") && copied.includes("D:\\out\\blue.png"), "copied: " + copied.join(" | "));
  btn("Open")[0].props.onPress();
  assert(revealed.length === 1 && revealed[0].includes("blue.png"), "a file: URL cannot be opened; the file is shown instead: " + revealed.join(" | "));
  btn("Show in folder")[0].props.onPress();
  assert(revealed[1] === "D:\\out\\blue.png", "revealed: " + revealed.join(" | "));
  btn("Repeat")[0].props.onPress();
  btn("Vary")[0].props.onPress();
  btn("Use as reference")[0].props.onPress();
  assert(repeated[0] === job && varied[0] === job, "repeat/vary receive the job");
  assert(referenced.length === 1 && referenced[0].length === 1 && referenced[0][0] === job, "use as reference receives [job]");
  btn("Back")[0].props.onPress();
  tree = render(p);
  assert(find(tree, (n) => n.type === "button" && n.props.text === "Repeat").length === 0, "back to the gallery");
  noUndefinedProps(tree);
  // Without repeat/vary/reference callbacks, those detail buttons are not there.
  const p3 = makePanel([job]);
  let tree3 = render(p3);
  find(tree3, (n) => n.type === "iconButton" && n.props.label === "Details")[0].props.onPress();
  tree3 = render(p3);
  const repeatBtn = find(tree3, (n) => n.type === "button" && n.props.text === "Repeat");
  assert(repeatBtn.length === 0, "repeat not offered without a callback");
  noUndefinedProps(tree3);
  // With a callback but no request snapshot (a completed job keeps none), Repeat stays disabled: the
  // truncated display prompt alone cannot faithfully repeat the original request.
  const bare = Object.assign({}, job, { retryRequest: undefined, request: undefined });
  const p4 = makePanel([bare], { repeat: () => {} });
  let tree4 = render(p4);
  find(tree4, (n) => n.type === "iconButton" && n.props.label === "Details")[0].props.onPress();
  tree4 = render(p4);
  const bareRepeat = find(tree4, (n) => n.type === "button" && n.props.text === "Repeat");
  assert(bareRepeat.length === 0, "repeat not offered without a request snapshot");
  noUndefinedProps(tree4);
});

test("approval metadata: preset when present, honest unknown cost, known estimate and balance notice; buttons unchanged", () => {
  const job = {
    provider: "reapi",
    jobId: "draft-meta1",
    draftId: "draft-meta1",
    model: "gpt-image-2.6",
    kind: "image",
    state: "approval",
    createdAt: NOW - 1000,
    prompt: "a blue apple",
    aspect: 1,
    preset: "wallpaper",
    request: { kind: "image", model: "gpt-image-2.6", prompt: "a blue apple", options: { size: "2048x1152" } },
  };
  let tree = render(makePanel([job], { approve: () => {}, cancel: () => {} }));
  let words = texts(tree);
  assert(words.includes("Preset wallpaper"), "the preset line: " + words.join(" | "));
  assert(words.includes("Estimated cost unknown"), "no price is invented: " + words.join(" | "));
  assert(find(tree, (n) => n.type === "button").length === 2, "still exactly Cancel and Generate");
  noUndefinedProps(tree);
  // Known estimate from deps plus a balance notice.
  tree = render(
    makePanel([job], {
      approve: () => {},
      cancel: () => {},
      estimateCost: () => ({ known: true, amountUsd: 0.66, currency: "USD" }),
      balanceNotice: () => "Balance too low for reAPI",
    }),
  );
  words = texts(tree);
  assert(words.includes("Estimated cost $0.66"), "the known estimate: " + words.join(" | "));
  assert(words.includes("Balance too low for reAPI"), "the balance notice: " + words.join(" | "));
  assert(find(tree, (n) => n.type === "button").length === 2, "the buttons do not change");
  noUndefinedProps(tree);
  // A preset carried in the request options is named too.
  const job2 = Object.assign({}, job, { jobId: "draft-meta2", draftId: "draft-meta2", preset: undefined, request: { kind: "image", model: "gpt-image-2.6", prompt: "p", options: { preset: "mobile" } } });
  tree = render(makePanel([job2], { approve: () => {}, cancel: () => {} }));
  assert(texts(tree).includes("Preset mobile"), "options preset: " + texts(tree).join(" | "));
});

test("retry, recheck and stop watching: gated by state, disabled without callbacks, wired with them", () => {
  const snap = { kind: "image", model: "gpt-image-2.6", prompt: "p", options: {} };
  const jobs = [
    { provider: "reapi", jobId: "w1", kind: "image", model: "m", state: "watching", createdAt: NOW },
    { provider: "reapi", jobId: "f1", kind: "image", model: "m", state: "failed", createdAt: NOW, finishedAt: NOW, error: "boom", retryRequest: snap },
    { provider: "reapi", jobId: "t1", kind: "image", model: "m", state: "timeout", createdAt: NOW, finishedAt: NOW, error: "slow", retryRequest: snap },
    { provider: "reapi", jobId: "s1", kind: "image", model: "m", state: "stopped", createdAt: NOW, finishedAt: NOW, error: "", retryRequest: snap },
    { provider: "reapi", jobId: "c1", kind: "image", model: "m", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\c1.png"] },
  ];
  let tree = render(makePanel(jobs));
  const stops = find(tree, (n) => n.type === "iconButton" && n.props.label === "Stop watching");
  assert(stops.length === 1 && stops[0].props.icon === "stop" && stops[0].props.disabled === true, "stop only while watching, disabled without a callback");
  const retries = find(tree, (n) => n.type === "iconButton" && n.props.label === "Retry generation");
  assert(retries.length === 3 && retries.every((b) => b.props.icon === "refresh" && b.props.disabled === true), "retry on failed/timeout/stopped");
  const rechecks = find(tree, (n) => n.type === "iconButton" && n.props.label === "Check again");
  assert(rechecks.length === 2 && rechecks.every((b) => b.props.icon === "magnifying-glass" && b.props.disabled === true), "recheck on timeout/stopped");
  assert(texts(tree).some((t) => t.includes("Watching stopped")), "the stopped pill: " + texts(tree).join(" | "));
  assert(texts(tree).some((t) => t.includes("Watching stopped here only")), "the stopped note: " + texts(tree).join(" | "));
  noUndefinedProps(tree);
  const calls = { stop: [], retry: [], recheck: [] };
  const p = makePanel(jobs, {
    stopWatching: (job) => calls.stop.push(job.jobId),
    retry: (job) => calls.retry.push(job.jobId),
    recheck: (job) => calls.recheck.push(job.jobId),
  });
  tree = render(p);
  find(tree, (n) => n.type === "iconButton" && n.props.label === "Stop watching")[0].props.onPress();
  find(tree, (n) => n.type === "iconButton" && n.props.label === "Retry generation").forEach((b) => b.props.onPress());
  find(tree, (n) => n.type === "iconButton" && n.props.label === "Check again").forEach((b) => b.props.onPress());
  assert(calls.stop.join(",") === "w1", "stop: " + calls.stop.join(","));
  assert(calls.retry.slice().sort().join(",") === "f1,s1,t1", "retry: " + calls.retry.join(","));
  assert(calls.recheck.slice().sort().join(",") === "s1,t1", "recheck: " + calls.recheck.join(","));
});

test("selection: the check toggle, the badge over thumbnails, and the bar with reference/edit callbacks", () => {
  const img1 = { provider: "reapi", jobId: "sel1", kind: "image", model: "gpt-image-2.6", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\s1.png"], artifacts: ["https://cdn.example.com/s1.png"] };
  const img2 = { provider: "reapi", jobId: "sel2", kind: "image", model: "gpt-image-2.6", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\s2.png"], artifacts: ["https://cdn.example.com/s2.png"] };
  const vid = { provider: "reapi", jobId: "sel3", kind: "video", model: "veo3.1-fast", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\s3.mp4"] };
  const jobs = [img1, img2, vid];
  const referenced = [];
  const store = prefsStore();
  const p = makePanel(jobs, {
    prefs: store.prefs,
    useAsReference: (list) => referenced.push(list),
  });
  let tree = render(p);
  const selects = find(tree, (n) => n.type === "iconButton" && n.props.label === "Select image");
  assert(selects.length === 2 && selects.every((b) => b.props.icon === "check" && b.props.pressed === false), "only the images can be selected");
  selects.slice().forEach((b) => b.props.onPress());
  tree = render(p);
  assert(texts(tree).includes("2 selected"), "the bar counts the selection: " + texts(tree).join(" | "));
  const badges = find(tree, (n) => n.type === "icon" && n.props.name === "check" && n.props.color === "icon-on-accent");
  assert(badges.length === 2, "a badge over each selected card, got " + badges.length);
  const refBtn = find(tree, (n) => n.type === "button" && n.props.text === "Use as reference");
  assert(refBtn.length === 1, "the bar actions");
  refBtn[0].props.onPress();
  const ids = (list) => list.map((j) => j.jobId).sort().join(",");
  assert(referenced.length === 1 && ids(referenced[0]) === "sel1,sel2", "reference receives the selected jobs");
  noUndefinedProps(tree);
  // In the grid the tile's own check box is the toggle and the mark.
  find(tree, (n) => n.type === "iconButton" && n.props.icon === "view-grid")[0].props.onPress();
  tree = render(p);
  const toggles = find(tree, (n) => n.type === "box" && n.props.label === "Deselect image");
  assert(toggles.length === 2 && toggles.every((b) => b.props.fill === "accent"), "accent toggles on selected tiles");
  assert(find(tree, (n) => n.type === "box" && n.props.revealOnHover === true).length === 6, "the hover actions and hearts stay");
  noUndefinedProps(tree);
  // Clearing empties the selection; without the deps callbacks the bar actions are disabled.
  const clear = find(tree, (n) => n.type === "button" && n.props.text === "Clear selection");
  assert(clear.length === 1, "clear selection");
  clear[0].props.onPress();
  tree = render(p);
  assert(!texts(tree).includes("2 selected"), "the bar is gone after clearing");
  const p2 = makePanel(jobs, { prefs: prefsStore().prefs });
  let tree2 = render(p2);
  find(tree2, (n) => n.type === "iconButton" && n.props.label === "Select image")[0].props.onPress();
  tree2 = render(p2);
  const refOff = find(tree2, (n) => n.type === "button" && n.props.text === "Use as reference");
  assert(refOff.length === 1 && refOff[0].props.disabled === true, "reference disabled without a callback");
  noUndefinedProps(tree2);
});

test("locales: the new panel keys exist in en and es in the same order", () => {
  const en = require("../locales/en.json");
  const es = require("../locales/es.json");
  assert(JSON.stringify(Object.keys(en)) === JSON.stringify(Object.keys(es)), "en and es carry the same keys in the same order");
  const keys = [
    "panel.search.placeholder", "panel.search.clear", "panel.filter.stateAll", "panel.filter.favorites",
    "panel.action.favorite", "panel.action.unfavorite", "panel.action.detail", "panel.action.select", "panel.action.deselect",
    "panel.detail.back", "panel.detail.open", "panel.detail.repeat", "panel.detail.vary", "panel.detail.useReference",
    "panel.detail.copyPrompt", "panel.detail.copyPath", "panel.copiedPrompt", "panel.copiedPath", "panel.approval.preset", "panel.approval.cost",
    "panel.approval.costUnknown", "panel.approval.lowBalance", "panel.selection.count", "panel.selection.edit", "panel.selection.clear",
    "panel.selection.noPublicUrl", "panel.kind.speech", "creator.prompt.speech", "pickers.voice.search",
    "panel.repeat.created", "panel.repeat.unavailable",
    "command.images", "command.video", "command.music", "command.wallpaper", "command.mobile", "command.post",
  ];
  for (const key of keys) {
    assert(typeof en[key] === "string" && en[key] !== "", "en " + key);
    assert(typeof es[key] === "string" && es[key] !== "", "es " + key);
  }
  assert(en["panel.search.placeholder"] === "Search prompt or model…", "en placeholder");
  assert(es["panel.selection.clear"] === "Borrar selección", "es clear");
  assert(en["panel.approval.costUnknown"] === "Estimated cost unknown", "en unknown cost");
  assert(es["panel.selection.noPublicUrl"].length > 0 && en["panel.selection.noPublicUrl"].includes("public"), "no-public-url explained in both");
});

test("selection: a completed image selects, by its public link or by its file", () => {
  const withUrl = {
    provider: "reapi", jobId: "u1", kind: "image", model: "gpt-image-2.6", prompt: "with url",
    state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\u1.png"],
    artifacts: [
      "https://cdn.example.com/u1.png",
      "https://cdn.example.com/u1.png",
      "http://insecure.example.com/u2.png",
      "not-a-url",
      "https://127.0.0.1/u2.png",
      "https://192.168.1.4/u3.png",
      "https://user:pass@cdn.example.com/u4.png",
      "https://nas.local/u5.png",
    ],
  };
  const noUrl = {
    provider: "reapi", jobId: "u2", kind: "image", model: "gpt-image-2.6", prompt: "without url",
    state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\u2.png"],
  };
  const video = {
    provider: "reapi", jobId: "u3", kind: "video", model: "veo3.1-fast",
    state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\u3.mp4"], artifacts: ["https://cdn.example.com/u3.mp4"],
  };
  assert(JSON.stringify(panel.publicImageUrls(withUrl)) === JSON.stringify(["https://cdn.example.com/u1.png"]), "public urls: https only, deduped, images only: " + panel.publicImageUrls(withUrl).join(","));
  assert(panel.hasPublicImageUrl(withUrl) && !panel.hasPublicImageUrl(noUrl), "hasPublicImageUrl");
  assert(panel.isSelectableImage(withUrl), "a completed image with a public url selects");
  assert(panel.isSelectableImage(noUrl), "a saved file is enough");
  assert(!panel.isSelectableImage(Object.assign({}, noUrl, { files: [] })), "with neither there is nothing to start from");
  assert(!panel.isSelectableImage(video) && !panel.isSelectableImage(Object.assign({}, withUrl, { state: "failed" })), "only completed images select");
  assert(panel.prefsOf({ preset: " wallpaper " }).preset === "wallpaper" && panel.prefsOf({}).preset === "", "the preset pref survives, trimmed");
  const p = makePanel([withUrl, noUrl], { useAsReference: () => {}, animate: () => {} });
  let tree = render(p);
  const selects = find(tree, (n) => n.type === "iconButton" && n.props.label === "Select image");
  assert(selects.length === 2, "both can be selected: " + selects.length);
  noUndefinedProps(tree);
  // In the detail, the same image can be a reference and be animated.
  const solo = makePanel([noUrl], { useAsReference: () => {}, animate: () => {} });
  let soloTree = render(solo);
  find(soloTree, (n) => n.type === "iconButton" && n.props.label === "Details")[0].props.onPress();
  soloTree = render(solo);
  const act = (text) => find(soloTree, (n) => n.type === "button" && n.props.text === text)[0];
  assert(act("Use as reference") && !act("Use as reference").props.disabled, "use as reference works from the file");
  assert(act("Animate"), "animate is offered");
  noUndefinedProps(soloTree);
});

test("open: OpenPath gets the file first and Reveal is the fallback", () => {
  const job = { provider: "reapi", jobId: "op1", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\op.png"] };
  const calls = [];
  const revealed = [];
  const p = makePanel([job], {
    system: { OpenPath: (path) => { calls.push(path); return true; }, Reveal: (path) => revealed.push(path), CopyText: () => {} },
  });
  let tree = render(p);
  find(tree, (n) => n.type === "iconButton" && n.props.label === "Details")[0].props.onPress();
  tree = render(p);
  find(tree, (n) => n.type === "button" && n.props.text === "Open")[0].props.onPress();
  assert(calls[0] === "D:\\out\\op.png", "OpenPath received the path: " + calls.join(" | "));
  assert(revealed.length === 0, "an opened file is not also revealed");
  const p2 = makePanel([job], {
    system: { OpenPath: () => false, Reveal: (path) => revealed.push(path), CopyText: () => {} },
  });
  let tree2 = render(p2);
  find(tree2, (n) => n.type === "iconButton" && n.props.label === "Details")[0].props.onPress();
  tree2 = render(p2);
  find(tree2, (n) => n.type === "button" && n.props.text === "Open")[0].props.onPress();
  assert(revealed[0] === "D:\\out\\op.png", "a refused OpenPath falls back to Reveal: " + revealed.join(" | "));
});

test("approval card: references are listed, with local files called out before upload", () => {
  const job = {
    provider: "google",
    jobId: "draft-ref-1",
    draftId: "draft-ref-1",
    kind: "image",
    model: "gemini-nano-banana-3",
    state: "approval",
    createdAt: NOW,
    prompt: "a cat",
    request: {
      kind: "image",
      model: "gemini-nano-banana-3",
      prompt: "a cat",
      options: { image_urls: ["https://cdn.example.com/ref.png", "D:\\private\\cat.png"] },
    },
  };
  const p = makePanel([job], { providerLabel: (provider) => (provider === "google" ? "Google" : provider) });
  const tree = render(p);
  const all = texts(tree);
  assert(all.includes("References sent (2)"), all.join(" | "));
  assert(all.some((t) => t.includes("D:\\private\\cat.png")), "the local path is shown in full");
  assert(all.some((t) => t.includes("https://cdn.example.com/ref.png")), "the URL reference is shown");
  assert(all.some((t) => t.includes("uploaded to Google")), "local files are called out as uploads: " + all.join(" | "));
  const refTexts = find(tree, (n) => n.type === "text" && String(n.text || "").includes("cat.png"));
  assert(refTexts.length === 1, "the local path is rendered");
  noUndefinedProps(tree);
});

test("memo: a video that fails to play is rebuilt into the fallback card", () => {
  const memoView = () => {
    const cache = new Map();
    return {
      Memo(key, version, build) {
        const k = key + "::" + String(version);
        if (cache.has(k)) {
          return cache.get(k);
        }
        const node = build();
        cache.set(k, node);
        return node;
      },
    };
  };
  const job = { provider: "reapi", jobId: "vf1", kind: "video", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\clip.mp4"], prompt: "a wave" };
  let failed = false;
  const p = makePanel([job], {
    workspaceRelative: (path) => path.split("\\").pop(),
    video: { Open: () => "v1", State: () => ({ status: "loading" }), Release: () => {} },
    images: { FromEncoded: () => "img", State: () => ({ status: "loaded" }), FromSvg: () => "svg", VideoFailed: () => failed },
  });
  const view = memoView();
  const before = p.view.render(view, { width: 380 });
  assert(find(before, (n) => n.props.label === "Play").length === 1 && find(before, (n) => n.type === "video").length === 0, "at rest: Play and no player, which would hold the whole file");
  find(before, (n) => n.props.label === "Play")[0].props.onPress();
  failed = true;
  const after = p.view.render(view, { width: 380 });
  assert(find(after, (n) => n.type === "icon" && n.props.name === "play" && n.props.size === 20).length === 0, "a failed clip switches to the fallback card");
  assert(find(after, (n) => n.type === "icon" && n.props.name === "outline-video").length >= 1, "the fallback offers Play/Open");
});

test("search: typing filters at once in memory and writes the pref after a pause", () => {
  const jobs = [
    { provider: "reapi", jobId: "s1", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, prompt: "a blue apple", files: ["D:\\out\\s1.png"] },
    { provider: "reapi", jobId: "s2", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, prompt: "a red fox", files: ["D:\\out\\s2.png"] },
  ];
  const listeners = [];
  const editor = {
    text: "",
    Text() { return this.text; },
    SetText(v) { this.text = String(v); listeners.forEach((fn) => fn(this.text)); },
    Changed: { Connect(fn) { listeners.push(fn); return { Disconnect() {} }; } },
  };
  const store = prefsStore();
  let timerMs = null;
  let pending = null;
  const p = makePanel(jobs, {
    prefs: store.prefs,
    createEditor: () => editor,
    defer: (ms, fn) => { timerMs = ms; pending = fn; return () => { pending = null; }; },
  });
  let tree = render(p);
  const keysOf = (t) => find(t, (n) => n.props.key && String(n.props.key).startsWith("job:")).map((n) => n.props.key);
  assert(keysOf(tree).length === 2, "both jobs before searching");
  editor.SetText("blue");
  assert(store.state.value.search === undefined || store.state.value.search === "", "typing does not write the store yet");
  assert(timerMs === 500 && typeof pending === "function", "one deferred save is scheduled");
  tree = render(p);
  assert(keysOf(tree).join(",") === "job:reapi:s1", "the live text filters at once: " + keysOf(tree).join(","));
  pending();
  assert(store.state.value.search === "blue", "the pref is saved after the pause");
});

test("virtual list: only the visible rows load their images", () => {
  const jobs = [];
  for (let i = 0; i < 20; i += 1) {
    jobs.push({ provider: "reapi", jobId: "v" + i, kind: "image", state: "completed", createdAt: NOW - i * 1000, finishedAt: NOW, prompt: "p" + i, files: ["D:\\out\\v" + i + ".png"] });
  }
  const loaded = [];
  const base = recorder();
  const proxy = new Proxy(
    {
      virtualList: (props) => {
        assert(props.count === 20, "the host gets the row count");
        assert(Array.isArray(props.rowVersions) && props.rowVersions.length === 20, "every row has its own version");
        const rows = [0, 1, 2].map((i) => props.renderRow(i));
        return { type: "virtualList", props, children: rows };
      },
    },
    { get(t, name) { if (name in t) { return t[name]; } return base[name]; } },
  );
  let deferred = null;
  const p = makePanel(jobs, {
    ui: proxy,
    defer: (_ms, fn) => { deferred = fn || deferred; return () => {}; },
    images: {
      FromEncoded: (path) => { loaded.push(path); return "img:" + path; },
      State: () => ({ status: "loaded", width: 1024, height: 1024 }),
      FromSvg: () => "svg",
    },
  });
  render(p);
  assert(loaded.length === 3, "only three visible rows asked for images, got " + loaded.length);
  assert(deferred !== null, "the virtual rows schedule one redraw after their first image read");
});

test("chat card: a sending job keeps its elapsed time moving", () => {
  const job = { provider: "reapi", jobId: "send-chat", kind: "image", model: "gpt-image-2.6", state: "sending", createdAt: NOW, prompt: "a fox" };
  let ticks = 0;
  const p = makePanel([job], { clock: { Version: () => ticks }, now: () => NOW + ticks });
  const cache = new Map();
  const view = { Memo(key, version, build) { const k = key + "::" + String(version); if (cache.has(k)) return cache.get(k); const node = build(); cache.set(k, node); return node; } };
  const code = JSON.stringify({ provider: "reapi", jobId: "send-chat" });
  const first = p.view.renderCodeBlock(view, { code: code });
  ticks = 3000;
  const second = p.view.renderCodeBlock(view, { code: code });
  assert(texts(first).join("|") !== texts(second).join("|"), "the clock version rebuilt the sending chat card");
  assert(texts(second).some((t) => t.includes("0:03")), "the new elapsed time is drawn: " + texts(second).join(" | "));
});

// The scrolling part of a view: what holds its rows.
function scroller(tree) {
  return find(tree, (n) => n.props && (n.props.scrollY === true || typeof n.props.renderRow === "function") && n.props.pb !== undefined)[0];
}

test("full screen: every view and the detail scroll clear of the composer, and the grid gains columns", () => {
  const jobs = Array.from({ length: 7 }, (_, i) => ({ provider: "reapi", jobId: "w" + i, kind: "image", state: "completed", createdAt: NOW - i, finishedAt: NOW, files: ["w" + i + ".png"] }));
  for (const view of ["cards", "grid", "mosaic", "showcase", "list"]) {
    const make = (extra) => makePanel(jobs, Object.assign({ prefs: prefsStore({ view }).prefs }, extra));
    assert(scroller(render(make(), 1384)).props.pb === 190, view + " leaves room for the composer");
    assert(scroller(render(make(), 380)).props.pb === 16, view + " keeps the narrow panel as it was");
    assert(scroller(render(make({ windowWidth: () => 900 }), 780)).props.pb === 190, view + " in a small window at full screen");
    assert(scroller(render(make({ windowWidth: () => 1600 }), 780)).props.pb === 16, view + " beside the chat");
  }
  const firstRow = (width) => find(render(makePanel(jobs, { prefs: prefsStore({ view: "grid" }).prefs }), width), (n) => n.type === "row" && (n.children || []).length > 0 && n.children.every((c) => c && String((c.props || {}).key || "").startsWith("job:")))[0].children.length;
  assert([380, 604, 1100, 1384].map(firstRow).join() === "2,3,4,5", "columns: " + [380, 604, 1100, 1384].map(firstRow).join());
});

test("mosaic: every picture of a job is a tile, and every block is symmetric", () => {
  const jobs = Array.from({ length: 5 }, (_, i) => ({ provider: "reapi", jobId: "m" + i, kind: "image", state: "completed", createdAt: NOW - i, finishedAt: NOW, files: [0, 1, 2, 3].map((j) => "m" + i + "-" + j + ".png") }));
  const p = makePanel(jobs, { prefs: prefsStore({ view: "mosaic" }).prefs });
  const sizes = [[100, 60], [100, 170], [100, 100], [160, 100], [90, 100]];
  p.deps.images.State = (id) => { const at = sizes[(id.charCodeAt(5) + id.charCodeAt(7)) % 5]; return { status: "loaded", width: at[0], height: at[1] }; };
  // The host builds the blocks of a virtual list as they come into view: here, all of them.
  const list = find(render(p, 1100), (n) => n.type === "virtualList")[0];
  const tree = { type: "col", props: {}, children: Array.from({ length: list.props.count }, (_, i) => list.props.renderRow(i)) };
  const tiles = find(tree, (n) => n.type === "box" && n.props.key && /^job:.*#\d+$/.test(String(n.props.key)));
  assert(tiles.length === 20, "20 pictures, got " + tiles.length);
  assert(new Set(tiles.map((n) => n.props.key)).size === 20, "each with its own key");
  // Each block reads the same from both sides: 1100 - 24 points, whichever block it is.
  const blocks = find(tree, (n) => n.type === "box" && n.children.length > 1 && n.children.every((c) => String((c.props || {}).key || "").startsWith("mosaic:")));
  assert(blocks.length === list.props.count, "every row is a block");
  for (const block of blocks) {
    const at = block.children.map((c) => [c.props.pin.left, c.props.pin.top, c.props.w].join()).sort().join(";");
    const seen = block.children.map((c) => [1076 - c.props.pin.left - c.props.w, c.props.pin.top, c.props.w].join()).sort().join(";");
    assert(at === seen, "symmetric: " + at + " / " + seen);
  }
  noUndefinedProps(tree);
});

test("layer: a press on a gallery picture opens the layer over the gallery, with room for the composer, and a view change closes it", () => {
  const jobs = Array.from({ length: 2 }, (_, i) => ({ provider: "reapi", jobId: "l" + i, kind: "image", state: "completed", createdAt: NOW - i, finishedAt: NOW, files: ["l" + i + ".png"] }));
  const prefs = prefsStore({ view: "cards" }).prefs;
  const p = makePanel(jobs, { prefs });
  let tree = render(p, 1384);
  const tile = () => find(tree, (n) => n.type === "box" && n.props.role === "button" && typeof n.props.onPress === "function" && find(n, (k) => k.type === "image" && /^img:/.test(String(k.props.image))).length === 1)[0];
  tile().props.onPress();
  tree = render(p, 1384);
  const layer = find(tree, (n) => n.props && n.props.key === "nyx-viewer-panel");
  assert(layer.length === 1, "the layer is drawn over the gallery");
  find(tree, (n) => n.type === "text" && n.text === "1 of 2").length === 1 || null;
  const panel = find(layer[0], (n) => n.type === "col" && n.props.pb !== undefined)[0];
  assert(panel && panel.props.pb === 190, "the picture keeps clear of the composer at full screen: " + (panel && panel.props.pb));
  find(tree, (n) => n.type === "iconButton" && n.props.key === "view:grid")[0].props.onPress();
  tree = render(p, 1384);
  assert(find(tree, (n) => n.props && n.props.key === "nyx-viewer-panel").length === 0, "a view change closes the layer");
  noUndefinedProps(tree);
});

test("showcase: one large picture, a strip of the others, and the arrow keys", () => {
  const jobs = [
    { provider: "reapi", jobId: "a", kind: "image", state: "completed", createdAt: NOW, finishedAt: NOW, prompt: "first", files: ["a0.png", "a1.png"] },
    { provider: "reapi", jobId: "b", kind: "video", state: "completed", createdAt: NOW - 1, finishedAt: NOW, prompt: "second", files: ["b.mp4"] },
    { provider: "reapi", jobId: "c", kind: "image", state: "failed", createdAt: NOW - 2, finishedAt: NOW, prompt: "third", error: "no" },
  ];
  const p = makePanel(jobs, { prefs: prefsStore({ view: "showcase" }).prefs });
  let tree = render(p, 1100);
  const frame = () => find(tree, (n) => n.props && n.props.key === "nyx-showcase")[0];
  const count = () => texts(tree).find((t) => / \/ 4$/.test(t));
  const seen = [count()];
  for (let i = 0; i < 4; i += 1) {
    frame().props.onKey({ keyName: "ArrowRight" });
    tree = render(p, 1100);
    noUndefinedProps(tree);
    seen.push(count());
  }
  assert(seen.join() === "1 / 4,2 / 4,3 / 4,4 / 4,4 / 4", seen.join());
  frame().props.onKey({ keyName: "ArrowLeft" });
  tree = render(p, 1100);
  assert(count() === "3 / 4" && texts(tree).includes("first"), count());
  assert(find(tree, (n) => String((n.props || {}).key || "").startsWith("strip:")).length === 4, "a strip of four");
});

test("favorites: own heart icons, a corner heart on every view, always shown once favorite", () => {
  const fs = require("fs");
  const path = require("path");
  const root = path.join(__dirname, "..");
  for (const name of ["heart", "heart-filled"]) {
    const svg = fs.readFileSync(path.join(root, "icons", name + ".svg"), "utf8");
    assert(svg.includes('viewBox="0 0 20 20"') && svg.includes("currentColor"), name + " icon shape");
  }
  const source = fs.readFileSync(path.join(root, "lib", "panel.js"), "utf8");
  assert(!source.includes("circle-check"), "circle-check is gone from the panel");
  const heartBoxes = (tree) =>
    find(tree, (n) => n.type === "box" && n.props.pin && n.props.pin.bottom !== undefined && n.props.pin.right !== undefined && find(n, (c) => c.type === "iconButton" && (c.props.label === "Mark as favorite" || c.props.label === "Remove from favorites")).length === 1);
  for (const view of ["cards", "grid", "mosaic", "showcase", "list"]) {
    const calls = [];
    const job = { provider: "reapi", jobId: "hv-" + view, kind: "image", model: "m", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\hv.png"] };
    const p = makePanel([job], {
      prefs: prefsStore({ view: view }).prefs,
      toggleFavorite: (one) => { calls.push(one); one.favorite = !one.favorite; },
    });
    let tree = render(p, 1100);
    const boxes = heartBoxes(tree);
    assert(boxes.length === 1 && boxes[0].props.revealOnHover === true, view + ": a heart on hover");
    const btn = find(boxes[0], (c) => c.type === "iconButton")[0];
    assert(btn.props.icon === "heart" && btn.props.label === "Mark as favorite", view + ": outline heart");
    btn.props.onPress();
    assert(calls.length === 1 && calls[0] === job, view + ": one press toggles");
    tree = render(p, 1100);
    assert(find(tree, (n) => n.type === "button" && n.props.text === "Back").length === 0, view + ": nothing opened");
    const on = heartBoxes(tree);
    assert(on.length === 1 && on[0].props.revealOnHover === undefined, view + ": a favorite is always shown");
    const filled = find(on[0], (c) => c.type === "iconButton")[0];
    assert(filled.props.icon === "heart-filled" && filled.props.label === "Remove from favorites", view + ": filled heart");
    assert(find(tree, (n) => n.type === "iconButton" && (n.props.label === "Mark as favorite" || n.props.label === "Remove from favorites")).length === 1, view + ": no duplicate control");
  }
});

test("favorites filter: chip beside the kinds only with favorites or when on, menu entry removed, empty state helps", () => {
  const fav = { provider: "reapi", jobId: "cf1", kind: "image", model: "m", state: "completed", createdAt: NOW, finishedAt: NOW, favorite: true, files: ["D:\\out\\cf1.png"] };
  const plain = { provider: "reapi", jobId: "cf2", kind: "image", model: "m", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\cf2.png"] };
  const empty = render(makePanel([plain]));
  assert(find(empty, (n) => n.props.label === "Favorites 0").length === 0, "no chip without favorites");
  const emptyFav = render(makePanel([plain], { prefs: prefsStore({ favoritesOnly: true }).prefs }));
  assert(find(emptyFav, (n) => n.props.label === "Favorites 0").length === 1, "the chip is shown while the filter is on");
  const emptyWords = texts(emptyFav).join(" | ");
  assert(emptyWords.includes("No favorites yet") && emptyWords.includes("heart"), "the empty state says how to mark one: " + emptyWords);
  const menus = [];
  const store = prefsStore();
  const p = makePanel([fav, plain], {
    prefs: store.prefs,
    menu: (spec) => { menus.push(spec); return Promise.resolve(null); },
  });
  let tree = render(p);
  const chipNode = find(tree, (n) => n.props.label === "Favorites 1");
  assert(chipNode.length === 1, "the chip counts the favorite");
  assert(find(chipNode[0], (n) => n.type === "icon" && n.props.name === "heart").length === 1, "the chip has the heart");
  chipNode[0].props.onPress();
  assert(store.state.value.favoritesOnly === true, "the chip turns the filter on");
  tree = render(p);
  assert(find(tree, (n) => n.props.label === "Favorites 1")[0].props.fill === "accent-subtle", "the active chip");
  const filter = find(tree, (n) => n.type === "iconButton" && n.props.label === "Filter")[0];
  assert(filter, "the filter menu button");
  filter.props.onPress();
  const ids = (menus[0].items || []).map((item) => item.id).filter(Boolean);
  assert(!ids.includes("favorites"), "the duplicate favorites entry is gone while the chip exists: " + ids.join(","));
  const noFavMenus = [];
  const p2 = makePanel([plain], { menu: (spec) => { noFavMenus.push(spec); return Promise.resolve(null); } });
  const tree2 = render(p2);
  find(tree2, (n) => n.type === "iconButton" && n.props.label === "Filter")[0].props.onPress();
  assert((noFavMenus[0].items || []).some((item) => item.id === "favorites"), "the menu keeps favorites while there is no chip");
});

test("video tile: the poster stays below while loading, a loader comes after 0.4 s, it drops once playing, and failed offers Open", () => {
  const job = { provider: "reapi", jobId: "vv1", kind: "video", model: "veo", state: "completed", createdAt: NOW, finishedAt: NOW, files: ["D:\\out\\vv1.mp4"], prompt: "a wave" };
  let state = { status: "loading", playing: true, time: 0, duration: 0 };
  const calls = [];
  const opened = [];
  const timers = [];
  const video = {
    Open: () => { calls.push("open"); return "vid1"; },
    Release: (id) => calls.push("release " + id),
    State: () => state,
  };
  const p = makePanel([job], {
    video,
    requestImage: (path, done) => done(new Uint8Array([1]), "image/jpeg", { width: 1024, height: 576 }),
    workspaceRelative: (path) => path.split("\\").pop(),
    defer: (ms, fn) => { timers.push({ ms: ms, fn: fn }); return () => {}; },
    system: { OpenPath: (path) => { opened.push(path); return true; }, Reveal: () => {}, OpenExternal: () => {}, CopyText: () => {} },
  });
  let tree = render(p);
  const poster = (t) => find(t, (n) => n.type === "image" && n.props.key === "nyx-poster").length;
  assert(find(tree, (n) => n.type === "video").length === 0 && poster(tree) === 1, "a picture of it at rest, never a paused player");
  find(tree, (n) => n.props.role === "button" && n.props.label === "Play")[0].props.onPress();
  assert(calls.includes("open") && timers.filter((x) => x.ms === 400).length === 1, "the 0.4 s timer starts on play");
  tree = render(p);
  let vids = find(tree, (n) => n.type === "video");
  assert(vids.length === 1 && poster(tree) === 1, "the poster below the one player while loading: " + vids.length);
  assert(vids[0].props.video === "vid1" && vids[0].props.key === "nyx-playing", "the playing video keeps its key");
  assert(find(tree, (n) => n.props.key === "nyx-wake").length === 1, "something that changes, so the window paints and the host takes the clip in");
  assert(find(tree, (n) => n.type === "loader").length === 0, "no loader before 0.4 s");
  timers.find((x) => x.ms === 400).fn();
  tree = render(p);
  assert(find(tree, (n) => n.type === "loader").length === 1, "a small loader after 0.4 s");
  assert(poster(tree) === 1, "the box is never empty");
  state = { status: "playing", playing: true, time: 0.5, duration: 10 };
  tree = render(p);
  vids = find(tree, (n) => n.type === "video");
  assert(vids.length === 1 && vids[0].props.video === "vid1", "the player alone once it plays");
  assert(poster(tree) === 0 && find(tree, (n) => n.props.key === "nyx-wake").length === 0, "poster and wake go once it plays");
  assert(find(tree, (n) => n.type === "loader").length === 0, "the loader is gone once it plays");
  state = { status: "failed", playing: false, time: 0, duration: 0, error: "codec" };
  tree = render(p);
  const words = texts(tree).join(" | ");

  assert(words.includes("This video could not be played here"), "the failure is said: " + words);
  assert(find(tree, (n) => n.type === "video").length === 0, "no grey player is left");
  const open = find(tree, (n) => n.type === "button" && n.props.text === "Open");
  assert(open.length === 1, "a button to open the file");
  open[0].props.onPress();
  assert(opened.length === 1 && opened[0] === "D:\\out\\vv1.mp4", "the system player gets the file: " + opened.join(","));
  const stage = require("../lib/stage").create({
    video: { Open: () => "s1", State: () => ({ status: "failed", playing: false, muted: false, duration: 0, time: 0, error: "boom" }) },
    changed: () => {},
    wait: async () => {},
  });
  stage.play("k", "src", "panel");
  assert(stage.tick("k").includes("failed") && stage.tick("k").includes("boom"), "tick carries status and error: " + stage.tick("k"));
  stage.dispose();
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
