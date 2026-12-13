"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const previews = require("../lib/previews");

async function load(paths, run) {
  const workers = [];
  const results = [];
  const tasks = { spawn: (fn) => { workers.push(fn()); }, wait: async () => {} };
  const request = previews.create(tasks, { RunAsync: run }, () => false);
  for (const file of paths) request(file, (url, more) => results.push({ url, more, file }));
  await Promise.all(workers);
  return results.sort((a, b) => paths.indexOf(a.file) - paths.indexOf(b.file));
}

function powershell(args, env) {
  const result = spawnSync("powershell.exe", args, {
    encoding: "utf8", windowsHide: true, maxBuffer: 32000000, env: { ...process.env, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

async function main() {
  let calls = 0;
  const mock = await load(Array(13).fill("a.png"), async () => {
    calls++;
    if (calls === 1) throw new Error("timeout");
    return { stdout: "0:data:image/png;base64,YWJj!\r\n1:data:image/png;base64,YWJj" };
  });
  assert.equal(calls, 3);
  assert.equal(mock.length, 13);
  assert.equal(mock.filter((r) => !r.more).length, 3);
  assert.equal(mock[6].url, "data:image/png;base64,YWJj");
  assert.equal(mock[7].url, null);
  assert.equal(mock[12].url, mock[6].url);
  if (process.platform !== "win32") return;

  const root = path.join(__dirname, "../docs/images");
  const files = fs.readdirSync(root).filter((name) => /\.(jpg|png)$/.test(name)).map((name) => path.join(root, name));
  const run = (o) => ({ stdout: powershell(o.args, o.env) });
  const scratch = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "nyx-preview-"));
  const file = path.join(scratch, "prueba á [1].png");
  const bad = path.join(scratch, "bad.png");
  try {
    powershell(["-NoProfile", "-Command", `
      Add-Type -AssemblyName System.Drawing
      $b = [Drawing.Bitmap]::new(1920,1080)
      $g = [Drawing.Graphics]::FromImage($b)
      $g.Clear([Drawing.Color]::FromArgb(120,255,0,0))
      $b.Save($env:TEST_IMAGE,[Drawing.Imaging.ImageFormat]::Png)
      $g.Dispose()
      $b.Dispose()
    `], { TEST_IMAGE: file });
    fs.writeFileSync(bad, "invalid");
    const original = fs.readFileSync(file);
    const results = await load([bad, file, files[0]], run);
    assert.equal(results[0].url, null);
    assert.ok(results[2].url);
    assert.deepEqual(fs.readFileSync(file), original);
    const data = results[1].url.split(",")[1];
    const png = Buffer.from(data, "base64");
    assert.equal(png.readUInt32BE(16), 640);
    assert.equal(png.readUInt32BE(20), 360);
    const alpha = powershell(["-NoProfile", "-Command", `
      Add-Type -AssemblyName System.Drawing
      $b = [Drawing.Bitmap]::new([IO.MemoryStream]::new([Convert]::FromBase64String($env:TEST_PNG)))
      $b.GetPixel(10,10).A
    `], { TEST_PNG: data });
    assert.equal(Number(alpha), 120);
  } finally {
    for (const f of [file, bad]) if (fs.existsSync(f)) fs.unlinkSync(f);
    fs.rmdirSync(scratch);
  }

  const start = Date.now();
  let processes = 0;
  const results = await load(files, (o) => { processes++; return run(o); });
  const elapsed = Date.now() - start;
  let before = 0, after = 0;
  for (const [i, file] of files.entries()) {
    const size = fs.statSync(file).size;
    const bytes = Buffer.from(results[i].url.split(",")[1], "base64").length;
    assert.ok(bytes > 0 && bytes <= size);
    before += size;
    after += bytes;
  }
  assert.ok(after < before);
  console.log({ files: files.length, before, after, processes, elapsed });
}
main().then(() => console.log("preview tests passed")).catch((err) => { console.error(err); process.exitCode = 1; });
