"use strict";

// The mosaic: large pictures among small ones, and every block the same seen from the left as from the right.
//
// The panel is a grid of equal cells. A picture takes one (S), four (L) or, when it was asked for upright, two one over
// the other (T), so every edge lines up from the top of the gallery to the bottom. A block is two cells high and is
// read from its middle outwards; two kinds of block take turns. In three columns no such block has a large picture:
// there each one is the mirror of the one before.
//
// The last pictures, too few for a block, go in rows of equal ones that fill the width: there is never a hole.

// A cell's height over its width: between the wide pictures and the square ones.
const CELL = 0.8;
const TALL = 1.2;

const BLOCKS = {
  1: ["SS"],
  2: ["L", "SS SS"],
  3: ["SS L", "L SS"],
  4: ["SS L SS", "L L"],
  5: ["L SS L", "SS SS SS SS SS"],
  6: ["SS L L SS", "L SS SS L"],
  7: ["SS L SS L SS", "L SS SS SS L"],
  8: ["L SS L SS L", "SS L SS SS L SS"],
};

const strips = (text) => text.split(" ");
const sizeOf = (list) => list.reduce((sum, one) => sum + one.length, 0);

// The same block with its outer small ones upright, for two upright pictures or more.
function upright(list) {
  const at = list.indexOf("SS");
  const to = list.lastIndexOf("SS");
  if (at < 0 || to === at) return null;
  return list.map((one, i) => (i === at || i === to ? "T" : one));
}

// `ratios`: height over width of every picture as it was asked for, so that nothing moves when one is read; 0 for what
// has none to show, such as a song or a failure.
// Returns the blocks: { from, size, strips } or, for the last one, { from, size, rows: [how many in each] }.
function plan(ratios, cols) {
  const kinds = (BLOCKS[cols] || BLOCKS[4]).map(strips);
  const out = [];
  let from = 0;
  while (from < ratios.length) {
    let use = kinds[out.length % kinds.length];
    const tall = upright(use);
    if (tall && ratios.slice(from, from + sizeOf(tall)).filter((one) => one >= TALL).length >= 2) use = tall;
    const size = sizeOf(use);
    if (from + size > ratios.length) break;
    out.push({ from: from, size: size, strips: use });
    from += size;
  }
  let left = ratios.length - from;
  if (left > 0) {
    // Too few for a row of their own: they share the rows of the block before.
    if (left < Math.ceil(cols / 2) && out.length > 0) left += out.pop().size;
    const count = Math.ceil(left / cols);
    const rows = [];
    for (let i = 0; i < count; i += 1) rows.push(Math.floor((left + i) / count));
    out.push({ from: ratios.length - left, size: left, rows: rows });
  }
  return out;
}

// Where each picture of a block goes: { height, places: [{ i, x, y, w, h }] } in whole points, `i` within the block.
function arrange(block, ratios, cols, colW, gap) {
  const cellH = Math.round(colW * CELL);
  const whole = colW * cols + gap * (cols - 1);
  const places = [];
  if (block.rows) {
    let y = 0;
    for (const count of block.rows) {
      const w = (whole - gap * (count - 1)) / count;
      const h = Math.min(Math.round(w * CELL), cellH * 2 + gap);
      for (let i = 0; i < count; i += 1) {
        const x = Math.round(i * (w + gap));
        places.push({ i: places.length, x: x, y: y, w: Math.round(i * (w + gap) + w) - x, h: h });
      }
      y += h + gap;
    }
    return { height: y - gap, places: places };
  }
  const high = cellH * 2 + gap;
  let x = 0;
  for (const one of block.strips) {
    const w = one === "L" ? colW * 2 + gap : colW;
    if (one === "SS") {
      places.push({ x: x, y: 0, w: w, h: cellH }, { x: x, y: cellH + gap, w: w, h: cellH });
    } else {
      places.push({ x: x, y: 0, w: w, h: high, tall: one === "T" });
    }
    x += w + gap;
  }
  // The upright pictures in the upright places, and the rest as they come.
  const order = ratios.map((_, i) => i);
  const wanted = places.filter((one) => one.tall);
  const talls = order.slice().sort((a, b) => ratios[b] - ratios[a] || a - b).slice(0, wanted.length).sort((a, b) => a - b);
  wanted.forEach((one, k) => (one.i = talls[k]));
  const rest = order.filter((i) => !talls.includes(i));
  for (const one of places) if (one.i === undefined) one.i = rest.shift();
  // What has no picture leaves the large place to one that has.
  for (const large of places.filter((one) => one.w > colW && !(ratios[one.i] > 0))) {
    const small = places.find((one) => one.w <= colW && ratios[one.i] > 0);
    if (small) [large.i, small.i] = [small.i, large.i];
  }
  return { height: high, places: places.map((one) => ({ i: one.i, x: one.x, y: one.y, w: one.w, h: one.h })) };
}

module.exports = { plan: plan, arrange: arrange };
