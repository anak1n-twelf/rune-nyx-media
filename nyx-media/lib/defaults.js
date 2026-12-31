"use strict";

const catalog = require("./catalog");

const EMPTY_DEFAULTS = { global: {}, byProvider: {} };

function emptyDefaults() {
  return { global: {}, byProvider: {} };
}

function isObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function parse(raw) {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch (err) {
      return null;
    }
  }
  return raw;
}

function normalize(raw) {
  const source = parse(raw);
  const out = emptyDefaults();
  if (!isObject(source)) return out;

  if (isObject(source.global)) {
    for (const kind of Object.keys(source.global)) {
      const item = source.global[kind];
      if (!isObject(item)) continue;
      const entry = catalog.catalogEntry({ provider: item.provider, kind: kind, model: item.model });
      if (!entry) continue;
      out.global[entry.kind] = { provider: entry.provider, model: entry.model };
    }
  }

  if (isObject(source.byProvider)) {
    for (const provider of Object.keys(source.byProvider)) {
      const bucket = source.byProvider[provider];
      if (!isObject(bucket)) continue;
      for (const kind of Object.keys(bucket)) {
        const model = bucket[kind];
        if (typeof model !== "string" || model === "") continue;
        const entry = catalog.catalogEntry({ provider: provider, kind: kind, model: model });
        if (!entry) continue;
        if (!isObject(out.byProvider[entry.provider])) out.byProvider[entry.provider] = {};
        out.byProvider[entry.provider][entry.kind] = entry.model;
      }
    }
  }

  return out;
}

// The model for a kind when none is named: the one chosen in Settings, else the last one used, else the first that can
// run here (OpenCode's first: it needs no key). ready(provider) says what can run; without any, it is as if all could.
function resolveGlobal(defaults, kind, ready, last) {
  const can = (one) => typeof ready !== "function" || ready(one.provider);
  const global = isObject(defaults) && isObject(defaults.global) ? defaults.global : null;
  const wanted = [global && global[kind], last]
    .filter(isObject)
    .map((item) => catalog.catalogEntry({ provider: item.provider, kind: kind, model: item.model }))
    .filter(Boolean);
  const entries = catalog.listCatalog({ kind: kind });
  const usable = entries.filter(can);
  const found = wanted.find(can) || usable.find((one) => one.provider === "opencode") || usable[0] || wanted[0] || entries[0];
  return found ? { provider: found.provider, model: found.model } : { provider: "", model: "" };
}

function resolveForProvider(defaults, provider, kind) {
  if (typeof provider !== "string" || provider === "") return "";
  const byProvider = isObject(defaults) && isObject(defaults.byProvider) ? defaults.byProvider : null;
  const bucket = byProvider && isObject(byProvider[provider]) ? byProvider[provider] : null;
  const configured = bucket ? bucket[kind] : undefined;
  if (typeof configured === "string" && configured !== "") {
    const entry = catalog.catalogEntry({ provider: provider, kind: kind, model: configured });
    if (entry) return entry.model;
  }
  const entries = catalog.listCatalog({ provider: provider, kind: kind });
  if (entries.length > 0) {
    const first = entries[0];
    if (Array.isArray(first.examples) && first.examples.length > 0) return first.examples[0];
    return first.model || "";
  }
  return "";
}

function setGlobal(defaults, kind, provider, model) {
  const next = normalize(defaults);
  if (provider === "" || model === "") {
    delete next.global[kind];
    return next;
  }
  const entry = catalog.catalogEntry({ provider: provider, kind: kind, model: model });
  if (!entry) return next;
  next.global[entry.kind] = { provider: entry.provider, model: entry.model };
  return next;
}

function setForProvider(defaults, provider, kind, model) {
  const next = normalize(defaults);
  if (typeof provider !== "string" || provider === "") return next;
  if (model === "") {
    if (isObject(next.byProvider[provider])) {
      delete next.byProvider[provider][kind];
      if (Object.keys(next.byProvider[provider]).length === 0) delete next.byProvider[provider];
    }
    return next;
  }
  const entry = catalog.catalogEntry({ provider: provider, kind: kind, model: model });
  if (!entry) return next;
  if (!isObject(next.byProvider[entry.provider])) next.byProvider[entry.provider] = {};
  next.byProvider[entry.provider][entry.kind] = entry.model;
  return next;
}

function globalChoices(kind) {
  const out = [];
  const seen = new Set();
  for (const entry of catalog.listCatalog({ kind: kind })) {
    const examples = Array.isArray(entry.examples) ? entry.examples : [];
    for (const model of examples) {
      const value = entry.provider + "::" + model;
      if (seen.has(value)) continue;
      seen.add(value);
      out.push({
        value: value,
        label: entry.provider + " · " + model,
        provider: entry.provider,
        model: model,
      });
    }
  }
  return out;
}

function providerChoices(provider, kind) {
  const out = [];
  const seen = new Set();
  for (const entry of catalog.listCatalog({ provider: provider, kind: kind })) {
    const examples = Array.isArray(entry.examples) ? entry.examples : [];
    for (const model of examples) {
      if (seen.has(model)) continue;
      seen.add(model);
      out.push({ value: model, label: model });
    }
  }
  return out;
}

module.exports = {
  EMPTY_DEFAULTS: EMPTY_DEFAULTS,
  normalize: normalize,
  resolveGlobal: resolveGlobal,
  resolveForProvider: resolveForProvider,
  setGlobal: setGlobal,
  setForProvider: setForProvider,
  globalChoices: globalChoices,
  providerChoices: providerChoices,
};
