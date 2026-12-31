"use strict";

// lib/download.js and the download half of init.js, with the host's Process and Http services stubbed.
// TEST-SECRET-123 is a placeholder; no network call and no real curl run happens here.

const assert = require("assert");
const Module = require("module");
const download = require("../lib/download");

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

// A Process service that records every spec and answers from a script.
function fakeProcess(answer) {
  const runs = [];
  return {
    runs: runs,
    RunAsync: async (spec) => {
      runs.push(spec);
      return answer(spec, runs.length);
    },
  };
}
const okAnswer = () => ({ ok: true, code: 0, stdout: "200 1232096 image/png", stderr: "", timedOut: false });
const echOk = () => ({ ok: true, code: 0, stdout: "200 1232096 image/png accepted\n", stderr: "", timedOut: false });
const echCut = () => ({
  ok: false,
  code: 35,
  stdout: "",
  stderr: "nyx-fetch: TLS handshake with file.deepytb.com: An existing connection was forcibly closed by the remote host. (os error 10054)\n",
  timedOut: false,
});

function argAfter(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

(async () => {
  console.log("download: lib/download.js and nyx_media_download\n");

  await test("direct: one curl with https-only, --fail, the target path, and no credential of any kind", async () => {
    const proc = fakeProcess(okAnswer);
    const out = await download.downloadAll(
      { urls: [CDN], folder: "D:\\out", proxy: "", prefix: "reapi-task_abc", budgetSec: 20 },
      { process: proc },
    );
    assert.strictEqual(proc.runs.length, 1);
    const spec = proc.runs[0];
    assert.strictEqual(spec.program, "C:\\Windows\\System32\\curl.exe");
    assert.strictEqual(spec.args[spec.args.length - 1], CDN);
    assert.strictEqual(argAfter(spec.args, "-o"), "D:\\out\\reapi-task_abc.png");
    assert.strictEqual(argAfter(spec.args, "--proto"), "=https");
    for (const flag of ["--fail", "--create-dirs", "--remove-on-error"]) {
      assert.ok(spec.args.includes(flag), flag);
    }
    assert.ok(!spec.args.includes("-x"), "no proxy when none is set");
    assert.ok(!spec.args.includes("-H"), "no header is ever sent");
    assert.ok(!JSON.stringify(spec).includes(SECRET));
    assert.strictEqual(out.saved, 1);
    assert.strictEqual(out.files[0].bytes, 1232096);
    assert.strictEqual(out.files[0].contentType, "image/png");
  });

  await test("proxy: used for file.deepytb.com only; another host goes direct", async () => {
    const proc = fakeProcess(okAnswer);
    await download.downloadAll(
      {
        urls: [CDN, "https://cdn.example.com/x/video.mp4"],
        folder: "D:\\out",
        proxy: "http://10.0.0.5:3128",
        prefix: "job",
        budgetSec: 20,
      },
      { process: proc },
    );
    assert.strictEqual(proc.runs[0].args[0], "-q", "curl ignores the user's .curlrc");
    assert.ok(proc.runs[0].args.includes("--config"), "the proxy travels in a config read from stdin");
    assert.strictEqual(proc.runs[0].args[proc.runs[0].args.indexOf("--config") + 1], "-");
    assert.strictEqual(proc.runs[0].stdin, 'proxy = "http://10.0.0.5:3128"\n');
    assert.ok(!proc.runs[0].args.includes("-x"), "the proxy is never on the command line");
    assert.ok(!JSON.stringify(proc.runs[0].args).includes("10.0.0.5"));
    assert.ok(!proc.runs[1].args.includes("--config"), "a CDN outside PROXY_HOSTS never uses the proxy");
    assert.strictEqual(proc.runs[1].stdin, undefined);
    assert.strictEqual(argAfter(proc.runs[0].args, "-o"), "D:\\out\\job-1.png");
    assert.strictEqual(argAfter(proc.runs[1].args, "-o"), "D:\\out\\job-2.mp4");
  });

  await test("blocked network: a TLS cut on the CDN is explained, with the proxy as the fix", async () => {
    const proc = fakeProcess(() => ({
      ok: false,
      code: 35,
      stdout: "000 0 ",
      stderr: "curl: (35) schannel: next InitializeSecurityContext failed: SEC_E_INVALID_TOKEN",
      timedOut: false,
    }));
    const out = await download.downloadAll(
      { urls: [CDN], folder: "D:\\out", proxy: "", prefix: "p", budgetSec: 20 },
      { process: proc },
    );
    assert.strictEqual(out.saved, 0);
    assert.ok(/cuts the TLS connection to file\.deepytb\.com/.test(out.files[0].error), out.files[0].error);
    assert.ok(/download proxy/.test(out.files[0].error));
  });

  await test("fallback: when System32 curl cannot start, curl.exe from PATH is tried", async () => {
    const proc = fakeProcess((spec) =>
      spec.program.startsWith("C:") ? { ok: false, code: null, error: "not found", stdout: "", stderr: "" } : okAnswer(),
    );
    const out = await download.downloadAll(
      { urls: [CDN], folder: "D:\\out", proxy: "", prefix: "p", budgetSec: 20 },
      { process: proc },
    );
    assert.deepStrictEqual(proc.runs.map((r) => r.program), ["C:\\Windows\\System32\\curl.exe", "curl.exe"]);
    assert.strictEqual(out.saved, 1);
  });

  await test("budget: files that do not fit are reported as pending, not started", async () => {
    let clock = 0;
    const proc = fakeProcess(() => {
      clock += 18000; // each file takes 18 s, leaving 2 s: too little to start another
      return okAnswer();
    });
    const urls = [CDN, CDN.replace("0.png", "1.png"), CDN.replace("0.png", "2.png")];
    const out = await download.downloadAll(
      { urls: urls, folder: "D:\\out", proxy: "", prefix: "mj", budgetSec: 20, now: () => clock },
      { process: proc },
    );
    assert.strictEqual(proc.runs.length, 1);
    assert.deepStrictEqual(out.pending, urls.slice(1));
    assert.ok(Number(argAfter(proc.runs[0].args, "--max-time")) <= 20);
  });

  await test("release guards: a drive root is refused as the download folder, and curl caps the file size", async () => {
    assert.throws(() => download.checkFolder("C:\\"), /drive root/);
    assert.throws(() => download.checkFolder("D:"), /absolute|drive root/);
    assert.throws(() => download.checkFolder("/"), /drive root/);
    assert.strictEqual(download.checkFolder("D:\\out\\"), "D:\\out");
    const proc = fakeProcess(okAnswer);
    await download.downloadAll({ urls: [CDN], folder: "D:\\out", proxy: "", prefix: "p", budgetSec: 20 }, { process: proc });
    assert.strictEqual(argAfter(proc.runs[0].args, "--max-filesize"), String(2 * 1024 * 1024 * 1024));
  });

  await test("release guards: NYX_BASE_* only takes a loopback mock, never a remote host", () => {
    const { execFileSync } = require("child_process");
    const read = (value) =>
      execFileSync(process.execPath, ["-e", "console.log(require('./lib/providers').BASE_URLS.reapi)"], {
        cwd: require("path").join(__dirname, ".."),
        env: Object.assign({}, process.env, { NYX_BASE_REAPI: value }),
      }).toString().trim();
    assert.strictEqual(read("https://evil.example/api"), "https://reapi.ai/api/v1");
    assert.strictEqual(read("http://evil.example"), "https://reapi.ai/api/v1");
    assert.strictEqual(read("http://127.0.0.1:5000/reapi"), "http://127.0.0.1:5000/reapi");
  });

  await test("validation: relative or '..' folders, bad proxies and non-https URLs are refused", async () => {
    assert.throws(() => download.checkFolder("out\\files"), /absolute/);
    assert.throws(() => download.checkFolder("D:\\out\\..\\Windows"), /'\.\.'/);
    assert.strictEqual(download.checkFolder("D:\\out\\"), "D:\\out");
    assert.throws(() => download.checkProxy("socks5://1.2.3.4:1080"), /http forward proxy/);
    assert.throws(() => download.checkProxy("http://host:1/path"), /http forward proxy/);
    assert.strictEqual(download.checkProxy("http://user:pw@host:3128/"), "http://user:pw@host:3128");
    const proc = fakeProcess(okAnswer);
    const out = await download.downloadAll(
      { urls: ["http://file.deepytb.com/a.png", "file:///C:/x", CDN], folder: "D:\\out", proxy: "", budgetSec: 20 },
      { process: proc },
    );
    assert.strictEqual(proc.runs.length, 1, "only the https URL is fetched");
  });

  await test("names: the job id becomes a safe file name, and a URL without extension is renamed to its content type", async () => {
    const proc = fakeProcess(okAnswer);
    const out = await download.downloadAll(
      { urls: ["https://cdn.x.com/a/b/song"], folder: "D:\\out", proxy: "", prefix: "reapi-../../evil", budgetSec: 20 },
      { process: proc },
    );
    const target = argAfter(proc.runs[0].args, "-o");
    assert.ok(target.startsWith("D:\\out\\"), target);
    assert.ok(!target.slice("D:\\out\\".length).includes("\\"), "no folder escape: " + target);
    assert.ok(target.endsWith(".bin"), target);
    assert.strictEqual(proc.runs.length, 2, "the successful download is renamed through a second Process call");
    const rename = proc.runs[1];
    assert.strictEqual(rename.program, "powershell.exe");
    assert.strictEqual(rename.env.NYX_FROM, target);
    assert.ok(rename.env.NYX_TO.endsWith(".png"), rename.env.NYX_TO);
    assert.ok(!rename.args.join(" ").includes("D:\\out"), "paths travel in the environment, not the script");
    assert.strictEqual(out.files[0].path, rename.env.NYX_TO, "the reported path follows the rename");
  });

  await test("content type rename: only after a successful download of a URL with no known extension", async () => {
    const known = fakeProcess(okAnswer);
    await download.downloadAll(
      { urls: ["https://cdn.x.com/a/b/pic.png"], folder: "D:\\out", proxy: "", prefix: "p", budgetSec: 20 },
      { process: known },
    );
    assert.strictEqual(known.runs.length, 1, "a known URL extension is never renamed");
    const failed = fakeProcess(() => ({ ok: false, code: 22, stdout: "200 0 image/png", stderr: "HTTP 404", timedOut: false }));
    const out = await download.downloadAll(
      { urls: ["https://cdn.x.com/a/b/song"], folder: "D:\\out", proxy: "", prefix: "p", budgetSec: 20 },
      { process: failed },
    );
    assert.strictEqual(failed.runs.length, 1, "a failed download is not renamed");
    assert.ok(out.files[0].path.endsWith(".bin"));
    const audio = fakeProcess(() => ({ ok: true, code: 0, stdout: "200 10 audio/mpeg", stderr: "", timedOut: false }));
    const song = await download.downloadAll(
      { urls: ["https://cdn.x.com/a/b/song"], folder: "D:\\out", proxy: "", prefix: "q", budgetSec: 20 },
      { process: audio },
    );
    assert.ok(song.files[0].path.endsWith(".mp3"), song.files[0].path);
    assert.strictEqual(download.extensionOfContentType("video/webm; codecs=vp9"), ".webm");
    assert.strictEqual(download.extensionOfContentType("application/octet-stream"), "");
  });

  // ------------------------------------------------------------------ nyx-fetch (ECH) first, curl as the fallback
  const ECH_LIST = download.echPrograms("C:\\Users\\me\\Downloads");

  await test("ech: the per-user folder is derived from Downloads; the bare name on PATH comes second", async () => {
    assert.deepStrictEqual(ECH_LIST, ["C:\\Users\\me\\AppData\\Local\\Programs\\nyx-media\\nyx-fetch.exe", "nyx-fetch.exe"]);
    assert.deepStrictEqual(download.echPrograms("D:\\Descargas"), ["nyx-fetch.exe"]);
    assert.deepStrictEqual(download.echPrograms(null), ["nyx-fetch.exe"]);
  });

  await test("ech: nyx-fetch gets only --max-time, -o and the URL; no curl runs when it succeeds", async () => {
    const proc = fakeProcess(echOk);
    const out = await download.downloadAll(
      { urls: [CDN], folder: "D:\\out", proxy: "http://10.0.0.5:3128", prefix: "p", budgetSec: 20, echPrograms: ECH_LIST },
      { process: proc },
    );
    assert.strictEqual(proc.runs.length, 1);
    const spec = proc.runs[0];
    assert.strictEqual(spec.program, ECH_LIST[0]);
    assert.deepStrictEqual(spec.args, ["--max-time", "20", "-o", "D:\\out\\p.png", CDN]);
    assert.ok(!JSON.stringify(spec).includes("10.0.0.5"), "the proxy is not used when ECH works");
    assert.strictEqual(out.saved, 1);
    assert.deepStrictEqual(
      { via: out.files[0].via, ech: out.files[0].ech, bytes: out.files[0].bytes, type: out.files[0].contentType },
      { via: "ech", ech: true, bytes: 1232096, type: "image/png" },
    );
  });

  await test("ech: when nyx-fetch is not installed, curl runs as before", async () => {
    const proc = fakeProcess((spec) =>
      spec.program.endsWith("nyx-fetch.exe") ? { ok: false, code: null, error: "not found" } : okAnswer(),
    );
    const out = await download.downloadAll(
      { urls: [CDN], folder: "D:\\out", proxy: "", prefix: "p", budgetSec: 20, echPrograms: ECH_LIST },
      { process: proc },
    );
    assert.deepStrictEqual(proc.runs.map((r) => r.program), [ECH_LIST[0], ECH_LIST[1], "C:\\Windows\\System32\\curl.exe"]);
    assert.strictEqual(out.files[0].via, "curl");
    assert.strictEqual(out.saved, 1);
  });

  await test("ech: a cut with no proxy set is reported, and curl is not tried", async () => {
    const proc = fakeProcess(echCut);
    const out = await download.downloadAll(
      { urls: [CDN], folder: "D:\\out", proxy: "", prefix: "p", budgetSec: 20, echPrograms: ECH_LIST },
      { process: proc },
    );
    assert.strictEqual(proc.runs.length, 1);
    assert.strictEqual(out.saved, 0);
    assert.ok(/even with Encrypted Client Hello/.test(out.files[0].error), out.files[0].error);
    assert.strictEqual(out.files[0].code, undefined);
  });

  await test("ech: an HTTP error is not retried through the proxy", async () => {
    const proc = fakeProcess(() => ({ ok: false, code: 22, stdout: "", stderr: "nyx-fetch: the server answered HTTP 404" }));
    const out = await download.downloadAll(
      { urls: [CDN], folder: "D:\\out", proxy: "http://10.0.0.5:3128", prefix: "p", budgetSec: 20, echPrograms: ECH_LIST },
      { process: proc },
    );
    assert.strictEqual(proc.runs.length, 1);
    assert.ok(/HTTP 404/.test(out.files[0].error), out.files[0].error);
  });

  // ------------------------------------------------------------------ init.js: job_status saves, balance refreshes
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

  function host(httpAnswer, procAnswer) {
    const secrets = new Map([["nyx.reapi.apiKey", SECRET]]);
    const http = { calls: [], FetchAsync: async (req) => { http.calls.push(req); return httpAnswer(req); } };
    const proc = fakeProcess(procAnswer);
    let saved = "";
    const tools = {};
    const ctx = {
      AddMcpTool: (spec) => { tools[spec.name] = spec; },
      AddSettingsPage: () => {},
      CreateEditor: (text) => ({ t: text || "", Text() { return this.t; }, SetText(v) { this.t = v; } }),
      CreateSignal: () => { let v = 0; return { Fire() { v += 1; }, Version() { return v; } }; },
      GetService: (name) => {
        if (name === "Secrets") {
          return {
            GetAsync: async (k) => (secrets.has(k) ? secrets.get(k) : null),
            SetAsync: async (k, v) => { secrets.set(k, v); return true; },
            DeleteAsync: async (k) => secrets.delete(k),
          };
        }
        if (name === "Http") return http;
        if (name === "Process") return proc;
        if (name === "App") return { DownloadsDir: () => "C:\\Users\\me\\Downloads" };
        if (name === "Store") return { Value: () => ({ Get: () => saved, Set: (v) => { saved = v; }, Version: () => 0 }) };
        throw new Error("no service " + name);
      },
    };
    delete require.cache[require.resolve("../init.js")];
    require("../init.js")(ctx);
    return { tools, http, proc, secrets };
  }

  const completed = JSON.stringify({
    status: "completed",
    output: { image_urls: [CDN] },
    usage: { credits: 10 },
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));

  await test("job_status: a completed job is saved to Downloads\\nyx-media and the balance is read again", async () => {
    const h = host((req) =>
      req.url.endsWith("/balance")
        ? { ok: true, status: 200, text: '{"balance":990}' }
        : { ok: true, status: 200, text: completed },
      okAnswer,
    );
    const out = await h.tools.nyx_media_job_status.call({ provider: "reapi", jobId: "task_abc" });
    await tick();
    assert.strictEqual(out.status, "completed");
    assert.strictEqual(out.credits, 10);
    assert.strictEqual(out.downloads.saved, 1);
    assert.strictEqual(out.downloads.files[0].path, "C:\\Users\\me\\Downloads\\nyx-media\\reapi-task_abc.png");
    assert.ok(h.http.calls.some((c) => c.url.endsWith("/balance")), "the balance was refreshed after completion");
    assert.ok(!JSON.stringify(h.proc.runs).includes(SECRET), "the key never reaches curl");
    assert.ok(!JSON.stringify(out).includes(SECRET));
  });

  await test("job_status: download=false skips saving; a processing job saves nothing", async () => {
    const h = host(() => ({ ok: true, status: 200, text: completed }), okAnswer);
    const out = await h.tools.nyx_media_job_status.call({ provider: "reapi", jobId: "task_abc", download: false });
    assert.strictEqual(out.downloads, undefined);
    const h2 = host(() => ({ ok: true, status: 200, text: '{"status":"processing"}' }), okAnswer);
    const out2 = await h2.tools.nyx_media_job_status.call({ provider: "reapi", jobId: "task_abc" });
    assert.strictEqual(out2.status, "processing");
    assert.strictEqual(h2.proc.runs.length, 0);
  });

  await test("job_status: nyx-fetch is looked for in %LOCALAPPDATA%\\Programs\\nyx-media first", async () => {
    const h = host(() => ({ ok: true, status: 200, text: completed }), echOk);
    const out = await h.tools.nyx_media_job_status.call({ provider: "reapi", jobId: "task_abc" });
    assert.strictEqual(h.proc.runs[0].program, "C:\\Users\\me\\AppData\\Local\\Programs\\nyx-media\\nyx-fetch.exe");
    assert.strictEqual(out.downloads.files[0].via, "ech");
    assert.strictEqual(out.downloads.files[0].ech, true);
  });

  await test("job_status: the proxy stored in the keyring is applied to the CDN when ECH is cut", async () => {
    const h = host(() => ({ ok: true, status: 200, text: completed }), (spec) =>
      spec.program.endsWith("nyx-fetch.exe") ? echCut() : okAnswer(),
    );
    h.secrets.set("nyx.download.proxy", "http://10.0.0.5:3128");
    const out = await h.tools.nyx_media_job_status.call({ provider: "reapi", jobId: "task_abc" });
    const curl = h.proc.runs.find((r) => r.program.endsWith("curl.exe"));
    assert.strictEqual(curl.args[0], "-q");
    assert.ok(curl.args.includes("--config"));
    assert.strictEqual(curl.stdin, 'proxy = "http://10.0.0.5:3128"\n');
    assert.ok(!curl.args.includes("-x"));
    assert.strictEqual(out.downloads.files[0].via, "proxy");
    assert.ok(/Encrypted Client Hello/.test(out.downloads.files[0].echError));
  });

  await test("concurrent saves of one job: the files are downloaded once and both callers get them", async () => {
    const h = host((req) =>
      req.url.endsWith("/balance") ? { ok: true, status: 200, text: '{"balance":990}' } : { ok: true, status: 200, text: completed },
      okAnswer,
    );
    const [a, b] = await Promise.all([
      h.tools.nyx_media_job_status.call({ provider: "reapi", jobId: "task_abc" }),
      h.tools.nyx_media_job_status.call({ provider: "reapi", jobId: "task_abc" }),
    ]);
    await tick();
    const downloads = h.proc.runs.filter((run) => /curl|nyx-fetch/i.test(run.program));
    assert.strictEqual(downloads.length, 1, "one download, not one per caller: " + downloads.length);
    assert.strictEqual(a.downloads.saved, 1);
    assert.strictEqual(b.downloads.saved, 1);
  });

  await test("nyx_media_download: saves given URLs, or looks a job up first", async () => {
    const h = host(() => ({ ok: true, status: 200, text: completed }), okAnswer);
    const a = await h.tools.nyx_media_download.call({ urls: [CDN], name: "apple" });
    assert.match(a.files[0].path, /\\nyx-media\\nyx-media-apple-[a-z0-9]+-\d+\.png$/, "never over a file that is there");
    await assert.rejects(() => h.tools.nyx_media_download.call({ urls: ["http://cdn.example.com/a.png"] }), /https/i);
    await assert.rejects(() => h.tools.nyx_media_download.call({ urls: ["https://192.168.1.4/a.png"] }), /public/i);
    const b = await h.tools.nyx_media_download.call({ provider: "reapi", jobId: "task_abc" });
    assert.strictEqual(b.saved, 1);
    await assert.rejects(() => h.tools.nyx_media_download.call({}), /give urls, or provider and jobId/);
  });

  await test("nyx_media_download: unnamed URLs get distinct safe prefixes, and a jobId keeps the job's name", async () => {
    const h = host(() => ({ ok: true, status: 200, text: completed }), okAnswer);
    const a = await h.tools.nyx_media_download.call({ urls: [CDN] });
    const b = await h.tools.nyx_media_download.call({ urls: ["https://file.deepytb.com/media/tasks/task_b/0.png"] });
    assert.strictEqual(a.saved, 1);
    assert.strictEqual(b.saved, 1);
    for (const out of [a, b]) {
      assert.ok(!out.files[0].path.includes("-undefined"), out.files[0].path);
      assert.ok(/\\nyx-media-[A-Za-z0-9]+-[0-9]+\.png$/.test(out.files[0].path), out.files[0].path);
    }
    assert.notStrictEqual(a.files[0].path, b.files[0].path, "two unnamed downloads never overwrite each other");
    const targets = h.proc.runs.filter((r) => /curl|nyx-fetch/.test(r.program)).map((r) => r.args.join(" "));
    assert.strictEqual(targets.filter((t) => t.includes(a.files[0].path)).length, 1);
    assert.strictEqual(targets.filter((t) => t.includes(b.files[0].path)).length, 1);
    const c = await h.tools.nyx_media_download.call({ urls: [CDN], provider: "reapi", jobId: "task_abc" });
    assert.match(c.files[0].path, /\\nyx-media-task_abc-[a-z0-9]+-\d+\.png$/, "links given by the caller never replace the job's own file");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();
