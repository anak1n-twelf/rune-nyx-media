"use strict";

// The Nyx Media side panel: one card per generation job, newest first.
//
// While a job runs its card is a skeleton the size of the result: a soft block with a light sweeping across it, a
// field of cells that lights up with the progress (lib/reveal.js), the percentage and a shimmering line ("Creating your image…"); a song shows two track rows with a moving waveform.
// When the job finishes the same card fills in: the saved image (from disk, so a filtered CDN does not matter), the
// two tracks with a play button, or the video, plus the cost and buttons to reveal or open the files. A failed job
// shows why, in a tinted box.
//
// Every function here is a render or a pure helper: nothing awaits. Host services come in through `deps`:
//   ui          @opencode/ui
//   images      Images service (LoadLocal, Load, State, FromSvg)        optional
//   theme       Theme service (Resolve, IsDark, Current)                  optional
//   system      System service (Reveal, OpenPath, OpenExternal, CopyText) optional
//   toast       Toast service (Success)                                   optional
//   t(key, args, fallback)                                                the plugin's messages
//   watcher     lib/watch.js instance, or null
//   deleteFiles(paths, done)                                            moves saved files to the Recycle Bin  optional
//   changed     a signal fired when the job list changes ({ Version() })
//   clock       a signal fired while a job runs, to move the skeleton    ({ Version() })
//   now()       wall clock in ms
//   ensureTicker()                                                        starts the clock while a job runs
//   approve(job)                                                          sends an approval draft (fire-and-forget) optional
//   cancel(job)                                                           cancels an approval draft (fire-and-forget) optional
//   toggleFavorite(job) / isFavorite(job)                                 favorite toggle and state            optional
//   retry(job) / recheck(job) / stopWatching(job)                         job actions; watcher.X(provider, jobId) is the fallback
//   repeat(job) / vary(job)                                               detail actions (deps only)           optional
//   useAsReference(jobs) / edit(jobs)                                     selection bar actions (deps only)    optional
//   estimateCost(job) / balanceNotice(job)                                approval metadata hints              optional
//   locale()                                                              the interface language, for the memo versions   optional
//   defer(ms, fn) -> cancel()                                             runs fn later                        optional
//   isLocalFile(text) / providerLabel(provider)                           how the request builders read a path  optional
//   nativeDetail(job) -> true handled                                     host detail/lightbox, else in-panel  optional
//   createEditor(text) / searchEditor / ctx.CreateEditor                  editor for the gallery search field  optional

const revealField = require("./reveal");

const PANEL_ID = "jobs";

// A typical run, by kind (seconds), until this model has finished runs of its own to learn from.
const TYPICAL_S = { image: 45, video: 240, music: 150 };
const DEFAULT_TYPICAL_S = 60;
// Midjourney takes far longer than the other image models.
const MIDJOURNEY_TYPICAL_S = 150;
// The estimate reads this many finished runs of the same model, the newest ones.
const LEARN_RUNS = 9;
// A run longer than this was most likely settled after the app had been closed, so it teaches nothing.
const LEARN_MAX_S = { image: 900, video: 2700, music: 1800 };
// reAPI: 1 credit = $0.001. Other providers report no credit price, so only credits are shown for them.
const USD_PER_CREDIT = { reapi: 0.001 };
const PROVIDER_NAME = { reapi: "reAPI", cometapi: "CometAPI", openai: "OpenAI", local: "Local" };

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|svg|tiff?)$/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|ogg|flac|aac|opus|wma)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|mkv|avi)$/i;

// The sweep's period across a skeleton, in ms.
const SWEEP_MS = 1600;
// One full drift of the glow behind a skeleton, in ms.
const AURORA_MS = 9000;
// One breath of the cells about to light, in ms.
const BREATH_MS = 1800;

// The status line of a skeleton changes every PHRASE_MS, like the thinking steps of a chat image maker. The first
// step is always the plain label ("Creating your image…"); the next ones walk a pool in an order that is the
// job's own (seeded by its id), so two cards side by side do not say the same thing at the same time, and one card
// does not reshuffle when it redraws. Every phrase is a plain status, never a claim about what the provider does.
const PHRASE_MS = 3500;
// The English pools are the fallback; locales/*.json carry panel.phrase.<kind>.<n> for the same indexes.
const PHRASES = {
  image: [
    "Reading your prompt…", "Picking the composition…", "Choosing the lighting…", "Sketching the shapes…",
    "Mixing the colors…", "Adding fine details…", "Shifting toward the style…", "Smoothing the edges…",
    "Balancing the contrast…", "Polishing the textures…", "Checking the proportions…", "Verifying the final result…",
  ],
  video: [
    "Reading your prompt…", "Planning the shots…", "Setting up the camera…", "Blocking the motion…",
    "Lighting the scene…", "Rendering the frames…", "Smoothing the movement…", "Matching the colors…",
    "Stitching the frames…", "Checking the timing…", "Polishing the motion…", "Verifying the final cut…",
  ],
  music: [
    "Reading your prompt…", "Finding the tempo…", "Choosing the key…", "Laying the drums…",
    "Tuning the melody…", "Shaping the chords…", "Adding the bass…", "Layering the harmonies…",
    "Mixing the layers…", "Balancing the levels…", "Mastering the sound…", "Verifying the final mix…",
  ],
};
// Strides that are coprime with 12, so a walk through the pool visits every phrase before it repeats one.
const PHRASE_STRIDES = [1, 5, 7, 11];

// The chat's code block gets no width prop: a card drawn in a reply is this wide and shrinks where props allow.
// Wide enough for the completed-image gallery to show its 2-column grid without crushing the cells.
const CODE_BLOCK_WIDTH = 520;

// The request options an approval card names, in the order it names them: anything else stays in the draft.
const APPROVAL_OPTION_KEYS = ["size", "aspect_ratio", "ratio", "duration", "seconds", "version", "speed"];

// The host's official icons, by kind: a card draws these, never a glyph of its own.
const KIND_ICON = { image: "outline-photo", music: "outline-audio", video: "outline-video" };

// The panel's three views, each one a header toggle. The icons are the app's own, by their names in its catalog.
const VIEWS = ["cards", "grid", "list"];
const VIEW_ICON = { cards: "layout-bottom", grid: "dot-grid", list: "bullet-list" };
const VIEW_NAME = { cards: "Cards", grid: "Grid", list: "List" };

// The kind filter chips: All is always offered, the others only while they have items.
const KIND_FILTERS = ["all", "image", "video", "music"];
const KIND_FILTER_NAME = { all: "Everything", image: "Images", video: "Video", music: "Music" };

// The state filter: "all" plus every state a job can be in, in panel order. Only states present in scope are offered.
const STATE_FILTERS = ["all", "watching", "approval", "sending", "completed", "failed", "timeout", "error", "unknown", "cancelled", "stopped"];

// One tall image used to fill the whole 380 pt panel: a card caps its media, and a chat card may be a little taller.
const CARD_MEDIA_MAX_H = 160;
const CODE_MEDIA_MAX_H = 220;
// From this width the grid fits a third column.
const GRID_MIN_W = 520;
// The prompt of a compact card: two lines of 12 pt text.
const PROMPT_LINE_H = 18;
const PROMPT_LINES = 2;
// A compact card's padding, on every side.
const CARD_PAD = 8;

const SEARCH_MAX = 120;

// The saved panel preferences: a view, a kind filter and a session scope. Anything else is the default.
function prefsOf(value) {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const view = VIEWS.includes(raw.view) ? raw.view : "cards";
  const kind = KIND_FILTERS.includes(raw.kind) ? raw.kind : "all";
  const scope = raw.scope === "session" || raw.scope === "all" ? raw.scope : "";
  const search = typeof raw.search === "string" ? raw.search.slice(0, SEARCH_MAX) : "";
  const state = STATE_FILTERS.includes(raw.state) ? raw.state : "all";
  const favoritesOnly = raw.favoritesOnly === true;
  const preset = typeof raw.preset === "string" && raw.preset.trim() !== "" ? raw.preset.trim().slice(0, 32) : "";
  return { view: view, kind: kind, scope: scope, search: search, state: state, favoritesOnly: favoritesOnly, preset: preset };
}

// This session while one is known, which is the default; an explicitly picked All stays All.
function scopeOf(prefs, sessionId) {
  if (prefs.scope === "all") {
    return "all";
  }
  return sessionId ? "session" : "all";
}

// A job belongs to the session its tool call came from: jobs saved before that field only show under All.
function inScope(job, scope, sessionId) {
  if (scope === "all") {
    return true;
  }
  return Boolean(sessionId) && typeof job.sessionId === "string" && job.sessionId === sessionId;
}

// How many jobs of each kind the chips count; "all" is every job in scope.
function kindCounts(list) {
  const counts = { all: list.length, image: 0, video: 0, music: 0 };
  for (const job of list) {
    const kind = kindOf(job);
    counts[kind] = (counts[kind] || 0) + 1;
  }
  return counts;
}

// A job is a favorite when its stored flag says so (deps.isFavorite, when given, wins inside create()).
function favoriteOf(job) {
  return Boolean(job && (job.favorite === true || job.isFavorite === true));
}

// The gallery search: prompt, model, provider, job id, kind and file names, case-insensitive. Empty matches all.
function matchesSearch(job, search) {
  const needle = String(search || "").trim().toLowerCase();
  if (!needle) {
    return true;
  }
  const haystack = [job.prompt, job.model, job.provider, job.jobId, kindOf(job)]
    .concat((job.files || []).map((path) => baseName(path)))
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

// The public HTTPS artifact URLs of a job's images, in order, without duplicates. Providers accept only
// public HTTPS URLs as references (lib/providers.js), so a saved local file alone cannot be selected: the
// artifact URL the provider returned is what reference/edit actions send.
// Mirrors lib/providers.js isPublicHttpsUrl: only public HTTPS hosts (FQDN or public IP, no userinfo,
// loopback/private/link-local/reserved addresses or intranet names) can be references. Kept local so this
// module stays standalone, like its other pure helpers.
function isPublicHttpsUrl(value) {
  if (typeof value !== "string" || value === "" || /\s/.test(value)) {
    return false;
  }
  const match = /^https:\/\/([^/?#]+)/i.exec(value);
  if (!match) {
    return false;
  }
  const authority = match[1];
  if (authority === "" || authority.indexOf("@") >= 0) {
    return false;
  }
  let host = "";
  let port = "";
  if (authority.charAt(0) === "[") {
    const close = authority.indexOf("]");
    if (close < 0) {
      return false;
    }
    host = authority.slice(1, close).toLowerCase();
    const rest = authority.slice(close + 1);
    if (rest !== "") {
      if (!/^:\d{1,5}$/.test(rest)) {
        return false;
      }
      port = rest.slice(1);
    }
    if (host === "" || !/^[0-9a-f:]+$/.test(host)) {
      return false;
    }
    const first = host.split(":")[0];
    const firstValue = first === "" ? 0 : parseInt(first, 16);
    if (!(firstValue >= 0x2000 && firstValue <= 0x3fff)) {
      return false;
    }
    if (host.indexOf("2001:db8:") === 0 || host.indexOf("2001:0db8:") === 0) {
      return false;
    }
  } else {
    if (authority.indexOf("[") >= 0 || authority.indexOf("]") >= 0) {
      return false;
    }
    const parts = authority.split(":");
    if (parts.length > 2) {
      return false;
    }
    host = parts[0].toLowerCase().replace(/\.$/, "");
    port = parts.length === 2 ? parts[1] : "";
    if (port !== "" && !/^\d{1,5}$/.test(port)) {
      return false;
    }
    if (
      host === "" ||
      host === "localhost" ||
      /\.(localhost|local|internal|lan|home|corp|intranet|localdomain)$/.test(host)
    ) {
      return false;
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      if (ipv4.slice(1).some((part) => Number(part) > 255 || (part.length > 1 && part.charAt(0) === "0"))) {
        return false;
      }
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      const c = Number(ipv4[3]);
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        a >= 224 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254) ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 198 && (b === 18 || b === 19)) ||
        (a === 192 && b === 0 && c === 2) ||
        (a === 198 && b === 51 && c === 100) ||
        (a === 203 && b === 0 && c === 113)
      ) {
        return false;
      }
    } else {
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
        return false;
      }
      const labels = host.split(".");
      if (labels.length < 2) {
        return false;
      }
      if (!labels.every((label) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label))) {
        return false;
      }
      if (!/[a-z]/.test(labels[labels.length - 1])) {
        return false;
      }
    }
  }
  if (port !== "") {
    const portNumber = Number(port);
    if (!(portNumber >= 1 && portNumber <= 65535)) {
      return false;
    }
  }
  return true;
}

function publicImageUrls(job) {
  const seen = new Set();
  const out = [];
  for (const url of job && Array.isArray(job.artifacts) ? job.artifacts : []) {
    if (!isPublicHttpsUrl(url) || !IMAGE_EXT.test(baseName(url)) || seen.has(url)) {
      continue;
    }
    seen.add(url);
    out.push(url);
  }
  return out;
}

function hasPublicImageUrl(job) {
  return publicImageUrls(job).length > 0;
}

// Only a completed image with a public HTTPS artifact URL can be selected for reference/edit actions.
function isSelectableImage(job) {
  if (!job || job.state !== "completed" || kindOf(job) !== "image") {
    return false;
  }
  return hasPublicImageUrl(job);
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// A small stable hash of a string (FNV-1a), for the seeded order of a card's phrases.
function hashOf(text) {
  let h = 2166136261;
  const str = String(text);
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

// Which phrase a running job shows now: -1 for the first step (the plain label), then an index into the kind's
// pool. It depends only on the job's id, its start and the clock, so a redraw never changes it by itself.
function phraseIndexOf(job, nowMs) {
  const pool = PHRASES[job.kind] || PHRASES.image;
  const elapsed = Math.max(0, nowMs - (Number(job.createdAt) || nowMs));
  const step = Math.floor(elapsed / PHRASE_MS);
  if (step === 0) {
    return -1;
  }
  const h = hashOf(job.jobId || "");
  const stride = PHRASE_STRIDES[(h >>> 4) % PHRASE_STRIDES.length];
  return ((h % pool.length) + step * stride) % pool.length;
}

// How long this model usually takes, in seconds: the median of its own finished runs, or the kind's default.
function typicalSeconds(job, list) {
  const limit = LEARN_MAX_S[job.kind] || LEARN_MAX_S.image;
  const runs = (Array.isArray(list) ? list : [])
    .filter((one) => one && one.state === "completed" && one.imported !== true && one.provider === job.provider && one.model === job.model && one.kind === job.kind)
    .map((one) => ({ at: Number(one.finishedAt), s: (Number(one.finishedAt) - Number(one.createdAt)) / 1000 }))
    .filter((run) => run.s >= 1 && run.s <= limit)
    .sort((a, b) => b.at - a.at)
    .slice(0, LEARN_RUNS)
    .map((run) => run.s)
    .sort((a, b) => a - b);
  if (runs.length > 0) {
    return runs[Math.floor(runs.length / 2)];
  }
  if (job.kind === "image" && /midjourney/i.test(job.model || "")) {
    return MIDJOURNEY_TYPICAL_S;
  }
  return TYPICAL_S[job.kind] || DEFAULT_TYPICAL_S;
}

// Where a running job stands: { percent, measured, leftS }. The provider's own percentage wins (measured); without
// one it is an estimate from the usual time: steady up to 90 % at that time, then ever slower. Never 100 % before
// the provider says so. leftS is null when the provider measures it, and 0 once the usual time has passed.
function progressInfo(job, nowMs, list) {
  if (typeof job.progress === "number" && Number.isFinite(job.progress) && job.progress > 0) {
    return { percent: Math.min(99, Math.max(1, Math.round(job.progress))), measured: true, leftS: null };
  }
  const typical = typicalSeconds(job, list);
  const elapsed = Math.max(0, (nowMs - (Number(job.createdAt) || nowMs)) / 1000);
  const percent =
    elapsed <= typical ? (90 * elapsed) / typical : 90 + 9 * (1 - Math.exp(-(elapsed - typical) / (typical * 0.8)));
  return { percent: Math.min(99, Math.max(1, Math.floor(percent))), measured: false, leftS: Math.max(0, typical - elapsed) };
}

function progressOf(job, nowMs, list) {
  return progressInfo(job, nowMs, list).percent;
}

function costOf(job) {
  if (typeof job.credits !== "number" || !Number.isFinite(job.credits)) {
    return "";
  }
  const credits = Math.round(job.credits * 100) / 100;
  const rate = USD_PER_CREDIT[job.provider];
  if (typeof rate === "number") {
    const usd = job.credits * rate;
    return `$${usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)} · ${credits} cr`;
  }
  return `${credits} cr`;
}

// The media's height over width, kept within what looks good in a side panel.
function clampAspect(value, fallback) {
  const ratio = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
  return Math.min(1.5, Math.max(0.45, ratio));
}

function baseName(path) {
  const text = String(path || "");
  const parts = text.split(/[\\/]/);
  const last = parts[parts.length - 1] || text;
  return last.split("?")[0];
}

function kindOf(job) {
  if (job.kind === "image" || job.kind === "video" || job.kind === "music") {
    return job.kind;
  }
  const files = [].concat(job.files || [], job.artifacts || []);
  if (files.some((f) => AUDIO_EXT.test(baseName(f)))) {
    return "music";
  }
  if (files.some((f) => VIDEO_EXT.test(baseName(f)))) {
    return "video";
  }
  return "image";
}

// A deterministic waveform: bar heights from a string seed, so a track keeps its shape across renders.
function waveHeights(seed, count) {
  let h = 2166136261;
  const text = String(seed || "nyx");
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  }
  const out = [];
  for (let i = 0; i < count; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    const noise = (h % 1000) / 1000;
    const envelope = 0.55 + 0.45 * Math.sin((i / Math.max(1, count - 1)) * Math.PI);
    out.push(0.18 + 0.82 * envelope * (0.35 + 0.65 * noise));
  }
  return out;
}

function fileUrl(path) {
  const text = String(path || "").replace(/\\/g, "/");
  return "file:///" + text.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/").replace(/^([A-Za-z])%3A/, "$1:");
}

// A fenced "nyx-media" block holds {"provider","jobId"}: the chat draws that job's card in place of the code.
function parseJobRef(code) {
  if (typeof code !== "string") {
    return null;
  }
  let value = null;
  try {
    value = JSON.parse(code);
  } catch (err) {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  if (typeof value.provider !== "string" || value.provider === "" || typeof value.jobId !== "string" || value.jobId === "") {
    return null;
  }
  return { provider: value.provider, jobId: value.jobId };
}

// The exact fenced block the agent pastes into its reply; the host hands its body back to renderCodeBlock.
function cardBlock(provider, jobId) {
  return "```nyx-media\n" + JSON.stringify({ provider: String(provider), jobId: String(jobId) }) + "\n```";
}

function create(deps) {
  const ui = deps.ui;
  const images = deps.images || null;
  const theme = deps.theme || null;
  const system = deps.system || null;
  const T = (key, args, fallback) => deps.t(key, args || {}, fallback);
  const now = () => (typeof deps.now === "function" ? deps.now() : Date.now());

  // Jobs whose in-card delete confirmation is open, by "provider:jobId"; a redraw shows or hides the row.
  const pendingDelete = new Map();

  // The header clear flow: a first press asks inside the header, and after the clear an Undo row stays
  // until used or until another clear starts. Both are local panel state, not persisted.
  let clearAsking = false;
  let clearUndoCount = 0;

  function askClear() {
    clearAsking = true;
    clearUndoCount = 0;
    bumpLocal();
  }

  function cancelClear() {
    clearAsking = false;
    bumpLocal();
  }

  function confirmClear() {
    clearAsking = false;
    let removed = 0;
    if (deps.watcher && typeof deps.watcher.clearFinished === "function") {
      try {
        removed = Number(deps.watcher.clearFinished()) || 0;
      } catch (err) {
        removed = 0;
      }
    }
    clearUndoCount = removed > 0 ? removed : 0;
    bumpLocal();
  }

  function undoClear() {
    let restored = 0;
    if (deps.watcher && typeof deps.watcher.undoClear === "function") {
      try {
        restored = Number(deps.watcher.undoClear()) || 0;
      } catch (err) {
        restored = 0;
      }
    }
    clearUndoCount = 0;
    bumpLocal();
    return restored;
  }

  // Empty-state and settings "Rebuild from folder": fire-and-forget, the callback reports its own toast.
  function triggerRebuild() {
    const fn = typeof deps.rebuild === "function" ? deps.rebuild : null;
    if (!fn) {
      return;
    }
    try {
      const result = fn();
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
    } catch (err) {
      // The callback reports its own failures.
    }
  }

  // Local panel state that is not a saved preference: the multiple-selection of images ("provider:jobId"),
  // the open detail job, a version bumped on every local toggle (for the memoized build), and the search editor.
  const selectedKeys = new Set();
  let detailKey = "";
  let localVersion = 0;
  let searchEditorObj = null;
  let searchEditorConnection = null;

  // Jobs whose chat card already handed their session over, by "provider:jobId": one write per job, never more.
  const adoptedSessions = new Set();

  // A card drawn in a chat knows the message's session; a job saved before 0.7.0 has none, so it is adopted here,
  // outside the memoized build. A job that already has a session is never changed.
  function adoptForCodeBlock(job, sessionId) {
    if (!job || sessionId === "" || !deps.watcher || typeof deps.watcher.adoptSession !== "function") {
      return;
    }
    if (typeof job.sessionId === "string" && job.sessionId !== "") {
      return;
    }
    const key = jobKey(job);
    if (adoptedSessions.has(key)) {
      return;
    }
    adoptedSessions.add(key);
    try {
      deps.watcher.adoptSession(job.provider, job.jobId, sessionId);
    } catch (err) {
      // A store that refuses the write leaves the card as it is.
    }
  }

  // The search as typed. It filters at once from memory, and is saved once the typing pauses.
  const SEARCH_SAVE_MS = 500;
  let liveSearch = null;
  let cancelSearchSave = null;

  function saveSearch() {
    if (cancelSearchSave) {
      cancelSearchSave();
      cancelSearchSave = null;
    }
    if (liveSearch !== null && liveSearch !== storedPrefs().search) {
      savePrefs({ search: liveSearch });
    }
  }

  function typeSearch(text) {
    const next = String(text).slice(0, SEARCH_MAX);
    if (next === readPrefs().search) {
      return;
    }
    liveSearch = next;
    if (typeof deps.defer === "function") {
      if (cancelSearchSave) {
        cancelSearchSave();
      }
      cancelSearchSave = deps.defer(SEARCH_SAVE_MS, () => {
        cancelSearchSave = null;
        saveSearch();
      });
    } else {
      saveSearch();
    }
    bumpLocal();
  }

  // The panel's own preferences, through deps.prefs: a plain store the host keeps between runs.
  function storedPrefs() {
    let value = {};
    try {
      value = deps.prefs && typeof deps.prefs.get === "function" ? deps.prefs.get() : {};
    } catch (err) {
      value = {};
    }
    return prefsOf(value);
  }

  function readPrefs() {
    const prefs = storedPrefs();
    if (liveSearch !== null) {
      prefs.search = liveSearch;
    }
    return prefs;
  }

  function savePrefs(patch) {
    const next = Object.assign(readPrefs(), patch);
    try {
      if (deps.prefs && typeof deps.prefs.set === "function") {
        deps.prefs.set(next);
      }
    } catch (err) {
      // A store that refuses the write leaves the panel on its current choice.
    }
  }

  function writePrefs(patch) {
    if (typeof patch.search === "string") {
      liveSearch = patch.search.slice(0, SEARCH_MAX);
    }
    savePrefs(patch);
    refresh();
  }

  function bumpLocal() {
    localVersion += 1;
    refresh();
  }

  // Favorites: deps.isFavorite wins when given, else the job's stored flag. The toggle is deps.toggleFavorite
  // (or watcher.toggleFavorite(provider, jobId)); without a callback the control stays disabled.
  function isFavoriteJob(job) {
    if (typeof deps.isFavorite === "function") {
      try {
        return deps.isFavorite(job) === true;
      } catch (err) {
        return favoriteOf(job);
      }
    }
    return favoriteOf(job);
  }

  function favoriteCallback() {
    if (typeof deps.toggleFavorite === "function") {
      return (job) => deps.toggleFavorite(job);
    }
    if (typeof deps.onToggleFavorite === "function") {
      return (job) => deps.onToggleFavorite(job);
    }
    const watcher = deps.watcher;
    if (watcher && typeof watcher.toggleFavorite === "function") {
      return (job) => watcher.toggleFavorite(job.provider, job.jobId);
    }
    return null;
  }

  function toggleFavoriteJob(job) {
    const fn = favoriteCallback();
    if (!fn) {
      return;
    }
    try {
      fn(job);
    } catch (err) {
      // The callback reports its own failures.
    }
    bumpLocal();
  }

  // Optional job callbacks: deps.X(job) wins; watcher.X(provider, jobId) is the fallback (retry, recheck and
  // stopWatching already live on the watcher). Null means the control is rendered disabled.
  function jobCallback(name) {
    if (typeof deps[name] === "function") {
      return (job) => deps[name](job);
    }
    const watcher = deps.watcher;
    if (watcher && typeof watcher[name] === "function") {
      return (job) => watcher[name](job.provider, job.jobId);
    }
    return null;
  }

  // Deps-only callbacks (repeat, vary, useAsReference, edit): no watcher fallback, so they stay disabled
  // until the integration that owns them passes them in.
  function depCallback(name) {
    return typeof deps[name] === "function" ? deps[name] : null;
  }

  function callJobCallback(name, job) {
    const fn = jobCallback(name);
    if (!fn) {
      return false;
    }
    try {
      fn(job);
    } catch (err) {
      // The callback reports its own failures.
    }
    return true;
  }

  // Mirrors lib/watch.js RETRY_STATES / RECHECK_STATES gating; the watcher's own canRetry/canRecheck win when present.
  const RETRYABLE_STATES = ["failed", "timeout", "error", "stopped", "unknown"];
  const RECHECKABLE_STATES = ["timeout", "error", "stopped"];

  function canRetryJob(job) {
    if (!job || job.provider === "local" || !RETRYABLE_STATES.includes(job.state)) {
      return false;
    }
    const watcher = deps.watcher;
    if (watcher && typeof watcher.canRetry === "function") {
      try {
        return watcher.canRetry(job) === true;
      } catch (err) {
        // Fall through to the local heuristic.
      }
    }
    return Boolean(job.retryRequest || job.request);
  }

  function canRecheckJob(job) {
    if (!job || job.provider === "local" || !RECHECKABLE_STATES.includes(job.state)) {
      return false;
    }
    const watcher = deps.watcher;
    if (watcher && typeof watcher.canRecheck === "function") {
      try {
        return watcher.canRecheck(job) === true;
      } catch (err) {
        // Fall through to the local heuristic.
      }
    }
    return typeof job.jobId === "string" && job.jobId !== "" && job.jobId !== job.draftId;
  }

  function canSaveAgainJob(job) {
    const watcher = deps.watcher;
    return Boolean(watcher && typeof watcher.canSaveAgain === "function" && watcher.canSaveAgain(job));
  }

  function isSelectedJob(job) {
    return selectedKeys.has(jobKey(job));
  }

  function toggleSelection(job) {
    if (!isSelectableImage(job)) {
      return;
    }
    const key = jobKey(job);
    if (selectedKeys.has(key)) {
      selectedKeys.delete(key);
    } else {
      selectedKeys.add(key);
    }
    bumpLocal();
  }

  function selectedJobs(list) {
    return (list || []).filter((job) => selectedKeys.has(jobKey(job)) && isSelectableImage(job));
  }

  // The detail/lightbox: a host-provided nativeDetail(job) that returns true handles it; otherwise the
  // in-panel detail view (detailView below) is the fallback.
  function openDetail(job) {
    if (!job) {
      return;
    }
    if (typeof deps.nativeDetail === "function") {
      try {
        if (deps.nativeDetail(job) === true) {
          return;
        }
      } catch (err) {
        // Fall through to the in-panel detail.
      }
    }
    detailKey = jobKey(job);
    bumpLocal();
  }

  function closeDetail() {
    detailKey = "";
    bumpLocal();
  }

  function copyText(text, toastKey, toastFallback) {
    if (system && typeof system.CopyText === "function") {
      try {
        system.CopyText(text);
      } catch (err) {
        return;
      }
    }
    if (deps.toast && typeof deps.toast.Success === "function") {
      deps.toast.Success(T(toastKey, {}, toastFallback), text);
    }
  }

  // The gallery search field's editor: a host editor when deps provides a maker (createEditor, ctx.CreateEditor,
  // or a ready searchEditor), else a plain memory editor with the same Text/SetText shape (tests, old hosts).
  function memoryEditor(initial) {
    const mem = {
      text: typeof initial === "string" ? initial : "",
      Text: () => mem.text,
      SetText: (value) => {
        mem.text = typeof value === "string" ? value : "";
      },
    };
    return mem;
  }

  // ui.field has no onChange prop: typing reaches the panel through the host editor's Changed signal, which is
  // connected once when the editor is created and stays connected across renders.
  function connectSearchEditor(editor) {
    if (searchEditorConnection) {
      return searchEditorConnection;
    }
    if (!editor || !editor.Changed || typeof editor.Changed.Connect !== "function") {
      return null;
    }
    try {
      searchEditorConnection = editor.Changed.Connect((text) => {
        typeSearch(typeof text === "string" ? text : editorText(editor));
      });
    } catch (err) {
      searchEditorConnection = null;
    }
    return searchEditorConnection;
  }

  function searchEditor(prefs) {
    if (searchEditorObj) {
      return searchEditorObj;
    }
    const initial = prefs && typeof prefs.search === "string" ? prefs.search : "";
    let editor = null;
    if (deps.searchEditor && typeof deps.searchEditor.Text === "function") {
      editor = deps.searchEditor;
    }
    if (!editor) {
      const makers = [];
      if (typeof deps.createEditor === "function") {
        makers.push(() => deps.createEditor(initial));
      }
      if (deps.ctx && typeof deps.ctx.CreateEditor === "function") {
        makers.push(() => deps.ctx.CreateEditor(initial));
      }
      if (typeof deps.CreateEditor === "function") {
        makers.push(() => deps.CreateEditor(initial));
      }
      for (const make of makers) {
        try {
          const made = make();
          if (made) {
            editor = made;
            break;
          }
        } catch (err) {
          // Try the next maker, then the memory editor.
        }
      }
    }
    if (!editor) {
      editor = memoryEditor(initial);
    }
    searchEditorObj = editor;
    connectSearchEditor(editor);
    return searchEditorObj;
  }

  function editorText(editor) {
    if (!editor) {
      return "";
    }
    try {
      if (typeof editor.Text === "function") {
        return String(editor.Text() || "");
      }
    } catch (err) {
      // Fall through to the plain text field.
    }
    return typeof editor.text === "string" ? editor.text : "";
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Images: local files by path, and the sweep as SVG in the theme's colors. Cached, released on replace.

  const localImages = new Map();
  function localImage(path) {
    if (!images || typeof images.LoadLocal !== "function") {
      return null;
    }
    if (!localImages.has(path)) {
      let id = null;
      try {
        id = images.LoadLocal(path);
      } catch (err) {
        id = null;
      }
      localImages.set(path, id);
    }
    return localImages.get(path);
  }
  // The host may refuse LoadLocal for a file the user did not pick. Then the plugin reads the file itself
  // (deps.requestImage, a task in init.js) and hands it over as a data: URL. path -> { status, id }.
  const fallbacks = new Map();
  // A failed preview is retried a few times after a pause, instead of staying failed
  // until the panel is recreated (which is what a restart used to be needed for).
  const IMAGE_MAX_ATTEMPTS = 3;
  const IMAGE_RETRY_MS = 15000;
  // A path can be consulted by the panel key, ui.each and the image node.
  // Never carry State across renders: Rune tracks those reads as dependencies.
  let frame = null;
  function pruneImages(list) {
    if (!localImages.size && !fallbacks.size) return;
    const stale = new Set();
    localImages.forEach((id, path) => stale.add(path));
    fallbacks.forEach((entry, path) => stale.add(path));
    for (let i = list.length - 1; i >= 0 && stale.size; i--) {
      for (const path of list[i].files || []) stale.delete(path);
    }
    function drop(cache, path, id) {
      cache.delete(path);
      if (id != null && images && typeof images.Release === "function") {
        try {
          images.Release(id);
        } catch (err) {
          // The host may already have evicted it.
        }
      }
    }
    stale.forEach((path) => {
      drop(localImages, path, localImages.get(path));
      const entry = fallbacks.get(path);
      if (entry) drop(fallbacks, path, entry.id);
    });
  }
  function refresh() {
    if (typeof deps.refresh === "function") {
      deps.refresh();
    }
  }
  // { id, state } to draw, { pending: true } while the fallback reads the file, or null when it cannot be shown.
  function imageFor(path) {
    if (!frame) return resolveImage(path);
    if (!frame.has(path)) frame.set(path, resolveImage(path));
    return frame.get(path);
  }
  function resolveImage(path) {
    const direct = localImage(path);
    const directState = imageState(direct);
    if (direct !== null && direct !== undefined && directState.status !== "failed") {
      return { id: direct, state: directState };
    }
    if (typeof deps.requestImage !== "function" || !images || typeof images.Load !== "function") {
      return null;
    }
    let entry = fallbacks.get(path);
    if (!entry) {
      entry = startFallback(path, 1);
    }
    if (entry.status === "pending") {
      return { pending: true };
    }
    if (entry.status === "done") {
      const state = imageState(entry.id);
      if (state.status !== "failed") {
        return { id: entry.id, state: state };
      }
    }
    // Failed outright, or the host could not decode what it was handed: retry a few
    // times after a pause instead of caching the failure for the panel's whole life.
    if (entry.attempts < IMAGE_MAX_ATTEMPTS && now() - (entry.settledAt || 0) >= IMAGE_RETRY_MS) {
      startFallback(path, entry.attempts + 1);
      return { pending: true };
    }
    return null;
  }
  function startFallback(path, attempts) {
    const entry = { status: "pending", id: null, attempts: attempts, settledAt: 0 };
    fallbacks.set(path, entry);
    try {
      deps.requestImage(path, (dataUrl, moreInBatch) => {
        if (fallbacks.get(path) !== entry) {
          if (!moreInBatch) refresh();
          return;
        }
        if (typeof dataUrl === "string" && dataUrl.startsWith("data:")) {
          try {
            entry.id = images.Load(dataUrl);
            entry.status = "done";
          } catch (err) {
            entry.status = "failed";
          }
        } else {
          entry.status = "failed";
        }
        entry.settledAt = now();
        if (!moreInBatch) refresh();
      });
    } catch (err) {
      entry.status = "failed";
      entry.settledAt = now();
    }
    return entry;
  }
  function imageState(id) {
    if (!images || id === null || id === undefined || typeof images.State !== "function") {
      return { status: "failed" };
    }
    try {
      return images.State(id) || { status: "loading" };
    } catch (err) {
      return { status: "failed" };
    }
  }

  function isDark() {
    try {
      return theme && typeof theme.IsDark === "function" ? theme.IsDark() === true : true;
    } catch (err) {
      return true;
    }
  }

  // App.ReducedMotion() through deps.reducedMotion (or an optional app service): no indeterminate sweep then.
  function isReducedMotion() {
    if (typeof deps.reducedMotion === "function") {
      try {
        return deps.reducedMotion() === true;
      } catch (err) {
        return false;
      }
    }
    try {
      return Boolean(deps.app && typeof deps.app.ReducedMotion === "function" && deps.app.ReducedMotion() === true);
    } catch (err) {
      return false;
    }
  }

  const svgCache = new Map();
  function svgImage(key, svg) {
    if (!images || typeof images.FromSvg !== "function") {
      return null;
    }
    if (!svgCache.has(key)) {
      let id = null;
      try {
        id = images.FromSvg(svg);
      } catch (err) {
        id = null;
      }
      // The other theme's version of the same picture: the host keeps few live SVGs per plugin.
      const name = key.split(":")[0] + ":";
      for (const [other, old] of Array.from(svgCache)) {
        if (other.startsWith(name)) {
          svgCache.delete(other);
          if (old !== null && old !== undefined && typeof images.Release === "function") {
            images.Release(old);
          }
        }
      }
      svgCache.set(key, id);
    }
    return svgCache.get(key);
  }

  // The light that sweeps across a skeleton: a soft horizontal band, white at the middle.
  function sweepImage() {
    const peak = isDark() ? 0.07 : 0.55;
    return svgImage(
      `sweep:${peak}`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="8" viewBox="0 0 240 8" preserveAspectRatio="none">` +
        `<defs><linearGradient id="s" x1="0" x2="1" y1="0" y2="0">` +
        `<stop offset="0" stop-color="#ffffff" stop-opacity="0"/>` +
        `<stop offset="0.5" stop-color="#ffffff" stop-opacity="${peak}"/>` +
        `<stop offset="1" stop-color="#ffffff" stop-opacity="0"/>` +
        `</linearGradient></defs><rect width="240" height="8" fill="url(#s)"/></svg>`,
    );
  }

  // The slow colored glow behind the sweep: three soft radial blobs (violet, blue, pink) on a transparent square,
  // drawn larger than the card and drifting on two slow sines, so the frame breathes. No filter is used, only
  // radial gradients, which every SVG renderer draws.
  function auroraImage() {
    const dark = isDark();
    const a = dark ? 0.34 : 0.42;
    const blob = (id, color) =>
      `<radialGradient id="${id}"><stop offset="0" stop-color="${color}" stop-opacity="${a}"/>` +
      `<stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`;
    return svgImage(
      `aurora:${a}`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320">` +
        `<defs>${blob("v", "#8b7cf6")}${blob("b", "#4fa3f7")}${blob("p", "#f7a8c4")}</defs>` +
        `<circle cx="100" cy="110" r="130" fill="url(#v)"/>` +
        `<circle cx="225" cy="150" r="120" fill="url(#b)"/>` +
        `<circle cx="150" cy="240" r="115" fill="url(#p)"/></svg>`,
    );
  }

  function aurora(w, h) {
    const id = auroraImage();
    if (id === null || id === undefined) {
      return null;
    }
    const size = Math.round(Math.max(w, h) * 1.7);
    const t = now();
    const dx = Math.sin((t / AURORA_MS) * 2 * Math.PI) * 0.5;
    const dy = Math.cos((t / (AURORA_MS * 1.37)) * 2 * Math.PI) * 0.5;
    const left = Math.round((w - size) / 2 + dx * (size - w) * 0.8);
    const top = Math.round((h - size) / 2 + dy * (size - h) * 0.8);
    return ui.image({ image: id, pin: { left: left, top: top }, w: size, h: size, fit: "fill" });
  }

  function sweep(w, h) {
    const id = sweepImage();
    if (id === null || id === undefined) {
      return null;
    }
    const band = Math.max(80, Math.round(w * 0.6));
    const phase = (now() % SWEEP_MS) / SWEEP_MS;
    const left = Math.round(-band + phase * (w + band));
    return ui.image({ image: id, pin: { left: left, top: 0 }, w: band, h: h, fit: "fill" });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Small parts.

  function stateWord(state) {
    const fallback = {
      watching: "Generating",
      completed: "Ready",
      failed: "Failed",
      timeout: "Timed out",
      error: "No answer",
      unknown: "Not confirmed",
      approval: "Awaiting approval",
      sending: "Sending…",
      cancelled: "Cancelled",
      stopped: "Watching stopped",
    };
    return T("panel.state." + state, {}, fallback[state] || state);
  }

  function providerName(provider) {
    return PROVIDER_NAME[provider] || (typeof deps.providerLabel === "function" ? deps.providerLabel(provider) : provider);
  }

  function pill(fill, children) {
    return ui.row({ h: 22, px: 8, gap: 5, radius: 11, align: "center", fill: fill }, children);
  }

  function statePill(job) {
    const word = ui.text("{1}", { size: 11, weight: "medium", color: "text-base", noWrap: true }, stateWord(job.state));
    if (job.state === "watching" || job.state === "sending") {
      return pill("accent-subtle", [ui.loader({ size: 10 }), word]);
    }
    const tone = {
      completed: ["status-success-bg", "status-success"],
      failed: ["status-danger-bg", "status-danger"],
      approval: ["status-warning-bg", "status-warning"],
      cancelled: ["surface-2", "text-weaker"],
    }[job.state] || ["status-warning-bg", "status-warning"];
    return pill(tone[0], [ui.box({ w: 6, h: 6, radius: 3, fill: tone[1] }), word]);
  }

  function waveform(seed, count, opts) {
    const heights = waveHeights(seed, count);
    const t = opts.animated ? now() / 1000 : 0;
    const bars = heights.map((value, i) => {
      let level = value;
      if (opts.animated) {
        level = 0.2 + 0.8 * value * (0.55 + 0.45 * Math.abs(Math.sin(t * 3.1 + i * 0.55)));
      }
      const h = Math.max(3, Math.round(level * opts.height));
      // While a song is made its waveform fills with the accent color up to the progress.
      const lit = typeof opts.percent === "number" && ((i + 0.5) / heights.length) * 100 <= opts.percent;
      return ui.box({ w: 3, h: h, radius: 1.5, fill: lit ? "accent" : opts.fill });
    });
    return ui.row({ h: opts.height, gap: 2, align: "center", clip: true }, bars);
  }

  function barCount(width) {
    return Math.max(8, Math.min(48, Math.floor(width / 5)));
  }

  function reveal(path) {
    if (system && typeof system.Reveal === "function" && path) {
      try {
        system.Reveal(path);
      } catch (err) {
        // Nothing to show the user beyond the file manager not opening.
      }
    }
  }
  // The host opens files of the workspace and of the plugin's own folder; for any other it answers false and the file
  // manager shows it. A file: link would do nothing: OpenExternal only takes web and mail links.
  function openFile(path) {
    if (!path) {
      return;
    }
    try {
      if (system && typeof system.OpenPath === "function" && system.OpenPath(path) === true) {
        return;
      }
    } catch (err) {
      // Fall back to showing it in the file manager.
    }
    reveal(path);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Media areas.

  function skeletonLabel(kind, job) {
    const fallback = { image: "Creating your image…", video: "Rendering your video…", music: "Composing your song…" };
    const index = job ? phraseIndexOf(Object.assign({}, job, { kind: kind }), now()) : -1;
    if (index >= 0) {
      const pool = PHRASES[kind] || PHRASES.image;
      return T("panel.phrase." + kind + "." + index, {}, pool[index]);
    }
    return T("panel.skeleton." + kind, {}, fallback[kind] || fallback.image);
  }

  const field = revealField.create({ images: images, now: now });

  function progressNow(job) {
    const list = deps.watcher && typeof deps.watcher.list === "function" ? deps.watcher.list() : [];
    return progressInfo(Object.assign({}, job, { kind: kindOf(job) }), now(), list);
  }

  // "42%", or "~42%" while it is an estimate: the reader always knows which one it is.
  function percentText(info) {
    return (info.measured ? "" : "~") + info.percent + "%";
  }

  // The elapsed time, plus what is left when the job's usual time is all there is to go by.
  function timeLine(job, info) {
    const elapsed = formatDuration(now() - job.createdAt);
    if (info.leftS === null) {
      return elapsed;
    }
    if (info.leftS < 1) {
      return elapsed + " · " + T("panel.progress.longer", {}, "longer than usual");
    }
    const left = formatDuration(info.leftS * 1000);
    return elapsed + " · " + T("panel.progress.left", { time: left }, `about ${left} left`);
  }

  // The cells of a running job as layers for its box: the resting grid, the lit cells, and the next ones breathing.
  function revealLayers(job, w, h, info, pitch, clear) {
    const ids = field.draw(jobKey(job), { seed: job.jobId || "", w: w, h: h, pitch: pitch, percent: info.percent, clear: clear, dark: isDark() });
    if (!ids) {
      return [];
    }
    const layer = (id, opacity) => ui.image({ image: id, pin: { left: 0, top: 0 }, w: w, h: h, fit: "fill", opacity: opacity });
    const breath = isReducedMotion() ? 0.35 : 0.12 + 0.7 * Math.pow(Math.sin((now() / BREATH_MS) * Math.PI), 2);
    const layers = [];
    if (ids.base !== null) {
      layers.push(layer(ids.base, 1));
    }
    if (ids.lit !== null) {
      layers.push(layer(ids.lit, 1), layer(ids.next, breath));
    }
    layers.push(...ids.warm.map((id) => layer(id, 0.01)));
    return layers;
  }

  function percentLabel(info, size) {
    return ui.text("{1}", { size: size, weight: "semibold", color: "text-strong", tabular: true, noWrap: true }, percentText(info));
  }

  // The media's height for a width: the job's own aspect, capped so one tall image cannot fill the panel.
  function mediaHeight(aspect, w, fallback, maxH) {
    const h = Math.round(w * clampAspect(aspect, fallback));
    return Math.max(48, Math.min(h, Math.round(maxH || CARD_MEDIA_MAX_H)));
  }

  function visualSkeleton(job, kind, w, maxH) {
    const h = mediaHeight(job.aspect, w, kind === "video" ? 9 / 16 : 1, maxH);
    const children = [];
    const glow = aurora(w, h);
    if (glow) {
      children.push(glow);
    }
    const light = sweep(w, h);
    if (light) {
      children.push(light);
    }
    const info = progressNow(job);
    children.push(...revealLayers(job, w, h, info, 11, { rx: Math.min(130, w * 0.36), ry: Math.min(56, h * 0.42) }));
    children.push(
      ui.col({ pin: { left: 0, top: 0 }, w: w, h: h, center: true, gap: 6 }, [
        percentLabel(info, 34),
        ui.shimmer(skeletonLabel(kind, job), { size: 13, color: "text-weak" }),
        ui.text("{1}", { size: 11, color: "text-weak", tabular: true }, timeLine(job, info)),
      ]),
    );
    return ui.box({ w: w, h: h, radius: 12, fill: "surface-2", clip: true }, children);
  }

  // Everything the request sends besides the text: links and files the provider will read. A local file is uploaded, so
  // the card names it in full, whatever option it travels in.
  function referencesOf(job) {
    const out = [];
    const visit = (value) => {
      if (typeof value === "string") {
        const text = value.trim();
        if (/^https?:\/\//i.test(text) || /^data:/i.test(text)) {
          out.push({ text: text.startsWith("data:") ? text.slice(0, 40) + "…" : text, local: false });
        } else if (isLocalPath(text)) {
          out.push({ text: text, local: true });
        }
      } else if (value && typeof value === "object") {
        Object.keys(value).forEach((key) => visit(value[key]));
      }
    };
    visit(job.request && job.request.options);
    return out;
  }

  function isLocalPath(text) {
    if (typeof deps.isLocalFile === "function" && deps.isLocalFile(text)) {
      return true;
    }
    return text !== "" && !/[\r\n]/.test(text) && /^([A-Za-z]:[\\/]|\\\\|file:|~[\\/])/i.test(text);
  }

  function referenceRows(job) {
    const refs = referencesOf(job);
    if (refs.length === 0) {
      return [];
    }
    const rows = [
      ui.text("{1}", { size: 11, weight: "medium", color: "text-weak" }, T("panel.approval.references", { count: refs.length }, `References sent (${refs.length})`)),
    ];
    if (refs.some((ref) => ref.local)) {
      const provider = providerName(job.provider);
      rows.push(
        ui.text(
          "{1}",
          { size: 11, weight: "medium", color: "status-warning", wrap: true, w: "full" },
          T("panel.approval.localFiles", { provider: provider }, `Files from this computer will be uploaded to ${provider}:`),
        ),
      );
    }
    refs
      .slice()
      .sort((a, b) => Number(b.local) - Number(a.local))
      .forEach((ref) =>
        rows.push(
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.icon(ref.local ? "outline-hexagonal-warning" : "outline-photo", { size: 12, color: ref.local ? "status-warning" : "icon-weak" }),
            ui.box({ grow: 1, shrink: true, minW: 0, clip: true, help: ref.text }, [
              ui.text(
                "{1}",
                ref.local ? { size: 11, color: "text-base", wrap: true, w: "full" } : { size: 11, color: "text-weaker", truncate: true, w: "full" },
                ref.text,
              ),
            ]),
          ]),
        ),
      );
    return [ui.col({ w: "full", gap: 3 }, rows)];
  }

  // The relevant draft options as one line ("size 1024x1024 · version v6"), or "" when the draft carries none.
  function approvalOptionsLine(job) {
    const options =
      job.request && job.request.options && typeof job.request.options === "object" && !Array.isArray(job.request.options)
        ? job.request.options
        : {};
    const parts = [];
    for (const key of APPROVAL_OPTION_KEYS) {
      const value = options[key];
      if (value !== undefined && value !== null && value !== "") {
        parts.push(key + " " + String(value));
      }
    }
    return parts.join(" · ");
  }

  // Approval metadata: the preset when the draft carries one, an honest cost line (deps.estimateCost or the
  // job's own estimate when known, "unknown" otherwise: lib/catalog.js has no deterministic pre-job price),
  // and a balance notice only when deps provides one.
  function presetIdOf(job) {
    const sources = [
      job && job.preset,
      job && job.request && job.request.preset,
      job && job.request && job.request.options && job.request.options.preset,
    ];
    for (const value of sources) {
      if (typeof value === "string" && value.trim() !== "") {
        return value.trim();
      }
    }
    return "";
  }

  function approvalPresetLine(job) {
    const id = presetIdOf(job);
    if (!id) {
      return "";
    }
    const word = T("preset." + id, {}, id);
    return T("panel.approval.preset", { preset: word }, "Preset " + word);
  }

  function moneyText(amount, currency) {
    const cur = typeof currency === "string" && currency !== "" ? currency : "USD";
    return cur === "USD" ? "$" + (amount < 0.1 ? amount.toFixed(3) : amount.toFixed(2)) : cur + " " + amount.toFixed(2);
  }

  function estimatedCostOf(job) {
    const fromValue = (value) => {
      if (typeof value === "string" && value.trim() !== "") {
        return value;
      }
      if (value && typeof value === "object" && value.known !== false) {
        const amount =
          typeof value.amountUsd === "number" ? value.amountUsd : typeof value.amount === "number" ? value.amount : typeof value.cost === "number" ? value.cost : null;
        if (amount !== null && Number.isFinite(amount)) {
          return moneyText(amount, value.currency);
        }
      }
      return "";
    };
    if (typeof deps.estimateCost === "function") {
      try {
        const got = fromValue(deps.estimateCost(job));
        if (got) {
          return got;
        }
      } catch (err) {
        // Fall through to the job's own estimate fields.
      }
    }
    if (job && typeof job.estimatedCostUsd === "number" && Number.isFinite(job.estimatedCostUsd)) {
      return moneyText(job.estimatedCostUsd, "USD");
    }
    return fromValue(job && job.estimatedCost);
  }

  function approvalCostLine(job) {
    const est = estimatedCostOf(job);
    if (est) {
      return T("panel.approval.cost", { cost: est }, "Estimated cost " + est);
    }
    return T("panel.approval.costUnknown", {}, "Estimated cost unknown");
  }

  function balanceNoticeOf(job) {
    for (const make of [deps.balanceNotice, deps.balanceWarning]) {
      if (typeof make !== "function") {
        continue;
      }
      let value = null;
      try {
        value = make(job);
      } catch (err) {
        continue;
      }
      if (typeof value === "string" && value.trim() !== "") {
        return value;
      }
      if (value === true) {
        return T("panel.approval.lowBalance", {}, "Low balance for this provider");
      }
    }
    if (job && typeof job.balanceNotice === "string" && job.balanceNotice.trim() !== "") {
      return job.balanceNotice;
    }
    return "";
  }

  // An approval draft's still picture: the job's shape and its kind's icon, with no animation at all.
  function staticTile(job, kind, w, maxH) {
    const h = mediaHeight(job.aspect, w, kind === "video" ? 9 / 16 : 1, maxH);
    return ui.box({ w: w, h: h, radius: 12, fill: "surface-2", center: true, clip: true }, [
      ui.icon(KIND_ICON[kind], { size: 28, color: "icon-weak" }),
    ]);
  }


  function trackRow(w, opts) {
    const waveW = Math.max(40, w - 36 - 12 - 24 - (opts.trailing ? 34 : 0));
    const lines = [];
    if (opts.title) {
      lines.push(
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.text("{1}", { size: 12, weight: "semibold", color: "text-strong", noWrap: true }, opts.title),
          ui.box({ grow: 1, shrink: true, minW: 0, clip: true }, [
            ui.text("{1}", { size: 11, color: "text-weaker", truncate: true }, opts.subtitle || ""),
          ]),
          opts.time ? ui.text("{1}", { size: 11, color: "text-weak", tabular: true, noWrap: true }, opts.time) : null,
        ].filter(Boolean)),
      );
    } else {
      lines.push(ui.box({ w: Math.round(waveW * 0.45), h: 8, radius: 4, fill: "surface-3" }));
    }
    lines.push(waveform(opts.seed, barCount(waveW), { height: 18, fill: opts.waveFill, animated: opts.animated, percent: opts.percent }));
    const tile = ui.box(
      clean({
        w: 36,
        h: 36,
        radius: 10,
        center: true,
        fill: opts.tileFill,
        hover: opts.onPlay ? "accent-hover" : undefined,
        role: opts.onPlay ? "button" : undefined,
        label: opts.playLabel,
        help: opts.playLabel,
        onPress: opts.onPlay,
      }),
      [
        opts.onPlay
          ? ui.icon(opts.playing ? "pause" : "play", { size: 16, color: "icon-on-accent" })
          : ui.icon("outline-audio", { size: 18, color: "icon-weak" }),
      ],
    );
    const cells = [tile, ui.col({ grow: 1, shrink: true, minW: 0, gap: 6 }, lines)];
    if (opts.trailing) {
      cells.push(opts.trailing);
    }
    const children = [];
    if (opts.animated) {
      const light = sweep(w, 56);
      if (light) {
        children.push(light);
      }
    }
    children.push(ui.row({ w: "full", h: 56, px: 10, gap: 12, align: "center" }, cells));
    return ui.box(clean({ w: w, h: 56, radius: 12, fill: "surface-2", clip: true, hover: opts.onPlay ? "surface-hover" : undefined }), children);
  }

  function musicSkeleton(job, w) {
    const info = progressNow(job);
    return ui.col({ w: w, gap: 8 }, [
      ui.row({ w: "full", h: 30, gap: 10, align: "center", px: 2 }, [
        percentLabel(info, 18),
        ui.box({ grow: 1, shrink: true, minW: 0, clip: true }, [ui.shimmer(skeletonLabel("music", job), { size: 13, color: "text-weak" })]),
        ui.text("{1}", { size: 11, color: "text-weaker", tabular: true, noWrap: true }, timeLine(job, info)),
      ]),
      trackRow(w, { seed: job.jobId + ":1", animated: true, percent: info.percent, waveFill: "surface-4", tileFill: "surface-3" }),
      trackRow(w, { seed: job.jobId + ":2", animated: true, percent: info.percent, waveFill: "surface-4", tileFill: "surface-3" }),
    ]);
  }

  function audioState(path) {
    return path && typeof deps.audioState === "function" ? deps.audioState(path) : { status: "idle", time: 0, duration: 0 };
  }

  function playLabelOf(sound) {
    return sound.status === "playing" ? T("panel.action.pause", {}, "Pause") : T("panel.action.play", {}, "Play");
  }

  function clockText(seconds) {
    const total = Math.max(0, Math.floor(seconds));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  // The song of this job that is sounding or paused, for the job's version: its state and its place, in half seconds.
  function audioKey(job) {
    const path = typeof deps.audioActive === "function" ? deps.audioActive() : "";
    if (!path || !((job.files || []).includes(path) || (job.artifacts || []).includes(path))) {
      return "";
    }
    const sound = audioState(path);
    return [path, sound.status, Math.floor(sound.time * 2), sound.duration].join(",");
  }

  function musicDone(job, w) {
    const local = (job.files || []).filter((f) => AUDIO_EXT.test(baseName(f)));
    const tracks = local.length > 0 ? local : (job.artifacts || []).filter((f) => AUDIO_EXT.test(baseName(f)));
    if (tracks.length === 0) {
      return missingTile(job, w);
    }
    return ui.col(
      { w: w, gap: 8 },
      tracks.map((path, i) => {
        const isLocal = local.length > 0;
        const title = T("panel.track", { n: i + 1 }, `Track ${i + 1}`);
        const sound = audioState(path);
        const started = sound.status !== "idle" && sound.duration > 0;
        return trackRow(w, {
          seed: baseName(path),
          title: title,
          subtitle: baseName(path),
          animated: false,
          // The played part stays lit while the song sounds or waits.
          waveFill: started ? "surface-4" : "accent",
          percent: started ? (sound.time / sound.duration) * 100 : undefined,
          time: started ? `${clockText(sound.time)} / ${clockText(sound.duration)}` : "",
          tileFill: "accent",
          playing: sound.status === "playing",
          playLabel: playLabelOf(sound),
          onPlay: () => {
            if (typeof deps.playAudio === "function" && deps.playAudio(path) === true) {
              return;
            }
            if (isLocal) {
              openFile(path);
            } else if (system && system.OpenExternal) {
              system.OpenExternal(path);
            }
          },
          trailing: isLocal
            ? ui.iconButton({
                icon: "folder",
                variant: "ghost",
                size: "small",
                label: T("panel.action.reveal", {}, "Show in folder"),
                help: T("panel.action.reveal", {}, "Show in folder"),
                onPress: () => reveal(path),
              })
            : undefined,
        });
      }),
    );
  }

  // A gallery cell's height: the job's aspect over the cell width, never squashed under three quarters of the
  // cell by the media cap (which is what would crush a wide chat grid), and never past that cap when it allows.
  function galleryCellHeight(job, cell, maxH) {
    const floor = Math.round(cell * 0.75);
    const wanted = Math.round(cell * clampAspect(job.aspect, 1));
    const cap = Math.max(floor, Math.round(maxH || CARD_MEDIA_MAX_H));
    return Math.min(cap, Math.max(floor, wanted));
  }

  // One gallery cell by its own state: still being read keeps a sweeping surface-2 block, a readable file is the
  // image itself, and one that cannot be shown says so with a small warning icon instead of vanishing.
  function imageCell(got, cell, cellH, label) {
    if (got && got.id) {
      return ui.image({ image: got.id, w: cell, h: cellH, fit: "cover", radius: 10, placeholder: "surface-2", preview: true, label: label });
    }
    if (got && got.pending) {
      const light = sweep(cell, cellH);
      return ui.box({ w: cell, h: cellH, radius: 10, fill: "surface-2", clip: true }, light ? [light] : []);
    }
    return ui.box({ w: cell, h: cellH, radius: 10, fill: "surface-2", center: true, clip: true }, [
      ui.icon("outline-hexagonal-warning", { size: 18, color: "status-warning" }),
    ]);
  }

  function imageDone(job, w, maxH) {
    const local = (job.files || []).filter((f) => IMAGE_EXT.test(baseName(f)));
    if (local.length === 0) {
      return missingTile(job, w, false);
    }
    const label = job.prompt || job.model || T("panel.title", {}, "Nyx Media");
    if (local.length === 1) {
      // One file is drawn as it always was: a large image, the sweeping block while it is read, or the unreadable note.
      const got = imageFor(local[0]);
      if (got && got.pending) {
        const h = mediaHeight(job.aspect, w, 1, maxH);
        const light = sweep(w, h);
        return ui.box({ w: w, h: h, radius: 12, fill: "surface-2", clip: true }, light ? [light] : []);
      }
      if (!got) {
        return missingTile(job, w, true);
      }
      const ratio =
        got.state.status === "loaded" && got.state.width > 0 ? got.state.height / got.state.width : job.aspect || 1;
      const h = mediaHeight(ratio, w, 1, maxH);
      return ui.box({ w: w, h: h, radius: 12, clip: true, fill: "surface-2" }, [
        ui.image({ image: got.id, w: w, h: h, fit: "cover", radius: 12, placeholder: "surface-2", preview: true, label: label }),
      ]);
    }
    // Several files (a provider may return a contact sheet's worth): a 2-column grid, one cell per file in the
    // job's own order, the first four of them, and a "+N" line for however many more there are. A cell still
    // being read is drawn as such instead of being hidden until every file lands.
    const cell = Math.floor((w - 8) / 2);
    const cellH = galleryCellHeight(job, cell, maxH);
    const paths = local.slice(0, 4);
    const cells = paths.map((path) => imageCell(imageFor(path), cell, cellH, label));
    const rows = [];
    for (let i = 0; i < cells.length; i += 2) {
      rows.push(ui.row({ w: w, gap: 8 }, cells.slice(i, i + 2)));
    }
    if (local.length > paths.length) {
      rows.push(ui.text("{1}", { size: 11, color: "text-weaker", noWrap: true }, "+" + (local.length - paths.length)));
    }
    return ui.col({ w: w, gap: 8 }, rows);
  }

  function videoSourceFor(job, path) {
    if (path && typeof deps.workspaceRelative === "function") {
      try {
        const rel = deps.workspaceRelative(path);
        if (typeof rel === "string" && rel !== "") {
          return rel;
        }
      } catch (err) {
        // Fall through to artifact URL.
      }
    }
    const arts = Array.isArray(job && job.artifacts) ? job.artifacts : [];
    for (const u of arts) {
      if (isPublicHttpsUrl(u)) {
        return u;
      }
    }
    return "";
  }

  function videoDone(job, w, maxH) {
    const local = (job.files || []).filter((f) => VIDEO_EXT.test(baseName(f)));
    const remote = (job.artifacts || []).filter((u) => isPublicHttpsUrl(u));
    if (local.length === 0 && remote.length === 0) {
      return missingTile(job, w);
    }
    const h = mediaHeight(job.aspect, w, 9 / 16, maxH);
    const path = local[0] || "";
    const src = videoSourceFor(job, path);
    const failed =
      src !== "" && images && typeof images.VideoFailed === "function" ? images.VideoFailed(src) === true : false;
    if (typeof ui.video === "function" && src !== "" && !failed) {
      return ui.box({ w: w, h: h, radius: 12, fill: "surface-2", clip: true }, [
        ui.video({ src: src, w: w, h: h, fit: "contain", radius: 12, controls: true, playing: false, muted: false }),
      ]);
    }
    const target = path || remote[0];
    return ui.box(
      {
        w: w,
        h: h,
        radius: 12,
        fill: "surface-2",
        hover: "surface-hover",
        clip: true,
        center: true,
        role: "button",
        label: T("panel.action.play", {}, "Play"),
        help: baseName(target),
        onPress: () => (path ? openFile(path) : system && system.OpenExternal && system.OpenExternal(target)),
      },
      [
        ui.col({ center: true, gap: 8 }, [
          ui.box({ w: 52, h: 52, radius: 26, fill: "accent", center: true, shadow: "raised" }, [
            ui.icon("outline-video", { size: 22, color: "icon-on-accent" }),
          ]),
          ui.text("{1}", { size: 11, color: "text-weak", truncate: true, maxW: w - 24 }, baseName(target)),
        ]),
      ],
    );
  }

  function missingTile(job, w, savedButUnreadable) {
    let text;
    if (savedButUnreadable) {
      text = T("panel.unreadable", {}, "Saved, but it cannot be previewed here. Open it from the folder.");
    } else if (job.downloadError) {
      text = T("panel.noFile", { error: job.downloadError }, `Not saved: ${job.downloadError}`);
    } else {
      text = T("panel.linksOnly", {}, "Finished, but no file was saved. The links are in nyx_media_pending.");
    }
    return ui.row({ w: w, pad: 12, gap: 10, radius: 12, fill: "surface-2", align: "center" }, [
      ui.icon(KIND_ICON[kindOf(job)], { size: 20, color: "icon-weak" }),
      ui.box({ grow: 1, shrink: true, minW: 0 }, [ui.text("{1}", { size: 12, color: "text-weak", wrap: true, w: "full" }, text)]),
    ]);
  }

  function problemTile(job, w) {
    const danger = job.state === "failed";
    return ui.row({ w: w, pad: 12, gap: 10, radius: 12, fill: danger ? "status-danger-bg" : "status-warning-bg" }, [
      ui.icon("outline-hexagonal-warning", { size: 20, color: danger ? "status-danger" : "status-warning" }),
      ui.col({ grow: 1, shrink: true, minW: 0, gap: 3 }, [
        ui.text("{1}", { size: 12, weight: "semibold", color: danger ? "status-danger-strong" : "text-strong" }, stateWord(job.state)),
        ui.text("{1}", { size: 12, color: "text-base", wrap: true, w: "full" }, job.error || ""),
      ]),
    ]);
  }

  function media(job, w, maxH) {
    const kind = kindOf(job);
    if (job.state === "watching" || job.state === "sending") {
      return kind === "music" ? musicSkeleton(job, w) : visualSkeleton(job, kind, w, maxH);
    }
    if (job.state === "approval" || job.state === "cancelled") {
      // Nothing is being made yet (or ever will be): a still picture, never the animated skeleton.
      return staticTile(job, kind, w, maxH);
    }
    if (job.state !== "completed") {
      return problemTile(job, w);
    }
    if (kind === "music") {
      return musicDone(job, w);
    }
    if (kind === "video") {
      return videoDone(job, w, maxH);
    }
    return imageDone(job, w, maxH);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The card.

  function jobKey(job) {
    return job.provider + ":" + job.jobId;
  }

  function deletePaths(job) {
    return (job.files || []).filter((path) => typeof path === "string" && path !== "");
  }

  function askDelete(job) {
    pendingDelete.set(jobKey(job), true);
    refresh();
  }

  function cancelDelete(job) {
    pendingDelete.delete(jobKey(job));
    refresh();
  }

  // Confirmed: deps.deleteFiles moves the files to the Recycle Bin, and the card leaves the list once it reports ok.
  // A refused or failed deletion keeps the card, so files that are still there are never shown as gone.
  function doDelete(job) {
    const key = jobKey(job);
    const paths = deletePaths(job);
    pendingDelete.delete(key);
    let answered = false;
    const done = (ok) => {
      if (answered) {
        return;
      }
      answered = true;
      if (ok === true && deps.watcher && typeof deps.watcher.remove === "function") {
        try {
          deps.watcher.remove(job.provider, job.jobId);
        } catch (err) {
          // The card stays: the deletion was not confirmed as done.
        }
      }
      refresh();
    };
    if (paths.length === 0 || typeof deps.deleteFiles !== "function") {
      done(false);
      return;
    }
    try {
      deps.deleteFiles(paths, done);
    } catch (err) {
      done(false);
    }
  }

  function deleteRow(job) {
    const count = deletePaths(job).length;
    return ui.row({ w: "full", pad: 8, gap: 8, radius: 10, align: "center", fill: "status-danger-bg" }, [
      ui.icon("outline-trash", { size: 14, color: "status-danger" }),
      ui.box({ grow: 1, shrink: true, minW: 0 }, [
        ui.text(
          "{1}",
          { size: 12, color: "text-base", wrap: true, w: "full" },
          T("panel.delete.confirm", { count: count }, `Move ${count} file(s) to the Recycle Bin?`),
        ),
      ]),
      ui.button({
        text: T("panel.delete.yes", {}, "Move to Recycle Bin"),
        variant: "danger",
        size: "small",
        onPress: () => doDelete(job),
      }),
      ui.button({
        text: T("panel.delete.cancel", {}, "Cancel"),
        variant: "ghost",
        size: "small",
        onPress: () => cancelDelete(job),
      }),
    ]);
  }

  function actions(job, opts) {
    const options = opts || {};
    const out = [];
    const firstFile = Array.isArray(job.files) && job.files.length > 0 ? job.files[0] : "";
    // Finished jobs can be marked as favorites (the host theme has no star icon, so the pressed
    // circled-check is the toggle; its label carries the meaning). Completed images can also be
    // selected; in the grid the tile's own check box is that toggle, so the compact row omits it.
    const finished = job.state !== "watching" && job.state !== "approval" && job.state !== "sending";
    if (finished) {
      const fav = isFavoriteJob(job);
      const favWord = fav ? T("panel.action.unfavorite", {}, "Remove from favorites") : T("panel.action.favorite", {}, "Mark as favorite");
      out.push(
        ui.iconButton(
          clean({
            icon: "circle-check",
            variant: "ghost",
            size: "small",
            pressed: fav,
            disabled: !favoriteCallback(),
            label: favWord,
            help: favWord,
            onPress: () => toggleFavoriteJob(job),
          }),
        ),
      );
    }
    if (!options.compact && job.state === "completed" && kindOf(job) === "image") {
      if (isSelectableImage(job)) {
        const sel = isSelectedJob(job);
        const selWord = sel ? T("panel.action.deselect", {}, "Deselect image") : T("panel.action.select", {}, "Select image");
        out.push(
          ui.iconButton({
            icon: "check",
            variant: "ghost",
            size: "small",
            pressed: sel,
            label: selWord,
            help: selWord,
            onPress: () => toggleSelection(job),
          }),
        );
      } else {
        // A completed image without a public URL stays explained instead of selectable: providers only
        // accept public HTTPS references, so there is nothing honest to send for this one.
        const word = T("panel.selection.noPublicUrl", {}, "No public image URL; this image cannot be used as a reference");
        out.push(
          ui.iconButton(
            clean({
              icon: "check",
              variant: "ghost",
              size: "small",
              disabled: true,
              label: word,
              help: word,
              onPress: () => {},
            }),
          ),
        );
      }
    }
    if (options.detail) {
      const detailWord = T("panel.action.detail", {}, "Details");
      out.push(
        ui.iconButton({
          icon: "outline-expand",
          variant: "ghost",
          size: "small",
          label: detailWord,
          help: detailWord,
          onPress: () => openDetail(job),
        }),
      );
    }
    if (job.state === "watching") {
      const word = T("panel.action.stopWatching", {}, "Stop watching");
      out.push(
        ui.iconButton(
          clean({
            icon: "stop",
            variant: "ghost",
            size: "small",
            disabled: !jobCallback("stopWatching"),
            label: word,
            help: word,
            onPress: () => callJobCallback("stopWatching", job),
          }),
        ),
      );
    }
    if (canRetryJob(job)) {
      const word = T("panel.action.retry", {}, "Retry generation");
      out.push(
        ui.iconButton(
          clean({
            icon: "refresh",
            variant: "ghost",
            size: "small",
            disabled: !jobCallback("retry"),
            label: word,
            help: word,
            onPress: () => callJobCallback("retry", job),
          }),
        ),
      );
    }
    if (canRecheckJob(job)) {
      const word = T("panel.action.recheck", {}, "Check again");
      out.push(
        ui.iconButton(
          clean({
            icon: "magnifying-glass",
            variant: "ghost",
            size: "small",
            disabled: !jobCallback("recheck"),
            label: word,
            help: word,
            onPress: () => callJobCallback("recheck", job),
          }),
        ),
      );
    }
    if (canSaveAgainJob(job)) {
      out.push(saveAgainButton(job));
    }
    if (firstFile || job.folder) {
      out.push(
        ui.iconButton({
          icon: "folder",
          variant: "ghost",
          size: "small",
          label: T("panel.action.reveal", {}, "Show in folder"),
          help: T("panel.action.reveal", {}, "Show in folder"),
          onPress: () => reveal(firstFile || job.folder),
        }),
      );
    }
    out.push(
      ui.iconButton({
        icon: "outline-copy",
        variant: "ghost",
        size: "small",
        label: T("panel.action.copyId", {}, "Copy job id"),
        help: T("panel.action.copyId", {}, "Copy job id"),
        onPress: () => {
          if (system && typeof system.CopyText === "function") {
            system.CopyText(job.jobId);
          }
          if (deps.toast && typeof deps.toast.Success === "function") {
            deps.toast.Success(T("panel.copied", {}, "Job id copied"), job.jobId);
          }
        },
      }),
    );
    // A job still being made, awaiting its approval click or sending its POST cannot be struck off the list yet;
    // a cancelled draft can, and that action is how it leaves.
    const inProgress = job.state === "watching" || job.state === "approval" || job.state === "sending";
    if (!inProgress && deps.watcher && typeof deps.watcher.remove === "function") {
      out.push(
        ui.iconButton({
          icon: "outline-xmark",
          variant: "ghost",
          size: "small",
          label: T("panel.action.dismiss", {}, "Remove from the list"),
          help: T("panel.action.dismiss", {}, "Remove from the list"),
          onPress: () => deps.watcher.remove(job.provider, job.jobId),
        }),
      );
    }
    // Files that are saved can be deleted, and a delete asks inside the card first.
    if (!inProgress && deletePaths(job).length > 0) {
      out.push(
        ui.iconButton({
          icon: "outline-trash",
          variant: "ghost",
          size: "small",
          label: T("panel.action.delete", {}, "Delete files"),
          help: T("panel.action.delete", {}, "Delete files"),
          onPress: () => askDelete(job),
        }),
      );
    }
    return ui.row({ gap: 2, align: "center", revealOnHover: true }, out);
  }

  // The discreet mark of a selected image over its thumbnail: an accent chip with the host's check.
  function selectionBadge(pin, size) {
    return ui.box({ pin: pin, w: size, h: size, radius: Math.round(size * 0.36), fill: "accent", center: true }, [
      ui.icon("check", { size: Math.max(10, Math.round(size * 0.55)), color: "icon-on-accent" }),
    ]);
  }

  function cardMedia(job, inner, maxMediaH) {
    const node = media(job, inner, maxMediaH);
    if (!isSelectedJob(job)) {
      return node;
    }
    return ui.box({ w: inner, radius: 12, clip: true }, [node, selectionBadge({ right: 8, bottom: 8 }, 22)]);
  }

  // A finished job whose files did not all land: what is being done about it, or what the user can do.
  function unsavedLine(job) {
    if (job.saveState === "retrying" || job.saveState === "saving") {
      return T("panel.save.retrying", {}, "Some files are not saved yet. Trying again in the background, at no cost.");
    }
    if (canSaveAgainJob(job)) {
      return T("panel.save.failed", { error: job.downloadError }, `Some files could not be saved: ${job.downloadError}. Press Save again; it costs nothing.`);
    }
    return T("panel.noFile", { error: job.downloadError }, `Not saved: ${job.downloadError}`);
  }

  function saveAgainButton(job) {
    const word = T("panel.action.saveAgain", {}, "Save again");
    return ui.iconButton({
      icon: "arrow-down-to-line",
      variant: "ghost",
      size: "small",
      label: word,
      help: word,
      onPress: () => callJobCallback("saveAgain", job),
    });
  }

  function card(job, cardW, maxMediaH, inPanel) {
    const inner = cardW - CARD_PAD * 2;
    const kind = kindOf(job);
    const kindWord = T("panel.kind." + kind, {}, { image: "Image", video: "Video", music: "Song" }[kind]);
    const title = job.model || kindWord;
    const end = job.state === "watching" ? now() : Number(job.finishedAt) || now();
    const metaParts = [providerName(job.provider)];
    // A job watched only after it had finished has no real run time: a second or two is not worth showing.
    const ran = end - job.createdAt;
    if (job.state === "watching" || ran >= 3000) {
      metaParts.push(formatDuration(ran));
    }
    const meta = metaParts.join(" · ");
    const cost = costOf(job);
    const info = [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.box({ w: 24, h: 24, radius: 7, fill: "surface-2", center: true }, [
          ui.icon(KIND_ICON[kind], { size: 14, color: "icon-base" }),
        ]),
        ui.box({ grow: 1, shrink: true, minW: 0, clip: true, help: job.jobId }, [
          ui.text("{1}", { size: 13, weight: "semibold", color: "text-strong", truncate: true }, title),
        ]),
        statePill(job),
      ]),
    ];
    if (job.prompt) {
      info.push(
        ui.box({ w: "full", maxH: PROMPT_LINES * PROMPT_LINE_H, clip: true }, [
          ui.text("{1}", { size: 12, lineHeight: PROMPT_LINE_H, color: "text-weak", wrap: true, w: "full" }, job.prompt),
        ]),
      );
    }
    if (job.state === "approval") {
      const optionsLine = approvalOptionsLine(job);
      if (optionsLine) {
        info.push(ui.text("{1}", { size: 11, color: "text-weaker", wrap: true, w: "full", tabular: true }, optionsLine));
      }
      info.push(...referenceRows(job));
      const presetLine = approvalPresetLine(job);
      if (presetLine) {
        info.push(ui.text("{1}", { size: 11, color: "text-weaker", wrap: true, w: "full" }, presetLine));
      }
      info.push(
        ui.text("{1}", { size: 11, color: "text-weaker", wrap: true, w: "full", tabular: true }, approvalCostLine(job)),
      );
      const balanceNotice = balanceNoticeOf(job);
      if (balanceNotice) {
        info.push(
          ui.text("{1}", { size: 11, weight: "medium", color: "status-warning", wrap: true, w: "full" }, balanceNotice),
        );
      }
      info.push(
        ui.text(
          "{1}",
          { size: 12, color: "text-weak", wrap: true, w: "full" },
          T("panel.approval.note", {}, "Nothing is charged until you press Generate."),
        ),
      );
      info.push(
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.spacer(),
          ui.button({
            text: T("panel.approval.cancel", {}, "Cancel"),
            variant: "ghost",
            size: "small",
            onPress: () => {
              if (typeof deps.cancel === "function") {
                deps.cancel(job);
              }
            },
          }),
          ui.button({
            text: T("panel.approval.generate", {}, "Generate"),
            variant: "primary",
            size: "small",
            onPress: () => {
              if (typeof deps.approve === "function") {
                deps.approve(job);
              }
            },
          }),
        ]),
      );
    }
    if (job.state === "cancelled") {
      info.push(
        ui.text(
          "{1}",
          { size: 12, color: "text-weak", wrap: true, w: "full" },
          T("panel.cancelled.note", {}, "Cancelled. Nothing was charged."),
        ),
      );
    }
    if (job.state === "stopped") {
      info.push(
        ui.text(
          "{1}",
          { size: 11, color: "text-weaker", wrap: true, w: "full" },
          T(
            "panel.stopped.note",
            {},
            "Watching stopped here only. The provider job was not cancelled and may still finish or be charged; check it again, or retry as a new draft.",
          ),
        ),
      );
    } else if (job.state === "unknown") {
      info.push(
        ui.text(
          "{1}",
          { size: 11, color: "text-weaker", wrap: true, w: "full" },
          T(
            "panel.unknown.note",
            {},
            "The provider may have made and charged this. Check its dashboard or your balance before you retry; nothing is sent again by itself.",
          ),
        ),
      );
    } else if (job.state === "completed" && job.downloadError) {
      info.push(ui.text("{1}", { size: 11, color: "status-warning", wrap: true, w: "full" }, unsavedLine(job)));
    } else if (canRetryJob(job)) {
      info.push(
        ui.text(
          "{1}",
          { size: 11, color: "text-weaker", wrap: true, w: "full" },
          T("panel.retry.note", {}, "Retry creates a new draft. Nothing is charged until you press Generate."),
        ),
      );
    }
    if (pendingDelete.has(jobKey(job))) {
      info.push(deleteRow(job));
    }
    const foot = [ui.text("{1}", { size: 11, color: "text-weaker", noWrap: true, tabular: true }, meta)];
    if (cost) {
      foot.push(
        ui.row({ h: 20, px: 7, radius: 10, align: "center", fill: "surface-2", help: T("panel.cost", {}, "Cost reported by the provider") }, [
          ui.text("{1}", { size: 11, weight: "medium", color: "text-base", noWrap: true, tabular: true }, cost),
        ]),
      );
    }
    foot.push(ui.spacer());
    foot.push(actions(job, { detail: inPanel === true }));
    info.push(ui.row({ w: "full", h: 24, gap: 8, align: "center" }, foot));
    return ui.col(
      {
        key: "job:" + job.provider + ":" + job.jobId,
        w: cardW,
        pad: CARD_PAD,
        gap: 8,
        radius: 14,
        fill: "surface-1",
        border: job.state === "watching" || job.state === "approval" || job.state === "sending" ? "border-base" : "border-weak",
        shadow: "raised",
        hoverGroup: true,
        clip: true,
      },
      [cardMedia(job, inner, maxMediaH), ui.col({ w: "full", gap: 5, px: 2 }, info)],
    );
  }

  // This session has no job yet, but the store has jobs from other sessions (or ones older than sessionId): an
  // invitation to show them, instead of the filter's "no match" line, which would read as a bug here.
  function sessionEmpty(count) {
    return ui.col({ w: "full", grow: 1, center: true, gap: 10, px: 28, py: 40 }, [
      ui.box({ w: 56, h: 56, radius: 18, fill: "surface-2", center: true }, [
        ui.icon("outline-photo", { size: 26, color: "icon-weak" }),
      ]),
      ui.text(
        "{1}",
        { size: 14, weight: "semibold", color: "text-strong", textAlign: "center", w: "full", wrap: true },
        T("panel.empty.session.title", {}, "Nothing from this session yet"),
      ),
      ui.text(
        "{1}",
        { size: 12, color: "text-weak", wrap: true, textAlign: "center", w: "full" },
        T("panel.empty.session.body", { count: count }, `${count} jobs from other sessions`),
      ),
      ui.button({
        text: T("panel.empty.session.showAll", {}, "Show all sessions"),
        variant: "contrast",
        size: "small",
        onPress: () => writePrefs({ scope: "all" }),
      }),
      ui.button({
        key: "nyx-rebuild-folder-session",
        text: T("panel.empty.rebuild", {}, "Rebuild from folder"),
        variant: "neutral",
        size: "small",
        disabled: typeof deps.rebuild !== "function",
        onPress: () => triggerRebuild(),
      }),
    ]);
  }

  function emptyState() {
    return ui.col({ w: "full", grow: 1, center: true, gap: 10, px: 28, py: 40 }, [
      ui.box({ w: 56, h: 56, radius: 18, fill: "surface-2", center: true }, [
        ui.icon("outline-photo", { size: 26, color: "icon-weak" }),
      ]),
      ui.text("{1}", { size: 14, weight: "semibold", color: "text-strong" }, T("panel.empty.title", {}, "Nothing generated yet")),
      ui.text(
        "{1}",
        { size: 12, color: "text-weak", wrap: true, textAlign: "center", w: "full" },
        T("panel.empty.body", {}, "Ask the agent for an image, a video or a song: its card shows up here while it is made."),
      ),
      ui.button({
        key: "nyx-rebuild-folder",
        text: T("panel.empty.rebuild", {}, "Rebuild from folder"),
        variant: "contrast",
        size: "small",
        disabled: typeof deps.rebuild !== "function",
        onPress: () => triggerRebuild(),
      }),
    ]);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The header: the view toggles, the session scope and the kind chips.

  // A chip is a pressable pill of text, filled while it is the current choice.
  function chip(text, active, onPress) {
    return ui.row(
      clean({
        h: 22,
        px: 8,
        radius: 11,
        align: "center",
        fill: active ? "accent-subtle" : "surface-1",
        border: active ? undefined : "border-weak",
        hover: active ? undefined : "surface-hover",
        role: "button",
        label: text,
        cursor: "pointer",
        onPress: onPress,
      }),
      [
        ui.text(
          "{1}",
          { size: 11, weight: active ? "semibold" : "medium", color: active ? "text-strong" : "text-weak", noWrap: true },
          text,
        ),
      ],
    );
  }

  function viewToggle(name, choice) {
    const word = T("panel.view." + name, {}, VIEW_NAME[name]);
    return ui.iconButton({
      key: "view:" + name,
      icon: VIEW_ICON[name],
      variant: "ghost",
      size: "small",
      pressed: choice.view === name,
      label: word,
      help: word,
      onPress: () => writePrefs({ view: name }),
    });
  }

  // The discreet gallery search: one field over the chips, with a clear button only while text is in it.
  function searchRow(choice) {
    const editor = searchEditor(choice);
    const cells = [
      ui.box({ grow: 1, shrink: true, minW: 0, clip: true }, [
        ui.field({
          key: "nyx-search",
          editor: editor,
          variant: "filter",
          icon: "magnifying-glass",
          clearable: true,
          placeholder: T("panel.search.placeholder", {}, "Search prompt or model…"),
          onSubmit: () => writePrefs({ search: editorText(editor) }),
        }),
      ]),
    ];
    if (choice.search) {
      cells.push(
        ui.button({
          text: T("panel.search.clear", {}, "Clear search"),
          variant: "ghost",
          size: "small",
          onPress: () => {
            try {
              if (editor && typeof editor.SetText === "function") {
                editor.SetText("");
              }
            } catch (err) {
              // The preference below still clears the filter.
            }
            writePrefs({ search: "" });
          },
        }),
      );
    }
    return ui.row({ w: "full", gap: 6, align: "center" }, cells);
  }

  // The state filter (a select, so the header stays one line) and the favorites chip, beside it.
  function stateFilterRow(list, choice) {
    const counts = {};
    for (const job of list) {
      counts[job.state] = (counts[job.state] || 0) + 1;
    }
    const present = STATE_FILTERS.filter((state) => state === "all" || counts[state] > 0);
    const current = STATE_FILTERS.includes(choice.state) ? choice.state : "all";
    if (!present.includes(current)) {
      present.push(current);
    }
    const options = present.map((state) => ({
      value: state,
      label: state === "all" ? T("panel.filter.stateAll", {}, "All states") : stateWord(state) + " " + (counts[state] || 0),
    }));
    return ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
      ui.select({
        key: "nyx-state-filter",
        value: current,
        options: options,
        onChange: (event) =>
          writePrefs({ state: event && typeof event.value === "string" ? event.value : current }),
      }),
      chip(T("panel.filter.favorites", {}, "Favorites"), choice.favoritesOnly === true, () =>
        writePrefs({ favoritesOnly: choice.favoritesOnly !== true }),
      ),
    ]);
  }

  function header(list, choice, scope, counts, sessionId) {
    // A draft awaiting its click and one whose POST is leaving both count as in progress, like a watched job.
    const watching = list.filter((job) => job.state === "watching" || job.state === "approval" || job.state === "sending").length;
    const done = list.length - watching;
    const parts = [];
    if (watching > 0) {
      parts.push(T("panel.count.watching", { count: watching }, `${watching} in progress`));
    }
    if (done > 0) {
      parts.push(T("panel.count.done", { count: done }, `${done} finished`));
    }
    const allJobs =
      deps.watcher && typeof deps.watcher.list === "function" ? deps.watcher.list() : list;
    const clearable = (Array.isArray(allJobs) ? allJobs : list).filter(
      (job) =>
        job &&
        !(job.state === "watching" || job.state === "approval" || job.state === "sending") &&
        !isFavoriteJob(job),
    ).length;
    const canClear = clearable > 0 && deps.watcher && typeof deps.watcher.clearFinished === "function";
    const top = [
      ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
        ui.text("{1}", { size: 14, weight: "semibold", color: "text-strong" }, T("panel.title", {}, "Nyx Media")),
        ui.text("{1}", { size: 11, color: "text-weaker", truncate: true }, parts.length > 0 ? parts.join(" · ") : T("panel.subtitle", {}, "Images, video and music")),
      ]),
    ];
    if (typeof deps.openStudio === "function") {
      top.push(
        ui.iconButton({
          key: "nyx-open-studio",
          icon: "plus",
          variant: "ghost",
          size: "small",
          label: T("studio.open", {}, "New generation"),
          help: T("studio.open", {}, "New generation"),
          onPress: () => deps.openStudio({ kind: choice.kind === "all" ? "image" : choice.kind }),
        }),
      );
    }
    if (canClear && !clearAsking) {
      top.push(
        ui.iconButton({
          key: "nyx-clear-finished",
          icon: "outline-trash",
          variant: "ghost",
          size: "small",
          label: T("panel.action.clear", {}, "Remove finished jobs"),
          help: T("panel.action.clear", {}, "Remove finished jobs"),
          onPress: () => askClear(),
        }),
      );
    }
    const controls = [ui.row({ gap: 2, align: "center" }, VIEWS.map((name) => viewToggle(name, choice)))];
    controls.push(ui.spacer());
    // The scope needs a session to name: without one the panel shows everything, so the toggle is left out.
    if (sessionId) {
      controls.push(
        chip(T("panel.scope.session", {}, "This session"), scope === "session", () => writePrefs({ scope: "session" })),
        chip(T("panel.scope.all", {}, "All sessions"), scope === "all", () => writePrefs({ scope: "all" })),
      );
    }
    const kinds = KIND_FILTERS.filter((kind) => kind === "all" || counts[kind] > 0).map((kind) =>
      chip(
        T("panel.filter." + kind, { count: counts[kind] }, `${KIND_FILTER_NAME[kind]} ${counts[kind]}`),
        choice.kind === kind,
        () => writePrefs({ kind: kind }),
      ),
    );
    const children = [
      ui.row({ w: "full", gap: 8, align: "center" }, top),
      ui.row({ w: "full", gap: 6, align: "center" }, controls),
    ];
    if (clearAsking) {
      children.push(
        ui.row(
          { key: "nyx-clear-confirm", w: "full", pad: 8, gap: 8, radius: 10, align: "center", fill: "status-danger-bg" },
          [
            ui.icon("outline-trash", { size: 14, color: "status-danger" }),
            ui.box({ grow: 1, shrink: true, minW: 0 }, [
              ui.text(
                "{1}",
                { size: 12, color: "text-base", wrap: true, w: "full" },
                T("panel.clear.confirm", { count: clearable }, `Remove ${clearable} finished?`),
              ),
            ]),
            ui.button({
              key: "nyx-clear-yes",
              text: T("panel.clear.yes", {}, "Remove"),
              variant: "danger",
              size: "small",
              onPress: () => confirmClear(),
            }),
            ui.button({
              key: "nyx-clear-cancel",
              text: T("panel.clear.cancel", {}, "Cancel"),
              variant: "ghost",
              size: "small",
              onPress: () => cancelClear(),
            }),
          ],
        ),
      );
    } else if (clearUndoCount > 0) {
      const undoRow = [
        ui.icon("outline-undo", { size: 14, color: "icon-weak" }),
        ui.box({ grow: 1, shrink: true, minW: 0 }, [
          ui.text(
            "{1}",
            { size: 12, color: "text-weak", wrap: true, w: "full" },
            T("panel.clear.removed", { count: clearUndoCount }, `${clearUndoCount} finished removed`),
          ),
        ]),
      ];
      if (deps.watcher && typeof deps.watcher.undoClear === "function") {
        undoRow.push(
          ui.button({
            key: "nyx-clear-undo",
            text: T("panel.clear.undo", {}, "Undo"),
            variant: "contrast",
            size: "small",
            onPress: () => undoClear(),
          }),
        );
      }
      children.push(
        ui.row({ key: "nyx-clear-undo-row", w: "full", pad: 8, gap: 8, radius: 10, align: "center", fill: "surface-2" }, undoRow),
      );
    }
    // Nothing in scope means nothing to filter: the kind chips would only repeat "Everything 0".
    if (list.length > 0) {
      children.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, kinds));
      children.push(searchRow(choice));
      children.push(stateFilterRow(list, choice));
    }
    return ui.col({ w: "full", px: 12, pt: 12, pb: 8, gap: 8 }, children);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The grid and the list share these small parts with the cards.

  function stateDot(state) {
    if (state === "completed") {
      return "status-success";
    }
    if (state === "failed") {
      return "status-danger";
    }
    if (state === "watching" || state === "sending") {
      return "accent";
    }
    if (state === "cancelled") {
      return "text-weaker";
    }
    return "status-warning";
  }

  function firstFile(job, pattern) {
    const files = Array.isArray(job.files) ? job.files : [];
    return files.find((path) => typeof path === "string" && pattern.test(baseName(path))) || "";
  }

  // The song a job's tile answers for: the one sounding or paused if it is this job's, its first one otherwise.
  function songOf(job) {
    const active = typeof deps.audioActive === "function" ? deps.audioActive() : "";
    return active && (job.files || []).includes(active) ? active : firstFile(job, AUDIO_EXT);
  }

  // What a press on a tile or an image does: a local file opens in the player, a link in the browser.
  function playAction(job) {
    const kind = kindOf(job);
    const local = kind === "music" ? songOf(job) : kind === "video" ? firstFile(job, VIDEO_EXT) : "";
    if (local) {
      return () => {
        if (kind === "music" && typeof deps.playAudio === "function" && deps.playAudio(local) === true) {
          return;
        }
        openFile(local);
      };
    }
    if (kind === "music" && system && typeof system.OpenExternal === "function") {
      const remote = (job.artifacts || []).find((path) => AUDIO_EXT.test(baseName(path)));
      if (remote) {
        return () => system.OpenExternal(remote);
      }
    }
    return null;
  }

  // A kind's icon on a tile, for music and video: with onPlay it is the play button of the grid and the list.
  function kindTile(kind, size, onPlay, help, sound) {
    return ui.box(
      clean({
        w: size,
        h: size,
        radius: 10,
        fill: "surface-3",
        center: true,
        role: onPlay ? "button" : undefined,
        label: onPlay ? playLabelOf(sound || { status: "idle" }) : undefined,
        help: onPlay ? help : undefined,
        hover: onPlay ? "surface-hover" : undefined,
        onPress: onPlay,
      }),
      [
        ui.icon(sound && sound.status !== "idle" ? (sound.status === "playing" ? "pause" : "play") : KIND_ICON[kind], {
          size: Math.max(14, Math.round(size * 0.4)),
          color: "icon-weak",
        }),
      ],
    );
  }

  // A square skeleton: the same light, cells and percentage as a card's, at the tile's size.
  function skeletonTile(job, size) {
    const glow = aurora(size, size);
    const light = sweep(size, size);
    const children = [];
    if (glow) {
      children.push(glow);
    }
    if (light) {
      children.push(light);
    }
    const info = progressNow(job);
    children.push(...revealLayers(job, size, size, info, 10, { rx: size * 0.33, ry: size * 0.2 }));
    children.push(
      ui.col({ pin: { left: 0, top: 0 }, w: size, h: size, center: true, gap: 4 }, [
        percentLabel(info, size >= 120 ? 24 : 16),
        ui.text("{1}", { size: 10, color: "text-weak", tabular: true }, formatDuration(now() - job.createdAt)),
      ]),
    );
    return ui.box({ w: size, h: size, radius: 12, fill: "surface-2", clip: true }, children);
  }

  function gridProblem(job, size) {
    const danger = job.state === "failed";
    return ui.box(
      { w: size, h: size, radius: 12, pad: 8, gap: 6, center: true, fill: danger ? "status-danger-bg" : "status-warning-bg" },
      [
        ui.icon("outline-hexagonal-warning", { size: 18, color: danger ? "status-danger" : "status-warning" }),
        ui.text(
          "{1}",
          { size: 10, color: danger ? "status-danger-strong" : "text-strong", wrap: true, textAlign: "center", w: "full", maxH: 46 },
          job.error || stateWord(job.state),
        ),
      ],
    );
  }

  // The delete confirmation of a tile: a tinted overlay on it, since a tile has no room for a row under it.
  function gridDeleteOverlay(job, size) {
    const count = deletePaths(job).length;
    return ui.col(
      { pin: { left: 0, top: 0 }, w: size, h: size, radius: 12, fill: "surface-1", center: true, pad: 8, gap: 6 },
      [
        ui.text(
          "{1}",
          { size: 11, color: "text-base", wrap: true, textAlign: "center", w: "full" },
          T("panel.delete.confirm", { count: count }, `Move ${count} file(s) to the Recycle Bin?`),
        ),
        ui.button({
          text: T("panel.delete.yes", {}, "Move to Recycle Bin"),
          variant: "danger",
          size: "small",
          onPress: () => doDelete(job),
        }),
        ui.button({
          text: T("panel.delete.cancel", {}, "Cancel"),
          variant: "ghost",
          size: "small",
          onPress: () => cancelDelete(job),
        }),
      ],
    );
  }

  function gridTile(job, size) {
    const kind = kindOf(job);
    const label = job.prompt || job.model || T("panel.kind." + kind, {}, KIND_FILTER_NAME[kind]);
    const play = playAction(job);
    let thumb;
    if (job.state === "watching") {
      thumb = skeletonTile(job, size);
    } else if (job.state === "approval" || job.state === "sending" || job.state === "cancelled") {
      // A draft, a send in flight and a cancelled draft all keep the kind's tile, with their state dot over it.
      thumb = kindTile(kind, size);
    } else if (job.state !== "completed") {
      thumb = gridProblem(job, size);
    } else if (kind === "image") {
      const path = firstFile(job, IMAGE_EXT);
      const got = path ? imageFor(path) : null;
      thumb =
        got && got.id
          ? ui.image({ image: got.id, w: size, h: size, fit: "cover", radius: 12, placeholder: "surface-2", preview: true, label: label })
          : kindTile(kind, size);
    } else if (kind === "video") {
      thumb = ui.box(
        {
          w: size,
          h: size,
          radius: 12,
          fill: "surface-2",
          hover: "surface-hover",
          center: true,
          role: "button",
          label: label,
          help: label,
          onPress: () => openDetail(job),
        },
        [kindTile(kind, size)],
      );
    } else {
      thumb = kindTile(kind, size, undefined, undefined, kind === "music" ? audioState(songOf(job)) : undefined);
    }
    const overlays = [];
    if (
      job.state === "watching" ||
      job.state === "completed" ||
      job.state === "approval" ||
      job.state === "sending" ||
      job.state === "cancelled"
    ) {
      overlays.push(
        ui.box({ pin: { left: 6, top: 6 }, w: 20, h: 20, radius: 7, fill: "surface-1", center: true }, [
          ui.icon(KIND_ICON[kind], { size: 12, color: "icon-weak" }),
        ]),
      );
      overlays.push(ui.box({ pin: { right: 6, top: 6 }, w: 8, h: 8, radius: 4, fill: stateDot(job.state) }));
    }
    if (isSelectableImage(job)) {
      const sel = isSelectedJob(job);
      const selWord = sel ? T("panel.action.deselect", {}, "Deselect image") : T("panel.action.select", {}, "Select image");
      overlays.push(
        ui.box(
          clean({
            pin: { right: 6, top: 22 },
            w: 20,
            h: 20,
            radius: 7,
            fill: sel ? "accent" : "surface-1",
            center: true,
            role: "button",
            label: selWord,
            help: selWord,
            onPress: () => toggleSelection(job),
          }),
          [ui.icon("check", { size: 12, color: sel ? "icon-on-accent" : "icon-weak" })],
        ),
      );
    }
    overlays.push(
      ui.box({ pin: { left: 0, right: 0, bottom: 0 }, h: 28, px: 4, py: 2, fill: "surface-1", revealOnHover: true }, [
        actions(job, { detail: true, compact: true }),
      ]),
    );
    const tile = ui.box(
      clean({
        key: "job:" + jobKey(job),
        w: size,
        h: size,
        radius: 12,
        fill: "surface-2",
        clip: true,
        border:
          job.state === "watching" || job.state === "approval" || job.state === "sending" || isSelectedJob(job)
            ? "border-base"
            : "border-weak",
        hoverGroup: true,
        hover: play && job.state === "completed" ? "surface-hover" : undefined,
        role: play && job.state === "completed" ? "button" : undefined,
        label: play && job.state === "completed" ? playLabelOf(kind === "music" ? audioState(songOf(job)) : { status: "idle" }) : undefined,
        help: job.model || label,
        onPress: play && job.state === "completed" ? play : undefined,
      }),
      [thumb].concat(overlays),
    );
    if (!pendingDelete.has(jobKey(job))) {
      return tile;
    }
    return ui.box({ w: size, h: size, radius: 12, clip: true, key: "tile:" + jobKey(job) }, [
      tile,
      gridDeleteOverlay(job, size),
    ]);
  }

  function listThumb(job, kind) {
    if (job.state === "watching") {
      // A rim of cells around the percentage keeps the progress visible in a dense row too.
      const info = progressNow(job);
      return ui.box({ w: 48, h: 48, radius: 10, fill: "surface-2", clip: true }, [
        ...revealLayers(job, 48, 48, info, 7, { rx: 21, ry: 11 }),
        ui.col({ pin: { left: 0, top: 0 }, w: 48, h: 48, center: true }, [percentLabel(info, 11)]),
      ]);
    }
    if (job.state === "completed" && kind === "image") {
      const path = firstFile(job, IMAGE_EXT);
      const got = path ? imageFor(path) : null;
      if (got && got.id) {
        return ui.image({
          image: got.id,
          w: 48,
          h: 48,
          fit: "cover",
          radius: 10,
          placeholder: "surface-2",
          preview: true,
          label: job.prompt || job.model || T("panel.title", {}, "Nyx Media"),
        });
      }
    }
    // A song or a video plays from its tile, as it does from its card.
    return kindTile(kind, 48, playAction(job) || undefined, job.prompt || job.model, kind === "music" ? audioState(songOf(job)) : undefined);
  }

  function listRow(job) {
    const kind = kindOf(job);
    const word = T("panel.kind." + kind, {}, { image: "Image", video: "Video", music: "Song" }[kind]);
    const title = job.model || word;
    const end = job.state === "watching" ? now() : Number(job.finishedAt) || now();
    const ran = end - (Number(job.createdAt) || end);
    const cost = costOf(job);
    const meta = [job.state === "watching" || ran >= 1000 ? formatDuration(ran) : "", cost].filter(Boolean).join(" · ");
    const heading =
      job.state === "watching"
        ? ui.shimmer(title, { size: 12, color: "text-strong" })
        : ui.text("{1}", { size: 12, weight: "semibold", color: "text-strong", truncate: true, w: "full" }, title);
    return ui.row(
      {
        key: "job:" + jobKey(job),
        w: "full",
        h: 64,
        px: 8,
        gap: 10,
        align: "center",
        radius: 12,
        fill: "surface-1",
        border: "border-weak",
        hover: "surface-hover",
        hoverGroup: true,
      },
      [
        isSelectedJob(job)
          ? ui.box({ w: 48, h: 48, radius: 10, clip: true }, [
              listThumb(job, kind),
              selectionBadge({ right: 2, bottom: 2 }, 16),
            ])
          : listThumb(job, kind),
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
          heading,
          ui.text("{1}", { size: 11, color: "text-weak", truncate: true, w: "full" }, job.prompt || word),
          // Time and cost sit under the prompt, so the model name keeps the row's width in a narrow panel.
          ui.text(
            "{1}",
            clean({
              size: 11,
              color: "text-weaker",
              tabular: true,
              truncate: true,
              w: "full",
              help: cost ? T("panel.cost", {}, "Cost reported by the provider") : undefined,
            }),
            meta,
          ),
        ]),
        statePill(job),
        actions(job, { detail: true }),
      ],
    );
  }

  function listItem(job) {
    const row = listRow(job);
    if (!pendingDelete.has(jobKey(job))) {
      return row;
    }
    return ui.col({ w: "full", gap: 6, key: "list:" + jobKey(job) }, [row, deleteRow(job)]);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The three bodies. A view is rebuilt from the same jobs; only how they are laid out changes.

  // From this many rows on the host builds only the ones in view, so a long history neither lays out nor loads what
  // nobody is looking at.
  const VIRTUAL_MIN_ROWS = 12;

  // The scrolling list of a view. Each row is memoized by its own version, so while a job runs only its row is built.
  // A long list also hands the host only the rows in view (ui.virtualList, contract 1.22).
  function rowsBody(name, rows, opts, part) {
    const props = { w: "full", grow: 1, minH: 0, px: 12, pb: 16, gap: opts.gap, key: name };
    if (rows.length > VIRTUAL_MIN_ROWS && typeof ui.virtualList === "function") {
      const keys = rows.map(opts.key);
      return ui.virtualList(
        Object.assign(props, {
          count: rows.length,
          estimatedRowHeight: opts.height,
          version: [name, opts.width].concat(keys).join("|"),
          rowVersions: rows.map(opts.version),
          rowKey: (index) => keys[index],
          renderRow: (index) => drawRow(() => opts.build(rows[index])),
        }),
      );
    }
    // The host has no ui.each: each row is its own nested Memo (keyed by the row's identity and version).
    const keep = part || ((_key, _version, make) => make());
    const nodes = rows.map((row) => keep("row-" + name + "-" + opts.key(row), opts.version(row), () => opts.build(row)));
    return ui.col(Object.assign(props, { scrollY: true }), nodes);
  }

  function isVirtual(count) {
    return count > VIRTUAL_MIN_ROWS && typeof ui.virtualList === "function";
  }

  const rowKeyOf = (job) => "job:" + jobKey(job);

  function cardsBody(jobs, width, part) {
    const cardW = Math.max(220, width - 24);
    return rowsBody(
      "cards",
      jobs,
      {
        gap: 10,
        height: 300,
        width: width,
        key: rowKeyOf,
        version: (job) => cardVersion(job, width),
        build: (job) => card(job, cardW, CARD_MEDIA_MAX_H, true),
      },
      part,
    );
  }

  function gridColumns(width) {
    return width >= GRID_MIN_W ? 3 : 2;
  }

  function gridBody(jobs, width, part) {
    const cols = gridColumns(width);
    const gap = 8;
    const size = Math.max(96, Math.floor((Math.max(120, width - 24) - gap * (cols - 1)) / cols));
    const rows = [];
    for (let i = 0; i < jobs.length; i += cols) {
      rows.push(jobs.slice(i, i + cols));
    }
    return rowsBody(
      "grid",
      rows,
      {
        gap: gap,
        height: size,
        width: width,
        key: (row) => "row:" + jobKey(row[0]),
        version: (row) => row.map((job) => jobKey(job) + "=" + cardVersion(job, width, 1)).join(";"),
        build: (row) => ui.row({ w: "full", gap: gap }, row.map((job) => gridTile(job, size))),
      },
      part,
    );
  }

  function listBody(jobs, width, part) {
    return rowsBody(
      "list",
      jobs,
      {
        gap: 6,
        height: 64,
        width: width,
        key: (job) => "list:" + jobKey(job),
        version: (job) => cardVersion(job, width, 1),
        build: listItem,
      },
      part,
    );
  }

  function filteredEmpty() {
    return ui.col({ w: "full", grow: 1, center: true, gap: 8, px: 24, py: 32 }, [
      ui.text(
        "{1}",
        { size: 12, color: "text-weak", wrap: true, textAlign: "center", w: "full" },
        T("panel.empty.filter", {}, "No jobs match this view."),
      ),
    ]);
  }

  function selectJobs(list, sessionId, choice) {
    const prefs = choice || readPrefs();
    const scope = scopeOf(prefs, sessionId);
    const scoped = list.filter((job) => inScope(job, scope, sessionId));

    let jobs = prefs.kind === "all" ? scoped.slice() : scoped.filter((job) => kindOf(job) === prefs.kind);
    if (prefs.state && prefs.state !== "all") {
      jobs = jobs.filter((job) => job.state === prefs.state);
    }
    if (prefs.favoritesOnly === true) {
      jobs = jobs.filter((job) => isFavoriteJob(job));
    }
    jobs = jobs.filter((job) => matchesSearch(job, prefs.search));
    jobs.reverse();
    return { prefs, scope, scoped, jobs };
  }

  function dateText(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) {
      return "";
    }
    try {
      return new Date(value).toISOString().slice(0, 19).replace("T", " ");
    } catch (err) {
      return "";
    }
  }

  // The in-panel detail/lightbox fallback: a large preview, the full prompt, provider/model, date, size and
  // path when known, and the job's actions. Repeat/Vary/Use as reference are deps-only and stay disabled
  // until the integration that owns them passes them in.
  function detailView(job, width) {
    const inner = Math.max(220, width - 24);
    const kind = kindOf(job);
    const kindWord = T("panel.kind." + kind, {}, { image: "Image", video: "Video", music: "Song" }[kind]);
    const filePath = (job.files || []).find((path) => typeof path === "string" && path !== "") || "";
    const folderPath = filePath || job.folder || "";
    const providerModel = [providerName(job.provider), job.model || kindWord].filter(Boolean).join(" · ");
    const metaLines = [providerModel];
    const created = dateText(job.createdAt);
    if (created) {
      metaLines.push(T("panel.detail.created", { date: created }, "Created: " + created));
    }
    const finished = dateText(job.finishedAt);
    if (finished && finished !== created) {
      metaLines.push(T("panel.detail.finished", { date: finished }, "Finished: " + finished));
    }
    const imagePath = firstFile(job, IMAGE_EXT);
    if (imagePath) {
      const got = imageFor(imagePath);
      if (got && got.state && got.state.width > 0 && got.state.height > 0) {
        const size = got.state.width + "×" + got.state.height;
        metaLines.push(T("panel.detail.size", { size: size }, "Size: " + size));
      }
    }
    if (folderPath) {
      metaLines.push(T("panel.detail.path", { path: folderPath }, "Path: " + folderPath));
    }
    const cost = costOf(job);
    if (cost) {
      metaLines.push(cost);
    }
    if (job.state === "completed" && kind === "image" && !hasPublicImageUrl(job)) {
      metaLines.push(T("panel.selection.noPublicUrl", {}, "No public image URL; this image cannot be used as a reference"));
    }
    const meta = metaLines
      .filter(Boolean)
      .map((line) => ui.text("{1}", { size: 11, color: "text-weaker", wrap: true, w: "full", tabular: true }, line));
    const repeatFn = depCallback("repeat");
    const varyFn = depCallback("vary");
    const referenceFn = depCallback("useAsReference");
    const actionBtn = (word, enabled, onPress) =>
      ui.button(clean({ text: word, variant: "ghost", size: "small", disabled: !enabled, onPress: onPress }));
    const callDep = (fn, arg) => () => {
      try {
        fn(arg);
      } catch (err) {
        // The callback reports its own failures.
      }
    };
    const actionsRow = [
      actionBtn(T("panel.detail.open", {}, "Open"), Boolean(filePath), () => openFile(filePath)),
      actionBtn(T("panel.action.reveal", {}, "Show in folder"), Boolean(folderPath), () => reveal(folderPath)),
      actionBtn(T("panel.detail.copyPrompt", {}, "Copy prompt"), Boolean(job.prompt), () =>
        copyText(job.prompt, "panel.copiedPrompt", "Prompt copied"),
      ),
      actionBtn(T("panel.detail.copyPath", {}, "Copy path"), Boolean(folderPath), () =>
        copyText(folderPath, "panel.copiedPath", "Path copied"),
      ),
      // Repeat uses the sanitised retry snapshot kept on completed and failed jobs.
      actionBtn(
        T("panel.detail.repeat", {}, "Repeat"),
        Boolean(repeatFn && job.prompt && (job.retryRequest || job.request)),
        repeatFn ? callDep(repeatFn, job) : () => {},
      ),
      actionBtn(
        T("panel.detail.vary", {}, "Vary"),
        Boolean(varyFn && job.state === "completed"),
        varyFn ? callDep(varyFn, job) : () => {},
      ),
      actionBtn(
        T("panel.detail.useReference", {}, "Use as reference"),
        Boolean(referenceFn && isSelectableImage(job)),
        referenceFn ? callDep(referenceFn, [job]) : () => {},
      ),
    ];
    const children = [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.button({
          text: T("panel.detail.back", {}, "Back"),
          variant: "ghost",
          size: "small",
          onPress: () => closeDetail(),
        }),
        ui.spacer(),
        statePill(job),
      ]),
      media(job, inner, 320),
    ];
    if (job.prompt) {
      children.push(ui.text("{1}", { size: 12, color: "text-base", wrap: true, w: "full" }, job.prompt));
    }
    children.push(ui.col({ w: "full", gap: 2 }, meta));
    children.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, actionsRow));
    return ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, px: 12, pb: 16, gap: 10, key: "detail" }, children);
  }

  // The discreet bar shown while images are selected: how many, and the deps-only reference/edit actions
  // (disabled until the integration passes useAsReference(jobs) / edit(jobs) in), plus clearing the selection.
  function selectionBar(list) {
    const jobs = selectedJobs(list);
    const referenceFn = depCallback("useAsReference");
    const editFn = depCallback("edit");
    const callList = (fn) => () => {
      try {
        fn(jobs);
      } catch (err) {
        // The callback reports its own failures.
      }
    };
    const row = [
      ui.text(
        "{1}",
        { size: 11, weight: "medium", color: "text-strong", noWrap: true },
        T("panel.selection.count", { count: jobs.length }, jobs.length + " selected"),
      ),
      ui.spacer(),
      ui.button(
        clean({
          text: T("panel.detail.useReference", {}, "Use as reference"),
          variant: "ghost",
          size: "small",
          disabled: !referenceFn || jobs.length === 0,
          onPress: referenceFn ? callList(referenceFn) : () => {},
        }),
      ),
      ui.button(
        clean({
          text: T("panel.selection.edit", {}, "Edit"),
          variant: "ghost",
          size: "small",
          disabled: !editFn || jobs.length === 0,
          onPress: editFn ? callList(editFn) : () => {},
        }),
      ),
      ui.button({
        text: T("panel.selection.clear", {}, "Clear selection"),
        variant: "ghost",
        size: "small",
        onPress: () => {
          selectedKeys.clear();
          bumpLocal();
        },
      }),
    ];
    return ui.row({ w: "full", px: 12, pb: 8, gap: 6, align: "center", wrap: true }, row);
  }

  // `part` memoizes a piece that does not move with the clock; without it (tests) every piece is built.
  function build(list, width, sessionId, choice, selected, part) {
    const still = part || ((key, make) => make());
    const { prefs, scope, scoped, jobs } = selected || selectJobs(list, sessionId, choice);
    const counts = kindCounts(scoped);
    // A selection cannot outlive its job (or its public URL); prune it here so the bar never counts it.
    for (const key of Array.from(selectedKeys)) {
      const job = list.find((entry) => jobKey(entry) === key);
      if (!job || !isSelectableImage(job)) {
        selectedKeys.delete(key);
      }
    }
    const detailJob = detailKey ? list.find((job) => jobKey(job) === detailKey) || null : null;
    if (detailKey && !detailJob) {
      detailKey = "";
    }
    let body;
    if (detailJob) {
      body = detailView(detailJob, width);
    } else if (list.length === 0) {
      body = emptyState();
    } else if (scoped.length === 0) {
      body = sessionEmpty(list.length);
    } else if (jobs.length === 0) {
      body = filteredEmpty();
    } else if (prefs.view === "grid") {
      body = gridBody(jobs, width, still);
    } else if (prefs.view === "list") {
      body = listBody(jobs, width, still);
    } else {
      body = cardsBody(jobs, width, still);
    }
    const children = [still("head", () => header(scoped, prefs, scope, counts, sessionId))];
    // Never hide pending approval drafts behind a stale kind/state/favorites filter or grid/list view:
    // pin them right under the header so Generate / Cancel are always one click away.
    if (!detailJob) {
      const shownSet = prefs.view === "cards" ? new Set(jobs.map((j) => jobKey(j))) : new Set();
      const pinnedApprovals = list.filter((j) => j && j.state === "approval" && !shownSet.has(jobKey(j)));
      if (pinnedApprovals.length > 0) {
        children.push(
          still("approvals", () =>
            ui.col(
              { key: "nyx-pinned-approvals", w: "full", px: 12, pt: 8, gap: 8 },
              pinnedApprovals.map((j) => cardAt(j, Math.max(220, width - 24))),
            ),
          ),
        );
      }
    }
    if (!detailJob && selectedKeys.size > 0) {
      children.push(still("selection", () => selectionBar(list)));
    }
    children.push(body);
    return ui.col({ w: "full", h: "full", fill: "bg-base" }, children);
  }

  // The state of a finished job's previews, for its version. `peek` only looks at the ones already asked for.
  function imageKey(job, limit, peek) {
    if (job.state !== "completed" || kindOf(job) !== "image") {
      return "";
    }
    const states = [];
    for (const path of job.files || []) {
      if (!IMAGE_EXT.test(baseName(path))) continue;
      if (peek && !localImages.has(path) && !fallbacks.has(path)) {
        states.push("-");
      } else {
        const got = imageFor(path);
        states.push(got ? (got.pending ? "p" : got.state.status) : "x");
      }
      if (states.length === (limit || 4)) break;
    }
    return states.join(",");
  }

  // A row of a virtual list is built after the panel's own render, so an image it asks for is new to that render: one
  // redraw lets the panel follow its state.
  let redrawAsked = false;
  function drawRow(build) {
    const before = localImages.size + fallbacks.size;
    const node = build();
    if (localImages.size + fallbacks.size !== before && !redrawAsked && typeof deps.defer === "function") {
      redrawAsked = true;
      deps.defer(0, () => {
        redrawAsked = false;
        refresh();
      });
    }
    return node;
  }

  // The host tells whether a video could not be played; the card then offers to open it instead.
  function videoKey(job) {
    if (job.state !== "completed" || kindOf(job) !== "video" || !images || typeof images.VideoFailed !== "function") {
      return "";
    }
    const src = videoSourceFor(job, firstFile(job, VIDEO_EXT));
    return src !== "" && images.VideoFailed(src) === true ? "novideo" : "";
  }

  // A card is rebuilt when its job changes, its image lands, or (while it runs) the clock moves. The jobId is
  // part of it: approving a draft keeps the entry but swaps the draft id for the provider's real one.
  function cardVersion(job, width, imageLimit) {
    return [
      job.state,
      job.jobId || "",
      job.draftId || "",
      job.finishedAt || 0,
      (job.files || []).join("<"),
      job.credits === undefined ? "" : job.credits,
      job.error || "",
      job.downloadError || "",
      job.saveState || "",
      job.missing ? job.missing.join(",") : "",
      job.inlineResult === true ? "inline" : "",
      job.folder || "",
      job.retryRequest ? "retry" : "",
      isRunning(job) ? Math.floor(now() / 50) : 0,
      job.state === "approval" ? approvalCostLine(job) + balanceNoticeOf(job) : "",
      imageKey(job, imageLimit, peekImages),
      videoKey(job),
      audioKey(job),
      pendingDelete.has(jobKey(job)) ? "delete" : "",
      isFavoriteJob(job) ? "fav" : "",
      isSelectedJob(job) ? "sel" : "",
      width,
      look,
    ].join("|");
  }

  function isRunning(job) {
    return Boolean(job) && (job.state === "watching" || job.state === "sending");
  }

  // The language and the theme: everything drawn depends on them. Read once per render, for all the versions in it.
  let look = "";
  function lookNow() {
    let locale = "";
    let id = "";
    try {
      locale = typeof deps.locale === "function" ? String(deps.locale()) : "";
      const current = theme && typeof theme.Current === "function" ? theme.Current() : null;
      id = current && current.id ? current.id : "";
    } catch (err) {
      // Drawn as before; the next change of anything else redraws it.
    }
    return `${id}:${isDark() ? "d" : "l"}:${locale}`;
  }

  // While true, versions do not ask for images: the rows of a virtual list ask for their own as they come into view.
  let peekImages = false;

  function render(view, props) {
    frame = new Map();
    look = lookNow();
    try {
      return renderPanel(view, props);
    } finally {
      frame = null;
    }
  }

  function renderPanel(view, props) {
    const list = deps.watcher ? deps.watcher.list() : [];
    pruneImages(list);
    field.sweep();
    const width = Math.floor((props && props.width) || 360);
    // The routed session the side region shows: App.Route() through deps.sessionId (contract 1.22) wins, with
    // the panel's own props as the host fallback. The scope chip reads it, and a job keeps the one it came from.
    const routed =
      typeof deps.sessionId === "function"
        ? (() => {
            try {
              return String(deps.sessionId() || "");
            } catch (err) {
              return "";
            }
          })()
        : "";
    const sessionId = routed !== "" ? routed : props && typeof props.sessionId === "string" ? props.sessionId : "";
    const choice = readPrefs();
    const selected = selectJobs(list, sessionId, choice);
    const detail = detailKey ? list.filter((job) => jobKey(job) === detailKey) : [];
    const shown = detail.length > 0 ? detail : selected.jobs;
    const running = shown.some(isRunning);
    if (running && typeof deps.ensureTicker === "function") {
      deps.ensureTicker();
    }
    // Computing the key starts image reads. Only touch files this view can draw, newest first.
    const limit = choice.view === "cards" || detail.length > 0 ? 4 : 1;
    const rows = choice.view === "grid" ? Math.ceil(selected.jobs.length / gridColumns(width)) : selected.jobs.length;
    peekImages = detail.length === 0 && isVirtual(rows);
    const media = shown.map((job) => imageKey(job, limit, peekImages) + videoKey(job)).join(";");
    const base = [
      deps.changed ? deps.changed.Version() : 0,
      width,
      look,
      choice.view + "/" + choice.kind + "/" + choice.scope + "/" + choice.state + "/" + (choice.favoritesOnly ? "fav" : "") + "/" + choice.search,
      detailKey,
      localVersion,
      sessionId,
      list.map((job) => (job.state === "approval" ? approvalCostLine(job) + balanceNoticeOf(job) : "")).join(""),
    ].join("|");
    const sounding = shown.map(audioKey).join("");
    const version = [base, (running || sounding !== "") && deps.clock ? deps.clock.Version() : 0, media, sounding].join("|");
    if (view && typeof view.Memo === "function") {
      // The clock is in the root version, but what does not move with it keeps its own (`part`) and is not rebuilt.
      // part(key, make) caches on base; part(key, extraVersion, make) adds the piece's own version (row cards).
      const part = (key, makeOrExtra, maybeMake) =>
        typeof maybeMake === "function"
          ? view.Memo("nyx-panel-" + key, base + "|" + makeOrExtra, maybeMake)
          : view.Memo("nyx-panel-" + key, base, makeOrExtra);
      return view.Memo("nyx-panel", version, () => build(list, width, sessionId, choice, selected, part));
    }
    return build(list, width, sessionId, choice, selected);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The chat's code block: a fenced "nyx-media" block draws the same card as the side panel, at a fixed width.

  // A finished job in the chat is one quiet line: the agent shows the files itself (Rune draws the images it reads
  // as its own gallery), so the card does not repeat them. Model, provider, run time, cost, file count, folder.
  function compactDone(job) {
    const kind = kindOf(job);
    const parts = [job.model || T("panel.kind." + kind, {}, kind), providerName(job.provider)];
    const ran = (Number(job.finishedAt) || now()) - job.createdAt;
    if (ran >= 3000) {
      parts.push(formatDuration(ran));
    }
    const cost = costOf(job);
    if (cost) {
      parts.push(cost);
    }
    const count = Array.isArray(job.files) ? job.files.length : 0;
    if (count > 0) {
      parts.push(T("panel.code.files", { count: count }, count + " file(s)"));
    }
    const firstFile = count > 0 ? job.files[0] : "";
    const row = [
      ui.icon(KIND_ICON[kind], { size: 14, color: "icon-weak" }),
      ui.box({ grow: 1, shrink: true, minW: 0, clip: true }, [
        ui.text("{1}", { size: 12, color: "text-weak", truncate: true }, parts.join(" · ")),
      ]),
      statePill(job),
    ];
    if (canSaveAgainJob(job)) {
      row.push(saveAgainButton(job));
    }
    if (firstFile || job.folder) {
      row.push(
        ui.iconButton({
          icon: "folder",
          variant: "ghost",
          size: "small",
          label: T("panel.action.reveal", {}, "Show in folder"),
          help: T("panel.action.reveal", {}, "Show in folder"),
          onPress: () => reveal(firstFile || job.folder),
        }),
      );
    }
    return ui.row({ w: "full", maxW: CODE_BLOCK_WIDTH, h: 34, px: 10, gap: 8, radius: 10, align: "center", fill: "surface-1", border: "border-weak", key: "card-done:" + jobKey(job) }, row);
  }

  function cardAt(job, width) {
    const w = Math.max(220, Math.floor(Number(width) || CODE_BLOCK_WIDTH));
    return ui.box({ w: "full", maxW: w, key: "card:" + jobKey(job) }, [card(job, w, CODE_MEDIA_MAX_H)]);
  }

  function notFoundRow() {
    return ui.row({ pad: 10, gap: 8, radius: 10, align: "center", fill: "surface-2", key: "card-missing" }, [
      ui.icon("outline-hexagonal-warning", { size: 14, color: "icon-weak" }),
      ui.text("{1}", { size: 12, color: "text-weak" }, T("panel.code.notFound", {}, "Job not found in this app")),
    ]);
  }

  // Draws a reply's block as the job's card, or null to keep the plain code. Memoized as the panel is: the job list
  // changes, the clock moves while the job runs, and the image lands.
  function renderCodeBlock(view, props) {
    const code = props && typeof props.code === "string" ? props.code : "";
    const ref = parseJobRef(code);
    // Half-written while the reply streams, or simply not a job block: keep the code.
    if (!ref) {
      return null;
    }
    const list = deps.watcher ? deps.watcher.list() : [];
    // A chat card is pasted with the draft id, and approving swaps the entry's jobId for the provider's: finding
    // by either id keeps the same card alive through approval, sending and watching.
    const job =
      list.find(
        (one) =>
          one.provider === ref.provider &&
          (one.jobId === ref.jobId || one.draftId === ref.jobId || one.pendingId === ref.jobId),
      ) || null;
    // Outside the memoized build, once per job: the reply's session is given to a job that has none.
    adoptForCodeBlock(job, props && typeof props.sessionId === "string" ? props.sessionId : "");
    const running = isRunning(job);
    if (running && typeof deps.ensureTicker === "function") {
      deps.ensureTicker();
    }
    look = lookNow();
    // A finished job is one line here, with no picture to ask for.
    peekImages = true;
    const version = [
      deps.changed ? deps.changed.Version() : 0,
      running && deps.clock ? deps.clock.Version() : 0,
      job ? cardVersion(job, CODE_BLOCK_WIDTH) : "missing|" + look,
    ].join("|");
    const build = () => {
      if (!job) {
        return notFoundRow();
      }
      return job.state === "completed" ? compactDone(job) : cardAt(job, CODE_BLOCK_WIDTH);
    };
    if (view && typeof view.Memo === "function") {
      return view.Memo("nyx-code:" + ref.provider + ":" + ref.jobId, version, build);
    }
    return build();
  }

  // Saves a search still waiting for its pause; the editor goes with the plugin.
  function dispose() {
    saveSearch();
    if (searchEditorConnection && typeof searchEditorConnection.Disconnect === "function") {
      searchEditorConnection.Disconnect();
    }
  }

  return { render, build, card, cardAt, renderCodeBlock, dispose };
}

// Luau leaves a nil field out of a props table; strict props want it absent too.
function clean(props) {
  for (const key of Object.keys(props)) {
    if (props[key] === undefined) {
      delete props[key];
    }
  }
  return props;
}

module.exports = {
  create,
  PANEL_ID,
  CODE_BLOCK_WIDTH,
  CARD_MEDIA_MAX_H,
  CODE_MEDIA_MAX_H,
  GRID_MIN_W,
  VIEWS,
  VIEW_ICON,
  KIND_FILTERS,
  STATE_FILTERS,
  favoriteOf,
  matchesSearch,
  isSelectableImage,
  publicImageUrls,
  isPublicHttpsUrl,
  hasPublicImageUrl,
  parseJobRef,
  cardBlock,
  prefsOf,
  scopeOf,
  inScope,
  kindCounts,
  formatDuration,
  progressOf,
  progressInfo,
  typicalSeconds,
  phraseIndexOf,
  PHRASES,
  PHRASE_MS,
  costOf,
  kindOf,
  waveHeights,
  fileUrl,
  clampAspect,
};
