"use strict";
const test = require("node:test");
const assert = require("node:assert");
const scroll = require("../lib/scroll");

function harness(options) {
  const ui = {};
  for (const name of ["box", "row", "col", "image", "icon", "text", "surface", "iconButton", "button", "field", "frame"]) ui[name] = (props, children) => ({ type: name, props: props || {}, children: children || [] });
  const h = { time: 1000, timers: [], full: true, draws: 0, pressed: [] };
  h.wheel = scroll.create({
    ui: ui,
    covered: () => h.full,
    changed: () => (h.draws += 1),
    defer: (ms, fn) => h.timers.push({ at: h.time + ms, fn: fn }),
    now: () => h.time,
  });
  h.pass = (ms) => {
    const end = h.time + ms;
    for (;;) {
      const next = h.timers.filter((one) => one.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      h.timers.splice(h.timers.indexOf(next), 1);
      h.time = Math.max(h.time, next.at);
      next.fn();
    }
    h.time = end;
  };
  const rows = Array.from({ length: 50 }, (_, i) => i);
  h.opts = Object.assign({ name: "grid", w: 1000, h: 600, rows: rows, key: (row) => "r" + row, version: () => "", height: () => 100, exact: true, gap: 0, px: 0, pb: 0, build: (row) => ({ type: "text", props: {}, children: [], row: row }), hit: (row, x, y) => ({ id: "r" + row, press: () => h.pressed.push(row), plain: y < 70 }) }, options);
  h.draw = () => h.wheel.render(h.opts, (_key, _version, make) => make());
  h.middle = () => h.wheel.middle(1);
  return h;
}
const find = (node, visit) => (node ? [node].filter(visit).concat(...(node.children || []).map((one) => find(one, visit))) : []);
const scroller = (tree) => find(tree, (n) => /^nyx-wheel-(middle|edges):/.test(String(n.props.key)))[0];
const surface = (tree) => find(tree, (n) => n.props.key === "nyx-wheel-pointer")[0];
const shown = (tree) => find(tree, (n) => String(n.props.key).startsWith("at:")).map((n) => [n.props.key, n.props.pin.top]);
// What the host says once a scroller is mounted at its end.
const land = (node, y) => node.props.onScroll({ y: y, maxY: y });

test("scroll: the wheel in the composer's column and at the sides moves the same rows", () => {
  const h = harness();
  h.draw();
  scroller(h.middle()).props.onScroll({ y: 250, maxY: 4400 });
  assert.equal(shown(h.draw()).find((one) => one[0] === "at:r3")[1], 50);
  h.pass(300);
  // The other one is mounted anew at that place, and what it says before it is there does not count.
  const edges = scroller(h.draw());
  assert.equal(edges.props.stickBottom, true);
  edges.props.onScroll({ y: 0, maxY: 250 });
  assert.equal(h.wheel.at(), 250);
  land(edges, 250);
  const settled = scroller(h.draw());
  assert.equal(settled.props.key, edges.props.key);
  assert.equal(settled.props.stickBottom, false);
  settled.props.onScroll({ y: 400, maxY: 4400 });
  assert.equal(h.wheel.at(), 400);
});

test("scroll: only the rows near the window are built, and never past the end", () => {
  const h = harness();
  h.draw();
  scroller(h.middle()).props.onScroll({ y: 99999, maxY: 4400 });
  const rows = shown(h.draw());
  assert.equal(h.wheel.at(), 4400);
  assert.equal(rows.at(-1)[0], "at:r49");
  assert.ok(rows.length < 20);
});

test("scroll: over a picture the scroller stays, and a click goes to the picture that is there now", () => {
  const h = harness();
  h.draw();
  for (let x = 100; x < 160; x += 10) surface(h.middle()).props.onPointerMove({ x: x, y: 230, width: 700 });
  assert.ok(h.middle(), "nothing to step aside for");
  assert.ok(h.wheel.holds("r2"));
  const click = (y) => {
    surface(h.middle()).props.onPointerDown({ x: 150, y: y, width: 700, button: "left" });
    surface(h.middle()).props.onPointerUp({ x: 150, y: y, width: 700, button: "left" });
  };
  click(230);
  scroller(h.middle()).props.onScroll({ y: 300, maxY: 4400 });
  h.draw();
  // The surface is as tall as the list: the same place of the window is 300 further down on it.
  click(530);
  assert.deepEqual(h.pressed, [2, 5]);
});

test("scroll: where there are buttons it steps aside as the pointer moves, and comes back", () => {
  const h = harness();
  h.draw();
  surface(h.middle()).props.onPointerMove({ x: 100, y: 85, width: 700 });
  surface(h.middle()).props.onPointerMove({ x: 104, y: 85, width: 700 });
  assert.equal(h.middle(), null);
  h.pass(400);
  assert.ok(h.middle());
  // Not while the wheel is turning.
  scroller(h.middle()).props.onScroll({ y: 5, maxY: 4400 });
  surface(h.middle()).props.onPointerMove({ x: 100, y: 90, width: 700 });
  surface(h.middle()).props.onPointerMove({ x: 110, y: 90, width: 700 });
  assert.ok(h.middle());
});

test("scroll: a field keeps the pointer until it leaves", () => {
  const h = harness({ hit: undefined });
  h.draw();
  const field = h.wheel.ui.field({ key: "f" });
  surface(h.middle()).props.onPointerMove({ x: 100, y: 85, width: 700 });
  surface(h.middle()).props.onPointerMove({ x: 104, y: 85, width: 700 });
  field.props.onHover({ entered: true });
  h.pass(3000);
  assert.equal(h.middle(), null);
  field.props.onHover({ entered: false });
  h.pass(500);
  assert.ok(h.middle());
});

test("scroll: the showcase goes one by one, and a list is where it was left", () => {
  const h = harness();
  h.draw();
  scroller(h.middle()).props.onScroll({ y: 700, maxY: 4400 });
  h.draw();
  const steps = [];
  const list = h.opts;
  h.opts = Object.assign({}, list, { name: "showcase", rows: ["one"], step: (by) => steps.push(by), hit: undefined });
  h.draw();
  const first = scroller(h.middle());
  land(first, 500);
  scroller(h.middle()).props.onScroll({ y: 620, maxY: 1000 });
  first.props.onScroll({ y: 800, maxY: 1000 });
  assert.deepEqual(steps, [1], "the rest of the same turn is not another step");
  h.opts = list;
  h.draw();
  assert.equal(h.wheel.at(), 700);
});

test("scroll: beside the chat, or under a picture that is open, there is no scroller over the column", () => {
  const h = harness();
  h.draw();
  h.wheel.pause(true);
  assert.equal(h.middle(), null);
  h.wheel.pause(false);
  assert.ok(h.middle());
  h.full = false;
  assert.equal(h.middle(), null);
  const plain = h.wheel.ui.box({ onPress: () => {} });
  assert.equal(plain.props.onHover, undefined);
});
