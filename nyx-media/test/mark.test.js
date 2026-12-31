"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const mark = require("../lib/mark");

const ui = {};
for (const name of ["box", "image", "video", "shader", "text"]) ui[name] = (props, kids) => ({ type: name, props: props, kids: kids || [] });

function host(value) {
  const calls = [];
  const state = { value: value };
  const services = {
    Shaders: { Create: (source) => { calls.push("create " + source); return "sh"; }, Release: (id) => calls.push("release " + id) },
    Contracts: { Use: (id) => { assert.equal(id, "minimal-pond.pictures"); return { Get: () => state.value }; } },
  };
  return { ctx: { GetService: (name) => services[name] }, calls, state };
}

test("mark: without a theme that asks for it, a picture is drawn as it always was", () => {
  const h = host(null);
  const own = mark.create(h.ctx).wrap(ui);
  assert.equal(own.image({ w: 10, h: 10 }).type, "image");
  assert.deepEqual(h.calls, []);
  assert.equal(mark.create({ GetService: () => { throw new Error("no"); } }).wrap(ui), ui);
});

test("mark: images and videos carry the mark while the theme runs, and lose it with the theme", () => {
  const h = host({ v: 1, wgsl: "grid" });
  const own = mark.create(h.ctx).wrap(ui);
  for (const name of ["image", "video"]) {
    const node = own[name]({ key: "k", w: 40, h: 30, radius: 12 });
    assert.deepEqual([node.type, node.props.w, node.props.h, node.props.shader], ["shader", 40, 30, "sh"]);
    assert.deepEqual(node.kids.map((kid) => [kid.type, kid.props.radius]), [[name, 12]]);
  }
  assert.equal(own.image({ w: 9, h: 9, pin: { left: 0 } }).type, "image", "a light over a block that is being made is not a picture");
  assert.equal(own.text, ui.text);
  assert.deepEqual(h.calls, ["create grid"], "one shader for all of them");
  h.state.value = null;
  assert.equal(own.image({ w: 40, h: 30 }).type, "image");
  assert.deepEqual(h.calls, ["create grid", "release sh"]);
});
