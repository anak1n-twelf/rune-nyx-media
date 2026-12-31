"use strict";

// Pure shape/size logic for nyx-media: maps a catalog entry to the aspect shapes and size
// tiers it can really build, and applies the user's choice to option values.
// Every option set is proved with providers.buildRequest (dummy prompt, nothing sent) and
// dropped when the builder rejects it. The result is cached per provider/kind/model because
// the panel asks while drawing.

const providers = require("./providers");

// The order the UI shows first; anything else follows by numeric ratio.
const STANDARD = [
  { id: "1:1", w: 1, h: 1 },
  { id: "4:5", w: 4, h: 5 },
  { id: "5:4", w: 5, h: 4 },
  { id: "3:4", w: 3, h: 4 },
  { id: "4:3", w: 4, h: 3 },
  { id: "2:3", w: 2, h: 3 },
  { id: "3:2", w: 3, h: 2 },
  { id: "9:16", w: 9, h: 16 },
  { id: "16:9", w: 16, h: 9 },
  { id: "1:2", w: 1, h: 2 },
  { id: "2:1", w: 2, h: 1 },
  { id: "9:21", w: 9, h: 21 },
  { id: "21:9", w: 21, h: 9 },
];
const ORDER = {};
for (let i = 0; i < STANDARD.length; i += 1) ORDER[STANDARD[i].id] = i;

// Pixel-carry image tiers (gpt-image): long side bands that the providers really expose.
const PIXEL_TIERS = [
  { id: "1K", long: 1024 },
  { id: "2K", long: 2048 },
  { id: "4K", long: 3840 },
];

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function ratioText(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(text);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!(w > 0) || !(h > 0)) return null;
  return { w: w, h: h, id: text };
}

function pixelsOf(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const m = /^(\d+)x(\d+)$/i.exec(text);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!(w > 0) || !(h > 0)) return null;
  return { w: w, h: h, id: text };
}

function sameRatio(a, b) {
  const span = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= 1e-6 * span;
}

function ratioKey(w, h) {
  return (w / h).toFixed(9);
}

function gcd(a, b) {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

// Standard id when the ratio matches one, else a reduced W:H or the given text.
function identityOf(w, h, preferredId) {
  const r = w / h;
  for (const s of STANDARD) {
    if (sameRatio(r, s.w / s.h)) return { id: s.id, w: s.w, h: s.h };
  }
  if (Number.isInteger(w) && Number.isInteger(h)) {
    const d = gcd(w, h);
    return { id: w / d + ":" + h / d, w: w / d, h: h / d };
  }
  return { id: preferredId || String(w) + ":" + String(h), w: w, h: h };
}

function orderOf(shape) {
  return Object.prototype.hasOwnProperty.call(ORDER, shape.id) ? ORDER[shape.id] : -1;
}

function sortShapes(list) {
  return list.slice().sort((a, b) => {
    const oa = orderOf(a);
    const ob = orderOf(b);
    if (oa >= 0 && ob >= 0) return oa - ob;
    if (oa >= 0) return -1;
    if (ob >= 0) return 1;
    const ra = a.w / a.h;
    const rb = b.w / b.h;
    if (ra !== rb) return ra - rb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

// Whole-number width and height that keep the exact ratio, near targetLong on the long side.
function dimsForRatio(shape, targetLong) {
  const w = shape.w;
  const h = shape.h;
  const k = Math.max(1, Math.floor(targetLong / Math.max(w, h)));
  return { width: Math.round(w * k), height: Math.round(h * k) };
}

function baseLong(kind) {
  return kind === "video" ? 1280 : 1024;
}

// "1k" -> 1K, "1080p" -> 1080p, "4MP" -> 4MP; auto/quality/adaptive and pixels give null.
function tierInfo(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  let m = /^(\d+(?:\.\d+)?)k$/i.exec(text);
  if (m) return { id: m[1] + "K", label: m[1] + "K", size: Number(m[1]) * 1000 };
  m = /^(\d+(?:\.\d+)?)p$/i.exec(text);
  if (m) return { id: m[1] + "p", label: m[1] + "p", size: Number(m[1]) };
  m = /^(\d+(?:\.\d+)?)mp$/i.exec(text);
  if (m) return { id: m[1] + "MP", label: m[1] + "MP", size: Number(m[1]) * 1000 };
  return null;
}

function tierOfPixels(w, h) {
  const long = Math.max(w, h);
  if (long <= 1024) return "1K";
  if (long <= 2048) return "2K";
  return "4K";
}

function tierTargetLong(id) {
  for (const t of PIXEL_TIERS) if (t.id === id) return t.long;
  return 1024;
}

function buildOk(entry, options) {
  try {
    providers.buildRequest({
      provider: entry.provider,
      kind: entry.kind,
      model: entry.model,
      prompt: "check",
      options: clone(options) || {},
    });
    return true;
  } catch (err) {
    return false;
  }
}

function pushUniqueShape(list, seen, w, h, preferredId, options) {
  const key = ratioKey(w, h);
  if (seen[key]) return;
  seen[key] = true;
  const shape = identityOf(w, h, preferredId);
  list.push({ id: shape.id, w: shape.w, h: shape.h, options: options });
}

function uniqueTiers(list) {
  const out = [];
  const seen = {};
  const sorted = list.slice().sort((a, b) => (a.size !== b.size ? a.size - b.size : a.id < b.id ? -1 : 1));
  for (const t of sorted) {
    if (seen[t.id]) continue;
    seen[t.id] = true;
    out.push({ id: t.id, label: t.label, options: t.options });
  }
  return out;
}

// ---- shape candidates, one source of truth per catalog branch ----

function aspectShapes(entry, ar) {
  const list = [];
  const seen = {};
  const values = Array.isArray(ar.values) ? ar.values : null;
  const custom = ar.type !== "enum" && (values === null || (typeof ar.pattern === "string" && ar.pattern.indexOf("W:H") >= 0));
  if (values) {
    for (const value of values) {
      const r = ratioText(value);
      if (r) pushUniqueShape(list, seen, r.w, r.h, r.id, { aspect_ratio: r.id });
    }
  }
  if (custom) {
    for (const s of STANDARD) pushUniqueShape(list, seen, s.w, s.h, s.id, { aspect_ratio: s.id });
  }
  return sortShapes(list.filter((s) => buildOk(entry, s.options)));
}

function sizeShapes(entry, size) {
  const controls = entry.controls || {};
  const values = Array.isArray(size.values) ? size.values : null;
  if (values || size.type === "enum") {
    const list = [];
    const seen = {};
    const pixelGroups = {};
    let ratioCount = 0;
    for (const value of values || []) {
      const p = pixelsOf(value);
      if (p) {
        const key = ratioKey(p.w, p.h);
        if (!pixelGroups[key]) pixelGroups[key] = [];
        pixelGroups[key].push({ w: p.w, h: p.h, id: p.id });
        continue;
      }
      const r = ratioText(value);
      if (r) {
        ratioCount += 1;
        pushUniqueShape(list, seen, r.w, r.h, r.id, { size: r.id });
      }
    }
    // One pixel option per shape: the smallest listed size for that ratio.
    for (const key of Object.keys(pixelGroups)) {
      const best = pixelGroups[key].slice().sort((a, b) => a.w * a.h - b.w * b.h)[0];
      pushUniqueShape(list, seen, best.w, best.h, best.id, { size: best.id });
    }
    const mode = ratioCount === 0 && Object.keys(pixelGroups).length > 0 ? "size-pixels" : "size";
    return { mode: mode, shapes: sortShapes(list.filter((s) => buildOk(entry, s.options))) };
  }
  const pattern = typeof size.pattern === "string" ? size.pattern.toUpperCase() : "";
  if (pattern.indexOf("WIDTHXHEIGHT") >= 0) {
    const list = [];
    const seen = {};
    const long = baseLong(entry.kind);
    for (const s of STANDARD) {
      const d = dimsForRatio(s, long);
      const text = d.width + "x" + d.height;
      pushUniqueShape(list, seen, s.w, s.h, s.id, { size: text });
    }
    return { mode: "size-pixel-text", shapes: sortShapes(list.filter((s) => buildOk(entry, s.options))) };
  }
  return { mode: null, shapes: [] };
}

// Resolution mixed with pixel values (doubao-seedream-5-5): pixel values name shapes.
function resolutionShapes(entry, res) {
  const list = [];
  const seen = {};
  if (!Array.isArray(res.values)) return list;
  for (const value of res.values) {
    const p = pixelsOf(value);
    if (p) {
      pushUniqueShape(list, seen, p.w, p.h, p.id, { resolution: p.id });
      continue;
    }
    const r = ratioText(value);
    if (r) pushUniqueShape(list, seen, r.w, r.h, r.id, { resolution: r.id });
  }
  return sortShapes(list.filter((s) => buildOk(entry, s.options)));
}

// Width and height numbers (z-image-pro): every standard ratio as exact integer sizes in range.
function widthHeightShapes(entry, wc, hc) {
  const list = [];
  const seen = {};
  const minW = typeof wc.min === "number" ? wc.min : 1;
  const maxW = typeof wc.max === "number" ? wc.max : Infinity;
  const minH = typeof hc.min === "number" ? hc.min : 1;
  const maxH = typeof hc.max === "number" ? hc.max : Infinity;
  for (const s of STANDARD) {
    let k = Math.max(1, Math.floor(1024 / Math.max(s.w, s.h)));
    while (k > 1 && (s.w * k > maxW || s.h * k > maxH)) k -= 1;
    const need = Math.max(minW / s.w, minH / s.h);
    if (s.w * k < minW || s.h * k < minH) k = Math.ceil(need);
    const width = s.w * k;
    const height = s.h * k;
    if (width < minW || width > maxW || height < minH || height > maxH) continue;
    pushUniqueShape(list, seen, s.w, s.h, s.id, { width: width, height: height });
  }
  return sortShapes(list.filter((s) => buildOk(entry, s.options)));
}

// ---- tier candidates ----

function resolutionTiers(entry, res) {
  const out = [];
  const list = Array.isArray(res.values) ? res.values : [];
  if (list.length > 0) {
    for (const value of list) {
      const info = tierInfo(value);
      if (!info) continue;
      out.push({ id: info.id, label: info.label, size: info.size, options: { resolution: String(value).trim() } });
    }
  } else if (res.type === "string" && entry.kind === "image") {
    // Documented tiers without a value list (CometAPI nano-banana-3): the 1K/2K/4K/8K names.
    for (const name of ["1K", "2K", "4K", "8K"]) {
      out.push({ id: name, label: name, size: Number(name.slice(0, -1)) * 1000, options: { resolution: name } });
    }
  }
  const kept = out.filter((t) => buildOk(entry, t.options));
  return uniqueTiers(kept);
}

// Tiers carried by pixel size values (gpt-image): 1K/2K/4K bands on the long side.
function pixelSizeTiers(entry, size, shapeInfo) {
  const out = [];
  if (shapeInfo.mode === "size-pixels") {
    const values = Array.isArray(size.values) ? size.values : [];
    const pixels = [];
    for (const value of values) {
      const p = pixelsOf(value);
      if (p) pixels.push({ w: p.w, h: p.h, id: p.id, tier: tierOfPixels(p.w, p.h) });
    }
    for (const tier of PIXEL_TIERS) {
      const same = pixels.filter((p) => p.tier === tier.id);
      if (same.length === 0) continue;
      const square = same.filter((p) => sameRatio(p.w / p.h, 1));
      const best = (square.length > 0 ? square : same).slice().sort((a, b) => a.w * a.h - b.w * b.h)[0];
      out.push({ id: tier.id, label: tier.id, size: tier.long, options: { size: best.id } });
    }
  } else if (shapeInfo.mode === "size-pixel-text" && entry.kind === "image") {
    for (const tier of PIXEL_TIERS) {
      const d = dimsForRatio({ w: 1, h: 1 }, tier.long);
      out.push({ id: tier.id, label: tier.id, size: tier.long, options: { size: d.width + "x" + d.height } });
    }
  }
  const kept = out.filter((t) => buildOk(entry, t.options));
  return uniqueTiers(kept);
}

// ---- one analyzed entry, cached ----

function signatureOf(entry) {
  const controls = entry.controls || {};
  const pick = {};
  for (const name of ["aspect_ratio", "size", "resolution", "width", "height"]) {
    if (controls[name]) pick[name] = controls[name];
  }
  return JSON.stringify([entry.provider, entry.kind, entry.model, entry.fixedAspectRatio || null, pick]);
}

const cache = new Map();

function analyzeEntry(entry) {
  const controls = entry.controls || {};
  const ar = controls.aspect_ratio;
  const size = controls.size;
  const res = controls.resolution;

  let shape = { mode: null, key: null, keys: [], shapes: [] };
  if (entry.fixedAspectRatio) {
    const r = ratioText(entry.fixedAspectRatio);
    if (r) {
      const id = identityOf(r.w, r.h, r.id);
      const fixed = { id: id.id, w: id.w, h: id.h, options: {} };
      shape = { mode: "fixed", key: null, keys: [], shapes: buildOk(entry, {}) ? [fixed] : [] };
    }
  } else if (ar) {
    const keys = ["aspect_ratio"];
    for (const name of Object.keys(controls)) if (controls[name] && controls[name].aliasFor === "aspect_ratio") keys.push(name);
    shape = { mode: "aspect", key: "aspect_ratio", keys: keys, shapes: aspectShapes(entry, ar) };
  } else if (size) {
    const built = sizeShapes(entry, size);
    shape = { mode: built.mode, key: "size", keys: ["size"], shapes: built.shapes };
  } else if (res) {
    const shapes = resolutionShapes(entry, res);
    if (shapes.length > 0) shape = { mode: "resolution-shapes", key: "resolution", keys: ["resolution"], shapes: shapes };
  } else if (controls.width && controls.height) {
    shape = {
      mode: "width-height",
      key: "width",
      keys: ["width", "height"],
      shapes: widthHeightShapes(entry, controls.width, controls.height),
    };
  }

  let tier = { mode: null, key: null, keys: [], tiers: [] };
  if (res) {
    const tiers = resolutionTiers(entry, res);
    if (tiers.length > 0) tier = { mode: "resolution", key: "resolution", keys: ["resolution"], tiers: tiers };
  } else if (size && (shape.mode === "size-pixels" || shape.mode === "size-pixel-text")) {
    const tiers = pixelSizeTiers(entry, size, shape);
    if (tiers.length > 0) tier = { mode: "pixels", key: "size", keys: ["size"], tiers: tiers };
  }

  // Pixel values in size also carry the tier: mark it for the combine logic.
  if (tier.mode === "pixels" && shape.key === "size") tier.mode = "pixels";

  // No shape can be shown: do not hide the model's own option from the general list.
  if (shape.mode !== "fixed" && shape.shapes.length === 0) {
    shape = { mode: null, key: null, keys: [], shapes: [] };
  }

  const keys = [];
  for (const k of shape.keys.concat(tier.keys)) if (!keys.includes(k)) keys.push(k);
  return { shape: shape, tier: tier, keys: keys };
}

function analysisOf(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { shape: { mode: null, key: null, keys: [], shapes: [] }, tier: { mode: null, key: null, keys: [], tiers: [] }, keys: [] };
  }
  const key = entry.provider + "|" + entry.kind + "|" + entry.model;
  const sig = signatureOf(entry);
  const hit = cache.get(key);
  if (hit && hit.sig === sig) return hit.data;
  const data = analyzeEntry(entry);
  cache.set(key, { sig: sig, data: data });
  return data;
}

function shapesFor(entry) {
  const a = analysisOf(entry);
  return a.shape.shapes.map((s) => ({ id: s.id, w: s.w, h: s.h, options: clone(s.options) }));
}

function tiersFor(entry) {
  const a = analysisOf(entry);
  return a.tier.tiers.map((t) => ({ id: t.id, label: t.label, options: clone(t.options) }));
}

function keysOf(entry) {
  return analysisOf(entry).keys.slice();
}

// ---- read back what option values say ----

function shapeValueOf(vals, shapeInfo, controls) {
  if (shapeInfo.mode === "fixed") return null;
  if (shapeInfo.key === "width") {
    const w = vals.width;
    const h = vals.height;
    if (typeof w === "number" && typeof h === "number" && w > 0 && h > 0) return { w: w, h: h };
    return null;
  }
  let v = vals[shapeInfo.key];
  if (v === undefined) {
    for (const name of Object.keys(controls || {})) {
      if (controls[name] && controls[name].aliasFor === shapeInfo.key && vals[name] !== undefined) {
        v = vals[name];
        break;
      }
    }
  }
  const r = ratioText(v);
  if (r) return { w: r.w, h: r.h };
  const p = pixelsOf(v);
  if (p) return { w: p.w, h: p.h };
  return null;
}

function shapeIdFor(shapes, w, h) {
  const r = w / h;
  for (const s of shapes) if (sameRatio(r, s.w / s.h)) return s.id;
  return "";
}

function tierIdFor(tiers, id) {
  for (const t of tiers) if (t.id === id) return t.id;
  return "";
}

function current(entry, values) {
  const a = analysisOf(entry);
  const vals = values && typeof values === "object" && !Array.isArray(values) ? values : {};
  let shapeId = "";
  if (a.shape.mode === "fixed") {
    if (a.shape.shapes.length > 0) shapeId = a.shape.shapes[0].id;
  } else if (a.shape.key) {
    const sv = shapeValueOf(vals, a.shape, entry.controls || {});
    if (sv) shapeId = shapeIdFor(a.shape.shapes, sv.w, sv.h);
  }

  let tierId = "";
  if (a.tier.key) {
    const v = vals[a.tier.key];
    if (a.tier.key === a.shape.key && a.shape.key !== null) {
      if (a.shape.mode === "resolution-shapes") {
        const info = tierInfo(v);
        if (info) tierId = tierIdFor(a.tier.tiers, info.id);
      } else {
        // Pixel size carries both shape and tier.
        const p = pixelsOf(v);
        if (p) tierId = tierIdFor(a.tier.tiers, tierOfPixels(p.w, p.h));
        else {
          const info = tierInfo(v);
          if (info) tierId = tierIdFor(a.tier.tiers, info.id);
        }
      }
    } else if (typeof v === "string") {
      const text = v.trim();
      for (const t of a.tier.tiers) if (String(t.options[a.tier.key]) === text) { tierId = t.id; break; }
      if (tierId === "") {
        const lower = text.toLowerCase();
        for (const t of a.tier.tiers) {
          if (String(t.options[a.tier.key]).toLowerCase() === lower) { tierId = t.id; break; }
        }
      }
    }
  }
  return { shape: shapeId, tier: tierId };
}

// ---- apply a choice ----

function findShape(a, id) {
  if (typeof id !== "string" || id === "") return null;
  for (const s of a.shape.shapes) if (s.id === id) return s;
  return null;
}

function findTier(a, id) {
  if (typeof id !== "string" || id === "") return null;
  for (const t of a.tier.tiers) if (t.id === id) return t;
  return null;
}

function deleteKeys(obj, keys) {
  for (const k of keys) delete obj[k];
}

// Pixel size enum (CometAPI gpt-image): nearest listed size for shape + tier.
function enumPixelFor(entry, shapeObj, tierId) {
  const size = (entry.controls || {}).size;
  const values = size && Array.isArray(size.values) ? size.values : [];
  const same = [];
  for (const value of values) {
    const p = pixelsOf(value);
    if (!p) continue;
    if (sameRatio(p.w / p.h, shapeObj.w / shapeObj.h)) same.push({ w: p.w, h: p.h, id: p.id, tier: tierOfPixels(p.w, p.h) });
  }
  if (same.length === 0) return null;
  if (tierId) {
    const exact = same.filter((p) => p.tier === tierId);
    if (exact.length > 0) return exact.slice().sort((a, b) => a.w * a.h - b.w * b.h)[0].id;
    const order = PIXEL_TIERS.map((t) => t.id);
    const want = order.indexOf(tierId);
    const best = same.slice().sort((a, b) => {
      const da = Math.abs(order.indexOf(a.tier) - want);
      const db = Math.abs(order.indexOf(b.tier) - want);
      if (da !== db) return da - db;
      return a.w * a.h - b.w * b.h;
    })[0];
    return best.id;
  }
  return same.slice().sort((a, b) => a.w * a.h - b.w * b.h)[0].id;
}

function choose(entry, values, pick) {
  const a = analysisOf(entry);
  const src = values && typeof values === "object" && !Array.isArray(values) ? clone(values) : {};
  const p = pick && typeof pick === "object" && !Array.isArray(pick) ? pick : {};
  const hasShape = Object.prototype.hasOwnProperty.call(p, "shape");
  const hasTier = Object.prototype.hasOwnProperty.call(p, "tier");
  const cur = current(entry, src);
  let shapeReq = hasShape ? (typeof p.shape === "string" ? p.shape : "") : cur.shape;
  let tierReq = hasTier ? (typeof p.tier === "string" ? p.tier : "") : cur.tier;
  if (hasShape && shapeReq !== "" && !findShape(a, shapeReq)) shapeReq = "";
  if (hasTier && tierReq !== "" && !findTier(a, tierReq)) tierReq = "";
  const shapeObj = findShape(a, shapeReq);
  const tierObj = findTier(a, tierReq);

  if (a.shape.mode === "fixed") return src;

  // Independent keys: shape and tier each own their own option field.
  if (!a.shape.key || a.tier.key === null || a.shape.key !== a.tier.key) {
    const res = clone(src);
    deleteKeys(res, a.shape.keys);
    deleteKeys(res, a.tier.keys);
    if (shapeObj) Object.assign(res, clone(shapeObj.options));
    if (tierObj) Object.assign(res, clone(tierObj.options));
    if (buildOk(entry, res)) return res;
    // Nearest that builds: keep the shape, drop the tier, then the reverse.
    const noTier = clone(res);
    deleteKeys(noTier, a.tier.keys);
    if (buildOk(entry, noTier)) return noTier;
    const noShape = clone(res);
    deleteKeys(noShape, a.shape.keys);
    if (tierObj) Object.assign(noShape, clone(tierObj.options));
    if (buildOk(entry, noShape)) return noShape;
    return res;
  }

  // Same key: pixels carry shape and tier together (gpt-image), or resolution mixes both.
  const res = clone(src);
  deleteKeys(res, a.shape.keys);
  if (a.shape.mode === "size-pixels" || a.shape.mode === "size-pixel-text") {
    if (shapeObj) {
      if (a.shape.mode === "size-pixels") {
        let pixel = null;
        if (tierObj) pixel = enumPixelFor(entry, shapeObj, tierObj.id);
        res.size = pixel || clone(shapeObj.options.size);
      } else if (tierObj) {
        const d = dimsForRatio(shapeObj, tierTargetLong(tierObj.id));
        res.size = d.width + "x" + d.height;
      } else {
        res.size = clone(shapeObj.options.size);
      }
    } else if (tierObj) {
      res.size = clone(tierObj.options.size);
    }
    if (buildOk(entry, res)) return res;
    // Nearest that builds: shape alone, then tier alone.
    const shapeOnly = clone(src);
    deleteKeys(shapeOnly, a.shape.keys);
    if (shapeObj) shapeOnly.size = clone(shapeObj.options.size);
    if (buildOk(entry, shapeOnly)) return shapeOnly;
    const tierOnly = clone(src);
    deleteKeys(tierOnly, a.tier.keys);
    if (tierObj) tierOnly.size = clone(tierObj.options.size);
    if (buildOk(entry, tierOnly)) return tierOnly;
    return res;
  }

  // Resolution mixed with pixel values: a shape uses its pixel value, else the tier string.
  if (shapeObj) res.resolution = clone(shapeObj.options.resolution);
  else if (tierObj) res.resolution = clone(tierObj.options.resolution);
  if (buildOk(entry, res)) return res;
  const noTierRes = clone(src);
  deleteKeys(noTierRes, a.tier.keys);
  if (shapeObj) noTierRes.resolution = clone(shapeObj.options.resolution);
  if (buildOk(entry, noTierRes)) return noTierRes;
  return res;
}

module.exports = {
  shapesFor: shapesFor,
  tiersFor: tiersFor,
  keysOf: keysOf,
  current: current,
  choose: choose,
};
