"use strict";

// What the creation bar creates: the kind, the model, its options, references and prompt, and the request made of them.
// It draws nothing: lib/creator.js draws the bar and lib/pickers.js the popovers, both through `api`.

const catalog = require("./catalog");
const contracts = require("./contracts");
const fields = require("./fields");
const sref = require("./sref");
const defaultsMod = require("./defaults");
const formats = require("./formats");
const models = require("./models");
const speech = require("./speech");

const KINDS = ["image", "video", "music", "speech"];
// What is heard and not seen has no format.
const isSound = (kind) => kind === "music" || kind === "speech";

const KIND_OF_ROLE = { video: "video", audio: "music" };
const GALLERY_MAX = 60;
const PRESET_SHAPES = { wallpaper: "16:9", mobile: "9:16", post: "1:1" };
const STRENGTH_OF = { sw: "style", cw: "character", dw: "depth", iw: "reference" };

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

// "aspect_ratio" -> "Aspect ratio", for an option without a name of its own in the locales.
function humanize(key) {
  const text = String(key).replace(/_/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function create(deps) {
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
    draftValues: {},
    refs: [],
    error: "",
    srefEditorOpen: false,
    allOptions: false,
    srefSv: "",
    srefError: "",
    // "draft" or "generate" while that button's request is being checked.
    busy: "",
  };

  let promptEditor = null;
  let urlEditor = null;
  let srefNameEditor = null;
  let srefCodeEditor = null;
  let searchEditor = null;
  let voiceEditor = null;
  const controlEditors = new Map();

  function ensureBaseEditors() {
    if (!promptEditor) promptEditor = makeEditor("");
    if (!urlEditor) urlEditor = makeEditor("");
    if (!srefNameEditor) srefNameEditor = makeEditor("");
    if (!srefCodeEditor) srefCodeEditor = makeEditor("");
    if (!searchEditor) searchEditor = makeEditor("");
    if (!voiceEditor) voiceEditor = makeEditor("");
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

  const ready = (provider) => typeof deps.ready !== "function" || deps.ready(provider) === true;
  // The last model of each kind and the last voice of each provider, kept between starts.
  function lastUsed() {
    try {
      const raw = JSON.parse((deps.lastStore && deps.lastStore.get()) || "{}");
      return { models: raw.models || {}, voices: raw.voices || {} };
    } catch (err) {
      return { models: {}, voices: {} };
    }
  }
  function remember(change) {
    if (!deps.lastStore) return;
    const last = lastUsed();
    change(last);
    deps.lastStore.set(JSON.stringify(last));
  }

  // The format the user asked for. Every model writes it its own way, so it is kept apart from the options.
  let wanted = { shape: "", tier: "" };

  function shaped(entry, values) {
    if (isSound(entry.kind) || (!wanted.shape && !wanted.tier)) return values;
    const has = (list, id) => (list.some((one) => one.id === id) ? id : "");
    return formats.choose(entry, values, { shape: has(formats.shapesFor(entry), wanted.shape), tier: has(formats.tiersFor(entry), wanted.tier) });
  }

  // After another model is picked: what was chosen is kept as far as the new model knows it.
  // What it does not know is not forgotten: it is back with a model that does.
  const perModel = new Map();
  let shownModel = "";
  let allRefs = [];
  function fitModel() {
    const entry = currentEntry();
    if (shownModel) perModel.set(shownModel, state.draftValues);
    shownModel = state.kind + ":" + state.provider + ":" + state.model;
    const kept = Object.assign({}, perModel.get(shownModel));
    const known = entry ? contracts.controlsFor(entry) : [];
    for (const ctl of known) {
      const value = state.draftValues[ctl.key];
      if (value === undefined) continue;
      if (ctl.values && !ctl.values.map(String).includes(String(value))) continue;
      // Words belong to their model; a number goes on where it fits.
      if (!ctl.values && ctl.uiKind === "text") continue;
      if (ctl.uiKind === "number" && !(Number(value) >= ctl.min && Number(value) <= ctl.max)) continue;
      kept[ctl.key] = value;
    }
    state.draftValues = entry ? shaped(entry, kept) : kept;
    const slots = entry ? contracts.referenceSlotsFor(entry).slots : [];
    const refs = [];
    allRefs = state.refs.concat(allRefs.filter((one) => !state.refs.some((ref) => ref.url === one.url)));
    for (const ref of allRefs) {
      const slot = slots.find((one) => one.role === ref.role);
      if (!slot || refs.filter((one) => one.role === ref.role).length >= slot.max) continue;
      try {
        contracts.validateReferences(entry, refs.concat([ref]));
        refs.push(ref);
      } catch (err) {
        // This model does not take it.
      }
    }
    state.refs = refs;
    if (entry && entry.controls.voice && !state.draftValues.voice) {
      const voice = lastUsed().voices[state.provider];
      if (voice && voice.id) state.draftValues.voice = voice.id;
    }
    state.error = "";
    clearControlEditors();
  }

  function changedModel() {
    fitModel();
    refresh();
  }

  // The model each kind had when it was last left.
  const lastOfKind = {};
  function fitKind(kind) {
    lastOfKind[state.kind] = { provider: state.provider, model: state.model };
    state.kind = KINDS.includes(kind) ? kind : "image";
    const before = lastOfKind[state.kind];
    const resolved = before && before.model && ready(before.provider) ? before : defaultsMod.resolveGlobal(readDefaults(), state.kind, ready, lastUsed().models[state.kind]);
    state.provider = resolved.provider;
    state.model = resolved.model;
    fitModel();
  }

  function selectKind(kind) {
    fitKind(kind);
    refresh();
  }

  // Keys are read after the start, and a provider may be connected at any time: a model that cannot run gives way to one
  // that can, as long as there is one.
  function settle() {
    if (!state.provider || ready(state.provider)) return;
    const next = defaultsMod.resolveGlobal(readDefaults(), state.kind, ready, lastUsed().models[state.kind]);
    if (!next.provider || !ready(next.provider)) return;
    state.provider = next.provider;
    state.model = next.model;
    fitModel();
  }

  // A picture to start from: { url, path }. OpenCode reads files; the others take a public link only.
  function refFor(provider, item) {
    const url = provider === "opencode" ? item.path || item.url : item.url;
    return typeof url === "string" ? url : "";
  }
  function takes(one, items) {
    const entry = catalog.catalogEntry({ provider: one.provider, kind: state.kind, model: one.id || one.model });
    if (!entry) return false;
    const room = contracts.referenceSlotsFor(entry).slots.filter((slot) => kindOfSlot(slot) === "image" && slot.role !== "mask").reduce((sum, slot) => Math.max(sum, slot.max), 0);
    return room >= items.length && items.every((item) => refFor(one.provider, item) !== "");
  }

  // Opens with some pictures of the gallery, in a model that takes them: the one in use when it does.
  function start(kind, items) {
    state.open = true;
    if (kind !== state.kind) fitKind(kind);
    settle();
    const list = models.listFor(kind).filter((one) => ready(one.provider));
    const recent = (typeof deps.recentModels === "function" ? deps.recentModels(kind) : []).map((key) => list.find((one) => one.key === key)).filter(Boolean);
    const now = { provider: state.provider, id: state.model };
    const pick = (ready(now.provider) ? [now] : []).concat(recent, list).find((one) => takes(one, items));
    if (!pick) {
      state.error = T("studio.refs.noModel", {}, "None of your models can start from this picture.");
      refresh();
      return false;
    }
    state.refs = [];
    allRefs = [];
    state.provider = pick.provider;
    state.model = pick.id;
    fitModel();
    for (const item of items) addRef(refFor(pick.provider, item));
    return state.error === "";
  }

  function open(opts) {
    const cfg = opts && typeof opts === "object" ? opts : {};
    ensureBaseEditors();
    state.open = true;
    state.kind = KINDS.includes(cfg.kind) ? cfg.kind : "image";
    const defs = readDefaults();
    const globalDef = defaultsMod.resolveGlobal(defs, state.kind, ready, lastUsed().models[state.kind]);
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
    state.draftValues = {};
    state.refs = Array.isArray(cfg.refs)
      ? cfg.refs.map((r) => ({ url: String(r.url || ""), role: String(r.role || "reference") })).filter((r) => r.url)
      : [];
    if (cfg.options) {
      // The options of a finished job, to make another one from it.
      const entry = currentEntry();
      const from = entry ? contracts.splitOptions(entry, cfg.options) : { values: {}, refs: [] };
      state.draftValues = from.values;
      state.refs = state.refs.concat(from.refs);
    }
    allRefs = state.refs;
    shownModel = state.kind + ":" + state.provider + ":" + state.model;
    const now = currentEntry();
    wanted = now && !isSound(state.kind) ? formats.current(now, state.draftValues) : { shape: "", tier: "" };
    // A named preset is only a shape here.
    const named = PRESET_SHAPES[cfg.preset];
    if (named && now) {
      wanted = { shape: named, tier: wanted.tier };
      state.draftValues = shaped(now, state.draftValues);
    }
    state.error = "";
    state.srefEditorOpen = false;
    state.srefSv = "";
    state.srefError = "";
    clearControlEditors();
    setEditorText(promptEditor, typeof cfg.prompt === "string" ? cfg.prompt : "");
    setEditorText(urlEditor, "");
    refresh();
  }

  // Shows the bar. With nothing asked for, what was being written stays.
  function show(opts) {
    const cfg = opts && typeof opts === "object" ? opts : {};
    if (cfg.prompt !== undefined || cfg.options || cfg.refs || cfg.provider || cfg.model || cfg.preset || !state.provider) {
      open(cfg);
      return;
    }
    state.open = true;
    if (KINDS.includes(cfg.kind) && cfg.kind !== state.kind) fitKind(cfg.kind);
    settle();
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
      // A voice is picked from its list, never typed.
      if (ctl.key !== "voice" && (ctl.uiKind === "number" || ctl.uiKind === "text")) {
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

  function failed(err) {
    state.error = err && err.message ? err.message : String(err);
    refresh();
    return false;
  }

  let sentAt = 0;
  // As in every chat: what was sent leaves the box. The model and its options stay for the next one.
  function sent(prompt) {
    sentAt = Date.now();
    // Not what was typed while the request was being checked.
    if (editorText(promptEditor).trim() === prompt) setEditorText(promptEditor, "");
    state.refs = [];
    allRefs = [];
    if (typeof deps.sent === "function") deps.sent();
  }

  // Hands the request over. While the handler is still checking it (a promise) it takes no second press; when it
  // refuses, the error shows here and the prompt stays.
  function submit(mode) {
    if (state.busy) return false;
    const entry = currentEntry();
    if (!entry) {
      state.error = T("studio.noModel", {}, "Select an available model first.");
      refresh();
      return false;
    }
    if (!ready(state.provider)) {
      state.error = T("studio.noProvider", { provider: typeof deps.providerLabel === "function" ? deps.providerLabel(state.provider) : state.provider }, "Connect a provider to generate.");
      refresh();
      if (typeof deps.addProvider === "function") deps.addProvider(state.provider);
      return false;
    }
    const prompt = editorText(promptEditor).trim();
    // A style alone is not a picture yet.
    if (sref.withWeight(sref.withCode(prompt, "", ""), null).trim() === "") {
      // The second Enter of a double press.
      if (Date.now() - sentAt < 1500) return false;
      state.error = T("edit.invalidPrompt", {}, "Write a prompt first. Nothing was sent.");
      refresh();
      return false;
    }
    if ((entry.required || []).includes("voice") && !state.draftValues.voice) {
      state.error = T("creator.voice.choose", {}, "Choose a voice");
      refresh();
      return false;
    }
    try {
      const options = contracts.buildOptions(entry, readDraftValues(entry), state.refs);
      state.error = "";
      const payload = {
        provider: state.provider,
        kind: state.kind,
        model: state.model,
        prompt: prompt,
        options: options,
        hasPoll: entry.hasPoll !== false,
      };
      remember((last) => {
        last.models[state.kind] = { provider: state.provider, model: state.model };
      });
      const handler =
        mode === "generate" && typeof deps.generateNow === "function"
          ? deps.generateNow
          : deps.createDraft;
      const result = typeof handler === "function" ? handler(payload) : undefined;
      if (result === false) return false;
      if (result && typeof result.then === "function") {
        state.busy = mode;
        refresh();
        return result.then(
          () => {
            state.busy = "";
            sent(prompt);
            refresh();
            return true;
          },
          (err) => {
            state.busy = "";
            return failed(err);
          },
        );
      }
      sent(prompt);
      refresh();
      return true;
    } catch (err) {
      return failed(err);
    }
  }

  // Everything below is what the creation bar (lib/creator.js) and its popovers (lib/pickers.js) read and press. They
  // keep no state of their own.

  const setPrompt = (text) => {
    setEditorText(promptEditor, text);
    refresh();
  };

  function guard(action) {
    try {
      action();
      state.error = "";
    } catch (err) {
      state.error = err && err.message ? err.message : String(err);
    }
    refresh();
  }

  // The lists are asked for while drawing, and only change with the kind or with OpenCode's own models.
  function modelList() {
    return models.listFor(state.kind).filter((one) => ready(one.provider));
  }

  function pickModel(provider, id) {
    state.provider = provider;
    state.model = id;
    changedModel();
  }

  function modelsView() {
    const list = modelList();
    const query = editorText(searchEditor).trim();
    const used = !query && typeof deps.recentModels === "function" ? deps.recentModels(state.kind).filter((key) => key !== state.provider + ":" + state.model) : [];
    return {
      query: query,
      editor: searchEditor,
      recent: models.recent(list, used, 3),
      groups: models.groups(models.search(list, query), deps.providerLabel),
    };
  }

  // ---- Voices
  function voicesView() {
    const query = editorText(voiceEditor).trim();
    const got = typeof deps.voices === "function" && ready(state.provider) ? deps.voices(state.provider, query) : { status: "ready", list: [], error: "" };
    return { editor: voiceEditor, query: query, status: got.status, list: got.list, error: got.error, chosen: state.draftValues.voice || "" };
  }

  function voiceName() {
    const id = state.draftValues.voice;
    if (!id) return "";
    const kept = lastUsed().voices[state.provider];
    return speech.voiceName(state.provider, id) || (kept && kept.id === id ? kept.name : "") || id;
  }

  function pickVoice(voice) {
    state.draftValues.voice = voice.id;
    state.error = "";
    remember((last) => {
      last.voices[state.provider] = { id: voice.id, name: voice.name };
    });
    refresh();
  }

  function formatView() {
    const entry = currentEntry();
    if (!entry || isSound(state.kind)) return { shapes: [], tiers: [], shape: "", tier: "" };
    const at = formats.current(entry, state.draftValues);
    return { shapes: formats.shapesFor(entry), tiers: formats.tiersFor(entry), shape: at.shape, tier: at.tier };
  }

  function chooseFormat(change) {
    const entry = currentEntry();
    if (!entry) return;
    const next = Object.assign(formats.current(entry, state.draftValues), change);
    wanted = next;
    guard(() => {
      state.draftValues = formats.choose(entry, state.draftValues, next);
    });
  }

  // Midjourney's styles. The prompt stays the one place where they are written (--sref, --sv, --sw).
  function takesStyles() {
    const entry = currentEntry();
    return Boolean(entry) && (entry.family === "mj-v9" || (entry.family === "midjourney" && Boolean(entry.controls.version)));
  }

  function writeStyle(code, sv) {
    const entry = currentEntry();
    // V9 has its own style version, so an older --sv stays out.
    setPrompt(sref.withCode(editorText(promptEditor), code, entry && entry.family === "mj-v9" ? "" : sv || ""));
  }

  function styleRows() {
    const rows = loadStyleRefs();
    const prompt = editorText(promptEditor);
    const current = sref.read(prompt);
    const currentKey = sref.keyForRows(rows, prompt);
    const found = typeof deps.styleHistory === "function" ? deps.styleHistory() : [];
    const thumbOf = (code, sv) => ((found.find((item) => item.code === code && item.sv === (sv || "")) || {}).files || [])[0] || "";
    const items = [];
    if (currentKey === "__manual") {
      items.push({ key: "manual", name: current.code || current.label, thumb: thumbOf(current.code, current.sv), active: true });
    }
    for (const row of rows) {
      items.push({ key: "own:" + row.id, name: row.name, thumb: row.thumb || thumbOf(row.code, row.sv), active: currentKey === row.id, code: row.code, sv: row.sv });
    }
    for (const item of found) {
      if (sref.savedOf(rows, item.code, item.sv) || (current.code === item.code && current.sv === item.sv)) continue;
      items.push({ key: "found:" + item.code + "/" + item.sv, name: item.code, thumb: item.files[0], active: false, code: item.code, sv: item.sv });
    }
    return { items: items, current: current, thumbOf: thumbOf };
  }

  function stylesView() {
    const prompt = editorText(promptEditor);
    const all = styleRows();
    const weight = sref.readWeight(prompt);
    return {
      items: all.items,
      none: !all.current.present,
      weight: weight === null ? sref.SW_DEFAULT : weight,
      max: sref.SW_MAX,
      warning: sref.styleVersionWarning(currentEntry(), prompt, state.draftValues) || "",
      adding: state.srefEditorOpen,
      nameEditor: srefNameEditor,
      codeEditor: srefCodeEditor,
      sv: state.srefSv,
      error: state.srefError,
    };
  }

  function pickStyle(key) {
    if (!key) {
      setPrompt(sref.withWeight(sref.withCode(editorText(promptEditor), "", ""), null));
      return;
    }
    const item = styleRows().items.find((one) => one.key === key);
    if (item && item.code) writeStyle(item.code, item.sv);
  }

  function toggleAdd() {
    state.srefEditorOpen = !state.srefEditorOpen;
    state.srefError = "";
    const current = sref.read(editorText(promptEditor));
    if (state.srefEditorOpen && current.code) {
      // The code is already written: only its name is missing.
      setEditorText(srefCodeEditor, current.code);
      state.srefSv = sref.normalizeVersion(current.sv) || "";
    }
    refresh();
  }

  function saveStyle() {
    try {
      const code = editorText(srefCodeEditor);
      const next = sref.upsertStyle(loadStyleRefs(), {
        name: editorText(srefNameEditor).trim() || sref.normalize(code),
        code: code,
        sv: state.srefSv,
        thumb: styleRows().thumbOf(sref.normalize(code), state.srefSv),
      });
      saveStyleRefs(next);
      const saved = next[next.length - 1];
      setEditorText(srefNameEditor, "");
      setEditorText(srefCodeEditor, "");
      state.srefSv = "";
      state.srefError = "";
      state.srefEditorOpen = false;
      writeStyle(saved.code, saved.sv);
    } catch (err) {
      state.srefError = err && err.message ? err.message : String(err);
      refresh();
    }
  }

  // Options the provider hands on as they are written, with the words known to work, and where each option is asked:
  // beside the shape, on its own button, or with the rest.
  const KNOWN = { quality: ["low", "medium", "high"], thinking_level: ["minimal", "medium", "high"], complexity: ["high"] };
  const PLACES = { quality: "format", complexity: "format", thinking_level: "format", size: "format", duration: "time", seconds: "time", generate_audio: "sound", audio: "sound", sound: "sound", voice: "voice" };
  const LANGUAGES = ["en", "es", "pt", "fr", "de", "it", "nl", "pl", "tr", "ru", "ar", "hi", "ja", "ko", "zh"];

  // The model's own options, without what the format picker already asks.
  function controlsView() {
    const entry = currentEntry();
    if (!entry) return [];
    const asked = isSound(state.kind) ? [] : formats.keysOf(entry);
    const out = [];
    for (const ctl of contracts.controlsFor(entry)) {
      if (asked.includes(ctl.key)) continue;
      // How strongly a reference counts is asked once there is one.
      if (entry.family === "midjourney" && ctl.key in STRENGTH_OF && !state.refs.some((ref) => ref.role === STRENGTH_OF[ctl.key])) continue;
      const row = { key: ctl.key, label: T("option." + ctl.key, {}, humanize(ctl.key)), value: state.draftValues[ctl.key], default: ctl.default, place: state.kind === "speech" && ctl.key === "speed" ? "voice" : PLACES[ctl.key] || "more" };
      const span = Number.isFinite(ctl.min) && Number.isFinite(ctl.max) ? ctl.max - ctl.min : Infinity;
      const known = Array.isArray(ctl.values) && ctl.values.length > 0 ? ctl.values.map(String) : ctl.type === "passthrough" ? KNOWN[ctl.key] : ctl.key === "language" ? LANGUAGES : ctl.key === "size" && entry.provider === "cometapi" ? ["1K", "1.5K", "2K"] : null;
      if (ctl.uiKind === "switch" || ctl.type === "boolean-or-enum") {
        row.type = "switch";
        if (row.value === undefined && ctl.default === true) row.on = true;
      } else if (known) {
        row.type = "choice";
        // Not choosing is what "auto" means here, and it is said once.
        row.values = known.filter((one) => one.toLowerCase() !== "auto");
      } else if (span <= 5000 && (ctl.type === "integer" || ctl.type === "number")) {
        row.type = "number";
        row.min = ctl.min;
        row.max = ctl.max;
        row.step = span > 400 ? 10 : ctl.type === "integer" || span > 20 ? 1 : 0.05;
        if (row.value !== undefined) row.value = Number(row.value);
      } else {
        row.type = "text";
        if (ctl.key !== "voice") row.editor = controlEditorFor(ctl.key, state.draftValues[ctl.key]);
        row.numeric = ctl.type === "integer" || ctl.type === "number";
        row.hint = span < Infinity ? ctl.min + "–" + ctl.max : "";
      }
      out.push(row);
    }
    return out;
  }

  function setControl(key, value) {
    if (value === undefined || value === "") delete state.draftValues[key];
    // A slider's 0.3 arrives as 0.30000001.
    else state.draftValues[key] = typeof value === "number" ? Math.round(value * 100) / 100 : value;
    const editor = controlEditors.get(key);
    if (editor && editorText(editor) !== String(value === undefined ? "" : value)) setEditorText(editor, value === undefined ? "" : String(value));
    refresh();
  }

  const kindOfUrl = (url) => (/\.(mp4|webm|mov)([?#]|$)/i.test(url) ? "video" : /\.(mp3|wav|m4a|ogg|flac)([?#]|$)/i.test(url) ? "music" : "image");
  const kindOfSlot = (slot) => KIND_OF_ROLE[slot.role] || "image";

  function referencesView() {
    const entry = currentEntry();
    const info = entry ? contracts.referenceSlotsFor(entry) : { supported: false, slots: [], modes: [] };
    // OpenCode takes local image paths as references; the rest take public HTTPS URLs only.
    const local = state.provider === "opencode";
    const all = typeof deps.galleryItems === "function" ? deps.galleryItems() : [];
    const chosen = new Set(state.refs.map((ref) => ref.url));
    const max = info.slots.reduce((sum, slot) => sum + slot.max, 0);
    return {
      supported: info.supported,
      items: state.refs.map((ref) => {
        const item = all.find((one) => one.url === ref.url);
        return { url: ref.url, role: ref.role, kind: kindOfUrl(ref.url), path: item ? item.path || "" : /^https:/i.test(ref.url) ? "" : ref.url, label: item ? item.label : shortUrl(ref.url) };
      }),
      roles: info.slots.map((slot) => ({ value: slot.role, label: T("studio.role." + slot.role, {}, humanize(slot.role)) })),
      // Only what this model takes: most want pictures, a few also a video or a song.
      gallery: all
        .filter((item) => (local || /^https:/i.test(item.url)) && !chosen.has(item.url) && info.slots.some((slot) => kindOfSlot(slot) === (item.kind || "image")))
        .slice(0, GALLERY_MAX),
      max: max,
      full: state.refs.length >= max,
      urlEditor: urlEditor,
      canPick: local && typeof deps.pickFiles === "function",
    };
  }

  function addRef(url) {
    const entry = currentEntry();
    // Windows copies a path with quotes around it.
    const clean = String(url || "").trim().replace(/^"(.*)"$/, "$1");
    if (!entry || !clean) return;
    if (state.provider !== "opencode" && !/^https:/i.test(clean)) {
      state.error = T("studio.refs.onlyLinks", {}, "This provider only takes pictures by public link. To use a file, choose a model from OpenCode.");
      refresh();
      return;
    }
    const info = contracts.referenceSlotsFor(entry);
    // The first place that is still free, so a second picture of a video becomes its last frame.
    // Models with two ways of using pictures stay in the one already begun.
    const mode = info.modes.find((one) => state.refs.length === 0 || state.refs.some((ref) => one.roles.includes(ref.role)));
    const free = info.slots.find((slot) => kindOfSlot(slot) === kindOfUrl(clean) && (!mode || mode.roles.includes(slot.role)) && state.refs.filter((ref) => ref.role === slot.role).length < slot.max);
    const next = state.refs.concat([{ url: clean, role: free ? free.role : info.slots[0] ? info.slots[0].role : "reference" }]);
    // What this model refuses is not kept: the bar would carry a reference that blocks every request.
    guard(() => {
      contracts.validateReferences(entry, next);
      state.refs = next;
    });
  }

  function removeRef(index) {
    const gone = state.refs[index];
    allRefs = allRefs.filter((one) => !gone || one.url !== gone.url);
    state.refs = state.refs.filter((_, i) => i !== index);
    state.error = "";
    refresh();
  }

  function setRole(index, role) {
    state.refs = state.refs.map((ref, i) => (i === index ? { url: ref.url, role: role } : ref));
    guard(() => contracts.validateReferences(currentEntry(), state.refs));
  }

  // Everything the bar and its popovers draw: refresh() covers this module's own state, the rest are fields.
  function version() {
    settle();
    return [
      typeof deps.version === "function" ? deps.version() : "",
      JSON.stringify(state),
      fields.versionOf([promptEditor, urlEditor, srefNameEditor, srefCodeEditor, searchEditor, voiceEditor].concat(Array.from(controlEditors.values()))),
      deps.styleRefsStore && typeof deps.styleRefsStore.get === "function" ? deps.styleRefsStore.get() : "",
    ].join("|");
  }

  // What this request costs as it stands, or null when nobody can say before it is made.
  function priceNow() {
    const entry = currentEntry();
    if (!entry || typeof deps.price !== "function") return null;
    let options = {};
    try {
      options = contracts.buildOptions(entry, readDraftValues(entry), state.refs);
    } catch (err) {
      return null;
    }
    const usd = deps.price({ provider: state.provider, kind: state.kind, model: state.model, options: options, prompt: editorText(promptEditor).trim() });
    return typeof usd === "number" ? usd : null;
  }

  const api = {
    state: state,
    entry: currentEntry,
    promptEditor: () => {
      ensureBaseEditors();
      return promptEditor;
    },
    selectKind: selectKind,
    modelInfo: () => models.describe(state.provider, state.kind, state.model),
    models: modelsView,
    pickModel: pickModel,
    format: formatView,
    pickShape: (id) => chooseFormat({ shape: id }),
    pickTier: (id) => chooseFormat({ tier: id }),
    takesStyles: takesStyles,
    styles: stylesView,
    pickStyle: pickStyle,
    setWeight: (value) => setPrompt(sref.withWeight(editorText(promptEditor), value)),
    randomStyle: () => setPrompt((sref.withCode(editorText(promptEditor), "", "") + " --sref random").trim()),
    toggleAdd: toggleAdd,
    setSv: (value) => {
      state.srefSv = value;
      refresh();
    },
    saveStyle: saveStyle,
    controls: controlsView,
    setControl: setControl,
    toggleOptions: () => {
      state.allOptions = !state.allOptions;
      refresh();
    },
    references: referencesView,
    addRef: addRef,
    pickFiles: () => deps.pickFiles((paths) => paths.forEach(addRef)),
    voices: voicesView,
    voiceName: voiceName,
    pickVoice: pickVoice,
    playSample: (voice) => typeof deps.playSample === "function" && deps.playSample(voice.sample),
    sampleState: (voice) => (typeof deps.sampleState === "function" ? deps.sampleState(voice.sample) : "idle"),
    addProvider: typeof deps.addProvider === "function" ? () => deps.addProvider("") : null,
    removeRef: removeRef,
    setRole: setRole,
    price: priceNow,
    submit: submit,
    close: close,
  };

  return {
    open: open,
    show: show,
    close: close,
    submit: submit,
    state: state,
    api: api,
    start: start,
    version: version,
  };
}

module.exports = { create: create };
