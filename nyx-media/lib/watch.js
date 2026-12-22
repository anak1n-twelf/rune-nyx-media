"use strict";

const scan = require("./scan");

// Background watch of generation jobs.
//
// A job created by nyx_media_generate is registered here. A task polls it (one free GET each time, through the
// same lib/generate.jobStatus the tool uses), and when it finishes the files are saved, the balance is refreshed and
// a notification is shown, with nobody asking. The jobs live in a store value, so a restart of the app resumes the
// ones still running and the finished ones can be read back with nyx_media_pending. A generation awaiting the
// user's approval click is stored the same way, in state "approval" with its full request attached; approving
// it sends the POST and turns the same entry into a watched job.
//
// Two different "cancel" ideas, kept apart on purpose:
// - cancel() drops a draft still in "approval", before anything was sent or charged (state "cancelled").
// - stopWatching() only stops this plugin from polling a job already created at the provider (state
//   "stopped"). The provider job is NOT cancelled: no cancel endpoint was verified for any provider in
//   lib/providers.js or lib/generate.js (only a create POST and a status GET exist there), so none is
//   invented here and nothing claims the provider cancelled it.
// A finished, non-completed entry keeps a sanitised, bounded copy of its request in "retryRequest" so
// retry() can create a NEW approval draft from it; retry never sends a POST by itself. recheck() makes one
// free status GET for a job in a doubtful state (timeout/error/stopped) and settles it if the provider
// now reports a terminal status. No retry or recheck exists while an entry is watching, sending or
// awaiting approval.
//
// This module holds no key and no UI. Everything that touches the host comes in through `deps`:
//   poll(job)            -> { status, artifacts?, credits?, note?, progress? }  one GET; may throw (network, HTTP)
//   finish(job, outcome) -> { folder?, files?, error? }               saves the files, refreshes the balance
//   notify(job)          -> void                                      tells the user; failures are swallowed
//   store                -> { get(), set(list) }                       the persisted list of jobs
//   sleep(seconds)       -> Promise                                   the host's task.wait
//   spawn(fn)            -> void                                      the host's task.spawn
//   now()                -> milliseconds                              wall clock

// How long a job may stay unfinished before the watcher gives up, by kind (seconds). Video and music are slow.
const BUDGET_S = { image: 900, video: 2700, music: 1800 };
const DEFAULT_BUDGET_S = 900;

// Polls often at first, then less: most images finish in under a minute, a song takes a few.
function intervalFor(elapsedS) {
  if (elapsedS < 30) {
    return 3;
  }
  if (elapsedS < 120) {
    return 6;
  }
  return 15;
}

// Consecutive failed polls before the watcher stops with state "error", for a permanent answer only (HTTP 400,
// 401, 403, 404, 410). A transient failure (no answer, 5xx, 429) is retried until the job's budget runs out.
const MAX_ERRORS = 8;
const PERMANENT_ERROR = /\bHTTP (400|401|403|404|410)\b/;
const ERROR_WAIT_S = 15;
// The store keeps this many finished jobs, the newest last. A job still being watched, waiting for approval
// or sending its POST is never dropped.
const HISTORY_MAX = 50;
// The panel shows the prompt; the store keeps only this many characters of it.
const PROMPT_MAX = 240;

// Bounds for the retry snapshot ("retryRequest"): a sanitised copy of the original request, kept only on
// entries that finished without a result, so retry() can build a fresh approval draft. Size caps keep a
// long prompt or a wide options object from bloating the store, and credential-shaped keys never survive.
const RETRY_PROMPT_MAX = 4000;
const RETRY_KEYS_MAX = 32;
const RETRY_DEPTH_MAX = 3;
const RETRY_ITEMS_MAX = 16;
const RETRY_STRING_MAX = 500;
// URLs keep more room: signed or CDN reference URLs routinely pass 500 chars, and truncating one mid-token
// would silently corrupt the snapshot that retry() re-drafts. Still bounded, just at a URL-sane length.
const RETRY_URL_MAX = 4096;
// States from which retry() may create a new draft. "watching", "sending" and "approval" are never
// retryable (nothing more may be sent from them), a "completed" job already has its result, and a
// "cancelled" draft was a deliberate pre-spend decline whose request is dropped, not kept.
const RETRY_STATES = ["failed", "timeout", "error", "stopped"];
// States whose outcome is doubtful enough that one more free status GET (recheck) can settle them.
const RECHECK_STATES = ["timeout", "error", "stopped"];
const SENSITIVE_KEY = /api[-_]?key|access[-_]?token|secret|password|passwd|credential|cookie|bearer|private[-_]?key|authorization|^auth$|^token$|^key$|^headers?$/i;

// Same rule as generate.js: no slash, no whitespace, and not only dots, so a jobId cannot reshape a poll URL.
const JOB_ID_PATTERN = /^[A-Za-z0-9._-]{1,200}$/;

function validJobId(jobId) {
  return JOB_ID_PATTERN.test(jobId) && !/^\.+$/.test(jobId);
}

function message(error) {
  if (error && typeof error.message === "string" && error.message !== "") {
    return error.message;
  }
  return String(error);
}

// Normalises an absolute path for comparing job.files entries: separators unified, repeated slashes folded,
// no trailing slash, and lowercased on Windows paths (drive letters and UNC), so the same file is recognised
// whatever the case or separator style. POSIX paths keep their case.
function pathKey(value) {
  let text = String(value || "").trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  if (text.length > 1) {
    text = text.replace(/\/+$/, "");
  }
  if (/^[A-Za-z]:\//.test(text) || text.startsWith("//")) {
    return text.toLowerCase();
  }
  return text;
}

function baseNameOf(path) {
  const text = String(path || "");
  return text.split(/[\\/]/).pop() || text;
}

function stemOfName(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

// Media kind from a path (scan.kindOfFile), or "" when it is not a media file.
function mediaKindOf(path) {
  if (typeof scan.kindOfFile === "function") {
    return scan.kindOfFile(path);
  }
  return "";
}

// One bounded, JSON-shaped copy of an options value: strings clipped, arrays and objects capped in size
// and depth, credential-shaped keys and "Bearer ..." strings dropped, anything else (functions, class
// instances, holes) left out. Returns undefined for a value that must not be kept.
function sanitizeValue(value, depth) {
  if (depth > RETRY_DEPTH_MAX) {
    return undefined;
  }
  if (typeof value === "string") {
    if (/^\s*Bearer\s+\S+/i.test(value)) {
      return undefined;
    }
    const limit = /^https:\/\//i.test(value.trim()) ? RETRY_URL_MAX : RETRY_STRING_MAX;
    return value.slice(0, limit);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value.slice(0, RETRY_ITEMS_MAX)) {
      const kept = sanitizeValue(item, depth + 1);
      if (kept !== undefined) {
        out.push(kept);
      }
    }
    return out;
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).slice(0, RETRY_KEYS_MAX)) {
      if (SENSITIVE_KEY.test(key)) {
        continue;
      }
      const kept = sanitizeValue(value[key], depth + 1);
      if (kept !== undefined) {
        out[key] = kept;
      }
    }
    return out;
  }
  return undefined;
}

// The retry snapshot of a request: { kind, model, prompt, options } with every part bounded, or null when
// the request cannot be re-sent as a draft (no usable kind, model or prompt). Options that do not survive
// sanitising become {} rather than failing the whole snapshot.
function sanitizeRequest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const kind = raw.kind === "image" || raw.kind === "video" || raw.kind === "music" ? raw.kind : "";
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim().slice(0, RETRY_PROMPT_MAX) : "";
  if (!kind || !model || !prompt) {
    return null;
  }
  const options = sanitizeValue(raw.options, 0);
  return {
    kind: kind,
    model: model,
    prompt: prompt,
    options: options && typeof options === "object" && !Array.isArray(options) ? options : {},
  };
}

// The snapshot an entry carries for retry(): its stored "retryRequest" when usable, else a snapshot taken
// from a still-attached "request" (an entry saved mid-flight). Always a fresh sanitised copy, so a
// hand-edited store cannot smuggle unbounded or credential-shaped data into a new draft.
function snapshotOf(job) {
  if (!job || typeof job !== "object") {
    return null;
  }
  return sanitizeRequest(job.retryRequest) || sanitizeRequest(job.request);
}

// Whether retry() may create a new approval draft from this entry: finished without a result, with a
// usable snapshot. Never true while watching, sending or awaiting approval.
function canRetry(job) {
  if (!job || job.provider === "local") {
    return false;
  }
  return RETRY_STATES.includes(job.state) && snapshotOf(job) !== null;
}

// Whether recheck() may spend one free status GET on this entry: its outcome is doubtful (the watcher
// timed out, lost the provider's answer, or was stopped locally) and its jobId is a real provider id,
// not the draft id of a send that already failed.
function canRecheck(job) {
  if (!job || job.provider === "local") {
    return false;
  }
  return (
    RECHECK_STATES.includes(job.state) &&
    typeof job.jobId === "string" &&
    validJobId(job.jobId) &&
    !(typeof job.draftId === "string" && job.draftId !== "" && job.jobId === job.draftId)
  );
}

// No provider cancel endpoint is verified anywhere in this plugin (lib/providers.js and lib/generate.js
// know only a create POST and a status GET), so provider-side cancellation is never offered or claimed.
// stopWatching() is local only.
function hasVerifiedProviderCancel(provider) {
  void provider;
  return false;
}

function create(deps) {
  const disposedFlag = { value: false };
  const running = new Set();
  const rechecking = new Set();
  const listeners = [];
  // Jobs clearFinished() removed, kept in memory so undoClear() can restore them.
  let lastCleared = [];

  function keyOf(provider, jobId) {
    return provider + ":" + jobId;
  }

  function load() {
    const value = deps.store.get();
    return Array.isArray(value) ? value : [];
  }

  // A job in one of these states is unfinished: it is being watched, waiting for the approval click, or sending
  // its POST. It is never trimmed away or removed as finished ("cancelled" counts as finished).
  function isInFlight(state) {
    return state === "watching" || state === "approval" || state === "sending";
  }

  // Keeps every unfinished job and the newest finished ones, so a long batch never drops a job still in flight.
  function trim(list) {
    let extra = list.length - HISTORY_MAX;
    if (extra <= 0) {
      return list;
    }
    return list.filter((job) => {
      // A favorite is never trimmed away: the user marked it to keep it.
      if (extra > 0 && !isInFlight(job.state) && job.favorite !== true) {
        extra -= 1;
        return false;
      }
      return true;
    });
  }

  function persist(list) {
    deps.store.set(trim(list));
    for (const listener of listeners) {
      try {
        listener();
      } catch (err) {
        // A listener must not stop the watch.
      }
    }
  }

  function find(list, provider, jobId) {
    return list.find((job) => job.provider === provider && job.jobId === jobId);
  }

  // Finds the entry a chat card points at: before approval its jobId is the draft id, after approval the jobId
  // is the provider's and the draft id is kept alongside, so either one finds the same entry.
  function findEntry(list, provider, id) {
    return list.find((job) => job.provider === provider && (job.jobId === id || job.draftId === id));
  }

  function makeDraftId() {
    const stamp = Math.trunc(deps.now()).toString(36);
    let random = "";
    for (let i = 0; i < 4; i += 1) {
      random += Math.floor(Math.random() * 36).toString(36);
    }
    return "draft-" + stamp + "-" + random;
  }

  // Fields for a terminal transition: keep the sanitised retry snapshot (both for retry() after a failure
  // and for repeat() on a completed job). Only pre-spend declines drop the snapshot.
  function terminalFields(job, fields, keepSnapshot) {
    const out = Object.assign({}, fields);
    const snap = keepSnapshot && job ? snapshotOf(job) : null;
    out.retryRequest = snap || undefined;
    return out;
  }

  // Whether the stored entry is still the one this loop is watching. Asked after every await, so a local
  // stopWatching() that landed while a poll (or a save) was in flight is never overwritten by its outcome.
  function stillWatching(provider, jobId) {
    const job = find(load(), provider, jobId);
    return !!job && job.state === "watching";
  }

  // Changes one job's fields and saves the whole list. Re-reads the list, so a change made elsewhere is kept.
  function update(provider, jobId, fields) {
    const list = load();
    const job = find(list, provider, jobId);
    if (!job) {
      return null;
    }
    Object.assign(job, fields);
    persist(list);
    return job;
  }

  // Gives a job saved before 0.7.0 the chat session its tool call came from, so the panel's "This session" scope
  // finds it. A job that already carries a sessionId is never changed, and a job that is not stored is left alone.
  // Returns true only when the store was changed; persist() then tells the panel through onChange.
  function adoptSession(provider, jobId, sessionId) {
    if (typeof provider !== "string" || provider === "" || typeof jobId !== "string" || jobId === "") {
      return false;
    }
    if (typeof sessionId !== "string" || sessionId === "") {
      return false;
    }
    const list = load();
    const job = find(list, provider, jobId);
    if (!job || (typeof job.sessionId === "string" && job.sessionId !== "")) {
      return false;
    }
    job.sessionId = sessionId;
    persist(list);
    return true;
  }

  async function watchLoop(provider, jobId) {
    // A local file job has no provider to poll: it is already completed and is never watched.
    if (provider === "local") {
      return;
    }
    const id = keyOf(provider, jobId);
    if (running.has(id)) {
      return;
    }
    running.add(id);
    let errors = 0;
    try {
      while (!disposedFlag.value) {
        let job = find(load(), provider, jobId);
        if (!job || job.state !== "watching") {
          return;
        }
        // A job saved without a usable start time (an old or hand-edited store) starts its budget now.
        if (typeof job.createdAt !== "number" || !Number.isFinite(job.createdAt)) {
          job = update(provider, jobId, { createdAt: deps.now() }) || job;
        }
        const elapsed = (deps.now() - job.createdAt) / 1000;
        const budget = BUDGET_S[job.kind] || DEFAULT_BUDGET_S;
        // Past the budget (for example after the app was closed) the job is still polled once, so a result that
        // is ready is saved instead of being dropped.
        const overBudget = elapsed > budget;
        const giveUp = (lastError) => {
          const fields = {
            state: "timeout",
            finishedAt: deps.now(),
            error: `still not finished after ${Math.round(budget / 60)} minutes; the watcher stopped`,
          };
          if (lastError) {
            fields.error += ` (last error: ${lastError})`;
          }
          notify(update(provider, jobId, terminalFields(job, fields, true)));
        };
        let outcome = null;
        try {
          outcome = await deps.poll(job);
          errors = 0;
        } catch (err) {
          if (!stillWatching(provider, jobId)) {
            return;
          }
          errors += 1;
          update(provider, jobId, { lastError: message(err), errors: errors });
          if (PERMANENT_ERROR.test(message(err)) && errors >= MAX_ERRORS) {
            const done = update(provider, jobId, terminalFields(job, {
              state: "error",
              finishedAt: deps.now(),
              error: `the status could not be read ${errors} times in a row: ${message(err)}`,
            }, true));
            notify(done);
            return;
          }
          if (overBudget) {
            giveUp(message(err));
            return;
          }
          await deps.sleep(ERROR_WAIT_S);
          continue;
        }
        if (!stillWatching(provider, jobId)) {
          return;
        }
        if (outcome && outcome.status === "completed") {
          let saved = {};
          try {
            saved = (await deps.finish(job, outcome)) || {};
          } catch (err) {
            saved = { error: message(err) };
          }
          const fields = {
            state: "completed",
            finishedAt: deps.now(),
            artifacts: Array.isArray(outcome.artifacts) ? outcome.artifacts : [],
          };
          if (typeof outcome.credits === "number") {
            fields.credits = outcome.credits;
          }
          if (saved.folder) {
            fields.folder = saved.folder;
          }
          if (Array.isArray(saved.files)) {
            fields.files = saved.files;
          }
          if (saved.error) {
            fields.downloadError = saved.error;
          }
          if (!stillWatching(provider, jobId)) {
            return;
          }
          notify(update(provider, jobId, terminalFields(job, fields, true)));
          return;
        }
        if (outcome && outcome.status === "failed") {
          const done = update(provider, jobId, terminalFields(job, {
            state: "failed",
            finishedAt: deps.now(),
            error: outcome.note || "the provider reported the job as failed",
          }, true));
          notify(done);
          return;
        }
        if (overBudget) {
          giveUp("");
          return;
        }
        // The provider's own percentage, when it reports one. Saved only when it moves.
        if (outcome && typeof outcome.progress === "number" && outcome.progress !== job.progress) {
          update(provider, jobId, { progress: outcome.progress });
        }
        await deps.sleep(intervalFor(elapsed));
      }
    } catch (err) {
      // A failure outside the poll (the store, the clock, a wait) ends the watch with a visible error instead of
      // leaving the job "watching" forever.
      try {
        notify(update(provider, jobId, terminalFields(find(load(), provider, jobId), { state: "error", finishedAt: deps.now(), error: "the watcher stopped: " + message(err) }, true)));
      } catch (inner) {
        // Nothing more can be done without a store.
      }
    } finally {
      running.delete(id);
    }
  }

  function notify(job) {
    if (!job) {
      return;
    }
    try {
      deps.notify(job);
    } catch (err) {
      // A missing notification service must not lose the result, which is already stored.
    }
  }

  // Registers a job and starts watching it. input: { provider, jobId, model?, kind?, sessionId?, prompt?,
  // options? } or { ..., request } carries the create call, kept (sanitised and bounded) as the retry
  // snapshot. Returns the stored job.
  function track(input) {
    const args = input && typeof input === "object" ? input : {};
    if (typeof args.provider !== "string" || args.provider === "") {
      throw new Error("provider must be a non-empty string");
    }
    const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
    if (!validJobId(jobId)) {
      throw new Error(`jobId must match [A-Za-z0-9._-], be 1 to 200 characters and not only dots; got ${JSON.stringify(args.jobId)}`);
    }
    const list = load();
    let job = find(list, args.provider, jobId);
    if (job && job.state === "watching") {
      // Watching it again with a kind or model fills in what the first call left out, so the budget fits.
      const fill = {};
      if (!job.kind && (args.kind === "image" || args.kind === "video" || args.kind === "music")) {
        fill.kind = args.kind;
      }
      if (!job.model && typeof args.model === "string" && args.model !== "") {
        fill.model = args.model;
      }
      if (!snapshotOf(job)) {
        const snap =
          sanitizeRequest(args.request) ||
          sanitizeRequest({ kind: args.kind, model: args.model, prompt: args.prompt, options: args.options });
        if (snap) {
          fill.retryRequest = snap;
        }
      }
      if (Object.keys(fill).length > 0) {
        job = update(args.provider, jobId, fill) || job;
      }
      if (args.provider !== "local") {
        deps.spawn(() => watchLoop(args.provider, jobId));
      }
      return job;
    }
    const carried = snapshotOf(job);
    job = {
      provider: args.provider,
      jobId: jobId,
      model: typeof args.model === "string" ? args.model : "",
      kind: args.kind === "image" || args.kind === "video" || args.kind === "music" ? args.kind : "",
      state: "watching",
      createdAt: deps.now(),
    };
    // The chat session whose tool call created it: the panel's "This session" scope reads it. A job saved before
    // this field existed has none, and then only shows under All.
    if (typeof args.sessionId === "string" && args.sessionId !== "") {
      job.sessionId = args.sessionId;
    }
    // What the panel's card shows: the prompt (a short copy) and the media's height over width, when known.
    if (typeof args.prompt === "string" && args.prompt.trim() !== "") {
      job.prompt = args.prompt.trim().slice(0, PROMPT_MAX);
    }
    if (typeof args.aspect === "number" && args.aspect > 0 && Number.isFinite(args.aspect)) {
      job.aspect = args.aspect;
    }
    // The retry snapshot: this call's request when given, else the snapshot a previous entry for the same
    // job carried, so re-watching a job does not lose the ability to draft a new attempt later.
    const snap =
      sanitizeRequest(args.request) ||
      sanitizeRequest({
        kind: job.kind,
        model: job.model,
        prompt: typeof args.prompt === "string" ? args.prompt : "",
        options: args.options,
      }) ||
      carried;
    if (snap) {
      job.retryRequest = snap;
    }
    const index = list.findIndex((entry) => entry.provider === job.provider && entry.jobId === jobId);
    if (index >= 0) {
      list.splice(index, 1);
    }
    list.push(job);
    persist(list);
    if (args.provider !== "local") {
      deps.spawn(() => watchLoop(args.provider, jobId));
    }
    return job;
  }

  // Registers a generation that waits for the user's approval click instead of sending its (billable) POST now.
  // The full request is kept so the click can send it later exactly as created; like track(), only a short copy
  // of the prompt is kept for display. input: { provider, kind, model, prompt, options?, sessionId? }. The entry
  // is a normal job whose jobId and draftId are both the draft id, in state "approval". Returns the stored job.
  function draft(input) {
    const args = input && typeof input === "object" ? input : {};
    if (typeof args.provider !== "string" || args.provider.trim() === "") {
      throw new Error("provider must be a non-empty string");
    }
    if (typeof args.model !== "string" || args.model.trim() === "") {
      throw new Error("model must be a non-empty string");
    }
    if (typeof args.prompt !== "string" || args.prompt.trim() === "") {
      throw new Error("prompt must be a non-empty string");
    }
    if (args.kind !== "image" && args.kind !== "video" && args.kind !== "music") {
      throw new Error(`kind must be "image", "video" or "music"; got ${JSON.stringify(args.kind)}`);
    }
    const options = args.options && typeof args.options === "object" && !Array.isArray(args.options) ? { ...args.options } : {};
    const draftId = makeDraftId();
    const job = {
      provider: args.provider,
      jobId: draftId,
      draftId: draftId,
      model: args.model,
      kind: args.kind,
      state: "approval",
      createdAt: deps.now(),
      prompt: args.prompt.trim().slice(0, PROMPT_MAX),
      request: {
        kind: args.kind,
        model: args.model,
        prompt: args.prompt.trim(),
        options: options,
      },
    };
    // What the panel's card shows: the media's height over width, when known (given, or read from the options).
    const aspect = typeof args.aspect === "number" && args.aspect > 0 && Number.isFinite(args.aspect) ? args.aspect : aspectOf(options);
    if (typeof aspect === "number" && aspect > 0 && Number.isFinite(aspect)) {
      job.aspect = aspect;
    }
    if (typeof args.sessionId === "string" && args.sessionId !== "") {
      job.sessionId = args.sessionId;
    }
    // A draft created by retry(): which finished entry it is a new attempt for, when known.
    if (typeof args.retryOf === "string" && args.retryOf.trim() !== "") {
      job.retryOf = args.retryOf.trim().slice(0, 200);
    }
    // The shape preset the draft was created with (lib/presets.js ids), so the approval card can name it.
    // The preset's options are already merged into the request; only its id is kept here, bounded.
    if (typeof args.preset === "string" && args.preset.trim() !== "") {
      job.preset = args.preset.trim().slice(0, 32);
    }
    const list = load();
    list.push(job);
    persist(list);
    return job;
  }

  // Marks a draft whose send failed (or whose answer carried no usable jobId) as failed and drops its request,
  // so nothing can be sent from it again. Returns the stored job, or null if it has vanished.
  function failSend(provider, draftId, errorText) {
    const list = load();
    const job = find(list, provider, draftId);
    if (!job) {
      return null;
    }
    job.state = "failed";
    job.error = errorText;
    job.finishedAt = deps.now();
    const snap = snapshotOf(job);
    if (snap) {
      job.retryRequest = snap;
    }
    delete job.request;
    persist(list);
    return job;
  }

  // Sends an approved draft's POST exactly once. The entry first moves to "sending" and is persisted before the
  // first await, so a second click (or a restarted app) finds no "approval" entry and send is never called
  // again. send(request) -> { jobId, model? } does the POST. On success the same entry becomes the watched job
  // (real jobId, draftId kept, request dropped) and its watch loop starts. Never throws: a failed send is
  // stored on the entry as "failed". Returns the entry, or null when there is nothing (left) to approve.
  async function approve(provider, draftId, send) {
    const list = load();
    const job = findEntry(list, provider, draftId);
    if (!job || job.state !== "approval") {
      return null;
    }
    const request = job.request;
    job.state = "sending";
    // The clock and progress bar run from the click, not from when the draft was made.
    job.createdAt = deps.now();
    persist(list);
    let result;
    try {
      result = await send(request);
    } catch (err) {
      return failSend(provider, draftId, message(err));
    }
    const newJobId = result && typeof result.jobId === "string" ? result.jobId.trim() : "";
    if (!validJobId(newJobId)) {
      return failSend(provider, draftId, `the provider returned an invalid jobId: ${JSON.stringify(result && result.jobId)}`);
    }
    const fresh = load();
    const entry = find(fresh, provider, draftId);
    if (!entry) {
      return null;
    }
    entry.jobId = newJobId;
    if (result && typeof result.model === "string" && result.model !== "") {
      entry.model = result.model;
    }
    const snap = snapshotOf(entry);
    if (snap) {
      entry.retryRequest = snap;
    }
    delete entry.request;
    if (result && result.completed === true) {
      entry.state = "completed";
      entry.finishedAt = deps.now();
      entry.files = Array.isArray(result.files) ? result.files.slice() : [];
      entry.artifacts = Array.isArray(result.artifacts) ? result.artifacts.slice() : [];
      if (typeof result.folder === "string" && result.folder !== "") {
        entry.folder = result.folder;
      }
      if (typeof result.downloadError === "string" && result.downloadError !== "") {
        entry.downloadError = result.downloadError;
      }
      persist(fresh);
      if (typeof deps.onDone === "function") {
        try {
          deps.onDone(entry);
        } catch (err) {
          // A notification failure must not hide the finished job.
        }
      }
      return entry;
    }
    entry.state = "watching";
    entry.createdAt = deps.now();
    persist(fresh);
    deps.spawn(() => watchLoop(provider, newJobId));
    return entry;
  }

  // Records a synchronous generation that already completed during its POST (no polling needed), preserving
  // provider, model, prompt, sessionId and retryRequest so the panel and @img:/Repeat/Vary treat it natively.
  function recordCompleted(args) {
    const provider = args && typeof args.provider === "string" ? args.provider : "";
    const jobId = args && typeof args.jobId === "string" ? args.jobId.trim() : "";
    if (!provider || !validJobId(jobId)) {
      return null;
    }
    const stamp = deps.now();
    const job = {
      provider: provider,
      jobId: jobId,
      kind: args.kind === "image" || args.kind === "video" || args.kind === "music" ? args.kind : "image",
      model: typeof args.model === "string" ? args.model : "",
      prompt: typeof args.prompt === "string" ? args.prompt.slice(0, PROMPT_MAX) : "",
      state: "completed",
      files: Array.isArray(args.files) ? args.files.slice() : [],
      artifacts: Array.isArray(args.artifacts) ? args.artifacts.slice() : [],
      createdAt: stamp,
      finishedAt: stamp,
    };
    if (typeof args.folder === "string" && args.folder !== "") {
      job.folder = args.folder;
    }
    if (typeof args.downloadError === "string" && args.downloadError !== "") {
      job.downloadError = args.downloadError;
    }
    if (typeof args.sessionId === "string" && args.sessionId.trim() !== "") {
      job.sessionId = args.sessionId.trim();
    }
    const aspect = aspectOf(args.options);
    if (aspect !== undefined) {
      job.aspect = aspect;
    }
    const snap = sanitizeRequest({
      kind: job.kind,
      model: job.model,
      prompt: args.prompt,
      options: args.options,
    });
    if (snap) {
      job.retryRequest = snap;
    }
    const list = load();
    list.push(job);
    persist(list);
    if (args.notify !== false && typeof deps.onDone === "function") {
      try {
        deps.onDone(job);
      } catch (err) {
        // Best effort.
      }
    }
    return job;
  }

  // Drops a draft the user declined: only an entry still waiting for approval can be cancelled, and then nothing
  // was ever sent or charged. This is the pre-spend cancel; it never applies to a job already created at the
  // provider (that is stopWatching(), below). Returns true only when the entry was cancelled.
  function cancel(provider, draftId) {
    const list = load();
    const job = findEntry(list, provider, draftId);
    if (!job || job.state !== "approval") {
      return false;
    }
    job.state = "cancelled";
    job.finishedAt = deps.now();
    delete job.request;
    delete job.retryRequest;
    persist(list);
    return true;
  }

  // Stops watching a job already created at the provider, locally only: the entry leaves "watching" (so the
  // watch loop exits on its next pass and resume() never restarts it) and keeps its retry snapshot. Nothing
  // is sent to the provider: there is no verified provider cancel endpoint to call, so this never claims
  // the provider job was cancelled — it may still finish, and may still be charged. No notification is
  // sent either: the user asked for this stop, and the panel redraws from the store change. Only a
  // "watching" entry stops this way; a draft awaiting approval is cancel(), above. Returns true only when
  // watching was stopped.
  function stopWatching(provider, id) {
    const list = load();
    const job = findEntry(list, provider, id);
    if (!job || job.state !== "watching") {
      return false;
    }
    job.state = "stopped";
    job.finishedAt = deps.now();
    job.watchStopped = true;
    job.providerCancel = "not-requested";
    job.stopNote = "watching stopped locally; the provider job was not cancelled";
    const snap = snapshotOf(job);
    if (snap) {
      job.retryRequest = snap;
    }
    persist(list);
    return true;
  }

  // Creates a NEW approval draft from a finished entry's sanitised snapshot, so the user can look the
  // attempt over and press Generate on the new card. retry() itself sends nothing and spends nothing: no
  // POST, no provider call, and the original entry is left untouched. Refused (null) while an entry is
  // watching, sending or awaiting approval, and for completed or cancelled entries. Returns the new draft.
  function retry(provider, id, extra) {
    const job = findEntry(load(), provider, id);
    if (!canRetry(job)) {
      return null;
    }
    const snap = snapshotOf(job);
    if (!snap) {
      return null;
    }
    // extra.options / extra.preset let the caller apply a validated shape preset (lib/presets.js) to the
    // new draft; the watcher itself stays preset-agnostic and stores the id only for the approval card.
    // The chosen options pass through the same sanitiser as the snapshot, so a caller-supplied override
    // cannot smuggle credential-shaped keys or unbounded values into the stored draft either.
    const override = extra && typeof extra === "object" ? extra : {};
    const chosen =
      sanitizeRequest({
        kind: snap.kind,
        model: snap.model,
        prompt: snap.prompt,
        options:
          override.options && typeof override.options === "object" && !Array.isArray(override.options)
            ? override.options
            : snap.options,
      }) || snap;
    return draft({
      provider: job.provider,
      kind: chosen.kind,
      model: chosen.model,
      prompt: chosen.prompt,
      options: chosen.options,
      sessionId: job.sessionId,
      retryOf: typeof job.jobId === "string" ? job.jobId : "",
      preset: typeof override.preset === "string" ? override.preset : undefined,
    });
  }

  // Marks a job as a favorite (or unmarks it) and persists it in the jobs store, so the panel's Favorites
  // filter and the pressed toggle survive a restart. Either the jobId or the draftId finds the entry.
  // Returns the stored job, or null when there is no such entry.
  function toggleFavorite(provider, id) {
    const list = load();
    const job = findEntry(list, provider, id);
    if (!job) {
      return null;
    }
    job.favorite = job.favorite !== true;
    persist(list);
    return job;
  }

  function isFavorite(provider, id) {
    const job = findEntry(load(), provider, id);
    return !!job && job.favorite === true;
  }

  // One free status GET for an entry in a doubtful state (timeout, error, or locally stopped watching):
  // settles it when the provider now reports completed (files saved, user notified) or failed, and leaves
  // the state untouched when the job is still running ("recheckedAt" records the look). A poll failure is
  // stored as "recheckError" instead of being thrown. Never sends a POST, never starts a loop, and a
  // second recheck of the same job while one is in flight returns null. Returns the stored entry, or null
  // when there is nothing (left) to recheck.
  async function recheck(provider, id) {
    const job = findEntry(load(), provider, id);
    if (!canRecheck(job)) {
      return null;
    }
    const key = keyOf(provider, job.jobId);
    if (rechecking.has(key)) {
      return null;
    }
    rechecking.add(key);
    try {
      let outcome;
      try {
        outcome = await deps.poll(job);
      } catch (err) {
        return update(provider, job.jobId, { recheckedAt: deps.now(), recheckError: message(err) }) || job;
      }
      const current = find(load(), provider, job.jobId);
      if (!current || !canRecheck(current)) {
        return current || null;
      }
      if (outcome && outcome.status === "completed") {
        let saved = {};
        try {
          saved = (await deps.finish(current, outcome)) || {};
        } catch (err) {
          saved = { error: message(err) };
        }
        const fields = {
          state: "completed",
          finishedAt: deps.now(),
          recheckedAt: deps.now(),
          recheckError: undefined,
          artifacts: Array.isArray(outcome.artifacts) ? outcome.artifacts : [],
        };
        if (typeof outcome.credits === "number") {
          fields.credits = outcome.credits;
        }
        if (saved.folder) {
          fields.folder = saved.folder;
        }
        if (Array.isArray(saved.files)) {
          fields.files = saved.files;
        }
        if (saved.error) {
          fields.downloadError = saved.error;
        }
        const settled = find(load(), provider, job.jobId);
        if (!settled || !canRecheck(settled)) {
          return settled || null;
        }
        const done = update(provider, job.jobId, terminalFields(settled, fields, true));
        notify(done);
        return done;
      }
      if (outcome && outcome.status === "failed") {
        const done = update(
          provider,
          job.jobId,
          terminalFields(current, {
            state: "failed",
            finishedAt: deps.now(),
            recheckedAt: deps.now(),
            recheckError: undefined,
            error: outcome.note || "the provider reported the job as failed",
          }, true),
        );
        notify(done);
        return done;
      }
      return (
        update(provider, job.jobId, {
          recheckedAt: deps.now(),
          recheckError: undefined,
          lastStatus: outcome && typeof outcome.status === "string" ? outcome.status : "other",
        }) || current
      );
    } finally {
      rechecking.delete(key);
    }
  }

  // The entry a chat card points at, found by its jobId or by its draftId (the same entry after approval).
  function findCard(provider, id) {
    return findEntry(load(), provider, id) || null;
  }

  // Starts a loop for every job a previous run left watching. A job left "sending" when the app closed may or
  // may not have been posted (and charged), so it is marked failed instead of being sent again by resume; a job
  // still waiting for approval stays in "approval" for the user to decide.
  function resume() {
    const list = load();
    let changed = false;
    for (const job of list) {
      if (job.state === "sending") {
        job.state = "failed";
        job.error = "the app closed while this job was being sent; check the provider's dashboard or balance before generating it again";
        job.finishedAt = deps.now();
        const snap = snapshotOf(job);
        if (snap) {
          job.retryRequest = snap;
        }
        delete job.request;
        changed = true;
      }
    }
    if (changed) {
      persist(list);
    }
    for (const job of list) {
      if (job.state === "watching" && job.provider !== "local") {
        const provider = job.provider;
        const jobId = job.jobId;
        deps.spawn(() => watchLoop(provider, jobId));
      }
    }
  }

  function list() {
    return load();
  }

  function watchingCount() {
    return load().filter((job) => job.state === "watching").length;
  }

  // Jobs the panel animates: watched ones plus those whose request is out (a synchronous model answers in the
  // same call, so it stays "sending" for the whole generation).
  function runningCount() {
    return load().filter((job) => job.state === "watching" || job.state === "sending").length;
  }

  // A synchronous generation (Google, OpenAI, ...) has no provider job to watch until it answers, so the panel
  // would show nothing for its whole run. beginRunning() adds a "sending" entry now (progress bar and clock run
  // from this moment); finishRunning() swaps it for the completed job, failRunning() marks it failed.
  // input: { provider, kind, model, prompt, options?, sessionId? }. Returns the pending entry, or null.
  function beginRunning(input) {
    const args = input && typeof input === "object" ? input : {};
    if (typeof args.provider !== "string" || args.provider.trim() === "" || typeof args.prompt !== "string" || args.prompt.trim() === "") {
      return null;
    }
    if (args.kind !== "image" && args.kind !== "video" && args.kind !== "music") {
      return null;
    }
    const options = args.options && typeof args.options === "object" && !Array.isArray(args.options) ? { ...args.options } : {};
    const pendingId = makeDraftId().replace(/^draft-/, "run-");
    const job = {
      provider: args.provider,
      jobId: pendingId,
      draftId: pendingId,
      model: typeof args.model === "string" ? args.model : "",
      kind: args.kind,
      state: "sending",
      createdAt: deps.now(),
      prompt: args.prompt.trim().slice(0, PROMPT_MAX),
      request: { kind: args.kind, model: typeof args.model === "string" ? args.model : "", prompt: args.prompt.trim(), options: options },
    };
    const aspect = aspectOf(options);
    if (typeof aspect === "number" && aspect > 0 && Number.isFinite(aspect)) {
      job.aspect = aspect;
    }
    if (typeof args.sessionId === "string" && args.sessionId !== "") {
      job.sessionId = args.sessionId;
    }
    const list = load();
    list.push(job);
    persist(list);
    return job;
  }

  // Replaces the pending entry with the finished job (same fields as recordCompleted), keeping its start time.
  function finishRunning(provider, pendingId, args) {
    const list = load();
    const index = list.findIndex((job) => job.provider === provider && job.jobId === pendingId);
    const startedAt = index >= 0 ? list[index].createdAt : undefined;
    if (index >= 0) {
      list.splice(index, 1);
      persist(list);
    }
    const done = recordCompleted(args);
    if (done && typeof startedAt === "number") {
      const fresh = load();
      const stored = fresh.find((job) => job.provider === done.provider && job.jobId === done.jobId);
      if (stored) {
        stored.createdAt = startedAt;
        persist(fresh);
      }
    }
    return done;
  }

  function failRunning(provider, pendingId, errorText) {
    return failSend(provider, pendingId, errorText);
  }

  function onChange(listener) {
    listeners.push(listener);
  }

  // Removes one finished job from the list (its files stay on disk). An unfinished job is kept.
  function remove(provider, jobId) {
    const list = load();
    const index = list.findIndex((job) => job.provider === provider && job.jobId === jobId);
    if (index < 0 || isInFlight(list[index].state)) {
      return false;
    }
    list.splice(index, 1);
    persist(list);
    return true;
  }

  // Removes every finished job (a cancelled draft counts as finished); unfinished jobs and favorites stay.
  // The removed entries are kept in memory so undoClear() can restore them. Returns how many were removed.
  function clearFinished() {
    const list = load();
    const kept = [];
    const removed = [];
    for (const job of list) {
      if (isInFlight(job.state) || job.favorite === true) {
        kept.push(job);
      } else {
        removed.push(job);
      }
    }
    if (removed.length === 0) {
      return 0;
    }
    lastCleared = removed;
    persist(kept);
    return removed.length;
  }

  // Restores the jobs the last clearFinished() removed (a second undo restores nothing). Returns how many
  // were put back.
  function undoClear() {
    if (!Array.isArray(lastCleared) || lastCleared.length === 0) {
      return 0;
    }
    const list = load();
    const present = new Set(list.map((job) => keyOf(job.provider, job.jobId)));
    const restored = [];
    const pending = lastCleared;
    lastCleared = [];
    for (const job of pending) {
      const key = keyOf(job.provider, job.jobId);
      if (present.has(key)) {
        continue;
      }
      present.add(key);
      list.push(job);
      restored.push(job);
    }
    if (restored.length === 0) {
      return 0;
    }
    persist(list);
    return restored.length;
  }

  // Adds completed "local" jobs for media files on disk that no existing job already references. Paths are
  // compared normalised and case-insensitively on Windows; a file already in any job.files is skipped. Each
  // imported job has provider "local", jobId "file:" + the lowercased file name, no sessionId, the file's
  // modified time as createdAt/finishedAt when available (else now), and imported: true. Imported jobs count
  // towards HISTORY_MAX like any other finished job; when the folder holds more than HISTORY_MAX new files,
  // only the newest ones are imported. Returns how many jobs were added.
  function importFiles(entries) {
    const input = Array.isArray(entries) ? entries : [];
    const list = load();
    const knownPaths = new Set();
    const knownIds = new Set();
    for (const job of list) {
      if (!job || typeof job !== "object") {
        continue;
      }
      if (typeof job.provider === "string" && typeof job.jobId === "string") {
        knownIds.add(job.provider + ":" + job.jobId);
      }
      if (!Array.isArray(job.files)) {
        continue;
      }
      for (const file of job.files) {
        if (typeof file === "string" && file.trim() !== "") {
          knownPaths.add(pathKey(file));
        }
      }
    }
    const candidates = [];
    for (const entry of input) {
      let path = "";
      let rawTime = undefined;
      if (typeof entry === "string") {
        path = entry;
      } else if (entry && typeof entry === "object") {
        path = typeof entry.path === "string" ? entry.path : typeof entry.fullPath === "string" ? entry.fullPath : "";
        if (entry.mtime !== undefined) {
          rawTime = entry.mtime;
        } else if (entry.modifiedAt !== undefined) {
          rawTime = entry.modifiedAt;
        } else if (entry.modifiedTime !== undefined) {
          rawTime = entry.modifiedTime;
        } else if (entry.modified !== undefined) {
          rawTime = entry.modified;
        } else if (entry.mtimeMs !== undefined) {
          rawTime = entry.mtimeMs;
        } else if (entry.lastWriteTime !== undefined) {
          rawTime = entry.lastWriteTime;
        }
      }
      if (typeof path !== "string" || path.trim() === "") {
        continue;
      }
      const kind = mediaKindOf(path);
      if (!kind) {
        continue;
      }
      const key = pathKey(path);
      if (key === "" || knownPaths.has(key)) {
        continue;
      }
      const name = baseNameOf(path);
      if (name === "") {
        continue;
      }
      const jobId = "file:" + name.toLowerCase();
      if (knownIds.has("local:" + jobId)) {
        continue;
      }
      let mtime = null;
      if (typeof rawTime === "number" && Number.isFinite(rawTime)) {
        mtime = rawTime;
      } else if (typeof rawTime === "string" && rawTime.trim() !== "" && Number.isFinite(Number(rawTime))) {
        mtime = Number(rawTime);
      }
      const stamp = mtime !== null ? mtime : deps.now();
      knownPaths.add(key);
      knownIds.add("local:" + jobId);
      candidates.push({
        time: stamp,
        path: path,
        job: {
          provider: "local",
          jobId: jobId,
          kind: kind,
          state: "completed",
          files: [path],
          prompt: stemOfName(name).slice(0, PROMPT_MAX),
          createdAt: stamp,
          finishedAt: stamp,
          imported: true,
        },
      });
    }
    if (candidates.length === 0) {
      return 0;
    }
    const byNewest = (a, b) => {
      if (b.time !== a.time) {
        return b.time - a.time;
      }
      return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
    };
    candidates.sort(byNewest);
    // More files than the store keeps: only the newest HISTORY_MAX are imported.
    const chosen = candidates.slice(0, HISTORY_MAX);
    // The store keeps oldest first, so the trim drops the oldest finished jobs first.
    chosen.sort((a, b) => -byNewest(a, b));
    for (const item of chosen) {
      list.push(item.job);
    }
    persist(list);
    return chosen.length;
  }

  function dispose() {
    disposedFlag.value = true;
  }

  return { track, draft, approve, recordCompleted, cancel, cancelDraft: cancel, stopWatching, retry, recheck, canRetry, canRecheck, toggleFavorite, isFavorite, findCard, resume, list, watchingCount, runningCount, beginRunning, finishRunning, failRunning, onChange, remove, clearFinished, undoClear, importFiles, adoptSession, dispose, _watchLoop: watchLoop };
}

// The media's height over width from a create call's options: size "1024x1536", aspect_ratio "16:9" or
// ratio "9:16". Undefined when none is given or it cannot be read.
function aspectOf(options) {
  if (!options || typeof options !== "object") {
    return undefined;
  }
  const size = typeof options.size === "string" ? /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(options.size.trim()) : null;
  if (size && Number(size[1]) > 0) {
    return Number(size[2]) / Number(size[1]);
  }
  for (const field of ["aspect_ratio", "aspectRatio", "ratio"]) {
    const value = options[field];
    const match = typeof value === "string" ? /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(value.trim()) : null;
    if (match && Number(match[1]) > 0) {
      return Number(match[2]) / Number(match[1]);
    }
  }
  return undefined;
}

module.exports = { create, intervalFor, aspectOf, sanitizeRequest, snapshotOf, canRetry, canRecheck, hasVerifiedProviderCancel, pathKey, BUDGET_S, MAX_ERRORS, HISTORY_MAX, PROMPT_MAX, RETRY_PROMPT_MAX, RETRY_URL_MAX, RETRY_STATES, RECHECK_STATES };
