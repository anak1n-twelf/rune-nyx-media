"use strict";
const test = require("node:test");
const assert = require("node:assert");
const mosaic = require("../lib/mosaic");

const GAP = 8;
const COL = 200;
const mirrorOf = (places, whole) => places.map((p) => [whole - p.x - p.w, p.y, p.w, p.h].join()).sort();
const plain = (places) => places.map((p) => [p.x, p.y, p.w, p.h].join()).sort();

function galleries(visit) {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let cols = 1; cols <= 8; cols += 1) {
    for (let total = 1; total <= 60; total += 1) {
      const ratios = Array.from({ length: total }, () => [0.5625, 0.75, 1, 1.33, 1.78][Math.floor(random() * 5)]);
      const blocks = mosaic.plan(ratios, cols);
      visit(cols, total, ratios, blocks, blocks.map((b) => mosaic.arrange(b, ratios.slice(b.from, b.from + b.size), cols, COL, GAP)));
    }
  }
}

test("mosaic: every picture once, in order of blocks", () => {
  galleries((cols, total, _ratios, blocks, plans) => {
    let from = 0;
    blocks.forEach((block, b) => {
      assert.equal(block.from, from);
      assert.deepEqual(plans[b].places.map((p) => p.i).sort((x, y) => x - y), Array.from({ length: block.size }, (_, i) => i));
      from += block.size;
    });
    assert.equal(from, total);
  });
});

test("mosaic: no hole and nothing over anything, at the end of the gallery too", () => {
  galleries((cols, total, _ratios, _blocks, plans) => {
    const whole = cols * COL + (cols - 1) * GAP;
    for (const plan of plans) {
      // Any horizontal line that meets pictures meets them from edge to edge, with one gap between two.
      for (const y of new Set(plan.places.flatMap((p) => [p.y, p.y + p.h - 1]))) {
        const row = plan.places.filter((p) => y >= p.y && y < p.y + p.h).sort((a, b) => a.x - b.x);
        let x = 0;
        for (const p of row) {
          assert(Math.abs(p.x - x) <= 1, cols + "/" + total + " at " + y);
          x = p.x + p.w + GAP;
        }
        assert(Math.abs(x - GAP - whole) <= 1);
      }
      assert.equal(Math.max(...plan.places.map((p) => p.y + p.h)), plan.height);
    }
  });
});

test("mosaic: each block is its own mirror; with three columns, the mirror of the one before", () => {
  galleries((cols, total, _ratios, blocks, plans) => {
    const whole = cols * COL + (cols - 1) * GAP;
    plans.forEach((plan, b) => {
      const other = cols === 3 && blocks[b].strips ? plans[b - 1] : plan;
      if (!other || !blocks[b].strips) return;
      assert.deepEqual(plain(plan.places), mirrorOf(other.places, whole), cols + "/" + total + " block " + b);
    });
  });
});

test("mosaic: large ones among small ones, and upright pictures in upright places", () => {
  for (let cols = 2; cols <= 8; cols += 1) {
    const ratios = Array(60).fill(0.5625);
    const sizes = new Set(mosaic.plan(ratios, cols).filter((b) => b.strips).flatMap((b) => mosaic.arrange(b, ratios.slice(b.from, b.from + b.size), cols, COL, GAP).places.map((p) => p.w)));
    assert.equal(sizes.size, 2, cols + " columns");
  }
  const ratios = [1.78, 0.56, 1.78, 0.56, 0.56, 0.56, 0.56, 0.56];
  const [first] = mosaic.plan(ratios, 4);
  const out = mosaic.arrange(first, ratios.slice(0, first.size), 4, COL, GAP);
  assert.deepEqual(out.places.filter((p) => p.h > p.w).map((p) => p.i).sort(), [0, 2]);
});

test("mosaic: a failure or a song takes a large place only when nothing else can", () => {
  const large = (ratios) => mosaic.arrange({ from: 0, size: 5, strips: ["SS", "L", "SS"] }, ratios, 4, COL, GAP).places.filter((p) => p.w > COL).map((p) => p.i);
  assert.deepEqual(large([1, 1, 0, 1, 1]), [0]);
  assert.deepEqual(large([0, 0, 0, 0, 1]), [4]);
  assert.deepEqual(large([0, 0, 0, 0, 0]), [2]);
});
