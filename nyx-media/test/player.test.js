"use strict";

// The player's state against a fake Audio service: play, pause, go on, change song, end, and the automatic stop.

const assert = require("assert");
const player = require("../lib/player");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function make(extra) {
  const calls = [];
  const ends = [];
  const waits = [];
  const failed = [];
  const env = { keep: true, position: { time: 3, duration: 30 }, sounding: true };
  const audio = {
    Pause: () => calls.push("pause"),
    Resume: () => calls.push("resume"),
    Stop: () => calls.push("stop"),
    Seek: (time) => calls.push("seek " + time),
    Position: () => env.position,
  };
  const p = player.create(
    Object.assign(
      {
        audio: () => audio,
        start: (path) => {
          calls.push("start " + path);
          if (env.sounding) p.sounding();
          return new Promise((resolve) => ends.push(resolve));
        },
        spawn: (fn) => fn(),
        wait: () => new Promise((resolve) => waits.push(resolve)),
        keep: () => env.keep,
        changed: () => {},
        tick: () => {},
        failed: (path) => failed.push(path),
      },
      extra,
    ),
  );
  const tick = async () => {
    waits.splice(0).forEach((go) => go());
    await settle();
  };
  return { p, calls, ends, failed, env, audio, tick };
}

const tests = {
  "play, pause and go on from the same button": async () => {
    const { p, calls } = make();
    p.toggle("a");
    assert.strictEqual(p.state("a").status, "playing");
    p.toggle("a");
    assert.strictEqual(p.state("a").status, "paused");
    p.toggle("a");
    assert.strictEqual(p.state("a").status, "playing");
    assert.deepStrictEqual(calls, ["start a", "pause", "seek 3", "resume"]);
  },
  "another song stops the first, whose late end changes nothing": async () => {
    const { p, calls, ends, failed } = make();
    p.toggle("a");
    p.toggle("b");
    assert.deepStrictEqual(calls, ["start a", "stop", "start b"]);
    ends[0](false);
    await settle();
    assert.strictEqual(p.state("b").status, "playing");
    assert.deepStrictEqual(failed, []);
  },
  "the end returns to play; a file that cannot be played is reported": async () => {
    const { p, ends, failed } = make();
    p.toggle("a");
    ends[0](true);
    await settle();
    assert.strictEqual(p.active(), "");
    assert.deepStrictEqual(failed, []);
    p.toggle("a");
    ends[1](false);
    await settle();
    assert.deepStrictEqual(failed, ["a"]);
  },
  "closing the panel stops it, playing or paused": async () => {
    for (const paused of [false, true]) {
      const { p, calls, env, tick } = make();
      p.toggle("a");
      if (paused) p.toggle("a");
      await tick();
      assert.strictEqual(p.active(), "a");
      env.keep = false;
      await tick();
      assert.strictEqual(p.active(), "");
      assert.strictEqual(calls[calls.length - 1], "stop");
    }
  },
  "the position is read while it plays": async () => {
    const { p, tick } = make();
    p.toggle("a");
    await tick();
    assert.deepStrictEqual(p.state("a"), { status: "playing", time: 3, duration: 30 });
  },
  "pressing while the file is still being read cancels it": async () => {
    const { p, calls, env } = make();
    env.sounding = false;
    p.toggle("a");
    p.toggle("a");
    assert.strictEqual(p.active(), "");
    assert.deepStrictEqual(calls, ["start a", "stop"]);
  },
  "a host without Pause stops instead": async () => {
    const { p, calls, audio } = make();
    delete audio.Pause;
    p.toggle("a");
    p.toggle("a");
    assert.strictEqual(p.active(), "");
    assert.deepStrictEqual(calls, ["start a", "stop"]);
  },
};

(async () => {
  let failures = 0;
  for (const [name, run] of Object.entries(tests)) {
    try {
      await run();
      console.log("ok   " + name);
    } catch (err) {
      failures += 1;
      console.log("FAIL " + name + "\n     " + err.stack);
    }
  }
  process.exit(failures ? 1 : 0);
})();
