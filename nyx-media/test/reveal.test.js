"use strict";

// The reveal field: the share of lit cells is the percentage, frames swap only once decoded, and ids are released.

const assert = require("assert");
const reveal = require("../lib/reveal");

const spec = (percent) => ({ seed: "task_1", w: 340, h: 160, pitch: 11, percent: percent, clear: { rx: 120, ry: 56 }, dark: true });
const cells = reveal.layoutOf(spec(0));
const rects = (svg) => (svg.match(/<rect /g) || []).length;

assert(cells.length > 150, "a full field: " + cells.length);
for (const p of [0, 1, 42, 99, 100]) {
  assert.strictEqual(rects(reveal.litSvg(spec(p), cells)), Math.round((cells.length * p) / 100), "lit at " + p);
}
assert.deepStrictEqual(reveal.layoutOf(spec(50)), cells, "the order does not depend on the progress");
assert.notDeepStrictEqual(reveal.layoutOf(Object.assign(spec(0), { seed: "task_2" })), cells, "each job has its own");

let clock = 0;
let ready = true;
let made = 0;
const live = new Set();
const images = {
  FromSvg: () => {
    made += 1;
    live.add(made);
    return made;
  },
  State: () => ({ status: ready ? "loaded" : "loading" }),
  Release: (id) => live.delete(id),
};
const field = reveal.create({ images: images, now: () => clock });
const first = field.draw("a", spec(10));
assert(first.lit !== null && live.size === 3);
ready = false;
assert.strictEqual(field.draw("a", spec(11)).lit, first.lit, "the last frame stays while the next decodes");
ready = true;
const warming = field.draw("a", spec(11));
assert(warming.lit === first.lit && warming.warm.length === 2, "a decoded frame is warmed up before it shows");
clock += 250;
assert.strictEqual(field.draw("a", spec(11)).lit, warming.warm[0]);
assert.strictEqual(live.size, 5, "the old frame outlives the swap");
clock += 250;
field.draw("a", spec(11));
assert.strictEqual(live.size, 3, "the old frame is released");
for (let i = 0; i < 20; i++) {
  field.draw("job" + i, spec(5));
}
assert(live.size <= 32, "under the host's cap: " + live.size);
clock = 10000;
field.sweep();
assert.strictEqual(live.size, 0, "idle fields are freed");
const switching = reveal.create({ images: images, now: () => 50000 });
switching.draw("theme", spec(10));
assert.strictEqual(live.size, 3, "one theme's field is live");
switching.draw("theme", Object.assign({}, spec(10), { dark: false }));
assert.strictEqual(live.size, 3, "changing the theme frees the other theme's field at once, leaving room under the 32 SVG cap");
switching.draw("other", Object.assign({}, spec(10), { seed: "task_3" }));
switching.draw("other-2", Object.assign({}, spec(10), { seed: "task_4" }));
assert(live.size <= 12 && live.size <= 32, "live SVGs stay bounded: " + live.size);
assert.strictEqual(reveal.create({ images: null, now: () => 0 }).draw("a", spec(1)), null);
console.log("ok   reveal");
