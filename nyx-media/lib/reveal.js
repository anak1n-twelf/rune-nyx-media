"use strict";

// The reveal: how a running job shows its progress. The card is a field of small cells that light up one by one
// until the picture arrives. Exactly p % of the cells are lit at p %, so the field is the progress and not a
// decoration of it. The order comes from soft noise seeded by the job id, so every job grows its own pattern.
//
// create({ images, now }) -> { draw(key, spec), sweep() }
//   spec: { seed, w, h, pitch, percent, clear: { rx, ry }, dark }
//   draw() answers { base, lit, next, warm } or null. next = the cells about to light, which the panel pulses;
//   warm = the ids of the coming frame, to be drawn almost invisible.

const COLORS = [[139, 124, 246], [79, 163, 247], [247, 168, 196]];
// Each stream holds its base and at most two frames of two images, and the host keeps 32 live SVG ids per plugin: six
// streams leave room for the two pictures the panel draws behind them.
const MAX_STREAMS = 6;
const IDLE_MS = 5000;
const LAYOUTS_MAX = 16;
// The host shows nothing for one frame when a decoded image is first drawn. So a new frame is drawn almost
// invisible for this long before it takes over, and the old one is freed only this long after it left.
const SETTLE_MS = 200;
// The share of cells drawn as "about to light".
const NEXT_SHARE = 0.06;
// A freshly lit cell is almost white and settles into its color over this share of the field.
const FRESH_SHARE = 0.05;

function hashOf(text) {
  let h = 2166136261;
  const value = String(text);
  for (let i = 0; i < value.length; i++) {
    h = Math.imul(h ^ value.charCodeAt(i), 16777619) >>> 0;
  }
  return h >>> 0;
}

// A repeatable 0..1 value for a grid point.
function randomAt(seed, x, y) {
  let h = (seed ^ Math.imul(x + 101, 374761393) ^ Math.imul(y + 57, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noiseAt(seed, x, y) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const smooth = (t) => t * t * (3 - 2 * t);
  const fx = smooth(x - x0);
  const fy = smooth(y - y0);
  const top = randomAt(seed, x0, y0) * (1 - fx) + randomAt(seed, x0 + 1, y0) * fx;
  const low = randomAt(seed, x0, y0 + 1) * (1 - fx) + randomAt(seed, x0 + 1, y0 + 1) * fx;
  return top * (1 - fy) + low * fy;
}

function colorAt(t) {
  const at = Math.min(0.9999, Math.max(0, t)) * (COLORS.length - 1);
  const i = Math.floor(at);
  return COLORS[i].map((value, n) => value + (COLORS[i + 1][n] - value) * (at - i));
}

function rgb(color) {
  return "rgb(" + color.map((value) => Math.round(value)).join(",") + ")";
}

// Every visible cell in the order it lights. An ellipse in the middle stays empty, so the text over it reads well.
function layoutOf(spec) {
  const seed = hashOf(spec.seed);
  const pitch = spec.pitch;
  const cols = Math.max(1, Math.floor(spec.w / pitch));
  const rows = Math.max(1, Math.floor(spec.h / pitch));
  const left = (spec.w - cols * pitch) / 2;
  const top = (spec.h - rows * pitch) / 2;
  const cells = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = left + (col + 0.5) * pitch;
      const y = top + (row + 0.5) * pitch;
      const away = Math.hypot((x - spec.w / 2) / spec.clear.rx, (y - spec.h / 2) / spec.clear.ry);
      const alpha = Math.min(1, (away - 0.85) / 0.5);
      if (alpha < 0.12) {
        continue;
      }
      const grain = randomAt(seed + 7, col, row);
      cells.push({
        x: x,
        y: y,
        alpha: alpha * (0.5 + 0.4 * grain),
        color: colorAt((x / spec.w) * 0.7 + (y / spec.h) * 0.3),
        order: noiseAt(seed, col / 4.5, row / 4.5) + 0.22 * grain,
      });
    }
  }
  cells.sort((a, b) => a.order - b.order);
  return cells;
}

function litCount(total, percent) {
  return Math.round((total * Math.min(100, Math.max(0, percent))) / 100);
}

function svgOf(spec, cells, paint) {
  const size = Math.max(3, spec.pitch - 4);
  const r = Math.max(1, size * 0.3).toFixed(1);
  const body = cells
    .map((cell, i) => {
      const [fill, alpha] = paint(cell, i);
      return (
        `<rect x="${(cell.x - size / 2).toFixed(1)}" y="${(cell.y - size / 2).toFixed(1)}" width="${size}" height="${size}" ` +
        `rx="${r}" fill="${fill}" fill-opacity="${alpha.toFixed(2)}"/>`
      );
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.w}" height="${spec.h}" viewBox="0 0 ${spec.w} ${spec.h}">${body}</svg>`;
}

function litSvg(spec, cells) {
  const count = litCount(cells.length, spec.percent);
  const fresh = Math.max(1, cells.length * FRESH_SHARE);
  // New cells flash towards white on a dark card and towards a deeper tone of their own color on a light one.
  const flash = (value) => (spec.dark ? 255 : value * 0.55);
  return svgOf(spec, cells.slice(0, count), (cell, i) => {
    const heat = Math.max(0, 1 - (count - 1 - i) / fresh);
    return [rgb(cell.color.map((value) => value + (flash(value) - value) * heat * 0.75)), Math.min(1, cell.alpha + heat * 0.3)];
  });
}

function nextSvg(spec, cells) {
  const count = litCount(cells.length, spec.percent);
  const next = cells.slice(count, count + Math.max(1, Math.round(cells.length * NEXT_SHARE)));
  return svgOf(spec, next, (cell) => [rgb(cell.color), cell.alpha]);
}

function baseSvg(spec, cells) {
  const fill = spec.dark ? "#ffffff" : "#1a1a2a";
  return svgOf(spec, cells, (cell) => [fill, 0.09 * cell.alpha]);
}

function create(deps) {
  const images = deps.images;
  const now = deps.now;
  const layouts = new Map();
  const streams = new Map();

  function fromSvg(svg) {
    try {
      const id = images.FromSvg(svg);
      return id === undefined ? null : id;
    } catch (err) {
      return null;
    }
  }

  function release(ids) {
    for (const id of ids) {
      if (id !== null && typeof images.Release === "function") {
        try {
          images.Release(id);
        } catch (err) {
          // The host frees it with the plugin.
        }
      }
    }
  }

  function status(id) {
    try {
      return typeof images.State === "function" ? images.State(id).status : "loaded";
    } catch (err) {
      return "failed";
    }
  }

  function drop(key) {
    const stream = streams.get(key);
    streams.delete(key);
    release([stream.base]);
    for (const one of [stream.shown, stream.flight, stream.retired]) {
      if (one) {
        release([one.lit, one.next]);
      }
    }
  }

  // Frees the fields nothing has drawn for a while: the job ended, or the panel changed its width.
  function sweep() {
    for (const key of Array.from(streams.keys())) {
      if (now() - streams.get(key).used > IDLE_MS) {
        drop(key);
      }
    }
  }

  function draw(key, spec) {
    if (!images || typeof images.FromSvg !== "function") {
      return null;
    }
    const place = [key, spec.seed, spec.w, spec.h].join("|");
    const id = place + (spec.dark ? "|d" : "|l");
    // A theme change replaces the field at once: waiting for the old one to idle would leave no room for the new one.
    const other = place + (spec.dark ? "|l" : "|d");
    if (streams.has(other)) {
      drop(other);
    }
    let cells = layouts.get(id);
    if (!cells) {
      if (layouts.size >= LAYOUTS_MAX) {
        layouts.delete(layouts.keys().next().value);
      }
      cells = layoutOf(spec);
      layouts.set(id, cells);
    }
    let stream = streams.get(id);
    if (!stream) {
      sweep();
      if (streams.size >= MAX_STREAMS) {
        return null;
      }
      stream = { base: fromSvg(baseSvg(spec, cells)), shown: null, flight: null, retired: null, used: 0 };
      streams.set(id, stream);
    }
    stream.used = now();
    const percent = Math.round(spec.percent);
    if (stream.retired && now() - stream.retired.at >= SETTLE_MS) {
      release([stream.retired.lit, stream.retired.next]);
      stream.retired = null;
    }
    // One frame decodes at a time while the last one stays on screen, so a step never blinks.
    if (!stream.flight && !stream.retired && (!stream.shown || stream.shown.percent !== percent)) {
      const lit = fromSvg(litSvg(spec, cells));
      const next = fromSvg(nextSvg(spec, cells));
      if (lit !== null && next !== null) {
        stream.flight = { percent: percent, lit: lit, next: next, at: null };
      } else {
        release([lit, next]);
      }
    }
    if (stream.flight) {
      const states = [status(stream.flight.lit), status(stream.flight.next)];
      if (states.every((one) => one === "loaded")) {
        if (stream.flight.at === null) {
          stream.flight.at = now();
        }
        if (!stream.shown || now() - stream.flight.at >= SETTLE_MS) {
          stream.retired = stream.shown;
          if (stream.retired) {
            stream.retired.at = now();
          }
          stream.shown = stream.flight;
          stream.flight = null;
        }
      } else if (states.includes("failed")) {
        release([stream.flight.lit, stream.flight.next]);
        stream.flight = null;
      }
    }
    return {
      base: stream.base,
      lit: stream.shown ? stream.shown.lit : null,
      next: stream.shown ? stream.shown.next : null,
      warm: stream.flight && stream.flight.at !== null ? [stream.flight.lit, stream.flight.next] : [],
    };
  }

  return { draw, sweep };
}

module.exports = { create, layoutOf, litCount, litSvg, nextSvg, baseSvg };
