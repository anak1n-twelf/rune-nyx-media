"use strict";

// Native Rune Studio Composer for nyx-media:
// - Shows ALL catalog models (both async polled models and synchronous models like CometAPI gpt-image / OpenAI).
// - Splits controls cleanly into Primary (always visible) and collapsible Advanced (N) so the dialog never overflows.
// - Bounded scroll region keeps the Header and Footer (Cancel / Save draft / Generate) always visible.
// - Supports Midjourney SREF library (with V8.1/V8.2 --sv warning) and multimodal reference slots.

const catalog = require("./catalog");
const presets = require("./presets");
const contracts = require("./contracts");
const sref = require("./sref");
const defaultsMod = require("./defaults");

const KINDS = ["image", "video", "music"];

const PRIMARY_CONTROLS = new Set([
  "aspect_ratio",
  "size",
  "resolution",
  "duration",
  "seconds",
  "version",
  "quality",
  "speed",
  "mode",
  "generate_audio",
  "audio",
  "sound",
  "custom_mode",
  "instrumental",
  "style",
  "title",
  "output_format",
  "background",
  "task",
  "generation_type",
  "omni_reference_task_type",
]);

const MJ_ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"];

function editorText(editor) {
  try {
    return editor && typeof editor.Text === "function" ? String(editor.Text() || "") : "";
  } catch (err) {
    return "";
  }
}

function setEditorText(editor, text) {
  try {
    if (editor && typeof editor.SetText === "function") {
      editor.SetText(typeof text === "string" ? text : "");
    }
  } catch (err) {
    // Best effort.
  }
}

function shortUrl(url) {
  const clean = String(url || "").split(/[?#]/)[0];
  const tail = clean.split("/").pop() || clean;
  return tail.length > 36 ? tail.slice(0, 33) + "…" : tail;
}

function modelsFor(kind, provider) {
  const filter = { kind: kind };
  if (provider) filter.provider = provider;
  return catalog.listCatalog(filter).filter(Boolean);
}

function providersFor(kind) {
  const seen = new Set();
  const out = [];
  for (const entry of modelsFor(kind)) {
    if (!seen.has(entry.provider)) {
      seen.add(entry.provider);
      out.push(entry.provider);
    }
  }
  return out;
}

function primaryModelId(entry) {
  if (!entry) return "";
  if (Array.isArray(entry.examples) && entry.examples.length > 0) return entry.examples[0];
  return typeof entry.model === "string" ? entry.model : "";
}

function modelOptionsFor(kind, provider) {
  const seen = new Set();
  const out = [];
  for (const entry of modelsFor(kind, provider)) {
    const ids = Array.isArray(entry.examples) && entry.examples.length > 0 ? entry.examples : [primaryModelId(entry)];
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      // Skip duplicate alias gemini-nano-banana-3 on reAPI (already represented by nano-banana-3).
      if (entry.provider === "reapi" && id === "gemini-nano-banana-3") continue;
      if (entry.provider === "cometapi" && id === "nano-banana-3") continue;
      seen.add(id);
      out.push({
        value: id,
        label: id + (entry.hasPoll === false ? " (instant)" : ""),
      });
    }
  }
  return out;
}

function create(deps) {
  const ui = deps.ui;
  const T = (key, args, fallback) => {
    if (typeof deps.t === "function") {
      try {
        const out = deps.t(key, args, fallback);
        if (typeof out === "string" && out !== "" && out !== key) return out;
      } catch (err) {
        // Fallback below.
      }
    }
    return fallback !== undefined ? fallback : key;
  };
  const refresh = () => {
    if (typeof deps.refresh === "function") deps.refresh();
  };
  const makeEditor = (text) => {
    if (typeof deps.createEditor === "function") {
      try {
        return deps.createEditor(text || "");
      } catch (err) {
        return null;
      }
    }
    return null;
  };

  const state = {
    open: false,
    kind: "image",
    provider: "",
    model: "",
    preset: "",
    draftValues: {},
    refs: [],
    galleryPick: "",
    error: "",
    advancedOpen: false,
    srefEditorOpen: false,
    srefSv: "",
    srefError: "",
    // "draft" or "generate" while that button's request is being checked.
    busy: "",
  };

  let promptEditor = null;
  let urlEditor = null;
  let srefNameEditor = null;
  let srefCodeEditor = null;
  const controlEditors = new Map();

  function ensureBaseEditors() {
    if (!promptEditor) promptEditor = makeEditor("");
    if (!urlEditor) urlEditor = makeEditor("");
    if (!srefNameEditor) srefNameEditor = makeEditor("");
    if (!srefCodeEditor) srefCodeEditor = makeEditor("");
  }

  function controlEditorFor(key, initial) {
    if (!controlEditors.has(key)) {
      controlEditors.set(key, makeEditor(initial != null ? String(initial) : ""));
    }
    return controlEditors.get(key);
  }

  function clearControlEditors() {
    controlEditors.clear();
  }

  function currentEntry() {
    if (!state.provider || !state.model) return null;
    return catalog.catalogEntry({ provider: state.provider, kind: state.kind, model: state.model });
  }

  function loadStyleRefs() {
    try {
      const raw = deps.styleRefsStore && typeof deps.styleRefsStore.get === "function" ? deps.styleRefsStore.get() : [];
      return sref.normalizeLibrary(raw);
    } catch (err) {
      return [];
    }
  }

  function saveStyleRefs(list) {
    if (deps.styleRefsStore && typeof deps.styleRefsStore.set === "function") {
      deps.styleRefsStore.set(JSON.stringify(list));
    }
  }

  function readDefaults() {
    try {
      const raw = deps.defaultsStore && typeof deps.defaultsStore.get === "function" ? deps.defaultsStore.get() : null;
      return defaultsMod.normalize(raw);
    } catch (err) {
      return defaultsMod.EMPTY_DEFAULTS;
    }
  }

  function selectKind(kind) {
    const nextKind = KINDS.includes(kind) ? kind : "image";
    state.kind = nextKind;
    const defs = readDefaults();
    const resolved = defaultsMod.resolveGlobal(defs, nextKind);
    const provs = providersFor(nextKind);
    state.provider = resolved && provs.includes(resolved.provider) ? resolved.provider : (provs[0] || "");
    const list = state.provider ? modelsFor(nextKind, state.provider) : [];
    state.model =
      resolved && resolved.provider === state.provider && resolved.model
        ? resolved.model
        : defaultsMod.resolveForProvider(defs, state.provider, nextKind) || primaryModelId(list[0]);
    state.preset = "";
    state.draftValues = {};
    state.refs = [];
    state.error = "";
    state.advancedOpen = false;
    clearControlEditors();
    refresh();
  }

  function selectProvider(provider) {
    state.provider = provider;
    const defs = readDefaults();
    const list = modelsFor(state.kind, provider);
    state.model = defaultsMod.resolveForProvider(defs, provider, state.kind) || primaryModelId(list[0]);
    state.preset = "";
    state.draftValues = {};
    state.refs = [];
    state.error = "";
    state.advancedOpen = false;
    clearControlEditors();
    refresh();
  }

  function selectModel(model) {
    state.model = model;
    state.preset = "";
    state.draftValues = {};
    state.refs = [];
    state.error = "";
    state.advancedOpen = false;
    clearControlEditors();
    refresh();
  }

  function open(opts) {
    const cfg = opts && typeof opts === "object" ? opts : {};
    ensureBaseEditors();
    visit += 1;
    state.open = true;
    state.kind = KINDS.includes(cfg.kind) ? cfg.kind : "image";
    const defs = readDefaults();
    const globalDef = defaultsMod.resolveGlobal(defs, state.kind);
    const provs = providersFor(state.kind);
    if (cfg.provider && provs.includes(cfg.provider)) {
      state.provider = cfg.provider;
    } else if (globalDef && provs.includes(globalDef.provider)) {
      state.provider = globalDef.provider;
    } else {
      state.provider = provs[0] || "";
    }
    const list = state.provider ? modelsFor(state.kind, state.provider) : [];
    if (typeof cfg.model === "string" && cfg.model) {
      state.model = cfg.model;
    } else if (!cfg.provider && globalDef && globalDef.provider === state.provider && globalDef.model) {
      state.model = globalDef.model;
    } else {
      state.model = defaultsMod.resolveForProvider(defs, state.provider, state.kind) || primaryModelId(list[0]);
    }
    state.preset = typeof cfg.preset === "string" ? cfg.preset : "";
    state.draftValues = {};
    state.refs = Array.isArray(cfg.refs)
      ? cfg.refs.map((r) => ({ url: String(r.url || ""), role: String(r.role || "reference") })).filter((r) => r.url)
      : [];
    state.galleryPick = "";
    state.error = "";
    state.advancedOpen = false;
    state.srefEditorOpen = false;
    state.srefSv = "";
    state.srefError = "";
    clearControlEditors();
    setEditorText(promptEditor, typeof cfg.prompt === "string" ? cfg.prompt : "");
    setEditorText(urlEditor, "");
    refresh();
  }

  function close() {
    state.open = false;
    state.error = "";
    if (typeof deps.close === "function") deps.close();
    refresh();
  }

  function readDraftValues(entry) {
    const out = Object.assign({}, state.draftValues);
    for (const ctl of contracts.controlsFor(entry)) {
      const isMjAspect = entry && entry.family === "midjourney" && ctl.key === "aspect_ratio";
      if (!isMjAspect && (ctl.uiKind === "number" || ctl.uiKind === "text")) {
        const ed = controlEditors.get(ctl.key);
        if (ed) {
          const raw = editorText(ed).trim();
          if (raw === "") {
            delete out[ctl.key];
          } else {
            out[ctl.key] = raw;
          }
        }
      }
    }
    return out;
  }

  // The chosen shape under the user's own controls: a size picked by hand wins over the preset's.
  function withPreset(options, prompt) {
    if (state.kind !== "image" || !state.preset || state.preset === "custom") {
      return options;
    }
    const shaped = presets.applyPreset(state.preset, state.provider, state.model, options, prompt);
    for (const key of presets.DIMENSION_KEYS) {
      if (options[key] !== undefined) shaped[key] = options[key];
    }
    return shaped;
  }

  // Counts the times the dialog was opened, so an answer that comes late never closes a later one.
  let visit = 0;

  function failed(err) {
    state.error = err && err.message ? err.message : String(err);
    refresh();
    return false;
  }

  // Hands the request over and closes. While the handler is still checking it (a promise) the dialog stays open and
  // takes no second press; when it refuses, the error shows here and what was written is kept.
  function submit(mode) {
    if (state.busy) return false;
    const entry = currentEntry();
    if (!entry) {
      state.error = T("studio.noModel", {}, "Select an available model first.");
      refresh();
      return false;
    }
    const prompt = editorText(promptEditor).trim();
    if (prompt === "") {
      state.error = T("edit.invalidPrompt", {}, "Write a prompt first. Nothing was sent.");
      refresh();
      return false;
    }
    try {
      const options = withPreset(contracts.buildOptions(entry, readDraftValues(entry), state.refs), prompt);
      state.error = "";
      const payload = {
        provider: state.provider,
        kind: state.kind,
        model: state.model,
        prompt: prompt,
        options: options,
        preset: state.kind === "image" ? state.preset : "",
        hasPoll: entry.hasPoll !== false,
      };
      const handler =
        mode === "generate" && typeof deps.generateNow === "function"
          ? deps.generateNow
          : deps.createDraft;
      const result = typeof handler === "function" ? handler(payload) : undefined;
      if (result === false) return false;
      if (result && typeof result.then === "function") {
        const mine = visit;
        state.busy = mode;
        refresh();
        return result.then(
          () => {
            state.busy = "";
            if (state.open && visit === mine) close();
            else refresh();
            return true;
          },
          (err) => {
            state.busy = "";
            return failed(err);
          },
        );
      }
      close();
      return true;
    } catch (err) {
      return failed(err);
    }
  }
  function renderSrefSection(entry) {
    if (!entry || entry.family !== "midjourney") return null;
    const rows = loadStyleRefs();
    const prompt = editorText(promptEditor);
    const currentKey = sref.keyForRows(rows, prompt);
    const selectOpts = [{ value: "", label: T("studio.sref.none", {}, "None") }];
    for (const row of rows) {
      selectOpts.push({
        value: row.id,
        label: row.name + " (--sref " + row.code + (row.sv ? " --sv " + row.sv : "") + ")",
      });
    }
    if (currentKey === "__manual") {
      selectOpts.push({ value: "__manual", label: T("studio.sref.manual", {}, "Manual in prompt") });
    }
    const warning = sref.styleVersionWarning(entry, prompt, state.draftValues);
    const body = [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.box({ grow: 1, shrink: true, minW: 0 }, [
          ui.select({
            key: "studio-sref-select",
            value: currentKey,
            options: selectOpts,
            onChange: (ev) => {
              const chosen = ev && typeof ev.value === "string" ? ev.value : "";
              if (chosen === "__manual") return;
              if (chosen === "") {
                setEditorText(promptEditor, sref.withCode(editorText(promptEditor), "", ""));
                refresh();
                return;
              }
              const row = rows.find((r) => r.id === chosen);
              if (row) {
                setEditorText(promptEditor, sref.withCode(editorText(promptEditor), row.code, row.sv || ""));
                refresh();
              }
            },
          }),
        ]),
        ui.iconButton({
          key: "studio-sref-toggle",
          icon: "plus",
          variant: "ghost",
          size: "small",
          label: T("studio.sref.add", {}, "Add SREF"),
          onPress: () => {
            state.srefEditorOpen = !state.srefEditorOpen;
            state.srefError = "";
            refresh();
          },
        }),
      ]),
    ];
    if (warning) {
      body.push(
        ui.row({ w: "full", pad: 8, gap: 8, radius: 8, fill: "status-warning-bg", align: "center" }, [
          ui.icon("outline-hexagonal-warning", { size: 16, color: "status-warning" }),
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.text("{1}", { size: 11, color: "text-strong", wrap: true, w: "full" }, warning),
          ]),
        ]),
      );
    }
    if (state.srefEditorOpen) {
      const editorChildren = [
        ui.field({ key: "studio-sref-name", editor: srefNameEditor, placeholder: T("studio.sref.name", {}, "Style name") }),
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.field({ key: "studio-sref-code", editor: srefCodeEditor, placeholder: T("studio.sref.code", {}, "SREF code") }),
          ]),
          ui.select({
            key: "studio-sref-sv",
            value: state.srefSv,
            options: [
              { value: "", label: "SV Auto" },
              { value: "4", label: "--sv 4" },
              { value: "6", label: "--sv 6" },
            ],
            onChange: (ev) => {
              state.srefSv = ev && typeof ev.value === "string" ? ev.value : "";
              refresh();
            },
          }),
        ]),
      ];
      if (state.srefError) {
        editorChildren.push(ui.text("{1}", { size: 11, color: "status-danger", wrap: true }, state.srefError));
      }
      const actionButtons = [];
      if (currentKey && currentKey !== "__manual") {
        actionButtons.push(
          ui.button({
            key: "studio-sref-delete",
            text: T("studio.sref.delete", {}, "Delete style"),
            variant: "ghost",
            size: "small",
            onPress: () => {
              saveStyleRefs(sref.deleteStyle(rows, currentKey));
              setEditorText(promptEditor, sref.withCode(editorText(promptEditor), "", ""));
              state.srefEditorOpen = false;
              refresh();
            },
          }),
        );
      }
      actionButtons.push(
        ui.button({
          key: "studio-sref-save",
          text: T("studio.sref.save", {}, "Save style"),
          variant: "contrast",
          size: "small",
          onPress: () => {
            try {
              const next = sref.upsertStyle(rows, {
                name: editorText(srefNameEditor),
                code: editorText(srefCodeEditor),
                sv: state.srefSv,
              });
              saveStyleRefs(next);
              const saved = next[next.length - 1];
              if (saved) {
                setEditorText(promptEditor, sref.withCode(editorText(promptEditor), saved.code, saved.sv || ""));
              }
              setEditorText(srefNameEditor, "");
              setEditorText(srefCodeEditor, "");
              state.srefSv = "";
              state.srefError = "";
              state.srefEditorOpen = false;
              refresh();
            } catch (err) {
              state.srefError = err && err.message ? err.message : String(err);
              refresh();
            }
          },
        }),
      );
      editorChildren.push(ui.row({ w: "full", gap: 6, justify: "end" }, actionButtons));
      body.push(ui.col({ w: "full", gap: 6, pad: 8, radius: 8, fill: "surface-2" }, editorChildren));
    }
    return ui.col({ w: "full", gap: 6 }, [
      ui.text("{1}", { size: 11, weight: "semibold", color: "text-weak" }, T("studio.sref.title", {}, "Midjourney Style Ref (SREF)")),
      ...body,
    ]);
  }

  function renderControlRow(entry, ctl) {
    const label = ctl.key + (ctl.unverified ? " (unverified)" : "");
    const isMjAspect = entry && entry.family === "midjourney" && ctl.key === "aspect_ratio";
    if (ctl.uiKind === "select" || isMjAspect) {
      const opts = [{ value: "", label: "Default" }];
      if (isMjAspect) {
        for (const r of MJ_ASPECT_RATIOS) opts.push({ value: r, label: r });
      } else if (Array.isArray(ctl.values) && ctl.values.length > 0) {
        for (const v of ctl.values) opts.push({ value: String(v), label: String(v) });
      } else if (ctl.type === "integer" && Number.isFinite(ctl.min) && Number.isFinite(ctl.max)) {
        for (let n = ctl.min; n <= ctl.max; n += 1) opts.push({ value: String(n), label: String(n) });
      }
      const cur = state.draftValues[ctl.key] !== undefined ? String(state.draftValues[ctl.key]) : "";
      return ui.row({ key: "ctl-row-" + ctl.key, w: "full", gap: 8, align: "center" }, [
        ui.box({ w: 130, shrink: false }, [ui.text("{1}", { size: 11, color: "text-weak", truncate: true }, label)]),
        ui.box({ grow: 1, shrink: true, minW: 0 }, [
          ui.select({
            key: "ctl-" + ctl.key,
            value: cur,
            options: opts,
            onChange: (ev) => {
              const val = ev && ev.value !== undefined ? String(ev.value) : "";
              if (val === "") delete state.draftValues[ctl.key];
              else state.draftValues[ctl.key] = val;
              refresh();
            },
          }),
        ]),
      ]);
    }
    if (ctl.uiKind === "switch") {
      const checked = state.draftValues[ctl.key] === true;
      return ui.row({ key: "ctl-row-" + ctl.key, w: "full", gap: 8, align: "center" }, [
        ui.box({ grow: 1, shrink: true, minW: 0 }, [ui.text("{1}", { size: 11, color: "text-weak" }, label)]),
        ui.switch({
          key: "ctl-" + ctl.key,
          label: label,
          checked: checked,
          onChange: (ev) => {
            state.draftValues[ctl.key] = ev && typeof ev.checked === "boolean" ? ev.checked : !checked;
            refresh();
          },
        }),
      ]);
    }
    const ed = controlEditorFor(ctl.key, state.draftValues[ctl.key]);
    if (!ed) return null;
    const hint =
      Number.isFinite(ctl.min) && Number.isFinite(ctl.max)
        ? ctl.min + "–" + ctl.max
        : ctl.example !== undefined
          ? String(ctl.example)
          : "";
    return ui.row({ key: "ctl-row-" + ctl.key, w: "full", gap: 8, align: "center" }, [
      ui.box({ w: 130, shrink: false }, [ui.text("{1}", { size: 11, color: "text-weak", truncate: true }, label)]),
      ui.box({ grow: 1, shrink: true, minW: 0 }, [
        ui.field({ key: "ctl-" + ctl.key, editor: ed, placeholder: hint }),
      ]),
    ]);
  }

  function renderControlsSection(entry) {
    const list = contracts.controlsFor(entry);
    if (!list.length) return null;
    const primary = [];
    const advanced = [];
    for (const ctl of list) {
      if (PRIMARY_CONTROLS.has(ctl.key)) primary.push(ctl);
      else advanced.push(ctl);
    }
    // If a model has <= 5 controls total, show them all directly without hiding behind Advanced.
    const showAll = list.length <= 5;
    const visiblePrimary = showAll ? list : primary;
    const hiddenAdvanced = showAll ? [] : advanced;

    const nodes = [
      ui.text("{1}", { size: 11, weight: "semibold", color: "text-weak" }, T("studio.controls", {}, "Model controls")),
    ];
    for (const ctl of visiblePrimary) {
      const row = renderControlRow(entry, ctl);
      if (row) nodes.push(row);
    }
    if (hiddenAdvanced.length > 0) {
      const toggleText =
        T("studio.advanced", { count: hiddenAdvanced.length }, "Advanced (" + hiddenAdvanced.length + ")") +
        (state.advancedOpen ? " ▾" : " ▸");
      nodes.push(
        ui.button({
          key: "studio-advanced-toggle",
          text: toggleText,
          variant: "ghost",
          size: "small",
          onPress: () => {
            state.advancedOpen = !state.advancedOpen;
            refresh();
          },
        }),
      );
      if (state.advancedOpen) {
        for (const ctl of hiddenAdvanced) {
          const row = renderControlRow(entry, ctl);
          if (row) nodes.push(row);
        }
      }
    }
    return ui.col({ w: "full", gap: 6 }, nodes);
  }

  function renderRefsSection(entry) {
    const info = contracts.referenceSlotsFor(entry);
    if (!info || !info.supported) return null;
    const roleOpts = info.slots.map((s) => ({ value: s.role, label: s.role + " (max " + s.max + ")" }));
    const defaultRole = info.slots[0] ? info.slots[0].role : "reference";
    const summary = info.slots.map((s) => s.role + " ≤ " + s.max).join(" · ");
    const gallery = typeof deps.galleryItems === "function" ? deps.galleryItems().slice(0, 20) : [];

    const addRef = (url) => {
      const clean = String(url || "").trim();
      if (!clean) return;
      const next = state.refs.concat([{ url: clean, role: defaultRole }]);
      state.refs = next;
      try {
        contracts.validateReferences(entry, next);
        state.error = "";
      } catch (err) {
        state.error = err && err.message ? err.message : String(err);
      }
      refresh();
    };

    const items = [
      ui.text("{1}", { size: 11, weight: "semibold", color: "text-weak" }, T("studio.refs.title", {}, "References") + " — " + summary),
    ];

    state.refs.forEach((ref, idx) => {
      items.push(
        ui.row({ key: "studio-ref-" + idx, w: "full", gap: 6, align: "center", pad: 6, radius: 8, fill: "surface-2" }, [
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.text("{1}", { size: 11, color: "text-strong", truncate: true }, shortUrl(ref.url)),
          ]),
          ui.select({
            key: "studio-ref-role-" + idx,
            value: ref.role,
            options: roleOpts,
            onChange: (ev) => {
              const nextRole = ev && typeof ev.value === "string" ? ev.value : ref.role;
              state.refs[idx] = { url: ref.url, role: nextRole };
              try {
                contracts.validateReferences(entry, state.refs);
                state.error = "";
              } catch (err) {
                state.error = err && err.message ? err.message : String(err);
              }
              refresh();
            },
          }),
          ui.iconButton({
            key: "studio-ref-del-" + idx,
            icon: "outline-trash",
            variant: "ghost",
            size: "small",
            label: "Remove",
            onPress: () => {
              state.refs.splice(idx, 1);
              state.error = "";
              refresh();
            },
          }),
        ]),
      );
    });

    if (gallery.length > 0) {
      const gOpts = [{ value: "", label: T("studio.refs.addGallery", {}, "Add from gallery") }].concat(
        gallery.map((g) => ({ value: g.url, label: g.label })),
      );
      items.push(
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.select({
              key: "studio-ref-gallery",
              value: state.galleryPick,
              options: gOpts,
              onChange: (ev) => {
                const chosen = ev && typeof ev.value === "string" ? ev.value : "";
                if (chosen) {
                  addRef(chosen);
                  state.galleryPick = "";
                }
              },
            }),
          ]),
        ]),
      );
    }

    if (urlEditor) {
      items.push(
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.field({
              key: "studio-ref-url",
              editor: urlEditor,
              placeholder: T("studio.refs.urlPlaceholder", {}, "https://… public media URL"),
              onSubmit: () => {
                const val = editorText(urlEditor).trim();
                if (val) {
                  setEditorText(urlEditor, "");
                  addRef(val);
                }
              },
            }),
          ]),
          ui.button({
            key: "studio-ref-add-url",
            text: T("studio.refs.addUrl", {}, "Add URL"),
            variant: "neutral",
            size: "small",
            onPress: () => {
              const val = editorText(urlEditor).trim();
              if (val) {
                setEditorText(urlEditor, "");
                addRef(val);
              }
            },
          }),
        ]),
      );
    }

    return ui.col({ w: "full", gap: 6 }, items);
  }

  // Everything the dialog draws: refresh() covers this module's own state, and the prompt decides what the style
  // section says.
  function version() {
    return [
      typeof deps.version === "function" ? deps.version() : "",
      JSON.stringify(state),
      promptEditor && typeof promptEditor.Version === "function" ? promptEditor.Version() : editorText(promptEditor),
      deps.styleRefsStore && typeof deps.styleRefsStore.get === "function" ? deps.styleRefsStore.get() : "",
    ].join("|");
  }

  function render(view) {
    ensureBaseEditors();
    return view && typeof view.Memo === "function" ? view.Memo("nyx-studio", version(), build) : build();
  }

  function build() {
    const entry = currentEntry();
    const provs = providersFor(state.kind);
    const models = state.provider ? modelOptionsFor(state.kind, state.provider) : [];
    const cost = entry ? catalog.estimateCost({ provider: state.provider, kind: state.kind, model: state.model }) : null;

    const header =
      typeof ui.dialogHeader === "function"
        ? ui.dialogHeader({ title: T("studio.title", {}, "Nyx Media Studio"), onClose: close })
        : ui.row({ w: "full", align: "center", gap: 8 }, [
            ui.text("{1}", { size: 14, weight: "semibold", color: "text-strong" }, T("studio.title", {}, "Nyx Media Studio")),
            ui.spacer(),
            ui.iconButton({ key: "studio-close", icon: "close", variant: "ghost", size: "small", label: "Close", onPress: close }),
          ]);

    const selectors = ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
      ui.select({
        key: "studio-kind",
        value: state.kind,
        options: [
          { value: "image", label: T("panel.kind.image", {}, "Image") },
          { value: "video", label: T("panel.kind.video", {}, "Video") },
          { value: "music", label: T("panel.kind.music", {}, "Song") },
        ],
        onChange: (ev) => selectKind(ev && ev.value),
      }),
      ui.select({
        key: "studio-provider",
        value: state.provider,
        options: provs.map((p) => ({ value: p, label: typeof deps.providerLabel === "function" ? deps.providerLabel(p) : p })),
        onChange: (ev) => selectProvider(ev && ev.value),
      }),
      ui.select({
        key: "studio-model",
        value: state.model,
        options: models,
        onChange: (ev) => selectModel(ev && ev.value),
      }),
    ]);

    const body = [selectors];
    if (cost && cost.known) {
      body.push(ui.text("{1}", { size: 11, color: "text-weak" }, "Est. $" + cost.amountUsd + " " + (cost.currency || "USD")));
    }
    if (promptEditor) {
      body.push(
        ui.field({
          key: "studio-prompt",
          editor: promptEditor,
          label: T("studio.prompt", {}, "Prompt"),
          placeholder: T("studio.promptPlaceholder", {}, "Describe what you want to create…"),
        }),
      );
    }

    if (state.kind === "image" && entry && typeof presets.presetsFor === "function") {
      const pList = presets.presetsFor(state.provider, state.model).filter((p) => p.available);
      if (pList.length > 0) {
        body.push(
          ui.select({
            key: "studio-preset",
            value: state.preset,
            options: [{ value: "", label: T("studio.preset", {}, "Preset") + ": Auto" }].concat(
              pList.map((p) => ({ value: p.id, label: T(p.labelKey, {}, p.id) })),
            ),
            onChange: (ev) => {
              state.preset = ev && typeof ev.value === "string" ? ev.value : "";
              refresh();
            },
          }),
        );
      }
    }

    const srefNode = renderSrefSection(entry);
    if (srefNode) body.push(srefNode);

    const refsNode = renderRefsSection(entry);
    if (refsNode) body.push(refsNode);

    const controlsNode = renderControlsSection(entry);
    if (controlsNode) body.push(controlsNode);

    if (state.error) {
      body.push(
        ui.row({ w: "full", pad: 8, gap: 8, radius: 8, fill: "status-danger-bg", align: "center" }, [
          ui.icon("outline-hexagonal-warning", { size: 16, color: "status-danger" }),
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.text("{1}", { size: 11, color: "status-danger", wrap: true, w: "full" }, state.error),
          ]),
        ]),
      );
    }

    const footerButtons = [
      ui.button({ key: "studio-cancel", text: T("studio.cancel", {}, "Cancel"), variant: "ghost", size: "small", onPress: close }),
    ];
    if (entry && entry.hasPoll !== false) {
      footerButtons.push(
        ui.button({
          key: "studio-save-draft",
          text: T("studio.saveDraft", {}, "Save draft"),
          variant: "neutral",
          size: "small",
          loading: state.busy === "draft",
          disabled: state.busy !== "",
          onPress: () => submit("draft"),
        }),
      );
    }
    footerButtons.push(
      ui.button({
        key: "studio-create",
        text: T("studio.generate", {}, "Generate"),
        variant: "contrast",
        size: "small",
        loading: state.busy === "generate",
        disabled: state.busy !== "",
        onPress: () => submit("generate"),
      }),
    );

    const footer = ui.row({ w: "full", gap: 8, justify: "end", pt: 4 }, footerButtons);

    const middle = ui.col({ key: "nyx-studio-scroll", w: "full", maxH: 420, minH: 0, scrollY: true, gap: 10 }, body);

    return ui.col({ key: "nyx-studio-dialog", w: "full", gap: 10, pad: 12 }, [
      header,
      ui.divider(),
      middle,
      ui.divider(),
      footer,
    ]);
  }

  return {
    open: open,
    close: close,
    render: render,
    submit: submit,
    state: state,
  };
}

module.exports = { create: create };
