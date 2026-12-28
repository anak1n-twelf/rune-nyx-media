"use strict";

const assert = require("assert");
const codex = require("../lib/codex");

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (err) {
    failed += 1;
    console.log("FAIL " + name + "\n     " + String(err && err.message));
  }
}

(async () => {
  console.log("codex: lib/codex.js\n");

  await test("buildPrompt includes $imagegen instruction, options and user prompt", () => {
    const out = codex.buildPrompt({
      prompt: "a glowing fox in a forest",
      options: { size: "1536x1024", quality: "high", background: "transparent" },
    });
    assert.ok(out.includes("$imagegen"));
    assert.ok(out.includes("size: 1536x1024"));
    assert.ok(out.includes("quality: high"));
    assert.ok(out.includes("background: transparent"));
    assert.ok(out.includes("a glowing fox in a forest"));
  });

  await test("buildPrompt rejects empty prompt", () => {
    assert.throws(() => codex.buildPrompt({ prompt: "   " }), /prompt/);
  });

  await test("parseStatusOutput detects logged-in ChatGPT session and version", () => {
    const st = codex.parseStatusOutput("codex-cli 0.179.0\nLogged in using ChatGPT\n", "", true);
    assert.strictEqual(st.ok, true);
    assert.strictEqual(st.installed, true);
    assert.strictEqual(st.loggedIn, true);
    assert.strictEqual(st.version, "0.179.0");
    assert.ok(st.note.includes("0.179.0"));
  });

  await test("parseStatusOutput does not treat 'Not logged in' as signed in", () => {
    const st = codex.parseStatusOutput("codex-cli 0.179.0\nNot logged in\n", "", false);
    assert.strictEqual(st.ok, false);
    assert.strictEqual(st.installed, true);
    assert.strictEqual(st.loggedIn, false);
    assert.ok(/Not logged in/.test(st.note), st.note);
  });

  await test("parseStatusOutput detects missing CLI", () => {
    const st = codex.parseStatusOutput("CODEX_NOT_FOUND\n", "", false);
    assert.strictEqual(st.ok, false);
    assert.strictEqual(st.installed, false);
    assert.strictEqual(st.loggedIn, false);
  });

  await test("generateImage passes prompt on stdin and parses NYX_SAVED paths", async () => {
    let seen = null;
    const fakeProcess = {
      RunAsync: async (spec) => {
        seen = spec;
        return {
          ok: true,
          code: 0,
          stdout: "some log\nNYX_SAVED:D:\\Opencode\\MediaGenerated\\codex-123.png\n",
          stderr: "",
        };
      },
    };
    const out = await codex.generateImage(
      { model: "gpt-image-2", prompt: "arcane skyline", options: { size: "1024x1024" } },
      "D:\\Opencode\\MediaGenerated",
      fakeProcess,
    );
    assert.strictEqual(seen.program, "powershell.exe");
    assert.ok(seen.stdin.includes("arcane skyline"));
    assert.strictEqual(out.provider, "openai");
    assert.strictEqual(out.model, "gpt-image-2");
    assert.strictEqual(out.completed, true);
    assert.deepStrictEqual(out.files, ["D:\\Opencode\\MediaGenerated\\codex-123.png"]);
  });

  await test("generateImage throws with stderr when no image is produced", async () => {
    const fakeProcess = {
      RunAsync: async () => ({ ok: false, code: 2, stdout: "", stderr: "rate limit reached" }),
    };
    await assert.rejects(
      () => codex.generateImage({ prompt: "fox" }, "D:\\Opencode\\MediaGenerated", fakeProcess),
      /rate limit reached/,
    );
  });

  await test("generateImage: the PowerShell script is constant, the folder and job travel in env, and stdin/stdout are UTF-8", async () => {
    let seen = null;
    const folder = "D:\\Opencode\\O'Brien \u2019; Write-Output INJECTED $x";
    const fakeProcess = {
      RunAsync: async (spec) => {
        seen = spec;
        return { ok: true, code: 0, stdout: "NYX_SAVED:D:\\out\\c.png\n", stderr: "" };
      },
    };
    const out = await codex.generateImage({ prompt: "un ni\u00f1o con crisantemos \u4f60\u597d", options: {} }, folder, fakeProcess);
    assert.strictEqual(seen.args[seen.args.length - 1], codex.GENERATION_SCRIPT);
    assert.ok(!seen.args.join(" ").includes("INJECTED"), "the folder never enters the command line");
    assert.strictEqual(seen.env.NYX_DEST, folder);
    assert.ok(/^codex-[a-z0-9]+$/.test(seen.env.NYX_JOB), seen.env.NYX_JOB);
    assert.ok(seen.stdin.includes("un ni\u00f1o con crisantemos"), "the prompt is passed unchanged on stdin");
    assert.strictEqual(out.completed, true);
    const script = codex.GENERATION_SCRIPT;
    assert.ok(script.includes("New-Object Text.UTF8Encoding $false"));
    assert.ok(script.includes("$OutputEncoding = $utf8"));
    assert.ok(script.includes("[Console]::OutputEncoding = $utf8"));
    assert.ok(script.includes("OpenStandardInput(), $utf8"));
    assert.ok(script.includes("OpenStandardOutput(), $utf8"));
    assert.ok(script.includes("Local\\nyx-media-codex"), "a mutex serializes generations across windows");
    assert.ok(!script.includes(".codex\\generated_images") || !script.includes("foundDest"), "the any-new-image fallback is gone");
    assert.ok(!script.includes("$foundDest"));
  });

  await test("generateImage: two generations in one window never overlap", async () => {
    let active = 0;
    let peak = 0;
    const fakeProcess = {
      RunAsync: async (spec) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        return { ok: true, code: 0, stdout: "NYX_SAVED:D:\\out\\" + spec.env.NYX_JOB + ".png\n", stderr: "" };
      },
    };
    const [a, b] = await Promise.all([
      codex.generateImage({ prompt: "one" }, "D:\\out", fakeProcess),
      codex.generateImage({ prompt: "two" }, "D:\\out", fakeProcess),
    ]);
    assert.strictEqual(peak, 1, "one Codex generation at a time (peak " + peak + ")");
    assert.ok(a.files[0].endsWith(".png") && b.files[0].endsWith(".png"));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
})();
