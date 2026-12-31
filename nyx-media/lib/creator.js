"use strict";

// Nyx Studio in OpenCode's own composer: one icon in its toolbar turns it into the place where pictures, videos and songs
// are made, and the same icon turns it back (lib/mode.js). Then there is an icon for each thing that is usually chosen;
// each opens a popover that shows the choices, and says its name under the pointer.
//
// The prompt has a field of its own over the host's because Enter in OpenCode's composer always goes to the chat.
// Where there is no composer the same things are a bar in a dialog.

const pickers = require("./pickers");
const prices = require("./prices");
const fields = require("./fields");
const mode = require("./mode");

const POPOVERS = { kind: 180, model: 380, voice: 340, format: 336, style: 420, time: 260, options: 380, refs: 404 };
const KIND_ICONS = { image: "outline-photo", video: "outline-video", music: "outline-audio", speech: "speech-bubble" };
const BIG = 48;
// What the host's field keeps between its border and its text.
const EDGE = 8;

function idOf(name) {
  return "create-" + name;
}

function create(deps) {
  const ui = deps.ui;
  const studio = deps.studio;
  const api = studio.api;
  const T = (key, args, fallback) => {
    const out = typeof deps.t === "function" ? deps.t(key, args, fallback) : fallback;
    return typeof out === "string" && out !== "" && out !== key ? out : fallback;
  };
  // A model is one choice: its list closes with it.
  const picking = Object.assign({}, api, {
    closePopover: () => {
      try {
        deps.popover.Close();
      } catch (err) {
        // It stays open.
      }
    },
    pickModel: (provider, id) => {
      api.pickModel(provider, id);
      try {
        deps.popover.Close();
      } catch (err) {
        // It stays open.
      }
    },
  });
  const bodies = pickers.create({ ui: ui, t: deps.t, api: picking, imageFor: deps.imageFor, providerLabel: deps.providerLabel, fields: fields });
  let listening = false;

  // From the composer it opens over the whole box: the prompt is drawn above everything, a popover too.
  function toggle(name, key, gap) {
    try {
      deps.popover.Toggle({ id: idOf(name), anchorKey: key, triggerKey: key, side: "top", align: "start", gap: gap || 8 });
    } catch (err) {
      // A host without popovers: the button does nothing.
    }
  }

  // The shape itself: a small rectangle in its proportions.
  function shapeMark(shape) {
    const long = 14;
    const w = shape ? (shape.w >= shape.h ? long : Math.max(6, Math.round((long * shape.w) / shape.h))) : long;
    const h = shape ? (shape.h >= shape.w ? long : Math.max(6, Math.round((long * shape.h) / shape.w))) : long;
    return ui.box({ w: 16, h: 16, center: true, shrink: false }, [ui.box({ w: w, h: h, radius: 2, border: "icon-strong" })]);
  }

  // Beside the prompt: a place for the first picture, or a plus for one more.
  function addReference(view) {
    if (!view.supported) return null;
    const key = "nyx-create-refs";
    const word = T("creator.refs", {}, "References");
    return ui.box({ key: key, w: BIG, h: BIG, radius: 10, fill: "surface-2", hover: "surface-hover", center: true, shrink: false, role: "button", label: word, help: word, helpSide: "top", cursor: "pointer", onPress: () => toggle("refs", key) }, [
      ui.icon(view.items.length > 0 ? "plus" : "outline-photo", { size: 18, color: "icon-weak" }),
    ]);
  }

  function references(view, size) {
    const THUMB = size || BIG;
    if (view.items.length === 0) return null;
    const remove = T("studio.refs.remove", {}, "Remove");
    return ui.row(
      { key: "nyx-create-refs-row", w: "full", gap: 6, scrollX: true, align: "center" },
      view.items.map((item, index) => {
        const got = item.kind === "image" && item.path ? deps.imageFor(item.path) : null;
        return ui.box({ key: "nyx-create-ref:" + index + ":" + item.url, w: THUMB, h: THUMB, radius: 10, clip: true, shrink: false, help: item.label, helpSide: "top" }, [
          got && got.id
            ? ui.image({ image: got.id, w: THUMB, h: THUMB, fit: "cover", radius: 10, placeholder: "surface-2" })
            : ui.box({ w: THUMB, h: THUMB, radius: 10, fill: "surface-2", center: true }, [ui.icon(KIND_ICONS[item.kind] || KIND_ICONS.image, { size: 18, color: "icon-weak" })]),
          ui.box({ pin: { right: 3, top: 3 }, w: 18, h: 18, radius: 9, fill: "surface-1", center: true, revealOnHover: true, role: "button", label: remove, cursor: "pointer", onPress: () => api.removeRef(index) }, [
            ui.icon("close", { size: 11, color: "icon-base" }),
          ]),
        ]);
      }),
    );
  }

  const kindWord = (kind) => T("panel.kind." + kind, {}, { image: "Image", video: "Video", music: "Song", speech: "Voice" }[kind]);
  const kindList = () => Object.keys(KIND_ICONS).map((kind) => [kind, kindWord(kind)]);

  function head() {
    const kinds = kindList();
    const close = T("creator.close", {}, "Close");
    return ui.row({ w: "full", gap: 8, align: "center" }, [
      ui.segmented({ key: "nyx-create-kind", value: api.state.kind, items: kinds.map((one) => ({ id: one[0], label: one[1] })), onChange: (ev) => api.selectKind(ev && (ev.value || ev.id)) }),
      ui.spacer(),
      ui.iconButton({ key: "nyx-create-close", icon: "close", variant: "ghost", size: "small", label: close, help: close, onPress: () => api.close() }),
    ]);
  }

  function foot() {
    const usd = api.price();
    const busy = api.state.busy !== "";
    const make = T("studio.generate", {}, "Generate");
    return ui.row({ w: "full", gap: 8, align: "end" }, [
      ui.row({ grow: 1, shrink: true, minW: 0, gap: 2, wrap: true, align: "center" }, choices(8, true)),
      ui.row({ gap: 8, align: "center", shrink: false }, [
        usd === null
          ? null
          : ui.text("{1}", { size: 11, color: "text-weak", tabular: true, noWrap: true, help: T("creator.price", {}, "Estimated price") }, T("studio.price", { usd: prices.money(usd) }, "≈ $" + prices.money(usd))),
        ui.button({ key: "nyx-create-go", text: make, variant: "contrast", size: "small", loading: busy, disabled: busy, help: T("creator.enter", {}, "Enter generates, Shift+Enter starts a new line"), onPress: () => api.submit("generate") }),
      ].filter(Boolean)),
    ]);
  }

  // The field takes Enter as a new line by itself; here it generates, as in every other prompt box.
  function listen(editor) {
    if (listening || !editor || !editor.KeyPressed || typeof editor.KeyPressed.Connect !== "function") return;
    listening = true;
    editor.KeyPressed.Connect((key) => {
      // With Enter handed over the host leaves Shift+Enter to us as well.
      if (key === "Shift+Enter") editor.Insert("\n");
      else if (key === "Enter" || key === "Mod+Enter") api.submit("generate");
      else if (key === "Escape" && deps.mode) deps.mode.leave();
    });
  }

  function hints() {
    return {
      image: T("creator.prompt.image", {}, "Describe your image…"),
      video: T("creator.prompt.video", {}, "Describe your video…"),
      music: T("creator.prompt.music", {}, "Describe your song, or write its lyrics…"),
      speech: T("creator.prompt.speech", {}, "Write what it should say…"),
    };
  }

  function bar() {
    const editor = api.promptEditor();
    listen(editor);
    const refs = api.references();
    return solid({ key: "nyx-create", w: "full" }, ui.col({ w: "full", gap: 8, pad: 10, radius: 14, fill: "surface-1", border: "border-weak" }, [
      head(),
      references(refs),
      ui.row({ w: "full", gap: 10, align: "start" }, [
        addReference(refs),
        ui.box({ grow: 1, shrink: true, minW: 0 }, [
          ui.field({ key: "nyx-create-prompt", w: "full", editor: editor, variant: "bare", multiline: true, minH: 44, maxH: 160, keys: ["Enter", "Mod+Enter", "Shift+Enter"], label: T("studio.prompt", {}, "Prompt"), placeholder: hints()[api.state.kind] }),
        ]),
      ].filter(Boolean)),
      api.state.error ? ui.text("{1}", { size: 11, color: "status-danger", wrap: true, w: "full" }, api.state.error) : null,
      foot(),
    ].filter(Boolean)));
  }

  // Raised layers let through what is behind them, and at full screen that is a picture: the window's own colour goes
  // under, twice, since themes with a wallpaper make that one see-through as well.
  function solid(props, inner) {
    return ui.box(Object.assign({ radius: 14, fill: "bg-base" }, props), [ui.box({ w: "full", radius: 14, fill: "bg-base" }, [inner])]);
  }

  // ---- In OpenCode's composer.

  // An icon while the choice is the model's own, and what was chosen beside it from then on.
  function tool(key, icon, title, said, word, set, onPress) {
    const lead = typeof icon === "string" ? ui.icon(icon, { size: 16, color: set ? "icon-strong" : "icon-base" }) : icon;
    const name = said ? title + ": " + said : title;
    return ui.row({ key: key, h: 26, px: 6, gap: 6, radius: 8, align: "center", shrink: false, hover: "surface-hover", role: "button", label: name, help: name, helpSide: "top", cursor: "pointer", onPress: onPress }, [
      lead,
      word ? ui.text("{1}", { size: 12, weight: set ? "medium" : "regular", color: set ? "text-strong" : "text-weak", tabular: true, noWrap: true }, word) : null,
    ].filter(Boolean));
  }

  function tools() {
    const word = T("panel.title", {}, "Nyx Studio");
    const active = deps.mode.on();
    return ui.box({ key: "nyx-mode", w: 28, h: 28, radius: 8, center: true, shrink: false, fill: active ? "accent-subtle" : undefined, hover: "surface-hover", role: "button", label: word, help: active ? T("creator.back", {}, "Back to the chat") : word, helpSide: "top", cursor: "pointer", onPress: () => deps.mode.toggle() }, [
      ui.icon("models", { size: 16, color: active ? "icon-strong" : "icon-base" }),
    ]);
  }

  const short = (word, most) => (word.length > most ? word.slice(0, most - 1).trim() + "…" : word);
  const isSet = (control) => control.value !== undefined && control.value !== null;

  // `gap` is from the icon to the box's upper edge, less the lines of the prompt. In the dialog the kind is above.
  function choices(gap, dialog) {
    const out = [];
    const auto = T("pickers.auto", {}, "Auto");
    const add = (name, icon, title, said, word, set) => {
      const key = "nyx-tool-" + name;
      out.push(tool(key, icon, title, said, word, set, () => toggle(name, key, dialog ? gap : gap + mode.LINE * (deps.mode.lines() + extraLines()))));
    };
    if (!dialog) add("kind", KIND_ICONS[api.state.kind], kindWord(api.state.kind), "", "", false);
    const name = api.modelInfo().name || "";
    add("model", "brain", T("creator.model", {}, "Model"), name, short(name, 22), false);
    const controls = api.controls();
    if (controls.some((one) => one.key === "voice")) {
      const voice = api.voiceName();
      add("voice", "outline-wave-audio", T("creator.voice", {}, "Voice"), voice || T("creator.voice.choose", {}, "Choose a voice"), short(voice || T("creator.voice.choose", {}, "Choose a voice"), 18), Boolean(voice));
    }
    const at = api.format();
    const finer = controls.filter((one) => one.place === "format");
    if (at.shapes.length > 1 || at.tiers.length > 0 || finer.length > 0) {
      const tier = at.tiers.find((one) => one.id === at.tier);
      const shape = at.shape ? at.shapes.find((one) => one.id === at.shape) : null;
      const words = [at.shape || "", tier ? tier.label : ""].concat(finer.filter(isSet).map((one) => bodies.nice(one, one.value))).filter(Boolean);
      add("format", shape ? shapeMark(shape) : "outline-maximize", T("creator.format", {}, "Format"), words.join(" · ") || auto, words.join(" "), words.length > 0);
    }
    const time = controls.find((one) => one.place === "time");
    if (time) add("time", "clock", T("creator.duration", {}, "Duration"), isSet(time) ? time.value + " s" : auto, isSet(time) ? time.value + " s" : "", isSet(time));
    if (api.takesStyles()) {
      const style = api.styles().items.find((one) => one.active);
      const got = style && style.thumb ? deps.imageFor(style.thumb) : null;
      const lead = got && got.id ? ui.image({ image: got.id, w: 18, h: 18, fit: "cover", radius: 5 }) : "appearance";
      add("style", lead, T("creator.style", {}, "Style"), style ? style.name : T("pickers.style.none", {}, "None"), style ? short(style.name, 16) : "", Boolean(style));
    }
    // One press: there is nothing to choose but yes or no.
    for (const control of controls.filter((one) => one.place === "sound" && one.type === "switch")) {
      const on = isSet(control) ? control.value === true || control.value === "on" : control.on === true;
      out.push(tool("nyx-tool-" + control.key, on ? "waveform" : "outline-wave-audio", control.label, on ? T("creator.on", {}, "On") : T("creator.off", {}, "Off"), on ? T("creator.sound", {}, "Sound") : "", on, () => api.setControl(control.key, !on)));
    }
    const refs = api.references();
    if (refs.supported) {
      const count = refs.items.length;
      add("refs", "cloud-upload", T("creator.refs", {}, "References"), count > 0 ? String(count) : "", count > 0 ? String(count) : "", count > 0);
    }
    const rest = controls.filter((one) => one.place === "more");
    if (rest.length > 0 || canDraft()) {
      const count = rest.filter(isSet).length;
      add("options", "outline-sliders", T("creator.options", {}, "More options"), count > 0 ? String(count) : "", count > 0 ? String(count) : "", count > 0);
    }
    return out;
  }

  function canDraft() {
    const entry = api.entry();
    return Boolean(entry) && entry.hasPoll !== false;
  }

  // Lines of the box that go to the pictures to start from and to an error, above the prompt.
  function extraLines() {
    return (api.references().items.length > 0 ? 2 : 0) + (api.state.error ? 1 : 0);
  }

  // Blank lines like the ones the host's text area holds: the host lays both out, so they stay as tall whatever the font,
  // the screen's scale or the version.
  function ruler(lines) {
    return ui.text("{1}", { size: 14, lineHeight: mode.LINE, w: 28, shrink: false }, Array(lines).fill("\u00a0").join("\n"));
  }

  // The host's own send button, exactly over the one it covers. It keeps room for a text after the icon: `pl` makes up for it.
  function goButton(lines) {
    const busy = api.state.busy !== "";
    const make = T("studio.generate", {}, "Generate");
    return ui.col({ key: "nyx-over-go", pin: { right: 8, top: 41.6 }, w: 28, raise: true }, [
      ruler(lines),
      ui.button({ key: "nyx-over-send", icon: "arrow-up", variant: "submit", w: 28, h: 28, pl: 6, pr: 0, label: make, help: make, helpSide: "top", pressed: busy, onPress: () => !busy && api.submit("generate") }),
    ]);
  }

  // At the end of the row, quiet: what it will cost as it stands.
  function priceTag() {
    const usd = api.price();
    if (usd === null) return [];
    const word = T("studio.price", { usd: prices.money(usd) }, "≈ $" + prices.money(usd));
    return [ui.spacer(), ui.text("{1}", { size: 12, color: "text-weak", tabular: true, noWrap: true, help: T("creator.price", {}, "Estimated price") }, word)];
  }

  // The bare field does not wrap a long line. The default one does, inside a card of its own: its fill is one the eye does
  // not see (none at all brings the host's tint back) and its border is cut off by the box around it. The host takes that
  // fill without having it in its typings: one that refuses it gets the bare field.
  function promptField(props) {
    try {
      return ui.field(Object.assign({ fill: ui.hex("#00000001") }, props));
    } catch (err) {
      return ui.field(Object.assign({ variant: "bare", pad: EDGE }, props));
    }
  }

  // Lies over the host's text area, which only holds blanks: the glass, the border and the toolbar are the host's.
  function over() {
    const editor = api.promptEditor();
    listen(editor);
    const refs = api.references();
    const lines = deps.mode.lines();
    const extra = extraLines();
    // Whole lines only: half of one at the lower edge reads as a fault.
    const tall = Math.floor((mode.LINE * lines + 5) / mode.OURS) * mode.OURS - 1;
    const above = [];
    if (api.state.error) above.push(ui.text("{1}", { size: 12, color: "status-danger", truncate: true, w: "full", help: api.state.error }, api.state.error));
    if (refs.items.length > 0) above.push(references(refs, 38));
    // The prompt goes last, over the blank lines of the others.
    const prompt =
      ui.box({ key: "nyx-over-in", pin: { left: 16, right: 16, top: 24 + mode.LINE * extra }, h: tall, clip: true, raise: true }, [
        ui.box({ pin: { left: -EDGE, right: -EDGE, top: -EDGE } }, [promptField({ key: "nyx-over-prompt", w: "full", editor: editor, multiline: true, minH: tall + 2 * EDGE, maxH: tall + 2 * EDGE, keys: ["Enter", "Mod+Enter", "Shift+Enter", "Escape"], label: T("studio.prompt", {}, "Prompt"), placeholder: hints()[api.state.kind] })]),
      ]);
    const parts = [
      goButton(lines + extra + mode.ROW),
      ui.col({ key: "nyx-over-low", pin: { left: 10, right: 12, top: 27 }, raise: true }, [
        ruler(lines + extra),
        ui.row({ key: "nyx-over-tools", w: "full", h: 26, gap: 2, align: "center" }, choices(27).concat(priceTag())),
      ]),
      prompt,
    ];
    if (above.length > 0) parts.unshift(ui.col({ key: "nyx-over-above", pin: { left: 16, right: 16, top: 22 }, h: mode.LINE * extra, gap: 4, raise: true }, above));
    return ui.box({ key: "nyx-over", w: "full", h: 1, raise: true }, parts);
  }

  function kindBody() {
    const kinds = kindList();
    return ui.col({ w: "full", gap: 2 }, kinds.map(([id, word]) =>
      ui.row({ key: "nyx-pick-kind:" + id, w: "full", h: 32, px: 8, gap: 10, radius: 8, align: "center", fill: api.state.kind === id ? "surface-2" : undefined, hover: "surface-hover", role: "button", label: word, cursor: "pointer", onPress: () => {
        api.selectKind(id);
        try {
          deps.popover.Close();
        } catch (err) {
          // It stays open.
        }
      } }, [ui.icon(KIND_ICONS[id], { size: 16, color: "icon-base" }), ui.text("{1}", { size: 13, color: "text-strong" }, word), ui.spacer(), api.state.kind === id ? ui.icon("check", { size: 14, color: "icon-base" }) : null].filter(Boolean)),
    ));
  }

  // The host places a popover and closes it, but draws no card around it.
  function popover(name) {
    return (view) => {
      if (typeof deps.version === "function") deps.version();
      const parts = [ui.col({ w: "full", maxH: 440, minH: 0, scrollY: name !== "model" && name !== "voice", pad: name === "kind" ? 6 : 12 }, [name === "kind" ? kindBody() : bodies[name](view)])];
      if (name === "options" && canDraft()) {
        // Needed now and then only, away from the bar.
        const draft = T("studio.saveDraft", {}, "Save draft");
        parts.push(ui.divider());
        parts.push(
          ui.row({ w: "full", justify: "end", px: 8, py: 6 }, [
            ui.button({ key: "nyx-create-draft", text: draft, variant: "ghost", size: "small", disabled: api.state.busy !== "", help: T("creator.draft", {}, "Keeps it in the panel without sending it"), onPress: () => api.submit("draft") }),
          ]),
        );
      }
      return solid({ key: "nyx-create-pop-" + name, w: POPOVERS[name], shadow: "floating" }, ui.col({ w: "full", radius: 14, fill: "surface-1", border: "border-weak", clip: true }, parts));
    };
  }

  const memo = (view, key, build) => (view && typeof view.Memo === "function" ? view.Memo(key, studio.version() + "|" + deps.mode.version(), build) : build());

  return {
    tools: (view) => memo(view, "nyx-tools", tools),
    over: (view) => memo(view, "nyx-over", over),
    extraLines: extraLines,
    render: (view) => (view && typeof view.Memo === "function" ? view.Memo("nyx-create", studio.version(), bar) : bar()),
    popovers: Object.keys(POPOVERS).map((name) => ({ id: idOf(name), width: POPOVERS[name], render: popover(name) })),
  };
}

module.exports = { create: create };
