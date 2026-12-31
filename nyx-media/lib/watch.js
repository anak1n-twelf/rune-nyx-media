"use strict";

const scan = require("./scan");
const library = require("./library");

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
//   finish(job, outcome, only?) -> { folder?, files?, error?, missing? } saves the files, refreshes the balance;
//                           missing lists the positions in outcome.artifacts still not on disk, and only asks for those
//   notify(job)          -> void                                      tells the user; failures are swallowed
//   store                -> { get(), set(list), read?() }              the persisted list of jobs; read() may answer a
//                           shared snapshot that is never changed, so drawing does not parse the list each time
//   claims, owner        -> { get(), set(map) }, string                who is working on what, shared by every window
//   sleep(seconds)       -> Promise                                   the host's task.wait
//   spawn(fn)            -> void                                      the host's task.spawn
//   now()                -> milliseconds                              wall clock

// How long a job may stay unfinished before the watcher gives up, by kind (seconds). Video and music are slow.
const BUDGET_S = { image: 900, video: 2700, music: 1800, speech: 300 };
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
const HISTORY_MAX = 3000;
// The list is one text, and a plugin has 64 MB for everything: past this many characters the oldest finished jobs go.
const HISTORY_CHARS = 4000000;
// The panel shows the prompt; the store keeps only this many characters of it.
const PROMPT_MAX = 240;

// Bounds for the retry snapshot ("retryRequest"): a sanitised copy of the original request, kept only on
// entries that finished without a result, so retry() can build a fresh approval draft. Size caps keep a
// long prompt or a wide options object from bloating the store, and credential-shaped keys never survive.
// They sit above what every builder accepts (5000 characters of lyrics, 30 reference URLs). A request that still does
// not fit keeps no snapshot at all: sending a shortened one would charge for something the user never asked for.
const RETRY_PROMPT_MAX = 20000;
const RETRY_KEYS_MAX = 64;
const RETRY_DEPTH_MAX = 4;
const RETRY_ITEMS_MAX = 64;
const RETRY_STRING_MAX = 8000;
const RETRY_URL_MAX = 8192;
// A completed job's snapshot is limited to 24 KB of JSON (UTF-8 bytes); when it is larger the snapshot is
// dropped, never cut.
const RETRY_COMPLETED_MAX = 24 * 1024;
const DOES_NOT_FIT = { reason: "the request does not fit in a retry snapshot" };
// States from which retry() may create a new draft. "watching", "sending" and "approval" are never
// retryable (nothing more may be sent from them), a "completed" job already has its result, and a
// "cancelled" draft was a deliberate pre-spend decline whose request is dropped, not kept.
// "unknown" is a send nobody answered: the job may exist and be charged, so retry() also asks for a confirmation.
const RETRY_STATES = ["failed", "timeout", "error", "stopped", "unknown"];
// States whose outcome is doubtful enough that one more free status GET (recheck) can settle them.
const RECHECK_STATES = ["timeout", "error", "stopped"];
// Waits before each new attempt to save the files of a finished job (seconds). After the last one the job keeps its
// links and saveAgain() is the user's button.
const SAVE_RETRY_S = [30, 120, 600];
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

// UTF-8 byte length without Buffer or TextEncoder (the plugin VM has neither).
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

// Normalises an absolute path for comparing job.files entries: separators unified, repeated slashes folded,
// no trailing slash, and lowercased on Windows paths (drive letters and UNC), so the same file is recognised
// whatever the case or separator style. POSIX paths keep their case.
function pathKey(value) {
  let text = String(value || "").trim().replace(/\\/g, "/");
  const unc = text.startsWith("//");
  const prefix = unc ? "//" : text.startsWith("/") ? "/" : "";
  text = text.replace(/^\/+/, "").replace(/\/+/g, "/");
  if (text.length > 1) {
    text = text.replace(/\/+$/, "");
  }
  if (unc || /^[A-Za-z]:(?:\/|$)/.test(text)) {
    return prefix + text.toLowerCase();
  }
  return prefix + text;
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

// One bounded, JSON-shaped copy of an options value: anything over a bound throws DOES_NOT_FIT, credential-shaped keys
// and "Bearer ..." strings are dropped, and anything else (functions, class instances, holes) is left out. Returns
// undefined for a value that must not be kept.
function sanitizeValue(value, depth) {
  if (depth > RETRY_DEPTH_MAX) {
    throw DOES_NOT_FIT;
  }
  if (typeof value === "string") {
    if (/^\s*Bearer\s+\S+/i.test(value)) {
      return undefined;
    }
    const limit = /^https:\/\//i.test(value.trim()) ? RETRY_URL_MAX : RETRY_STRING_MAX;
    if (value.length > limit) {
      throw DOES_NOT_FIT;
    }
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > RETRY_ITEMS_MAX) {
      throw DOES_NOT_FIT;
    }
    const out = [];
    for (const item of value) {
      const kept = sanitizeValue(item, depth + 1);
      if (kept !== undefined) {
        out.push(kept);
      }
    }
    return out;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length > RETRY_KEYS_MAX) {
      throw DOES_NOT_FIT;
    }
    const out = {};
    for (const key of keys) {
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
// the request cannot be re-sent as a draft (no usable kind, model or prompt, or a part over its bound). Options that
// are not an object become {} rather than failing the whole snapshot.
function sanitizeRequest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const kind = library.KINDS.includes(raw.kind) ? raw.kind : "";
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  if (!kind || !model || !prompt || prompt.length > RETRY_PROMPT_MAX) {
    return null;
  }
  let options;
  try {
    options = sanitizeValue(raw.options, 0);
  } catch (err) {
    if (err !== DOES_NOT_FIT) {
      throw err;
    }
    return null;
  }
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
    !(typeof job.draftId === "string" && job.draftId !== "" && job.jobId === job.draftId) &&
    !(typeof job.pendingId === "string" && job.pendingId !== "" && job.jobId === job.pendingId)
  );
}

// Whether the files of a finished job can be fetched again for free: something is missing, and either its links or a
// result the provider hands over with each status answer is still there.
function canSaveAgain(job) {
  if (!job || job.provider === "local" || job.state !== "completed") {
    return false;
  }
  const missing = Boolean(job.downloadError) || (Array.isArray(job.missing) && job.missing.length > 0);
  const source = (Array.isArray(job.artifacts) && job.artifacts.length > 0) || job.inlineResult === true;
  return missing && source && !isSaving(job);
}

function isSaving(job) {
  return Boolean(job) && (job.saveState === "retrying" || job.saveState === "saving");
}

// No provider cancel endpoint is verified anywhere in this plugin (lib/providers.js and lib/generate.js
// know only a create POST and a status GET), so provider-side cancellation is never offered or claimed.
// stopWatching() is local only.
function hasVerifiedProviderCancel(provider) {
  void provider;
  return false;
}

function create(deps) {
  const historyMax = deps.historyMax || HISTORY_MAX;
  // Finished jobs whose request was already measured.
  const measured = new Set();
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

  // For reading only: the caller must not change what it gets.
  function peek() {
    if (typeof deps.store.read !== "function") {
      return load();
    }
    const value = deps.store.read();
    return Array.isArray(value) ? value : [];
  }

  // Every window runs its own watcher over the same stored list. A claim names the one that polls, sends or saves a
  // job, so a second window neither repeats the work nor mistakes a send in progress for one that died. Claims live in
  // the app's memory: they end with the process, and dispose() gives back this window's.
  const owned = new Set();
  let claimDepth = 0;
  function setClaims(next) {
    // Our own claim write fires the shared Changed signal too; resume() must not run inside the claim it belongs to.
    claimDepth += 1;
    try {
      deps.claims.set(next);
    } finally {
      claimDepth -= 1;
    }
  }
  function claim(id) {
    if (!deps.claims) {
      return true;
    }
    const all = deps.claims.get() || {};
    if (typeof all[id] === "string" && all[id] !== deps.owner) {
      return false;
    }
    owned.add(id);
    if (all[id] !== deps.owner) {
      setClaims(Object.assign({}, all, { [id]: deps.owner }));
    }
    return true;
  }

  function release(ids) {
    const mine = ids.filter((id) => owned.has(id));
    for (const id of mine) {
      owned.delete(id);
    }
    if (!deps.claims || mine.length === 0) {
      return;
    }
    const next = Object.assign({}, deps.claims.get() || {});
    for (const id of mine) {
      if (next[id] === deps.owner) {
        delete next[id];
      }
    }
    setClaims(next);
  }

  function claimedElsewhere(id) {
    const all = deps.claims ? deps.claims.get() || {} : {};
    return typeof all[id] === "string" && all[id] !== deps.owner;
  }

  function sendClaim(provider, draftId) {
    return "send:" + keyOf(provider, draftId);
  }

  // A job in one of these states is unfinished: it is being watched, waiting for the approval click, or sending
  // its POST. It is never trimmed away or removed as finished ("cancelled" counts as finished).
  function isInFlight(state) {
    return state === "watching" || state === "approval" || state === "sending";
  }

  // Keeps every unfinished job and the newest finished ones, so a long batch never drops a job still in flight.
  function trim(list) {
    let extra = list.length - historyMax;
    if (typeof deps.store.size === "function" && deps.store.size() > HISTORY_CHARS) extra = Math.max(extra, Math.ceil(list.length / 20));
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
    // A completed job keeps its snapshot only when it fits in 24 KB of JSON: drop it whole, never cut it.
    for (const job of list) {
      if (job && job.state === "completed" && job.retryRequest && !measured.has(keyOf(job.provider, job.jobId))) {
        measured.add(keyOf(job.provider, job.jobId));
        let size = 0;
        try {
          size = utf8Length(JSON.stringify(job.retryRequest));
        } catch (err) {
          size = RETRY_COMPLETED_MAX + 1;
        }
        if (size > RETRY_COMPLETED_MAX) {
          delete job.retryRequest;
        }
      }
    }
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
    return list.find(
      (job) => job.provider === provider && (job.jobId === id || job.draftId === id || job.pendingId === id),
    );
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
    const job = find(peek(), provider, jobId);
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
    if (running.has(id) || !claim(id)) {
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
          const fields = completedFields(outcome, await saveFiles(job, outcome));
          if (!stillWatching(provider, jobId)) {
            return;
          }
          const done = update(provider, jobId, terminalFields(job, fields, true));
          notify(done);
          if (isSaving(done)) {
            deps.spawn(() => saveLoop(provider, jobId));
          }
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
      release([id]);
    }
  }

  async function saveFiles(job, outcome, only) {
    try {
      return (await deps.finish(job, outcome, only)) || {};
    } catch (err) {
      return { error: message(err) };
    }
  }

  // What a finished job stores. Files that did not land start the save retries: the result is already paid for.
  function completedFields(outcome, saved) {
    const artifacts = Array.isArray(outcome.artifacts) ? outcome.artifacts : [];
    const fields = {
      state: "completed",
      finishedAt: deps.now(),
      artifacts: artifacts,
    };
    if (typeof outcome.credits === "number") {
      fields.credits = outcome.credits;
    }
    // What Midjourney says it drew from (a random style is a code there), its grid, and the words of a description.
    for (const key of ["wirePrompt", "gridUrl", "description"]) {
      if (typeof outcome[key] === "string" && outcome[key] !== "") fields[key] = outcome[key].slice(0, 4000);
    }
    if (saved.folder) {
      fields.folder = saved.folder;
    }
    if (Array.isArray(saved.files)) {
      fields.files = saved.files;
    }
    if (Array.isArray(outcome.inline) && outcome.inline.length > 0) {
      fields.inlineResult = true;
    }
    if (saved.error) {
      fields.downloadError = saved.error;
      if (Array.isArray(saved.missing) && saved.missing.length > 0) {
        fields.missing = saved.missing;
      }
      if (artifacts.length > 0 || fields.inlineResult) {
        Object.assign(fields, nextSave(1));
      }
    }
    return fields;
  }

  function nextSave(tries) {
    const wait = SAVE_RETRY_S[tries - 1];
    return wait === undefined
      ? { saveState: "failed", saveTries: tries, saveNextAt: undefined }
      : { saveState: "retrying", saveTries: tries, saveNextAt: deps.now() + wait * 1000 };
  }

  // Saves again, in the background, what a finished job is missing. Each pass asks the provider for fresh links (a free
  // GET) and falls back to the stored ones, so an expired link is not the end of a paid result.
  async function saveLoop(provider, jobId) {
    const id = "save:" + keyOf(provider, jobId);
    if (running.has(id) || !claim(id)) {
      return;
    }
    running.add(id);
    try {
      while (!disposedFlag.value) {
        const waiting = find(load(), provider, jobId);
        if (!isSaving(waiting)) {
          return;
        }
        const tries = typeof waiting.saveTries === "number" ? waiting.saveTries : 1;
        const longest = SAVE_RETRY_S[Math.min(tries, SAVE_RETRY_S.length) - 1] || 0;
        const left = ((waiting.saveNextAt || 0) - deps.now()) / 1000;
        if (left > 0) {
          await deps.sleep(Math.min(left, longest));
          if (disposedFlag.value) {
            return;
          }
        }
        const job = update(provider, jobId, { saveState: "saving" });
        if (!job) {
          return;
        }
        const stored = Array.isArray(job.artifacts) ? job.artifacts : [];
        let outcome = { artifacts: stored };
        let lookupError = "";
        try {
          const fresh = await deps.poll(job);
          if (fresh && fresh.status === "completed" && ((fresh.artifacts || []).length > 0 || (fresh.inline || []).length > 0)) {
            outcome = fresh;
          }
        } catch (err) {
          lookupError = message(err);
        }
        const nothing = (outcome.artifacts || []).length === 0 && (outcome.inline || []).length === 0;
        const only = Array.isArray(job.missing) && (outcome.artifacts || []).length === stored.length ? job.missing : undefined;
        const saved = nothing ? { error: lookupError || job.downloadError } : await saveFiles(job, outcome, only);
        const current = find(load(), provider, jobId);
        if (!current || !isSaving(current)) {
          return;
        }
        const files = (Array.isArray(current.files) ? current.files : []).slice();
        for (const file of Array.isArray(saved.files) ? saved.files : []) {
          if (!files.includes(file)) {
            files.push(file);
          }
        }
        const fields = { files: files, folder: saved.folder || current.folder, artifacts: outcome.artifacts || stored };
        if (!saved.error) {
          Object.assign(fields, { downloadError: undefined, missing: undefined, saveState: undefined, saveTries: undefined, saveNextAt: undefined });
          notify(update(provider, jobId, fields));
          return;
        }
        Object.assign(fields, nextSave(tries + 1), {
          downloadError: saved.error,
          missing: Array.isArray(saved.missing) && saved.missing.length > 0 ? saved.missing : current.missing,
        });
        update(provider, jobId, fields);
      }
    } catch (err) {
      update(provider, jobId, { saveState: "failed", downloadError: message(err) });
    } finally {
      running.delete(id);
      release([id]);
    }
  }

  // The user's "Save again": one more round of attempts, starting now. Free, and never a POST. Returns the job, or null
  // when nothing is missing or a save is already under way.
  function saveAgain(provider, jobId) {
    if (!canSaveAgain(find(peek(), provider, jobId))) {
      return null;
    }
    const job = update(provider, jobId, { saveState: "retrying", saveTries: 1, saveNextAt: deps.now() });
    deps.spawn(() => saveLoop(provider, jobId));
    return job;
  }

  // The files a tool call saved of a finished job: the card then shows them, and once none is missing the background
  // attempts end. An unfinished job is left to its own watch, which finds the same files. Returns the stored job, or null.
  function noteSaved(provider, jobId, saved) {
    const job = find(peek(), provider, jobId);
    if (!job || job.state !== "completed") {
      return null;
    }
    const files = (Array.isArray(job.files) ? job.files : []).slice();
    for (const file of saved.files) {
      if (!files.includes(file)) {
        files.push(file);
      }
    }
    const settles = saved.complete === true && (job.downloadError !== undefined || job.saveState !== undefined);
    if (files.length === (job.files || []).length && !settles) {
      return job;
    }
    const fields = { files: files, folder: job.folder || saved.folder };
    if (saved.complete === true) {
      Object.assign(fields, { downloadError: undefined, missing: undefined, saveState: undefined, saveTries: undefined, saveNextAt: undefined });
    }
    return update(provider, jobId, fields);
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
      if (!job.kind && library.KINDS.includes(args.kind)) {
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
    // What is finished, waits for the user or may be charged already stays as it is.
    if (job && ["completed", "approval", "sending", "unknown"].includes(job.state)) {
      return job;
    }
    const carried = snapshotOf(job);
    const askedBefore = job && job.askedAt;
    const chatBefore = job && job.chatAt;
    job = {
      provider: args.provider,
      jobId: jobId,
      model: typeof args.model === "string" ? args.model : "",
      kind: library.KINDS.includes(args.kind) ? args.kind : "",
      state: "watching",
      createdAt: deps.now(),
    };
    // The chat session whose tool call created it: the panel's "This session" scope reads it. A job saved before
    // this field existed has none, and then only shows under All.
    if (typeof args.sessionId === "string" && args.sessionId !== "") {
      job.sessionId = args.sessionId;
    }
    // When an agent asked for it: its card is then drawn under that reply, and the agent is told how it ended.
    if (args.askedAt > 0) {
      job.askedAt = args.askedAt;
    }
    // When the user made it in the composer: drawn under the last reply too, and no agent is told.
    if (args.chatAt > 0) {
      job.chatAt = args.chatAt;
    }
    if (askedBefore > 0) {
      job.askedAt = askedBefore;
    }
    if (chatBefore > 0) {
      job.chatAt = chatBefore;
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
    if (!library.KINDS.includes(args.kind)) {
      throw new Error(`kind must be one of ${library.KINDS.join(", ")}; got ${JSON.stringify(args.kind)}`);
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
    // When an agent asked for it: its card is then drawn under that reply, and the agent is told how it ended.
    if (args.askedAt > 0) {
      job.askedAt = args.askedAt;
    }
    // When the user made it in the composer: drawn under the last reply too, and no agent is told.
    if (args.chatAt > 0) {
      job.chatAt = args.chatAt;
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

  // Marks a draft whose send failed as failed, or as unknown when the provider may still have created (and charged) the
  // job, and drops its request, so nothing can be sent from it again. Returns the stored job, or null if it vanished.
  function failSend(provider, draftId, errorText, unknownOutcome) {
    const list = load();
    const job = find(list, provider, draftId);
    if (!job) {
      return null;
    }
    markUnsent(job, errorText, unknownOutcome);
    persist(list);
    notify(job);
    return job;
  }

  function markUnsent(job, errorText, unknownOutcome) {
    job.state = unknownOutcome === true ? "unknown" : "failed";
    job.error = errorText;
    job.finishedAt = deps.now();
    const snap = snapshotOf(job);
    if (snap) {
      job.retryRequest = snap;
    }
    delete job.request;
    if (job.direct === true) {
      // A direct send keeps its pending id as an alias for the card drawn while it was in flight, but it is not a
      // draft: nothing was waiting for approval, and its pending id is not a provider job to re-check.
      job.pendingId = job.jobId;
      delete job.draftId;
      delete job.direct;
    }
  }

  // Sends an approved draft's POST exactly once. The entry first moves to "sending" and is persisted before the
  // first await, so a second click (or a restarted app) finds no "approval" entry and send is never called
  // again. send(request) -> { jobId, model? } does the POST. On success the same entry becomes the watched job
  // (real jobId, draftId kept, request dropped) and its watch loop starts. Never throws: a failed send is
  // stored on the entry as "failed". Returns the entry, or null when there is nothing (left) to approve.
  async function approve(provider, draftId, send) {
    const list = load();
    const job = findEntry(list, provider, draftId);
    if (!job || job.state !== "approval" || !claim(sendClaim(provider, job.jobId))) {
      return null;
    }
    const request = job.request;
    job.state = "sending";
    // The clock and progress bar run from the click, not from when the draft was made.
    job.createdAt = deps.now();
    persist(list);
    return finishSend(provider, job.jobId, request, send);
  }

  // approve() without the draft step, for a generation the user (or, with approval off, the spend guard) already
  // allowed: the entry is stored as "sending" before anything leaves, so it shows at once and no answer is lost.
  // Returns { job, done }: the stored entry and the promise of the settled one, or null when the input is not usable.
  function send(input, sendRequest) {
    const job = beginRunning(input);
    return job ? { job: job, done: finishSend(job.provider, job.jobId, job.request, sendRequest) } : null;
  }

  async function finishSend(provider, draftId, request, send) {
    try {
      return await settleSend(provider, draftId, request, send);
    } finally {
      release([sendClaim(provider, draftId)]);
    }
  }

  async function settleSend(provider, draftId, request, send) {
    let result;
    try {
      result = await send(request);
    } catch (err) {
      return failSend(provider, draftId, message(err), Boolean(err && err.unknownOutcome));
    }
    const newJobId = result && typeof result.jobId === "string" ? result.jobId.trim() : "";
    if (!validJobId(newJobId)) {
      return failSend(provider, draftId, `the provider returned an invalid jobId: ${JSON.stringify(result && result.jobId)}`, true);
    }
    const fresh = load();
    const entry = find(fresh, provider, draftId);
    if (!entry) {
      return null;
    }
    if (entry.direct === true) {
      // A direct send was never a draft: keep the pending id only as the card alias (not reported as draftId).
      entry.pendingId = draftId;
      delete entry.draftId;
      delete entry.direct;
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
    // Another window may have called this send lost before its answer came.
    delete entry.error;
    delete entry.finishedAt;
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
        if (Array.isArray(result.missing) && result.missing.length > 0) {
          entry.missing = result.missing.slice();
        }
        if (entry.artifacts.length > 0) {
          Object.assign(entry, nextSave(1));
        }
      }
      persist(fresh);
      if (isSaving(entry)) {
        deps.spawn(() => saveLoop(provider, newJobId));
      }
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
      kind: library.KINDS.includes(args.kind) ? args.kind : "image",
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
    // When an agent asked for it: its card is then drawn under that reply, and the agent is told how it ended.
    if (args.askedAt > 0) {
      job.askedAt = args.askedAt;
    }
    // When the user made it in the composer: drawn under the last reply too, and no agent is told.
    if (args.chatAt > 0) {
      job.chatAt = args.chatAt;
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
  // POST, no provider call, and the original entry is left untouched. An "unknown" entry may already be charged, so it
  // also needs extra.confirmed === true, which the caller sets only after asking the user. Refused (null) while an entry is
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
    if (job.state === "unknown" && override.confirmed !== true) {
      return null;
    }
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
      askedAt: job.askedAt,
      chatAt: job.chatAt,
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
    const job = findEntry(peek(), provider, id);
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
        const fields = completedFields(outcome, await saveFiles(current, outcome));
        fields.recheckedAt = deps.now();
        fields.recheckError = undefined;
        const settled = find(load(), provider, job.jobId);
        if (!settled || !canRecheck(settled)) {
          return settled || null;
        }
        const done = update(provider, job.jobId, terminalFields(settled, fields, true));
        notify(done);
        if (isSaving(done)) {
          deps.spawn(() => saveLoop(provider, job.jobId));
        }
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
    return findEntry(peek(), provider, id) || null;
  }

  // Starts a loop for every job no window is working on: what a previous run left, or a window that just closed. A job
  // left "sending" may or may not have been posted (and charged), so it becomes "unknown" instead of being sent again;
  // one another window is sending right now is left to it. A job still waiting for approval stays for the user.
  function resume() {
    if (disposedFlag.value || claimDepth > 0) {
      return;
    }
    const pending = peek().some((job) => job.state === "sending" && !busyHere(job) && !claimedElsewhere(sendClaim(job.provider, job.jobId)));
    const list = pending ? load() : peek();
    let changed = false;
    for (const job of list) {
      if (pending && job.state === "sending" && !busyHere(job) && !claimedElsewhere(sendClaim(job.provider, job.jobId))) {
        markUnsent(
          job,
          "the app or its window closed while this job was being sent; check the provider's dashboard or balance before generating it again",
          true,
        );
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
        if (!running.has(keyOf(provider, jobId)) && !claimedElsewhere(keyOf(provider, jobId))) {
          deps.spawn(() => watchLoop(provider, jobId));
        }
      } else if (isSaving(job)) {
        const provider = job.provider;
        const jobId = job.jobId;
        const id = "save:" + keyOf(provider, jobId);
        if (!running.has(id) && !claimedElsewhere(id)) {
          deps.spawn(() => saveLoop(provider, jobId));
        }
      }
    }
  }

  function busyHere(job) {
    return owned.has(sendClaim(job.provider, job.jobId));
  }

  function list() {
    return peek();
  }

  function watchingCount() {
    return peek().filter((job) => job.state === "watching").length;
  }

  // Jobs the panel animates: watched ones plus those whose request is out (a synchronous model answers in the
  // same call, so it stays "sending" for the whole generation).
  function runningCount() {
    return peek().filter((job) => job.state === "watching" || job.state === "sending").length;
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
    if (!library.KINDS.includes(args.kind)) {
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
      direct: true,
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
    // When an agent asked for it: its card is then drawn under that reply, and the agent is told how it ended.
    if (args.askedAt > 0) {
      job.askedAt = args.askedAt;
    }
    // When the user made it in the composer: drawn under the last reply too, and no agent is told.
    if (args.chatAt > 0) {
      job.chatAt = args.chatAt;
    }
    claim(sendClaim(job.provider, pendingId));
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
    const askedAt = index >= 0 ? list[index].askedAt : undefined;
    if (index >= 0) {
      list.splice(index, 1);
      persist(list);
    }
    const done = recordCompleted(askedAt > 0 ? Object.assign({}, args, { askedAt: askedAt }) : args);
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
    return failSend(provider, pendingId, errorText, false);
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

  function entryPath(entry) {
    if (typeof entry === "string") {
      return entry;
    }
    if (entry && typeof entry === "object") {
      return typeof entry.path === "string" ? entry.path : typeof entry.fullPath === "string" ? entry.fullPath : "";
    }
    return "";
  }

  function entryRawTime(entry) {
    if (!entry || typeof entry !== "object") {
      return undefined;
    }
    for (const field of ["mtime", "modifiedAt", "modifiedTime", "modified", "mtimeMs", "lastWriteTime"]) {
      if (entry[field] !== undefined) {
        return entry[field];
      }
    }
    return undefined;
  }

  function folderOfPath(path) {
    const text = String(path || "");
    const sep = Math.max(text.lastIndexOf("\\"), text.lastIndexOf("/"));
    if (sep < 0) {
      return "";
    }
    if (sep === 0) {
      return text[0];
    }
    return text.slice(0, sep);
  }

  // Adds completed jobs from the folder. Records come first: each record whose files exist on disk is
  // restored as one whole job with its prompt, model, options and all its files. Then the remaining media
  // files no job references are imported as local jobs, as before. Existing jobs are never removed: when
  // there is no room under HISTORY_MAX, only the newest candidates that fit are added and the rest are
  // reported as skipped. Returns { added, skipped }.
  function importDetailed(entries, records) {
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
    let folder = "";
    const existingNames = [];
    for (const entry of input) {
      const path = entryPath(entry);
      if (typeof path !== "string" || path.trim() === "") {
        continue;
      }
      if (folder === "") {
        folder = folderOfPath(path);
      }
      const name = baseNameOf(path);
      if (name !== "" && !existingNames.includes(name)) {
        existingNames.push(name);
      }
    }
    const room = Math.max(0, historyMax - list.length);
    let added = 0;
    let skipped = 0;
    const recordInput = Array.isArray(records) ? records : [];
    if (folder !== "" && recordInput.length > 0 && library && typeof library.fromRecord === "function") {
      const recordCandidates = [];
      const seenRecordIds = new Set();
      for (const record of recordInput) {
        let job = null;
        try {
          job = library.fromRecord(record, folder, existingNames);
        } catch (err) {
          job = null;
        }
        if (!job) {
          continue;
        }
        const key = job.provider + ":" + job.jobId;
        if (knownIds.has(key) || seenRecordIds.has(key)) {
          continue;
        }
        seenRecordIds.add(key);
        const time = typeof job.finishedAt === "number" ? job.finishedAt : typeof job.createdAt === "number" ? job.createdAt : 0;
        recordCandidates.push({ time: time, key: key, job: job });
      }
      recordCandidates.sort((a, b) => {
        if (b.time !== a.time) {
          return b.time - a.time;
        }
        return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
      });
      // A file that belongs to a record is never also imported as a file-name-only local job.
      for (const item of recordCandidates) {
        for (const file of item.job.files) {
          knownPaths.add(pathKey(file));
        }
      }
      for (const item of recordCandidates) {
        if (added >= room) {
          skipped += 1;
          continue;
        }
        list.push(item.job);
        knownIds.add(item.key);
        added += 1;
      }
    }
    const candidates = [];
    for (const entry of input) {
      const path = entryPath(entry);
      if (typeof path !== "string" || path.trim() === "") {
        continue;
      }
      const rawTime = entryRawTime(entry);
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
    if (candidates.length > 0) {
      const byNewest = (a, b) => {
        if (b.time !== a.time) {
          return b.time - a.time;
        }
        return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
      };
      candidates.sort(byNewest);
      const capacity = Math.max(0, room - added);
      const chosen = candidates.slice(0, capacity);
      skipped += candidates.length - chosen.length;
      // The store keeps oldest first, so the trim drops the oldest finished jobs first.
      chosen.sort((a, b) => -byNewest(a, b));
      for (const item of chosen) {
        list.push(item.job);
        added += 1;
      }
    }
    if (added > 0) {
      persist(list);
    }
    return { added: added, skipped: skipped };
  }

  // Adds completed jobs from media files on disk, as before. Returns how many jobs were added.
  function importFiles(entries, records) {
    return importDetailed(entries, records).added;
  }

  function dispose() {
    disposedFlag.value = true;
    release([...owned]);
  }

  return { track, draft, approve, recordCompleted, cancel, cancelDraft: cancel, stopWatching, retry, recheck, saveAgain, noteSaved, send, canRetry, canRecheck, canSaveAgain, toggleFavorite, isFavorite, findCard, resume, list, watchingCount, runningCount, beginRunning, finishRunning, failRunning, onChange, remove, clearFinished, undoClear, importFiles, importDetailed, adoptSession, dispose, _watchLoop: watchLoop };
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

module.exports = { create, intervalFor, aspectOf, sanitizeRequest, snapshotOf, canRetry, canRecheck, canSaveAgain, isSaving, SAVE_RETRY_S, hasVerifiedProviderCancel, pathKey, BUDGET_S, MAX_ERRORS, HISTORY_MAX, PROMPT_MAX, RETRY_PROMPT_MAX, RETRY_URL_MAX, RETRY_COMPLETED_MAX, RETRY_STATES, RECHECK_STATES };
