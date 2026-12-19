"use strict";

// The Settings › Nyx Media page.
//
// Per provider: a secure key field, Save, the stored status, Delete, Check and, for reAPI and CometAPI, the account
// balance. The balance is read when the page first shows a configured provider, on Refresh, after Check, and after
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

function create(ctx, deps) {
  const providers = deps.providers;
  const changed = ctx.CreateSignal();
  const editors = {};
  for (const provider of providers.PROVIDERS) {
    editors[provider] = ctx.CreateEditor("");
  }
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
  function say(key, fallback) {
    try {
      const text = t(key);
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
      try {
        const value = await secrets.GetAsync(deps.secretName(provider));
        configured = typeof value === "string" && value.length > 0;
      } catch (err) {
        state.error[provider] = t("error.keyring");
      }
      state.reading[provider] = false;
      state.stored[provider] = configured;
      changed.Fire();
    });
  }

  function wantStatus() {
    for (const provider of providers.PROVIDERS) {
      if (state.stored[provider] === undefined && state.reading[provider] !== true) {
        readStatus(provider);
      }
      if (state.stored[provider] === true && hasBalance(provider) && state.balance[provider] === undefined) {
        refreshBalance(provider);
      }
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
    entry.promise = (async () => {
      try {
        const value = secretName ? await secrets.GetAsync(secretName) : null;
        if (typeof value !== "string" || value.length === 0) {
          state.balance[provider] = {
            loading: false,
            error: t(isCometApi ? "balance.noUsageToken" : "check.noKey"),
          };
        } else {
          const result = await deps.balance.fetchBalance(provider, value, { http: deps.http });
          state.balance[provider] = result.ok
            ? { loading: false, value: result.balance }
            : { loading: false, value: entry.value, error: result.error };
        }
      } catch (err) {
        state.balance[provider] = { loading: false, value: entry.value, error: message(err) };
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
      state.stored[provider] = true;
      state.check[provider] = undefined;
      state.balance[provider] = undefined;
    });
  }

  function remove(provider) {
    return run(provider, "deleting", async (secrets) => {
      await secrets.DeleteAsync(deps.secretName(provider));
      editors[provider].SetText("");
      state.stored[provider] = false;
      state.check[provider] = undefined;
      state.balance[provider] = undefined;
    });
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
      if (typeof value !== "string" || value.length === 0) {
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
      text = t("balance.value", { value: formatBalance(entry.value) });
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

  function section(provider) {
    const configured = state.stored[provider] === true;
    const error = state.error[provider];
    const result = state.check[provider];
    const children = [
      ui.text(t("provider." + provider), { size: 13, weight: "semibold", color: "text-strong" }),
      ui.field({
        key: "nyx-field-" + provider,
        editor: editors[provider],
        secure: true,
        label: t("field.key"),
        placeholder: t("field.placeholder"),
        help: t("field.help", { provider: provider }),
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
        ui.button({
          key: "nyx-check-" + provider,
          text: t("action.check"),
          variant: "neutral",
          size: "small",
          loading: state.checking[provider] === true,
          disabled: !configured,
          onPress: () => runCheck(provider),
        }),
        ui.button({
          key: "nyx-delete-" + provider,
          text: t("action.delete"),
          variant: "ghost",
          size: "small",
          loading: state.deleting[provider] === true,
          disabled: !configured,
          onPress: () => remove(provider),
        }),
      ]),
      ui.row({ key: "nyx-status-" + provider, gap: 6, align: "center" }, [
        ui.text(configured ? t("status.configured") : t("status.notConfigured"), {
          size: 12,
          weight: configured ? "medium" : undefined,
          color: configured ? "status-success" : "text-weak",
        }),
      ]),
    ];
    if (provider === "cometapi" && usageSecret) {
      children.push(usageSection());
    }
    if (configured && hasBalance(provider)) {
      children.push(balanceRow(provider));
    }
    if (error !== undefined) {
      children.push(ui.text(error, { size: 11, color: "status-danger", wrap: true }));
    }
    if (result !== undefined) {
      if (typeof result.status === "number" && result.status > 0) {
        children.push(
          ui.text(t("check.status", { status: result.status }), {
            size: 11,
            color: result.ok ? "text-weak" : "status-warning",
          }),
        );
      }
      if (typeof result.note === "string" && result.note !== "") {
        children.push(ui.text(result.note, { size: 11, color: "text-weaker", wrap: true }));
      }
    }
    return ui.col({ key: "nyx-section-" + provider, gap: 8 }, children);
  }

  // The CometAPI balance token: its own secure field, Save and Delete, and a status word.
  function usageSection() {
    const stored = state.usageStored === true;
    return ui.col({ key: "nyx-usage-section-cometapi", gap: 6 }, [
      ui.field({
        key: "nyx-field-usage-cometapi",
        editor: usageEditor,
        secure: true,
        label: t("usage.field"),
        placeholder: t("field.placeholder"),
        help: t("usage.help"),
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
          onPress: () => deleteUsage(),
        }),
      ]),
      ui.text(stored ? t("usage.configured") : t("usage.notConfigured"), {
        size: 12,
        weight: stored ? "medium" : undefined,
        color: stored ? "status-success" : "text-weak",
      }),
    ]);
  }

  function downloadsSection() {
    const children = [
      ui.text(t("downloads.title"), { size: 13, weight: "semibold", color: "text-strong" }),
      ui.text(t("downloads.intro"), { size: 11, color: "text-weak", wrap: true }),
      ui.text("{1}{2}", { size: 12, weight: "medium", color: "text-strong", wrap: true }, say("downloads.current", "Saving to: "), downloads.folder() || "—"),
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
        ui.button({
          key: "nyx-downloads-rebuild",
          text: t("downloads.rebuild"),
          variant: "neutral",
          size: "small",
          disabled: !downloads.folder() || state.downloadsBusy || !rebuild,
          onPress: () => rebuildFolder(),
        }),
      ]),
      ui.field({
        key: "nyx-downloads-proxy",
        editor: proxyEditor,
        secure: true,
        label: t("downloads.proxy"),
        placeholder: "http://host:port",
        help: t("downloads.proxyHelp"),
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
    if (state.downloadsError !== undefined) {
      children.push(ui.text(state.downloadsError, { size: 11, color: "status-danger", wrap: true }));
    } else if (state.downloadsNote !== undefined) {
      children.push(ui.text(state.downloadsNote, { size: 11, color: "text-weaker", wrap: true }));
    }
    return ui.col({ key: "nyx-section-downloads", gap: 8 }, children);
  }

  // Generation: the approval switch. On (the default) a generation first becomes a card the user approves or
  // cancels, and nothing is charged until Generate is pressed; off lets the agent generate directly.
  // The composer pill switch hides the pill above the composer; its show returns null at once, no restart.
  // The composer toolbar switch hides the "Nyx: N running" indicator; its render returns null at once.
  // Interface: what Nyx Media adds around the composer, each with its own switch. First on the page and
  // drawn even without the OS keyring, so the switches are always where the user looks for them.
  function interfaceSection() {
    const pillOn = composerPillOn();
    const pillText = say("composer.pill", "Show the Nyx Media pill above the composer");
    const toolbarOn = composerToolbarOn();
    const toolbarText = say("composer.toolbarSwitch", "Show the Nyx Media running indicator in the composer toolbar");
    const children = [
      ui.text(say("interface.title", "Interface"), { size: 13, weight: "semibold", color: "text-strong" }),
      ui.row({ key: "nyx-composer-pill-row", gap: 8, align: "center" }, [
        ui.box({ grow: 1, shrink: true, minW: 0 }, [ui.text(pillText, { size: 12, color: "text-strong" })]),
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
      ]),
      ui.text(
        say(
          "composer.pillHelp",
          "Adds a pill above each session's composer that opens the Nyx Media panel. Turn it off to hide it; the commands, menus and panel stay available.",
        ),
        {
          size: 11,
          color: "text-weak",
          wrap: true,
        },
      ),
      ui.row({ key: "nyx-composer-toolbar-row", gap: 8, align: "center" }, [
        ui.box({ grow: 1, shrink: true, minW: 0 }, [ui.text(toolbarText, { size: 12, color: "text-strong" })]),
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
      ]),
      ui.text(
        say(
          "composer.toolbarSwitchHelp",
          "Shows Nyx: N running in the composer toolbar while at least one job is in progress. Turn it off to hide it; jobs keep running and the panel stays available.",
        ),
        {
          size: 11,
          color: "text-weak",
          wrap: true,
        },
      ),
    ];
    return ui.col({ key: "nyx-interface", gap: 8 }, children);
  }

  function generationSection() {
    const on = approvalOn();
    const approveText = say("generation.approve", "Approve each generation");
    const children = [
      ui.text(say("generation.title", "Generation"), { size: 13, weight: "semibold", color: "text-strong" }),
      ui.row({ key: "nyx-generation-approval-row", gap: 8, align: "center" }, [
        ui.box({ grow: 1, shrink: true, minW: 0 }, [ui.text(approveText, { size: 12, color: "text-strong" })]),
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
      ]),
      ui.text(say("generation.help", "Shows a card with Generate and Cancel before anything is charged. Turn it off to let the agent generate directly with confirmSpend."), {
        size: 11,
        color: "text-weak",
        wrap: true,
      }),
    ];
    if (state.composerError !== undefined) {
      children.push(ui.text(state.composerError, { size: 11, color: "status-danger", wrap: true }));
    }
    if (state.composerToolbarError !== undefined) {
      children.push(ui.text(state.composerToolbarError, { size: 11, color: "status-danger", wrap: true }));
    }
    if (state.generationError !== undefined) {
      children.push(ui.text(state.generationError, { size: 11, color: "status-danger", wrap: true }));
    }
    return ui.col({ key: "nyx-section-generation", gap: 8 }, children);
  }

  function render(_view) {
    // Read the signal so the page redraws as a read, a save, a delete, a check or a balance lands.
    const _ = changed.Version();
    if (!deps.secrets()) {
      return ui.col({ key: "nyx-media-settings", gap: 16, pb: 24 }, [
        interfaceSection(),
        ui.text(t("page.unavailable"), { size: 12, color: "status-danger", wrap: true }),
      ]);
    }
    wantStatus();
    // Where the generations are saved comes first, then how a generation is approved, then the provider keys.
    const children = [ui.text(t("page.intro"), { size: 12, color: "text-weak", wrap: true }), interfaceSection()];
    if (downloads) {
      children.push(downloadsSection());
    }
    children.push(generationSection());
    for (const provider of providers.PROVIDERS) {
      children.push(section(provider));
    }
    return ui.col({ key: "nyx-media-settings", gap: 16, pb: 24 }, children);
  }

  const entries = [{ id: "interface", title: say("interface.title", "Interface") }];
  if (downloads) {
    entries.push({ id: "downloads", title: t("downloads.title") });
  }
  entries.push({ id: "generation", title: say("generation.title", "Generation") });
  for (const provider of providers.PROVIDERS) {
    entries.push({ id: provider, title: t("provider." + provider) });
  }

  return {
    t: t,
    render: render,
    entries: entries,
    refreshBalance: refreshBalance,
    // For tests.
    _actions: { save, remove, runCheck, saveFolder, saveProxy, deleteProxy, openFolder, rebuildFolder, saveUsage, deleteUsage, setApproval, setComposerPill, setComposerToolbar },
    _state: state,
  };
}

module.exports = { create: create };
