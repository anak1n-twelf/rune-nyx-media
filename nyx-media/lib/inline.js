"use strict";

// How a generation looks inside the chat. Five quiet designs with no card around them, and the card itself; the user
// picks one in Settings > General. All of them say the progress and the time, and end in the pictures and one line.
//
//   dots     the pictures' own room, filled by dots that grow with the progress; nothing moves when it ends
//   line     one line of text, with OpenCode's 5x5 mark filling up
//   thumbs   a small room for each picture, which grows once they are ready
//   mist     the pictures' own room, filled from below
//   outline  an empty frame whose edge is drawn with the progress
//   card     the side panel's card
//
// Motion that never stops is the host's own (`loop`), so it stays smooth while this plugin redraws four times a second.

const STYLES = ["dots", "line", "thumbs", "mist", "outline", "card"];
const DEFAULT = "dots";
const GAP = 6;
const RADIUS = 10;
const THUMB = 52;
const WIDE = 520;

function styleOf(value) {
  return STYLES.includes(value) ? value : DEFAULT;
}

// Where each picture goes: `tall` is height over width. The same for the room kept while they are made and for the
// pictures, or the chat would jump when they land.
function plan(count, tall) {
  const n = Math.max(1, count);
  const across = n < 3 ? n : tall > 1.15 ? Math.min(4, n) : 2;
  const maxW = across === 1 ? (tall > 1.15 ? 300 : 420) : WIDE;
  return { count: n, across: across, maxW: maxW, tall: tall };
}

// The boxes of a plan in points, at its full width.
function boxesOf(room) {
  const w = (room.maxW - GAP * (room.across - 1)) / room.across;
  const h = w * room.tall;
  const list = [];
  for (let i = 0; i < room.count; i++) {
    list.push({ x: (i % room.across) * (w + GAP), y: Math.floor(i / room.across) * (h + GAP), w: w, h: h });
  }
  const rows = Math.ceil(room.count / room.across);
  return { list: list, w: room.maxW, h: Math.round(rows * h + GAP * (rows - 1)) };
}

// How many files a running job will bring: what it asked for, what the same model brought last time, or what is usual.
function countOf(job, list) {
  if (job.kind && job.kind !== "image") return 1;
  const request = job.retryRequest || job.request || {};
  const options = request.options || {};
  for (const name of ["n", "num_images", "image_count", "max_images"]) {
    const n = Number(options[name]);
    if (Number.isInteger(n) && n > 0) return Math.min(12, n);
  }
  const action = String(options.action || "");
  if (/upscale/.test(action)) return 1;
  let last = null;
  for (const one of list || []) {
    if (one.state !== "completed" || one.provider !== job.provider || one.model !== job.model || !(one.files || []).length) continue;
    const other = ((one.retryRequest || one.request || {}).options || {}).action || "";
    if (/upscale/.test(String(other))) continue;
    if (!last || (one.finishedAt || 0) > (last.finishedAt || 0)) last = one;
  }
  if (last) return Math.min(12, last.files.length);
  return /^(midjourney|mj)/.test(String(job.model || "")) ? 4 : 1;
}

function smallWidth(count) {
  return Math.min(WIDE, count * THUMB + (count - 1) * GAP);
}

// The pictures landing: drawn almost invisible first, since the host shows a new picture one frame late, then the change.
const WARM_MS = 220;
const LAND_MS = 480;

// The 5x5 mark in the order it fills: from the middle out, clockwise.
const MARK = [];
for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) MARK.push([x, y]);
{
  const ring = (c) => Math.max(Math.abs(c[0] - 2), Math.abs(c[1] - 2));
  const turn = (c) => (Math.atan2(c[0] - 2, 2 - c[1]) + Math.PI * 2) % (Math.PI * 2);
  MARK.sort((a, b) => ring(a) - ring(b) || turn(a) - turn(b));
}

// The points along a rounded frame, clockwise from the top left, up to a share (0 to 1) of its length.
function framePath(w, h, r, share) {
  const all = [];
  const inset = 1;
  const corner = (cx, cy, from) => {
    for (let i = 0; i <= 8; i++) {
      const a = from + (i / 8) * (Math.PI / 2);
      all.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  };
  const right = w - inset - r;
  const low = h - inset - r;
  const near = inset + r;
  all.push([near, inset]);
  corner(right, near, -Math.PI / 2);
  corner(right, low, 0);
  corner(near, low, Math.PI / 2);
  corner(near, near, Math.PI);
  let total = 0;
  for (let i = 1; i < all.length; i++) total += Math.hypot(all[i][0] - all[i - 1][0], all[i][1] - all[i - 1][1]);
  let left = total * Math.min(1, Math.max(0, share));
  const out = [all[0]];
  for (let i = 1; i < all.length && left > 0; i++) {
    const [ax, ay] = all[i - 1];
    const [bx, by] = all[i];
    const step = Math.hypot(bx - ax, by - ay);
    if (step === 0) continue;
    const k = Math.min(1, left / step);
    out.push([ax + (bx - ax) * k, ay + (by - ay) * k]);
    left -= step;
  }
  return out;
}

// deps: { ui, field (lib/reveal.js), dark(), still() }
function create(deps) {
  const ui = deps.ui;
  const PIN = { left: 0, top: 0 };

  function mark(percent) {
    const lit = Math.floor(percent / 4);
    const dot = (cell) => {
      const x = 1 + cell[0] * 3;
      const y = 1 + cell[1] * 3;
      return [[x, y], [x + 2, y], [x + 2, y + 2], [x, y + 2]];
    };
    const shapes = MARK.map((cell, i) => ({ kind: "polygon", points: dot(cell), fill: i < lit ? "text-strong" : "border-strong" }));
    const next = MARK[Math.min(24, lit)];
    const children = [ui.canvas({ key: "mark", w: 16, h: 16, viewBox: [16, 16], shapes: shapes })];
    if (!deps.still()) {
      children.push(ui.box({ key: "next", pin: { left: 1 + next[0] * 3, top: 1 + next[1] * 3 }, w: 2, h: 2, fill: "text-strong", loop: "blink:1.2:0.1" }));
    }
    return ui.box({ key: "nyx-mark", w: 16, h: 16, shrink: false }, children);
  }

  // The dots of every picture are one image, so a job costs the same with one picture as with four.
  function dots(job, room, percent) {
    const at = boxesOf(room);
    return dotLayers("inline:" + job.provider + ":" + (job.draftId || job.jobId), {
      look: "dots", seed: job.draftId || job.jobId || "", w: at.w, h: at.h, pitch: room.count > 1 && at.list[0].w < 80 ? 7 : 10, boxes: at.list, percent: percent, dark: deps.dark(),
    });
  }

  function dotLayers(key, spec) {
    const ids = deps.field.draw(key, spec);
    // Too many at once for the host's images: the mist needs none.
    if (!ids) return mist(spec.percent);
    if (ids.lit === null) return [];
    const layer = (key, id, more) => ui.box(Object.assign({ key: key, pin: PIN, w: "full", h: "full" }, more), [ui.image({ image: id, w: "full", h: "full", fit: "fill" })]);
    const out = [layer("lit", ids.lit, {})];
    if (!deps.still()) out.push(layer("next", ids.next, { loop: "blink:1.6:0.05" }));
    ids.warm.forEach((id, i) => out.push(layer("warm" + i, id, { opacity: 0.01 })));
    return out;
  }

  function mist(percent) {
    const tone = (alpha) => ui.hex((deps.dark() ? "#ffffff" : "#000000") + alpha);
    const band = (key, share, top, more) =>
      ui.box(Object.assign({ key: key, pin: { left: 0, bottom: 0 }, w: "full", h: Math.min(100, Math.round(share)) + "%", gradient: [tone("00"), tone(top), tone(top)], angle: 180, layout: true }, more), []);
    return [
      band("deep", percent, deps.dark() ? "26" : "1c", {}),
      band("light", percent * 1.15, deps.dark() ? "1f" : "17", deps.still() ? {} : { loop: "blink:3.2:0.35" }),
    ];
  }

  // The room of the pictures while they are made. `words` is the percentage as text; `over` lays it on the pictures.
  function waiting(style, job, room, percent, words, over) {
    const small = style === "thumbs";
    const at = small ? boxesOf({ count: room.count, across: room.count, maxW: smallWidth(room.count), tall: room.tall }) : boxesOf(room);
    if (style === "line") return null;
    const box = (children) => ui.box({ key: "room", w: small && !over ? at.w : "full", aspect: at.w / at.h }, children);
    if (style === "outline") {
      return box([
        ui.box({ key: "edge", pin: PIN, w: "full", h: "full", radius: RADIUS, border: "border-weak" }, []),
        ui.canvas({ key: "drawn", pin: PIN, w: "full", h: "full", viewBox: [at.w, at.h], shapes: [{ kind: "polyline", points: framePath(at.w, at.h, RADIUS, percent / 100), color: "text-strong", width: 1.5, cap: "round", join: "round" }] }),
        ui.box({ key: "mid", pin: PIN, w: "full", h: "full", center: true }, [ui.text("{1}", { size: 18, color: "text-strong", tabular: true, noWrap: true }, words)]),
      ]);
    }
    if (style === "mist") {
      const rows = [];
      for (let i = 0; i < room.count; i += room.across) {
        const row = [];
        for (let n = 0; n < room.across; n++) {
          const cell = { key: "cell" + n, grow: 1, w: Math.floor(100 / room.across) + "%", shrink: true, minW: 0, aspect: 1 / room.tall, radius: RADIUS, clip: true };
          const used = i + n < room.count;
          if (used) cell.fill = "surface-2";
          row.push(ui.box(cell, used ? mist(percent) : []));
        }
        rows.push(ui.row({ key: "row" + i, w: "full", gap: GAP }, row));
      }
      return ui.col({ key: "room", w: "full", gap: GAP }, rows);
    }
    const field = small ? { count: room.count, across: room.count, maxW: at.w, tall: room.tall } : room;
    return box(dots(job, field, percent));
  }

  // The same design inside a tile of the panel, which has its own size and its percentage in the middle: what is chosen
  // looks the same on both sides. The line and the small rooms have no form of their own there, and take the dots.
  function tile(style, job, w, h, percent, clear) {
    if (style === "mist") return mist(percent);
    if (style === "outline") {
      return [ui.canvas({ key: "drawn", pin: PIN, w: w, h: h, viewBox: [w, h], shapes: [{ kind: "polyline", points: framePath(w, h, Math.min(12, h / 4), percent / 100), color: "text-strong", width: 1.5, cap: "round", join: "round" }] })];
    }
    return dotLayers("tile:" + job.provider + ":" + (job.draftId || job.jobId), {
      look: "dots", seed: job.draftId || job.jobId || "", w: w, h: h, pitch: Math.min(w, h) < 80 ? 7 : 10, boxes: [{ x: 0, y: 0, w: w, h: h }], clear: clear, percent: percent, dark: deps.dark(),
    });
  }

  // From the room to its pictures, `ms` after they could be drawn. The host animates nothing of a reply by itself, so each
  // step is drawn here: the dots dissolve, the line opens, the small rooms grow.
  function arriving(style, job, room, photos, ms) {
    const t = Math.min(1, Math.max(0, (ms - WARM_MS) / LAND_MS));
    const k = 1 - Math.pow(1 - t, 3);
    const seen = (v) => Math.min(1, Math.max(0.01, v));
    const shown = (opacity) => ui.box({ key: "photos-in", w: "full", opacity: seen(opacity) }, [photos]);
    if (style === "line") {
      const at = boxesOf(room);
      return ui.box({ key: "room", w: "full", aspect: at.w / Math.max(1, at.h * k), clip: true }, [ui.box({ key: "roll", pin: PIN, w: "full" }, [shown(k)])]);
    }
    const old = waiting(style, job, room, 100, "100%", true);
    const leaving = (opacity) => (opacity > 0.01 && old ? [ui.box({ key: "leaving", pin: PIN, w: "full", h: "full", opacity: opacity }, [old])] : []);
    if (style === "thumbs") {
      const from = smallWidth(room.count) / room.maxW;
      return ui.box({ key: "room", w: ((from + (1 - from) * k) * 100).toFixed(2) + "%" }, [shown(t * 2), ...leaving(1 - t * 2)]);
    }
    return ui.box({ key: "room", w: "full" }, [shown(k), ...leaving(1 - k)]);
  }

  return { waiting, arriving, tile, mark };
}

module.exports = { STYLES, DEFAULT, GAP, RADIUS, WIDE, MARK, styleOf, plan, boxesOf, countOf, framePath, smallWidth, WARM_MS, LAND_MS, create };
