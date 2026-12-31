"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");

// Red, then blue.
const TWO_FRAMES = "R0lGODlhCAAIAIEAAP8AAAAAAAAAAAAAACH5BAAKAAAALAAAAAAIAAgAAAgPAAEIHEiwoMGDCBMqTBgQACH5BAEKAAEALAAAAAAIAAgAgQAA/wAAAAAAAAAAAAgPAAEIHEiwoMGDCBMqTBgQADs=";
// A 1x1 lossy WebP.
const WEBP = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
const os = require("node:os");
const previews = require("../lib/previews");

const bytesOf = (text) => Uint8Array.from(Buffer.from(text, "latin1"));

async function load(paths, run, app, size) {
  const workers = [];
  const results = [];
  const tasks = { spawn: (fn) => { workers.push(fn()); }, wait: async () => {} };
  const request = previews.create(tasks, { RunAsync: run }, () => false, app);
  for (const file of paths) request(file, (bytes, more, original) => results.push({ bytes, more, file, original }), size);
  await Promise.all(workers);
  return results.sort((a, b) => paths.indexOf(a.file) - paths.indexOf(b.file));
}

function powershell(args, env) {
  const result = spawnSync("powershell.exe", args, { windowsHide: true, maxBuffer: 64000000, env: { ...process.env, ...env } });
  assert.equal(result.status, 0, String(result.stderr));
  return result.stdout;
}

test("frames: pictures, the ones for another run, and a cut end", () => {
  const got = previews.parseFrames(bytesOf("0 3 10 20\nab\n1 -1 0 0\n3 2 0 0\nzz4 9 0 0\nshort"), 6);
  assert.equal(Buffer.from(got[0].bytes).toString(), "ab\n");
  assert.deepEqual([got[0].width, got[0].height], [10, 20]);
  assert.equal(got[1], "again");
  assert.equal(got[2], undefined);
  assert.equal(Buffer.from(got[3].bytes).toString(), "zz");
  assert.equal(got[4], undefined);
  assert.deepEqual(previews.parseFrames(null, 2), []);
  assert.deepEqual(previews.parseFrames(bytesOf("garbage\n0 2 0 0\nab"), 2), []);
});

test("a failed batch settles as unreadable and the next one still runs", async () => {
  let calls = 0;
  const files = Array.from({ length: 13 }, (_, i) => "f" + i + ".png");
  const got = await load(files, async () => {
    calls += 1;
    if (calls === 1) throw new Error("timeout");
    return { stdoutBytes: bytesOf("0 1 0 0\nx1 1 0 0\ny") };
  });
  assert.equal(calls, 3);
  assert.equal(got.length, 13);
  assert.equal(got.filter((r) => !r.more).length, 3);
  assert.equal(got.filter((r) => r.bytes).length, 3);
});

test("a picture that did not fit is asked for again", async () => {
  const asked = [];
  const got = await load(["a.png", "b.png"], async (o) => {
    asked.push(o.env.NYX_COUNT);
    return { stdoutBytes: bytesOf(asked.length === 1 ? "0 1 0 0\nA1 -1 0 0\n" : "0 1 0 0\nB") };
  });
  assert.deepEqual(asked, ["2", "1"]);
  assert.deepEqual(got.map((r) => Buffer.from(r.bytes).toString()), ["A", "B"]);
});

test("thumbnails are kept and used next time; full pictures are not", async () => {
  const disk = new Map();
  const app = {
    ReadDataBytesAsync: async (name) => disk.get(name) || null,
    WriteDataFileAsync: async (name, bytes) => { disk.set(name, bytes); },
  };
  let runs = 0;
  const run = async () => { runs += 1; return { stdoutBytes: bytesOf("0 1 0 0\nT") }; };
  await load(["C:\\x\\a.png"], run, app);
  assert.deepEqual(Array.from(disk.keys()).filter((name) => name !== "thumbs.json"), [previews.cacheName("c:/x/A.png")]);
  const again = await load(["C:\\x\\a.png"], run, app);
  assert.equal(runs, 1);
  assert.equal(Buffer.from(again[0].bytes).toString(), "T");
  await load(["C:\\x\\a.png"], run, app, "full");
  assert.equal(runs, 2);
  assert.equal(disk.size, 2, "the thumbnail and the list of when each was last wanted");
});

test("only pictures are read", async () => {
  const got = await load(["a.mp4", "b.txt"], async () => assert.fail("not run"));
  assert.deepEqual(got.map((r) => r.bytes), [null, null]);
});

test("what was asked for last is read first, and a kept thumbnail does not wait for the ones to be made", async () => {
  const order = [];
  const disk = new Map([[previews.cacheName("k.png"), bytesOf("K")]]);
  const app = { ReadDataBytesAsync: async (name) => disk.get(name) || null, WriteDataFileAsync: async () => {} };
  const workers = [];
  const tasks = { spawn: (fn) => { workers.push(fn()); }, wait: async () => {} };
  const run = async (o) => {
    for (let i = 0; i < Number(o.env.NYX_COUNT); i += 1) order.push(o.env["NYX_IMAGE_" + i]);
    return { stdoutBytes: bytesOf("") };
  };
  const request = previews.create(tasks, { RunAsync: run }, () => false, app);
  for (let i = 0; i < 30; i += 1) request("f" + i + ".png", () => {});
  request("k.png", () => order.push("kept"));
  while (workers.length) await workers.shift();
  assert.equal(order[0], "kept");
  assert.ok(Number(order[1].slice(1, -4)) >= 12, "the newest ones first, got " + order[1]);
  assert.equal(order.length, 31);
});

test("the kept thumbnails nobody has wanted for longest are dropped over the limit", async () => {
  const gone = [];
  const request = previews.create(null, null, () => false, {
    ReadDataBytesAsync: async () => bytesOf(JSON.stringify({ n0: [16 * 1048576, 9], n1: [16 * 1048576, 1], n2: [16 * 1048576, 5], n3: [16 * 1048576, 7] })),
    WriteDataFileAsync: async () => {},
    DeleteDataFileAsync: async (name) => { gone.push(name); },
    ListDataDirAsync: async () => Array.from({ length: 4 }, (_, i) => ({ name: "n" + i })),
  });
  assert.equal(await request.trim(), 1);
  assert.deepEqual(gone, ["thumbs/n1"]);
});

test("the real script: scale, transparency, size and odd paths", { skip: process.platform !== "win32" }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "nyx-preview-"));
  const file = path.join(scratch, "prueba á [1].png");
  const opaque = path.join(scratch, "opaque.png");
  const bad = path.join(scratch, "bad.png");
  const run = async (o) => ({ stdoutBytes: new Uint8Array(powershell(o.args, o.env)) });
  try {
    powershell(["-NoProfile", "-Command", `
      Add-Type -AssemblyName System.Drawing
      foreach ($spec in @(@($env:A, 120), @($env:B, 255))) {
        $b = [Drawing.Bitmap]::new(3000,1500)
        $g = [Drawing.Graphics]::FromImage($b)
        $g.Clear([Drawing.Color]::FromArgb($spec[1],255,0,0))
        $b.Save($spec[0],[Drawing.Imaging.ImageFormat]::Png)
        $g.Dispose(); $b.Dispose()
      }
    `], { A: file, B: opaque });
    fs.writeFileSync(bad, "invalid");
    const original = fs.readFileSync(file);
    const [thumbs, full] = await Promise.all([load([bad, file, opaque], run), load([file], run, null, "full")]);
    assert.equal(thumbs[0].bytes, null);
    const png = Buffer.from(thumbs[1].bytes);
    assert.equal(png.toString("latin1", 1, 4), "PNG", "transparency is kept");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [640, 320]);
    assert.equal(Buffer.from(thumbs[2].bytes).readUInt16BE(0), 0xffd8, "an opaque picture is a JPEG");
    assert.ok(thumbs[2].bytes.length < 40000);
    assert.equal(Buffer.from(full[0].bytes).readUInt32BE(16), 2048);
    assert.deepEqual([full[0].original.width, full[0].original.height], [3000, 1500], "the size of the file itself");
    assert.deepEqual(fs.readFileSync(file), original, "the source is untouched");
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("a GIF and a WebP are light stills in the gallery and go whole to the detail view", { skip: process.platform !== "win32" }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "nyx-still-"));
  const gif = path.join(scratch, "a.gif");
  const webp = path.join(scratch, "a.webp");
  const two = path.join(scratch, "two.gif");
  const odd = path.join(scratch, "odd.webp");
  const run = async (o) => ({ stdoutBytes: new Uint8Array(powershell(o.args, o.env)) });
  try {
    powershell(["-NoProfile", "-Command", `
      Add-Type -AssemblyName System.Drawing
      $b = [Drawing.Bitmap]::new(1600,800); $g = [Drawing.Graphics]::FromImage($b); $g.Clear([Drawing.Color]::Red)
      $b.Save($env:A,[Drawing.Imaging.ImageFormat]::Gif); $g.Dispose(); $b.Dispose()`], { A: gif });
    fs.writeFileSync(webp, Buffer.from(WEBP, "base64"));
    fs.writeFileSync(odd, "not a webp");
    const [thumbs, full] = await Promise.all([load([gif, webp, odd], run), load([gif], run, null, "full")]);
    const still = Buffer.from(thumbs[0].bytes);
    fs.writeFileSync(two, Buffer.from(TWO_FRAMES, "base64"));
    const [first] = await load([two], run);
    fs.writeFileSync(two + ".jpg", first.bytes);
    const colour = powershell(["-NoProfile", "-Command", "Add-Type -AssemblyName System.Drawing; $b = [Drawing.Bitmap]::new($env:A); $p = $b.GetPixel(4,4); $b.Dispose(); [Console]::Out.Write(($p.R -gt 200) -and ($p.B -lt 60))"], { A: two + ".jpg" });
    assert.equal(String(colour), "True", "the first picture of the animation, which is red; the last is blue");
    assert.notEqual(still.toString("latin1", 0, 3), "GIF");
    assert.deepEqual([thumbs[0].original.width, thumbs[0].original.height], [1600, 800]);
    // Windows Server has no WebP decoder: there the file goes as it is.
    const reads = String(powershell(["-NoProfile", "-Command", "Add-Type -AssemblyName PresentationCore; try { [void][Windows.Media.Imaging.BitmapDecoder]::Create([Uri]$env:A, 'None', 'OnLoad'); [Console]::Out.Write('yes') } catch { [Console]::Out.Write('no') }"], { A: webp }));
    if (reads === "yes") assert.notEqual(Buffer.from(thumbs[1].bytes).toString("latin1", 0, 4), "RIFF", "decoded by Windows");
    else assert.deepEqual(Buffer.from(thumbs[1].bytes), fs.readFileSync(webp), "no decoder: the whole file");
    assert.equal(Buffer.from(thumbs[2].bytes).toString(), "not a webp", "what Windows cannot read goes as it is");
    assert.equal(Buffer.from(full[0].bytes).toString("latin1", 0, 3), "GIF", "with its animation");
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("a video gives a picture too, and what is not a video inside gives none", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nyx-video-")), "broken.mp4");
  fs.writeFileSync(file, "not a video");
  let asked = 0;
  const [got] = await load([file], async (spec) => {
    asked += 1;
    return { ok: true, stdoutBytes: powershell(spec.args, spec.env) };
  });
  assert.equal(asked, 1, "the worker is asked for it");
  assert.equal(got.bytes, null, "never the icon of its file type");
  fs.rmSync(path.dirname(file), { recursive: true });
});
