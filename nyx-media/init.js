// nyx-media, milestone 6: the API keys, the request builders, a free key check over the network, a Settings
// page where each key is pasted once, and the generation path.
//
// Generation is the only billable surface: nyx_media_generate sends ONE POST. With "Approve each generation"
// on (the default, the "approval" store) it sends nothing first: it stores a draft and returns an approval card,
// and the POST happens only when the user presses Generate on that card (lib/panel.js calls back into the
// approve dep below). With approval off, the old guard applies: the POST is sent only when confirmSpend is the
// boolean true. nyx_media_job_status reads a job with ONE GET and never waits. Neither downloads a file.
// The tool call budget of the host (30 to 45 s) is why a create returns immediately.
//
// Settings › Nyx Media (lib/settings.js): one section per provider with a secure field, Save, the stored
// status, Delete and Check. It writes through the same Secrets calls, names and value rule as the tools
// below, and the value is never displayed.
//
// Tools on the app's client MCP server:
// - nyx_media_key_status / nyx_media_delete_key: the OS keyring through Rune's Secrets service, namespaced per
//   plugin. A value is checked and deleted, never returned. A key is only entered in Settings › Nyx Media, never
//   through a tool, so it never passes through the chat.
// - nyx_media_build_request: the pure builders in lib/providers.js, which need no key.
// - nyx_media_check_key: one free validation GET per provider, through lib/check.js and lib/http.js.
// - nyx_media_generate / nyx_media_job_status: the spend guard, one create POST and one status GET, through
//   lib/generate.js and lib/http.js. The POST is never retried.
//
// The network surface is the host's Http service (ctx.GetService("Http")), because Rune plugins have no
// global fetch; lib/http.js keeps its fetch path as a fallback. UNVERIFIED: that the host Http service answers
// the Check GET in a real Rune run (the shape is the one go-usage uses), and what a provider answers a valid
// key. Only the unauthenticated answer of each endpoint was checked, without a key.
// UNVERIFIED (milestone 3): that the Settings page appears under Nyx Media and that ui.field, ui.button and
// the redraw after Save, Delete or Check render in Rune. Rune is not started for this milestone; the page tree
// and the keyring calls are covered by test/settings.test.js instead.
// UNVERIFIED (milestone 6): the live reAPI and CometAPI create and poll answers, the job id field of each
// provider (reAPI task_id, CometAPI id), and that the host Http service sends a POST body. Only the local mock
// was used, through the fetch path in lib/http.js; Rune was not started.

// Milestone 9: downloads and balance. A completed job's files are saved to the download folder by
// nyx_media_job_status itself (lib/download.js, curl through the Process service, an optional egress proxy for the
// artifact CDN only), nyx_media_download retries or fetches any artifact URL, and Settings shows each provider's
// balance and refreshes it when a job completes.
// 0.3.0: downloads go first through nyx-fetch (tools/nyx-fetch), which hides the CDN's name with Encrypted Client
// Hello, so a network that filters that name no longer needs a proxy. curl and the proxy stay as the fallback.

const plugin = require("@opencode/plugin");
const providers = require("./lib/providers");
const check = require("./lib/check");
const generate = require("./lib/generate");
const codexMod = require("./lib/codex");
const download = require("./lib/download");
const balance = require("./lib/balance");
const settingsPage = require("./lib/settings");
const watch = require("./lib/watch");
const scan = require("./lib/scan");
const panel = require("./lib/panel");
const playerMod = require("./lib/player");
const previews = require("./lib/previews");
const catalog = require("./lib/catalog");
const presets = require("./lib/presets");
const studioMod = require("./lib/studio");
const defaultsMod = require("./lib/defaults");
const ui = require("@opencode/ui");

// The tool-call budget the host allows is 30 to 45 s (measured); everything in one call stays under this.
const CALL_BUDGET_MS = 25000;
const PROXY_SECRET = "nyx.download.proxy";
const COMETAPI_USAGE_SECRET = "nyx.cometapi.usageToken";

const PROVIDER_LIST = providers.PROVIDERS;
// The host's secret-key grammar, and its value cap.
const KEY_PATTERN = /^[A-Za-z0-9._-]+$/;
const KEY_MAX_BYTES = 128;
const VALUE_MAX_BYTES = 2560;

// UTF-8 length without TextEncoder or Buffer, which the plugin runtime need not provide.
function utf8Length(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

// The value rule of the Settings page's key field: trimmed, 1 to VALUE_MAX_BYTES bytes.
function checkValue(text) {
  const value = typeof text === "string" ? text.trim() : "";
  const bytes = utf8Length(value);
  if (bytes < 1 || bytes > VALUE_MAX_BYTES) {
    throw new Error(`apiKey must be 1 to ${VALUE_MAX_BYTES} bytes after trimming; got ${bytes}`);
  }
  return value;
}

function providerOf(value) {
  if (typeof value !== "string" || !PROVIDER_LIST.includes(value)) {
    throw new Error(`provider must be one of ${PROVIDER_LIST.join(", ")}; got ${JSON.stringify(value)}`);
  }
  return value;
}

function secretName(provider) {
  const name = "nyx." + provider + ".apiKey";
  const bytes = utf8Length(name);
  if (!KEY_PATTERN.test(name) || bytes < 1 || bytes > KEY_MAX_BYTES) {
    throw new Error(
      `secret name ${JSON.stringify(name)} must match [A-Za-z0-9._-] and be 1 to ${KEY_MAX_BYTES} bytes`,
    );
  }
  return name;
}

const PROVIDER_SCHEMA = {
  type: "string",
  enum: PROVIDER_LIST,
  description: "reapi, cometapi, openai or google.",
};

module.exports = plugin.defineWindow((ctx) => {
  // Resolved once, at plugin start: the host's Http service is the only HTTP surface a Rune plugin has.
  // Guarded, so a host without it keeps the global-fetch fallback instead of failing the plugin load.
  // UNVERIFIED: that this service answers the Check GET in a real Rune run.
  let hostHttp = null;
  try {
    hostHttp = ctx.GetService("Http");
  } catch (e) {
    hostHttp = null;
  }

  // Resolved on first use: a missing service must fail the call, not the plugin load. Returns null where
  // the host has no keyring, which the Settings page shows as one line instead of key fields.
  function secretsOrNull() {
    let service = null;
    try {
      service = ctx.GetService("Secrets");
    } catch (err) {
      service = null;
    }
    if (!service && ctx.Secrets) {
      service = ctx.Secrets;
    }
    return service || null;
  }

  function secrets() {
    const service = secretsOrNull();
    if (!service) {
      throw new Error("the Secrets service is unavailable, so no key can be stored or read");
    }
    return service;
  }

  function serviceOrNull(name) {
    try {
      return ctx.GetService(name) || null;
    } catch (err) {
      return null;
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Download settings: the folder is a plain store value; the proxy lives in the keyring (it may hold a password).
  const processService = serviceOrNull("Process");
  const storeService = serviceOrNull("Store");
  const appService = serviceOrNull("App");
  const systemService = serviceOrNull("System");

  function downloadsDir() {
    try {
      const dir = appService && typeof appService.DownloadsDir === "function" ? appService.DownloadsDir() : null;
      return typeof dir === "string" ? dir : "";
    } catch (err) {
      return "";
    }
  }

  function defaultFolder() {
    const base = downloadsDir();
    if (base === "") {
      return "";
    }
    return base.replace(/[\\/]+$/, "") + (base.includes("/") && !base.includes("\\") ? "/" : "\\") + "nyx-media";
  }

  let folderValue = null;
  let folderMemory = "";
  try {
    folderValue = storeService ? storeService.Value("downloadFolder", "") : null;
  } catch (err) {
    folderValue = null;
  }

  const downloads = {
    folder() {
      const saved = folderValue ? folderValue.Get() : folderMemory;
      return typeof saved === "string" && saved !== "" ? saved : defaultFolder();
    },
    setFolder(text) {
      const folder = download.checkFolder(text);
      if (folderValue) {
        folderValue.Set(folder);
      } else {
        folderMemory = folder;
      }
      return folder;
    },
    async proxy() {
      const service = secretsOrNull();
      if (!service) {
        return "";
      }
      const value = await service.GetAsync(PROXY_SECRET);
      return typeof value === "string" ? value : "";
    },
    async setProxy(text) {
      const proxy = download.checkProxy(text);
      if (proxy === "") {
        throw new Error("the download proxy is empty; use Delete to remove it");
      }
      const stored = await secrets().SetAsync(PROXY_SECRET, proxy);
      if (stored !== true) {
        throw new Error("the keyring refused the write; nothing was saved");
      }
    },
    async deleteProxy() {
      await secrets().DeleteAsync(PROXY_SECRET);
    },
    reveal(path) {
      if (systemService && typeof systemService.Reveal === "function" && path) {
        systemService.Reveal(path);
      }
    },
  };

  // Saves the given URLs into the download folder within the given budget. One download per prefix and list of URLs at
  // a time: the background watcher and a nyx_media_job_status call can both save the same finished job, and two
  // writers of the same files used to lose some of them. A tool call that comes second shares the first one's result,
  // or, when its own budget runs out first, answers that the files are still being saved. The watcher (background)
  // waits for the first one and then saves what it left, because a tool call only has a few seconds.
  const savesInFlight = new Map();
  let downloadSeq = 0;
  async function saveArtifacts(urls, prefix, budgetMs, options) {
    const opts = options || {};
    const key = [String(prefix)].concat(urls).join("\n");
    const running = savesInFlight.get(key);
    if (running && opts.background) {
      return finishSave(await running.catch(() => null), urls, prefix, budgetMs, opts);
    }
    if (running) {
      const folder = downloads.folder();
      const busy = {
        folder: folder,
        files: [],
        pending: urls.slice(),
        note: "these files are already being saved in the background; read them with nyx_media_pending",
      };
      return within(running.catch(() => busy), budgetMs - 1000, busy);
    }
    const job = saveArtifactsNow(urls, prefix, budgetMs, opts);
    savesInFlight.set(key, job);
    try {
      return await job;
    } finally {
      savesInFlight.delete(key);
    }
  }

  async function finishSave(first, urls, prefix, budgetMs, opts) {
    const done = first && Array.isArray(first.files) ? first.files.filter((file) => file.ok) : [];
    const left = [];
    urls.forEach((url, i) => {
      if (!done.some((file) => file.url === url) && (!opts.only || opts.only.includes(i))) {
        left.push(i);
      }
    });
    if (left.length === 0) {
      return first || { folder: downloads.folder(), files: [] };
    }
    const rest = await saveArtifacts(urls, prefix, budgetMs, Object.assign({}, opts, { only: left }));
    return Object.assign({}, rest, { files: done.concat(rest.files) });
  }

  async function saveArtifactsNow(urls, prefix, budgetMs, opts) {
    const google = opts.provider === "google";
    return download.downloadAll(
      {
        urls: urls,
        folder: downloads.folder(),
        proxy: await downloads.proxy(),
        prefix: prefix,
        budgetSec: Math.floor(budgetMs / 1000),
        echPrograms: download.echPrograms(downloadsDir()),
        only: opts.only,
        // Google serves its videos only with the key, from a path with no file extension.
        googleKey: google ? await secrets().GetAsync(secretName("google")) : undefined,
        defaultExt: google ? ".mp4" : undefined,
      },
      { process: processService },
    );
  }

  // The promise's value, or `fallback` when it takes longer than `ms`. The work itself goes on.
  async function within(promise, ms, fallback) {
    let timer = null;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), Math.max(0, ms));
    });
    try {
      return await Promise.race([promise, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  // Saves a finished job's artifacts and answers as lib/watch.js stores them: the files on disk, the first failure,
  // and the positions in `artifacts` that are still missing.
  async function saveForJob(provider, artifacts, prefix, budgetMs, only) {
    const urls = artifacts.filter((url) => download.parseUrl(url));
    if (urls.length === 0) {
      return {};
    }
    const wanted = (Array.isArray(only) ? only : []).map((i) => urls.indexOf(artifacts[i])).filter((i) => i >= 0);
    const saved = await saveArtifacts(urls, prefix, budgetMs, {
      background: true,
      provider: provider,
      only: wanted.length > 0 ? wanted : undefined,
    });
    const failed = saved.files.filter((file) => !file.ok);
    const missing = failed
      .map((file) => file.url)
      .concat(saved.pending || [])
      .map((url) => artifacts.indexOf(url));
    const out = { folder: saved.folder, files: saved.files.filter((file) => file.ok).map((file) => file.path) };
    if (missing.length > 0) {
      out.missing = missing;
      out.error = failed.length > 0 ? failed[0].error : saved.note;
    }
    return out;
  }

  // Saves a completed job's links and any files the provider returned inline as bytes. Used by the manual tools;
  // the watcher has its own finish() above. The base64 never leaves this function.
  async function saveToDisk(prefix, provider, artifacts, inline, budgetMs) {
    const urls = (Array.isArray(artifacts) ? artifacts : []).filter((url) => download.parseUrl(url));
    let saved = null;
    if (urls.length > 0) {
      saved = await saveArtifacts(urls, prefix, budgetMs, { provider: provider });
    }
    const items = (Array.isArray(inline) ? inline : []).map((item) => ({
      data: item.data,
      ext: item.ext || extensionOfMime(item.mimeType),
    }));
    let kept = { folder: "", files: [], error: "" };
    if (items.length > 0) {
      kept = await writeInlineFiles(items, prefix, urls.length);
    }
    const files = saved && Array.isArray(saved.files) ? saved.files.slice() : [];
    for (const file of kept.files) {
      files.push({ path: file, ok: true, via: "inline" });
    }
    const total = urls.length + items.length;
    const done = files.filter((file) => file.ok).length;
    const folder = kept.folder || (saved && saved.folder) || downloads.folder();
    const out = { folder: folder, saved: done, files: files, note: done + " of " + total + " file(s) saved in " + folder };
    if (saved && Array.isArray(saved.pending) && saved.pending.length > 0) {
      out.pending = saved.pending;
    }
    if (saved && saved.error) {
      out.error = saved.error;
    } else if (kept.error) {
      out.error = kept.error;
    } else if (saved && done < total && saved.note && urls.length > 0 && saved.files.some((file) => !file.ok)) {
      out.error = saved.note;
    }
    return out;
  }
  // The Settings page is created below, after the tools; the tools reach it through this reference.
  let page = null;
  function refreshBalanceLater(provider) {
    if (page && typeof page.refreshBalance === "function") {
      page.refreshBalance(provider).catch(() => {});
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Background watch of generation jobs (lib/watch.js). A job nyx_media_generate creates is polled by a task of the
  // host until it finishes; then its files are saved, the balance is refreshed and a notification is shown.
  // Without the host's `task` (the Node test harness, or a host that lacks it) there is no watcher at all.
  const taskApi =
    typeof task !== "undefined" && task && typeof task.spawn === "function" && typeof task.wait === "function"
      ? task
      : null;
  const notificationsService = serviceOrNull("Notifications");
  const toastService = serviceOrNull("Toast");
  // The list is kept as one JSON string: the store takes plain data only, and a string cannot be misread.
  let jobsValue = null;
  let jobsMemory = "[]";
  try {
    jobsValue = storeService ? storeService.Value("jobs", "[]") : null;
  } catch (err) {
    jobsValue = null;
  }

  // Startup auto-import guard: "done" once the empty list has been rebuilt from the folder, cleared again when
  // the list has jobs so the next empty state may rebuild once more.
  let autoImportValue = null;
  let autoImportMemory = "";
  try {
    autoImportValue = storeService ? storeService.Value("autoImport", "") : null;
  } catch (err) {
    autoImportValue = null;
  }

  function autoImportDone() {
    let value = autoImportMemory;
    try {
      value = autoImportValue ? autoImportValue.Get() : autoImportMemory;
    } catch (err) {
      value = autoImportMemory;
    }
    return value === "done";
  }

  function setAutoImportDone(done) {
    const next = done ? "done" : "";
    autoImportMemory = next;
    if (autoImportValue) {
      try {
        autoImportValue.Set(next);
      } catch (err) {
        // A store that refuses the write keeps the in-memory guard.
      }
    }
  }

  // The panel's own preferences (view, kind filter, session scope), kept the same way: one JSON string.
  let panelPrefsValue = null;
  let panelPrefsMemory = "{}";
  try {
    panelPrefsValue = storeService ? storeService.Value("panelPrefs", "{}") : null;
  } catch (err) {
    panelPrefsValue = null;
  }

  const panelPrefs = {
    get() {
      try {
        const value = JSON.parse(panelPrefsValue ? panelPrefsValue.Get() : panelPrefsMemory);
        return value && typeof value === "object" && !Array.isArray(value) ? value : {};
      } catch (err) {
        return {};
      }
    },
    set(value) {
      const text = JSON.stringify(value && typeof value === "object" ? value : {});
      if (panelPrefsValue) {
        panelPrefsValue.Set(text);
      } else {
        panelPrefsMemory = text;
      }
    },
  };

  // Generation approval: "on" (the default) or "off", one plain store value. Anything that is not "off" reads
  // as on, so a missing value keeps the approval card. The Settings switch (lib/settings.js) writes through here.
  let approvalValue = null;
  let approvalMemory = "on";
  try {
    approvalValue = storeService ? storeService.Value("approval", "on") : null;
  } catch (err) {
    approvalValue = null;
  }

  function approvalMode() {
    let value = approvalMemory;
    try {
      value = approvalValue ? approvalValue.Get() : approvalMemory;
    } catch (err) {
      value = approvalMemory;
    }
    return value === "off" ? "off" : "on";
  }

  function approvalOn() {
    return approvalMode() === "on";
  }

  function setApprovalMode(value) {
    const next = value === "off" || value === false ? "off" : "on";
    approvalMemory = next;
    if (approvalValue) {
      approvalValue.Set(next);
    }
    return next;
  }

  // Composer pill: "on" (the default) shows the Nyx Media pill above the composer, "off" hides it by returning
  // null from its show. Anything that is not "off" reads as on, so an older store without the key keeps the pill.
  let showComposerPillValue = null;
  let showComposerPillMemory = "on";
  try {
    showComposerPillValue = storeService ? storeService.Value("showComposerPill", "on") : null;
  } catch (err) {
    showComposerPillValue = null;
  }
  let composerPill = null;

  function composerPillMode() {
    let value = showComposerPillMemory;
    try {
      value = showComposerPillValue ? showComposerPillValue.Get() : showComposerPillMemory;
    } catch (err) {
      value = showComposerPillMemory;
    }
    return value === "off" || value === false ? "off" : "on";
  }

  function composerPillOn() {
    return composerPillMode() === "on";
  }

  function refreshComposerPill() {
    try {
      if (composerPill && typeof composerPill.Refresh === "function") {
        composerPill.Refresh();
      } else if (changedSignal) {
        changedSignal.Fire();
      }
    } catch (err) {
      // A host without contribution refresh redraws on its next pass.
    }
  }

  function setShowComposerPill(value) {
    const next = value === "off" || value === false ? "off" : "on";
    showComposerPillMemory = next;
    if (showComposerPillValue) {
      showComposerPillValue.Set(next);
    }
    refreshComposerPill();
    return next;
  }

  // Composer toolbar: "on" (the default) shows the "Nyx: N running" indicator in the composer toolbar,
  // "off" hides it by returning null from its render. Anything that is not "off" reads as on, so an
  // older store without the key keeps the indicator.
  let showComposerToolbarValue = null;
  let showComposerToolbarMemory = "on";
  try {
    showComposerToolbarValue = storeService ? storeService.Value("showComposerToolbar", "on") : null;
  } catch (err) {
    showComposerToolbarValue = null;
  }
  let composerToolbar = null;

  function composerToolbarMode() {
    let value = showComposerToolbarMemory;
    try {
      value = showComposerToolbarValue ? showComposerToolbarValue.Get() : showComposerToolbarMemory;
    } catch (err) {
      value = showComposerToolbarMemory;
    }
    return value === "off" || value === false ? "off" : "on";
  }

  function composerToolbarOn() {
    return composerToolbarMode() === "on";
  }

  function refreshComposerToolbar() {
    try {
      if (composerToolbar && typeof composerToolbar.Refresh === "function") {
        composerToolbar.Refresh();
      } else if (changedSignal) {
        changedSignal.Fire();
      }
    } catch (err) {
      // A host without contribution refresh redraws on its next pass.
    }
  }

  function setShowComposerToolbar(value) {
    const next = value === "off" || value === false ? "off" : "on";
    showComposerToolbarMemory = next;
    if (showComposerToolbarValue) {
      showComposerToolbarValue.Set(next);
    }
    refreshComposerToolbar();
    return next;
  }

  function say(key, args, fallback) {
    if (page && typeof page.t === "function") {
      const text = page.t(key, args);
      if (typeof text === "string" && text !== key) {
        return text;
      }
    }
    return fallback;
  }

  function announce(job) {
    const name = job.model || job.jobId;
    let title;
    let body;
    if (job.state === "completed") {
      const count = Array.isArray(job.files) ? job.files.length : 0;
      title = say("watch.done", { model: name }, `Nyx Media: ${name} is ready`);
      if (count > 0) {
        body = say("watch.files", { count: count, folder: job.folder || "" }, `${count} file(s) saved in ${job.folder}`);
        if (job.downloadError) {
          body += ". " + say("watch.partial", { error: job.downloadError }, `Some are still missing: ${job.downloadError}`);
        }
      } else if (job.downloadError) {
        body = say("watch.noFiles", { error: job.downloadError }, `The files were not saved: ${job.downloadError}`);
      } else {
        body = say("watch.linksOnly", {}, "Finished. Read the result with nyx_media_pending.");
      }
    } else if (job.state === "failed") {
      title = say("watch.failed", { model: name }, `Nyx Media: ${name} failed`);
      body = job.error || "";
    } else if (job.state === "unknown") {
      title = say("watch.unknown", { model: name }, `Nyx Media: no confirmation for ${name}`);
      body = job.error || "";
    } else {
      title = say("watch.stopped", { model: name }, `Nyx Media: stopped watching ${name}`);
      body = job.error || "";
    }
    if (notificationsService && typeof notificationsService.Notify === "function") {
      notificationsService.Notify({ title: title, body: body, sound: true });
    }
    if (toastService) {
      if (job.state === "completed" && typeof toastService.Success === "function") {
        toastService.Success(title, body);
      } else if (job.state !== "completed" && typeof toastService.Error === "function") {
        toastService.Error(title, body);
      }
    }
  }

  // The list as last parsed. Everything that only reads shares it and must not change it; a writer gets its own copy.
  let jobsText = null;
  let jobsSnapshot = [];
  // The last text this window wrote, so its own writes are told apart from another window's.
  let jobsWritten = null;

  function jobsRaw() {
    return jobsValue ? jobsValue.Get() : jobsMemory;
  }

  function parseJobs(text) {
    let list = [];
    try {
      list = JSON.parse(text);
    } catch (err) {
      return [];
    }
    if (!Array.isArray(list)) {
      return [];
    }
    for (const job of list) {
      // Before 0.14.0 a job whose provider answered at once with links stored { url, path, ok } instead of paths.
      if (job && Array.isArray(job.files) && job.files.some((file) => file && typeof file === "object")) {
        job.files = job.files
          .map((file) => (file && typeof file === "object" ? (file.ok ? file.path : "") : file))
          .filter((file) => typeof file === "string" && file !== "");
      }
    }
    return list;
  }

  function readJobs() {
    let text = "[]";
    try {
      text = jobsRaw();
    } catch (err) {
      return [];
    }
    if (text !== jobsText) {
      jobsText = text;
      jobsSnapshot = parseJobs(text);
    }
    return jobsSnapshot;
  }

  // Which window works on what (lib/watch.js claims): shared by every window, gone when the app quits.
  let claimsValue = null;
  try {
    claimsValue = storeService && typeof storeService.Memory === "function" ? storeService.Memory("claims", {}) : null;
  } catch (err) {
    claimsValue = null;
  }
  const windowId =
    systemService && typeof systemService.RandomId === "function"
      ? systemService.RandomId()
      : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);

  // Not inside a tool call, so the 25 s budget does not apply: a long video on a slow line needs minutes.
  const BACKGROUND_SAVE_MS = 600000;

  const watcher = taskApi
    ? watch.create({
        store: {
          get: () => {
            try {
              return parseJobs(jobsRaw());
            } catch (err) {
              return [];
            }
          },
          read: readJobs,
          set: (list) => {
            const text = JSON.stringify(list);
            jobsWritten = text;
            if (jobsValue) {
              jobsValue.Set(text);
            } else {
              jobsMemory = text;
            }
          },
        },
        claims: claimsValue ? { get: () => claimsValue.Get(), set: (map) => claimsValue.Set(map) } : undefined,
        owner: windowId,
        sleep: (seconds) => taskApi.wait(seconds),
        spawn: (fn) => taskApi.spawn(fn),
        now: () => Date.now(),
        poll: async (job) => {
          // A local file job has no provider and is never polled.
          if (!job || job.provider === "local") {
            return { status: "completed" };
          }
          const value = await secrets().GetAsync(secretName(job.provider));
          if (typeof value !== "string" || value.length === 0) {
            throw new Error(`no ${job.provider} key is stored`);
          }
          return generate.jobStatus(
            { provider: job.provider, jobId: job.jobId, model: job.model, kind: job.kind },
            value,
            { http: hostHttp },
          );
        },
        finish: async (job, outcome, only) => {
          if (job.state !== "completed") {
            refreshBalanceLater(job.provider);
          }
          const artifacts = Array.isArray(outcome.artifacts) ? outcome.artifacts : [];
          const inline = Array.isArray(outcome.inline) ? outcome.inline : [];
          const prefix = job.provider + "-" + job.jobId;
          const saved = await saveForJob(job.provider, artifacts, prefix, BACKGROUND_SAVE_MS, only);
          if (inline.length === 0) {
            return saved;
          }
          const kept = await writeInlineFiles(
            inline.map((item) => ({ data: item.data, ext: extensionOfMime(item.mimeType) })),
            prefix,
            artifacts.length,
          );
          return {
            folder: kept.folder || saved.folder,
            files: (saved.files || []).concat(kept.files),
            missing: saved.missing,
            error: saved.error || kept.error,
          };
        },
        notify: announce,
        onDone: announce,
      })
    : null;
  if (watcher) {
    watcher.resume();
    watcher.onChange(() => {
      try {
        if (autoImportDone() && watcher.list().length > 0) {
          setAutoImportDone(false);
        }
      } catch (err) {
        // The guard is best effort; a failed read keeps the flag as it is.
      }
    });
    // A window that closes gives its claims back: another one goes on with its jobs.
    if (claimsValue && claimsValue.Changed && typeof claimsValue.Changed.Connect === "function") {
      claimsValue.Changed.Connect(() => watcher.resume());
    }
  }
  // ---------------------------------------------------------------------------------------------------------
  // The side panel (lib/panel.js): a card per job, a skeleton while it runs, the result when it lands.
  const layoutService = serviceOrNull("Layout");
  // The session the panel or a chat card was last drawn for: fallback for hosts without App.Route().
  let lastSeenSessionId = "";
  function noteSession(props) {
    if (props && typeof props.sessionId === "string" && props.sessionId !== "") {
      lastSeenSessionId = props.sessionId;
    }
  }
  // The active session reported by App.Route() (contract 1.22), with the last drawn session as the 1.15 fallback.
  function currentSessionId() {
    try {
      if (appService && typeof appService.Route === "function") {
        const route = appService.Route();
        if (route && typeof route.sessionId === "string" && route.sessionId !== "") {
          return route.sessionId;
        }
      }
    } catch (err) {
      // Fall through to the drawn session below.
    }
    return lastSeenSessionId || "";
  }
  function reducedMotion() {
    try {
      return appService && typeof appService.ReducedMotion === "function"
        ? appService.ReducedMotion() === true
        : false;
    } catch (err) {
      return false;
    }
  }
  const changedSignal = typeof ctx.CreateSignal === "function" ? ctx.CreateSignal() : null;
  const clockSignal = typeof ctx.CreateSignal === "function" ? ctx.CreateSignal() : null;
  let disposed = false;
  if (ctx.Disposing && typeof ctx.Disposing.Connect === "function") {
    ctx.Disposing.Connect(() => {
      disposed = true;
      player.stop();
      panelView.dispose();
      if (watcher) {
        watcher.dispose();
      }
    });
  }
  if (watcher && changedSignal) {
    watcher.onChange(() => changedSignal.Fire());
    // Another window's changes; this one's own already fired through onChange.
    if (jobsValue && jobsValue.Changed && typeof jobsValue.Changed.Connect === "function") {
      jobsValue.Changed.Connect((text) => {
        if (text !== jobsWritten) {
          changedSignal.Fire();
        }
      });
    }
  }

  let i18nService = null;
  // The interface language, for the versions of what is drawn in it.
  function localeId() {
    try {
      i18nService = i18nService || serviceOrNull("I18n");
      return i18nService && typeof i18nService.Locale === "function" ? String(i18nService.Locale().id) : "";
    } catch (err) {
      return "";
    }
  }

  const themeService = serviceOrNull("Theme");
  // Everything a drawing depends on besides its own data.
  function lookKey() {
    try {
      const current = themeService && typeof themeService.Current === "function" ? themeService.Current() : null;
      const dark = themeService && typeof themeService.IsDark === "function" ? themeService.IsDark() : "";
      return [localeId(), current && current.id ? current.id : "", dark].join(":");
    } catch (err) {
      return localeId();
    }
  }

  function panelVisible() {
    try {
      return layoutService ? layoutService.PanelState(panel.PANEL_ID) === "visible" : false;
    } catch (err) {
      return false;
    }
  }

  // Moves the skeletons ten times a second, only while one is on screen: whatever draws a running job (the panel or a
  // chat card) calls ensureTicker on each draw, and two seconds without a call stop the clock.
  let ticking = false;
  let lastRunningDraw = 0;
  function ensureTicker() {
    lastRunningDraw = Date.now();
    if (ticking || disposed || !taskApi || !clockSignal || !watcher) {
      return;
    }
    ticking = true;
    taskApi.spawn(async () => {
      try {
        while (
          !disposed &&
          (typeof watcher.runningCount === "function" ? watcher.runningCount() : watcher.watchingCount()) > 0 &&
          Date.now() - lastRunningDraw < 2000
        ) {
          await taskApi.wait(0.1);
          clockSignal.Fire();
        }
      } finally {
        ticking = false;
      }
    });
  }

  // A new job brings the panel up: behind the tab the user is on when the side region is already open. A draft
  // waiting for approval (front = true) always comes to the front, since nothing happens until the user acts.
  function showPanel(front) {
    if (!layoutService || (panelVisible() && !front)) {
      return;
    }
    try {
      if (front) {
        layoutService.OpenPanel(panel.PANEL_ID);
      } else if (typeof layoutService.RegionOpen === "function" && layoutService.RegionOpen()) {
        layoutService.OpenPanel(panel.PANEL_ID, { background: true });
      } else {
        layoutService.OpenPanel(panel.PANEL_ID);
      }
    } catch (err) {
      // No panel to show is not a reason to fail the create call.
    }
  }

  // Opens the panel already filtered (kind and/or shape preset): the commands, pill and composer menu items
  // below only write the panel preferences and open the side region; nothing is routed into the composer or sent.
  function openPanelWith(patch) {
    try {
      const next = Object.assign({}, panelPrefs.get());
      for (const key of Object.keys(patch || {})) {
        next[key] = patch[key];
      }
      panelPrefs.set(next);
    } catch (err) {
      // A store that refuses the write still opens the panel on its current filter.
    }
    if (changedSignal) {
      try {
        changedSignal.Fire();
      } catch (err) {
        // A missing signal must not stop the panel from opening.
      }
    }
    if (layoutService) {
      try {
        layoutService.OpenPanel(panel.PANEL_ID);
      } catch (err) {
        // No panel to show is not a reason to fail the caller.
      }
    }
  }

  // The shape preset the panel is currently filtered to ("" when none or custom), for validated drafts.
  function currentPanelPreset() {
    try {
      const id = panelPrefs.get().preset;
      return typeof id === "string" && id !== "" && id !== "custom" && presets.getPreset(id) ? id : "";
    } catch (err) {
      return "";
    }
  }

  const requestImage = previews.create(taskApi, processService, () => disposed);

  // Deletes a job's saved files by moving them to the Recycle Bin, never erasing them. Each path must sit inside
  // the download folder: one path outside it refuses the whole request. The paths travel in an environment
  // variable as JSON, never in the command text.
  const RECYCLE_SCRIPT =
    "Add-Type -AssemblyName Microsoft.VisualBasic; " +
    // Piped through ForEach-Object: Windows PowerShell 5.1 returns a JSON array as one object, so without it a
    // list of two or more paths was handled as a single path and nothing was moved.
    "$paths = @($env:NYX_DELETE_PATHS | ConvertFrom-Json | ForEach-Object { $_ }); " +
    "$failed = @(); " +
    "foreach ($p in $paths) { if (-not [System.IO.File]::Exists($p)) { continue }; " +
    "try { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } " +
    "catch { $failed += $p } }; " +
    "if ($failed.Count -gt 0) { [Console]::Error.WriteLine('not moved: ' + ($failed -join ', ')); exit 1 }";

  function plainPath(text) {
    return String(text || "").replace(/\\/g, "/").replace(/\/+$/, "");
  }

  // True only for a file inside `folder`: a ".." segment, a sibling that merely shares the prefix, or an empty
  // folder is refused.
  function insideFolder(path, folder) {
    const base = plainPath(folder);
    const full = plainPath(path);
    if (base === "" || full === "") {
      return false;
    }
    if (full.split("/").some((part) => part === ".." || part === ".")) {
      return false;
    }
    return full.length > base.length + 1 && full.toLowerCase().startsWith(base.toLowerCase() + "/");
  }

  function deleteFiles(paths, done) {
    const list = Array.isArray(paths) ? paths.filter((path) => typeof path === "string" && path !== "") : [];
    const folder = downloads.folder();
    const answer = (ok) => {
      try {
        done(ok === true);
      } catch (err) {
        // A broken callback must not fail the panel.
      }
    };
    // Nothing to delete, a missing Process service, or one path outside the download folder: nothing is deleted.
    if (list.length === 0 || list.some((path) => !insideFolder(path, folder))) {
      answer(false);
      return;
    }
    if (!taskApi || !processService || typeof processService.RunAsync !== "function") {
      answer(false);
      return;
    }
    taskApi.spawn(async () => {
      let ok = false;
      try {
        const output = await processService.RunAsync({
          program: "powershell.exe",
          args: ["-NoProfile", "-NonInteractive", "-Command", RECYCLE_SCRIPT],
          env: { NYX_DELETE_PATHS: JSON.stringify(list) },
          timeout: 30,
        });
        ok = Boolean(output && (output.ok === true || output.code === 0));
      } catch (err) {
        ok = false;
      }
      answer(ok);
    });
  }

  // The newest finished image can be shown in the chat itself: the host takes an McpImage { text, image, mimeType }.
  // Only a .png, .jpg, .jpeg or .webp file of at most 4 MB is read, as base64, with the path in an environment
  // variable; anything else leaves the call's JSON answer as it is.
  const INLINE_MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

  function inlinePath(job) {
    const files = Array.isArray(job && job.files) ? job.files : [];
    for (const path of files) {
      const mime = typeof path === "string" ? INLINE_MIME[path.split(".").pop().toLowerCase()] : "";
      if (mime) {
        return { path: path, mime: mime };
      }
    }
    return null;
  }

  async function inlineImage(job) {
    if (!job || panel.kindOf(job) !== "image") {
      return null;
    }
    const chosen = inlinePath(job);
    if (!chosen || !processService || typeof processService.RunAsync !== "function") {
      return null;
    }
    try {
      const output = await processService.RunAsync({
        program: "powershell.exe",
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$f = Get-Item -LiteralPath $env:NYX_IMAGE; if ($f.Length -le 4MB) { [Convert]::ToBase64String([IO.File]::ReadAllBytes($f.FullName)) }",
        ],
        env: { NYX_IMAGE: chosen.path },
        timeout: 20,
      });
      // Base64 only, and its length is always a multiple of 4: any other output is not an image.
      const text = String((output && output.stdout) || "").replace(/\s+/g, "");
      if (/^[A-Za-z0-9+/]+=*$/.test(text) && text.length > 16 && text.length % 4 === 0) {
        return { image: text, mimeType: chosen.mime };
      }
    } catch (err) {
      return null;
    }
    return null;
  }

  // Writes a base64-encoded file returned inline by a provider (Google Gemini, OpenAI, CometAPI) through the
  // process's stdin, so a multi-megabyte image never hits Windows' environment or command line limits. The script is
  // constant and the path travels in an environment variable: PowerShell also reads typographic quotes as quotes, so
  // no escaping makes a path safe inside its text.
  const WRITE_SCRIPT =
    "$ErrorActionPreference = 'Stop'; $f = $env:NYX_FILE; " +
    "$b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
    "[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($f)) | Out-Null; " +
    "[IO.File]::WriteAllBytes($f, $b)";

  async function writeBase64File(fullPath, b64) {
    if (!processService || typeof processService.RunAsync !== "function") {
      throw new Error("the host has no Process service, so inline images cannot be saved to disk");
    }
    if (typeof fullPath !== "string" || fullPath.trim() === "" || /[\r\n]/.test(fullPath)) {
      throw new Error("invalid output file path");
    }
    const res = await processService.RunAsync({
      program: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", WRITE_SCRIPT],
      env: { NYX_FILE: fullPath },
      stdin: String(b64 || ""),
      timeout: 120,
    });
    if (!res || !(res.ok === true || res.code === 0)) {
      const detail = String((res && (res.stderr || res.error)) || "").trim().slice(0, 240);
      throw new Error("could not write image file" + (detail ? ": " + detail : ""));
    }
    return fullPath;
  }

  function extensionOfMime(mimeType) {
    const mime = String(mimeType || "").toLowerCase();
    if (mime.includes("webm")) return "webm";
    if (mime.includes("quicktime")) return "mov";
    if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
    if (mime.includes("webp")) return "webp";
    if (mime.includes("gif")) return "gif";
    if (mime.includes("png")) return "png";
    if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
    if (mime.includes("wav")) return "wav";
    if (mime.includes("ogg")) return "ogg";
    return "mp4";
  }

  // Writes files that exist only in a provider's answer: [{ data, ext }]. `before` is how many files of the same job
  // come as links, so the numbers follow on. Nobody can ask for these bytes again, so a folder that refuses the write
  // (a disk that is not plugged in) is followed by one try in the default folder.
  async function writeInlineFiles(items, prefix, before) {
    const out = { folder: "", files: [], error: "" };
    const folders = [downloads.folder(), defaultFolder()].filter((path, i, all) => path !== "" && all.indexOf(path) === i);
    if (folders.length === 0) {
      out.error = "download folder is not set; configure it in Settings › Nyx Media";
      return out;
    }
    const total = before + items.length;
    for (let i = 0; i < items.length; i += 1) {
      const name = prefix + (total > 1 ? "-" + (before + i + 1) : "") + "." + items[i].ext;
      let firstError = "";
      let path = "";
      for (const folder of folders) {
        try {
          path = await writeBase64File(folder.replace(/[\\/]+$/, "") + "\\" + name, items[i].data);
          out.folder = out.folder || folder;
          break;
        } catch (err) {
          firstError = firstError || (err && err.message ? err.message : String(err));
        }
      }
      if (path !== "") {
        out.files.push(path);
      } else {
        out.error = out.error || firstError;
      }
    }
    return out;
  }
  // OpenAI auth mode: "api" (api.openai.com key in OS keyring) or "codex" (local Codex CLI with ChatGPT sub).
  let openaiModeValue = null;
  let openaiModeMemory = "api";
  try {
    openaiModeValue = storeService ? storeService.Value("openaiMode", "api") : null;
  } catch (err) {
    openaiModeValue = null;
  }
  const openaiModeStore = {
    get() {
      const v = openaiModeValue ? openaiModeValue.Get() : openaiModeMemory;
      return v === "codex" ? "codex" : "api";
    },
    set(next) {
      const v = next === "codex" ? "codex" : "api";
      if (openaiModeValue) {
        openaiModeValue.Set(v);
      } else {
        openaiModeMemory = v;
      }
      if (changedSignal) changedSignal.Fire();
    },
  };
  function isOpenAiCodex() {
    return openaiModeStore.get() === "codex";
  }

  function mimeTypeForImagePath(filePath) {
    const lower = String(filePath || "").toLowerCase();
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".webp")) return "image/webp";
    if (lower.endsWith(".gif")) return "image/gif";
    return "image/png";
  }

  // Reads a local PNG/JPEG/WebP/GIF file into base64 for Google Gemini inline image-to-video / editing. The path comes
  // from the model, so it travels in an environment variable and never as part of the script.
  const READ_IMAGE_SCRIPT =
    "$ErrorActionPreference = 'Stop'; $f = $env:NYX_IMAGE; " +
    "if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { [Console]::Error.WriteLine('file not found'); exit 2 }; " +
    "$fi = Get-Item -LiteralPath $f; " +
    "if ($fi.Length -gt 20971520) { [Console]::Error.WriteLine('image exceeds 20 MB limit'); exit 3 }; " +
    "[Convert]::ToBase64String([IO.File]::ReadAllBytes($fi.FullName))";

  // Raw bytes of a saved audio file (up to the host's 32 MiB audio buffer), for Audio.PlayBytesAsync.
  const READ_AUDIO_SCRIPT =
    "$ErrorActionPreference = 'Stop'; $f = $env:NYX_AUDIO; " +
    "if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { exit 2 }; " +
    "$fi = Get-Item -LiteralPath $f; if ($fi.Length -gt 33554432) { exit 3 }; " +
    "$in = [IO.File]::OpenRead($fi.FullName); $out = [Console]::OpenStandardOutput(); " +
    "$buf = New-Object byte[] 65536; " +
    "try { while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) { $out.Write($buf, 0, $n) }; $out.Flush() } finally { $in.Close() }";

  async function readLocalImageBase64(filePath) {
    if (!processService || typeof processService.RunAsync !== "function") {
      throw new Error("the host has no Process service, so local reference images cannot be read");
    }
    if (!providers.isLocalImagePath(filePath)) {
      throw new Error("invalid local image path: " + String(filePath));
    }
    const res = await processService.RunAsync({
      program: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", READ_IMAGE_SCRIPT],
      env: { NYX_IMAGE: filePath.trim() },
      timeout: 20,
    });
    if (!res || !(res.ok === true || res.code === 0) || typeof res.stdout !== "string" || res.stdout.trim() === "") {
      const detail = String((res && (res.stderr || res.error)) || "").trim().slice(0, 200);
      throw new Error("could not read local image " + filePath + (detail ? ": " + detail : ""));
    }
    return {
      mime_type: mimeTypeForImagePath(filePath),
      data: res.stdout.replace(/\s+/g, ""),
    };
  }

  // Expands local image paths in options.image_urls into { mime_type, data } for Google Gemini requests
  // without mutating the caller's options object (so drafts and retryRequest keep only the lightweight path).
  async function resolveGoogleLocalImages(provider, options) {
    if (provider !== "google" || !options || typeof options !== "object" || !Array.isArray(options.image_urls)) {
      return options;
    }
    const hasLocal = options.image_urls.some((item) => providers.isLocalImagePath(item));
    if (!hasLocal) {
      return options;
    }
    const resolved = [];
    for (const item of options.image_urls) {
      if (providers.isLocalImagePath(item)) {
        resolved.push(await readLocalImageBase64(item));
      } else {
        resolved.push(item);
      }
    }
    return Object.assign({}, options, { image_urls: resolved });
  }

  // Runs a synchronous model (poll === null: Google Gemini, OpenAI, CometAPI gpt-image / gemini-nano-banana-3),
  // saves its inline base64 images or artifact URLs to the download folder, and returns a completed payload
  // suitable for watcher.approve(), watcher.send() or watcher.recordCompleted(). What could not be saved is told in
  // downloadError and missing, and the watcher tries again.
  const SYNC_TIMEOUT_MS = 300000;
  const SYNC_SAVE_MS = 90000;
  async function executeSyncGeneration(req, key) {
    if (req.provider === "openai" && isOpenAiCodex()) {
      return codexMod.generateImage(req, downloads.folder(), processService);
    }
    const sendOptions = await resolveGoogleLocalImages(req.provider, req.options);
    const out = await generate.runSyncJob(
      {
        provider: req.provider,
        kind: req.kind,
        model: req.model,
        prompt: req.prompt,
        options: sendOptions,
        confirmSpend: true,
      },
      key,
      { http: hostHttp, timeoutMs: SYNC_TIMEOUT_MS },
    );
    const artifacts = Array.isArray(out.artifacts) ? out.artifacts : [];
    let saved = {};
    try {
      saved = await saveForJob(out.provider, artifacts, out.jobId, SYNC_SAVE_MS);
    } catch (err) {
      saved = { error: err && err.message ? err.message : String(err) };
    }
    let files = saved.files || [];
    let folder = saved.folder || downloads.folder();
    let downloadError = saved.error || "";
    if (out.b64Images && out.b64Images.length > 0) {
      const kept = await writeInlineFiles(
        out.b64Images.map((data) => ({ data: data, ext: out.ext || "png" })),
        out.jobId,
        artifacts.length,
      );
      files = files.concat(kept.files);
      folder = kept.folder || folder;
      downloadError = downloadError || kept.error;
    }
    return {
      provider: out.provider,
      model: out.model,
      jobId: out.jobId,
      completed: true,
      files: files,
      folder: folder || undefined,
      artifacts: artifacts,
      missing: saved.missing,
      downloadError: downloadError || undefined,
    };
  }

  // The one place a generation leaves from: the approval card, the Studio and (with approval off) the tool. It reads
  // the key at that moment and makes exactly one POST. A provider may take well over the default 15 s to accept a job,
  // and giving up on an accepted one would hide a job that was charged.
  const CREATE_TIMEOUT_MS = 120000;
  async function sendRequest(provider, request) {
    const useCodex = provider === "openai" && isOpenAiCodex();
    const value = useCodex ? "" : await secrets().GetAsync(secretName(provider));
    if (!useCodex && (typeof value !== "string" || value.length === 0)) {
      throw new Error(`no ${provider} key is stored; add it in Settings › Nyx Media first`);
    }
    const wanted = request && typeof request === "object" ? request : {};
    const call = {
      provider: provider,
      kind: wanted.kind,
      model: wanted.model,
      prompt: wanted.prompt,
      options: wanted.options,
    };
    if (!providers.buildRequest(call).poll) {
      return executeSyncGeneration(call, value);
    }
    const sendOptions = await resolveGoogleLocalImages(provider, wanted.options);
    return generate.createJob(Object.assign({}, call, { options: sendOptions, confirmSpend: true }), value, {
      http: hostHttp,
      timeoutMs: CREATE_TIMEOUT_MS,
    });
  }

  // Runs fn in a task of its own, so it outlives the tool call or the key press that started it.
  function inTask(fn) {
    return new Promise((resolve, reject) => {
      taskApi.spawn(async () => {
        try {
          resolve(await fn());
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  // Sends a generation the user (or, with approval off, the spend guard) already allowed. Its card shows at once as
  // "sending", and the watcher stores whatever comes of it. onAnswer sees what the provider said.
  function startGeneration(provider, request, sessionId, onAnswer) {
    const sent = watcher.send(Object.assign({ provider: provider, sessionId: sessionId }, request), (wanted) =>
      inTask(async () => {
        const answer = await sendRequest(provider, wanted);
        if (onAnswer) {
          onAnswer(answer);
        }
        return answer;
      }),
    );
    if (!sent) {
      throw new Error("the generation needs a kind and a prompt; nothing was sent");
    }
    swallow(sent.done.then(() => refreshBalanceLater(provider)));
    return sent;
  }

  // The approval card's buttons (lib/panel.js), fire-and-forget: Generate launches one background task that
  // approves the draft through the watcher, which sends it once with sendRequest. The store changes fire
  // changedSignal through watcher.onChange, so the card redraws from approval to sending to the live/completed
  // job on its own. Without taskApi (or a watcher) nothing happens.
  function approveDraft(job) {
    if (!taskApi || !watcher || typeof watcher.approve !== "function" || !job || typeof job !== "object") {
      return;
    }
    if (typeof job.provider !== "string" || job.provider === "" || typeof job.jobId !== "string" || job.jobId === "") {
      return;
    }
    taskApi.spawn(async () => {
      try {
        await watcher.approve(job.provider, job.jobId, (request) => sendRequest(job.provider, request));
      } catch (err) {
        // watcher.approve records a failed send on the draft itself and does not rethrow; nothing else to do.
      } finally {
        refreshBalanceLater(job.provider);
      }
    });
  }
  function cancelDraft(job) {
    if (!watcher || typeof watcher.cancel !== "function" || !job || typeof job !== "object") {
      return;
    }
    if (typeof job.provider !== "string" || job.provider === "" || typeof job.jobId !== "string" || job.jobId === "") {
      return;
    }
    watcher.cancel(job.provider, job.jobId);
  }

  // ---------------------------------------------------------------------------------------------------------
  // Gallery actions (lib/panel.js selection bar and detail): use the selected completed images as
  // reference, or edit them. Only public HTTPS artifact URLs can be sent (panel.publicImageUrls), and
  // every generation made from here goes through watcher.draft: an approval card the user sends with
  // Generate. Nothing in this section POSTs directly.

  function toastOk(title, body) {
    if (toastService && typeof toastService.Success === "function") {
      try {
        toastService.Success(title, body);
      } catch (err) {
        // A missing toast must not lose the action's result.
      }
    }
  }

  function toastErr(title, body) {
    if (toastService && typeof toastService.Error === "function") {
      try {
        toastService.Error(title, body);
      } catch (err) {
        // A missing toast must not lose the action's result.
      }
    }
  }

  // Startup auto-import: only once per empty state (the autoImport store flag guards it) and never over a
  // non-empty list. With the flag already "done" an empty list is left alone.
  function maybeAutoImport() {
    if (!taskApi || !watcher || !processService) {
      return;
    }
    let list = [];
    try {
      list = watcher.list();
    } catch (err) {
      list = [];
    }
    if (Array.isArray(list) && list.length > 0) {
      if (autoImportDone()) {
        setAutoImportDone(false);
      }
      return;
    }
    if (autoImportDone()) {
      return;
    }
    let folder = "";
    try {
      folder = downloads.folder();
    } catch (err) {
      folder = "";
    }
    if (folder === "") {
      return;
    }
    setAutoImportDone(true);
    taskApi.spawn(async () => {
      try {
        await rebuildFromFolder({ auto: true });
      } catch (err) {
        // A failed automatic rebuild leaves the empty state as it was.
      }
    });
  }

  // Rebuilds the history from the media files already in the download folder: lists the folder through
  // lib/scan.js (powershell through the host Process service), imports the media files no job references yet,
  // and shows a toast with how many were added. A manual run reports even 0; the startup run stays quiet when
  // there was nothing to add or the folder could not be read.
  let folderImportBusy = false;
  async function rebuildFromFolder(options) {
    const opts = options && typeof options === "object" ? options : {};
    if (!watcher || typeof watcher.importFiles !== "function") {
      if (!opts.auto) {
        toastErr(
          say("panel.title", {}, "Nyx Media"),
          say("import.failed", { error: "background watching is not available in this host" }, "Could not rebuild from the folder: background watching is not available in this host"),
        );
      }
      return 0;
    }
    if (folderImportBusy) {
      return 0;
    }
    folderImportBusy = true;
    try {
      const folder = downloads.folder();
      const entries = await scan.listFolder(folder, processService);
      const added = Number(watcher.importFiles(entries)) || 0;
      if (added > 0 || !opts.auto) {
        toastOk(
          say("panel.title", {}, "Nyx Media"),
          say("import.done", { count: added }, `${added} file(s) added from the folder`),
        );
      }
      return added;
    } catch (err) {
      if (!opts.auto) {
        const message = err && err.message ? err.message : String(err);
        toastErr(
          say("panel.title", {}, "Nyx Media"),
          say("import.failed", { error: message }, `Could not rebuild from the folder: ${message}`),
        );
      }
      return 0;
    } finally {
      folderImportBusy = false;
    }
  }

  function noPublicUrl() {
    return say("panel.selection.noPublicUrl", {}, "No public image URL; this image cannot be used as a reference");
  }

  function urlsOfJobs(jobs) {
    const seen = new Set();
    const out = [];
    for (const job of Array.isArray(jobs) ? jobs : []) {
      for (const url of panel.publicImageUrls(job)) {
        if (!seen.has(url)) {
          seen.add(url);
          out.push(url);
        }
      }
    }
    return out;
  }

  function swallow(result) {
    if (result && typeof result.catch === "function") {
      result.catch(() => {});
    }
  }

  // Copies text with whichever clipboard surface the host offers (Clipboard first, then System).
  function copyTextNative(text) {
    const clip = serviceOrNull("Clipboard");
    if (clip) {
      if (typeof clip.CopyText === "function") {
        try {
          swallow(clip.CopyText(text));
          return true;
        } catch (err) {
          // Fall through to the next surface.
        }
      }
      if (typeof clip.SetText === "function") {
        try {
          swallow(clip.SetText(text));
          return true;
        } catch (err) {
          // Fall through to the next surface.
        }
      }
    }
    if (systemService && typeof systemService.CopyText === "function") {
      try {
        systemService.CopyText(text);
        return true;
      } catch (err) {
        return false;
      }
    }
    return false;
  }

  // Inserts text into the active session's composer through the host Composer service, probing the shapes
  // the host may expose (InsertText, else SetText; plain, then session-scoped). UNVERIFIED: no plugin in
  // this repo calls these methods, so a host without them simply falls through to the clipboard below.
  function composerInsert(text) {
    const composer = serviceOrNull("Composer");
    if (!composer) {
      return false;
    }
    const methods = [];
    if (typeof composer.InsertText === "function") {
      methods.push(composer.InsertText);
    }
    if (typeof composer.SetText === "function") {
      methods.push(composer.SetText);
    }
    const sessionId = currentSessionId();
    const shapes = [];
    for (const method of methods) {
      shapes.push(() => method.call(composer, text));
      if (sessionId) {
        shapes.push(() => method.call(composer, text, sessionId));
        shapes.push(() => method.call(composer, sessionId, text));
      }
    }
    for (const run of shapes) {
      try {
        const result = run();
        swallow(result);
        if (result !== false) {
          if (typeof composer.Focus === "function") {
            try {
              swallow(sessionId ? composer.Focus(sessionId) : composer.Focus());
            } catch (err) {
              try {
                swallow(composer.Focus());
              } catch (err2) {
                // Focus is a courtesy; the inserted text already landed.
              }
            }
          }
          return true;
        }
      } catch (err) {
        // Try the next shape.
      }
    }
    return false;
  }

  // @img: mentions (contract 1.22): completed images and videos with a public HTTPS URL, read synchronously from
  // the watcher's in-memory list. MentionItem.text is the URL and note carries the model.
  const MENTION_MAX = 32;
  const MENTION_PREFIX = "img:";
  const MENTION_MEDIA_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|mp4|webm|mov|m4v)$/i;
  function mentionItems(text) {
    if (!watcher || typeof watcher.list !== "function") {
      return [];
    }
    try {
      let needle = typeof text === "string" ? text.trim().toLowerCase() : "";
      if (needle.startsWith(MENTION_PREFIX)) {
        needle = needle.slice(MENTION_PREFIX.length).trim();
      }
      const seen = new Set();
      const items = [];
      const jobs = watcher.list().slice().reverse();
      for (const job of jobs) {
        if (items.length >= MENTION_MAX) {
          break;
        }
        if (!job || job.state !== "completed") {
          continue;
        }
        const kind = panel.kindOf(job);
        if (kind !== "image" && kind !== "video") {
          continue;
        }
        const model = typeof job.model === "string" ? job.model : "";
        const prompt = typeof job.prompt === "string" ? job.prompt : "";
        const artifacts = Array.isArray(job.artifacts) ? job.artifacts : [];
        for (const url of artifacts) {
          if (items.length >= MENTION_MAX) {
            break;
          }
          if (typeof url !== "string" || seen.has(url) || !panel.isPublicHttpsUrl(url)) {
            continue;
          }
          if (!MENTION_MEDIA_EXT.test(url.split(/[?#]/)[0])) {
            continue;
          }
          if (needle !== "" && !(url + " " + model + " " + prompt).toLowerCase().includes(needle)) {
            continue;
          }
          seen.add(url);
          const shortPrompt = prompt.replace(/\s+/g, " ").trim().slice(0, 48);
          const filePart = url.split(/[?#]/)[0].split("/").pop() || "";
          const readable = shortPrompt !== ""
            ? (model !== "" ? "[" + model + "] " : "") + shortPrompt + (prompt.trim().length > 48 ? "…" : "")
            : (model !== "" ? "[" + model + "] " : "") + (filePart || url);
          const item = {
            id: String(job.provider || "nyx") + ":" + String(job.jobId || "") + ":" + url,
            label: readable,
            text: url,
          };
          if (model !== "") {
            item.description = model;
          }
          item.note = model;
          items.push(item);
        }
      }
      return items;
    } catch (err) {
      return [];
    }
  }

  // No builder accepts more than 16 reference images (lib/catalog.js caps are 16/14/1), so a larger
  // selection cannot become one generation: refuse it here with the limit instead of inserting a text
  // whose generate call would only fail validation later.
  const REFERENCE_MAX = 16;

  function useAsReference(jobs) {
    const urls = urlsOfJobs(jobs);
    if (urls.length === 0) {
      toastErr(say("panel.title", {}, "Nyx Media"), noPublicUrl());
      return false;
    }
    if (urls.length > REFERENCE_MAX) {
      toastErr(
        say("panel.title", {}, "Nyx Media"),
        say(
          "reference.tooMany",
          { max: REFERENCE_MAX, count: urls.length },
          "A generation accepts at most " + REFERENCE_MAX + " reference image(s); " + urls.length + " selected. Deselect some first.",
        ),
      );
      return false;
    }
    const joined = urls.join("\n");
    const text = say(
      "reference.insert",
      { count: urls.length, urls: joined },
      "Use these image(s) as reference: call nyx_media_generate with kind \"image\" and options.image_urls " +
        "set to the public URL(s) below, then apply the prompt I write next.\n" + joined,
    );
    if (composerInsert(text)) {
      toastOk(say("reference.inserted", {}, "Inserted in the composer"), joined);
      return true;
    }
    if (copyTextNative(joined)) {
      toastOk(say("reference.copied", {}, "Reference image URLs copied"), joined);
      return true;
    }
    toastErr(say("reference.copyFailed", {}, "Could not copy the URLs; use these instead"), joined);
    return false;
  }

  function providerLabel(provider) {
    return say("provider." + provider, {}, provider);
  }

  // Refuses to go on without a stored key (Codex signs in by itself and needs none).
  async function requireKey(provider) {
    if (provider === "openai" && isOpenAiCodex()) {
      return;
    }
    const value = await secrets().GetAsync(secretName(provider));
    if (typeof value !== "string" || value.length === 0) {
      const label = providerLabel(provider);
      throw new Error(
        say(
          "edit.noKey",
          { provider: label },
          "No " + label + " key is stored; add it in Settings › Nyx Media first. Nothing was sent.",
        ),
      );
    }
  }

  // The ONE way gallery actions create a generation: the shape preset (when any) is applied and validated
  // as a whole, the request is re-validated with providers.buildRequest, a model that answers in the POST
  // (no poll, so no job to watch) is refused, the stored key is required, and only then is a draft stored
  // through watcher.draft. Nothing is POSTed here; the approval card's Generate button sends it.
  async function makeDraftValidated(args) {
    if (!watcher || typeof watcher.draft !== "function") {
      throw new Error(say("edit.unavailable", {}, "The edit dialog is not available in this host."));
    }
    const wanted = args && typeof args === "object" ? args : {};
    const provider = providerOf(wanted.provider);
    let options =
      wanted.options && typeof wanted.options === "object" && !Array.isArray(wanted.options)
        ? Object.assign({}, wanted.options)
        : {};
    const presetId =
      typeof wanted.preset === "string" && wanted.preset !== "" && wanted.preset !== "custom" ? wanted.preset : "";
    // The Studio applies the preset before calling here, with the user's own dimension picks on top: applying it
    // again would overwrite those picks.
    if (presetId !== "" && wanted.presetApplied !== true) {
      options = presets.applyPreset(presetId, provider, wanted.model, options, wanted.prompt);
    }
    providers.buildRequest({
      provider: provider,
      kind: wanted.kind,
      model: wanted.model,
      prompt: wanted.prompt,
      options: options,
    });
    await requireKey(provider);
    return watcher.draft({
      provider: provider,
      kind: wanted.kind,
      model: wanted.model,
      prompt: wanted.prompt,
      options: options,
      sessionId:
        typeof wanted.sessionId === "string" && wanted.sessionId !== ""
          ? wanted.sessionId
          : currentSessionId() || undefined,
      retryOf: typeof wanted.retryOf === "string" && wanted.retryOf !== "" ? wanted.retryOf : undefined,
      preset: presetId !== "" ? presetId : undefined,
    });
  }

  function draftCreated(bodyKey) {
    showPanel(true);
    toastOk(
      say("panel.title", {}, "Nyx Media"),
      say(bodyKey, {}, "Draft created. Press Generate in the Nyx Media panel to send it; nothing is charged until then."),
    );
  }

  // Fire-and-forget draft creation for the detail/panel actions: the outcome is told with a toast.
  function draftInBackground(args, bodyKey) {
    makeDraftValidated(args)
      .then(() => draftCreated(bodyKey))
      .catch((err) => {
        toastErr(say("panel.title", {}, "Nyx Media"), err && err.message ? err.message : String(err));
      });
  }

  function varyJob(job) {
    if (!job || typeof job !== "object") {
      return;
    }
    if (panel.isSelectableImage(job)) {
      openEdit([job]);
      return;
    }
    const snap = watch.snapshotOf(job);
    if (!snap) {
      toastErr(say("panel.title", {}, "Nyx Media"), say("panel.vary.unavailable", {}, "This job cannot be varied."));
      return;
    }
    const nextOptions = snap.options && typeof snap.options === "object" ? Object.assign({}, snap.options) : {};
    const entry = catalog.catalogEntry({ provider: job.provider, kind: snap.kind, model: snap.model });
    if (entry && entry.controls && entry.controls.seed) {
      nextOptions.seed = Math.floor(Math.random() * 4294967295);
    }
    draftInBackground(
      {
        provider: job.provider,
        kind: snap.kind,
        model: snap.model,
        prompt: snap.prompt,
        options: nextOptions,
        preset: snap.kind === "image" ? currentPanelPreset() : "",
        sessionId:
          typeof job.sessionId === "string" && job.sessionId !== "" ? job.sessionId : currentSessionId() || undefined,
        retryOf: typeof job.jobId === "string" ? job.jobId : undefined,
      },
      "panel.vary.created",
    );
  }

  // Asks before something that cannot be taken back. A host without the dialog answers false: nothing is done.
  async function confirmed(spec) {
    const dialog = serviceOrNull("Dialog");
    if (!dialog || typeof dialog.ConfirmAsync !== "function") {
      return false;
    }
    return (await dialog.ConfirmAsync(spec)) === true;
  }

  // The provider never answered this send, so the job may already exist and be charged: a new attempt is the user's
  // decision, not a click by habit.
  function confirmUnknown() {
    return confirmed({
      title: say("unknown.confirm.title", {}, "This generation may already be charged"),
      body: say(
        "unknown.confirm.body",
        {},
        "The provider did not confirm the first attempt. Check its dashboard or your balance first: preparing it again can end in a second charge.",
      ),
      confirmLabel: say("unknown.confirm.yes", {}, "Prepare it again"),
      cancelLabel: say("panel.approval.cancel", {}, "Cancel"),
      destructive: true,
    });
  }

  function repeatJob(job) {
    if (!job || typeof job !== "object") {
      return;
    }
    const snap = watch.snapshotOf(job);
    if (!snap) {
      toastErr(say("panel.title", {}, "Nyx Media"), say("panel.repeat.unavailable", {}, "This job has no request to repeat."));
      return;
    }
    const repeat = () =>
      draftInBackground(
        {
          provider: job.provider,
          kind: snap.kind,
          model: snap.model,
          prompt: snap.prompt,
          options: snap.options,
          preset: snap.kind === "image" ? currentPanelPreset() : "",
          sessionId:
            typeof job.sessionId === "string" && job.sessionId !== "" ? job.sessionId : currentSessionId() || undefined,
          retryOf: typeof job.jobId === "string" ? job.jobId : undefined,
        },
        "panel.repeat.created",
      );
    if (job.state !== "unknown") {
      repeat();
      return;
    }
    swallow(confirmUnknown().then((yes) => (yes ? repeat() : undefined)));
  }

  // The panel's Retry: a NEW approval draft from the job's snapshot (watcher.retry spends nothing), with
  // the panel's current shape preset applied through presets.applyPreset first when one is filtered to.
  // An unbuildable preset refuses the draft with the builder's own message instead of sending anything.
  function retryJob(job) {
    if (!watcher || !job || typeof job !== "object" || job.provider === "local") {
      return;
    }
    const snap = watch.snapshotOf(job);
    if (!snap) {
      return;
    }
    const retry = (extra) => {
      try {
        const presetId = snap.kind === "image" ? currentPanelPreset() : "";
        if (presetId !== "") {
          extra.options = presets.applyPreset(presetId, job.provider, snap.model, snap.options, snap.prompt);
          extra.preset = presetId;
        }
        watcher.retry(job.provider, job.jobId, extra);
      } catch (err) {
        toastErr(say("panel.title", {}, "Nyx Media"), err && err.message ? err.message : String(err));
      }
    };
    if (job.state !== "unknown") {
      retry({});
      return;
    }
    swallow(confirmUnknown().then((yes) => (yes ? retry({ confirmed: true }) : undefined)));
  }
  // The panel's recheck spends one free status GET inside the watcher; this wrapper only keeps a stray
  // rejection off the host (the watcher stores poll failures on the job itself).
  function recheckJob(job) {
    if (!watcher || !job || typeof job !== "object" || job.provider === "local") {
      return;
    }
    try {
      swallow(watcher.recheck(job.provider, job.jobId));
    } catch (err) {
      // The watcher records the failure on the job; nothing else to do.
    }
  }

  // Pre-generation estimates stay honest: lib/catalog.js knows no deterministic per-generation price, so
  // this answers known:false and the approval card reads "Estimated cost unknown" instead of a guess.
  function estimateCostOfJob(job) {
    if (!job || typeof job !== "object") {
      return null;
    }
    return catalog.estimateCost({ provider: job.provider, kind: job.kind || "image", model: job.model });
  }

  // A low-balance notice only when the Settings balance was actually read and is not positive (true is
  // the panel's cue for its localized line); unknown balances stay silent rather than guessed.
  function balanceNoticeOfJob(job) {
    if (!page || !page._state || !job || typeof job.provider !== "string") {
      return "";
    }
    const entry = page._state.balance && page._state.balance[job.provider];
    if (entry && entry.loading !== true && typeof entry.value === "number" && entry.value <= 0) {
      return true;
    }
    return "";
  }

  // Host detail/lightbox when the Images service offers one; otherwise false and the panel's own detail
  // view (large preview, prompt, meta, actions) does the job. UNVERIFIED: no known method in this repo.
  function nativeDetail(job) {
    const images = serviceOrNull("Images");
    if (!images || !job || typeof job !== "object") {
      return false;
    }
    const target =
      (Array.isArray(job.files) && typeof job.files[0] === "string" ? job.files[0] : "") ||
      panel.publicImageUrls(job)[0] ||
      "";
    if (target === "") {
      return false;
    }
    for (const name of ["OpenPreview", "Preview", "ShowPreview", "OpenLightbox"]) {
      if (typeof images[name] === "function") {
        try {
          swallow(images[name](target));
          return true;
        } catch (err) {
          return false;
        }
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------------------------------------
  // The Edit dialog: a prompt plus a provider/model that accepts image_urls (lib/catalog.js), created
  // as an approval draft — never a direct POST. The dialog is registered below (AddDialog); when the
  // host has no Dialog service, Edit explains itself instead of pretending.

  const EDIT_DIALOG_ID = "edit";
  const editState = { urls: [], provider: "", model: "", preset: "", editor: null, busy: false, error: "", sessionId: "" };

  function bumpEdit() {
    if (changedSignal) {
      try {
        changedSignal.Fire();
      } catch (err) {
        // The dialog redraws on its own when the host re-renders it.
      }
    }
  }

  function editEditor(reset) {
    if (!editState.editor || typeof editState.editor.Text !== "function") {
      try {
        editState.editor = ctx.CreateEditor("");
      } catch (err) {
        editState.editor = null;
      }
      if (!editState.editor || typeof editState.editor.Text !== "function") {
        const mem = {
          text: "",
          Text: () => mem.text,
          SetText: (value) => {
            mem.text = typeof value === "string" ? value : "";
          },
        };
        editState.editor = mem;
      }
    }
    if (reset) {
      try {
        editState.editor.SetText("");
      } catch (err) {
        // A host editor that refuses a clear still opens empty enough for a new prompt.
      }
    }
    return editState.editor;
  }

  // Image models whose builder accepts image_urls AND that poll (a synchronous model cannot be drafted).
  function editModels(provider) {
    return catalog
      .listImageModelsWithReferences(provider)
      .filter((entry) => entry.hasPoll);
  }

  function editProviders() {
    const out = [];
    for (const entry of catalog.listImageModelsWithReferences()) {
      if (entry.hasPoll && !out.includes(entry.provider)) {
        out.push(entry.provider);
      }
    }
    return out;
  }

  function pickEditModel(provider, urls) {
    const models = editModels(provider);
    const fitting = models.find((entry) => {
      const limit = catalog.imageReferenceLimit(entry.provider, "image", entry.model);
      return limit === null || urls.length <= limit;
    });
    const pick = fitting || models[0];
    return pick ? pick.model : "";
  }

  function closeEditDialog() {
    const dialog = serviceOrNull("Dialog");
    if (dialog && typeof dialog.Close === "function") {
      try {
        dialog.Close();
      } catch (err) {
        // Closing is a courtesy; the draft is already stored.
      }
    }
  }

  function openEdit(jobs) {
    const urls = urlsOfJobs(jobs);
    if (urls.length === 0) {
      toastErr(say("panel.title", {}, "Nyx Media"), noPublicUrl());
      return false;
    }
    const providerList = editProviders();
    if (providerList.length === 0) {
      toastErr(
        say("panel.title", {}, "Nyx Media"),
        say("edit.noModels", {}, "No image model that accepts reference images is available."),
      );
      return false;
    }
    const dialog = serviceOrNull("Dialog");
    if (!dialog || typeof dialog.Open !== "function" || typeof ctx.AddDialog !== "function") {
      toastErr(
        say("panel.title", {}, "Nyx Media"),
        say("edit.unavailable", {}, "The edit dialog is not available in this host."),
      );
      return false;
    }
    const first = Array.isArray(jobs) && jobs.length > 0 ? jobs[0] : null;
    const firstProvider = first && typeof first.provider === "string" ? first.provider : "";
    editState.urls = urls;
    editState.provider = providerList.includes(firstProvider) ? firstProvider : providerList[0];
    editState.model = pickEditModel(editState.provider, urls);
    editState.preset = currentPanelPreset();
    editState.busy = false;
    editState.error = "";
    editState.sessionId = currentSessionId() || "";
    editEditor(true);
    bumpEdit();
    try {
      dialog.Open(EDIT_DIALOG_ID, {
        urls: urls.slice(),
        provider: editState.provider,
        model: editState.model,
      });
    } catch (err) {
      toastErr(
        say("panel.title", {}, "Nyx Media"),
        say("edit.unavailable", {}, "The edit dialog is not available in this host."),
      );
      return false;
    }
    return true;
  }

  async function createEditDraft() {
    if (editState.busy) {
      return;
    }
    const editor = editState.editor;
    const prompt =
      editor && typeof editor.Text === "function" ? String(editor.Text() || "").trim() : "";
    editState.error = "";
    try {
      if (prompt === "") {
        throw new Error(say("edit.invalidPrompt", {}, "Write a prompt for the edit first. Nothing was sent."));
      }
      const entry = catalog.catalogEntry(editState.provider, "image", editState.model);
      const limit = entry && entry.references ? entry.references.maxImageUrls : null;
      if (entry && entry.references.imageUrls && limit !== null && editState.urls.length > limit) {
        throw new Error(
          say(
            "edit.tooMany",
            { max: limit, count: editState.urls.length },
            "This model accepts at most " + limit + " reference image(s); " + editState.urls.length + " selected.",
          ),
        );
      }
      const presetList = presets.presetsFor(editState.provider, editState.model);
      const presetEntry = presetList.find((item) => item.id === editState.preset);
      const presetId = presetEntry && presetEntry.available ? presetEntry.id : "";
      editState.busy = true;
      bumpEdit();
      await makeDraftValidated({
        provider: editState.provider,
        kind: "image",
        model: editState.model,
        prompt: prompt,
        options: { image_urls: editState.urls.slice() },
        preset: presetId,
        sessionId: editState.sessionId || currentSessionId() || undefined,
      });
      editState.busy = false;
      closeEditDialog();
      showPanel(true);
      toastOk(
        say("panel.title", {}, "Nyx Media"),
        say("edit.created", {}, "Draft created. Press Generate in the Nyx Media panel to send it; nothing is charged until then."),
      );
    } catch (err) {
      editState.busy = false;
      editState.error = err && err.message ? err.message : String(err);
      bumpEdit();
      toastErr(say("edit.title", {}, "Edit image(s)"), editState.error);
    }
  }

  function renderEditDialog(view, props) {
    // Every change of editState fires changedSignal (bumpEdit), so its version covers the whole dialog.
    if (view && typeof view.Memo === "function" && changedSignal) {
      return view.Memo("nyx-edit-dialog", changedSignal.Version() + "|" + lookKey(), () => buildEditDialog(props));
    }
    return buildEditDialog(props);
  }

  function buildEditDialog(props) {
    const data = props && props.data && typeof props.data === "object" ? props.data : props && typeof props === "object" ? props : {};
    if (Array.isArray(data.urls) && data.urls.length > 0 && editState.urls.length === 0) {
      editState.urls = data.urls.slice();
    }
    const editor = editEditor(false);
    const providerList = editProviders();
    if (!providerList.includes(editState.provider)) {
      editState.provider = providerList[0] || "";
    }
    const models = editModels(editState.provider);
    if (!models.some((entry) => entry.model === editState.model)) {
      editState.model = pickEditModel(editState.provider, editState.urls);
    }
    const entry = catalog.catalogEntry(editState.provider, "image", editState.model);
    const limit = entry && entry.references ? entry.references.maxImageUrls : null;
    const tooMany = Boolean(entry && entry.references.imageUrls && limit !== null && editState.urls.length > limit);
    const presetList = presets.presetsFor(editState.provider, editState.model).filter((item) => item.available);
    const effectivePreset = presetList.some((item) => item.id === editState.preset) ? editState.preset : "custom";
    const presetLabel = (item) => (page && typeof page.t === "function" ? page.t(item.labelKey) : item.id);
    const children = [
      ui.text(say("edit.title", {}, "Edit image(s)"), { size: 15, weight: "semibold", color: "text-strong" }),
      ui.text(
        say("edit.selected", { count: editState.urls.length }, editState.urls.length + " reference image(s)"),
        { size: 12, color: "text-weak", wrap: true },
      ),
      ui.field({
        key: "nyx-edit-prompt",
        editor: editor,
        label: say("edit.prompt", {}, "Prompt"),
        placeholder: say("edit.promptPlaceholder", {}, "Describe the edit…"),
        invalid: editState.error !== "",
        onSubmit: () => {
          swallow(createEditDraft());
        },
      }),
      ui.row({ gap: 8, align: "center", wrap: true }, [
        ui.text(say("edit.provider", {}, "Provider"), { size: 12, color: "text-weak" }),
        ui.select({
          key: "nyx-edit-provider",
          value: editState.provider,
          options: providerList.map((provider) => ({ value: provider, label: providerLabel(provider) })),
          onChange: (event) => {
            const next = event && typeof event.value === "string" ? event.value : editState.provider;
            if (next !== editState.provider) {
              editState.provider = next;
              editState.model = pickEditModel(next, editState.urls);
              bumpEdit();
            }
          },
        }),
        ui.text(say("edit.model", {}, "Model"), { size: 12, color: "text-weak" }),
        ui.select({
          key: "nyx-edit-model",
          value: editState.model,
          options: models.map((item) => ({ value: item.model, label: item.model })),
          onChange: (event) => {
            editState.model = event && typeof event.value === "string" ? event.value : editState.model;
            bumpEdit();
          },
        }),
      ]),
      ui.row({ gap: 8, align: "center", wrap: true }, [
        ui.text(say("edit.preset", {}, "Preset"), { size: 12, color: "text-weak" }),
        ui.select({
          key: "nyx-edit-preset",
          value: effectivePreset,
          options: presetList.map((item) => ({ value: item.id, label: presetLabel(item) })),
          onChange: (event) => {
            editState.preset = event && typeof event.value === "string" ? event.value : effectivePreset;
            bumpEdit();
          },
        }),
      ]),
    ];
    if (tooMany) {
      children.push(
        ui.text(
          say(
            "edit.tooMany",
            { max: limit, count: editState.urls.length },
            "This model accepts at most " + limit + " reference image(s); " + editState.urls.length + " selected.",
          ),
          { size: 12, color: "status-warning", wrap: true, w: "full" },
        ),
      );
    }
    if (editState.error !== "") {
      children.push(
        ui.text(editState.error, { size: 12, color: "status-danger", wrap: true, w: "full" }),
      );
    }
    children.push(
      ui.row({ gap: 8, justify: "end" }, [
        ui.button({
          text: say("edit.cancel", {}, "Cancel"),
          variant: "ghost",
          size: "small",
          disabled: editState.busy,
          onPress: () => closeEditDialog(),
        }),
        ui.button({
          text: say("edit.create", {}, "Create draft"),
          variant: "primary",
          size: "small",
          loading: editState.busy,
          disabled: editState.busy || tooMany || models.length === 0,
          onPress: () => {
            swallow(createEditDraft());
          },
        }),
      ]),
    );
    return ui.col({ key: "nyx-edit", gap: 10, pad: 16, w: "full" }, children);
  }

  // -----------------------------------------------------------------------------------------------------------
  // Studio Composer dialog: contract-driven controls, multimodal references and Midjourney SREF library.
  const STUDIO_DIALOG_ID = "studio";
  let defaultsValue = null;
  let defaultsMemory = "{}";
  try {
    defaultsValue = storeService ? storeService.Value("defaults", "{}") : null;
  } catch (err) {
    defaultsValue = null;
  }
  const defaultsStore = {
    get() {
      return defaultsValue ? defaultsValue.Get() : defaultsMemory;
    },
    set(raw) {
      const text = typeof raw === "string" ? raw : JSON.stringify(raw || {});
      if (defaultsValue) {
        defaultsValue.Set(text);
      } else {
        defaultsMemory = text;
      }
      if (changedSignal) changedSignal.Fire();
    },
  };

  let styleRefsValue = null;
  let styleRefsMemory = "[]";
  try {
    styleRefsValue = storeService ? storeService.Value("styleRefs", "[]") : null;
  } catch (err) {
    styleRefsValue = null;
  }
  const styleRefsStore = {
    get() {
      return styleRefsValue ? styleRefsValue.Get() : styleRefsMemory;
    },
    set(raw) {
      const text = typeof raw === "string" ? raw : JSON.stringify(raw || []);
      if (styleRefsValue) {
        styleRefsValue.Set(text);
      } else {
        styleRefsMemory = text;
      }
    },
  };
  const studioView = studioMod.create({
    ui: ui,
    t: (key, args, fallback) => say(key, args, fallback),
    createEditor: (text) => ctx.CreateEditor(text),
    refresh: () => {
      if (changedSignal) changedSignal.Fire();
    },
    close: () => {
      try {
        const dialog = serviceOrNull("Dialog");
        if (dialog && typeof dialog.Close === "function") dialog.Close();
      } catch (err) {
        // Best effort.
      }
    },
    version: () => (changedSignal ? changedSignal.Version() : 0) + "|" + lookKey(),
    providerLabel: providerLabel,
    galleryItems: () => {
      if (!watcher || typeof watcher.list !== "function") return [];
      const out = [];
      const seen = new Set();
      for (const job of watcher.list().slice().reverse()) {
        if (!job || job.state !== "completed") continue;
        const shortPrompt = String(job.prompt || "").replace(/\s+/g, " ").trim().slice(0, 36);
        const urls = (Array.isArray(job.artifacts) ? job.artifacts : []).filter((u) => panel.isPublicHttpsUrl(u));
        for (const u of urls) {
          if (seen.has(u)) continue;
          seen.add(u);
          out.push({
            url: u,
            label: (job.model ? "[" + job.model + "] " : "") + (shortPrompt || u.split("/").pop() || u),
          });
          if (out.length >= 24) return out;
        }
        const files = (Array.isArray(job.files) ? job.files : []).filter((f) => providers.isLocalImagePath(f));
        for (const f of files) {
          if (seen.has(f)) continue;
          seen.add(f);
          const base = String(f).split(/[\\/]/).pop() || f;
          out.push({
            url: f,
            label: "[local] " + (shortPrompt || base),
          });
          if (out.length >= 24) return out;
        }
      }
      return out;
    },
    styleRefsStore: styleRefsStore,
    defaultsStore: defaultsStore,
    createDraft: (req) => {
      const sessionId = currentSessionId() || undefined;
      return makeDraftValidated({
        provider: req.provider,
        kind: req.kind,
        model: req.model,
        prompt: req.prompt,
        options: req.options,
        preset: req.preset || "",
        presetApplied: true,
        sessionId: sessionId,
      }).then(() => draftCreated("studio.created"));
    },
    // Resolves once the generation is on its way (its card is in the panel), not when it is finished.
    generateNow: async (req) => {
      const provider = providerOf(req.provider);
      const request = { kind: req.kind, model: req.model, prompt: req.prompt, options: req.options };
      const sessionId = currentSessionId() || undefined;
      providers.buildRequest(Object.assign({ provider: provider }, request));
      await requireKey(provider);
      if (watcher) {
        startGeneration(provider, request, sessionId);
        showPanel(true);
        return;
      }
      swallow(
        sendRequest(provider, request).then(
          (out) =>
            toastOk(
              say("studio.title", {}, "Nyx Media Studio"),
              out.files && out.files.length > 0
                ? say("watch.files", { count: out.files.length, folder: out.folder || "" }, out.files.length + " file(s) saved in " + (out.folder || ""))
                : out.downloadError || out.jobId,
            ),
          (err) => toastErr(say("studio.title", {}, "Nyx Media Studio"), err && err.message ? err.message : String(err)),
        ),
      );
    },
  });
  function openStudio(opts) {
    const dialog = serviceOrNull("Dialog");
    if (!dialog || typeof dialog.Open !== "function" || typeof ctx.AddDialog !== "function") {
      toastErr(say("studio.title", {}, "Nyx Media Studio"), say("studio.unavailable", {}, "Studio dialog is not available in this host."));
      return;
    }
    studioView.open(opts || {});
    try {
      dialog.Open(STUDIO_DIALOG_ID);
    } catch (err) {
      toastErr(say("studio.title", {}, "Nyx Media Studio"), say("studio.unavailable", {}, "Studio dialog is not available in this host."));
    }
  }

  function workspaceRelative(fullPath) {
    try {
      const ws = serviceOrNull("Workspace");
      const comp = serviceOrNull("Composer");
      const dir = comp && typeof comp.Directory === "function" ? comp.Directory() : "";
      if (ws && typeof ws.Relative === "function" && dir) {
        return ws.Relative(fullPath, dir) || "";
      }
    } catch (err) {
      // Not inside workspace.
    }
    return "";
  }

  function canPlay(path) {
    const audio = serviceOrNull("Audio");
    if (!audio || typeof audio.PlayFileAsync !== "function") {
      return false;
    }
    return (
      /^https?:\/\//i.test(path) ||
      workspaceRelative(path) !== "" ||
      (typeof audio.PlayBytesAsync === "function" && Boolean(processService))
    );
  }

  // The host plays links and workspace files by path; a saved file outside the workspace is handed to it as bytes.
  async function startAudio(path, current) {
    const audio = serviceOrNull("Audio");
    const src = /^https?:\/\//i.test(path) ? path : workspaceRelative(path);
    if (src !== "") {
      player.sounding();
      return audio.PlayFileAsync(src);
    }
    const res = await processService.RunAsync({
      program: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", READ_AUDIO_SCRIPT],
      env: { NYX_AUDIO: path },
      encoding: "bytes",
      timeout: 20,
    });
    // Stopped, or another song started, while the file was being read.
    if (!current()) {
      return false;
    }
    const bytes = res && res.stdoutBytes;
    if (!bytes || bytes.length === 0 || res.ok !== true) {
      return false;
    }
    const ext = String(path).toLowerCase().split(".").pop();
    const mime =
      ext === "wav" ? "audio/wav" : ext === "m4a" ? "audio/mp4" : ext === "ogg" ? "audio/ogg" : ext === "flac" ? "audio/flac" : "audio/mpeg";
    player.sounding();
    return audio.PlayBytesAsync(bytes, mime);
  }

  // A song goes on only while its controls can be reached: closing or hiding the panel, moving to another chat or
  // removing the job stops it. Behind another tab of the side region it goes on. `seen` waits for the panel to have
  // been open once, since a narrow window draws it in a drawer the host reports as closed.
  function keepPlaying(path, seen) {
    const session = currentSessionId();
    if (seen.session === undefined) {
      seen.session = session;
    } else if (seen.session !== session) {
      return false;
    }
    if (watcher && !watcher.list().some((job) => (job.files || []).includes(path) || (job.artifacts || []).includes(path))) {
      return false;
    }
    let state = "";
    try {
      state = layoutService ? layoutService.PanelState(panel.PANEL_ID) : "";
    } catch (err) {
      return true;
    }
    if (state === "visible" || state === "listed") {
      seen.open = true;
      return true;
    }
    return !seen.open;
  }

  const player = playerMod.create({
    audio: () => serviceOrNull("Audio"),
    start: startAudio,
    spawn: (fn) => (taskApi ? taskApi.spawn(fn) : fn()),
    wait: taskApi ? (seconds) => taskApi.wait(seconds) : undefined,
    keep: keepPlaying,
    changed: () => {
      if (changedSignal && !disposed) changedSignal.Fire();
    },
    tick: () => {
      if (clockSignal && !disposed) clockSignal.Fire();
    },
    failed: () => toastErr(say("panel.title", {}, "Nyx Media"), say("panel.play.failed", {}, "This track could not be played.")),
  });

  const panelView = panel.create({
    requestImage: requestImage,
    deleteFiles: deleteFiles,
    approve: approveDraft,
    cancel: cancelDraft,
    useAsReference: useAsReference,
    edit: openEdit,
    openStudio: openStudio,
    workspaceRelative: workspaceRelative,
    playAudio: (path) => {
      if (!path || !canPlay(path)) {
        return false;
      }
      player.toggle(path);
      return true;
    },
    audioState: (path) => player.state(path),
    audioActive: () => player.active(),
    repeat: repeatJob,
    vary: varyJob,
    retry: retryJob,
    recheck: recheckJob,
    stopWatching: (job) => {
      if (watcher && job && typeof job === "object") {
        watcher.stopWatching(job.provider, job.jobId);
      }
    },
    estimateCost: estimateCostOfJob,
    balanceNotice: balanceNoticeOfJob,
    nativeDetail: nativeDetail,
    rebuild: () => rebuildFromFolder(),
    createEditor: (text) => ctx.CreateEditor(text),
    refresh: () => {
      if (changedSignal) {
        changedSignal.Fire();
      }
    },
    sessionId: currentSessionId,
    reducedMotion: reducedMotion,
    ui: ui,
    images: serviceOrNull("Images"),
    theme: themeService,
    locale: localeId,
    isLocalFile: providers.isLocalImagePath,
    providerLabel: providerLabel,
    // Runs fn after ms; answers how to call it off.
    defer: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    system: systemService,
    toast: toastService,
    t: (key, args, fallback) => say(key, args, fallback),
    watcher: watcher,
    prefs: panelPrefs,
    changed: changedSignal,
    clock: clockSignal,
    now: () => Date.now(),
    ensureTicker: ensureTicker,
  });

  // Tells the watcher what a tool call saved of a finished job, so its card shows the files and stops asking for them.
  function noteSaved(provider, jobId, urls, saved) {
    if (!watcher) {
      return;
    }
    try {
      const ok = saved.files.filter((file) => file.ok);
      watcher.noteSaved(provider, jobId, {
        folder: saved.folder,
        files: ok.map((file) => file.path),
        complete: urls.every((url) => ok.some((file) => file.url === url)),
      });
    } catch (err) {
      // The files are on disk either way; the answer lists them.
    }
  }

  function watchSummary(job) {
    const out = {
      provider: job.provider,
      jobId: job.jobId,
      model: job.model,
      kind: job.kind,
      state: job.state,
    };
    if (job.draftId) {
      out.draftId = job.draftId;
    }
    if (job.state === "watching" || job.state === "sending") {
      out.elapsedSeconds = Math.round((Date.now() - job.createdAt) / 1000);
      if (job.lastError) {
        out.lastError = job.lastError;
      }
    }
    for (const field of ["folder", "files", "artifacts", "credits", "error", "downloadError", "saveState", "favorite", "preset", "imported"]) {
      if (job[field] !== undefined) {
        out[field] = job[field];
      }
    }
    return out;
  }

  // Adds the "watching" fields to a freshly created job, which startGeneration already handed to the watcher.
  function describeWatched(created) {
    created.watching = true;
    created.card = panel.cardBlock(created.provider, created.jobId);
    created.note =
      String(created.note || "") +
      " The plugin now watches this job in the background: it saves the files, refreshes the balance and shows a" +
      " notification when the job finishes. Read the result with nyx_media_pending (waitSeconds up to 20)." +
      " Include this exact fenced block in your reply so the user sees the live card in the chat: " +
      created.card;
    return created;
  }

  // A tool call carries the chat session it came from. A job stored before 0.7.0 has no sessionId, so the panel's
  // "This session" scope cannot see it; the session that just asked about it is adopted once. A job that already
  // has a session is never changed.
  function adoptFromContext(provider, jobId, context) {
    if (!watcher || !context || typeof context !== "object") {
      return false;
    }
    const sessionId = context.sessionId;
    if (typeof sessionId !== "string" || sessionId === "" || typeof jobId !== "string" || jobId === "") {
      return false;
    }
    try {
      return watcher.adoptSession(provider, jobId, sessionId) === true;
    } catch (err) {
      // A store that refuses the write must not fail a tool call the provider already answered.
      return false;
    }
  }

  ctx.AddMcpTool({
    name: "nyx_media_key_status",
    description:
      "Say whether a media provider's API key is stored. Returns { provider, configured }. The value is never returned.",
    inputSchema: {
      type: "object",
      properties: { provider: PROVIDER_SCHEMA },
      required: ["provider"],
      additionalProperties: false,
    },
    call: async (args) => {
      const provider = providerOf(args.provider);
      if (provider === "openai" && isOpenAiCodex()) {
        return { provider: provider, configured: true, mode: "codex" };
      }
      const value = await secrets().GetAsync(secretName(provider));
      return { provider: provider, configured: typeof value === "string" && value.length > 0 };
    },
  });

  ctx.AddMcpTool({
    name: "nyx_media_delete_key",
    description:
      "Delete a media provider's stored API key, after the user confirms it in a dialog of the app. Returns { provider," +
      " key, deleted, note? }. Deleting a missing key is not an error.",
    inputSchema: {
      type: "object",
      properties: { provider: PROVIDER_SCHEMA },
      required: ["provider"],
      additionalProperties: false,
    },
    call: async (args) => {
      const provider = providerOf(args.provider);
      const key = secretName(provider);
      const label = providerLabel(provider);
      // The key belongs to the user: an agent may ask for this, and only they decide.
      const work = confirmed({
        title: say("deleteKey.title", { provider: label }, `Delete the ${label} key?`),
        body: say("deleteKey.agent", {}, "The agent asked for this. The key cannot be recovered from here."),
        confirmLabel: say("action.delete", {}, "Delete"),
        cancelLabel: say("panel.approval.cancel", {}, "Cancel"),
        destructive: true,
      }).then(async (yes) => {
        if (!yes) {
          return { provider: provider, key: key, deleted: false, note: "not confirmed by the user; the key is still stored" };
        }
        const deleted = await secrets().DeleteAsync(key);
        if (page) {
          page.keyDeleted(provider);
        }
        return { provider: provider, key: key, deleted: deleted === true };
      });
      return within(work, CALL_BUDGET_MS, {
        provider: provider,
        key: key,
        deleted: false,
        note: "waiting for the user to confirm in the app; ask again later with nyx_media_key_status",
      });
    },
  });

  ctx.AddMcpTool({
    name: "nyx_media_check_key",
    description:
      "Validate a media provider's stored API key with one free, read-only GET (reapi balance, cometapi token usage," +
      " openai models). No generation, no POST, nothing billed. Returns { provider, configured, status, ok, note };" +
      " with no key stored it returns { provider, configured: false } and sends nothing. The key is never returned.",
    inputSchema: {
      type: "object",
      properties: { provider: PROVIDER_SCHEMA },
      required: ["provider"],
      additionalProperties: false,
    },
    call: async (args) => {
      const provider = providerOf(args.provider);
      if (provider === "openai" && isOpenAiCodex()) {
        const st = await codexMod.checkStatus(processService);
        return { provider: provider, configured: st.ok, mode: "codex", status: st.ok ? 200 : 0, ok: st.ok, note: st.note };
      }
      const value = await secrets().GetAsync(secretName(provider));
      if (typeof value !== "string" || value.length === 0) {
        return { provider: provider, configured: false };
      }
      return check.checkKey(provider, value, { http: hostHttp });
    },
  });

  ctx.AddMcpTool({
    name: "nyx_media_generate",
    description:
      "Create ONE billable media job at the provider. Always use this tool (never ad-hoc curl/python/shell scripts)" +
      " for any supported image, video or music model so generations respect the user's approval guard, save into" +
      " the Nyx Media download folder, and appear in the Nyx Media gallery." +
      " With 'Approve each generation' on (the default in Settings › Nyx Media), nothing is sent or charged yet:" +
      " this call validates the request, stores a draft and returns { provider, model, kind, draftId, status:" +
      " 'awaiting_approval', card, note }, and the user sends it by pressing Generate on the card; do not call" +
      " this tool again for the same request. With approval off (or no background watcher), confirmSpend must be" +
      " the boolean true: without it the call is refused before any request is sent, and there is no default;" +
      " then async jobs return { provider, model, jobId, status, note } and the plugin watches them, while" +
      " synchronous models (google Gemini image models, openai, CometAPI gpt-image / gemini-nano-banana-3)" +
      " complete in the POST, save their files and return { provider, model, jobId, status: 'completed', files }." +
      " The body of the answer and the headers are never returned. The POST is never retried. provider is reapi," +
      " cometapi, openai or google (omitting provider/model uses Settings › Nyx Media default models)." +
      " Check async or approved jobs with nyx_media_pending in short calls. The approval card and the live job" +
      " card are in the Nyx Media side panel; do not paste the returned card block in the chat.",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        kind: { type: "string", enum: providers.KINDS, description: "image, video or music." },
        model: { type: "string", description: "The provider's model id, as in nyx_media_build_request." },
        prompt: { type: "string", description: "The prompt. Required and non-empty." },
        options: {
          type: "object",
          description: "Provider fields for this model. Unknown fields are refused rather than sent.",
        },
        confirmSpend: {
          type: "boolean",
          description:
            "Optional while 'Approve each generation' is on: the call then only creates an approval draft and" +
            " sends nothing, whatever this holds. With approval off it must be exactly true: it is the spend" +
            " guard, so a missing or non-true value sends nothing.",
        },
      },
      required: ["kind", "prompt"],
      additionalProperties: false,
    },
    call: async (args, context) => {
      const started = Date.now();
      const defs = defaultsMod.normalize(defaultsStore.get());
      const resolvedGlobal = !args.provider ? defaultsMod.resolveGlobal(defs, args.kind) : null;
      const rawProvider = args.provider || (resolvedGlobal ? resolvedGlobal.provider : "");
      const provider = providerOf(rawProvider);
      const model =
        (typeof args.model === "string" && args.model.trim() !== "" ? args.model.trim() : "") ||
        (!args.provider && resolvedGlobal && resolvedGlobal.provider === provider ? resolvedGlobal.model : "") ||
        defaultsMod.resolveForProvider(defs, provider, args.kind);
      // The builder decides every model: an unknown provider, kind, model or option (or an empty prompt) throws
      // here, before a draft exists or anything is sent.
      const request = providers.buildRequest({
        provider: provider,
        kind: args.kind,
        model: model,
        prompt: args.prompt,
        options: args.options,
      });
      const useCodex = provider === "openai" && isOpenAiCodex();
      const value = useCodex ? "" : await secrets().GetAsync(secretName(provider));
      if (!useCodex && (typeof value !== "string" || value.length === 0)) {
        throw new Error(`no ${provider} key is stored; add it in Settings › Nyx Media first. Nothing was sent.`);
      }
      const resolvedSessionId =
        (context && typeof context.sessionId === "string" && context.sessionId.trim() !== ""
          ? context.sessionId.trim()
          : "") ||
        currentSessionId() ||
        undefined;
      // Approval on: store the draft and let the user spend from the card. Passing confirmSpend does not skip
      // the card; only the Generate button on it does, and it posts exactly once in the background.
      if (approvalOn() && watcher && typeof watcher.draft === "function") {
        const draft = watcher.draft({
          provider: provider,
          kind: args.kind,
          model: model,
          prompt: args.prompt,
          options: args.options,
          sessionId: resolvedSessionId,
        });
        showPanel(true);
        // In the app a toast; outside it (another window in front) a system notification, so the card is seen.
        const askTitle = say("approval.toast", {}, "Nyx Media: approve the generation");
        const askBody = say("approval.toastBody", {}, "Press Generate on the card to send it. Nothing is charged until then.");
        if (toastService && typeof toastService.Success === "function") {
          toastService.Success(askTitle, askBody);
        }
        if (notificationsService && typeof notificationsService.Notify === "function") {
          try {
            notificationsService.Notify({ title: askTitle, body: askBody, sound: true });
          } catch (err) {
            // A missing notification is not a reason to lose the draft.
          }
        }
        const card = panel.cardBlock(provider, draft.jobId);
        return {
          provider: provider,
          model: model,
          kind: args.kind,
          draftId: draft.jobId,
          status: "awaiting_approval",
          card: card,
          note:
            "Nothing was sent or charged yet. The approval card is open in the Nyx Media side panel, in front;" +
            " the user presses Generate or Cancel there. Tell the user in one line, in English: \"Press Generate in the" +
            " Nyx Media panel.\" Do not paste the card" +
            " block: Rune draws custom code blocks only for its own ui fences, so it would show as plain code." +
            " Do not call nyx_media_generate again for this request. After approval the plugin creates the job," +
            " watches it, saves the files and notifies the user. Then wait in short calls with nyx_media_pending" +
            " (waitSeconds 20) until this draftId is completed or cancelled; when completed, read its files (they" +
            " are listed in nyx_media_pending) so the chat shows the images.",
        };
      }
      // Approval on but no watcher (a host without the task service): there is no card to approve with,
      // so refuse instead of letting the agent's confirmSpend stand in for the user's approval. Turning
      // the setting off in Settings is the user's own choice to generate directly again.
      if (approvalOn()) {
        throw new Error(
          "Approve each generation is on, but the approval card is not available in this host (no background task service);" +
            " nothing was sent. Turn off 'Approve each generation' in Settings \u203a Nyx Media to generate directly with confirmSpend.",
        );
      }
      // Approval off: the spend guard alone stands between the agent and the POST.
      if (args.confirmSpend !== true) {
        throw new Error(
          "confirmSpend must be the boolean true: nyx_media_generate creates a billable job at the provider." +
            " Nothing was sent.",
        );
      }
      const sent = Date.now();
      const wanted = { kind: args.kind, model: model, prompt: args.prompt, options: args.options };
      let answer = null;
      let settled = null;
      let running = null;
      if (watcher) {
        running = startGeneration(provider, wanted, resolvedSessionId, (out) => {
          answer = out;
        });
        showPanel();
        settled = await within(running.done, CALL_BUDGET_MS - (sent - started), "late");
      } else {
        answer = await sendRequest(provider, wanted);
        refreshBalanceLater(provider);
      }
      if (settled === "late") {
        // The host ends a tool call after 30 s, and some providers take minutes: the generation goes on without it.
        const card = panel.cardBlock(provider, running.job.jobId);
        return {
          provider: provider,
          model: model,
          kind: args.kind,
          jobId: running.job.jobId,
          status: "sending",
          card: card,
          note:
            "The request was sent once and the provider has not answered yet. Do not call nyx_media_generate again for" +
            " this request: it would be charged twice. The plugin goes on in the background, saves the files and" +
            " notifies the user. Wait with nyx_media_pending (waitSeconds 20) until this job is no longer sending.",
        };
      }
      if (settled && (settled.state === "failed" || settled.state === "unknown")) {
        throw new Error(settled.error || "the generation failed");
      }
      if (request.poll) {
        return watcher ? describeWatched(answer) : answer;
      }
      return {
        provider: answer.provider,
        model: answer.model,
        kind: args.kind,
        jobId: answer.jobId,
        status: "completed",
        files: answer.files,
        folder: answer.folder,
        artifacts: answer.artifacts,
        downloadError: answer.downloadError,
        note:
          answer.files && answer.files.length > 0
            ? "Generation completed and saved. Read its files so the chat shows the result."
            : "Generation completed." + (answer.downloadError ? " File save note: " + answer.downloadError : ""),
      };
    },
  });
  ctx.AddMcpTool({
    name: "nyx_media_pending",
    description:
      "List the generation jobs the plugin is watching in the background, and the ones that finished, newest first." +
      " Free: it reads the plugin's own list and calls no provider. A job is created by nyx_media_generate and" +
      " watched until it is completed, failed or times out; its files are saved and a notification is shown with" +
      " nobody asking. Pass waitSeconds (0 to 20) to wait for a watching job to finish before answering; call it" +
      " again if it is still watching. A generation waiting for the user stands at state approval (sending while" +
      " its POST is in flight, cancelled if the user pressed Cancel on the card; nothing was charged for a" +
      " cancelled draft). Returns { watching, jobs[] } with state approval, sending, cancelled, watching," +
      " completed, failed, timeout or error, and for a completed job its folder, files, credits and artifact" +
      " URLs. When the newest" +
      " job is a finished image saved as a PNG, JPEG or WebP of at most 4 MB, the answer also carries that image" +
      " inline, so it can be shown without opening the folder.",
    inputSchema: {
      type: "object",
      properties: {
        waitSeconds: {
          type: "number",
          description: "Seconds to wait for a watching job to finish, 0 to 20. Default 0: answer at once.",
        },
        onlyWatching: { type: "boolean", description: "List only the jobs still being watched." },
      },
      additionalProperties: false,
    },
    call: async (args) => {
      if (!watcher) {
        throw new Error("background watching is not available in this host; check a job with nyx_media_job_status");
      }
      const seconds = Math.min(20, Math.max(0, Math.floor(Number(args.waitSeconds) || 0)));
      const before = watcher.runningCount();
      for (let i = 0; i < seconds && before > 0 && watcher.runningCount() >= before; i++) {
        await taskApi.wait(1);
      }
      let jobs = watcher.list().slice().reverse();
      if (args.onlyWatching === true) {
        jobs = jobs.filter((job) => job.state === "watching" || job.state === "sending");
      }
      // No session is adopted here: this list spans every session, so claiming its jobs for the caller would be wrong.
      const payload = { watching: watcher.watchingCount(), jobs: jobs.slice(0, 20).map(watchSummary) };
      const newest = payload.jobs.length > 0 ? payload.jobs[0] : null;
      const inline = newest && newest.state === "completed" ? await inlineImage(newest) : null;
      if (inline) {
        // An McpImage: the same JSON as the text part, plus the picture itself.
        return { text: JSON.stringify(payload), image: inline.image, mimeType: inline.mimeType };
      }
      return payload;
    },
  });

  ctx.AddMcpTool({
    name: "nyx_media_watch",
    description:
      "Start watching a job that already exists, such as one created before this plugin version or by another tool." +
      " Free: it only reads the job's status and, when it is completed, saves the files. The plugin then shows a" +
      " notification, as for jobs nyx_media_generate creates. model is required for cometapi. Read the result with" +
      " nyx_media_pending.",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        jobId: { type: "string", description: "The job id to watch." },
        model: { type: "string", description: "The create call's model; required for cometapi." },
        kind: { type: "string", enum: providers.KINDS, description: "image, video or music; sets how long to wait." },
      },
      required: ["provider", "jobId"],
      additionalProperties: false,
    },
    call: async (args, context) => {
      if (!watcher) {
        throw new Error("background watching is not available in this host; check a job with nyx_media_job_status");
      }
      const provider = providerOf(args.provider);
      if (provider === "cometapi" && (typeof args.model !== "string" || args.model.trim() === "")) {
        throw new Error("model is required to watch a cometapi job: its poll URL is per model family");
      }
      const job = watcher.track({
        provider: provider,
        jobId: args.jobId,
        model: args.model,
        kind: args.kind,
        sessionId: context && context.sessionId,
      });
      // A job that already existed was not given the session by track: adopt it for the chat that asks.
      adoptFromContext(provider, job.jobId, context);
      showPanel();
      const card = panel.cardBlock(job.provider, job.jobId);
      return Object.assign(watchSummary(job), {
        note:
          "watching; the plugin saves the files and shows a notification when the job finishes. The live card is" +
          " in the Nyx Media side panel; do not paste the card block in the chat.",
        card: card,
      });
    },
  });

  ctx.AddMcpTool({
    name: "nyx_media_job_status",
    description:
      "Check a generated job with ONE GET: no loop, no wait. Maps the provider's status to completed, failed," +
      " processing, queued, modal or other. A completed job returns { provider, jobId, status, artifacts," +
      " credits?, downloads, note }: the artifact URLs, usage.credits when reported, and the files saved to the" +
      " download folder (set download=false to skip saving). A completed job also refreshes the balance shown in" +
      " Settings › Nyx Media. model is required for cometapi. jobId must match [A-Za-z0-9._-].",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        jobId: { type: "string", description: "The jobId nyx_media_generate returned." },
        model: {
          type: "string",
          description: "The create call's model. Required for cometapi; ignored for reapi.",
        },
        kind: {
          type: "string",
          enum: providers.KINDS,
          description: "Optional; for cometapi it is inferred from the model when omitted.",
        },
        download: {
          type: "boolean",
          description: "Save a completed job's files to the download folder. Default true.",
        },
      },
      required: ["provider", "jobId"],
      additionalProperties: false,
    },
    call: async (args, context) => {
      const started = Date.now();
      const provider = providerOf(args.provider);
      if (typeof args.jobId !== "string" || args.jobId.trim() === "") {
        throw new Error("jobId must be a non-empty string");
      }
      adoptFromContext(provider, args.jobId.trim(), context);
      const useCodex = provider === "openai" && isOpenAiCodex();
      const value = useCodex ? "" : await secrets().GetAsync(secretName(provider));
      if (!useCodex && (typeof value !== "string" || value.length === 0)) {
        throw new Error(`no ${provider} key is stored; add it in Settings › Nyx Media first. Nothing was sent.`);
      }
      const out = await generate.jobStatus(args, value, { http: hostHttp });
      if (out.status !== "completed") {
        return out;
      }
      // Completed: the balance changed, and the files are saved now, before their links expire.
      refreshBalanceLater(provider);
      const artifacts = Array.isArray(out.artifacts) ? out.artifacts : [];
      const inline = Array.isArray(out.inline) ? out.inline : [];
      // Inline bytes are written to disk below; they are never returned to the model.
      delete out.inline;
      if (args.download === false || (artifacts.length === 0 && inline.length === 0)) {
        return out;
      }
      try {
        out.downloads = await saveToDisk(
          provider + "-" + out.jobId,
          provider,
          artifacts,
          inline,
          CALL_BUDGET_MS - (Date.now() - started),
        );
        noteSaved(provider, out.jobId, artifacts, out.downloads);
        out.note =
          "completed: " +
          out.downloads.note +
          (out.downloads.error ? " (" + out.downloads.error + ")" : "");
      } catch (err) {
        out.downloadError = err && err.message ? err.message : String(err);
      }
      return out;
    },
  });

  ctx.AddMcpTool({
    name: "nyx_media_download",
    description:
      "Save generated files to the download folder set in Settings › Nyx Media (default: Downloads\\nyx-media)." +
      " Give either urls (artifact URLs from nyx_media_job_status) or provider + jobId (+ model for cometapi) to" +
      " look the job up first. Free: it only downloads, and sends no API key to a file server (except Google's own," +
      " for its own videos, given by provider + jobId). reAPI's" +
      " artifact host goes through the download proxy when one is set. Returns { folder, saved, files, pending? }.",
    inputSchema: {
      type: "object",
      properties: {
        urls: { type: "array", items: { type: "string" }, description: "https artifact URLs to save." },
        provider: PROVIDER_SCHEMA,
        jobId: { type: "string", description: "A job to look up and save, instead of urls." },
        model: { type: "string", description: "The create call's model; required for cometapi jobs." },
        name: { type: "string", description: "Optional file name prefix; [A-Za-z0-9._-] only." },
      },
      additionalProperties: false,
    },
    call: async (args, context) => {
      const started = Date.now();
      let urls = Array.isArray(args.urls) ? args.urls : [];
      let inline = [];
      let prefix = typeof args.name === "string" ? args.name : "";
      let known = null;
      let from = "";
      if (urls.length === 0) {
        if (typeof args.jobId !== "string" || args.jobId.trim() === "") {
          throw new Error("give urls, or provider and jobId");
        }
        const provider = providerOf(args.provider);
        adoptFromContext(provider, args.jobId.trim(), context);
        const value = await secrets().GetAsync(secretName(provider));
        if (typeof value !== "string" || value.length === 0) {
          throw new Error(`no ${provider} key is stored; add it in Settings › Nyx Media first`);
        }
        const job = await generate.jobStatus(args, value, { http: hostHttp });
        if (job.status !== "completed") {
          return { jobId: job.jobId, status: job.status, note: "the job is not completed yet; nothing was saved" };
        }
        urls = Array.isArray(job.artifacts) ? job.artifacts : [];
        inline = Array.isArray(job.inline) ? job.inline : [];
        prefix = prefix || provider + "-" + job.jobId;
        from = provider;
        known = watcher ? watcher.findCard(provider, job.jobId) : null;
      }
      if (urls.length === 0 && inline.length === 0) {
        throw new Error("no artifact URL to save");
      }
      // When URLs are given directly there may be no name and no jobId: make a safe, unique prefix so two
      // consecutive downloads never write the same file. A supplied jobId keeps the job's own name.
      const jobPart = typeof args.jobId === "string"
        ? args.jobId.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, "").slice(0, 80)
        : "";
      const fallbackPrefix = jobPart
        ? (PROVIDER_LIST.includes(args.provider) ? args.provider + "-" : "nyx-media-") + jobPart
        : "nyx-media-" + started.toString(36) + "-" + (++downloadSeq);
      const saved = await saveToDisk(
        prefix || fallbackPrefix,
        from,
        urls,
        inline,
        CALL_BUDGET_MS - (Date.now() - started),
      );
      if (known) {
        noteSaved(known.provider, known.jobId, urls, saved);
      } else if (watcher) {
        watcher.importFiles(
          saved.files.filter((file) => file.ok).map((file) => ({ path: file.path, mtimeMs: Date.now() })),
        );
      }
      return saved;
    },
  });

  ctx.AddMcpTool({
    name: "nyx_media_build_request",
    description:
      "Build the HTTP request a media provider expects, without sending it and without needing a key." +
      " Returns { method, url, headers, body, poll }; Authorization is always 'Bearer <redacted>' and poll is the" +
      " GET URL for an asynchronous job, or null when the POST answers with the result. kind is image, video or" +
      " music;" +
      " options are the provider's own fields (size, quality, seconds, duration, mode, sound, aspect_ratio...)." +
      " An unknown provider, kind, model or option is an error that names what is allowed.",
    inputSchema: {
      type: "object",
      properties: {
        provider: PROVIDER_SCHEMA,
        kind: { type: "string", enum: providers.KINDS, description: "image, video or music." },
        model: {
          type: "string",
          description:
            "The provider's model id, such as gpt-image-2, seedream-5-0-pro-260628, midjourney," +
            " doubao-seedance-2.5-face.",
        },
        prompt: { type: "string", description: "The prompt. Required and non-empty." },
        options: {
          type: "object",
          description: "Provider fields for this model. Unknown fields are refused rather than sent.",
        },
      },
      required: ["provider", "kind", "model", "prompt"],
      additionalProperties: false,
    },
    call: (args) => {
      return providers.buildRequest({
        provider: args.provider,
        kind: args.kind,
        model: args.model,
        prompt: args.prompt,
        options: args.options,
      });
    },
  });

  ctx.AddMcpTool({
    name: "nyx_media_catalog",
    description:
      "List available Nyx Media models, supported controls, URL limits, shape presets and verified cost estimates." +
      " Pure local lookup: sends no network request and requires no API key.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: providers.PROVIDERS, description: "Filter by provider: reapi, cometapi or openai." },
        kind: { type: "string", enum: providers.KINDS, description: "Filter by kind: image, video or music." },
        model: { type: "string", description: "Optional model id to inspect one entry in detail." },
        editing: { type: "boolean", description: "When true, return only image models that accept reference images." },
      },
      additionalProperties: false,
    },
    call: (args) => {
      const opts = args && typeof args === "object" ? args : {};
      if (typeof opts.model === "string" && opts.model.trim() !== "") {
        const entry = catalog.catalogEntry({
          provider: opts.provider,
          kind: opts.kind,
          model: opts.model.trim(),
        });
        if (!entry) {
          throw new Error("unknown model: " + opts.model);
        }
        return {
          models: [entry],
          presets: entry.kind === "image" ? presets.presetsFor(entry) : [],
          estimate: catalog.estimateCost({ provider: entry.provider, kind: entry.kind, model: entry.model }),
        };
      }
      const filter = {};
      if (typeof opts.provider === "string") {
        filter.provider = opts.provider;
      }
      if (typeof opts.kind === "string") {
        filter.kind = opts.kind;
      }
      const models = opts.editing === true
        ? catalog.listImageModelsWithReferences(filter)
        : catalog.listCatalog(filter);
      return {
        models: models.map((entry) =>
          Object.assign({}, entry, {
            estimate: catalog.estimateCost({ provider: entry.provider, kind: entry.kind, model: entry.model }),
          }),
        ),
        presets: presets.listPresets ? presets.listPresets() : presets.PRESETS,
        defaults: defaultsMod.normalize(defaultsStore.get()),
      };
    },
  });

  // -----------------------------------------------------------------------------------------------------------
  // Settings › Nyx Media (milestone 3): the same keys, pasted once in a secure field. The page is registered even
  // without the keyring, because it then says so in one line instead of showing key fields.
  page = settingsPage.create(ctx, {
    providers: providers,
    check: check,
    balance: balance,
    http: hostHttp,
    secrets: secretsOrNull,
    secretName: secretName,
    checkValue: checkValue,
    defaultsStore: defaultsStore,
    openaiMode: openaiModeStore,
    confirm: confirmed,
    look: lookKey,
    checkCodex: () => codexMod.checkStatus(processService),
    downloads: downloads,
    approval: { get: approvalMode, set: setApprovalMode },
    showComposerPill: { get: composerPillMode, set: setShowComposerPill },
    showComposerToolbar: { get: composerToolbarMode, set: setShowComposerToolbar },
    // CometAPI's balance needs a personal access token (Usage → View), stored apart from its API key.
    usageSecretName: COMETAPI_USAGE_SECRET,
    rebuild: () => rebuildFromFolder(),
  });
  // The panel launcher is the only New tab entry: a session.panel menu item would list the same panel a second
  // time, without the description. The photo icon matches the plugin's media icon elsewhere.
  if (typeof ctx.AddPanel === "function") ctx.AddPanel({
    id: panel.PANEL_ID,
    order: 40,
    title: page.t("panel.title"),
    description: page.t("panel.description"),
    icon: "outline-photo",
    width: 380,
    mobile: { title: page.t("panel.title"), order: 50, kind: "drawer", icon: "outline-photo" },
    render: (view, props) => {
      noteSession(props);
      return panelView.render(view, props);
    },
    onFocus: () => ensureTicker(),
    onClose: () => player.stop(),
  });

  // A fenced "nyx-media" block in a reply is drawn as that job's live card, right inside the message.
  if (typeof ctx.AddCodeBlock === "function") {
    ctx.AddCodeBlock({
      id: "job",
      languages: ["nyx-media"],
      render: (view, props) => {
        noteSession(props);
        return panelView.renderCodeBlock(view, props);
      },
    });
  }

  if (typeof ctx.AddDialog === "function") {
    try {
      ctx.AddDialog({
        id: EDIT_DIALOG_ID,
        title: page.t("edit.title"),
        size: "medium",
        render: (view, props) => renderEditDialog(view, props),
      });
      ctx.AddDialog({
        id: STUDIO_DIALOG_ID,
        title: say("studio.title", {}, "Nyx Media Studio"),
        size: "tall",
        render: (view) => {
          return studioView.render(view);
        },
      });
    } catch (err) {
      // A host without dialogs keeps the gallery; Edit then only explains itself through the panel.
    }
  }

  if (typeof ctx.AddCommand === "function") {
    ctx.AddCommand({
      id: "open-studio",
      title: say("studio.title", {}, "Nyx Media Studio") + ": " + say("studio.open", {}, "New generation"),
      keywords: "nyx media studio create generate image video music sref crear generar",
      section: "general",
      run: () => openStudio({}),
    });
    ctx.AddCommand({
      id: "open-panel",
      title: page.t("panel.open"),
      keywords: "nyx media images video music generations imagenes video musica generaciones",
      section: "general",
      run: () => {
        if (layoutService) {
          layoutService.OpenPanel(panel.PANEL_ID);
        }
      },
    });
    // Open the panel already filtered by kind or by shape preset. These only write the panel preferences:
    // no text is routed into the composer and nothing is generated or sent.
    const kindCommands = [
      ["open-images", "command.images", "image"],
      ["open-video", "command.video", "video"],
      ["open-music", "command.music", "music"],
    ];
    for (const [id, key, kind] of kindCommands) {
      ctx.AddCommand({
        id: id,
        title: page.t(key),
        keywords: "nyx media " + kind + " imagen video musica",
        section: "general",
        run: () => openPanelWith({ kind: kind, preset: "" }),
      });
    }
    for (const presetId of ["wallpaper", "mobile", "post"]) {
      ctx.AddCommand({
        id: "open-preset-" + presetId,
        title: page.t("command." + presetId),
        keywords: "nyx media " + presetId + " preset imagen fondo movil",
        section: "general",
        run: () => openPanelWith({ kind: "image", preset: presetId }),
      });
    }
  }

  try {
    if (typeof ctx.AddComposerPill === "function") {
      composerPill =
        ctx.AddComposerPill({
          id: "nyx-media",
          order: 40,
          show: () => {
            if (!composerPillOn()) {
              return null;
            }
            return { icon: "outline-photo", label: page.t("panel.title"), title: page.t("panel.open") };
          },
          run: () => openPanelWith({}),
        }) || null;
    }
  } catch (err) {
    // The pill is an extra way in; the commands and the panel tab remain.
  }

  // The composer's + menu (contract 1.22): Image and Video open the panel already filtered to that kind.
  try {
    if (typeof ctx.AddMenuItem === "function") {
      ctx.AddMenuItem({
        menu: "composer.add",
        id: "nyx-composer-image",
        order: 40,
        title: page.t("composer.image"),
        icon: "outline-photo",
        run: () => openPanelWith({ kind: "image", preset: "" }),
      });
      ctx.AddMenuItem({
        menu: "composer.add",
        id: "nyx-composer-video",
        order: 41,
        title: page.t("composer.video"),
        icon: "outline-video",
        run: () => openPanelWith({ kind: "video", preset: "" }),
      });
      ctx.AddMenuItem({
        menu: "composer.add",
        id: "nyx-composer-music",
        order: 42,
        title: page.t("composer.music"),
        icon: "outline-audio",
        run: () => openPanelWith({ kind: "music", preset: "" }),
      });
    }
  } catch (err) {
    // A host without composer.add keeps the commands, pill and panel tab.
  }

  // @img: mention provider (contract 1.22): completed images and videos with a public URL, from memory only.
  try {
    if (typeof ctx.AddMentionProvider === "function") {
      ctx.AddMentionProvider({
        id: "nyx",
        label: page.t("mention.label"),
        icon: "outline-photo",
        prefix: MENTION_PREFIX,
        query: (text) => mentionItems(text),
      });
    }
  } catch (err) {
    // Mentions are an extra way in; useAsReference and the gallery remain.
  }

  // Composer toolbar (contract 1.22): shows the running count only while at least one job is in progress.
  function renderComposerToolbar(view, props) {
    try {
      if (!composerToolbarOn()) {
        return null;
      }
      const count = watcher && typeof watcher.runningCount === "function" ? watcher.runningCount() : watcher && typeof watcher.watchingCount === "function" ? watcher.watchingCount() : 0;
      if (!(count > 0)) {
        return null;
      }
      const compact = Boolean(props && props.compact === true);
      const label = say("composer.toolbar", { count: count }, "Nyx: " + count + " running");
      const open = () => {
        try {
          openPanelWith({});
        } catch (err) {
          // Opening the panel is best effort.
        }
      };
      const build = () => {
        if (compact) {
          return ui.iconButton({
            key: "nyx-composer-toolbar",
            icon: "outline-photo",
            label: label,
            help: label,
            variant: "ghost",
            size: "small",
            onPress: open,
          });
        }
        const children = [];
        if (!reducedMotion() && typeof ui.progressBar === "function") {
          children.push(
            ui.progressBar({
              key: "nyx-composer-progress",
              w: 40,
              height: 3,
              indeterminate: true,
              tone: "accent",
              label: label,
            }),
          );
        }
        children.push(
          ui.button({
            key: "nyx-composer-toolbar",
            icon: "outline-photo",
            text: label,
            help: label,
            variant: "ghost",
            size: "small",
            onPress: open,
          }),
        );
        return ui.row({ key: "nyx-composer-toolbar-row", gap: 6, align: "center" }, children);
      };
      const version = [
        changedSignal ? changedSignal.Version() : 0,
        count,
        compact ? "1" : "0",
        reducedMotion() ? "1" : "0",
        label,
      ].join("|");
      if (view && typeof view.Memo === "function") {
        return view.Memo("nyx-composer-toolbar", version, build);
      }
      return build();
    } catch (err) {
      return null;
    }
  }

  try {
    if (typeof ctx.AddSlot === "function") {
      composerToolbar =
        ctx.AddSlot({
          id: "nyx-composer-toolbar",
          at: "composer.toolbar",
          order: 40,
          render: (view, props) => renderComposerToolbar(view, props),
        }) || null;
    }
  } catch (err) {
    // Hosts without composer.toolbar keep the commands, menus and panel tab.
  }

  ctx.AddSettingsPage({
    id: "nyx-media",
    title: page.t("page.title"),
    description: page.t("page.description"),
    icon: "lock",
    entries: page.entries,
    render: page.render,
  });

  maybeAutoImport();
});
