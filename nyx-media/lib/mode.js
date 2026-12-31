"use strict";

// OpenCode's composer as Nyx Studio's own. The host has no way to hide its text area, so the prompt's field lies over it
// (lib/creator.js) and the host's holds only blanks: they hide its placeholder and make its box as tall as the prompt.
// What was written for the chat is kept per session, also through a restart, and comes back on leaving.

// What a line of the host takes, more or less: its real height is a whole number of the screen's pixels, so whatever has to
// match the host's box is placed by lib/creator.js under as many lines of text (`ruler`) and not by this.
const LINE = 22.4;
// A line of our field is lower than one of the host's.
const OURS = 17.8;
const MAX_LINES = 7;
const FOCUS_TRIES = 12;
// How wide a letter is, on average. A line too few only makes the field scroll inside.
const LETTER = 6.8;
// What the box keeps beside the text.
const SIDES = 34;
// The lines the row of choices takes under the prompt.
const ROW = 1;

function blanks(lines) {
  return " " + "\n ".repeat(Math.max(1, lines) - 1);
}

function linesOf(text, letters) {
  const lines = String(text || "")
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / letters)), 0);
  return Math.min(MAX_LINES, Math.max(1, lines));
}

// The host's lines that hold so many of ours.
function hostLines(lines) {
  return Math.ceil((lines * OURS) / LINE);
}

function create(deps) {
  const composer = deps.composer;
  const on = new Set();
  const pads = new Map();
  let writing = false;
  let revision = 0;
  let kept = read();

  function read() {
    try {
      const raw = JSON.parse(deps.store.get() || "{}");
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch (err) {
      return {};
    }
  }

  function keep(session, text) {
    kept = Object.assign({}, kept);
    if (text === null) delete kept[session];
    else kept[session] = text;
    try {
      deps.store.set(JSON.stringify(kept));
    } catch (err) {
      // It is still kept until the app closes.
    }
  }

  function changed() {
    revision += 1;
    deps.refresh();
  }

  function usable() {
    try {
      return Boolean(composer) && typeof composer.SetText === "function" && composer.Active() === true;
    } catch (err) {
      return false;
    }
  }

  function write(text) {
    writing = true;
    try {
      composer.SetText(text);
    } finally {
      writing = false;
    }
    try {
      // Its caret would stand at the end of the blanks, over the row of choices.
      if (text.trim() === "" && typeof composer.SetSelection === "function") composer.SetSelection(0, 0);
    } catch (err) {
      // An older host: the caret stays there until ours takes over.
    }
  }

  // The host's lines the prompt itself takes, for the field that lies over them.
  function lines() {
    return hostLines(linesOf(deps.editor().Text(), Math.max(20, Math.floor((deps.width() - SIDES) / LETTER))));
  }

  // The lines of whichever text the composer shows, the chat's draft included.
  function shown() {
    if (on.has(deps.session())) return lines() + deps.extraLines() + ROW;
    return usable() ? hostLines(linesOf(String(composer.Text() || ""), Math.max(20, Math.floor((deps.width() - SIDES) / LETTER)))) : 1;
  }

  function wanted() {
    return blanks(lines() + deps.extraLines() + ROW);
  }

  // The host does not move the caret to a field it has not drawn yet, and takes it back when its own is pressed: it is
  // asked again until ours has it.
  let asking = 0;
  function focus() {
    asking += 1;
    ask(asking, 0);
  }

  function ask(turn, tries) {
    if (turn !== asking || !on.has(deps.session())) return;
    try {
      const editor = deps.editor();
      if (tries > 0 && editor.Focused() && !(typeof composer.Focused === "function" && composer.Focused())) return;
      editor.Focus();
    } catch (err) {
      // The field is there, without the caret.
      return;
    }
    if (tries < FOCUS_TRIES && typeof deps.soon === "function") deps.soon(() => ask(turn, tries + 1));
  }

  // The host's box follows the prompt.
  function fit() {
    const session = deps.session();
    if (!on.has(session) || !usable()) return;
    const pad = wanted();
    if (pads.get(session) === pad && composer.Text() === pad) return;
    pads.set(session, pad);
    write(pad);
    changed();
  }

  function enter() {
    if (!usable()) return false;
    const session = deps.session();
    if (!on.has(session)) {
      const text = String(composer.Text() || "");
      // Blanks left by a closed app are not a draft; the one kept then still is.
      if (text.trim() !== "" || kept[session] === undefined) keep(session, text);
      on.add(session);
      const pad = wanted();
      pads.set(session, pad);
      write(pad);
      changed();
    }
    focus();
    return true;
  }

  function leave() {
    const session = deps.session();
    if (!on.has(session)) return;
    on.delete(session);
    pads.delete(session);
    if (usable()) {
      write(kept[session] || "");
      keep(session, null);
      try {
        composer.Focus();
      } catch (err) {
        // Back in the chat, without the caret.
      }
    }
    changed();
  }

  // The app closed in this mode: the chat's draft goes back where it was.
  function settle(session) {
    if (on.has(session) || kept[session] === undefined || !usable() || deps.session() !== session) return;
    if (String(composer.Text() || "").trim() === "") write(kept[session]);
    keep(session, null);
  }

  // Something wrote in the host's own field: a key pressed before ours had the caret, or another plugin.
  function heard(text) {
    const session = deps.session();
    if (writing || !on.has(session)) return;
    const pad = pads.get(session) || " ";
    const now = String(text || "");
    if (now === pad) return;
    const at = now.trim();
    if (at !== "") {
      if (/^\s|\s$/.test(now)) deps.editor().Insert(at);
      else keep(session, now);
    }
    pads.delete(session);
    fit();
    focus();
  }

  if (composer) {
    try {
      composer.TextChanged.Connect(heard);
      composer.FocusChanged.Connect((has) => {
        if (has && on.has(deps.session())) focus();
      });
    } catch (err) {
      // An older host: the caret has to be placed by hand.
    }
  }

  return {
    enter: enter,
    leave: leave,
    toggle: () => (on.has(deps.session()) ? leave() : enter()),
    fit: fit,
    settle: settle,
    waiting: (session) => !on.has(session) && kept[session] !== undefined,
    on: (session) => on.has(session === undefined ? deps.session() : session),
    lines: lines,
    shown: shown,
    version: () => revision + "|" + Math.round(deps.width()),
  };
}

module.exports = { create: create, blanks: blanks, linesOf: linesOf, hostLines: hostLines, LINE: LINE, OURS: OURS, ROW: ROW, MAX_LINES: MAX_LINES };
