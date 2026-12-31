"use strict";

// The voice keys of the Bots plugin. Every key here is made up; findstr is the real one of Windows.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const botsKeys = require("../lib/bots-keys");

const ENV = "\ufeffFISH_API_KEY=fish-1\r\n# XAI_API_KEY=old\r\nBRIDGE_TOOL_TOKEN=secret-token\r\nOPENAI_API_KEY=secret-openai\r\nELEVENLABS_API_KEY=\r\nXAI_API_KEY = \"xai-1\"";

test("bots keys: a mark at the start, quotes, comments and empty ones", () => {
  const plain = { ...botsKeys.parse(ENV) };
  assert.deepEqual(plain, { fishaudio: "fish-1", xai: "xai-1" });
  assert.equal(botsKeys.parse("ï»¿FISH_API_KEY=fish-1").fishaudio, "fish-1");
  assert.deepEqual(botsKeys.parse("FISH_API_KEY=two words"), {});
  assert.equal(botsKeys.fileOf("C:\\data\\plugin-data\\nyx-media\\"), "C:\\data\\plugin-data\\bots\\.env");
  assert.equal(botsKeys.fileOf(""), "");
});

test("bots keys: only the lines asked for leave the file, once for several questions, and no key is in a command line", { skip: process.platform !== "win32" }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nyx-bots-"));
  try {
    fs.mkdirSync(path.join(root, "bots"));
    fs.writeFileSync(path.join(root, "bots", ".env"), ENV);
    const runs = [];
    let clock = 0;
    const keys = botsKeys.create({
      dataDir: () => path.join(root, "nyx-media"),
      now: () => clock,
      process: {
        RunAsync: (spec) =>
          new Promise((done) => execFile(spec.program, spec.args, (err, stdout) => (runs.push({ args: spec.args.join(" "), stdout }), done({ ok: !err, stdout })))),
      },
    });
    assert.deepEqual(await Promise.all(["fishaudio", "xai", "elevenlabs"].map(keys.get)), ["fish-1", "xai-1", ""]);
    assert.equal(runs.length, 1);
    assert.ok(!/secret-/.test(runs[0].stdout), "the other keys stay in the file");
    assert.ok(!/fish-1|xai-1/.test(runs[0].args));
    clock = 60000;
    fs.rmSync(path.join(root, "bots"), { recursive: true });
    assert.equal(await keys.get("fishaudio"), "", "without Bots there is no key");
    assert.equal(keys.has("reapi"), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
