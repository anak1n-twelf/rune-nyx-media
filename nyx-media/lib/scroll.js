"use strict";

// The gallery's scroll when the panel fills the window.
//
// There OpenCode gives the wheel to the column its composer stands in, from the top of the window to the bottom, and to
// nothing drawn under it or over it: a list in the panel moves only near the window's edges. What scrolls *inside* that
// column does get the wheel. So the list itself does not scroll: two invisible scrollers do, one over the panel
// (`edges`) and one in the column (`middle`, in the slot above the composer), and the rows are drawn where they say.
//
// The one in the column also takes the clicks and the pointer from the gallery behind it. Over a picture that is no
// matter: which one it is follows from where the pointer is, and a click is handed to it. Where there are buttons the
// scroller steps aside as the pointer moves, they get hovers and clicks as always, and it is back once the pointer rests,
// which is when a wheel is turned. A click that finds it there again goes to what the pointer was last on.
//
// Nothing can move a host scroller from here, so the one that stood still is mounted again at the new place: it opens
// with just enough content to be at its end there (`stickBottom`), and gets the rest in the next frame.

// Rows are built this far out of sight.
const AHEAD = 500;
// How long the scroller in the column stays aside, and longer over a button, whose name shows only after a while.
const ASIDE_MS = 320;
const ASIDE_BUTTON_MS = 900;
const STILL = 1.5;
// Someone who is turning the wheel and moves the pointer a little is still scrolling.
const TURNING_MS = 400;
const FOLLOW_MS = 160;
// The composer and what is under it, less its lines, as far as is known before the pointer has told.
const COMPOSER = 87;
const LINE = 23;
// The showcase has nothing to scroll: there the wheel goes from picture to picture.
const STEP = 70;
const ROOM = 1000;

function clean(props) {
  for (const key of Object.keys(props)) if (props[key] === undefined) delete props[key];
  return props;
}

function create(deps) {
  const seats = { middle: { n: 0, at: 0, last: 0, fresh: false, stale: false }, edges: { n: 0, at: 0, last: 0, fresh: false, stale: false } };
  // Where each list was left, for coming back to it from a job's detail.
  const left = new Map();
  const heights = new Map();
  // Counts the heights the host has told; with the same rows, the places of a list are the ones it had.
  let told = 0;
  let laid = null;
  const ui = deps.ui;
  let list = null;
  let y = 0;
  let high = 0;
  let panel = 0;
  let following = 0;
  let paused = false;
  let waiting = false;
  // Whether the scroller of the column was drawn the last time.
  let there = false;
  // What the pointer is on, the outer first, and the tile whose buttons show.
  let under = [];
  let held = "";
  let scope = "";
  // The buttons of each tile by where they are in it, for clicks that find the scroller over them.
  const buttons = new Map();
  let zone = "";
  let aside = false;
  let back = 0;
  let mounted = 0;
  let turned = 0;
  let from = null;
  let last = null;
  let gap = null;
  let pressed = null;
  // Bars other plugins have over the composer, found out by comparing where the pointer is in the panel and in the column.
  let bars = 0;
  let revision = 0;

  const now = () => (deps.now ? deps.now() : Date.now());
  const span = () => (list ? Math.max(0, list.total - list.h) : 0);
  const covered = () => deps.covered() === true;

  function redraw() {
    revision += 1;
    deps.changed();
  }

  // What the host tells while it lays out: asking it to draw again in the middle of that is lost.
  function soon() {
    if (waiting) return;
    waiting = true;
    deps.defer(8, () => {
      waiting = false;
      redraw();
      if (deps.resized) deps.resized();
    });
  }

  // Heights are told as the window paints: a few times over, for a list that has just come.
  function paint(name, times) {
    if (times === 0) return;
    deps.defer(32, () => {
      if (!list || list.name !== name) return;
      redraw();
      paint(name, times - 1);
    });
  }

  // ---- The two scrollers.

  // Mounts a scroller anew at the list's offset. Until it says it is there (`fresh`), what it says does not count.
  function seat(name) {
    seats[name] = { n: seats[name].n + 1, at: y, last: y, fresh: y > 0, stale: false };
    if (y > 0) nudge(name, seats[name].n, 12);
  }

  // It gets there when the window paints, and a window where nothing changes does not.
  function nudge(name, n, times) {
    deps.defer(32, () => {
      if (seats[name].n !== n || !seats[name].fresh || times === 0) return;
      redraw();
      nudge(name, n, times - 1);
    });
  }

  // The other one follows when the wheel rests: one mounted at every step would be work for nothing.
  function follow(name) {
    seats[name].stale = true;
    const at = (following += 1);
    deps.defer(FOLLOW_MS, () => {
      if (at !== following) return;
      for (const one of Object.keys(seats)) if (seats[one].stale) seat(one);
      redraw();
    });
  }

  function moved(name, n, event, tall) {
    const own = seats[name];
    if (!list || !event || own.n !== n) return;
    if (name === "edges" && event.maxY > 0) {
      // Its content is known, so the furthest offset tells how high the list is under whatever header it has.
      const real = tall - event.maxY;
      if (real > 60 && Math.abs(real - high) > 0.5) {
        high = real;
        soon();
      }
    }
    if (own.fresh) {
      if (event.maxY > 0 && event.maxY - event.y < 1) {
        own.fresh = false;
        own.last = event.y;
        soon();
      }
      return;
    }
    // One that has not followed yet is somewhere else: what counts is how far it went.
    const to = own.stale ? y + event.y - own.last : event.y;
    own.last = event.y;
    if (Math.abs(to - y) < 0.5) return;
    y = Math.max(0, Math.min(span(), to));
    turned = now();
    if (name === "middle") {
      // Another tile is under the pointer now.
      under = [];
      const one = last ? spot(last) : null;
      held = one ? one.id : "";
    }
    if (list.step && Math.abs(y - ROOM / 2) >= STEP) {
      const by = y > ROOM / 2 ? 1 : -1;
      y = ROOM / 2;
      seat("middle");
      seat("edges");
      list.step(by);
    } else {
      follow(name === "middle" ? "edges" : "middle");
    }
    redraw();
  }

  function catcher(name, props, h, child) {
    const own = seats[name];
    const n = own.n;
    const tall = h + (own.fresh ? own.at : span());
    return ui.col(clean(Object.assign({ key: "nyx-wheel-" + name + ":" + n, h: h, scrollY: true, stickBottom: own.fresh, onScroll: (event) => moved(name, n, event, tall) }, props)), [child ? child(tall) : ui.box({ w: 1, h: tall })]);
  }

  // ---- The pointer over the column.

  function stepAside() {
    if (now() - turned < TURNING_MS) {
      from = null;
      return;
    }
    aside = true;
    from = null;
    returnIn(ASIDE_MS);
    redraw();
  }

  function returnIn(ms) {
    const at = (back += 1);
    deps.defer(ms, () => {
      if (at === back && aside) comeBack();
    });
  }

  function comeBack() {
    const top = under[under.length - 1];
    // A field, a list or a player needs the pointer itself: it stays aside until the pointer leaves it.
    if (top && top.native) return;
    aside = false;
    mounted = now();
    seat("middle");
    redraw();
  }

  function where(event) {
    return { x: event.x, y: event.y - y, w: event.width };
  }

  function onMove(event) {
    const at = where(event);
    last = at;
    hold(at);
    const one = spot(at);
    if (list && list.hit && (!one || one.plain)) {
      under = [];
      from = at;
      return;
    }
    if (!from) {
      from = at;
      if (gap && list && now() - gap.at < 150 && Math.abs(gap.x - ((list.w - at.w) / 2 + at.x)) < 3) {
        const off = gap.y - at.y;
        if (Math.abs(off) > 2) bars = Math.max(0, Math.min(400, bars - off));
      }
      gap = null;
      return;
    }
    if (Math.abs(at.x - from.x) + Math.abs(at.y - from.y) >= STILL) stepAside();
  }

  function onDown(event) {
    const at = spot(where(event));
    const top = under[under.length - 1];
    pressed = event.button && event.button !== "left" ? null : { press: at && at.button ? at.press : top && top.press ? top.press : at ? at.press : null };
    if (pressed && top && top.menu) {
      const run = pressed.press;
      pressed = null;
      if (run) run(event);
    }
  }

  function onUp(event) {
    const run = pressed && pressed.press;
    pressed = null;
    if (run) run(event);
  }

  // The tile under the pointer shows its buttons whether the host has told or not.
  function hold(at) {
    const one = spot(at);
    const id = one ? one.id : "";
    if (id === held || !list || !list.hit) return;
    held = id;
    under = [];
    redraw();
  }

  // The tile that is at that place of the list: { id, press, plain }, plain where it has no buttons.
  function spot(at) {
    if (!list || !list.hit) return null;
    const x = (list.w - at.w) / 2 + at.x;
    const down = at.y + y;
    for (const row of list.places) if (down >= row.top && down < row.top + row.h) return list.hit(row.row, x - list.px, down - row.top) || null;
    return null;
  }

  // ---- What is under the pointer: the same `ui`, telling as the pointer enters and leaves what can be pressed.

  function enter(one) {
    const time = now();
    // Coming back to a tile whose buttons the pointer was on: they are not under it any more unless they say so too.
    under = under.filter((other) => other.id !== one.id && (one.tile ? time - other.at < 12 && !other.tile : true));
    if (one.tile) under.unshift(Object.assign({ at: time }, one));
    else under.push(Object.assign({ at: time }, one));
    if (aside) returnIn(one.button ? ASIDE_BUTTON_MS : ASIDE_MS);
    if (one.tile && held !== one.id) {
      held = one.id;
      redraw();
    }
  }

  function leave(one) {
    // The scroller that has just come back is what the pointer "went" to.
    if (!aside && now() - mounted < 60) return;
    const top = under[under.length - 1];
    under = under.filter((other) => other.id !== one.id);
    if (one.tile && held === one.id) {
      held = "";
      redraw();
    }
    if (aside && top && top.id === one.id && (top.native || top.button)) returnIn(ASIDE_MS);
  }

  function hover(one, also) {
    const known = under.find((other) => other.id === one.id);
    if (known) known.press = one.press;
    return (event) => {
      if (event && event.entered) enter(one);
      else leave(one);
      if (also) also(event);
    };
  }

  function watching(host) {
    const id = (name, props) => scope + "/" + name + ":" + (props.key || "") + ":" + (props.label || props.text || "");
    let out = Object.assign({}, host);
    // A host whose `ui` cannot be copied is what the copy falls back on.
    if (typeof out.icon !== "function" || typeof out.image !== "function") out = Object.create(host);
    for (const name of ["box", "row", "col"]) {
      out[name] = (props, children) => {
        if (!covered() || !props || !props.onPress || props.disabled) return host[name](props, children);
        return host[name](Object.assign({}, props, { onHover: hover({ id: id(name, props), press: props.onPress }, props.onHover) }), children);
      };
    }
    const wrapped = (name, how) => (props) => {
      const node = host[name](props);
      if (!covered() || !props) return node;
      if (zone !== "" && how.button) buttons.get(scope)[zone].push(props.disabled ? null : props.onPress);
      if (props.disabled) return node;
      const box = { onHover: hover(Object.assign({ id: id(name, props), press: props.onPress, menu: props.menuTrigger === true }, how)) };
      for (const size of ["w", "grow", "shrink", "minW"]) if (props[size] !== undefined) box[size] = props[size];
      return host.box(box, [node]);
    };
    for (const name of ["button", "iconButton"]) if (host[name]) out[name] = wrapped(name, { button: true });
    for (const name of ["field", "select", "slider", "switch", "segmented", "video"]) if (host[name]) out[name] = wrapped(name, { native: true });
    return out;
  }

  // Builds one tile. What shows on hover is `reveal()`: with the scroller of the column over it the host sees no hover.
  function tile(id, build) {
    const outer = scope;
    scope = id;
    buttons.set(id, {});
    try {
      return build(covered() ? hover({ id: id, tile: true, press: null }) : undefined);
    } finally {
      scope = outer;
    }
  }

  // A group of buttons of the tile being built, one after the other.
  function group(name, build) {
    if (scope === "" || !covered()) return build();
    const outer = zone;
    zone = name;
    buttons.get(scope)[name] = [];
    try {
      return build();
    } finally {
      zone = outer;
    }
  }

  // ---- Drawing.

  // `opts`: { name, w, h, rows, key(row), version(row), height(row), exact, gap, px, pb, build(row), hit(row, x, y),
  // seen(first, last), step(by) }. Heights that are not `exact` are measured by the host.
  function render(opts, keep) {
    const known = (row) => (opts.exact ? opts.height(row) : heights.get(opts.name + "|" + opts.key(row)) || opts.height(row));
    const px = opts.px || 0;
    const fresh = !list || list.name !== opts.name;
    // `h` is the whole panel's: more than the list has, until the host tells.
    if (panel !== opts.h || high === 0) {
      high = high === 0 ? opts.h : Math.max(60, high + opts.h - panel);
      panel = opts.h;
    }
    if (!laid || laid.rows !== opts.rows || laid.name !== opts.name || laid.w !== opts.w || laid.told !== told || laid.h !== (opts.step ? opts.h : 0)) {
      const made = [];
      let top = 0;
      for (const row of opts.rows) {
        const h = known(row);
        made.push({ row: row, top: top, h: h });
        top += h + (opts.gap || 0);
      }
      laid = { rows: opts.rows, name: opts.name, w: opts.w, told: told, h: opts.step ? opts.h : 0, places: made, end: top };
    }
    const places = laid.places;
    const at = laid.end;
    if (fresh) {
      if (list) left.set(list.name, y);
      y = opts.step ? ROOM / 2 : left.get(opts.name) || 0;
      under = [];
      held = "";
    }
    const before = list ? list.total : -1;
    const total = opts.step ? high + ROOM : at - (places.length > 0 ? opts.gap || 0 : 0) + (opts.pb || 0);
    list = { name: opts.name, w: opts.w, h: high, px: px, total: total, places: places, hit: opts.hit, step: opts.step };
    const cut = y > span();
    if (cut) y = span();
    if (fresh || cut) {
      seat("middle");
      seat("edges");
    }
    if (fresh) paint(opts.name, opts.exact ? 2 : 6);
    if ((fresh || cut || before !== total) && deps.resized) deps.resized();
    const top = opts.step ? 0 : y;
    const nodes = [ui.surface({ key: "nyx-gap", pin: { left: 0, top: 0 }, w: opts.w, h: high, onPointerMove: onGap })];
    let first = -1;
    let end = -1;
    // The first row that is near, by halves.
    let low = 0;
    let far = places.length;
    while (low < far) {
      const mid = (low + far) >> 1;
      if (places[mid].top + places[mid].h - top < -AHEAD) low = mid + 1;
      else far = mid;
    }
    for (let i = low; i < places.length; i += 1) {
      const place = places[i];
      const from = place.top - top;
      if (from + place.h > 0 && from < high) {
        if (first < 0) first = i;
        end = i;
      }
      if (from > high + AHEAD) break;
      const key = opts.key(place.row);
      const body = keep(opts.name + "-" + key, opts.w + "/" + opts.version(place.row), () => opts.build(place.row));
      nodes.push(ui.box({ key: "at:" + key, pin: { left: px, top: from }, w: opts.w - 2 * px, h: place.h }, [opts.exact ? body : measured(opts.name + "|" + key, place.h, body)]));
    }
    if (opts.seen && first >= 0) opts.seen(first, end);
    // As high as the space the list has got, whatever that is.
    nodes.push(ui.col({ key: "nyx-wheel-edges", pin: { left: 0, right: 0, top: 0, bottom: 0 } }, [catcher("edges", { w: "full", h: undefined, grow: 1, minH: 0 }, high)]));
    return ui.box({ key: "nyx-scroll", w: opts.w, grow: 1, minH: 0, clip: true }, nodes);
  }

  // The host says how high a row is: in a scroller as high as we think it is, with a filler of that height under the row,
  // the furthest offset is exactly the height of the row.
  function measured(id, h, body) {
    return ui.col(
      {
        key: "size",
        w: "full",
        h: h,
        scrollY: true,
        onScroll: (event) => {
          const real = event ? Math.round(event.maxY) : 0;
          if (real < 1 || Math.abs(real - h) < 1) return;
          heights.set(id, real);
          told += 1;
          soon();
        },
      },
      [ui.col({ w: "full", shrink: false }, [body]), ui.box({ w: 1, h: h, shrink: false })],
    );
  }

  // The pointer on the gallery itself, between two tiles.
  function onGap(event) {
    gap = { x: event.x, y: event.y, at: now() };
    if (under.length === 0 && held === "") return;
    under = [];
    if (held !== "") {
      held = "";
      redraw();
    }
  }

  // What goes in the composer's column; `lines` = how many the composer has.
  function middle(lines) {
    const h = list ? Math.floor(list.h - COMPOSER - LINE * Math.max(1, lines) - bars) : 0;
    if (h < 60 || paused || aside || !covered()) {
      there = false;
      return null;
    }
    if (!there && !seats.middle.fresh) seat("middle");
    there = true;
    const top = under[under.length - 1] || (last && spot(last));
    // In a box: the host takes the root of a slot for the same one whatever its key.
    return ui.col({ w: "full", h: h }, [catcher("middle", { w: "full" }, h, (tall) =>
      ui.surface({ key: "nyx-wheel-pointer", w: "full", h: tall, cursor: top && top.press ? "pointer" : undefined, onPointerMove: onMove, onPointerDown: onDown, onPointerUp: onUp }),
    )]);
  }

  return {
    ui: watching(deps.ui),
    render: render,
    middle: middle,
    tile: tile,
    group: group,
    // The same for one that is not a button of the host's.
    press: (name, run) => {
      if (scope !== "" && covered()) buttons.get(scope)[name] = [run];
    },
    buttons: (id, name) => (buttons.get(id) || {})[name] || [],
    reveal: () => (scope !== "" && held === scope ? undefined : true),
    holds: (id) => held !== "" && held === id,
    close: () => {
      if (!list) return;
      left.set(list.name, y);
      list = null;
      under = [];
      held = "";
      if (deps.resized) deps.resized();
    },
    // While something lies over the list the wheel is not for it.
    pause: (on) => {
      if (paused === on) return;
      paused = on;
      if (deps.resized) deps.resized();
    },
    version: () => revision,
    at: () => y,
    state: () => ({ y: y, under: under.map((one) => one.id), held: held, aside: aside, bars: bars, last: last }),
  };
}

module.exports = { create: create };
