"use strict";

// Background watch of generation jobs.
//
// A job created by nyx_media_generate is registered here. A task polls it (one free GET each time, through the
// same lib/generate.jobStatus the tool uses), and when it finishes the files are saved, the balance is refreshed and
// a notification is shown, with nobody asking. The jobs live in a store value, so a restart of the app resumes the
// ones still running and the finished ones can be read back with nyx_media_pending. A generation awaiting the
// user's approval click is stored the same way, in state "approval" with its full request attached; approving
// it sends the POST and turns the same entry into a watched job.
//
// This module holds no key and no UI. Everything that touches the host comes in through `deps`:
//   poll(job)            -> { status, artifacts?, credits?, note? }  one GET; may throw (network, HTTP)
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

function create(deps) {
  const disposedFlag = { value: false };
  const running = new Set();
  const listeners = [];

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
      if (extra > 0 && !isInFlight(job.state)) {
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
          notify(update(provider, jobId, fields));
        };
        let outcome = null;
        try {
          outcome = await deps.poll(job);
          errors = 0;
        } catch (err) {
          errors += 1;
          update(provider, jobId, { lastError: message(err), errors: errors });
          if (PERMANENT_ERROR.test(message(err)) && errors >= MAX_ERRORS) {
            const done = update(provider, jobId, {
              state: "error",
              finishedAt: deps.now(),
              error: `the status could not be read ${errors} times in a row: ${message(err)}`,
            });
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
          notify(update(provider, jobId, fields));
          return;
        }
        if (outcome && outcome.status === "failed") {
          const done = update(provider, jobId, {
            state: "failed",
            finishedAt: deps.now(),
            error: outcome.note || "the provider reported the job as failed",
          });
          notify(done);
          return;
        }
        if (overBudget) {
          giveUp("");
          return;
        }
        await deps.sleep(intervalFor(elapsed));
      }
    } catch (err) {
      // A failure outside the poll (the store, the clock, a wait) ends the watch with a visible error instead of
      // leaving the job "watching" forever.
      try {
        notify(update(provider, jobId, { state: "error", finishedAt: deps.now(), error: "the watcher stopped: " + message(err) }));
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

  // Registers a job and starts watching it. input: { provider, jobId, model?, kind?, sessionId? }. Returns the
  // stored job.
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
      if (Object.keys(fill).length > 0) {
        job = update(args.provider, jobId, fill) || job;
      }
      deps.spawn(() => watchLoop(args.provider, jobId));
      return job;
    }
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
    const index = list.findIndex((entry) => entry.provider === job.provider && entry.jobId === jobId);
    if (index >= 0) {
      list.splice(index, 1);
    }
    list.push(job);
    persist(list);
    deps.spawn(() => watchLoop(args.provider, jobId));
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
    entry.state = "watching";
    entry.createdAt = deps.now();
    delete entry.request;
    persist(fresh);
    deps.spawn(() => watchLoop(provider, newJobId));
    return entry;
  }

  // Drops a draft the user declined: only an entry still waiting for approval can be cancelled, and then nothing
  // was ever sent or charged. Returns true only when the entry was cancelled.
  function cancel(provider, draftId) {
    const list = load();
    const job = findEntry(list, provider, draftId);
    if (!job || job.state !== "approval") {
      return false;
    }
    job.state = "cancelled";
    job.finishedAt = deps.now();
    delete job.request;
    persist(list);
    return true;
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
        delete job.request;
        changed = true;
      }
    }
    if (changed) {
      persist(list);
    }
    for (const job of list) {
      if (job.state === "watching") {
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

  // Removes every finished job (a cancelled draft counts as finished); the unfinished ones stay. Returns how
  // many were removed.
  function clearFinished() {
    const list = load();
    const kept = list.filter((job) => isInFlight(job.state));
    if (kept.length === list.length) {
      return 0;
    }
    persist(kept);
    return list.length - kept.length;
  }

  function dispose() {
    disposedFlag.value = true;
  }

  return { track, draft, approve, cancel, findCard, resume, list, watchingCount, onChange, remove, clearFinished, adoptSession, dispose, _watchLoop: watchLoop };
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

module.exports = { create, intervalFor, aspectOf, BUDGET_S, MAX_ERRORS, HISTORY_MAX, PROMPT_MAX };
