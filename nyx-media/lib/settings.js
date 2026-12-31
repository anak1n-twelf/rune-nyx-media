"use strict";

// The Settings › Nyx Studio page, in four tabs: Providers, Models, Downloads and General. Only one is drawn at a time.
//
// Providers is a list with the state and the balance of each one; the one you press opens under its row, with its
// secure key field, Save, Check, Delete and what only that provider has. The balance is read when the page first shows a configured provider, on Refresh, after Check, and after
// a generation completes (init.js calls refreshBalance when nyx_media_job_status sees a completed job).
//
// Downloads: the folder generated files are saved in (a plain store value) and the optional download proxy (in the
// keyring, because a proxy URL may carry a password). The proxy is used only for the artifact hosts in
// lib/download.js PROXY_HOSTS.
//
// Generation: whether each generation waits for the user to press Generate on its card first (the "approval"
// store value, "on" by default). Turning it off returns to the confirmSpend guard alone.
//
// The storage is not reimplemented here: init.js passes in the same Secrets lookup, secret names and value rule as
// the tools. No key value is ever drawn: fields are cleared after a save and the status is a word.
//
// render cannot await, so reads run in a task and the page redraws on `changed`, as go-usage's report page does.

const ui = require("@opencode/ui");
const catalog = require("./catalog");
const defaultsMod = require("./defaults");
const inlineMod = require("./inline");
const fields = require("./fields");
const custom = require("./custom");
const speech = require("./speech");
const trouble = require("./trouble");

// Where each provider gives out its keys.
const KEY_PAGES = {
  ...Object.fromEntries(speech.NAMES.map((name) => [name, speech.PROVIDERS[name].keyPage])),
  reapi: "https://reapi.ai",
  cometapi: "https://www.cometapi.com",
  beatapi: "https://beatapi.io/dashboard/apikeys",
};

function create(ctx, deps) {
  const providers = deps.providers;
  const changed = ctx.CreateSignal();
  const editors = {};
  for (const provider of providers.PROVIDERS) {
    editors[provider] = ctx.CreateEditor("");
  }
  const addressEditor = ctx.CreateEditor(custom.get().url);
  const modelsEditor = ctx.CreateEditor(custom.get().models.join(", "));
  const downloads = deps.downloads || null;
  const folderEditor = downloads ? ctx.CreateEditor(downloads.folder() || "") : null;
  const proxyEditor = downloads ? ctx.CreateEditor("") : null;
  // CometAPI's balance token (a personal access token with Usage → View), kept apart from its API key.
  const usageSecret = deps.usageSecretName || null;
  const usageEditor = usageSecret ? ctx.CreateEditor("") : null;

  // Per provider: the last known status, the flag of each running job, and what to show under the section.
  const state = {
    stored: {}, // true, false, or undefined until the first read
    reading: {},
    saving: {},
    deleting: {},
    checking: {},
    error: {},
    check: {},
    balance: {}, // undefined until asked, then { loading, value, error }
    usageStored: undefined, // true, false, or undefined until the first read
    usageSaving: {},
    usageDeleting: {},
    proxy: undefined, // true, false, or undefined until the first read
    downloadsBusy: false,
    downloadsError: undefined,
    downloadsNote: undefined,
    generationError: undefined,
    composerError: undefined,
    composerToolbarError: undefined,
    openCode: undefined, // undefined until the first read, then { loading, error }
  };

  // The host's I18n service, resolved once; a page with no service still renders its keys.
  let i18n = null;
  let i18nRead = false;
  function t(key, args) {
    if (!i18nRead) {
      i18nRead = true;
      try {
        i18n = ctx.GetService("I18n");
      } catch (err) {
        i18n = null;
      }
    }
    if (!i18n || typeof i18n.T !== "function") {
      return key;
    }
    return i18n.T(key, args);
  }

  // A locale string when the host has one, the English fallback otherwise: a key the locales do not carry yet
  // (the host's T returns the key, and the test stub throws) must not break the page.
  function say(key, fallback, args) {
    try {
      const text = t(key, args);
      if (typeof text === "string" && text !== key) {
        return text;
      }
    } catch (err) {
      // No locale entry: the fallback below is the text.
    }
    return fallback;
  }

  // The host's task.spawn; a microtask where it is missing (the Node test harness).
  function spawn(fn) {
    if (typeof task !== "undefined" && task !== null && typeof task.spawn === "function") {
      task.spawn(fn);
      return;
    }
    Promise.resolve().then(fn);
  }

  // An action the user must confirm first. The host's dialog comes in through deps.confirm.
  function afterConfirm(spec, action) {
    if (typeof deps.confirm !== "function") {
      action();
      return;
    }
    spawn(async () => {
      if (await deps.confirm(Object.assign({ destructive: true }, spec))) {
        action();
      }
    });
  }

  function message(error) {
    if (error && typeof error.message === "string" && error.message !== "") {
      return error.message;
    }
    return String(error);
  }

  function hasBalance(provider) {
    return deps.balance && deps.balance.SUPPORTED.includes(provider);
  }

  // Reads the stored status of one provider: GetAsync only, never the value.
  function readStatus(provider) {
    const secrets = deps.secrets();
    if (!secrets) {
      return;
    }
    state.reading[provider] = true;
    spawn(async () => {
      let configured = false;
      let error;
      try {
        const value = await secrets.GetAsync(deps.secretName(provider));
        configured = typeof value === "string" && value.length > 0;
      } catch (err) {
        error = t("error.keyring");
      }
      state.reading[provider] = false;
      // A key saved or deleted meanwhile already said what is stored.
      if (state.stored[provider] === undefined) {
        state.stored[provider] = configured;
        state.error[provider] = error;
      }
      changed.Fire();
    });
  }

  // OpenCode's live model list: no key, just one read of the Server service through deps.openCodeList.
  function refreshOpenCode() {
    if (typeof deps.openCodeList !== "function") {
      return Promise.resolve();
    }
    if (state.openCode && state.openCode.loading) {
      return state.openCode.promise;
    }
    const entry = { loading: true, error: undefined };
    state.openCode = entry;
    changed.Fire();
    entry.promise = (async () => {
      let next;
      try {
        const res = await deps.openCodeList();
        next = {
          loading: false,
          error: res && res.ok === false ? res.error || "OpenCode could not be reached" : undefined,
        };
      } catch (err) {
        next = { loading: false, error: message(err) };
      }
      if (state.openCode === entry) {
        state.openCode = next;
      }
      changed.Fire();
    })();
    return entry.promise;
  }

  // Whether something on the page was never read. Drawing only asks; wantStatus reads, in a task of its own.
  function needsStatus() {
    return (
      providers.PROVIDERS.some(
        (provider) =>
          (state.stored[provider] === undefined && state.reading[provider] !== true) ||
          (state.stored[provider] === true && hasBalance(provider) && state.balance[provider] === undefined),
      ) ||
      Boolean(usageSecret && state.usageStored === undefined) ||
      Boolean(downloads && state.proxy === undefined)
    );
  }

  let statusAsked = false;
  function askStatus() {
    if (statusAsked || !needsStatus()) {
      return;
    }
    statusAsked = true;
    spawn(() => {
      statusAsked = false;
      wantStatus();
    });
  }

  function wantStatus() {
    for (const provider of providers.PROVIDERS) {
      if (provider === "opencode") {
        // No key to read: it is always ready, and its model list comes from OpenCode itself.
        state.stored[provider] = true;
        continue;
      }
      if (state.stored[provider] === undefined && state.reading[provider] !== true) {
        readStatus(provider);
      }
      if (state.stored[provider] === true && hasBalance(provider) && state.balance[provider] === undefined) {
        refreshBalance(provider);
      }
    }
    if (state.openCode === undefined && typeof deps.openCodeList === "function") {
      refreshOpenCode();
    }
    if (usageSecret && state.usageStored === undefined) {
      state.usageStored = false;
      spawn(async () => {
        try {
          const value = await deps.secrets().GetAsync(usageSecret);
          state.usageStored = typeof value === "string" && value.length > 0;
        } catch (err) {
          state.usageStored = false;
        }
        changed.Fire();
      });
    }
    if (downloads && state.proxy === undefined) {
      state.proxy = false;
      spawn(async () => {
        try {
          state.proxy = (await downloads.proxy()) !== "";
        } catch (err) {
          state.proxy = false;
        }
        changed.Fire();
      });
    }
  }

  // Reads the balance with one free GET. Safe to call from anywhere: a provider with no key or no balance endpoint
  // is left alone. Returns the promise so a test can await it.
  function refreshBalance(provider) {
    if (!hasBalance(provider)) {
      return Promise.resolve();
    }
    const secrets = deps.secrets();
    if (!secrets) {
      return Promise.resolve();
    }
    const previous = state.balance[provider];
    if (previous && previous.loading) {
      return previous.promise;
    }
    const entry = { loading: true, value: previous ? previous.value : undefined };
    state.balance[provider] = entry;
    changed.Fire();
    // CometAPI reads its balance with the usage token; every other provider with its API key.
    const isCometApi = provider === "cometapi";
    const secretName = isCometApi ? usageSecret : deps.secretName(provider);
    // A key saved or deleted meanwhile dropped this entry: its answer belongs to the old key.
    const settle = (next) => {
      if (state.balance[provider] === entry) {
        state.balance[provider] = next;
      }
    };
    entry.promise = (async () => {
      try {
        const value = secretName ? await secrets.GetAsync(secretName) : null;
        if (typeof value !== "string" || value.length === 0) {
          settle({
            loading: false,
            error: t(isCometApi ? "balance.noUsageToken" : "check.noKey"),
          });
        } else {
          const result = await deps.balance.fetchBalance(provider, value, { http: deps.http });
          settle(
            result.ok
              ? { loading: false, value: result.balance }
              : // A key may be allowed to speak and not to look at the account: that is no fault to review.
                speech.has(provider) && [401, 403].includes(result.status)
                ? { loading: false, closed: true }
                : { loading: false, value: entry.value, error: result.error },
          );
        }
      } catch (err) {
        settle({ loading: false, value: entry.value, error: message(err) });
      }
      changed.Fire();
    })();
    return entry.promise;
  }

  // One job at a time per provider: sets its flag, clears the old error, redraws, and returns its promise
  // so a test can await it.
  function run(provider, flag, body) {
    return (async () => {
      const secrets = deps.secrets();
      if (!secrets) {
        return;
      }
      if (state[flag][provider] === true) {
        return;
      }
      state[flag][provider] = true;
      state.error[provider] = undefined;
      changed.Fire();
      try {
        await body(secrets);
      } catch (err) {
        state.error[provider] = message(err);
      }
      state[flag][provider] = false;
      changed.Fire();
    })();
  }

  // Reads the editor, trims and validates it with the plugin's key rule, writes it through the
  // Secrets service, then clears the field. The value is never kept anywhere in this module.
  function save(provider) {
    return run(provider, "saving", async (secrets) => {
      const editor = editors[provider];
      const value = deps.checkValue(editor.Text());
      const stored = await secrets.SetAsync(deps.secretName(provider), value);
      if (stored !== true) {
        throw new Error(t("error.refused"));
      }
      editor.SetText("");
      speech.forgetVoices(provider);
      await secrets.GetAsync(deps.secretName(provider));
      state.stored[provider] = true;
      state.check[provider] = undefined;
      state.balance[provider] = undefined;
    });
  }

  // The user's own provider: its address, its models and, when it needs one, its key.
  function saveCustom() {
    return run(custom.NAME, "saving", async (secrets) => {
      let next;
      try {
        next = custom.parse(addressEditor.Text(), modelsEditor.Text());
      } catch (err) {
        throw new Error(t("custom.error." + err.code));
      }
      const typed = editors.custom.Text().trim();
      const key = typed === "" ? "" : deps.checkValue(typed);
      const before = custom.get().url;
      // A key belongs to the address it was given for: it goes before the new address is in use, or nothing changes.
      if (key !== "" || (before !== "" && custom.originOf(before) !== custom.originOf(next.url))) {
        await secrets.DeleteAsync(deps.secretName(custom.NAME));
        state.stored.custom = false;
      }
      const text = JSON.stringify(next);
      deps.customStore.set(text);
      custom.load(text);
      addressEditor.SetText(next.url);
      modelsEditor.SetText(next.models.join(", "));
      state.check.custom = undefined;
      if (key !== "") {
        if ((await secrets.SetAsync(deps.secretName(custom.NAME), key)) !== true) throw new Error(t("error.refused"));
        editors.custom.SetText("");
        state.stored.custom = true;
      }
    });
  }

  function removeCustom() {
    return run(custom.NAME, "deleting", async (secrets) => {
      await secrets.DeleteAsync(deps.secretName(custom.NAME));
      deps.customStore.set("");
      custom.load("");
      for (const editor of [addressEditor, modelsEditor, editors.custom]) editor.SetText("");
      forget(custom.NAME);
    });
  }

  function remove(provider) {
    return run(provider, "deleting", async (secrets) => {
      await secrets.DeleteAsync(deps.secretName(provider));
      editors[provider].SetText("");
      forget(provider);
      // The one in Bots, if there is one, is in use again.
      if (await secrets.GetAsync(deps.secretName(provider))) state.stored[provider] = true;
    });
  }

  // Bots may have got or lost its key since the last reading.
  function readAgain(provider) {
    const secrets = deps.secrets();
    if (!secrets || !speech.PROVIDERS[provider]) return;
    spawn(async () => {
      const found = Boolean(await secrets.GetAsync(deps.secretName(provider)));
      if (found !== state.stored[provider]) forget(provider);
      state.stored[provider] = found;
      changed.Fire();
    });
  }

  function forget(provider) {
    speech.forgetVoices(provider);
    state.stored[provider] = false;
    state.check[provider] = undefined;
    state.balance[provider] = undefined;
  }

  function askRemove(title, action) {
    afterConfirm(
      {
        title: title,
        body: say("deleteKey.body", "The key cannot be recovered from here."),
        confirmLabel: t("action.delete"),
        cancelLabel: say("panel.approval.cancel", "Cancel"),
      },
      action,
    );
  }

  // Saves or deletes CometAPI's usage token. The value is read from the editor and cleared; it is never kept here.
  function saveUsage() {
    return run("cometapi", "usageSaving", async (secrets) => {
      const value = deps.checkValue(usageEditor.Text());
      const stored = await secrets.SetAsync(usageSecret, value);
      if (stored !== true) {
        throw new Error(t("error.refused"));
      }
      usageEditor.SetText("");
      state.usageStored = true;
      state.balance.cometapi = undefined;
      refreshBalance("cometapi");
    });
  }

  function deleteUsage() {
    return run("cometapi", "usageDeleting", async (secrets) => {
      await secrets.DeleteAsync(usageSecret);
      usageEditor.SetText("");
      state.usageStored = false;
      state.balance.cometapi = undefined;
    });
  }

  // One free GET through lib/check.js over the host Http service, then its status and note; the balance is
  // refreshed after it.
  function runCheck(provider) {
    return run(provider, "checking", async (secrets) => {
      const value = await secrets.GetAsync(deps.secretName(provider));
      if (provider !== custom.NAME && (typeof value !== "string" || value.length === 0)) {
        state.stored[provider] = false;
        state.check[provider] = { status: 0, ok: false, note: t("check.noKey") };
        return;
      }
      const result = await deps.check.checkKey(provider, value, { http: deps.http });
      state.check[provider] = { status: result.status, ok: result.ok, note: result.note };
      if (result.ok) {
        refreshBalance(provider);
      }
    });
  }

  // Downloads: the folder (store value) and the proxy (keyring). Each action returns its promise for the tests.
  function downloadsJob(body) {
    return (async () => {
      if (state.downloadsBusy) {
        return;
      }
      state.downloadsBusy = true;
      state.downloadsError = undefined;
      state.downloadsNote = undefined;
      changed.Fire();
      try {
        await body();
      } catch (err) {
        state.downloadsError = message(err);
      }
      state.downloadsBusy = false;
      changed.Fire();
    })();
  }

  function saveFolder() {
    return downloadsJob(async () => {
      const folder = downloads.setFolder(folderEditor.Text());
      folderEditor.SetText(folder);
      state.downloadsNote = t("downloads.folderSaved");
    });
  }

  function openFolder() {
    return downloadsJob(async () => {
      downloads.reveal(downloads.folder());
    });
  }

  function saveProxy() {
    return downloadsJob(async () => {
      await downloads.setProxy(proxyEditor.Text());
      proxyEditor.SetText("");
      state.proxy = true;
      state.downloadsNote = t("downloads.proxySaved");
    });
  }

  function deleteProxy() {
    return downloadsJob(async () => {
      await downloads.deleteProxy();
      proxyEditor.SetText("");
      state.proxy = false;
      state.downloadsNote = t("downloads.proxyDeleted");
    });
  }

  // Rebuilds the job history from the media files already in the download folder (the callback lives in init.js).
  const rebuild = typeof deps.rebuild === "function" ? deps.rebuild : null;

  function rebuildFolder() {
    return downloadsJob(async () => {
      if (!rebuild) {
        throw new Error("rebuilding from the folder is not available in this host");
      }
      const added = Number(await rebuild()) || 0;
      state.downloadsNote = t("downloads.rebuilt", { count: added });
    });
  }

  // Generation approval: the "approval" store value ("on" by default), kept by init.js through deps.approval.
  // Anything that is not "off" reads as on, so a missing or unreadable value keeps the approval card.
  const approvalSettings = deps.approval || null;
  let approvalMemory = "on";

  function approvalOn() {
    if (approvalSettings && typeof approvalSettings.get === "function") {
      try {
        return approvalSettings.get() !== "off";
      } catch (err) {
        return approvalMemory !== "off";
      }
    }
    return approvalMemory !== "off";
  }

  // Accepts the switch value ("on"/"off") or a boolean. Saves through the store and redraws the page.
  function setApproval(value) {
    const next = value === "off" || value === false ? "off" : "on";
    approvalMemory = next;
    state.generationError = undefined;
    if (approvalSettings && typeof approvalSettings.set === "function") {
      try {
        approvalSettings.set(next);
      } catch (err) {
        state.generationError = message(err);
      }
    }
    changed.Fire();
    return next;
  }

  // The composer pill: the "showComposerPill" store value ("on" by default), kept by init.js through
  // deps.showComposerPill. Anything that is not "off" reads as on, so a missing value keeps the pill shown.
  const showComposerPillSettings = deps.showComposerPill || null;
  let showComposerPillMemory = "on";

  function composerPillOn() {
    if (showComposerPillSettings && typeof showComposerPillSettings.get === "function") {
      try {
        const value = showComposerPillSettings.get();
        return value !== "off" && value !== false;
      } catch (err) {
        return showComposerPillMemory !== "off";
      }
    }
    return showComposerPillMemory !== "off";
  }

  function setComposerPill(value) {
    const next = value === "off" || value === false ? "off" : "on";
    showComposerPillMemory = next;
    state.composerError = undefined;
    if (showComposerPillSettings && typeof showComposerPillSettings.set === "function") {
      try {
        showComposerPillSettings.set(next);
      } catch (err) {
        state.composerError = message(err);
      }
    }
    changed.Fire();
    return next;
  }

  // The composer toolbar indicator: the "showComposerToolbar" store value ("on" by default), kept by
  // init.js through deps.showComposerToolbar. Anything that is not "off" reads as on, so a missing value
  // keeps the indicator shown.
  const showComposerToolbarSettings = deps.showComposerToolbar || null;
  let showComposerToolbarMemory = "on";

  function composerToolbarOn() {
    if (showComposerToolbarSettings && typeof showComposerToolbarSettings.get === "function") {
      try {
        const value = showComposerToolbarSettings.get();
        return value !== "off" && value !== false;
      } catch (err) {
        return showComposerToolbarMemory !== "off";
      }
    }
    return showComposerToolbarMemory !== "off";
  }

  function setComposerToolbar(value) {
    const next = value === "off" || value === false ? "off" : "on";
    showComposerToolbarMemory = next;
    state.composerToolbarError = undefined;
    if (showComposerToolbarSettings && typeof showComposerToolbarSettings.set === "function") {
      try {
        showComposerToolbarSettings.set(next);
      } catch (err) {
        state.composerToolbarError = message(err);
      }
    }
    changed.Fire();
    return next;
  }

  function formatBalance(value) {
    if (typeof value !== "number") {
      return String(value);
    }
    const rounded = Math.round(value * 100) / 100;
    return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function balanceRow(provider) {
    const entry = state.balance[provider];
    let text;
    let color = "text-strong";
    if (!entry || (entry.loading && entry.value === undefined)) {
      text = t("balance.loading");
      color = "text-weak";
    } else if (entry.value !== undefined) {
      text = (deps.balance.IN_USD || []).includes(provider) ? balanceText(provider) : t("balance.credits", { value: formatBalance(entry.value) });
    } else if (entry.closed) {
      text = t("balance.closed");
      color = "text-weak";
    } else {
      text = t("balance.unavailable", { reason: entry.error || "?" });
      color = "status-warning";
    }
    const children = [
      ui.text(text, { size: 12, weight: "medium", color: color }),
      ui.button({
        key: "nyx-balance-refresh-" + provider,
        text: t("action.refresh"),
        variant: "ghost",
        size: "small",
        loading: !!(entry && entry.loading),
        onPress: () => refreshBalance(provider),
      }),
    ];
    return ui.row({ key: "nyx-balance-" + provider, gap: 6, align: "center" }, children);
  }

  // One figure for the list: dollars where the provider counts in dollars, its own credits where it does not.
  function balanceText(provider) {
    const entry = state.balance[provider];
    if (!entry || entry.value === undefined) {
      return "";
    }
    const rate = (deps.balance.IN_USD || []).includes(provider) ? 1 : catalog.USD_PER_CREDIT[provider];
    if (typeof entry.value === "number" && rate) {
      return "$" + (entry.value * rate).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    }
    return t("balance.credits", { value: formatBalance(entry.value) });
  }

  // Native Rune settings cards when the host provides ui.settingsList / ui.settingsRow, with a plain column
  // fallback for minimal stubs that omit those helpers.
  function nativeList(title, rows) {
    if (typeof ui.settingsList === "function") {
      return ui.settingsList(title ? { title: title } : {}, rows);
    }
    return ui.col({ gap: 8 }, title ? [ui.text(title, { size: 13, weight: "semibold", color: "text-strong" }), ...rows] : rows);
  }

  function nativeRow(props, control) {
    if (typeof ui.settingsRow === "function") {
      return control !== undefined ? ui.settingsRow(props, control) : ui.settingsRow(props);
    }
    const items = [];
    if (props && props.title) {
      items.push(ui.text(props.title, { size: 12, color: "text-strong" }));
    }
    if (props && props.description) {
      items.push(ui.text(props.description, { size: 11, color: "text-weak", wrap: true }));
    }
    if (control !== undefined) {
      items.push(control);
    }
    return ui.col({ key: props && props.id ? "nyx-row-" + props.id : undefined, gap: 6 }, items);
  }

  // The OpenCode provider: no key field. One line saying it uses what is connected in OpenCode, the live list of
  // image and video models grouped by providerID, and a Refresh button.
  function openCodeDetails() {
    const models = catalog.listCatalog({ provider: "opencode" });
    const groups = new Map();
    for (const entry of models) {
      const slash = entry.model.indexOf("/");
      const providerID = slash > 0 ? entry.model.slice(0, slash) : "opencode";
      if (!groups.has(providerID)) groups.set(providerID, []);
      groups.get(providerID).push(entry);
    }
    const col = [
      ui.text(
        say(
          "opencode.uses",
          "Nyx Studio uses what you connected in OpenCode. No key is stored here; connect providers in OpenCode's Settings > Providers.",
        ),
        { size: 12, color: "text-weak", wrap: true },
      ),
    ];
    if (state.openCode && state.openCode.error) {
      col.push(ui.text(state.openCode.error, { size: 11, color: "status-warning", wrap: true }));
    }
    if (models.length === 0) {
      col.push(
        ui.text(
          say("opencode.noModels", "OpenCode offers no image or video models right now. Connect a provider in OpenCode, then press Refresh."),
          { size: 12, color: "text-weak", wrap: true },
        ),
      );
    }
    for (const providerID of Array.from(groups.keys())) {
      col.push(ui.text(providerID, { size: 12, weight: "semibold", color: "text-strong" }));
      // One line for each kind: a line for each model would fill the page.
      for (const kind of ["image", "video"]) {
        const names = groups.get(providerID).filter((entry) => entry.kind === kind).map((entry) => entry.model.slice(providerID.length + 1));
        if (names.length === 0) continue;
        const word = kind === "video" ? say("panel.kind.video", "Video") : say("panel.kind.image", "Image");
        col.push(ui.text(word + ": " + names.join(", "), { size: 12, color: "text-base", wrap: true }));
      }
    }
    col.push(
      ui.row({ key: "nyx-opencode-actions", gap: 6, wrap: true }, [
        ui.button({
          key: "nyx-opencode-refresh",
          text: say("action.refresh", "Refresh"),
          variant: "neutral",
          size: "small",
          loading: Boolean(state.openCode && state.openCode.loading),
          onPress: () => refreshOpenCode(),
        }),
      ]),
    );
    return [
      nativeRow(
        {
          id: "opencode",
          title: say("opencode.title", "Models from OpenCode"),
          description: say(
            "opencode.help",
            "Image and video models OpenCode offers now, grouped by the provider they come from.",
          ),
        },
        ui.col({ key: "nyx-section-opencode", gap: 6, w: 420 }, col),
      ),
    ];
  }

  // What the free check found: one clear sentence, and below it what the provider said when that adds something.
  function checkLines(result) {
    if (result === undefined) return [];
    const code = result.ok ? "" : trouble.codeOf("HTTP " + result.status + " " + result.note);
    const plain = result.ok && /^accepted: /.test(result.note);
    const lines = [];
    const missing = result.ok ? /its list does not have: (.*)$/.exec(result.note) : null;
    if (missing) return [ui.text(t("custom.missing", { models: missing[1] }), { size: 12, color: "status-warning", wrap: true })];
    if (result.ok) lines.push(ui.text(t("check.good"), { size: 12, color: "status-success", wrap: true }));
    else if (code) lines.push(ui.text(t("trouble." + code), { size: 12, color: "status-warning", wrap: true }));
    if (result.note && !plain) lines.push(ui.text(result.note, { size: 11, color: "text-weaker", wrap: true }));
    return lines;
  }

  function customDetails() {
    const name = custom.NAME;
    const configured = custom.ready();
    const error = state.error[name];
    const button = (id, text, variant, flag, onPress) =>
      ui.button({ key: "nyx-" + id + "-custom", text: t(text), variant: variant, size: "small", loading: state[flag][name] === true, onPress: onPress });
    const field = (id, label, editor, more) =>
      ui.field(Object.assign({ key: "nyx-field-custom" + id, editor: editor, label: t(label), onSubmit: () => saveCustom() }, more));
    const col = [
      field("", "custom.key", editors.custom, { secure: true, placeholder: t(state.stored.custom === true ? "field.replace" : "field.placeholder") }),
      ui.row({ key: "nyx-actions-custom", gap: 6, wrap: true }, [
        button("save", "action.save", "contrast", "saving", () => saveCustom()),
        configured ? button("check", "action.check", "neutral", "checking", () => runCheck(name)) : null,
        configured
          ? button("delete", "action.delete", "ghost", "deleting", () =>
              askRemove(say("deleteKey.title", "Delete the key?", { provider: t("provider.custom") }), removeCustom))
          : null,
      ].filter(Boolean)),
    ];
    if (error !== undefined) col.push(ui.text(error, { size: 11, color: "status-danger", wrap: true }));
    col.push(...checkLines(state.check[name]));
    const row = (id, children) =>
      nativeRow({ id: "custom-" + id, title: t("custom." + id), description: t("custom." + id + ".help") }, ui.col({ key: "nyx-section-custom-" + id, gap: 6, w: 280 }, children));
    return [
      row("address", [field("-address", "custom.address", addressEditor, { placeholder: "https://example.com/v1" })]),
      row("models", [field("-models", "custom.models", modelsEditor, { placeholder: "flux-dev, qwen-image" })]),
      row("key", col),
    ];
  }

  // The rows of the provider that is open.
  function details(provider) {
    if (provider === "opencode") {
      return openCodeDetails();
    }
    if (provider === custom.NAME) {
      return customDetails();
    }
    const configured = state.stored[provider] === true;
    const borrowed = configured && typeof deps.fromBots === "function" && deps.fromBots(provider);
    const error = state.error[provider];
    const result = state.check[provider];
    const rightCol = [
      ui.field({
        key: "nyx-field-" + provider,
        editor: editors[provider],
        secure: true,
        label: t("field.key"),
        placeholder: configured && !borrowed ? t("field.replace") : t("field.placeholder"),
        invalid: error !== undefined,
        onSubmit: () => save(provider),
      }),
      ui.row({ key: "nyx-actions-" + provider, gap: 6, wrap: true }, [
        ui.button({
          key: "nyx-save-" + provider,
          text: t("action.save"),
          variant: "contrast",
          size: "small",
          loading: state.saving[provider] === true,
          onPress: () => save(provider),
        }),
        !configured && typeof deps.openLink === "function"
          ? ui.button({
              key: "nyx-get-" + provider,
              text: t("action.getKey"),
              variant: "ghost",
              size: "small",
              icon: "square-arrow-top-right",
              onPress: () => deps.openLink(KEY_PAGES[provider]),
            })
          : null,
        !configured ? null : ui.button({
          key: "nyx-check-" + provider,
          text: t("action.check"),
          variant: "neutral",
          size: "small",
          loading: state.checking[provider] === true,
          onPress: () => runCheck(provider),
        }),
        !configured || borrowed ? null : ui.button({
          key: "nyx-delete-" + provider,
          text: t("action.delete"),
          variant: "ghost",
          size: "small",
          loading: state.deleting[provider] === true,
          onPress: () =>
            askRemove(say("deleteKey.title", "Delete the key?", { provider: t("provider." + provider) }), () => remove(provider)),
        }),
      ].filter(Boolean)),
    ];
    if (error !== undefined) {
      rightCol.push(ui.text(error, { size: 11, color: "status-danger", wrap: true }));
    }
    rightCol.push(...checkLines(result));
    const rows = [];
    rows.push(
      nativeRow(
        { id: provider + "-key", title: t("field.key"), description: borrowed ? t("field.fromBots") : t("field.help", { provider: provider }) },
        ui.col({ key: "nyx-section-" + provider, gap: 6, w: 280 }, rightCol),
      ),
    );
    if (provider === "cometapi" && usageSecret) {
      const stored = state.usageStored === true;
      rows.push(
        nativeRow(
          { id: "cometapi-usage", title: t("usage.field"), description: t("usage.help") },
          ui.col({ key: "nyx-usage-section-cometapi", gap: 6, w: 280 }, [
            ui.field({
              key: "nyx-field-usage-cometapi",
              editor: usageEditor,
              secure: true,
              label: t("usage.field"),
              placeholder: t("field.placeholder"),
              onSubmit: () => saveUsage(),
            }),
            ui.row({ key: "nyx-usage-actions-cometapi", gap: 6, wrap: true }, [
              ui.button({
                key: "nyx-usage-save-cometapi",
                text: t("action.save"),
                variant: "contrast",
                size: "small",
                loading: state.usageSaving.cometapi === true,
                onPress: () => saveUsage(),
              }),
              ui.button({
                key: "nyx-usage-delete-cometapi",
                text: t("action.delete"),
                variant: "ghost",
                size: "small",
                loading: state.usageDeleting.cometapi === true,
                disabled: !stored,
                onPress: () =>
                  askRemove(say("deleteKey.title", "Delete the key?", { provider: t("usage.field") }), () => deleteUsage()),
              }),
            ]),
            ui.text(stored ? t("usage.configured") : t("usage.notConfigured"), {
              size: 12,
              weight: stored ? "medium" : undefined,
              color: stored ? "status-success" : "text-weak",
            }),
          ]),
        ),
      );
    }
    if (configured && hasBalance(provider)) {
      rows.push(
        nativeRow(
          { id: provider + "-balance", title: say("balance.label", "Balance") },
          balanceRow(provider),
        ),
      );
    }
    // With no key nothing runs here, so there is no model to choose yet.
    if (deps.defaultsStore && typeof ui.select === "function" && configured) {
      const defs = defaultsMod.normalize(deps.defaultsStore.get());
      for (const kind of providers.KINDS) {
        const choices = defaultsMod.providerChoices(provider, kind);
        const current = (defs.byProvider[provider] && defs.byProvider[provider][kind]) || "";
        // A choice of one is no choice.
        if (choices.length < 2 && !current) continue;
        const opts = [{ value: "", label: say("defaults.auto", "Automatic (first available)") }].concat(choices);
        rows.push(
          nativeRow(
            { id: provider + "-default-" + kind, title: say("defaults.provider." + kind, "Default " + kind + " model") },
            ui.select({
              key: "nyx-default-" + provider + "-" + kind,
              value: current,
              options: opts,
              onChange: (ev) => {
                const chosen = ev && typeof ev.value === "string" ? ev.value : "";
                const next = defaultsMod.setForProvider(defaultsMod.normalize(deps.defaultsStore.get()), provider, kind, chosen);
                deps.defaultsStore.set(JSON.stringify(next));
                changed.Fire();
              },
            }),
          ),
        );
      }
    }
    return rows;
  }

  // What can be used now: OpenCode uses what is connected there, and the user's own provider may need no key.
  function isReady(provider) {
    if (provider === custom.NAME) return custom.ready();
    return state.stored[provider] === true || provider === "opencode";
  }

  function badge(text, variant) {
    return typeof ui.badge === "function" ? ui.badge({ text: text, variant: variant, standard: true }) : ui.text(text, { size: 12 });
  }

  // One provider in the list: what it is for, whether it is ready, what is left in it, and a button that opens it.
  function providerRow(provider) {
    const ready = isReady(provider);
    const open = openProvider === provider;
    const failed = state.error[provider] !== undefined || Boolean(state.balance[provider] && state.balance[provider].error && ready);
    const money = ready && hasBalance(provider) ? balanceText(provider) : "";
    const control = [];
    if (money) {
      control.push(ui.text(money, { size: 12, weight: "medium", color: "text-strong", noWrap: true, tabular: true }));
    }
    // The list it is in already says that it is ready, so only what stands out gets a badge.
    if (failed) {
      control.push(badge(t("provider.review"), "warning"));
    }
    control.push(
      ui.button({
        key: "nyx-open-" + provider,
        text: t(open ? "action.close" : ready ? "action.manage" : provider === custom.NAME ? "action.add" : "action.addKey"),
        variant: open ? "ghost" : "neutral",
        size: "small",
        pressed: open,
        onPress: () => {
          openProvider = open ? "" : provider;
          if (!open) readAgain(provider);
          changed.Fire();
        },
      }),
    );
    return nativeRow(
      { id: provider, title: t("provider." + provider), description: t("provider.about." + provider) },
      ui.row({ key: "nyx-provider-" + provider, gap: 10, align: "center", shrink: false }, control),
    );
  }

  function providersTab() {
    const list = (title, names) => {
      if (!names.length) return [];
      const rows = [];
      for (const provider of names) {
        rows.push(providerRow(provider));
        if (openProvider === provider) rows.push(...details(provider));
      }
      return [nativeList(title, rows)];
    };
    const yours = providers.PROVIDERS.filter(isReady);
    const rest = providers.PROVIDERS.filter((provider) => !isReady(provider));
    return [
      ui.text(t("page.intro"), { size: 12, color: "text-weak", wrap: true }),
      ...list(t("providers.yours"), yours),
      ...list(yours.length ? t("providers.more") : t("providers.none"), rest),
    ];
  }

  function downloadsSection() {
    const folderCol = [
      ui.field({
        key: "nyx-downloads-folder",
        editor: folderEditor,
        label: t("downloads.folder"),
        placeholder: t("downloads.folderPlaceholder"),
        onSubmit: () => saveFolder(),
      }),
      ui.row({ key: "nyx-downloads-folder-actions", gap: 6, wrap: true }, [
        ui.button({
          key: "nyx-downloads-folder-save",
          text: t("action.save"),
          variant: "contrast",
          size: "small",
          loading: state.downloadsBusy,
          onPress: () => saveFolder(),
        }),
        ui.button({
          key: "nyx-downloads-folder-open",
          text: t("downloads.open"),
          variant: "neutral",
          size: "small",
          disabled: !downloads.folder(),
          onPress: () => openFolder(),
        }),
      ]),
    ];
    if (state.downloadsError !== undefined) {
      folderCol.push(ui.text(state.downloadsError, { size: 11, color: "status-danger", wrap: true }));
    } else if (state.downloadsNote !== undefined) {
      folderCol.push(ui.text(state.downloadsNote, { size: 11, color: "text-weaker", wrap: true }));
    }
    const proxyCol = [
      ui.field({
        key: "nyx-downloads-proxy",
        editor: proxyEditor,
        secure: true,
        label: t("downloads.proxy"),
        placeholder: "http://host:port",
        onSubmit: () => saveProxy(),
      }),
      ui.row({ key: "nyx-downloads-proxy-actions", gap: 6, wrap: true }, [
        ui.button({
          key: "nyx-downloads-proxy-save",
          text: t("action.save"),
          variant: "contrast",
          size: "small",
          loading: state.downloadsBusy,
          onPress: () => saveProxy(),
        }),
        ui.button({
          key: "nyx-downloads-proxy-delete",
          text: t("action.delete"),
          variant: "ghost",
          size: "small",
          disabled: state.proxy !== true,
          onPress: () => deleteProxy(),
        }),
      ]),
      ui.text(state.proxy === true ? t("downloads.proxyOn") : t("downloads.proxyOff"), {
        size: 12,
        color: state.proxy === true ? "status-success" : "text-weak",
      }),
    ];
    return nativeList("", [
      nativeRow(
        {
          id: "downloads",
          title: t("downloads.folder"),
          description: t("downloads.folderHelp"),
        },
        ui.col({ key: "nyx-section-downloads", gap: 6, w: 280 }, folderCol),
      ),
      nativeRow(
        { id: "downloads-rebuild", title: t("downloads.history"), description: t("downloads.historyHelp") },
        ui.button({
          key: "nyx-downloads-rebuild",
          text: t("downloads.rebuild"),
          variant: "neutral",
          size: "small",
          disabled: !downloads.folder() || state.downloadsBusy || !rebuild,
          onPress: () => rebuildFolder(),
        }),
      ),
      nativeRow(
        {
          id: "downloads-proxy",
          title: t("downloads.proxy"),
          description: t("downloads.proxyHelp"),
        },
        ui.col({ key: "nyx-section-proxy", gap: 6, w: 280 }, proxyCol),
      ),
    ]);
  }

  // Generation: the approval switch. On (the default) a generation first becomes a card the user approves or
  // cancels, and nothing is charged until Generate is pressed; off lets the agent generate directly.
  // The composer pill switch hides the pill above the composer; its show returns null at once, no restart.
  // The composer toolbar switch hides the "Nyx: N running" indicator; its render returns null at once.
  // Interface: what Nyx Studio adds around the composer, each with its own switch. First on the page and
  // drawn even without the OS keyring, so the switches are always where the user looks for them.
  function interfaceSection() {
    const pillOn = composerPillOn();
    const pillText = say("composer.pill", "Show the Nyx Studio pill above the composer");
    const pillHelp = say(
      "composer.pillHelp",
      "Adds a pill above each session's composer that opens the Nyx Studio panel. Turn it off to hide it; the commands, menus and panel stay available.",
    );
    const toolbarOn = composerToolbarOn();
    const toolbarText = say("composer.toolbarSwitch", "Show the Nyx Studio running indicator in the composer toolbar");
    const toolbarHelp = say(
      "composer.toolbarSwitchHelp",
      "Shows Nyx: N running in the composer toolbar while at least one job is in progress. Turn it off to hide it; jobs keep running and the panel stays available.",
    );
    const rows = [
      nativeRow(
        { id: "interface", title: pillText, description: pillHelp },
        ui.switch({
          key: "nyx-composer-pill-switch",
          label: pillText,
          checked: pillOn,
          onChange: (event) => {
            if (event && typeof event.checked === "boolean") {
              setComposerPill(event.checked);
            } else {
              setComposerPill(!pillOn);
            }
          },
        }),
      ),
      nativeRow(
        { id: "interface-toolbar", title: toolbarText, description: toolbarHelp },
        ui.switch({
          key: "nyx-composer-toolbar-switch",
          label: toolbarText,
          checked: toolbarOn,
          onChange: (event) => {
            if (event && typeof event.checked === "boolean") {
              setComposerToolbar(event.checked);
            } else {
              setComposerToolbar(!toolbarOn);
            }
          },
        }),
      ),
    ];
    if (state.composerError !== undefined) {
      rows.push(ui.text(state.composerError, { size: 11, color: "status-danger", wrap: true }));
    }
    if (state.composerToolbarError !== undefined) {
      rows.push(ui.text(state.composerToolbarError, { size: 11, color: "status-danger", wrap: true }));
    }
    return nativeList(say("interface.title", "Interface"), rows);
  }

  // A plain on/off setting kept by init.js as { get, set }.
  function toggleRow(id, store, title, help) {
    const on = store.get() !== "off";
    return nativeRow(
      { id: id, title: title, description: help },
      ui.switch({
        key: "nyx-" + id + "-switch",
        label: title,
        checked: on,
        onChange: (event) => {
          store.set((event && typeof event.checked === "boolean" ? event.checked : !on) ? "on" : "off");
          changed.Fire();
        },
      }),
    );
  }

  // What the chat and its agent get to know of a generation.
  function chatSection() {
    const rows = [];
    if (deps.chatGallery) {
      rows.push(toggleRow("chat-gallery", deps.chatGallery, t("chat.gallery"), t("chat.galleryHelp")));
    }
    if (deps.chatStyle && typeof ui.select === "function") {
      const now = deps.chatStyle.get();
      rows.push(
        nativeRow(
          { id: "chat-style", title: t("chat.style"), description: t("chat.style." + now + ".help") },
          ui.select({
            key: "nyx-chat-style",
            value: now,
            options: inlineMod.STYLES.map((id) => ({ value: id, label: t("chat.style." + id) })),
            onChange: (event) => {
              deps.chatStyle.set(event && typeof event.value === "string" ? event.value : now);
              changed.Fire();
            },
          }),
        ),
      );
    }
    if (deps.agentNotice) {
      rows.push(toggleRow("agent-notice", deps.agentNotice, t("chat.notice"), t("chat.noticeHelp")));
    }
    return rows.length > 0 ? nativeList(t("chat.title"), rows) : null;
  }

  function generationSection() {
    const on = approvalOn();
    const approveText = say("generation.approve", "Approve each generation");
    const approveHelp = say(
      "generation.help",
      "Shows a card with Generate and Cancel before anything is charged. It applies to the composer and to the agent. Turn it off to generate at once.",
    );
    const rows = [
      nativeRow(
        { id: "generation", title: approveText, description: approveHelp },
        ui.switch({
          key: "nyx-approval-switch",
          label: approveText,
          checked: on,
          onChange: (event) => {
            if (event && typeof event.checked === "boolean") {
              setApproval(event.checked);
            } else {
              setApproval(!on);
            }
          },
        }),
      ),
    ];
    if (state.generationError !== undefined) {
      rows.push(ui.text(state.generationError, { size: 11, color: "status-danger", wrap: true }));
    }
    return nativeList(say("generation.title", "Generation"), rows);
  }

  function defaultsSection() {
    if (!deps.defaultsStore || typeof ui.select !== "function") {
      return null;
    }
    const defs = defaultsMod.normalize(deps.defaultsStore.get());
    const rows = [];
    for (const kind of providers.KINDS) {
      const choices = defaultsMod.globalChoices(kind);
      if (!choices.length) continue;
      const cur = defs.global[kind] ? defs.global[kind].provider + "::" + defs.global[kind].model : "";
      // Only what a stored key can run, and the one already chosen. With no key at all, everything.
      const usable = (c) => isReady(c.provider);
      const some = providers.PROVIDERS.some((provider) => usable({ provider: provider }));
      const opts = [{ value: "", label: say("defaults.auto", "Automatic (first available)") }].concat(
        choices.filter((c) => !some || usable(c) || c.value === cur).map((c) => ({ value: c.value, label: t("provider." + c.provider) + " · " + c.model })),
      );
      rows.push(
        nativeRow(
          { id: "defaults-" + kind, title: t("models." + kind), description: t("models." + kind + "Help") },
          ui.select({
            key: "nyx-default-global-" + kind,
            value: cur,
            options: opts,
            onChange: (ev) => {
              const raw = ev && typeof ev.value === "string" ? ev.value : "";
              const [prov, mod] = raw ? raw.split("::") : ["", ""];
              const next = defaultsMod.setGlobal(defaultsMod.normalize(deps.defaultsStore.get()), kind, prov || "", mod || "");
              deps.defaultsStore.set(JSON.stringify(next));
              changed.Fire();
            },
          }),
        ),
      );
    }
    return rows.length ? nativeList("", rows) : null;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The tabs. `open` is remembered while the window lives; search opens the tab of what it reveals, once.

  let tab = "providers";
  let openProvider = "";
  let lastTarget;

  function tabOf(id) {
    if (providers.PROVIDERS.includes(id)) return "providers";
    if (/^defaults/.test(id)) return "models";
    if (/^downloads/.test(id)) return "downloads";
    return "general";
  }

  function follow(target) {
    if (target === lastTarget) {
      return;
    }
    lastTarget = target;
    if (typeof target === "string" && entries.some((entry) => entry.id === target)) {
      tab = tabOf(target);
      if (tab === "providers") openProvider = target;
    }
  }

  function tabs() {
    return [
      { id: "providers", label: t("tab.providers"), body: providersTab },
      { id: "models", label: t("tab.models"), body: () => [ui.text(t("models.intro"), { size: 12, color: "text-weak", wrap: true }), defaultsSection()] },
      downloads ? { id: "downloads", label: t("tab.downloads"), body: () => [downloadsSection()] } : null,
      { id: "general", label: t("tab.general"), body: () => [generationSection(), chatSection(), interfaceSection()].filter(Boolean) },
    ].filter(Boolean);
  }

  // Everything the page draws: the signal covers this module's state, the rest is what other windows can change.
  function version() {
    return [
      changed.Version(),
      deps.chatGallery ? deps.chatGallery.get() : "",
      deps.chatStyle ? deps.chatStyle.get() : "",
      deps.agentNotice ? deps.agentNotice.get() : "",
      fields.versionOf(Object.keys(editors).map((provider) => editors[provider]).concat(folderEditor, proxyEditor, usageEditor)),
      tab,
      openProvider,
      typeof deps.look === "function" ? deps.look() : "",
      deps.secrets() ? "keyring" : "",
      downloads ? downloads.folder() : "",
      approvalOn(),
      composerPillOn(),
      composerToolbarOn(),
      deps.defaultsStore ? deps.defaultsStore.get() : "",
      state.openCode ? (state.openCode.loading ? "loading" : state.openCode.error || "ready") : "",
      catalog.openCodeModels().map((one) => one.kind + ":" + one.model).join(","),
    ].join("|");
  }

  function render(view, props) {
    follow(props && typeof props === "object" ? props.target : undefined);
    if (deps.secrets()) {
      askStatus();
    }
    return view && typeof view.Memo === "function" ? view.Memo("nyx-media-settings", version(), build) : build();
  }

  function build() {
    if (!deps.secrets()) {
      return ui.col({ key: "nyx-media-settings", gap: 16, pb: 24 }, [
        interfaceSection(),
        ui.text(t("page.unavailable"), { size: 12, color: "status-danger", wrap: true }),
      ]);
    }
    const all = tabs();
    const shown = all.find((item) => item.id === tab) || all[0];
    return ui.col({ key: "nyx-media-settings", w: "full", gap: 16, pb: 24 }, [
      ui.row(
        { key: "nyx-tabs", w: "full", gap: 4, wrap: true },
        all.map((item) =>
          ui.button({
            key: "nyx-tab-" + item.id,
            text: item.label,
            size: "small",
            variant: item === shown ? "primary" : "ghost",
            pressed: item === shown,
            onPress: () => {
              tab = item.id;
              changed.Fire();
            },
          }),
        ),
      ),
      // A key of its own: the rows of one tab never turn into those of another.
      ui.col({ key: "nyx-tab-body-" + shown.id, w: "full", gap: 16 }, shown.body().filter(Boolean)),
    ]);
  }

  const entries = [{ id: "interface", title: say("interface.title", "Interface") }];
  if (downloads) {
    entries.push({ id: "downloads", title: t("downloads.title") });
  }
  entries.push({ id: "generation", title: say("generation.title", "Generation") });
  if (deps.defaultsStore) {
    entries.push({ id: "defaults-image", title: t("defaults.title") });
  }
  for (const provider of providers.PROVIDERS) {
    entries.push({ id: provider, title: t("provider." + provider) });
  }

  return {
    t: t,
    render: render,
    entries: entries,
    refreshBalance: refreshBalance,
    // Whether a key is stored, as last read; the first question also asks for the reading.
    hasKey: (provider) => {
      if (deps.secrets()) {
        askStatus();
      }
      return isReady(provider);
    },
    // Whether there is no key for sure: before the keyring has answered nothing is ruled out.
    lacksKey: (provider) => {
      if (!deps.secrets()) return true;
      if (provider === custom.NAME) return !custom.ready();
      askStatus();
      return state.stored[provider] === false;
    },
    // Opens on one provider the next time it is drawn.
    show: (provider) => {
      tab = "providers";
      if (providers.PROVIDERS.includes(provider)) openProvider = provider;
      changed.Fire();
    },
    // A key deleted by the agent's tool.
    keyDeleted: (provider, left) => {
      forget(provider);
      if (left) state.stored[provider] = true;
      changed.Fire();
    },
    // For tests.
    _actions: { save, remove, saveCustom, removeCustom, runCheck, saveFolder, saveProxy, deleteProxy, openFolder, rebuildFolder, saveUsage, deleteUsage, setApproval, setComposerPill, setComposerToolbar, refreshOpenCode },
    _state: state,
    _customEditors: { address: addressEditor, models: modelsEditor, key: editors.custom },
  };
}

module.exports = { create: create };
