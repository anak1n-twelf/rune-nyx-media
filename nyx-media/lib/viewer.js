"use strict";

// The viewer: one photo or video at a time, moved with the arrow keys, in two places: the host's full-screen dialog
// or a layer over the panel's own gallery (place "panel"). The host's own viewer (ui.image's preview) opens a single
// picture, knows of no other, and is drawn behind any dialog: this one zooms itself.
//
// deps: ui, t(key, args, fallback), image(path, size), open() -> boolean, close(), changed(), openFile(path),
// reveal(path), details(item), stage (lib/stage.js), source(item) -> video source, isFavorite(item),
// toggleFavorite(item), bottomPad() -> number, room() -> { w, h } of the panel

const FILM = 60;
const LAYER_PAD = 14;

function create(deps) {
  const ui = deps.ui;
  const T = deps.t;
  let items = [];
  let at = 0;
  let step = 1;
  let onMove = null;
  // At its real size, to look at it closely; the wheel moves over it.
  let zoomed = false;
  // Where it shows: "" (closed), "dialog" or "panel"; and whether leaving the dialog goes back to the panel layer.
  let place = "";
  let back = false;

  // A video starts as it comes on screen, with its sound; what was playing stops.
  function start() {
    const item = items[at];
    if (item && item.video) deps.stage.play(item.key + "#" + item.index, deps.source(item), "viewer");
    else deps.stage.stop();
  }

  // Maximize from the layer: the host's full-screen dialog takes over. A playing video only moves its place.
  function toDialog() {
    if (deps.open() !== true) return false;
    back = place === "panel";
    place = "dialog";
    deps.changed();
    return true;
  }

  // Leaving the dialog goes back to the layer it came from, or stops in the gallery.
  function leaveDialog(byHost) {
    if (place !== "dialog") return;
    const again = back;
    back = false;
    if (!byHost && typeof deps.close === "function") deps.close();
    if (again) {
      place = "panel";
      deps.changed();
      return;
    }
    place = "";
    deps.stage.stop();
    deps.changed();
  }

  function leavePanel() {
    if (place !== "panel") return;
    place = "";
    back = false;
    deps.stage.stop();
    deps.changed();
  }

  // Another view, filter, tab or a closed panel: the layer goes away and its video stops. No redraw is asked here.
  function dismissPanel() {
    if (place !== "panel") return;
    place = "";
    back = false;
    deps.stage.stop();
  }

  // The host closed the dialog: Escape or a press outside it.
  function closed() {
    if (place !== "dialog") return;
    leaveDialog(true);
  }

  // The pictures of the same job, for the strip.
  function strip() {
    const own = items[at];
    return items.map((item, i) => ({ item: item, i: i })).filter((one) => one.item.key === own.key);
  }

  function go(index) {
    const next = Math.max(0, Math.min(items.length - 1, index));
    if (next === at) return;
    step = next > at ? 1 : -1;
    at = next;
    zoomed = false;
    start();
    if (onMove) onMove(items[at]);
    deps.changed();
  }

  // list: [{ key, path, job, index }]. moved(item) follows along, so what is behind shows the same picture.
  // where: "panel" for the layer over the gallery, anything else for the host's dialog.
  function open(list, index, moved, where) {
    if (!list || list.length === 0) return false;
    items = list.slice();
    at = Math.max(0, Math.min(items.length - 1, index || 0));
    step = 1;
    zoomed = false;
    onMove = moved || null;
    back = false;
    if (where === "panel") {
      place = "panel";
      start();
      deps.changed();
      return true;
    }
    if (deps.open() !== true) return false;
    place = "dialog";
    start();
    deps.changed();
    return true;
  }

  function onKey(event) {
    const name = event && event.keyName;
    if (name === "ArrowLeft" || name === "ArrowUp") go(at - 1);
    else if (name === "ArrowRight" || name === "ArrowDown") go(at + 1);
    else if (name === "Home") go(0);
    else if (name === "End") go(items.length - 1);
    else if (name === "Escape") {
      if (place === "panel") leavePanel();
      else if (place === "dialog") leaveDialog(false);
    } else if (name === "alt+Enter") {
      if (place === "panel") toDialog();
      else if (place === "dialog") leaveDialog(false);
    }
  }

  // The large picture once it is read, and the small one until then.
  function current(path) {
    const large = deps.image(path, "full");
    if (large && large.id && large.state.status === "loaded") return { got: large, sharp: true };
    const small = deps.image(path);
    return { got: small && small.id ? small : large, sharp: false };
  }

  function version() {
    if (items.length === 0 || place === "") return "";
    const state = (got) => (got ? (got.pending ? "p" : got.state.status) : "x");
    const path = items[at].path;
    if (items[at].video) return [place, at, items.length, path].join("|");
    return [place, at, items.length, zoomed, path, state(deps.image(path, "full"))].concat(strip().map((one) => state(deps.image(one.item.path)))).join("|");
  }

  function photo(got, label) {
    const press = () => {
      zoomed = !zoomed;
      deps.changed();
    };
    const big = zoomed && got.state.width > 0 && got.state.height > 0;
    const w = big ? got.state.width : "full";
    const h = big ? got.state.height : "full";
    const node = ui.box({ key: "nyx-viewer-press", w: w, h: h, shrink: false, role: "button", label: label, cursor: big ? "zoom-out" : "zoom-in", onPress: press }, [
      ui.image({ key: "nyx-viewer-photo", image: got.id, w: w, h: h, fit: "contain", label: label }),
    ]);
    // The same boxes either way: the one pressed holds the keyboard, and replacing it would stop the arrow keys.
    return ui.frame({ key: "nyx-viewer-zoom", w: "full", h: "full", scrollX: big, scrollY: big }, [node]);
  }

  function clip(item, label) {
    const id = deps.stage.idFor(item.key + "#" + item.index, "viewer");
    const key = item.key + "#" + item.index;
    if (id !== null && !deps.stage.hasFailed(key)) {
      const kids = [];
      // The host draws nothing until the clip is ready: its poster stays below meanwhile.
      const poster = deps.stage.drawn(key) ? null : deps.image(item.path);
      if (poster && poster.id) kids.push(ui.box({ key: "nyx-viewer-poster", pin: { left: 0, top: 0, right: 0, bottom: 0 } }, [ui.image({ image: poster.id, w: "full", h: "full", fit: "contain", label: label })]));
      kids.push(ui.video({ key: "nyx-viewer-clip", video: id, w: "full", h: "full", fit: "contain", controls: true, loop: false, label: label }));
      if (!deps.stage.drawn(key) && deps.stage.waiting(key)) kids.push(ui.box({ key: "nyx-viewer-loader", pin: { left: 0, top: 0, right: 0, bottom: 0 }, center: true }, [ui.loader({ size: 20 })]));
      if (!deps.stage.drawn(key)) kids.push(ui.box({ key: "nyx-wake", pin: { left: 0, bottom: 0 }, w: 1 + (deps.stage.beat() % 2), h: 1, fill: "surface-2" }));
      return ui.box({ w: "full", h: "full" }, kids);
    }
    return ui.col({ center: true, gap: 10 }, [
      ui.icon("outline-video", { size: 24, color: "icon-weak" }),
      ...(deps.stage.hasFailed(key) ? [ui.text("{1}", { size: 12, color: "text-weak" }, T("panel.video.failed", {}, "This video could not be played here"))] : []),
      ui.button({ text: T("panel.detail.open", {}, "Open"), icon: "open-file", variant: "secondary", size: "small", onPress: () => deps.openFile(item.path) }),
    ]);
  }

  function pictureOf(item, name) {
    const job = item.job;
    const shown = item.video ? { got: null, sharp: false } : current(item.path);
    const after = items[at + step];
    // The next one in the same direction is read ahead, so the arrows do not wait.
    if (shown.sharp && after && !after.video) deps.image(after.path, "full");
    return item.video
      ? clip(item, name)
      : shown.got && shown.got.id
        ? photo(shown.got, name)
        : shown.got
          ? ui.loader({ size: 20 })
          : ui.icon("outline-hexagonal-warning", { size: 24, color: "status-warning" });
  }

  function arrow(icon, word, target, first) {
    return ui.iconButton({
      key: "nyx-viewer-" + icon,
      icon: icon,
      variant: "ghost",
      size: "large",
      label: word,
      help: word,
      // Disabled it would lose the keyboard, and the arrow keys with it.
      opacity: target < 0 || target >= items.length ? 0.3 : 1,
      autofocus: first === true,
      onPress: () => go(target),
    });
  }

  function small(icon, word, onPress) {
    return ui.iconButton({ key: "nyx-viewer-" + icon, icon: icon, variant: "ghost", size: "small", label: word, help: word, onPress: onPress });
  }

  function countText() {
    return T("viewer.count", { n: at + 1, count: items.length }, `${at + 1} of ${items.length}`);
  }

  function favoriteButton(item) {
    const fav = typeof deps.isFavorite === "function" ? deps.isFavorite(item) === true : false;
    const word = fav ? T("panel.action.unfavorite", {}, "Remove from favorites") : T("panel.action.favorite", {}, "Mark as favorite");
    return ui.iconButton({
      key: "nyx-viewer-favorite",
      icon: fav ? "heart-filled" : "heart",
      variant: "ghost",
      size: "small",
      pressed: fav,
      disabled: typeof deps.toggleFavorite !== "function",
      label: word,
      help: word,
      onPress: () => {
        if (typeof deps.toggleFavorite === "function") deps.toggleFavorite(item);
      },
    });
  }

  // The pictures of the same job, to jump between them.
  function filmRow(film) {
    return ui.row(
      { key: "nyx-viewer-film", w: "full", gap: 8, justify: "center" },
      film.map((one, n) => {
        const got = deps.image(one.item.path);
        const label = T("panel.detail.imageOf", { n: n + 1, count: film.length }, `Image ${n + 1} of ${film.length}`);
        return ui.box(
          { key: "nyx-viewer-film:" + one.i, w: FILM, h: FILM, radius: 10, pad: 2, clip: true, fill: one.i === at ? "accent" : "surface-2", role: "button", label: label, cursor: "pointer", onPress: () => go(one.i) },
          got && got.id ? [ui.image({ image: got.id, w: FILM - 4, h: FILM - 4, fit: "cover", radius: 8 })] : [],
        );
      }),
    );
  }

  // The picture in the layer, as large as the panel lets it and no larger than itself: what is around it closes the
  // layer. A press on a photo shows it larger, in the app's whole window; a video keeps its own controls.
  function layerPicture(item, name, room) {
    const shown = item.video ? null : current(item.path).got;
    const state = shown && shown.state;
    const known = state && state.width > 0 && state.height > 0 ? state.height / state.width : Number(item.job.aspect) || (item.video ? 9 / 16 : 1);
    const w = Math.floor(Math.min(room.w, room.h / known));
    const h = Math.round(w * known);
    const inside = item.video || !shown || !shown.id ? pictureOf(item, name) : ui.image({ key: "nyx-layer-photo", image: shown.id, w: w, h: h, fit: "contain", label: name });
    const press = item.video ? {} : { role: "button", label: T("viewer.full", {}, "Full screen"), cursor: "zoom-in", onPress: () => toDialog() };
    const after = items[at + step];
    if (after && !after.video) deps.image(after.path, "full");
    return ui.box(Object.assign({ key: "nyx-layer-picture", w: w, h: h, radius: 12, clip: true, center: true, fill: "surface-2" }, press), [inside]);
  }

  // The layer over the panel gallery: the picture whole, the arrows, the count, and one small bar.
  function renderPanel() {
    const item = items[at];
    if (!item) return null;
    const job = item.job;
    const name = job.prompt || job.model || "Nyx Studio";
    const count = countText();
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "alt+Enter", "Escape"];
    const closeWord = T("viewer.close", {}, "Close");
    const bar = [
      ui.text("{1}", { size: 11, color: "text-weak", noWrap: true, tabular: true }, count),
      ui.spacer(),
      favoriteButton(item),
      small("layout-right", T("panel.action.detail", {}, "Details"), () => {
        leavePanel();
        deps.details(item);
      }),
      small("outline-maximize", T("viewer.full", {}, "Full screen"), () => toDialog()),
      small("close", closeWord, () => leavePanel()),
    ];
    const pad = typeof deps.bottomPad === "function" ? deps.bottomPad() : 16;
    const film = strip();
    const panel = typeof deps.room === "function" ? deps.room() : { w: 360, h: 700 };
    const room = {
      w: Math.max(120, panel.w - 2 * LAYER_PAD),
      h: Math.max(120, panel.h - LAYER_PAD - pad - 28 - 12 - (film.length > 1 ? FILM + 12 : 0)),
    };
    // Over the picture, so they take none of its width.
    const side = (pin, node) => ui.box({ pin: pin, center: true }, [ui.box({ radius: 10, fill: "surface-2", opacity: 0.85 }, [node])]);
    const middle = [layerPicture(item, name, room)];
    if (items.length > 1) {
      middle.push(
        side({ left: 6, top: 0, bottom: 0 }, arrow("chevron-left", T("viewer.previous", {}, "Previous"), at - 1)),
        side({ right: 6, top: 0, bottom: 0 }, arrow("chevron-right", T("viewer.next", {}, "Next"), at + 1, true)),
      );
    }
    return ui.frame(
      { key: "nyx-viewer-panel", pin: { left: 0, top: 0, right: 0, bottom: 0 }, fill: "bg-base", focusable: true, label: name, keys: keys, onKey: onKey },
      [
        // A press anywhere around the picture closes the layer; the picture and the bar sit over it.
        ui.box({ key: "nyx-viewer-backdrop", pin: { left: 0, top: 0, right: 0, bottom: 0 }, role: "button", label: closeWord, cursor: "pointer", onPress: () => leavePanel() }),
        ui.col({ pin: { left: 0, top: 0, right: 0, bottom: 0 }, pad: LAYER_PAD, pb: pad, gap: 12 }, [
          ui.row({ key: "nyx-viewer-bar", w: "full", gap: 4, align: "center" }, bar),
          ui.box({ key: "nyx-viewer-stage", w: "full", grow: 1, minH: 0, center: true }, middle),
          ...(film.length > 1 ? [filmRow(film)] : []),
        ]),
      ],
    );
  }

  // The host's dialog: one picture, a line of facts and actions over it, and the strip under it.
  function renderDialog() {
    const item = items[at];
    if (!item) return null;
    const job = item.job;
    const name = job.prompt || job.model || "Nyx Studio";
    const count = countText();
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "alt+Enter", "Escape"];
    const picture = pictureOf(item, name);
    const film = strip();
    const rows = [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ...(items.length > 1 ? [ui.text("{1}", { size: 12, weight: "semibold", color: "text-strong", noWrap: true, tabular: true }, count)] : []),
        ui.box({ grow: 1, shrink: true, minW: 0, clip: true }, [
          ui.text("{1}", { size: 12, color: "text-weak", truncate: true, w: "full" }, [job.model, String(job.prompt || "").replace(/\s+/g, " ")].filter(Boolean).join(" · ")),
        ]),
        favoriteButton(item),
        small("layout-right", T("panel.action.detail", {}, "Details"), () => {
          leaveDialog(false);
          if (place === "panel") leavePanel();
          deps.details(item);
        }),
        small("open-file", T("panel.detail.open", {}, "Open"), () => deps.openFile(item.path)),
        small("folder", T("panel.action.reveal", {}, "Show in folder"), () => deps.reveal(item.path)),
        small("close", T("viewer.close", {}, "Close"), () => leaveDialog(false)),
      ]),
      ui.row({ w: "full", grow: 1, minH: 0, gap: 8, align: "center" }, [
        arrow("chevron-left", T("viewer.previous", {}, "Previous"), at - 1),
        ui.box({ grow: 1, shrink: true, minW: 0, h: "full", center: true }, [picture]),
        arrow("chevron-right", T("viewer.next", {}, "Next"), at + 1, true),
      ]),
    ];
    if (film.length > 1) rows.push(filmRow(film));
    return ui.frame({ key: "nyx-viewer", w: "full", h: "full", pad: 14, gap: 12, keys: keys, onKey: onKey }, rows);
  }

  // which: "panel" for the layer over the gallery, anything else (or nothing) for the dialog.
  function render(which) {
    if (which === "panel") return place === "panel" ? renderPanel() : null;
    return place === "dialog" ? renderDialog() : null;
  }

  return { open, render, closed, version, go, onKey, position: () => at, mode: () => place, dismissPanel };
}

module.exports = { create };
