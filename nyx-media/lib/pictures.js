"use strict";

// The pictures the panel draws: path -> host image, read through deps.request (lib/previews.js) and handed to the host
// with Images.FromEncoded.
//
// Why FromEncoded and not Images.Load: the host keeps everything loaded from a source (data: URLs included) in one
// budget that all plugins of the window share, about 32 MB at rest. A 4K wallpaper alone goes over it, and then every
// other loaded picture is dropped: the gallery used to end as warning icons. Encoded pictures are outside that budget
// and live until they are released, so this module releases them itself.

const MAX_ATTEMPTS = 4;
const RETRY_MS = [2000, 8000, 20000];
// Decoded, a thumbnail is about 1 MB. More than this many are kept only while they are being drawn.
const MAX_THUMBS = 96;
const MAX_FULL = 3;

function create(deps) {
  const images = deps.images || null;
  const now = deps.now;
  // size + path -> { path, size, status: "pending" | "done" | "failed", id, attempts, settledAt, used }
  const entries = new Map();
  let clock = 0;
  // Where the last render that drew pictures began: what it drew stays, however many there are.
  let drawnFrom = 0;
  let began = 0;
  // Several parts of one render ask for the same picture; the host must not be asked again each time.
  let frame = null;

  function keyOf(path, size) {
    return (size === "full" ? "full:" : "thumb:") + path;
  }

  function state(id) {
    if (!images || id === null || id === undefined || typeof images.State !== "function") {
      return { status: "failed" };
    }
    try {
      return images.State(id) || { status: "loading" };
    } catch (err) {
      return { status: "failed" };
    }
  }

  function release(entry) {
    if (entry.id !== null && images && typeof images.Release === "function") {
      try {
        images.Release(entry.id);
      } catch (err) {
        // The host may already have dropped it.
      }
    }
    entry.id = null;
  }

  function drop(key) {
    const entry = entries.get(key);
    if (entry) {
      entries.delete(key);
      release(entry);
    }
  }

  function start(path, size, attempts) {
    const key = keyOf(path, size);
    const entry = { path: path, size: size, status: "pending", id: null, attempts: attempts, settledAt: 0, used: ++clock };
    entries.set(key, entry);
    let inside = true;
    const settle = (bytes, more, original) => {
      // Dropped or asked again while it was being read.
      if (entries.get(key) === entry) {
        let id = null;
        if (bytes) {
          try {
            id = images.FromEncoded(bytes);
          } catch (err) {
            id = null;
          }
        }
        entry.id = id === undefined ? null : id;
        entry.status = entry.id === null ? "failed" : "done";
        entry.settledAt = now();
        entry.original = original && original.width > 0 && original.height > 0 ? { width: original.width, height: original.height } : null;
        evict();
      }
      if (!more && !inside) {
        deps.refresh();
      }
    };
    try {
      deps.request(path, settle, size);
    } catch (err) {
      settle(null, false);
    }
    inside = false;
    return entry;
  }

  // Releases the pictures nobody has drawn for the longest time.
  function evict() {
    for (const size of ["thumb", "full"]) {
      const mine = Array.from(entries.entries()).filter((item) => item[1].size === size && item[1].status === "done");
      const extra = mine.length - (size === "full" ? MAX_FULL : MAX_THUMBS);
      if (extra > 0) {
        mine.sort((a, b) => a[1].used - b[1].used);
        for (const item of mine.slice(0, extra)) {
          if (item[1].used > drawnFrom && drawnFrom > 0) break;
          drop(item[0]);
        }
      }
    }
  }

  // `quiet` is for looking at the state of a whole list, which is not a use: counted as one, the pictures on screen were
  // the "oldest" of a long gallery, dropped to make room and read again without end.
  function resolve(path, size, quiet) {
    if (typeof deps.request !== "function" || !images || typeof images.FromEncoded !== "function") {
      return null;
    }
    const key = keyOf(path, size);
    let entry = entries.get(key) || start(path, size, 1);
    if (!quiet) entry.used = ++clock;
    if (entry.status === "pending") {
      return { pending: true };
    }
    if (entry.status === "done") {
      const got = state(entry.id);
      if (got.status !== "failed") {
        if (got.status === "loaded") entry.seen = true;
        return { id: entry.id, state: got };
      }
      release(entry);
      entry.status = "failed";
      // It was on screen, so the file is fine and the host let go of it: that is not a failed attempt.
      if (entry.seen) entry.attempts = 0;
    }
    // Unreadable, or the host no longer has it. It is read again after a pause that grows, a few times.
    if (entry.attempts < MAX_ATTEMPTS) {
      const wait = RETRY_MS[Math.max(0, Math.min(entry.attempts - 1, RETRY_MS.length - 1))] - (now() - entry.settledAt);
      if (wait <= 0) {
        entry = start(path, size, entry.attempts + 1);
        return entry.status === "done" ? { id: entry.id, state: state(entry.id) } : { pending: true };
      }
      if (!entry.timer && typeof deps.defer === "function") {
        // Nothing else may redraw a panel at rest, so the retry brings its own redraw.
        entry.timer = true;
        deps.defer(wait + 50, () => deps.refresh());
      }
      return typeof deps.defer === "function" ? { pending: true } : null;
    }
    return null;
  }

  return {
    // { id, state } to draw, { pending: true } while it is read, or null when it cannot be shown. size: "" or "full".
    get(path, size, quiet) {
      const wanted = size === "full" ? "full" : "thumb";
      if (!frame) {
        return resolve(path, wanted, quiet);
      }
      const key = keyOf(path, wanted);
      if (!frame.has(key)) {
        frame.set(key, resolve(path, wanted, quiet));
      } else if (!quiet && entries.has(key)) {
        entries.get(key).used = ++clock;
      }
      return frame.get(key);
    },
    // The size of the file itself, known once its large picture was read.
    original(path) {
      const entry = entries.get(keyOf(path, "full"));
      return (entry && entry.original) || null;
    },
    // Whether it was asked for already: a virtual list only looks, and its rows ask as they come into view.
    has: (path) => entries.has(keyOf(path, "thumb")),
    count: () => entries.size,
    // Counts as drawn: a row of a virtual list that is in view is not built again to say so.
    touch: (path) => {
      const entry = entries.get(keyOf(path, "thumb"));
      if (entry) entry.used = ++clock;
    },
    // Changes when any picture that was asked for does.
    stamp: () => {
      let out = "";
      for (const entry of entries.values()) out += entry.status[0] + (entry.status === "done" ? entry.id + state(entry.id).status[0] : entry.attempts) + ";";
      return out;
    },
    begin() {
      frame = new Map();
      began = clock;
    },
    end() {
      if (clock > began) drawnFrom = began;
      frame = null;
    },
    // Lets go of the files no job has any more, and of every file outside extra (the style pictures of the Styles
    // screen, which belong to no job).
    prune(list, extra) {
      if (entries.size === 0) {
        return;
      }
      const alive = new Set();
      for (const job of list) {
        for (const path of job.files || []) alive.add(path);
      }
      for (const path of extra || []) alive.add(path);
      for (const [key, entry] of Array.from(entries.entries())) {
        if (!alive.has(entry.path)) drop(key);
      }
    },
    // Reads these files again, as after they were saved a second time.
    forget(paths) {
      for (const path of paths) {
        drop(keyOf(path, "thumb"));
        drop(keyOf(path, "full"));
      }
    },
    dispose() {
      for (const key of Array.from(entries.keys())) drop(key);
    },
  };
}

module.exports = { create, MAX_ATTEMPTS, MAX_THUMBS, MAX_FULL };
