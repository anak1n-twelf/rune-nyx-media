"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const pictures = require("../lib/pictures");

function setup(extra) {
  const host = { next: 0, live: new Map(), released: [], reads: [], refreshed: 0, timers: [], time: 1000 };
  const deps = Object.assign(
    {
      images: {
        FromEncoded: (bytes) => { const id = "i" + ++host.next; host.live.set(id, bytes); return id; },
        State: (id) => (host.live.has(id) ? { status: "loaded" } : { status: "failed", error: "no such image" }),
        Release: (id) => { host.released.push(id); host.live.delete(id); },
      },
      request: (path, done, size) => host.reads.push({ path, done, size }),
      now: () => host.time,
      refresh: () => { host.refreshed += 1; },
      defer: (ms, fn) => host.timers.push({ ms, fn }),
    },
    extra || {},
  );
  return { host, pics: pictures.create(deps) };
}

test("a picture is read once and drawn when it lands", () => {
  const { host, pics } = setup();
  assert.deepEqual(pics.get("a.png"), { pending: true });
  assert.deepEqual(pics.get("a.png"), { pending: true });
  assert.equal(host.reads.length, 1);
  assert.equal(host.reads[0].size, "thumb");
  host.reads[0].done("bytes", false);
  assert.equal(host.refreshed, 1);
  assert.equal(pics.get("a.png").id, "i1");
});

test("the thumbnail and the full picture are separate", () => {
  const { host, pics } = setup();
  pics.get("a.png");
  pics.get("a.png", "full");
  assert.deepEqual(host.reads.map((r) => r.size), ["thumb", "full"]);
});

test("the last picture of a batch redraws, the others do not", () => {
  const { host, pics } = setup();
  pics.get("a.png");
  pics.get("b.png");
  host.reads[0].done("a", true);
  assert.equal(host.refreshed, 0);
  host.reads[1].done("b", false);
  assert.equal(host.refreshed, 1);
});

test("a picture the host dropped comes back by itself, however often it happens", () => {
  const { host, pics } = setup();
  pics.get("a.png");
  host.reads[0].done("bytes", false);
  for (let round = 1; round <= 12; round += 1) {
    assert.ok(pics.get("a.png").id, "drawn in round " + round);
    host.live.clear();
    host.time += 60000;
    assert.deepEqual(pics.get("a.png"), { pending: true });
    host.reads[round].done("bytes", false);
  }
});

test("an unreadable file is tried a few times, further apart, and then given up", () => {
  const { host, pics } = setup();
  pics.get("bad.png");
  host.reads[0].done(null, false);
  assert.deepEqual(pics.get("bad.png"), { pending: true });
  assert.equal(host.timers.length, 1);
  assert.equal(host.reads.length, 1, "not before its pause");
  for (let i = 1; i < pictures.MAX_ATTEMPTS; i += 1) {
    host.time += 30000;
    pics.get("bad.png");
    assert.equal(host.reads.length, i + 1);
    host.reads[i].done(null, false);
  }
  host.time += 999999;
  assert.equal(pics.get("bad.png"), null);
  assert.equal(host.reads.length, pictures.MAX_ATTEMPTS);
});

test("the least recently drawn pictures are released", () => {
  const { host, pics } = setup({ request: (path, done) => done(path, false) });
  for (let i = 0; i < pictures.MAX_THUMBS; i += 1) pics.get("p" + i);
  pics.get("p0");
  pics.get("extra");
  assert.deepEqual(host.released, ["i2"]);
  assert.equal(pics.count(), pictures.MAX_THUMBS);
});

test("files without a job, files read again and dispose all release", () => {
  const { host, pics } = setup({ request: (path, done) => done(path, false) });
  pics.get("a");
  pics.get("b");
  pics.get("c");
  pics.prune([{ files: ["a", "b"] }, {}]);
  assert.deepEqual(host.released, ["i3"]);
  pics.forget(["a"]);
  assert.equal(pics.has("a"), false);
  pics.dispose();
  assert.equal(host.live.size, 0);
});

test("a style picture outside the jobs stays while the Styles screen asks for it", () => {
  const { host, pics } = setup({ request: (path, done) => done(path, false) });
  pics.get("style.png");
  pics.get("gone.png");
  pics.prune([{ files: ["a"] }], ["style.png"]);
  assert.equal(pics.has("style.png"), true);
  assert.equal(pics.has("gone.png"), false);
  pics.prune([{ files: ["a"] }], []);
  assert.equal(pics.has("style.png"), false);
});

test("a read that lands after its picture was dropped is ignored", () => {
  const { host, pics } = setup();
  pics.get("a");
  pics.forget(["a"]);
  host.reads[0].done("late", false);
  assert.equal(host.next, 0);
});

test("without the host services there is simply no picture", () => {
  assert.equal(setup({ request: undefined }).pics.get("a"), null);
  assert.equal(setup({ images: {} }).pics.get("a"), null);
});
