"use strict";

// The bodies of the creation-bar popovers: model, format, style, options and references.
// This file only draws. All state and all actions live in the api object the caller passes in,
// so a popover never keeps state of its own and never needs a Memo or an editor version.
function create(deps) {
  const ui = deps.ui;
  const api = deps.api;
  const t = typeof deps.t === "function" ? deps.t : null;
  const imageFor = typeof deps.imageFor === "function" ? deps.imageFor : () => null;
  const providerLabel = typeof deps.providerLabel === "function" ? deps.providerLabel : (p) => String(p || "");

  // Text with an English fallback, so a missing locale key never shows a raw key.
  function T(key, args, fallback) {
    if (t) {
      try {
        const out = t(key, args, fallback);
        if (typeof out === "string" && out !== "" && out !== key) return out;
      } catch (err) {
        // Fall through to the fallback.
      }
    }
    return fallback !== undefined ? fallback : key;
  }

  function txt(value, props) {
    return ui.text("{1}", props || {}, value);
  }

  function editorText(editor) {
    try {
      return editor && typeof editor.Text === "function" ? String(editor.Text() || "") : "";
    } catch (err) {
      return "";
    }
  }

  function setEditorText(editor, value) {
    try {
      if (editor && typeof editor.SetText === "function") editor.SetText(value);
    } catch (err) {
      // Best effort.
    }
  }

  function quietLine(key, value) {
    return txt(value, { size: 11, color: "text-weaker", wrap: true, w: "full" });
  }

  function heading(value) {
    return txt(value, { size: 11, weight: "semibold", color: "text-weak" });
  }

  // A pressable box: every one carries key, role, label and the pointer cursor.
  function press(props, children) {
    return ui.box(
      Object.assign({ role: "button", cursor: "pointer" }, props),
      children || [],
    );
  }

  // The same with its parts one under the other: a picture and its name.
  function pressCol(props, children) {
    return ui.col(Object.assign({ role: "button", cursor: "pointer" }, props), children);
  }

  function chip(props) {
    const selected = props.selected === true;
    return press(
      {
        key: props.key,
        pad: 6,
        px: 8,
        py: 4,
        radius: 8,
        fill: selected ? "accent-subtle" : "surface-2",
        label: props.label || props.text,
        disabled: props.disabled === true,
        onPress: props.onPress,
      },
      [
        txt(props.text, {
          size: 11,
          weight: selected ? "semibold" : "regular",
          color: selected ? "text-strong" : "text-base",
          noWrap: true,
        }),
      ],
    );
  }

  // A value as people write it: "std" is Standard and "first_frame" is First frame.
  const NAMES = { std: "Standard", pro: "Pro", hd: "HD", m: "Male", f: "Female", png: "PNG", jpg: "JPG", jpeg: "JPEG", webp: "WebP", mp4: "MP4", mov: "MOV", r2v: "References" };
  const LANGUAGE_NAMES = { auto: "Auto", en: "English", es: "Español", pt: "Português", fr: "Français", de: "Deutsch", it: "Italiano", nl: "Nederlands", pl: "Polski", tr: "Türkçe", ru: "Русский", ar: "العربية", hi: "हिन्दी", ja: "日本語", ko: "한국어", zh: "中文", bn: "বাংলা", id: "Indonesia", vi: "Tiếng Việt" };
  function nice(control, value) {
    const word = String(value);
    if (control.key === "language") {
      const [language, region] = word.split("-");
      return (LANGUAGE_NAMES[language] || language) + (region ? " (" + region + ")" : "");
    }
    if (control.place === "time") return word + " s";
    if (NAMES[word]) return NAMES[word];
    return /^[a-z]{3}/.test(word) ? word.charAt(0).toUpperCase() + word.slice(1).replace(/_/g, " ") : word;
  }

  // One answer out of a few: Auto first, and pressing what is chosen takes it back.
  function choices(control, close) {
    const key = "nyx-pick-opt:" + control.key;
    const isAuto = control.value === undefined || control.value === null;
    const set = (value) => {
      api.setControl(control.key, value);
      if (close && api.closePopover) api.closePopover();
    };
    return ui.row({ w: "full", gap: 6, wrap: true, align: "center" }, [autoChip(key, isAuto, () => set(undefined))].concat(
      control.values.map((v) => {
        const on = !isAuto && String(control.value) === v;
        return chip({ key: key + ":v:" + v, text: nice(control, v), selected: on, onPress: () => set(on ? undefined : v) });
      }),
    ));
  }

  // A square preview for a reference or gallery item, or a kind icon while it loads.
  function thumb(path, size, kind) {
    const picture = !kind || kind === "image";
    const got = picture && path ? imageFor(path) : null;
    if (got && got.id) {
      return ui.image({ image: got.id, w: size, h: size, fit: "cover", radius: 8, placeholder: "surface-3" });
    }
    const iconName = picture ? "outline-photo" : kind === "music" || kind === "speech" ? "outline-audio" : "outline-video";
    return ui.box({ w: size, h: size, radius: 8, fill: "surface-3", center: true }, [
      ui.icon(iconName, { size: Math.round(size * 0.4), color: "icon-weak" }),
    ]);
  }

  // ---- model ----
  function modelRow(item, key, chosen) {
    const name = item.name || item.id || "";
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const cells = [
      ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
        txt(name, { size: 12, weight: "semibold", color: "text-strong", truncate: true, w: "full" }),
        item.maker ? txt(item.maker, { size: 11, color: "text-weak", truncate: true, w: "full" }) : null,
      ].filter(Boolean)),
      tags.length > 0
        ? ui.row({ gap: 4, align: "center", shrink: false }, tags.map((tag) =>
            txt(T("pickers.tag." + tag, {}, String(tag)), { size: 10, color: "text-weaker", noWrap: true }),
          ))
        : null,
      chosen ? ui.icon("check", { size: 14, color: "text-strong" }) : null,
    ].filter(Boolean);
    return press(
      {
        key: key,
        w: "full",
        pad: 6,
        radius: 8,
        fill: chosen ? "accent-subtle" : "surface-1",
        label: name,
        onPress: () => api.pickModel(item.provider, item.id),
      },
      [ui.row({ w: "full", gap: 6, align: "center" }, cells)],
    );
  }

  function model(view) {
    const data = api.models() || {};
    const state = api.state || {};
    const groups = Array.isArray(data.groups) ? data.groups : [];
    const recent = Array.isArray(data.recent) ? data.recent : [];
    const isChosen = (item) => item.provider === state.provider && item.id === state.model;
    const query = typeof data.query === "string" ? data.query.trim() : "";
    const out = [];
    const dup = new Set();
    for (const item of recent) {
      if (!item) continue;
      dup.add(item.provider + "/" + item.id);
      out.push(modelRow(item, "nyx-pick-model-recent:" + item.provider + ":" + item.id, isChosen(item)));
    }
    const sections = [];
    if (out.length > 0) {
      sections.push(heading(T("pickers.model.recent", {}, "Recent")));
      sections.push(...out);
    }
    let count = out.length;
    for (const group of groups) {
      if (!group) continue;
      const items = (Array.isArray(group.items) ? group.items : []).filter(Boolean);
      if (items.length === 0) continue;
      const label = group.label || providerLabel(group.provider);
      const rows = [];
      for (const item of items) {
        const id = item.provider + "/" + item.id;
        // A recent row may repeat the same model: the second row gets a suffix so keys stay unique.
        const key = "nyx-pick-model-row:" + item.provider + ":" + item.id + (dup.has(id) ? ":more" : "");
        dup.add(id);
        rows.push(modelRow(item, key, isChosen(item)));
      }
      count += items.length;
      sections.push(heading(label));
      sections.push(...rows);
    }
    const editor = data.editor || null;
    const children = [
      editor
        ? ui.field({
            key: "nyx-pick-model-search",
            w: "full",
            editor: editor,
            placeholder: T("pickers.model.search", {}, "Search models"),
          })
        : null,
    ].filter(Boolean);
    if (count === 0) {
      if (query !== "") {
        const clearCell = editor && typeof editor.SetText === "function"
          ? [
              chip({
                key: "nyx-pick-model-clear",
                text: T("pickers.model.clear", {}, "Clear search"),
                onPress: () => setEditorText(editor, ""),
              }),
            ]
          : [];
        children.push(
          ui.col({ w: "full", gap: 6, pad: 8, align: "center" }, [
            txt(T("pickers.model.noMatch", {}, "No models match your search."), { size: 12, color: "text-weak", wrap: true, w: "full", textAlign: "center" }),
            ...clearCell,
          ]),
        );
      } else {
        children.push(quietLine("nyx-pick-model-empty", T("pickers.model.empty", {}, "No provider is connected yet.")));
      }
    } else {
      children.push(ui.col({ w: "full", maxH: 340, scrollY: true, gap: 2 }, sections));
    }
    if (state.error && typeof state.error === "string") {
      children.push(txt(state.error, { size: 11, color: "status-danger", wrap: true, w: "full" }));
    }
    if (api.addProvider) {
      children.push(ui.button({ key: "nyx-pick-model-provider", text: T("pickers.model.addProvider", {}, "Add a provider"), icon: "plus", variant: "ghost", size: "small", onPress: () => api.addProvider() }));
    }
    return ui.col({ key: "nyx-pick-model", w: "full", gap: 8 }, children.filter(Boolean));
  }

  // ---- voice ----
  function voiceRow(one, chosen) {
    const playing = one.sample ? api.sampleState(one) === "playing" : false;
    const word = playing ? T("panel.action.pause", {}, "Pause") : T("panel.action.play", {}, "Play");
    return press({ key: "nyx-pick-voice:" + one.id, w: "full", px: 8, py: 5, radius: 8, fill: chosen ? "accent-subtle" : undefined, hover: "surface-hover", label: one.name, onPress: () => api.pickVoice(one) }, [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
          txt(one.name, { size: 12, weight: "semibold", color: "text-strong", truncate: true, w: "full" }),
          one.about ? txt(one.about, { size: 11, color: chosen ? "text-base" : "text-weak", truncate: true, w: "full" }) : null,
        ].filter(Boolean)),
        one.sample ? ui.iconButton({ key: "nyx-pick-voice-play:" + one.id, icon: playing ? "pause" : "play", variant: "ghost", size: "small", label: word, help: word, onPress: () => api.playSample(one) }) : null,
        chosen ? ui.icon("check", { size: 14, color: "text-strong" }) : null,
      ].filter(Boolean)),
    ]);
  }

  function voice() {
    const data = api.voices();
    const children = [];
    if (data.editor) children.push(ui.field({ key: "nyx-pick-voice-search", w: "full", editor: data.editor, placeholder: T("pickers.voice.search", {}, "Search voices") }));
    if (data.list.length > 0) {
      children.push(ui.col({ w: "full", maxH: 320, scrollY: true, gap: 2 }, data.list.map((one) => voiceRow(one, one.id === data.chosen))));
    } else if (data.status === "loading") {
      children.push(ui.row({ w: "full", h: 48, justify: "center", align: "center" }, [ui.loader({ size: 16 })]));
    } else {
      children.push(quietLine("nyx-pick-voice-none", data.status === "failed" ? T("pickers.voice.failed", { error: data.error }, "The voices could not be read: " + data.error) : T("pickers.voice.none", {}, "No voices found.")));
    }
    children.push(...(api.controls() || []).filter((one) => one.place === "voice" && one.key !== "voice").map(optionControl));
    return ui.col({ key: "nyx-pick-voice", w: "full", gap: 8 }, children);
  }

  // ---- format ----
  function shapeTile(shape, selected) {
    const id = shape && shape.id !== undefined && shape.id !== null ? String(shape.id) : "";
    const isAuto = id === "";
    const w = shape && typeof shape.w === "number" && shape.w > 0 ? shape.w : 1;
    const h = shape && typeof shape.h === "number" && shape.h > 0 ? shape.h : 1;
    // Fit the real proportion into a 28 x 28 box.
    let rw = 28;
    let rh = 28;
    if (!isAuto) {
      if (w >= h) rh = Math.max(8, Math.round((28 * h) / w));
      else rw = Math.max(8, Math.round((28 * w) / h));
    }
    const name = isAuto ? T("pickers.auto", {}, "Auto") : id;
    return pressCol(
      {
        key: "nyx-pick-shape:" + (isAuto ? "auto" : id),
        w: 57,
        py: 6,
        px: 4,
        align: "center",
        radius: 10,
        gap: 4,
        fill: selected ? "accent-subtle" : "surface-1",
        border: "border-weak",
        label: name,
        onPress: () => api.pickShape(isAuto ? "" : id),
      },
      [
        ui.box({ w: 28, h: 28, center: true }, [
          ui.box({
            w: rw,
            h: rh,
            radius: 3,
            border: "border-base",
            fill: selected ? "accent" : "surface-2",
          }),
        ]),
        ui.text("{1}", {
          size: 10,
          weight: selected ? "semibold" : "regular",
          color: selected ? "text-strong" : "text-weak",
          truncate: true,
          maxLines: 1,
          textAlign: "center",
          w: "full",
        }, name),
      ],
    );
  }

  function format(view) {
    const data = api.format() || {};
    const shapes = (Array.isArray(data.shapes) ? data.shapes : []).filter((s) => s && String(s.id === undefined || s.id === null ? "" : s.id) !== "");
    const tiers = (Array.isArray(data.tiers) ? data.tiers : []).filter(Boolean);
    const shape = data.shape === undefined || data.shape === null ? "" : String(data.shape);
    const tier = data.tier === undefined || data.tier === null ? "" : String(data.tier);
    const children = [];
    // How good and how thought out it is goes with how large it is.
    const extra = (api.controls() || []).filter((one) => one && one.place === "format");
    if (shapes.length === 0 && tiers.length === 0 && extra.length === 0) {
      children.push(quietLine("nyx-pick-format-empty", T("pickers.format.empty", {}, "This model has no format options.")));
      return ui.col({ key: "nyx-pick-format", w: "full", gap: 8 }, children);
    }
    if (shapes.length > 0) {
      // The Auto tile is always first and takes the place of "no shape chosen".
      const tiles = [shapeTile(null, shape === "")].concat(
        shapes.map((s) => shapeTile(s, shape !== "" && String(s.id) === shape)),
      );
      children.push(heading(T("pickers.format.shape", {}, "Shape")));
      children.push(ui.row({ w: "full", wrap: true, gap: 6 }, tiles));
    }
    if (tiers.length > 0) {
      children.push(heading(T("pickers.format.tier", {}, "Resolution")));
      children.push(
        ui.row({ w: "full", wrap: true, gap: 6, align: "center" }, [
          chip({
            key: "nyx-pick-tier:auto",
            text: T("pickers.auto", {}, "Auto"),
            selected: tier === "",
            onPress: () => api.pickTier(""),
          }),
        ].concat(
          tiers.map((one) => {
            const id = String(one.id);
            return chip({
              key: "nyx-pick-tier:" + id,
              text: one.label || id,
              selected: tier === id,
              onPress: () => api.pickTier(id),
            });
          }),
        )),
      );
    }
    for (const control of extra) {
      children.push(heading(control.label));
      children.push(choices(control));
    }
    return ui.col({ key: "nyx-pick-format", w: "full", gap: 10 }, children);
  }

  // ---- style ----
  function styleTile(key, name, active, thumbPath, onPress) {
    const got = thumbPath ? imageFor(thumbPath) : null;
    return pressCol(
      {
        key: key,
        w: 90,
        gap: 4,
        shrink: false,
        label: name,
        help: name,
        onPress: onPress,
      },
      [
        ui.box({ w: 90, h: 90, radius: 12, pad: 3, fill: active ? "accent" : "surface-2", clip: true, center: true }, [
          got && got.id
            ? ui.image({ image: got.id, w: 84, h: 84, fit: "cover", radius: 9, placeholder: "surface-2" })
            : ui.box({ w: 84, h: 84, radius: 9, fill: "surface-2", center: true }, [
                ui.icon("appearance", { size: 22, color: "icon-weak" }),
              ]),
        ]),
        ui.text("{1}", {
          size: 11,
          weight: active ? "semibold" : "regular",
          color: active ? "text-strong" : "text-weak",
          truncate: true,
          w: "full",
          textAlign: "center",
        }, name),
      ],
    );
  }

  function style(view) {
    const data = api.styles() || {};
    const items = (Array.isArray(data.items) ? data.items : []).filter(Boolean);
    const white = data.none !== false; // true when no style is chosen
    const max = typeof data.max === "number" && data.max > 0 ? data.max : 1000;
    const step = max <= 100 ? 1 : 10;
    const weight = typeof data.weight === "number" ? data.weight : Math.round(max / 4);
    const children = [];
    const tiles = [
      styleTile("nyx-pick-style:none", T("pickers.style.none", {}, "None"), white, "", () => api.pickStyle("")),
    ].concat(
      items.map((item) =>
        styleTile("nyx-pick-style:" + item.key, item.name || item.key, item.active === true, item.thumb, () => api.pickStyle(item.key)),
      ),
    );
    children.push(ui.row({ w: "full", wrap: true, gap: 8 }, tiles));
    if (items.length === 0) {
      children.push(quietLine("nyx-pick-style-empty", T("pickers.style.empty", {}, "No saved styles yet.")));
    }
    if (data.warning) {
      children.push(
        ui.row({ w: "full", pad: 8, gap: 6, radius: 8, fill: "status-warning-bg", align: "center" }, [
          ui.icon("outline-hexagonal-warning", { size: 16, color: "status-warning" }),
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            txt(data.warning, { size: 11, color: "text-strong", wrap: true, w: "full" }),
          ]),
        ]),
      );
    }
    if (!white) {
      children.push(
        ui.col({ w: "full", gap: 4 }, [
          txt(T("pickers.style.strength", {}, "Style strength"), { size: 11, color: "text-weak" }),
          ui.slider({
            key: "nyx-pick-style-weight",
            w: "full",
            min: 0,
            max: max,
            step: step,
            value: weight,
            showValue: true,
            onChange: (ev) => {
              const next = ev && typeof ev.numberValue === "number" ? ev.numberValue : weight;
              api.setWeight(next);
            },
          }),
        ]),
      );
    }
    children.push(
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.button({
          key: "nyx-pick-style-random",
          text: T("styles.randomButton", {}, "Random"),
          variant: "neutral",
          size: "small",
          onPress: () => api.randomStyle(),
        }),
        ui.button({
          key: "nyx-pick-style-add",
          text: T("styles.add", {}, "Add code"),
          icon: "plus",
          variant: "ghost",
          size: "small",
          onPress: () => api.toggleAdd(),
        }),
      ]),
    );
    if (data.adding) {
      const form = [
        txt(T("pickers.style.addTitle", {}, "Add a style"), { size: 11, weight: "semibold", color: "text-weak" }),
        data.nameEditor
          ? ui.field({
              key: "nyx-pick-style-name",
              w: "full",
              editor: data.nameEditor,
              placeholder: T("studio.sref.name", {}, "Style name"),
            })
          : null,
        data.codeEditor
          ? ui.field({
              key: "nyx-pick-style-code",
              w: "full",
              editor: data.codeEditor,
              placeholder: T("styles.codePlaceholder", {}, "--sref code, such as 1234567"),
              onSubmit: () => api.saveStyle(),
            })
          : null,
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.select({
              key: "nyx-pick-style-sv",
              w: "full",
              value: typeof data.sv === "string" ? data.sv : "",
              options: [
                { value: "", label: T("studio.sref.svAuto", {}, "Automatic version") },
                { value: "4", label: "--sv 4" },
                { value: "6", label: "--sv 6" },
              ],
              onChange: (ev) => api.setSv(ev && typeof ev.value === "string" ? ev.value : ""),
            }),
          ]),
          ui.button({
            key: "nyx-pick-style-save",
            text: T("styles.save", {}, "Save"),
            variant: "contrast",
            size: "small",
            onPress: () => api.saveStyle(),
          }),
        ]),
        data.error
          ? txt(String(data.error), { size: 11, color: "status-danger", wrap: true, w: "full" })
          : null,
      ].filter(Boolean);
      children.push(ui.col({ w: "full", gap: 6, pad: 8, radius: 10, fill: "surface-2" }, form));
    }
    return ui.col({ key: "nyx-pick-style", w: "full", gap: 8 }, children.filter(Boolean));
  }

  // ---- options ----
  // Untouched, a control says Auto quietly; the button comes with something to undo.
  function back(key, isAuto, onPress) {
    if (!isAuto) return autoChip(key, false, onPress);
    return ui.box({ w: 40, shrink: false, center: true }, [txt(T("pickers.auto", {}, "Auto"), { size: 11, color: "text-weaker" })]);
  }

  function autoChip(key, isAuto, onPress) {
    return chip({
      key: key + ":auto",
      text: T("pickers.auto", {}, "Auto"),
      selected: isAuto === true,
      onPress: onPress,
    });
  }

  function optionRow(control, right) {
    const label = control.label || T("option." + control.key, {}, control.key);
    return ui.row({ key: "nyx-pick-opt-row:" + control.key, w: "full", gap: 8, align: "center" }, [
      ui.box({ w: 104, shrink: false }, [
        txt(label, { size: 12, color: "text-base", truncate: true, help: control.hint ? label + ": " + control.hint : undefined }),
      ]),
      ui.box({ grow: 1, shrink: true, minW: 0 }, right),
    ]);
  }

  function optionControl(control) {
    const key = control.key;
    const value = control.value;
    const isAuto = value === undefined || value === null;
    if (control.type === "switch") {
      const checked = isAuto ? control.on === true : value === true;
      return optionRow(control, [
        ui.row({ w: "full", h: 24, gap: 8, align: "center" }, [
          ui.switch({
            key: "nyx-pick-opt:" + key,
            label: control.label || key,
            checked: checked,
            onChange: (ev) => {
              const next = ev && typeof ev.checked === "boolean" ? ev.checked : !checked;
              api.setControl(key, next);
            },
          }),
          isAuto || checked === (control.on === true) ? null : autoChip("nyx-pick-opt:" + key, false, () => api.setControl(key, undefined)),
        ].filter(Boolean)),
      ]);
    }
    if (control.type === "choice") {
      const values = Array.isArray(control.values) ? control.values.map((v) => String(v)) : [];
      if (values.length === 0) {
        return optionRow(control, [quietLine("nyx-pick-opt-empty:" + key, T("pickers.options.noValues", {}, "No choices"))]);
      }
      if (values.length <= 5) {
        return optionRow(control, [choices(Object.assign({}, control, { values: values }))]);
      }
      const options = [{ value: "", label: T("pickers.auto", {}, "Auto") }].concat(
        values.map((v) => ({ value: v, label: nice(control, v) })),
      );
      return optionRow(control, [
        ui.select({
          key: "nyx-pick-opt:" + key,
          w: "full",
          value: isAuto ? "" : String(value),
          options: options,
          onChange: (ev) => {
            const next = ev && ev.value !== undefined && ev.value !== null ? String(ev.value) : "";
            api.setControl(key, next === "" ? undefined : next);
          },
        }),
      ]);
    }
    const hasRange =
      typeof control.min === "number" &&
      typeof control.max === "number" &&
      control.max > control.min &&
      control.max - control.min <= 5000;
    if (control.type === "number" && hasRange) {
      const min = control.min;
      const max = control.max;
      const step = typeof control.step === "number" && control.step > 0 ? control.step : 1;
      const num = typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
      return optionRow(control, [
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.slider({
              key: "nyx-pick-opt:" + key,
              w: "full",
              min: min,
              max: max,
              step: step,
              value: num,
              showValue: !isAuto,
              onChange: (ev) => {
                const next = ev && typeof ev.numberValue === "number" ? ev.numberValue : num;
                api.setControl(key, next);
              },
            }),
          ]),
          back("nyx-pick-opt:" + key, isAuto, () => api.setControl(key, undefined)),
        ]),
      ]);
    }
    // Numbers without a usable range and all text controls use a field.
    const editor = control.editor || null;
    const commit = () => {
      const raw = editorText(editor).trim();
      api.setControl(key, raw === "" ? undefined : raw);
    };
    return optionRow(control, [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.box(control.numeric ? { w: 120, shrink: false } : { grow: 1, shrink: true, minW: 0 }, [
          editor
            ? ui.field({
                key: "nyx-pick-opt:" + key,
                w: "full",
                size: "small",
                editor: editor,
                onSubmit: commit,
              })
            : quietLine("nyx-pick-opt-noeditor:" + key, control.hint ? String(control.hint) : ""),
        ]),
        isAuto && editorText(editor).trim() === ""
          ? null
          : autoChip("nyx-pick-opt:" + key, false, () => {
              setEditorText(editor, "");
              api.setControl(key, undefined);
            }),
      ].filter(Boolean)),
    ]);
  }

  // What is asked most often comes first; a model with a long list shows those and what has been set.
  const FIRST = ["instrumental", "mode", "speed", "version", "output_format", "background", "negative_prompt", "style", "title", "vocal_gender", "stylize", "motion", "task", "task_type", "draft"];
  const FEW = 6;

  function options(view) {
    const list = (api.controls() || []).filter((one) => one && typeof one.key === "string" && one.key !== "" && (one.place || "more") === "more");
    if (list.length === 0) {
      return ui.col({ key: "nyx-pick-options", w: "full", gap: 8 }, [quietLine("nyx-pick-options-empty", T("pickers.options.empty", {}, "This model has no extra options."))]);
    }
    // Where there are saved styles the word for one is the rare way.
    const rank = (one) => (FIRST.includes(one.key) && !(one.key === "style" && api.takesStyles && api.takesStyles()) ? FIRST.indexOf(one.key) : FIRST.length);
    const sorted = list.map((one, i) => ({ one: one, i: i })).sort((a, b) => rank(a.one) - rank(b.one) || a.i - b.i).map((entry) => entry.one);
    const all = (api.state && api.state.allOptions === true) || list.length <= FEW + 1;
    const shown = all ? sorted : sorted.filter((one, i) => i < FEW || (one.value !== undefined && one.value !== null));
    const children = shown.map(optionControl);
    if (list.length > FEW + 1 && api.toggleOptions) {
      const word = all ? T("pickers.options.less", {}, "Show fewer") : T("pickers.options.more", { count: list.length - shown.length }, "Show " + (list.length - shown.length) + " more");
      children.push(ui.row({ w: "full" }, [chip({ key: "nyx-pick-options-all", text: word, onPress: () => api.toggleOptions() })]));
    }
    return ui.col({ key: "nyx-pick-options", w: "full", gap: 10 }, children);
  }

  // ---- time ----
  function time(view) {
    const control = (api.controls() || []).find((one) => one && one.place === "time");
    if (!control) return ui.col({ key: "nyx-pick-time", w: "full" }, [quietLine("nyx-pick-time-empty", T("pickers.options.empty", {}, "This model has no extra options."))]);
    if (control.type === "choice") return ui.col({ key: "nyx-pick-time", w: "full" }, [choices(control, true)]);
    const isAuto = control.value === undefined || control.value === null;
    const start = Number(isAuto ? control.default || control.min : control.value);
    return ui.row({ key: "nyx-pick-time", w: "full", gap: 10, align: "center" }, [
      autoChip("nyx-pick-opt:" + control.key, isAuto, () => api.setControl(control.key, undefined)),
      ui.box({ grow: 1, shrink: true, minW: 0 }, [
        ui.slider({ key: "nyx-pick-opt:" + control.key, w: "full", min: control.min, max: control.max, step: 1, value: start, onChange: (ev) => api.setControl(control.key, ev && typeof ev.numberValue === "number" ? ev.numberValue : start) }),
      ]),
      isAuto ? null : txt(start + " s", { size: 12, weight: "medium", color: "text-strong", tabular: true, noWrap: true }),
    ].filter(Boolean));
  }

  // ---- refs ----
  function shortUrl(url) {
    const clean = String(url || "").split(/[?#]/)[0];
    const tail = clean.split("/").pop() || clean;
    return tail.length > 28 ? tail.slice(0, 25) + "…" : tail;
  }

  function refs(view) {
    const data = api.references() || {};
    const items = (Array.isArray(data.items) ? data.items : []).filter(Boolean);
    const roles = (Array.isArray(data.roles) ? data.roles : []).filter(Boolean);
    const gallery = (Array.isArray(data.gallery) ? data.gallery : []).filter(Boolean);
    const full = data.full === true;
    const max = typeof data.max === "number" ? data.max : null;
    const urlEditor = data.urlEditor || null;
    const children = [];

    const countWord =
      max !== null
        ? T("pickers.refs.count", { count: items.length, max: max }, "References · " + items.length + "/" + max)
        : T("pickers.refs.title", {}, "References");
    children.push(heading(countWord));
    if (full) {
      children.push(
        txt(
          T("pickers.refs.full", { max: max === null ? "" : max }, max === null ? "Reference limit reached." : "Reference limit reached (" + max + ")."),
          { size: 11, color: "status-warning", wrap: true, w: "full" },
        ),
      );
    }

    if (items.length === 0) {
      children.push(quietLine("nyx-pick-refs-empty", T("pickers.refs.empty", {}, "No references yet.")));
    } else {
      const cards = items.map((item, index) => {
        const cells = [
          ui.row({ w: "full", gap: 4, align: "center" }, [
            thumb(item.path, 72, item.kind),
            ui.spacer(),
            ui.iconButton({
              key: "nyx-pick-ref-remove:" + index,
              icon: "outline-trash",
              variant: "ghost",
              size: "small",
              label: T("studio.refs.remove", {}, "Remove"),
              help: T("studio.refs.remove", {}, "Remove"),
              onPress: () => api.removeRef(index),
            }),
          ]),
          txt(item.label || shortUrl(item.url), { size: 10, color: "text-weak", truncate: true, w: "full" }),
        ];
        if (roles.length > 1) {
          cells.push(
            ui.select({
              key: "nyx-pick-ref-role:" + index,
              w: "full",
              value: item.role,
              options: roles.map((r) => ({ value: r.value, label: r.label || r.value })),
              onChange: (ev) => {
                const next = ev && typeof ev.value === "string" ? ev.value : item.role;
                api.setRole(index, next);
              },
            }),
          );
        }
        return ui.col(
          { key: "nyx-pick-ref:" + index, w: 116, shrink: false, pad: 6, radius: 10, fill: "surface-2", gap: 4 },
          cells,
        );
      });
      children.push(ui.row({ w: "full", wrap: true, gap: 8 }, cards));
    }

    children.push(heading(T("pickers.refs.gallery", {}, "From your gallery")));
    if (gallery.length === 0) {
      children.push(quietLine("nyx-pick-refs-gallery-empty", T("pickers.refs.galleryEmpty", {}, "Your gallery is empty.")));
    } else {
      children.push(
        ui.col({ key: "nyx-pick-refs-gallery", w: "full", maxH: 260, scrollY: true, gap: 4 }, [
          ui.row({ w: "full", wrap: true, gap: 6 }, gallery.map((item, index) => {
            const name = item.label || shortUrl(item.url);
            return press(
              {
                key: "nyx-pick-ref-gallery:" + index,
                w: 72,
                h: 72,
                radius: 8,
                clip: true,
                pad: 0,
                label: name,
                help: name,
                disabled: full,
                onPress: () => {
                  if (!full) api.addRef(item.url);
                },
              },
              [thumb(item.path, 72, item.kind)],
            );
          })),
        ]),
      );
    }

    if (data.canPick) {
      children.push(ui.button({ key: "nyx-pick-ref-file", text: T("pickers.refs.file", {}, "Choose a file"), icon: "folder", variant: "neutral", size: "small", disabled: full, onPress: () => api.pickFiles() }));
    }
    if (urlEditor) {
      const add = () => {
        if (full) return;
        const raw = editorText(urlEditor).trim();
        if (!raw) return;
        setEditorText(urlEditor, "");
        api.addRef(raw);
      };
      children.push(
        ui.row({ key: "nyx-pick-refs-url-row", w: "full", gap: 6, align: "center" }, [
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.field({
              key: "nyx-pick-ref-url",
              w: "full",
              size: "small",
              editor: urlEditor,
              placeholder: T("studio.refs.urlPlaceholder", {}, "https://… public media URL"),
              onSubmit: add,
            }),
          ]),
          ui.button({
            key: "nyx-pick-ref-add",
            text: T("pickers.refs.add", {}, "Add"),
            variant: "neutral",
            size: "small",
            disabled: full,
            onPress: add,
          }),
        ]),
      );
    }
    return ui.col({ key: "nyx-pick-refs", w: "full", gap: 8 }, children.filter(Boolean));
  }

  return { model: model, voice: voice, format: format, style: style, time: time, options: options, refs: refs, nice: nice };
}

module.exports = { create: create };
