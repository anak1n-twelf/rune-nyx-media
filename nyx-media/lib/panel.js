"use strict";

// The Nyx Studio side panel: one card per generation job, newest first.
//
// While a job runs its card is a skeleton the size of the result: a soft block with a light sweeping across it, a
// field of cells that lights up with the progress (lib/reveal.js), the percentage and a shimmering line ("Creating your image…"); a song shows two track rows with a moving waveform.
// When the job finishes the same card fills in: the saved image (from disk, so a filtered CDN does not matter), the
// two tracks with a play button, or the video, plus the cost and buttons to reveal or open the files. A failed job
// shows why, in a tinted box.
//
// Every function here is a render or a pure helper: nothing awaits. Host services come in through `deps`:
//   ui          @opencode/ui
//   images      Images service (FromEncoded, State, Release, FromSvg)        optional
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

const prices = require("./prices");
const picturesMod = require("./pictures");
const viewerMod = require("./viewer");
const mosaic = require("./mosaic");
const stageMod = require("./stage");
const revealField = require("./reveal");
const inlineMod = require("./inline");
const followups = require("./followups");
const fields = require("./fields");
const sref = require("./sref");
const stylesMod = require("./styles");
const scrollMod = require("./scroll");
const trouble = require("./trouble");

const PANEL_ID = "jobs";

// A typical run, by kind (seconds), until this model has finished runs of its own to learn from.
const TYPICAL_S = { image: 45, video: 240, music: 150, speech: 8 };
const DEFAULT_TYPICAL_S = 60;
// Midjourney takes far longer than the other image models.
const MIDJOURNEY_TYPICAL_S = 150;
// The estimate reads this many finished runs of the same model, the newest ones.
const LEARN_RUNS = 9;
// A run longer than this was most likely settled after the app had been closed, so it teaches nothing.
const LEARN_MAX_S = { image: 900, video: 2700, music: 1800, speech: 300 };
// reAPI: 1 credit = $0.001. Other providers report no credit price, so only credits are shown for them.
const USD_PER_CREDIT = { reapi: 0.001, beatapi: 1 };
const PROVIDER_NAME = { elevenlabs: "ElevenLabs", xai: "Grok", fishaudio: "Fish Audio", reapi: "reAPI", cometapi: "CometAPI", beatapi: "BeatAPI", opencode: "OpenCode", openai: "OpenAI", google: "Google Gemini", local: "Local" };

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
// The live card has fixed parts and is not told how wide the chat is: with the panel open beside it, about this much.
const CHAT_CARD_WIDTH = 360;

// The request options an approval card names, in the order it names them: anything else stays in the draft.
const APPROVAL_OPTION_KEYS = ["action", "index", "direction", "zoom_ratio", "sref", "resolution", "quality", "size", "aspect_ratio", "ratio", "duration", "seconds", "version", "speed"];

// The host's official icons, by kind: a card draws these, never a glyph of its own.
const KIND_ICON = { image: "outline-photo", music: "outline-audio", video: "outline-video", speech: "speech-bubble" };
// Both are heard: they share the player and the wave.
// A card shows two lines of the prompt, about this much.
const PROMPT_SHOWN = 110;
const isSound = (kind) => kind === "music" || kind === "speech";

// The panel's views, each one a header toggle. Their icons are this plugin's (icons/): the app's
// own ones for layouts mean the panel's position there, right above these.
const VIEWS = ["cards", "grid", "mosaic", "showcase", "list"];
const VIEW_ICON = { cards: "view-cards", grid: "view-grid", mosaic: "view-mosaic", showcase: "view-showcase", list: "bullet-list" };
const VIEW_NAME = { cards: "Cards", grid: "Grid", mosaic: "Mosaic", showcase: "Showcase", list: "List" };

// The kind filter chips: All is always offered, the others only while they have items.
const KIND_FILTERS = ["all", "image", "video", "music", "speech"];
const KIND_FILTER_NAME = { all: "All", image: "Images", video: "Video", music: "Music", speech: "Voice" };

// The state filter: "all" plus every state a job can be in, in panel order. Only states present in scope are offered.
const STATE_FILTERS = ["all", "watching", "approval", "sending", "completed", "failed", "timeout", "error", "unknown", "cancelled", "stopped"];

// One tall image used to fill the whole 380 pt panel: a card caps its media, and a chat card may be a little taller.
const CARD_MEDIA_MAX_H = 160;
const CODE_MEDIA_MAX_H = 220;
// From this width the grid fits a third column.
const GRID_MIN_W = 520;
// Past that, one more column for every so many points, so a full-screen panel does not blow its pictures up.
const GRID_COL_W = 270;
const GRID_MAX_COLS = 8;
// With the panel at full screen the host floats the chat's composer over its foot. No service tells: a panel this wide,
// or this much of the window, is one. The end of every list then scrolls clear of the composer.
const COVERED_MIN_W = 900;
const COVERED_SHARE = 0.72;
const COVERED_PAD = 190;
const LIST_PAD = 16;
// At full screen cards and rows go side by side: one across the whole window is mostly empty.
const CARD_COL_W = 420;
const LIST_COL_W = 520;
// The proportions (height / width) a tile of the mosaic keeps to.
const MOSAIC_COL_W = 240;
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
  const counts = { all: list.length, image: 0, video: 0, music: 0, speech: 0 };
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
  return hasPublicImageUrl(job) || (job.files || []).some((path) => IMAGE_EXT.test(baseName(path)));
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
  if (job.kind === "image" && /midjourney|^mj-v9/i.test(job.model || "")) {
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
    // Where a credit is a dollar, saying it twice adds nothing.
    return rate === 1 ? `$${prices.money(usd)}` : `$${prices.money(usd)} · ${credits} cr`;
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
  if (Object.prototype.hasOwnProperty.call(KIND_ICON, job.kind)) {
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
  // At full screen the lists do not scroll by themselves (lib/scroll.js), and what is drawn tells where the pointer is.
  let covering = false;
  const wheel = scrollMod.create({
    ui: deps.ui,
    covered: () => covering && typeof deps.defer === "function" && (typeof deps.panelVisible !== "function" || deps.panelVisible() !== false),
    // Scrolling and hovering redraw the gallery alone, not every place that shows a job.
    changed: () => (typeof deps.scrolled === "function" ? deps.scrolled() : refresh()),
    resized: () => (typeof deps.scrolled === "function" ? deps.scrolled() : refresh()),
    defer: (ms, fn) => deps.defer(ms, fn),
    now: deps.now,
  });
  const ui = wheel.ui;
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

  // Jobs a reply already draws with a block of its own, so they are not drawn again under it.
  const fenced = new Set();

  // The viewer's video place is "viewer" in both the dialog and the layer; the layer ends with a closed panel.
  let viewer = null;
  const stage = stageMod.create({
    video: deps.video,
    wait: deps.wait,
    here: (place) => {
      if (place === "viewer") {
        if (!viewer) return "";
        if (viewer.mode() === "dialog") return "viewer";
        if (viewer.mode() !== "panel") return "";
        if (typeof deps.panelVisible === "function" && deps.panelVisible() === false) {
          // The panel closed behind the layer: take the layer away at once and stop its video.
          viewer.dismissPanel();
          return "";
        }
        return "viewer";
      }
      return typeof deps.videoHere === "function" ? deps.videoHere(place) : "";
    },
    changed: () => bumpLocal(),
    defer: deps.defer,
  });
  // The screen of the panel (view, detail, filters) last drawn: a video of the panel ends when it changes.
  let screenDrawn = "";
  // The jobs the gallery shows now, in order: the layer walks through the same list.
  let galleryJobs = [];
  let layerWidth = 360;

  viewer = viewerMod.create({
    ui: ui,
    stage: stage,
    source: (item) => videoSourceFor(item.job, item.path),
    t: (key, args, fallback) => T(key, args, fallback),
    image: (path, size) => imageFor(path, size),
    open: () => (typeof deps.openViewer === "function" ? deps.openViewer() === true : false),
    close: () => typeof deps.closeViewer === "function" && deps.closeViewer(),
    changed: () => bumpLocal(),
    openFile: (path) => openFile(path),
    reveal: (path) => reveal(path),
    isFavorite: (item) => (item && item.job ? isFavoriteJob(item.job) : false),
    toggleFavorite: (item) => {
      if (item && item.job) toggleFavoriteJob(item.job);
    },
    bottomPad: () => footPad,
    room: () => ({ w: layerWidth, h: panelHeight }),
    details: (item) => {
      showDetail(item.job, item.index);
    },
  });

  // Opens the layer over the gallery at one image of a job; the arrows walk the gallery's own media list.
  function openLayer(job, index) {
    const list = galleryJobs.length > 0 ? galleryJobs : [job];
    return view(list, job, index || 0, null, "panel");
  }

  // The image of the open detail, by its place among the job's images.
  let detailIndex = 0;
  function openDetail(job, index) {
    if (!job) {
      return;
    }
    detailKey = jobKey(job);
    detailIndex = Number.isInteger(index) && index > 0 ? index : 0;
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

  const pictures = picturesMod.create({
    images: images,
    request: deps.requestImage,
    now: now,
    refresh: refresh,
    defer: deps.defer,
  });
  function refresh() {
    if (typeof deps.refresh === "function") {
      deps.refresh();
    }
  }
  // { id, state } to draw, { pending: true } while the file is read, or null when it cannot be shown.
  function imageFor(path, size) {
    return pictures.get(path, size);
  }

  // The app's own menu beside the element with this key; answers the picked id, or null.
  const hasMenu = typeof deps.menu === "function";
  function openMenu(anchorKey, label, items, onPick) {
    const shown = items.filter(Boolean);
    deps
      .menu({ anchorKey: anchorKey, label: label, items: shown, align: "end" })
      .then((id) => {
        if (id) onPick(id);
      })
      .catch(() => {});
  }

  let stylesOpen = false;
  function showStyles(open) {
    stylesOpen = open;
    // Asks once which keys are stored, so the first press already knows.
    if (open && typeof deps.midjourney === "function") deps.midjourney();
    detailKey = "";
    bumpLocal();
  }
  const styles =
    deps.styleRefs && typeof deps.openStudio === "function" && hasMenu
      ? stylesMod.create({
          ui: ui,
          t: T,
          store: deps.styleRefs,
          menu: deps.menu,
          run: (fn) => {
            Promise.resolve(fn()).catch(() => {});
          },
          createEditor: (text) => (typeof deps.createEditor === "function" ? deps.createEditor(text) : memoryEditor(text)),
          imageFor: imageFor,
          openStudio: deps.openStudio,
          midjourney: deps.midjourney,
          copyText: (text) => copyText(text, "styles.copied", "Copied"),
          refresh: () => bumpLocal(),
          close: () => showStyles(false),
        })
      : null;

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
    const fallback = { image: "Creating your image…", video: "Rendering your video…", music: "Composing your song…", speech: "Reading it aloud…" };
    const index = job ? phraseIndexOf(Object.assign({}, job, { kind: kind }), now()) : -1;
    if (index >= 0) {
      const pool = PHRASES[kind] || PHRASES.image;
      return T("panel.phrase." + kind + "." + index, {}, pool[index]);
    }
    return T("panel.skeleton." + kind, {}, fallback[kind] || fallback.image);
  }

  const field = revealField.create({ images: images, now: now });
  const inline = inlineMod.create({ ui: ui, field: field, dark: isDark, still: isReducedMotion });

  // The design of a generation in the chat, from Settings > General. A host that gives none keeps the card.
  function chatStyle() {
    return typeof deps.chatStyle === "function" ? inlineMod.styleOf(deps.chatStyle()) : "card";
  }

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

  // What a running tile shows behind its percentage: the design chosen for the chat, or the coloured cells of the card.
  function progressLayers(job, w, h, info, pitch, clear) {
    const style = chatStyle();
    if (style !== "card") return inline.tile(style, job, w, h, info.percent, clear);
    return [aurora(w, h), sweep(w, h)].filter(Boolean).concat(revealLayers(job, w, h, info, pitch, clear));
  }

  // The mist passes behind the time: the weak tone is lost on it.
  function timeColor() {
    return chatStyle() === "card" ? "text-weak" : "text-base";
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
    const info = progressNow(job);
    const children = progressLayers(job, w, h, info, 11, { rx: Math.min(130, w * 0.36), ry: Math.min(56, h * 0.42) });
    children.push(
      ui.col({ pin: { left: 0, top: 0 }, w: w, h: h, center: true, gap: 6 }, [
        percentLabel(info, 34),
        ui.shimmer(skeletonLabel(kind, job), { size: 13, color: "text-weak" }),
        ui.text("{1}", { size: 11, color: timeColor(), tabular: true }, timeLine(job, info)),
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
      } else if (value && typeof value === "object" && typeof value.data === "string") {
        // A file sent as bytes and not by name: whatever the agent calls it, it leaves this computer.
        const name = [value.name, value.mime || value.mime_type].filter((one) => typeof one === "string" && one !== "").join(" · ") || "?";
        out.push({ text: name.slice(0, 200) + " · " + Math.max(1, Math.round((value.data.length * 3) / 4096)) + " KB", local: true });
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
  // An option that is a list or a group is shown too. Links and files in it have rows of their own.
  function optionWords(value) {
    if (Array.isArray(value)) return value.map(optionWords).filter(Boolean).join(", ");
    if (value && typeof value === "object") {
      if (typeof value.data === "string") return "";
      return Object.keys(value).map((key) => [key, optionWords(value[key])]).filter((pair) => pair[1] !== "").map((pair) => pair.join(" ")).join(", ");
    }
    if (!["string", "number", "boolean"].includes(typeof value) || value === "") return "";
    if (typeof value === "string" && (/^(https?|data):/i.test(value.trim()) || isLocalPath(value))) return "";
    return String(value).slice(0, 300);
  }

  // `plain` leaves out the names of the options whose value already says what it is.
  const SELF_EXPLAINED = ["aspect_ratio", "resolution", "size", "quality"];
  function approvalOptionsLine(job, plain) {
    const step = followups.read(job);
    if (step) {
      const words = [T(step.key, {}, step.title)];
      if (step.index !== null) words.push(T("followup.image", { index: step.index + 1 }, "Image " + (step.index + 1)));
      if (step.speed) words.push(step.speed);
      return words.join(" · ");
    }
    const options =
      job.request && job.request.options && typeof job.request.options === "object" && !Array.isArray(job.request.options)
        ? job.request.options
        : (job.retryRequest && job.retryRequest.options) || {};
    const parts = [];
    for (const key of APPROVAL_OPTION_KEYS) {
      const value = options[key];
      const words = optionWords(value);
      if (words !== "") {
        parts.push(plain && SELF_EXPLAINED.includes(key) ? words : key + " " + words);
      }
    }
    // The rest too: any of them may change the price or what is made.
    for (const key of Object.keys(options)) {
      const words = optionWords(options[key]);
      if (APPROVAL_OPTION_KEYS.includes(key) || words === "") continue;
      parts.push(plain && SELF_EXPLAINED.includes(key) ? words : key + " " + words);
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
    return cur === "USD" ? "$" + prices.money(amount) : cur + " " + amount.toFixed(2);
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
  // The saved image a draft goes on from, or "".
  function sourceOf(job) {
    const step = job.state === "approval" ? followups.read(job) : null;
    const from = step && deps.watcher ? deps.watcher.list().find((one) => one.jobId === step.taskId && one.provider === job.provider) : null;
    const files = (from && from.files) || [];
    const path = files[(step && step.index) || 0] || "";
    return IMAGE_EXT.test(baseName(path)) ? path : "";
  }

  function staticTile(job, kind, w, maxH) {
    const h = mediaHeight(job.aspect, w, kind === "video" ? 9 / 16 : 1, maxH);
    const source = sourceOf(job);
    const got = source ? imageFor(source) : null;
    if (got && got.id) {
      return ui.image({ image: got.id, w: w, h: h, fit: "cover", radius: 12, placeholder: "surface-2", label: job.prompt || job.model });
    }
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
        ui.box({ grow: 1, shrink: true, minW: 0, clip: true }, [ui.shimmer(skeletonLabel(kindOf(job), job), { size: 13, color: "text-weak" })]),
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
  function imageCell(got, cell, cellH, label, onPress) {
    if (got && got.id) {
      return pressable(ui.image({ image: got.id, w: cell, h: cellH, fit: "cover", radius: 10, placeholder: "surface-2", label: label }), cell, cellH, 10, label, onPress);
    }
    if (got && got.pending) {
      const light = sweep(cell, cellH);
      return ui.box({ w: cell, h: cellH, radius: 10, fill: "surface-2", clip: true }, light ? [light] : []);
    }
    return ui.box({ w: cell, h: cellH, radius: 10, fill: "surface-2", center: true, clip: true }, [
      ui.icon("outline-hexagonal-warning", { size: 18, color: "status-warning" }),
    ]);
  }

  // A picture that opens its job's detail: there it is shown whole and sharp, with what can be done with it.
  function pressable(node, w, h, radius, label, onPress) {
    if (!onPress) return node;
    return ui.box({ w: w, h: h, radius: radius, clip: true, role: "button", label: label, cursor: "pointer", onPress: onPress }, [node]);
  }

  function imageDone(job, w, maxH) {
    const local = (job.files || []).filter((f) => IMAGE_EXT.test(baseName(f)));
    if (local.length === 0 && job.description) {
      // "describe" answers with words, not with a picture.
      return ui.col({ w: w, pad: 12, radius: 12, fill: "surface-2" }, [ui.text("{1}", { size: 12, color: "text-base", wrap: true, w: "full" }, job.description)]);
    }
    if (local.length === 0) {
      return missingTile(job, w, false);
    }
    const label = job.prompt || job.model || T("panel.title", {}, "Nyx Studio");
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
      return pressable(
        ui.image({ image: got.id, w: w, h: h, fit: "cover", radius: 12, placeholder: "surface-2", label: label }),
        w,
        h,
        12,
        label,
        () => openLayer(job, 0),
      );
    }
    // Several files (a provider may return a contact sheet's worth): a 2-column grid, one cell per file in the
    // job's own order, the first four of them, and a "+N" line for however many more there are. A cell still
    // being read is drawn as such instead of being hidden until every file lands.
    const cell = Math.floor((w - 8) / 2);
    const cellH = galleryCellHeight(job, cell, maxH);
    const paths = local.slice(0, 4);
    const cells = paths.map((path, i) => imageCell(imageFor(path), cell, cellH, label, () => openLayer(job, i)));
    const rows = [];
    for (let i = 0; i < cells.length; i += 2) {
      rows.push(ui.row({ w: w, gap: 8 }, cells.slice(i, i + 2)));
    }
    if (local.length > paths.length) {
      rows.push(ui.text("{1}", { size: 11, color: "text-weaker", noWrap: true }, "+" + (local.length - paths.length)));
    }
    return ui.col({ w: w, gap: 8 }, rows);
  }

  // Where the host can read a video from, the best first: the saved file through OpenCode's own server, the workspace,
  // and at last the provider's link, which stops working after some time.
  function videoSourceFor(job, path) {
    if (path && typeof deps.localMedia === "function") {
      const served = deps.localMedia(path);
      if (served && !videoFailed(served)) return served;
    }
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

  function videoFailed(src) {
    // Only one that was played can have failed: the host is not asked about each video of the list.
    return stage.wasPlayed(src) && images && typeof images.VideoFailed === "function" ? images.VideoFailed(src) === true : false;
  }

  // The button in the corner of a picture or a video that opens it in the app's full-screen viewer dialog.
  function fullButton(open) {
    const word = T("viewer.full", {}, "Full screen");
    return ui.box(clean({ pin: { top: 6, right: 6 }, radius: 8, fill: "surface-2", revealOnHover: wheel.reveal() }), [
      wheel.group("corner", () => ui.iconButton({ icon: "outline-maximize", variant: "ghost", size: "small", label: word, help: word, onPress: open })),
    ]);
  }

  // A finished job shows the heart in the corner of its picture, in every view.
  function hasHeartTile(job) {
    return Boolean(job) && job.state === "completed";
  }

  // The heart in the bottom right corner of a picture: on hover, and always while it is a favorite.
  function heartButton(job, gap) {
    const fav = isFavoriteJob(job);
    const word = fav ? T("panel.action.unfavorite", {}, "Remove from favorites") : T("panel.action.favorite", {}, "Mark as favorite");
    const edge = gap === undefined ? 6 : gap;
    return ui.box(
      clean({
        pin: { bottom: edge, right: edge },
        radius: 8,
        fill: "surface-2",
        revealOnHover: fav ? undefined : wheel.reveal(),
      }),
      [
        wheel.group("heart", () => ui.iconButton(
          clean({
            icon: fav ? "heart-filled" : "heart",
            variant: "ghost",
            size: "small",
            pressed: fav,
            disabled: !favoriteCallback(),
            label: word,
            help: word,
            onPress: () => toggleFavoriteJob(job),
          }),
        )),
      ],
    );
  }

  // A video in its place: its poster with a play button, or the one playing with its controls. w and h may be "full".
  // `crop`: at rest it fills the box (a square tile); otherwise the box takes the video's own shape, with no bars beside it.
  function videoBox(job, path, src, room, h, jobs, index, place, crop) {
    const w = crop || room === "full" || h === "full" ? room : Math.min(room, Math.round(h / clampAspect(job.aspect, 9 / 16)));
    const box = videoFrame(job, path, src, w, h, jobs, index, place, crop);
    return w === room ? box : ui.row({ w: room, justify: "center" }, [box]);
  }
  // A video the host could not play here: what happened, and the button for the system's own player.
  function videoFailedBox(key, place, path, src, w, h) {
    return ui.box({ w: w, h: h, radius: 12, fill: "surface-2", clip: true, center: true }, [
      ui.col({ center: true, gap: 8, pad: 10 }, [
        ui.icon("outline-video", { size: 20, color: "icon-weak" }),
        ui.text(
          "{1}",
          { size: 11, color: "text-weak", wrap: true, textAlign: "center", maxW: w - 24 },
          T("panel.video.failed", {}, "This video could not be played here"),
        ),
        ui.button({
          key: "nyx-video-again",
          text: T("panel.action.play", {}, "Play"),
          icon: "play",
          variant: "ghost",
          size: "small",
          onPress: () => stage.play(key, src, place) || openFile(path || src),
        }),
        ui.button({
          key: "nyx-video-open",
          text: T("panel.detail.open", {}, "Open"),
          icon: "open-file",
          variant: "contrast",
          size: "small",
          onPress: () => openFile(path || src),
        }),
      ]),
    ]);
  }

  // What a video shows while it is not playing: a picture of it, never a paused player. Each player on screen keeps one
  // of the few connections the host has, and with about ten of them the video that was pressed never loaded.
  function posterOf(path, fit, label) {
    const got = path ? imageFor(path) : null;
    if (got && got.id) return ui.image({ key: "nyx-poster", image: got.id, w: "full", h: "full", fit: fit, label: label });
    return ui.box({ key: "nyx-poster-none", w: "full", h: "full", center: true }, got ? [] : [ui.icon("outline-video", { size: 24, color: "icon-weak" })]);
  }

  function videoFrame(job, path, src, w, h, jobs, index, place, crop) {
    const key = jobKey(job) + "#" + index;
    if (stage.hasFailed(key)) {
      return videoFailedBox(key, place, path, src, w, h);
    }
    const id = stage.idFor(key, place);
    const word = T("panel.action.play", {}, "Play");
    const full = () => view(jobs, job, index, null, "dialog") || openFile(path);
    const label = job.prompt || baseName(path);
    if (id !== null) {
      const kids = [];
      const drawn = stage.drawn(key);
      // Until the handle has a picture, the poster stays below it so the box is never empty.
      if (!drawn) {
        kids.push(ui.box({ key: "nyx-poster-under", pin: { left: 0, top: 0, right: 0, bottom: 0 } }, [posterOf(path, crop ? "cover" : "contain", label)]));
      }
      kids.push(
        ui.video({ key: "nyx-playing", video: id, w: "full", h: "full", fit: "contain", controls: true, loop: false, label: label }),
      );
      if (!drawn && stage.waiting(key)) {
        kids.push(ui.box({ key: "nyx-video-loader", pin: { left: 0, top: 0, right: 0, bottom: 0 }, center: true }, [ui.loader({ size: 18 })]));
      }
      // One pixel that changes, so the window paints and the host takes the clip in (see stage.js).
      if (!drawn) kids.push(ui.box({ key: "nyx-wake", pin: { left: 0, bottom: 0 }, w: 1 + (stage.beat() % 2), h: 1, fill: "surface-2" }));
      kids.push(fullButton(full));
      return ui.box({ w: w, h: h, clip: true, radius: 12, fill: "surface-2", hoverGroup: true }, kids);
    }
    return ui.box({ w: w, h: h, clip: true, radius: 12, fill: "surface-2", hoverGroup: true }, [
      posterOf(path, crop ? "cover" : "contain", label),
      ui.box({ pin: { left: 0, top: 0, right: 0, bottom: 0 }, center: true, role: "button", label: word, cursor: "pointer", onPress: () => stage.play(key, src, place) || openFile(path) }, [
        ui.box({ w: 48, h: 48, radius: 24, fill: "accent", center: true, shadow: "raised" }, [ui.icon("play", { size: 20, color: "icon-on-accent" })]),
      ]),
      fullButton(full),
    ]);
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
    if (typeof ui.video === "function" && src !== "" && !videoFailed(src)) {
      return videoBox(job, path || src, src, w, h, [job], 0, "panel");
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
    const said = trouble.read(job).code ? trouble.words(job, T) : "";
    return ui.row({ w: w, pad: 12, gap: 10, radius: 12, fill: danger ? "status-danger-bg" : "status-warning-bg" }, [
      ui.icon("outline-hexagonal-warning", { size: 20, color: danger ? "status-danger" : "status-warning" }),
      ui.col({ grow: 1, shrink: true, minW: 0, gap: 3 }, [
        ui.text("{1}", { size: 12, weight: "semibold", color: danger ? "status-danger-strong" : "text-strong" }, stateWord(job.state)),
        ui.text("{1}", { size: 12, color: "text-base", wrap: true, w: "full" }, said || job.error || ""),
        // What the provider wrote, for whoever wants to look into it.
        said && trouble.detail(job.error) ? ui.text("{1}", { size: 11, color: "text-weak", wrap: true, w: "full", maxH: 48 }, trouble.detail(job.error)) : null,
        troubleButton(job),
      ].filter(Boolean)),
    ]);
  }

  // The one thing that helps with this problem, when it can be done from here.
  function troubleButton(job) {
    const help = trouble.read(job).help;
    if (help === "account" && typeof deps.openProvider === "function" && job.provider !== "local") {
      return ui.row({ pt: 4 }, [
        ui.button({ key: "nyx-trouble", text: T("trouble.do.account", {}, "Provider settings"), icon: "settings-gear", variant: "neutral", size: "small", onPress: () => deps.openProvider(job.provider) }),
      ]);
    }
    // The detail view has this button already.
    if (help === "edit" && canReuse(job) && detailKey !== jobKey(job)) {
      return ui.row({ pt: 4 }, [
        ui.button({ key: "nyx-trouble", text: T("trouble.do.edit", {}, "Change it"), icon: "edit", variant: "neutral", size: "small", onPress: () => deps.reuse(job) }),
      ]);
    }
    return null;
  }

  function media(job, w, maxH) {
    const kind = kindOf(job);
    if (job.state === "watching" || job.state === "sending") {
      return isSound(kind) ? musicSkeleton(job, w) : visualSkeleton(job, kind, w, maxH);
    }
    if (job.state === "approval" || job.state === "cancelled") {
      // Nothing is being made yet (or ever will be): a still picture, never the animated skeleton.
      return staticTile(job, kind, w, maxH);
    }
    if (job.state !== "completed") {
      return problemTile(job, w);
    }
    if (isSound(kind)) {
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

  // Everything that can be done with a job, once: `more` items go to the "…" menu when the app has one, and are icons
  // of the row otherwise. `menuOnly` ones are offered in the menu alone.
  function actionList(job, options) {
    const out = [];
    const firstFile = Array.isArray(job.files) && job.files.length > 0 ? job.files[0] : "";
    const finished = job.state !== "watching" && job.state !== "approval" && job.state !== "sending";
    const image = kindOf(job) === "image";
    const add = (item) => out.push(item);
    if (finished && !options.cornerHeart) {
      // Own heart icons: the filled one when it is a favorite; the label carries the meaning.
      const fav = isFavoriteJob(job);
      add({
        id: "favorite",
        icon: fav ? "heart-filled" : "heart",
        title: fav ? T("panel.action.unfavorite", {}, "Remove from favorites") : T("panel.action.favorite", {}, "Mark as favorite"),
        pressed: fav,
        disabled: !favoriteCallback(),
        run: () => toggleFavoriteJob(job),
      });
    }
    // In the grid the tile's own check box is the selection toggle.
    if (!options.compact && job.state === "completed" && image) {
      const can = isSelectableImage(job);
      const sel = can && isSelectedJob(job);
      if (can || !hasMenu) {
        add({
          id: "select",
          icon: "check",
          title: !can
            ? // Providers accept only public HTTPS references, so there is nothing honest to send for this one.
              T("panel.selection.noPublicUrl", {}, "No public image URL; this image cannot be used as a reference")
            : sel
              ? T("panel.action.deselect", {}, "Deselect image")
              : T("panel.action.select", {}, "Select image"),
          pressed: can ? sel : undefined,
          disabled: can ? undefined : true,
          run: () => toggleSelection(job),
        });
      }
    }
    if (options.detail) {
      add({ id: "detail", icon: "outline-expand", title: T("panel.action.detail", {}, "Details"), run: () => openDetail(job) });
    }
    if (job.state === "watching") {
      add({ id: "stop", icon: "stop", title: T("panel.action.stopWatching", {}, "Stop watching"), disabled: !jobCallback("stopWatching"), run: () => callJobCallback("stopWatching", job) });
    }
    if (canRetryJob(job)) {
      add({ id: "retry", icon: "refresh", title: T("panel.action.retry", {}, "Retry generation"), disabled: !jobCallback("retry"), run: () => callJobCallback("retry", job) });
    }
    if (canRecheckJob(job)) {
      add({ id: "recheck", icon: "magnifying-glass", title: T("panel.action.recheck", {}, "Check again"), disabled: !jobCallback("recheck"), run: () => callJobCallback("recheck", job) });
    }
    if (canSaveAgainJob(job)) {
      add({ id: "saveAgain", icon: "arrow-down-to-line", title: T("panel.action.saveAgain", {}, "Save again"), run: () => callJobCallback("saveAgain", job) });
    }
    if (finished && canReuse(job)) {
      add({ id: "reuse", icon: "edit", title: T("panel.action.reuse", {}, "Edit in Studio"), more: true, menuOnly: true, run: () => deps.reuse(job) });
    }
    if (finished && canRepeat(job)) {
      add({ id: "repeat", icon: "refresh", title: T("panel.detail.repeat", {}, "Repeat"), more: true, menuOnly: true, run: () => callDep("repeat", job) });
    }
    if (job.prompt) {
      add({ id: "copyPrompt", icon: "outline-text", title: T("panel.detail.copyPrompt", {}, "Copy prompt"), more: true, menuOnly: true, run: () => copyText(promptOf(job), "panel.copiedPrompt", "Prompt copied") });
    }
    if (firstFile || job.folder) {
      add({ id: "reveal", icon: "folder", title: T("panel.action.reveal", {}, "Show in folder"), run: () => reveal(firstFile || job.folder) });
    }
    add({
      id: "copyId",
      icon: "outline-copy",
      title: T("panel.action.copyId", {}, "Copy job id"),
      more: true,
      run: () => copyText(job.jobId, "panel.copied", "Job id copied"),
    });
    // A job still being made, awaiting its approval click or sending its POST cannot be struck off the list yet;
    // a cancelled draft can, and that action is how it leaves.
    if (finished && deps.watcher && typeof deps.watcher.remove === "function") {
      add({ id: "dismiss", icon: "outline-xmark", title: T("panel.action.dismiss", {}, "Remove from the list"), more: true, last: true, run: () => deps.watcher.remove(job.provider, job.jobId) });
    }
    // Files that are saved can be deleted, and a delete asks inside the card first.
    if (finished && deletePaths(job).length > 0) {
      add({ id: "delete", icon: "outline-trash", title: T("panel.action.delete", {}, "Delete files"), more: true, last: true, danger: true, run: () => askDelete(job) });
    }
    return out;
  }

  // The whole prompt: the list keeps a shortened one, the retry snapshot the original.
  function promptOf(job) {
    if (job.state === "approval" && job.request && typeof job.request.prompt === "string") return job.request.prompt;
    const kept = job.retryRequest && typeof job.retryRequest.prompt === "string" ? job.retryRequest.prompt : "";
    return kept || job.prompt || "";
  }

  function canReuse(job) {
    return typeof deps.reuse === "function" && job.provider !== "local" && Boolean(job.model) && promptOf(job) !== "";
  }

  function canRepeat(job) {
    return Boolean(depCallback("repeat") && job.prompt && (job.retryRequest || job.request));
  }

  function callDep(name, arg) {
    const fn = depCallback(name);
    if (!fn) return;
    // What comes of it waits in the list, above: a draft made from here must be seen.
    if (["repeat", "vary", "followup"].includes(name)) detailKey = "";
    try {
      fn(arg);
    } catch (err) {
      // The callback reports its own failures.
    }
  }

  function actionIcon(item) {
    return ui.iconButton(
      clean({
        icon: item.icon,
        variant: "ghost",
        size: "small",
        pressed: item.pressed,
        disabled: item.disabled,
        label: item.title,
        help: item.title,
        onPress: item.run,
      }),
    );
  }

  function moreButton(job, place, items) {
    const key = "more:" + place + ":" + jobKey(job);
    const word = T("panel.action.more", {}, "More");
    return ui.iconButton({
      key: key,
      icon: "outline-dots",
      variant: "ghost",
      size: "small",
      menuTrigger: true,
      label: word,
      help: word,
      onPress: () => {
        const plain = items.filter((item) => !item.last);
        const last = items.filter((item) => item.last);
        const entry = (item) => clean({ id: item.id, title: item.title, icon: item.icon, danger: item.danger, checked: item.pressed ? true : undefined, enabled: item.disabled ? false : undefined });
        openMenu(
          key,
          word,
          plain.map(entry).concat(plain.length > 0 && last.length > 0 ? [{ kind: "separator" }] : [], last.map(entry)),
          (id) => {
            const item = items.find((one) => one.id === id);
            if (item) item.run();
          },
        );
      },
    });
  }

  function actions(job, opts) {
    return wheel.group("bar", () => drawActions(job, opts));
  }

  function drawActions(job, opts) {
    const options = opts || {};
    const items = actionList(job, options);
    if (hasMenu && options.dense) {
      // A row of the list has room for its text and one button: only what a failed job needs stays beside the menu.
      const beside = items.filter((item) => item.id === "retry" || item.id === "saveAgain" || item.id === "stop");
      return ui.row({ gap: 2, align: "center" }, beside.map(actionIcon).concat(moreButton(job, "list", items.filter((item) => !beside.includes(item)))));
    }
    const nodes = items.filter((item) => !item.menuOnly && !(hasMenu && item.more)).map(actionIcon);
    if (hasMenu) {
      nodes.push(moreButton(job, "row", items.filter((item) => item.more)));
    }
    return ui.row(clean({ gap: 2, align: "center", revealOnHover: options.shown ? undefined : wheel.reveal() }), nodes);
  }

  // The discreet mark of a selected image over its thumbnail: an accent chip with the host's check.
  function selectionBadge(pin, size) {
    return ui.box({ pin: pin, w: size, h: size, radius: Math.round(size * 0.36), fill: "accent", center: true }, [
      ui.icon("check", { size: Math.max(10, Math.round(size * 0.55)), color: "icon-on-accent" }),
    ]);
  }

  function cardMedia(job, inner, maxMediaH) {
    const node = media(job, inner, maxMediaH);
    const extras = [];
    if (isSelectedJob(job)) {
      extras.push(selectionBadge({ left: 8, top: 8 }, 22));
    }
    if (hasHeartTile(job)) {
      extras.push(heartButton(job));
    }
    if (extras.length === 0) {
      return node;
    }
    return ui.box({ w: inner, radius: 12, clip: true }, [node].concat(extras));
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
    return inPanel === true ? wheel.tile(tileId(job), (onHover) => drawCard(job, cardW, maxMediaH, true, onHover)) : drawCard(job, cardW, maxMediaH, inPanel);
  }

  // What a draft would send, and the only two buttons that decide it. `short` is the card, where a long prompt is cut.
  function approvalParts(job, short) {
    const info = [];
    const whole = promptOf(job);
    if (short && whole.length > PROMPT_SHOWN) {
      const word = T("panel.approval.readAll", { count: whole.length }, `Read all ${whole.length} characters`);
      info.push(ui.row({ w: "full" }, [ui.button({ text: word, variant: "ghost", size: "small", icon: "outline-text", onPress: () => openDetail(job) })]));
    }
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
    info.push(ui.row({ w: "full", gap: 8, align: "center" }, [ui.spacer(), ...approvalButtons(job)]));
    return info;
  }

  function approvalButtons(job) {
    return [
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
    ];
  }

  // What a job that did not end well may still cost, or what can be done about it.
  function noteOf(job) {
    if (job.state === "stopped") {
      return T(
        "panel.stopped.note",
        {},
        "Watching stopped here only. The provider job was not cancelled and may still finish or be charged; check it again, or retry as a new draft.",
      );
    }
    if (job.state === "unknown") {
      return T(
        "panel.unknown.note",
        {},
        "The provider may have made and charged this. Check its dashboard or your balance before you retry; nothing is sent again by itself.",
      );
    }
    if (job.state === "completed" && job.downloadError) return unsavedLine(job);
    return canRetryJob(job) ? T("panel.retry.note", {}, "Retry creates a new draft. Nothing is charged until you press Generate.") : "";
  }

  function drawCard(job, cardW, maxMediaH, inPanel, onHover) {
    const inner = cardW - CARD_PAD * 2;
    const kind = kindOf(job);
    const kindWord = T("panel.kind." + kind, {}, { image: "Image", video: "Video", music: "Song", speech: "Voice" }[kind]);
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
      ui.row({ w: "full", gap: 8, align: "center", role: "button", label: title, cursor: "pointer", onPress: () => openDetail(job) }, [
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
        ui.box({ w: "full", maxH: PROMPT_LINES * PROMPT_LINE_H, clip: true, role: "button", label: title, cursor: "pointer", onPress: () => openDetail(job) }, [
          ui.text("{1}", { size: 12, lineHeight: PROMPT_LINE_H, color: "text-weak", wrap: true, w: "full" }, job.prompt),
        ]),
      );
    }
    if (job.state === "approval") info.push(...approvalParts(job, true));
    if (job.state === "cancelled") {
      info.push(
        ui.text(
          "{1}",
          { size: 12, color: "text-weak", wrap: true, w: "full" },
          T("panel.cancelled.note", {}, "Cancelled. Nothing was charged."),
        ),
      );
    }
    const note = noteOf(job);
    if (note) {
      info.push(ui.text("{1}", { size: 11, color: job.state === "completed" ? "status-warning" : "text-weaker", wrap: true, w: "full" }, note));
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
    foot.push(actions(job, { detail: inPanel === true, cornerHeart: hasHeartTile(job) }));
    info.push(ui.row({ w: "full", h: 24, gap: 8, align: "center" }, foot));
    return ui.col(
      clean({
        key: "job:" + job.provider + ":" + job.jobId,
        w: cardW,
        pad: CARD_PAD,
        gap: 8,
        radius: 14,
        fill: "surface-1",
        border: job.state === "watching" || job.state === "approval" || job.state === "sending" ? "border-base" : "border-weak",
        shadow: "raised",
        hoverGroup: true,
        onHover: onHover,
        clip: true,
      }),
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

  // A chip is a pressable pill of text, filled while it is the current choice, with an optional icon before the text.
  function chip(text, active, onPress, icon) {
    const kids = [];
    if (icon) {
      kids.push(ui.icon(icon, { size: 12, color: active ? "icon-base" : "icon-weak" }));
    }
    kids.push(
      ui.text(
        "{1}",
        { size: 11, weight: active ? "semibold" : "medium", color: active ? "text-strong" : "text-weak", noWrap: true },
        text,
      ),
    );
    return ui.row(
      clean({
        h: 22,
        px: 8,
        radius: 11,
        align: "center",
        gap: icon ? 4 : undefined,
        fill: active ? "accent-subtle" : "surface-1",
        border: active ? undefined : "border-weak",
        hover: active ? undefined : "surface-hover",
        role: "button",
        label: text,
        cursor: "pointer",
        onPress: onPress,
      }),
      kids,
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

  function stateOptions(list, choice) {
    const counts = {};
    for (const job of list) {
      counts[job.state] = (counts[job.state] || 0) + 1;
    }
    const present = STATE_FILTERS.filter((state) => state === "all" || counts[state] > 0);
    if (!present.includes(choice.state)) {
      present.push(choice.state);
    }
    return present.map((state) => ({
      value: state,
      label: state === "all" ? T("panel.filter.stateAll", {}, "All states") : stateWord(state) + " " + (counts[state] || 0),
    }));
  }

  // Without the app's menu: the state filter as a select. The favorites chip lives in the chip row.
  function stateFilterRow(list, choice) {
    return ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
      ui.select({
        key: "nyx-state-filter",
        value: choice.state,
        options: stateOptions(list, choice),
        onChange: (event) =>
          writePrefs({ state: event && typeof event.value === "string" ? event.value : choice.state }),
      }),
    ]);
  }

  // The filters that are not chips, in the app's own menu: the state, and the favorites only while its chip is hidden.
  function filterButton(list, choice, favoritesChip) {
    const active = choice.state !== "all" || choice.favoritesOnly === true;
    const word = T("panel.filter.title", {}, "Filter");
    const key = "nyx-filter";
    const entries = [];
    if (!favoritesChip) {
      entries.push(
        { id: "favorites", title: T("panel.filter.favorites", {}, "Favorites"), icon: "heart", checked: choice.favoritesOnly === true },
        { kind: "separator" },
      );
    }
    return ui.iconButton({
      key: key,
      icon: "outline-sliders",
      variant: "ghost",
      size: "small",
      pressed: active,
      menuTrigger: true,
      label: word,
      help: word,
      onPress: () =>
        openMenu(
          key,
          word,
          entries.concat(stateOptions(list, choice).map((option) => ({ id: "state:" + option.value, title: option.label, checked: choice.state === option.value }))),
          (id) => {
            if (id === "favorites") writePrefs({ favoritesOnly: choice.favoritesOnly !== true });
            else if (id.indexOf("state:") === 0) writePrefs({ state: id.slice(6) });
          },
        ),
    });
  }

  // The panel's own menu: what is done now and then, not with every image.
  function panelMenu(canClear) {
    const word = T("panel.action.more", {}, "More");
    const key = "nyx-panel-more";
    const items = [
      typeof deps.openFolder === "function" ? { id: "folder", title: T("panel.menu.folder", {}, "Open the folder"), icon: "folder" } : null,
      typeof deps.rebuild === "function" ? { id: "rebuild", title: T("panel.empty.rebuild", {}, "Rebuild from folder"), icon: "refresh" } : null,
      typeof deps.openSettings === "function" ? { id: "settings", title: T("panel.menu.settings", {}, "Settings"), icon: "settings-gear" } : null,
      canClear ? { kind: "separator" } : null,
      canClear ? { id: "clear", title: T("panel.action.clear", {}, "Remove finished jobs"), icon: "outline-trash", danger: true } : null,
    ];
    return ui.iconButton({
      key: key,
      icon: "outline-dots",
      variant: "ghost",
      size: "small",
      menuTrigger: true,
      label: word,
      help: word,
      onPress: () =>
        openMenu(key, word, items, (id) => {
          if (id === "folder") deps.openFolder();
          else if (id === "rebuild") triggerRebuild();
          else if (id === "settings") deps.openSettings();
          else if (id === "clear") askClear();
        }),
    });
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
        ui.text("{1}", { size: 14, weight: "semibold", color: "text-strong" }, T("panel.title", {}, "Nyx Studio")),
        ui.text("{1}", { size: 11, color: "text-weaker", truncate: true }, parts.length > 0 ? parts.join(" · ") : T("panel.subtitle", {}, "Images, video and music")),
      ]),
    ];
    if (typeof deps.openStudio === "function") {
      top.push(
        ui.button({
          key: "nyx-open-studio",
          text: T("panel.new", {}, "New"),
          icon: "plus",
          variant: "contrast",
          size: "small",
          label: T("studio.open", {}, "New generation"),
          help: T("studio.open", {}, "New generation"),
          onPress: () => deps.openStudio({ kind: choice.kind === "all" ? "image" : choice.kind }),
        }),
      );
    }
    if (styles) {
      const word = T("styles.title", {}, "Midjourney styles");
      top.push(ui.iconButton({ key: "nyx-open-styles", icon: "appearance", variant: "ghost", size: "small", label: word, help: word, onPress: () => showStyles(true) }));
    }
    if (hasMenu) {
      top.push(panelMenu(Boolean(canClear)));
    } else if (canClear && !clearAsking) {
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
    // The favorites chip is offered while there is one to show, or while it is hiding the view.
    const favorites = list.filter((job) => isFavoriteJob(job)).length;
    const favoritesChip = favorites > 0 || choice.favoritesOnly === true;
    // The search, the filter and how it is laid out, in one line.
    const controls = [ui.box({ grow: 1, shrink: true, minW: 0 }, [searchRow(choice)])];
    if (hasMenu) controls.push(filterButton(list, choice, favoritesChip));
    controls.push(...VIEWS.map((name) => viewToggle(name, choice)));
    const kinds = KIND_FILTERS.filter((kind) => kind === "all" || counts[kind] > 0).map((kind) =>
      chip(
        T("panel.filter." + kind, { count: counts[kind] }, `${KIND_FILTER_NAME[kind]} ${counts[kind]}`),
        choice.kind === kind,
        () => writePrefs({ kind: kind }),
      ),
    );
    if (favoritesChip) {
      kinds.push(
        chip(
          T("panel.filter.favoritesCount", { count: favorites }, `Favorites ${favorites}`),
          choice.favoritesOnly === true,
          () => writePrefs({ favoritesOnly: choice.favoritesOnly !== true }),
          choice.favoritesOnly === true ? "heart-filled" : "heart",
        ),
      );
    }
    // One chip for the session: pressed it shows only this one's, otherwise everything. Without a session to name it
    // is left out.
    if (sessionId) {
      kinds.push(
        ui.spacer(),
        chip(T("panel.scope.session", {}, "This session"), scope === "session", () => writePrefs({ scope: scope === "session" ? "all" : "session" })),
      );
    }
    // The filters of the menu show here while they hide something; a press takes them away.
    if (hasMenu && choice.state !== "all") {
      kinds.push(chip(stateWord(choice.state) + " ×", true, () => writePrefs({ state: "all" })));
    }
    const children = [ui.row({ w: "full", gap: 4, align: "center" }, top)];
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
    // Nothing in scope means nothing to filter: only the way out of the session stays.
    if (list.length > 0) {
      children.push(ui.row({ w: "full", gap: 2, align: "center" }, controls));
      children.push(ui.row({ w: "full", gap: 5, align: "center", wrap: true }, kinds));
      if (!hasMenu) children.push(stateFilterRow(list, choice));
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

  function imagesOf(job) {
    return (job.files || []).filter((path) => IMAGE_EXT.test(baseName(path)));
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
    if (kind === "video") {
      const clip = clipOf(job);
      if (clip) return () => stage.play(clip.key, clip.src, "panel") || openFile(clip.path);
    }
    const local = isSound(kind) ? songOf(job) : kind === "video" ? firstFile(job, VIDEO_EXT) : "";
    if (local) {
      return () => {
        if (isSound(kind) && typeof deps.playAudio === "function" && deps.playAudio(local) === true) {
          return;
        }
        openFile(local);
      };
    }
    if (isSound(kind) && system && typeof system.OpenExternal === "function") {
      const remote = (job.artifacts || []).find((path) => AUDIO_EXT.test(baseName(path)));
      if (remote) {
        return () => system.OpenExternal(remote);
      }
    }
    return null;
  }

  // A finished video this host can play right where it is drawn, or null.
  function clipOf(job) {
    if (job.state !== "completed" || kindOf(job) !== "video" || typeof ui.video !== "function") return null;
    const path = firstFile(job, VIDEO_EXT);
    const src = videoSourceFor(job, path);
    return src !== "" && !videoFailed(src) ? { key: jobKey(job) + "#0", path: path || src, src: src } : null;
  }

  // A kind's icon on a tile, for music and video: with onPlay it is the play button of the grid and the list.
  function kindTile(kind, size, onPlay, help, sound, height) {
    return ui.box(
      clean({
        w: size,
        h: height || size,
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
          size: Math.max(14, Math.min(96, Math.round(Math.min(size, height || size) * 0.4))),
          color: "icon-weak",
        }),
      ],
    );
  }

  // A square skeleton: the same light, cells and percentage as a card's, at the tile's size.
  function skeletonTile(job, size, height) {
    const h = height || size;
    const info = progressNow(job);
    const children = progressLayers(job, size, h, info, 10, { rx: size * 0.33, ry: h * 0.2 });
    children.push(
      ui.col({ pin: { left: 0, top: 0 }, w: size, h: h, center: true, gap: 4 }, [
        percentLabel(info, size >= 120 ? 24 : 16),
        ui.text("{1}", { size: 10, color: timeColor(), tabular: true }, formatDuration(now() - job.createdAt)),
      ]),
    );
    return ui.box({ w: size, h: h, radius: 12, fill: "surface-2", clip: true }, children);
  }

  function gridProblem(job, size, height) {
    const danger = job.state === "failed";
    return ui.col(
      { w: size, h: height || size, radius: 12, pad: 8, gap: 6, center: true, fill: danger ? "status-danger-bg" : "status-warning-bg" },
      [
        ui.icon("outline-hexagonal-warning", { size: 18, color: danger ? "status-danger" : "status-warning" }),
        ui.text(
          "{1}",
          { size: size >= 140 ? 12 : 10, color: danger ? "status-danger-strong" : "text-strong", wrap: true, textAlign: "center", w: "full", maxH: 54 },
          trouble.words(job, T) || stateWord(job.state),
        ),
      ],
    );
  }

  // The delete confirmation of a tile: a tinted overlay on it, since a tile has no room for a row under it.
  function gridDeleteOverlay(job, size, height) {
    const count = deletePaths(job).length;
    return ui.col(
      { pin: { left: 0, top: 0 }, w: size, h: height || size, radius: 12, fill: "surface-1", center: true, pad: 8, gap: 6 },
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

  // One tile of the grid (square) or of the mosaic: `height` and `index` (which picture of the job) are the mosaic's.
  const tileId = (job, index) => "tile/" + jobKey(job) + (index === undefined ? "" : "#" + index);
  function gridTile(job, size, height, index) {
    return wheel.tile(tileId(job, index), (onHover) => drawTile(job, size, height, index, onHover));
  }

  function drawTile(job, size, height, index, onHover) {
    const h = height || size;
    const single = index !== undefined;
    const kind = kindOf(job);
    const label = job.prompt || job.model || T("panel.kind." + kind, {}, KIND_FILTER_NAME[kind]);
    const clip = clipOf(job);
    const playing = clip !== null && stage.idFor(clip.key, "panel") !== null;
    // A video has its own play button; the tile around it stays still.
    const play = clip ? null : playAction(job);
    let thumb;
    if (job.state === "watching") {
      thumb = skeletonTile(job, size, h);
    } else if (job.state === "approval" || job.state === "sending" || job.state === "cancelled") {
      // A draft, a send in flight and a cancelled draft all keep the kind's tile, with their state dot over it.
      thumb = kindTile(kind, size, undefined, undefined, undefined, h);
    } else if (job.state !== "completed") {
      thumb = gridProblem(job, size, h);
    } else if (kind === "image") {
      const path = single ? imagesOf(job)[index] : firstFile(job, IMAGE_EXT);
      const got = path ? imageFor(path) : null;
      thumb =
        got && got.id
          ? pressable(
              ui.image({ image: got.id, w: size, h: h, fit: "cover", radius: 12, placeholder: "surface-2", label: label }),
              size,
              h,
              12,
              label,
              () => openLayer(job, index || 0),
            )
          : kindTile(kind, size, undefined, undefined, undefined, h);
    } else if (clip) {
      thumb = videoBox(job, clip.path, clip.src, size, h, [job], 0, "panel", true);
    } else if (kind === "video") {
      thumb = ui.box(
        {
          w: size,
          h: h,
          radius: 12,
          fill: "surface-2",
          hover: "surface-hover",
          center: true,
          role: "button",
          label: label,
          help: label,
          onPress: () => openDetail(job),
        },
        [kindTile(kind, size, undefined, undefined, undefined, h)],
      );
    } else {
      thumb = kindTile(kind, size, undefined, undefined, isSound(kind) ? audioState(songOf(job)) : undefined, h);
    }
    const overlays = [];
    if (
      !playing &&
      (job.state === "watching" ||
      job.state === "completed" ||
      job.state === "approval" ||
      job.state === "sending" ||
      job.state === "cancelled")
    ) {
      // A finished picture speaks for itself: only how many there are behind it is worth a mark.
      const count = !single && job.state === "completed" && kind === "image" ? imagesOf(job).length : 0;
      if (job.state !== "completed" || kind !== "image") {
        overlays.push(
          ui.box({ pin: { left: 6, top: 6 }, w: 20, h: 20, radius: 7, fill: "surface-1", center: true }, [
            ui.icon(KIND_ICON[kind], { size: 12, color: "icon-weak" }),
          ]),
        );
      } else if (count > 1) {
        overlays.push(
          ui.row({ pin: { left: 6, top: 6 }, h: 20, px: 6, gap: 4, radius: 7, fill: "surface-1", align: "center" }, [
            ui.icon("outline-photo", { size: 12, color: "icon-weak" }),
            ui.text("{1}", { size: 11, weight: "semibold", color: "text-strong", tabular: true }, String(count)),
          ]),
        );
      }
      if (job.state !== "completed") {
        overlays.push(ui.box({ pin: { right: 6, top: 6 }, w: 8, h: 8, radius: 4, fill: stateDot(job.state) }));
      }
    }
    if (isSelectableImage(job)) {
      wheel.press("corner", () => toggleSelection(job));
      const sel = isSelectedJob(job);
      const selWord = sel ? T("panel.action.deselect", {}, "Deselect image") : T("panel.action.select", {}, "Select image");
      overlays.push(
        ui.box(
          clean({
            pin: { right: 6, top: 6 },
            // Out of the way until the pointer is on the tile, unless it is part of a selection.
            revealOnHover: sel || selectedKeys.size > 0 ? undefined : wheel.reveal(),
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
    // Not over the controls of a video that plays.
    if (!playing) {
      overlays.push(
        ui.box(clean({ pin: { left: 0, right: 0, bottom: 0 }, h: 28, px: 4, py: 2, fill: "surface-1", revealOnHover: wheel.reveal() }), [
          actions(job, { detail: true, compact: true, cornerHeart: hasHeartTile(job) }),
        ]),
      );
      if (hasHeartTile(job)) {
        overlays.push(heartButton(job));
      }
    }
    const tile = ui.box(
      clean({
        key: "job:" + jobKey(job) + (single ? "#" + index : ""),
        w: size,
        h: h,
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
        label: play && job.state === "completed" ? playLabelOf(isSound(kind) ? audioState(songOf(job)) : { status: "idle" }) : undefined,
        help: job.model || label,
        onPress: play && job.state === "completed" ? play : undefined,
        onHover: onHover,
      }),
      [thumb].concat(overlays),
    );
    if (!pendingDelete.has(jobKey(job))) {
      return tile;
    }
    return ui.box({ w: size, h: h, radius: 12, clip: true, key: "tile:" + jobKey(job) + (single ? "#" + index : "") }, [
      tile,
      gridDeleteOverlay(job, size, h),
    ]);
  }

  function listThumb(job, kind) {
    if (job.state === "watching") {
      // A rim of cells around the percentage keeps the progress visible in a dense row too.
      const info = progressNow(job);
      return ui.box({ w: 48, h: 48, radius: 10, fill: "surface-2", clip: true }, [
        ...(chatStyle() === "card" ? revealLayers(job, 48, 48, info, 7, { rx: 21, ry: 11 }) : inline.tile(chatStyle(), job, 48, 48, info.percent, { rx: 21, ry: 11 })),
        ui.col({ pin: { left: 0, top: 0 }, w: 48, h: 48, center: true }, [percentLabel(info, 11)]),
      ]);
    }
    if (job.state === "completed" && kind === "image") {
      const path = firstFile(job, IMAGE_EXT);
      const got = path ? imageFor(path) : null;
      if (got && got.id) {
        const label = job.prompt || job.model || T("panel.title", {}, "Nyx Studio");
        return pressable(
          ui.image({ image: got.id, w: 48, h: 48, fit: "cover", radius: 10, placeholder: "surface-2", label: label }),
          48,
          48,
          10,
          label,
          () => openLayer(job, 0),
        );
      }
    }
    // A song or a video plays from its tile, as it does from its card.
    return kindTile(kind, 48, playAction(job) || undefined, job.prompt || job.model, isSound(kind) ? audioState(songOf(job)) : undefined);
  }

  function listRow(job) {
    return wheel.tile(tileId(job), (onHover) => drawRowOf(job, onHover));
  }

  function drawRowOf(job, onHover) {
    const kind = kindOf(job);
    const word = T("panel.kind." + kind, {}, { image: "Image", video: "Video", music: "Song", speech: "Voice" }[kind]);
    const title = job.model || word;
    const end = job.state === "watching" ? now() : Number(job.finishedAt) || now();
    const ran = end - (Number(job.createdAt) || end);
    const cost = costOf(job);
    const meta = [job.state === "watching" || ran >= 1000 ? formatDuration(ran) : "", cost].filter(Boolean).join(" · ");
    const heading =
      job.state === "watching"
        ? ui.shimmer(title, { size: 12, color: "text-strong" })
        : ui.text("{1}", { size: 12, weight: "semibold", color: "text-strong", truncate: true, w: "full" }, title);
    const thumbKids = [listThumb(job, kind)];
    if (isSelectedJob(job)) {
      thumbKids.push(selectionBadge({ left: 2, top: 2 }, 16));
    }
    if (hasHeartTile(job)) {
      thumbKids.push(heartButton(job, 2));
    }
    const thumb = thumbKids.length > 1 ? ui.box({ w: 48, h: 48, radius: 10, clip: true }, thumbKids) : thumbKids[0];
    return ui.row(
      clean({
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
        onHover: onHover,
      }),
      [
        thumb,
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 2, role: "button", label: title, onPress: () => openDetail(job) }, [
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
        ...(job.state === "completed" && hasMenu ? [] : [statePill(job)]),
        actions(job, { detail: true, dense: true, cornerHeart: hasHeartTile(job) }),
      ],
    );
  }

  function listItem(job, width) {
    let row = listRow(job);
    const clip = clipOf(job);
    // A row is too small for a video: the one playing opens right under its row.
    if (clip && stage.idFor(clip.key, "panel") !== null) {
      const w = Math.min(720, width);
      row = ui.col({ w: "full", gap: 6, key: "clip:" + jobKey(job) }, [
        row,
        videoBox(job, clip.path, clip.src, w, mediaHeight(job.aspect, w, 9 / 16, 420), [job], 0, "panel"),
      ]);
    }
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
    // A new first row starts the list over at its top: a draft that waits for an answer is never left above the view.
    const first = rows.length > 0 ? opts.key(rows[0]) : "";
    const props = { w: "full", grow: 1, minH: 0, px: 12, pb: footPad, gap: opts.gap, key: name + ":" + first };
    const jobsIn = (row) => (row.places ? row.places.map((one) => one.tile.job) : [].concat(row));
    // A list with videos is a virtual one however short: only that one tells which rows are on screen.
    const clips = rows.some((row) => jobsIn(row).some((job) => clipOf(job) !== null));
    // A video scrolled out of sight stops.
    const seen = (from, to) => {
      const key = stage.on("panel");
      const at = key === "" ? -1 : rows.findIndex((row) => jobsIn(row).some((job) => key.startsWith(jobKey(job) + "#")));
      if (at >= 0 && to >= from && (at < from || at > to)) stage.stop();
    };
    if (covering && typeof deps.defer === "function") {
      return wheel.render(
        {
          name: name + ":" + first,
          w: opts.width,
          h: panelHeight,
          rows: rows,
          key: opts.key,
          version: (row) => near(() => opts.version(row)) + (opts.tiles && opts.tiles(row).some((id) => wheel.holds(id)) ? "|held" : ""),
          height: typeof opts.height === "function" ? opts.height : () => opts.height,
          exact: opts.exact === true,
          gap: opts.gap,
          px: 12,
          pb: footPad,
          build: (row) => drawRow(() => opts.build(row)),
          hit: opts.hit,
          seen: seen,
        },
        (part && part.row) || part || ((_key, _version, make) => make()),
      );
    }
    if ((opts.virtual || clips || rows.length > VIRTUAL_MIN_ROWS) && typeof ui.virtualList === "function") {
      const keys = rows.map(opts.key);
      return ui.virtualList(
        Object.assign(props, {
          count: rows.length,
          estimatedRowHeight: typeof opts.height === "function" ? opts.height(rows[0]) : opts.height,
          version: [name, opts.width].concat(keys).join("|"),
          rowVersions: rows.map(opts.version),
          rowKey: (index) => keys[index],
          renderRow: (index) => drawRow(() => opts.build(rows[index])),
          onVisibleRows: (event) => {
            if (!event) return;
            for (let i = Math.max(0, event.first - 2); i <= Math.min(rows.length - 1, event.last + 2); i += 1) {
              for (const job of jobsIn(rows[i])) for (const path of (job.files || []).slice(0, 9)) pictures.touch(path);
            }
            seen(event.first, event.last);
          },
        }),
      );
    }
    // The host has no ui.each: each row is its own nested Memo (keyed by the row's identity and version).
    const keep = part || ((_key, _version, make) => make());
    const nodes = rows.map((row) => keep("row-" + name + "-" + opts.key(row), opts.version(row), () => opts.build(row)));
    return ui.col(Object.assign(props, { scrollY: true }), nodes);
  }

  // A screen that is one piece: a job's detail, the styles, the showcase. With `step` the wheel goes from one to the next.
  // `hit` as in the lists, for one that has a picture with nothing to press but itself.
  function page(name, width, props, children, step, hit) {
    if (!covering || typeof deps.defer !== "function") return ui.frame(Object.assign({ w: "full", grow: 1, minH: 0, scrollY: true }, props), children);
    const inner = { w: "full" };
    const outer = { w: "full", grow: 1, minH: 0 };
    for (const key of Object.keys(props)) (key === "key" || key === "keys" || key === "onKey" ? outer : inner)[key] = props[key];
    return ui.frame(outer, [
      wheel.render(
        { name: name, w: width, h: panelHeight, rows: [name], key: () => name, version: () => "", height: () => panelHeight, exact: Boolean(step), build: () => ui.col(inner, children), step: step, hit: hit },
        (_key, _version, make) => make(),
      ),
    ]);
  }

  function isVirtual(count) {
    return count > VIRTUAL_MIN_ROWS && typeof ui.virtualList === "function";
  }

  const rowKeyOf = (job) => "job:" + jobKey(job);

  function cardsBody(jobs, width, part) {
    const cols = sideBySide(width, CARD_COL_W);
    const cardW = Math.max(220, Math.floor((width - 24 - 10 * (cols - 1)) / cols));
    // High enough for a 16:9 picture as wide as its card; a lone wide card stops at 320.
    const mediaH = Math.max(CARD_MEDIA_MAX_H, Math.min(cols > 1 ? Infinity : 320, Math.round((cardW - CARD_PAD * 2) * 0.5625)));
    return rowsBody(
      "cards",
      inRows(jobs, cols),
      {
        gap: 10,
        height: 300,
        width: width,
        key: (row) => rowKeyOf(row[0]),
        version: (row) => row.map((job) => cardVersion(job, width)).join(";"),
        build: (row) => abreast(row, cols, 10, (job) => card(job, cardW, mediaH, true)),
        tiles: (row) => row.map((job) => tileId(job)),
        hit: (row, x, y) => spot(row[Math.floor(x / (cardW + 10))], 0, y < mediaH),
      },
      part,
    );
  }

  // What a press on a tile does, for one that comes right after scrolling, when nothing has told which tile is there.
  // `at`: { x, y, w, h } of the pointer in the tile and of the tile. Its buttons are small icon ones, 24 points and 2 of
  // gap: the bar along the foot, the heart in one corner and the tick or full screen in the other.
  const EACH = 26;
  function spot(job, index, media, at, id) {
    if (!job) return null;
    const own = id || tileId(job);
    const out = { id: own, press: pressOf(job, index, media), plain: false };
    const clip = clipOf(job);
    if (!at || pendingDelete.has(jobKey(job)) || (clip !== null && stage.idFor(clip.key, "panel") !== null)) return out;
    const button = (group, i) => {
      const press = wheel.buttons(own, group)[i];
      return press === undefined ? null : { id: own, press: press, plain: false, button: true };
    };
    if (at.row) {
      const bar = wheel.buttons(own, "bar");
      const from = at.w - 8 - bar.length * EACH;
      if (at.x >= from) return button("bar", Math.min(bar.length - 1, Math.floor((at.x - from) / EACH))) || out;
      out.plain = at.x > 60 && at.x < from - 90;
      if (at.x < 60) out.press = pressOf(job, index, true);
      return out;
    }
    if (at.y >= at.h - 34 && at.x > at.w - 34) return button("heart", 0) || out;
    if (at.y >= at.h - 28) return button("bar", Math.floor((at.x - 4) / EACH)) || Object.assign(out, { press: null });
    if (at.y < 34 && at.x > at.w - 34) return button("corner", 0) || out;
    out.plain = true;
    return out;
  }

  function pressOf(job, index, media) {
    if (!media || job.state !== "completed") return () => openDetail(job, index);
    const clip = clipOf(job);
    if (clip) return () => stage.play(clip.key, clip.src, "panel") || openFile(clip.path);
    return kindOf(job) === "image" ? () => openLayer(job, index) : playAction(job);
  }

  function sideBySide(width, each) {
    return width >= COVERED_MIN_W ? Math.max(1, Math.floor(width / each)) : 1;
  }

  // The rows of a view, the same ones until its jobs or its columns change.
  let laidOut = null;
  function once(jobs, key, make) {
    if (!laidOut || laidOut.jobs !== jobs || laidOut.key !== key) laidOut = { jobs: jobs, key: key, rows: make() };
    return laidOut.rows;
  }

  function inRows(jobs, cols) {
    return once(jobs, "rows" + cols, () => rowsOf(jobs, cols));
  }

  function rowsOf(jobs, cols) {
    const rows = [];
    for (let i = 0; i < jobs.length; i += cols) rows.push(jobs.slice(i, i + cols));
    return rows;
  }

  function abreast(row, cols, gap, build) {
    return cols === 1 ? build(row[0]) : ui.row({ w: "full", gap: gap, align: "start" }, row.map(build));
  }

  function gridColumns(width) {
    return width >= GRID_MIN_W ? Math.max(3, Math.min(GRID_MAX_COLS, Math.floor(width / GRID_COL_W))) : 2;
  }

  // Height over width of a job's pictures as it was asked for: known before any of them is read.
  const askedRatio = (job) => (Number(job.aspect) > 0 ? Number(job.aspect) : 1);

  // The mosaic: every picture on its own, large ones among small ones (lib/mosaic.js). A row here is one of its blocks.
  function mosaicBody(jobs, width, part) {
    const cols = width < GRID_MIN_W ? 2 : Math.max(3, Math.min(8, Math.round(width / MOSAIC_COL_W)));
    const gap = 8;
    const inner = Math.max(200, width - 24);
    const colW = (inner - gap * (cols - 1)) / cols;
    const blocks = once(jobs, "mosaic" + width, () => mosaicBlocks(jobs, cols, colW, gap));
    return mosaicRows(blocks, width, gap, part);
  }

  function mosaicBlocks(jobs, cols, colW, gap) {
    const tiles = [];
    for (const job of jobs) {
      const count = job.state === "completed" && kindOf(job) === "image" ? imagesOf(job).length : 0;
      for (let i = 0; i < Math.max(1, count); i += 1) tiles.push({ job: job, index: i });
    }
    const pictured = (job) => !isSound(kindOf(job)) && (job.state === "completed" || isRunning(job));
    const ratios = tiles.map((tile) => (pictured(tile.job) ? askedRatio(tile.job) : 0));
    return mosaic.plan(ratios, cols).map((block) => {
      const plan = mosaic.arrange(block, ratios.slice(block.from, block.from + block.size), cols, colW, gap);
      // Whole points, the same on both sides.
      const places = plan.places.map((one) => {
        const x = Math.round(one.x);
        return { x: x, y: one.y, w: Math.round(one.x + one.w) - x, h: one.h, tile: tiles[block.from + one.i] };
      });
      return { height: plan.height, places: places };
    });
  }

  function mosaicRows(blocks, width, gap, part) {
    return rowsBody(
      "mosaic",
      blocks,
      {
        gap: gap,
        height: (block) => block.height,
        exact: true,
        width: width,
        virtual: true,
        key: (block) => "block:" + jobKey(block.places[0].tile.job) + "#" + block.places[0].tile.index,
        version: (block) => block.places.map((one) => jobKey(one.tile.job) + "#" + one.tile.index + "=" + [one.x, one.y, one.w].join() + cardVersion(one.tile.job, width, 9)).join(";"),
        build: (block) =>
          ui.box(
            { w: "full", h: block.height },
            block.places.map((one) => ui.box({ key: "mosaic:" + jobKey(one.tile.job) + "#" + one.tile.index, pin: { left: one.x, top: one.y }, w: one.w, h: one.h }, [gridTile(one.tile.job, one.w, one.h, one.tile.index)])),
          ),
        tiles: (block) => block.places.map((one) => tileId(one.tile.job, one.tile.index)),
        hit: (block, x, y) => {
          const one = block.places.find((place) => x >= place.x && x < place.x + place.w && y >= place.y && y < place.y + place.h);
          return one ? spot(one.tile.job, one.tile.index, true, { x: x - one.x, y: y - one.y, w: one.w, h: one.h }, tileId(one.tile.job, one.tile.index)) : null;
        },
      },
      part,
    );
  }

  // The showcase: one picture as large as the panel lets it be, and the others in a strip under it.
  function showcaseBody(jobs, width) {
    const items = showcaseItems(jobs);
    let at = items.findIndex((item) => item.key === showcaseKey);
    if (at < 0) at = 0;
    const item = items[at];
    const job = item.job;
    const kind = kindOf(job);
    const inner = Math.max(220, width - 24);
    const thumb = width >= GRID_MIN_W ? 72 : 52;
    const gap = 6;
    // Under the header (~120 pt, or ~156 pt when its chips take two rows): the picture, its line and the strip, all of it above what covers the foot.
    const h = Math.max(160, panelHeight - (width < 520 ? 156 : 120) - thumb - 28 - gap * 3 - footPad);
    const go = (to) => {
      if (items[to]) {
        showcaseKey = items[to].key;
        bumpLocal();
      }
    };
    let stage;
    const heart = hasHeartTile(job) ? heartButton(job) : null;
    const path = job.state === "completed" && kind === "image" ? imagesOf(job)[item.index] : "";
    if (path) {
      const large = imageFor(path, "full");
      const got = large && large.id && large.state.status === "loaded" ? large : imageFor(path) || {};
      const label = job.prompt || job.model || T("panel.title", {}, "Nyx Studio");
      const known = got.state && got.state.width > 0 && got.state.height > 0 ? got.state.height / got.state.width : Number(job.aspect) || 1;
      const w = Math.min(inner, Math.round(h / known));
      const tall = Math.min(h, Math.round(w * known));
      const light = got.id ? null : sweep(w, tall);
      stage = got.id
        ? pressable(ui.image({ image: got.id, w: w, h: tall, fit: "cover", radius: 12, placeholder: "surface-2", label: label }), w, tall, 12, label, () => openLayer(job, item.index))
        : ui.box({ w: w, h: tall, radius: 12, fill: "surface-2", clip: true }, light ? [light] : []);
      if (heart) {
        stage = ui.box({ w: w, h: tall, radius: 12, clip: true, hoverGroup: true }, [stage, heart]);
      }
    } else if (job.state === "completed" || job.state === "watching") {
      stage = media(job, Math.min(inner, Math.round(h * 1.6)), h);
      if (heart) {
        stage = ui.box({ w: "full", h: h, center: true, hoverGroup: true }, [stage, heart]);
      }
    } else {
      stage = cardAt(job, Math.min(inner, 420));
    }
    const arrow = (icon, word, to, pin) =>
      items[to]
        ? ui.box(clean({ pin: pin, w: 32, h: 32, radius: 10, fill: "surface-1", center: true, revealOnHover: wheel.reveal() }), [
            ui.iconButton({ icon: icon, variant: "ghost", size: "small", label: word, help: word, onPress: () => go(to) }),
          ])
        : null;
    const middle = Math.round(h / 2) - 16;
    const fits = Math.max(1, Math.floor((inner + gap) / (thumb + gap)));
    const from = Math.max(0, Math.min(items.length - fits, at - Math.floor(fits / 2)));
    const strip = items.slice(from, from + fits).map((one, i) => {
      const file = one.job.state === "completed" && kindOf(one.job) === "image" ? imagesOf(one.job)[one.index] : "";
      const got = file ? imageFor(file) : null;
      const on = from + i === at;
      const word = one.job.prompt || one.job.model || T("panel.kind." + kindOf(one.job), {}, KIND_FILTER_NAME[kindOf(one.job)]);
      return ui.box(
        { key: "strip:" + one.key, w: thumb, h: thumb, radius: 10, pad: 2, clip: true, fill: on ? "accent" : "surface-2", center: true, role: "button", label: word, help: word, cursor: "pointer", onPress: () => go(from + i) },
        [
          got && got.id
            ? ui.image({ image: got.id, w: thumb - 4, h: thumb - 4, fit: "cover", radius: 8, placeholder: "surface-2" })
            : ui.icon(KIND_ICON[kindOf(one.job)], { size: 18, color: "icon-weak" }),
        ],
      );
    });
    return page(
      "showcase",
      width,
      {
        key: "nyx-showcase",
        px: 12,
        pb: footPad,
        gap: gap,
        keys: ["ArrowLeft", "ArrowRight"],
        onKey: (event) => go(at + (event && event.keyName === "ArrowLeft" ? -1 : 1)),
      },
      [
        ui.box({ w: "full", h: h, center: true, hoverGroup: true }, [
          stage,
          arrow("chevron-left", T("panel.detail.previous", {}, "Previous"), at - 1, { left: 0, top: middle }),
          arrow("chevron-right", T("panel.detail.next", {}, "Next"), at + 1, { right: 0, top: middle }),
        ].filter(Boolean)),
        ui.row({ w: "full", h: 28, gap: 8, align: "center" }, [
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.text("{1}", { size: 12, color: "text-base", truncate: true, w: "full" }, job.prompt || job.model || ""),
          ]),
          ui.text("{1}", { size: 11, color: "text-weaker", noWrap: true, tabular: true }, at + 1 + " / " + items.length),
        ]),
        ui.row({ w: "full", h: thumb, gap: gap, justify: "center" }, strip),
      ],
      (by) => go(at + by),
    );
  }

  function showcaseItems(jobs) {
    const items = [];
    for (const job of jobs) {
      const count = job.state === "completed" && kindOf(job) === "image" ? imagesOf(job).length : 0;
      for (let i = 0; i < Math.max(1, count); i += 1) items.push({ key: jobKey(job) + "#" + i, job: job, index: i });
    }
    return items;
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
        exact: true,
        width: width,
        key: (row) => "row:" + jobKey(row[0]),
        version: (row) => row.map((job) => jobKey(job) + "=" + cardVersion(job, width, 1)).join(";"),
        build: (row) => ui.row({ w: "full", gap: gap }, row.map((job) => gridTile(job, size))),
        tiles: (row) => row.map((job) => tileId(job)),
        hit: (row, x, y) => spot(row[Math.floor(x / (size + gap))], 0, true, { x: x % (size + gap), y: y, w: size, h: size }),
      },
      part,
    );
  }

  function listBody(jobs, width, part) {
    const cols = sideBySide(width, LIST_COL_W);
    const each = Math.floor((width - 24 - 6 * (cols - 1)) / cols);
    return rowsBody(
      "list",
      inRows(jobs, cols),
      {
        gap: 6,
        height: 64,
        width: width,
        key: (row) => "list:" + jobKey(row[0]),
        version: (row) => row.map((job) => cardVersion(job, width, 1)).join(";"),
        build: (row) => abreast(row, cols, 6, (job) => (cols === 1 ? listItem(job, each) : ui.col({ key: "cell:" + jobKey(job), w: each }, [listItem(job, each)]))),
        tiles: (row) => row.map((job) => tileId(job)),
        hit: (row, x, y) => spot(row[Math.floor(x / (each + 6))], 0, false, { x: x % (each + 6), y: y, w: each, row: true }),
      },
      part,
    );
  }

  function filteredEmpty(choice) {
    const favoritesOnly = choice && choice.favoritesOnly === true;
    return ui.col({ w: "full", grow: 1, center: true, gap: 8, px: 24, py: 32 }, [
      ui.text(
        "{1}",
        { size: 12, color: "text-weak", wrap: true, textAlign: "center", w: "full" },
        favoritesOnly
          ? T("panel.empty.favorites", {}, "No favorites yet. Press the heart on a picture, a video or a song to mark it.")
          : T("panel.empty.filter", {}, "No jobs match this view."),
      ),
    ]);
  }

  // The jobs of a view and what is counted over them, once for each list the store gives.
  let picked = null;
  function selectOnce(list, sessionId, choice) {
    const key = sessionId + "\n" + JSON.stringify(choice);
    if (!picked || picked.list !== list || picked.key !== key || typeof deps.isFavorite === "function") {
      picked = Object.assign({ list: list, key: key }, selectJobs(list, sessionId, choice));
      picked.counts = kindCounts(picked.scoped);
      picked.running = picked.jobs.some(isRunning);
      picked.waiting = list.filter((job) => job.state === "approval");
      picked.sounds = picked.jobs.some((job) => isSound(kindOf(job)));
    }
    return picked;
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

  // A moment as the user reads it: the host's own format when it has one, local time otherwise.
  function dateText(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) {
      return "";
    }
    if (typeof deps.formatDate === "function") {
      try {
        const text = deps.formatDate(value);
        if (typeof text === "string" && text !== "") return text;
      } catch (err) {
        // The plain form below.
      }
    }
    const at = new Date(value);
    const two = (n) => String(n).padStart(2, "0");
    return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
  }

  const DETAIL_MEDIA_MAX_H = 560;
  // What stands over the picture of the detail: its padding, the row with Back, and the gap.
  const DETAIL_TOP = 56;
  const DETAIL_MEDIA_MIN_H = 280;
  const DETAIL_BACK = "nyx-detail-back";

  // One image of a job as a job of its own, for the actions that take whole jobs.
  function imageAlone(job, index) {
    const files = (job.files || []).filter((path) => IMAGE_EXT.test(baseName(path)));
    const artifacts = Array.isArray(job.artifacts) ? job.artifacts : [];
    if (files.length < 2 || files.length !== artifacts.length) return job;
    return Object.assign({}, job, { files: [files[index]], artifacts: [artifacts[index]] });
  }

  // Every photo and video of some jobs in their order, as the viewer walks through them.
  function mediaOf(jobs) {
    const out = [];
    for (const job of jobs || []) {
      const kind = job && job.state === "completed" ? kindOf(job) : "";
      if (kind !== "image" && kind !== "video") continue;
      const paths = (job.files || []).filter((path) => (kind === "video" ? VIDEO_EXT : IMAGE_EXT).test(baseName(path)));
      // Its file was not saved, or not yet: the provider's link plays.
      if (kind === "video" && paths.length === 0 && videoSourceFor(job, "") !== "") paths.push(videoSourceFor(job, ""));
      paths.forEach((path, i) => out.push({ key: jobKey(job), path: path, job: job, index: i, video: kind === "video" }));
    }
    return out;
  }

  // Opens the viewer at one photo; the arrows go on through the others of `jobs`. False when this host has none.
  // place "panel" is the layer over the gallery; anything else is the host's full-screen dialog.
  function view(jobs, job, index, moved, place) {
    const photos = mediaOf(jobs);
    const at = photos.findIndex((one) => one.key === jobKey(job) && one.index === index);
    return at >= 0 && viewer.open(photos, at, moved, place === "panel" ? "panel" : "dialog");
  }

  function followDetail(item) {
    detailKey = item.key;
    detailIndex = item.index;
    bumpLocal();
  }

  // The image of the detail: whole, and sharp once the large one is read; a press opens it in the viewer.
  function detailImage(job, path, inner, siblings, maxH) {
    const large = imageFor(path, "full");
    const small = imageFor(path);
    const got = large && large.id && large.state.status === "loaded" ? large : small && small.id ? small : large;
    if (!got) return missingTile(job, inner, true);
    const label = job.prompt || job.model || T("panel.title", {}, "Nyx Studio");
    const known = got.state && got.state.width > 0 && got.state.height > 0 ? got.state.height / got.state.width : Number(job.aspect) || 1;
    const h = Math.min(maxH || DETAIL_MEDIA_MAX_H, Math.round(inner * known));
    if (!got.id) {
      const light = sweep(inner, h);
      return ui.box({ w: inner, h: h, radius: 12, fill: "surface-2", clip: true }, light ? [light] : []);
    }
    // As wide as the picture itself, in the middle: no empty bars beside a tall one.
    const wide = Math.min(inner, Math.round(h / known));
    const frame = ui.box({ w: wide, h: h, radius: 12, clip: true, fill: "surface-2", hoverGroup: true }, [
      pressable(
        ui.image({ image: got.id, w: wide, h: h, fit: "contain", placeholder: "surface-2", label: label }),
        wide,
        h,
        12,
        label,
        () => view(siblings, job, detailIndex, followDetail) || openFile(path),
      ),
      fullButton(() => view(siblings, job, detailIndex, followDetail, "dialog") || openFile(path)),
    ]);
    return wide < inner ? ui.row({ w: inner, justify: "center" }, [frame]) : frame;
  }

  // The job's other images, to pick which one the detail is about.
  const filmSize = (count, inner) => Math.min(72, Math.floor((inner - 8 * (count - 1)) / count));
  function filmstrip(job, paths, inner) {
    const size = filmSize(paths.length, inner);
    return ui.row(
      { w: "full", gap: 8 },
      paths.map((path, i) => {
        const got = imageFor(path);
        const label = T("panel.detail.imageOf", { n: i + 1, count: paths.length }, `Image ${i + 1} of ${paths.length}`);
        return ui.box(
          clean({
            key: "film:" + i,
            w: size,
            h: size,
            radius: 10,
            pad: 2,
            clip: true,
            fill: i === detailIndex ? "accent" : "surface-2",
            role: "button",
            label: label,
            help: label,
            cursor: "pointer",
            onPress: () => {
              detailIndex = i;
              bumpLocal();
            },
          }),
          got && got.id ? [ui.image({ image: got.id, w: size - 4, h: size - 4, fit: "cover", radius: 8, placeholder: "surface-2" })] : [],
        );
      }),
    );
  }

  function usdText(usd) {
    return "$" + prices.money(usd);
  }

  function followupTitle(item) {
    return T(item.key, {}, item.title);
  }

  function sectionTitle(text, note) {
    return ui.row({ w: "full", gap: 8, align: "center" }, [
      ui.text("{1}", { size: 12, weight: "semibold", color: "text-strong", noWrap: true }, text),
      ...(note ? [ui.box({ grow: 1, shrink: true, minW: 0 }, [ui.text("{1}", { size: 11, color: "text-weaker", truncate: true, w: "full" }, note)])] : []),
    ]);
  }

  // The provider's follow-ups of this image. Each one becomes a draft with its price; none is sent from here.
  function followupSection(job) {
    const runFn = depCallback("followup");
    const items = runFn ? followups.list(job, detailIndex) : [];
    if (items.length === 0) return null;
    const run = (item) => {
      detailKey = "";
      try {
        runFn(job, detailIndex, item.id);
      } catch (err) {
        // The callback reports its own failures.
      }
    };
    const priced = (item) => (item.usd === null ? "" : "≈ " + usdText(item.usd));
    const main = items.filter((item) => item.main);
    const rest = items.filter((item) => !item.main);
    const buttons = main.map((item) =>
      ui.button(
        clean({
          key: "followup:" + item.id,
          text: followupTitle(item),
          icon: item.icon,
          variant: "neutral",
          size: "small",
          help: priced(item) || undefined,
          onPress: () => run(item),
        }),
      ),
    );
    if (rest.length > 0 && hasMenu) {
      const word = T("followup.more", {}, "More changes");
      buttons.push(
        ui.button({
          key: "followup-more",
          text: word,
          icon: "outline-chevron-down",
          variant: "ghost",
          size: "small",
          onPress: () =>
            openMenu(
              "followup-more",
              word,
              rest.map((item) => clean({ id: item.id, title: followupTitle(item), icon: item.icon, detail: priced(item) || undefined })),
              (id) => {
                const item = rest.find((one) => one.id === id);
                if (item) run(item);
              },
            ),
        }),
      );
    }
    return ui.col({ w: "full", gap: 8 }, [
      sectionTitle(T("followup.title", {}, "Continue this image"), T("followup.note", {}, "Price first, then you decide")),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, buttons),
    ]);
  }

  // The style of this job: its --sref code, to save it or to use it again.
  function styleSection(job) {
    if (!styles) return null;
    const style = sref.read(sref.promptOfJob(job));
    const files = (job.files || []).filter((path) => IMAGE_EXT.test(baseName(path)));
    if (!style.code || sref.normalizeVersion(style.sv) === null) return null;
    const saved = sref.savedOf(styles.rows(), style.code, style.sv);
    return ui.row({ w: "full", gap: 8, pad: 8, radius: 12, align: "center", fill: "surface-1", border: "border-weak" }, [
      ui.icon("appearance", { size: 16, color: "icon-base" }),
      ui.box({ grow: 1, shrink: true, minW: 0 }, [
        ui.text("{1}", { size: 12, weight: "medium", color: "text-strong", truncate: true, w: "full" }, saved ? saved.name : "--sref " + style.code),
      ]),
      saved
        ? ui.button({ text: T("styles.title", {}, "Midjourney styles"), variant: "ghost", size: "small", onPress: () => showStyles(true) })
        : ui.button({
            key: "nyx-style-keep",
            text: T("styles.keep", {}, "Save style"),
            variant: "neutral",
            size: "small",
            onPress: () => {
              const thumb = files[detailIndex] || files[0] || "";
              showStyles(true);
              styles.keep({ code: style.code, sv: style.sv, files: files }, thumb);
            },
          }),
    ]);
  }

  // A job on its own: the image whole, what can be done with it, the prompt and its facts. `siblings` are the jobs of
  // the view it was opened from, for the arrows.
  function detailView(job, width, siblings) {
    const inner = Math.max(220, width - 24);
    const kind = kindOf(job);
    const kindWord = T("panel.kind." + kind, {}, { image: "Image", video: "Video", music: "Song", speech: "Voice" }[kind]);
    const images = job.state === "completed" && kind === "image" ? (job.files || []).filter((path) => IMAGE_EXT.test(baseName(path))) : [];
    if (detailIndex >= images.length) detailIndex = 0;
    const filePath = images[detailIndex] || (job.files || []).find((path) => typeof path === "string" && path !== "") || "";
    const folderPath = filePath || job.folder || "";
    const alone = imageAlone(job, detailIndex);

    const at = (siblings || []).findIndex((one) => jobKey(one) === jobKey(job));
    const step = (icon, word, target) =>
      ui.iconButton(clean({ icon: icon, variant: "ghost", size: "small", disabled: !target, label: word, help: word, onPress: () => target && openDetail(target, 0) }));
    const backWord = T("panel.detail.back", {}, "Back");
    const fav = isFavoriteJob(job);
    const favWord = fav ? T("panel.action.unfavorite", {}, "Remove from favorites") : T("panel.action.favorite", {}, "Mark as favorite");
    const top = [ui.button({ key: DETAIL_BACK, text: backWord, icon: "arrow-left", variant: "ghost", size: "small", onPress: () => closeDetail() }), ui.spacer(), statePill(job)];
    if (at >= 0 && siblings.length > 1) {
      top.push(step("chevron-left", T("panel.detail.previous", {}, "Previous"), siblings[at - 1]), step("chevron-right", T("panel.detail.next", {}, "Next"), siblings[at + 1]));
    }
    top.push(ui.iconButton(clean({ icon: fav ? "heart-filled" : "heart", variant: "ghost", size: "small", pressed: fav, disabled: !favoriteCallback(), label: favWord, help: favWord, onPress: () => toggleFavoriteJob(job) })));

    const more = followupSection(job);
    // What cannot be done with this one is not offered: a failed job has no file to open or copy.
    const button = (word, icon, enabled, onPress, variant) =>
      enabled ? ui.button({ text: word, icon: icon, variant: variant || "ghost", size: "small", onPress: onPress }) : null;
    const buttons = [];
    if (canReuse(job)) {
      buttons.push(button(T("panel.action.reuse", {}, "Edit in Studio"), "edit", true, () => deps.reuse(job), "contrast"));
    }
    buttons.push(
      button(T("panel.detail.open", {}, "Open"), "open-file", Boolean(filePath), () => openFile(filePath)),
      button(T("panel.action.reveal", {}, "Show in folder"), "folder", Boolean(folderPath), () => reveal(folderPath)),
      // Repeat uses the sanitised retry snapshot kept on completed and failed jobs.
      button(T("panel.detail.repeat", {}, "Repeat"), "refresh", canRepeat(job), () => callDep("repeat", job)),
      // Midjourney varies the image itself, from its own section.
      ...(more ? [] : [button(T("panel.detail.vary", {}, "Vary"), "branch", Boolean(depCallback("vary") && job.state === "completed"), () => callDep("vary", alone))]),
      button(T("panel.detail.useReference", {}, "Use as reference"), "outline-photo", Boolean(depCallback("useAsReference") && isSelectableImage(alone)), () => callDep("useAsReference", [alone])),
      ...(depCallback("animate") && isSelectableImage(alone) && !(depCallback("followup") && followups.find(job, detailIndex, "animate")) ? [button(T("panel.detail.animate", {}, "Animate"), "outline-video", true, () => callDep("animate", alone))] : []),
    );
    if (depCallback("useAsStyle") && isSelectableImage(alone)) {
      buttons.push(button(T("styles.useImage", {}, "Use as style"), "appearance", true, () => callDep("useAsStyle", alone)));
    }
    buttons.push(button(T("panel.detail.copyPath", {}, "Copy path"), "outline-copy", Boolean(folderPath), () => copyText(folderPath, "panel.copiedPath", "Path copied")));

    const facts = [];
    const fact = (key, word, value) => {
      if (value) facts.push([key, word, value]);
    };
    fact("model", T("panel.fact.model", {}, "Model"), [providerName(job.provider), job.model || kindWord].filter(Boolean).join(" · "));
    fact("created", T("panel.fact.created", {}, "Created"), dateText(job.createdAt));
    const ran = (Number(job.finishedAt) || 0) - (Number(job.createdAt) || 0);
    fact("time", T("panel.fact.time", {}, "Took"), job.finishedAt && ran >= 3000 ? formatDuration(ran) : "");
    fact("cost", T("panel.fact.cost", {}, "Cost"), costOf(job));
    fact("options", T("panel.fact.options", {}, "Options"), approvalOptionsLine(job));
    const size = filePath ? pictures.original(filePath) : null;
    fact("size", T("panel.fact.size", {}, "Size"), size ? size.width + " × " + size.height : "");
    fact("file", T("panel.fact.file", {}, "File"), folderPath);

    const head = ui.row({ w: "full", gap: 4, align: "center" }, top);
    // At full screen the picture stands on the left and what is known about it beside it.
    const wide = width >= COVERED_MIN_W;
    const aside = 380;
    const pictureW = wide ? inner - aside - 20 : inner;
    // There it is as high as the panel leaves free, over the composer and its own strip.
    const film = images.length > 1 ? filmSize(images.length, pictureW) + 12 : 0;
    const pictureH = Math.max(DETAIL_MEDIA_MIN_H, panelHeight - DETAIL_TOP - film - footPad);
    const children = [];
    children.push(images.length > 0 ? detailImage(job, images[detailIndex], pictureW, siblings && siblings.length > 0 ? siblings : [job], wide ? pictureH : 0) : media(job, pictureW, wide ? pictureH : 320));
    if (images.length > 1) children.push(filmstrip(job, images, pictureW));
    const picture = wide ? children.splice(0) : [];
    if (more) children.push(more);
    children.push(ui.row({ w: "full", gap: 4, align: "center", wrap: true }, buttons.filter(Boolean)));
    const style = styleSection(job);
    if (style) children.push(style);
    if (job.state === "approval") children.push(ui.col({ w: "full", gap: 6 }, approvalParts(job, false)));
    if (job.prompt) {
      const copyWord = T("panel.detail.copyPrompt", {}, "Copy prompt");
      children.push(
        ui.col({ w: "full", gap: 6, pad: 10, radius: 12, fill: "surface-1", border: "border-weak" }, [
          ui.row({ w: "full", h: 24, align: "center" }, [
            ui.box({ grow: 1, shrink: true, minW: 0 }, [sectionTitle(T("studio.prompt", {}, "Prompt"))]),
            ui.iconButton({ key: "nyx-copy-prompt", icon: "outline-copy", variant: "ghost", size: "small", label: copyWord, help: copyWord, onPress: () => copyText(promptOf(job), "panel.copiedPrompt", "Prompt copied") }),
          ]),
          ui.text("{1}", { size: 12, color: "text-base", wrap: true, w: "full" }, promptOf(job)),
        ]),
      );
    }
    children.push(
      ui.col(
        { w: "full", gap: 5 },
        facts.map(([key, word, value]) =>
          ui.row({ key: "fact:" + key, w: "full", gap: 10, align: "start" }, [
            ui.box({ w: 72, shrink: false }, [ui.text("{1}", { size: 11, color: "text-weaker", noWrap: true }, word)]),
            ui.box({ grow: 1, shrink: true, minW: 0 }, [ui.text("{1}", { size: 11, color: "text-base", wrap: true, w: "full", tabular: true }, value)]),
          ]),
        ),
      ),
    );
    // The arrow keys go through the images of this job, and on to the job before or after it.
    const photos = mediaOf(siblings && siblings.length > 0 ? siblings : [job]);
    const here = photos.findIndex((one) => one.key === jobKey(job) && one.index === detailIndex);
    const onKey = (event) => {
      const target = photos[here + (event && event.keyName === "ArrowLeft" ? -1 : 1)];
      if (here >= 0 && target) followDetail(target);
    };
    const open = images.length > 0 ? () => view(siblings && siblings.length > 0 ? siblings : [job], job, detailIndex, followDetail) : null;
    const hit = (_row, x, y) => (wide && open && x < pictureW && y > DETAIL_TOP && y < DETAIL_TOP + Math.min(pictureH, pictureW * 0.5) ? { id: "detail", press: open, plain: x > 60 && x < pictureW - 60 } : { id: "", press: null, plain: false });
    return page("detail:" + jobKey(job), width, { px: 12, pt: 12, pb: footPad, gap: 12, key: "detail", keys: ["ArrowLeft", "ArrowRight"], onKey: onKey }, [
      head,
      ...(wide ? [ui.row({ w: "full", gap: 20, align: "start" }, [ui.col({ w: pictureW, gap: 12 }, picture), ui.col({ w: aside, gap: 12 }, children)])] : children),
    ], undefined, hit);
  }

  // The discreet bar shown while images are selected: how many, and the deps-only reference/edit actions
  // (disabled until the integration passes useAsReference(jobs) / edit(jobs) in), plus clearing the selection.
  function selectionBar(list) {
    const jobs = selectedJobs(list);
    const referenceFn = depCallback("useAsReference");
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
    const still = part || ((_key, first, second) => (second || first)());
    const { prefs, scope, scoped, jobs } = selected || selectJobs(list, sessionId, choice);
    const counts = (selected && selected.counts) || kindCounts(scoped);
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
    galleryJobs = jobs;
    const own = detailJob || (stylesOpen && styles);
    let body;
    if (stylesOpen && styles && !detailJob) {
      body = styles.render(list, width, footPad, page);
    } else if (detailJob) {
      body = detailView(detailJob, width, jobs);
    } else if (list.length === 0) {
      body = emptyState();
    } else if (scoped.length === 0) {
      body = sessionEmpty(list.length);
    } else if (jobs.length === 0) {
      body = filteredEmpty(prefs);
    } else if (prefs.view === "grid") {
      body = gridBody(jobs, width, still);
    } else if (prefs.view === "mosaic") {
      body = mosaicBody(jobs, width, still);
    } else if (prefs.view === "showcase") {
      body = showcaseBody(jobs, width);
    } else if (prefs.view === "list") {
      body = listBody(jobs, width, still);
    } else {
      body = cardsBody(jobs, width, still);
    }
    if (jobs.length === 0 && !own) wheel.close();
    // The detail and the styles are screens of their own, with their own way back.
    const children = own ? [] : [still("head", () => header(scoped, prefs, scope, counts, sessionId))];
    // Never hide pending approval drafts behind a stale kind/state/favorites filter or grid/list view:
    // pin them right under the header so Generate / Cancel are always one click away.
    if (!own) {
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
    if (!own && selectedKeys.size > 0) {
      children.push(still("selection", () => selectionBar(list)));
    }
    // The picture pressed goes away with the list: the keyboard passes to the detail, so its arrow keys work at once.
    children.push(own ? body : ui.frame({ key: "nyx-list", w: "full", grow: 1, minH: 0, focusReturn: DETAIL_BACK }, [body]));
    // The layer is drawn last, over the gallery, which stays below with its scroll position.
    if (viewer.mode() === "panel") {
      const layer = viewer.render("panel");
      if (layer) children.push(layer);
    }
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
      if (peek && !pictures.has(path)) {
        states.push("-");
      } else {
        const got = pictures.get(path, "", peek);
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
    const before = pictures.count();
    const node = build();
    if (pictures.count() !== before && !redrawAsked && typeof deps.defer === "function") {
      redrawAsked = true;
      deps.defer(0, () => {
        redrawAsked = false;
        refresh();
      });
    }
    return node;
  }

  // A row that is being drawn: its pictures are in use, and its version asks for them as they come.
  function near(make) {
    const before = peekImages;
    peekImages = false;
    try {
      return make();
    } finally {
      peekImages = before;
    }
  }

  function sourceKey(job) {
    const path = sourceOf(job);
    if (!path || (peekImages && !pictures.has(path))) return "";
    const got = pictures.get(path, "", peekImages);
    return !got ? "x" : got.pending ? "p" : got.state.status;
  }

  function posterKey(job) {
    const path = firstFile(job, VIDEO_EXT);
    if (!path || !pictures.has(path)) return "";
    const got = pictures.get(path, "", peekImages);
    return !got ? "x" : got.pending ? "p" : got.state.status;
  }

  // The host tells whether a video could not be played; the card then offers to open it instead.
  function videoKey(job) {
    if (job.state !== "completed" || kindOf(job) !== "video" || !images || typeof images.VideoFailed !== "function") {
      return "";
    }
    const src = videoSourceFor(job, firstFile(job, VIDEO_EXT));
    const playing = (job.files || []).map((_path, i) => stage.tick(jobKey(job) + "#" + i)).join("");
    return playing + "@" + src + (src !== "" && videoFailed(src) ? "novideo" : "") + posterKey(job);
  }

  // A card is rebuilt when its job changes, its image lands, or (while it runs) the clock moves. The jobId is
  // part of it: approving a draft keeps the entry but swaps the draft id for the provider's real one.
  // What a job says of itself: read once, since a changed job is always another object.
  const ownVersions = new WeakMap();
  function ownVersion(job) {
    let own = ownVersions.get(job);
    if (own !== undefined) return own;
    own = [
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
      job.model || "",
      job.prompt || "",
      job.aspect || "",
      job.createdAt || 0,
    ].join("|");
    ownVersions.set(job, own);
    return own;
  }

  function cardVersion(job, width, imageLimit, beat) {
    return [
      ownVersion(job),
      isRunning(job) ? Math.floor(now() / (beat || 50)) : 0,
      job.state === "approval" ? approvalCostLine(job) + balanceNoticeOf(job) + sourceKey(job) : "",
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
  // The panel's height, what its lists leave free at their end, and the picture the showcase is on.
  let panelHeight = 700;
  let footPad = LIST_PAD;
  let showcaseKey = "";

  function render(view, props) {
    pictures.begin();
    look = lookNow();
    try {
      return renderPanel(view, props);
    } finally {
      pictures.end();
    }
  }

  let prunedList = null;
  let prunedStyles = "";
  function renderPanel(view, props) {
    const list = deps.watcher ? deps.watcher.list() : [];
    const styled = styles ? styles.version() : "";
    if (list !== prunedList || styled !== prunedStyles || stylesOpen) {
      prunedList = list;
      prunedStyles = styled;
      pictures.prune(list, styles ? styles.pictures(list) : []);
    }
    field.sweep();
    // A closed panel takes its layer away; the video's place ends it too through deps.panelVisible.
    if (viewer.mode() === "panel" && typeof deps.panelVisible === "function" && deps.panelVisible() === false) {
      viewer.dismissPanel();
    }
    const width = Math.floor((props && props.width) || 360);
    panelHeight = Math.floor((props && props.height) || 700);
    layerWidth = width;
    const windowWidth = typeof deps.windowWidth === "function" ? deps.windowWidth() : 0;
    covering = windowWidth > 0 && width > windowWidth * COVERED_SHARE;
    if (!covering) wheel.close();
    wheel.pause(viewer.mode() === "panel");
    footPad = width >= COVERED_MIN_W || (windowWidth > 0 && width > windowWidth * COVERED_SHARE) ? COVERED_PAD : LIST_PAD;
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
    const selected = selectOnce(list, sessionId, choice);
    const detail = detailKey ? list.filter((job) => jobKey(job) === detailKey) : [];
    const shown = detail.length > 0 ? detail : selected.jobs;
    const running = detail.length > 0 ? detail.some(isRunning) : selected.running;
    if (running && typeof deps.ensureTicker === "function") {
      deps.ensureTicker();
    }
    // Computing the key starts image reads. Only touch files this view can draw, newest first.
    const limit = choice.view === "mosaic" || choice.view === "showcase" ? 9 : choice.view === "cards" || detail.length > 0 ? 4 : 1;
    const across = choice.view === "grid" ? gridColumns(width) : sideBySide(width, choice.view === "list" ? LIST_COL_W : CARD_COL_W);
    const rows = Math.ceil(selected.jobs.length / across);
    peekImages = detail.length === 0 && (choice.view === "mosaic" || choice.view === "showcase" || isVirtual(rows));
    // In a long list, what changed among the pictures it has asked for and the video that is playing says it all.
    const onStage = stage.on("panel");
    let media = peekImages
      ? pictures.stamp() + (onStage === "" ? "" : stage.tick(onStage) + stage.hasFailed(onStage))
      : shown.map((job) => imageKey(job, limit, false) + videoKey(job)).join(";");
    if (detail.length > 0) {
      const large = (detail[0].files || []).filter((path) => IMAGE_EXT.test(baseName(path)))[detailIndex];
      const got = large && detail[0].state === "completed" ? imageFor(large, "full") : null;
      media += "/" + (got ? (got.pending ? "p" : got.state.status) : "x");
    }
    const styling = Boolean(stylesOpen && styles && detail.length === 0);
    // Another view, picture, filter, search or session: whatever played there has gone from the screen.
    const screen = [choice.view, choice.kind, choice.scope, choice.state, choice.favoritesOnly, choice.search, choice.preset, sessionId, detailKey + "#" + detailIndex, styling, choice.view === "showcase" ? showcaseKey : ""].join("|");
    if (screen !== screenDrawn) {
      if (screenDrawn !== "") {
        if (viewer.mode() === "panel") viewer.dismissPanel();
        if (stage.on("panel") !== "") stage.dispose();
      }
      screenDrawn = screen;
    }
    if (choice.view === "showcase" && detail.length === 0 && !styling && selected.jobs.length > 0) {
      const items = showcaseItems(selected.jobs);
      const item = items.find((one) => one.key === showcaseKey) || items[0];
      const path = item.job.state === "completed" && kindOf(item.job) === "image" ? imagesOf(item.job)[item.index] : "";
      const got = path ? imageFor(path, "full") : null;
      media += "/" + (got ? (got.pending ? "p" : got.state.status) : "x");
    }
    if (styling) {
      media = styles.pictures(list).map((path) => {
        const got = imageFor(path);
        return got ? (got.pending ? "p" : got.state.status) : "x";
      }).join("");
    }
    const base = [
      deps.changed ? deps.changed.Version() : 0,
      width,
      footPad,
      covering ? "full" : "",
      choice.view === "showcase" || covering ? panelHeight : "",
      look,
      choice.view + "/" + choice.kind + "/" + choice.scope + "/" + choice.state + "/" + (choice.favoritesOnly ? "fav" : "") + "/" + choice.search,
      detailKey + "#" + detailIndex,
      styling ? "styles|" + styles.version() : "",
      fields.versionOf([searchEditorObj]),
      localVersion,
      viewer.version(),
      sessionId,
      selected.waiting.map((job) => approvalCostLine(job) + balanceNoticeOf(job)).join(""),
    ].join("|");
    if (deps.scroll) deps.scroll.Version();
    const sounding = detail.length > 0 || selected.sounds ? shown.map(audioKey).join("") : "";
    const version = [base, wheel.version(), (running || sounding !== "") && deps.clock ? deps.clock.Version() : 0, media, sounding].join("|");
    if (view && typeof view.Memo === "function") {
      // The clock is in the root version, but what does not move with it keeps its own (`part`) and is not rebuilt.
      // part(key, make) caches on base; part(key, extraVersion, make) adds the piece's own version (row cards).
      const part = (key, makeOrExtra, maybeMake) =>
        typeof maybeMake === "function"
          ? view.Memo("nyx-panel-" + key, base + "|" + makeOrExtra, maybeMake)
          : view.Memo("nyx-panel-" + key, base, makeOrExtra);
      // A row of the full screen moves with the scroll and with what lands around it: only its own version counts.
      const rowBase = [width, covering, look, localVersion, selectedKeys.size > 0, choice.view].join("|");
      part.row = (key, version, make) => view.Memo("nyx-panel-" + key, rowBase + "|" + version, make);
      return view.Memo("nyx-panel", version, () => build(list, width, sessionId, choice, selected, part));
    }
    return build(list, width, sessionId, choice, selected);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The chat's code block: a fenced "nyx-media" block draws the same card as the side panel, at a fixed width.

  // The generation of the chat under the pointer: its buttons are drawn only then, or they would take the line's room.
  let pointed = "";
  function isPointed(job) {
    return pointed === jobKey(job);
  }

  // A finished job in the chat is one quiet line: the agent shows the files itself (Rune draws the images it reads
  // as its own gallery), so the card does not repeat them. Model, provider, run time, cost, file count, folder.
  function compactDone(job, openFull, quiet) {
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
    if (openFull) {
      const detailWord = T("panel.action.detail", {}, "Details");
      const buttons = [
        ui.button({ text: T("viewer.full", {}, "Full screen"), icon: "outline-maximize", variant: "ghost", size: "small", onPress: openFull }),
        ...(depCallback("showPanel")
          ? [ui.iconButton({ icon: "layout-right", variant: "ghost", size: "small", label: detailWord, help: detailWord, onPress: () => showDetail(job, 0) })]
          : []),
        ui.iconButton({ icon: "folder", variant: "ghost", size: "small", label: T("panel.action.reveal", {}, "Show in folder"), help: T("panel.action.reveal", {}, "Show in folder"), onPress: () => reveal(firstFile) }),
      ];
      return ui.row({ key: "said", w: "full", h: 26, gap: 4, align: "center" }, [
        ui.box({ grow: 1, shrink: true, minW: 0, clip: true }, [ui.text("{1}", { size: 12, color: "text-weak", truncate: true, w: "full" }, parts.slice(0, -1).join(" · "))]),
        ...(canSaveAgainJob(job) ? [saveAgainButton(job)] : []),
        ...(quiet ? (isPointed(job) ? [ui.row({ key: "do", gap: 4, align: "center", shrink: false }, buttons)] : []) : buttons),
      ]);
    }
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

  // The job's detail in the side panel, from anywhere else.
  function showDetail(job, index) {
    openDetail(job, index);
    const show = depCallback("showPanel");
    if (show) show();
  }

  function notFoundRow() {
    return ui.row({ pad: 10, gap: 8, radius: 10, align: "center", fill: "surface-2", key: "card-missing" }, [
      ui.icon("outline-hexagonal-warning", { size: 14, color: "icon-weak" }),
      ui.text("{1}", { size: 12, color: "text-weak" }, T("panel.code.notFound", {}, "Job not found in this app")),
    ]);
  }

  // The photos of a finished job in the chat, as many across as their shape allows, and one line about them.
  function chatGallery(job, jobs, style) {
    const paths = (job.files || []).filter((path) => IMAGE_EXT.test(baseName(path)));
    // The photos' own shape once one is read: not every job says it.
    const first = imageFor(paths[0]);
    const real = first && first.id && first.state.width > 0 && first.state.height > 0 ? first.state.height / first.state.width : job.aspect;
    const room = inlineMod.plan(paths.length, clampAspect(real, 1));
    const tall = room.tall;
    const across = room.across;
    const quiet = style !== "card";
    const label = job.prompt || job.model || T("panel.title", {}, "Nyx Studio");
    const cell = (path, i) => {
      const got = imageFor(path);
      const word = paths.length > 1 ? T("panel.detail.imageOf", { n: i + 1, count: paths.length }, `Image ${i + 1} of ${paths.length}`) : label;
      const inside = got && got.id
        ? [ui.image({ image: got.id, w: "full", h: "full", fit: "cover", label: word })]
        : got
          ? []
          : [ui.icon("outline-hexagonal-warning", { size: 18, color: "status-warning" })];
      return ui.box(
        {
          key: "chat-photo:" + i, grow: 1, w: Math.floor(100 / across) + "%", shrink: true, minW: 0, aspect: 1 / tall, radius: 10, clip: true, center: true, fill: "surface-2",
          role: "button", label: word, cursor: "pointer", hoverGroup: true, onPress: () => view(jobs, job, i) || openFile(path),
        },
        inside.concat([fullButton(() => view(jobs, job, i, null, "dialog") || openFile(path))]),
      );
    };
    const rows = [];
    for (let i = 0; i < paths.length; i += across) {
      const row = paths.slice(i, i + across).map((path, n) => cell(path, i + n));
      while (row.length < across) row.push(ui.box({ grow: 1, w: Math.floor(100 / across) + "%", shrink: true, minW: 0 }, []));
      rows.push(ui.row({ w: "full", gap: 6 }, row));
    }
    const line = compactDone(job, () => view(jobs, job, 0, null, "dialog") || openFile(paths[0]), quiet);
    if (!quiet) return ui.col({ key: "chat-gallery:" + jobKey(job), w: "full", maxW: room.maxW, gap: 6 }, rows.concat([line]));
    const photos = ui.col({ key: "photos", w: "full", gap: 6 }, rows);
    const at = arrivals.get(jobKey(job));
    return inlineFrame(job, room.maxW, [at === undefined ? photos : inline.arriving(style, job, room, photos, now() - at), line]);
  }

  // The videos of a finished job in the chat: each plays in its place, and over the whole screen.
  function chatVideos(job, jobs, style) {
    const clips = mediaOf([job]).filter((one) => videoSourceFor(job, one.path) !== "" && !videoFailed(videoSourceFor(job, one.path)));
    if (clips.length === 0 || typeof ui.video !== "function") return cardAt(job, CHAT_CARD_WIDTH);
    const tall = clampAspect(job.aspect, 9 / 16);
    const quiet = style !== "card";
    const maxW = tall > 1.15 ? 280 : CODE_BLOCK_WIDTH;
    const nodes = [
      ...clips.map((one) =>
        ui.box({ key: "chat-video:" + one.index, w: "full", aspect: 1 / tall }, [videoBox(job, one.path, videoSourceFor(job, one.path), "full", "full", jobs, one.index, "chat")]),
      ),
      compactDone(job, () => view(jobs, job, 0, null, "dialog") || openFile(clips[0].path), quiet),
    ];
    return quiet ? inlineFrame(job, maxW, nodes) : ui.col({ key: "chat-videos:" + jobKey(job), w: "full", maxW: maxW, gap: 6 }, nodes);
  }

  // The one frame a generation keeps in the chat from its request to its pictures, so what changes inside can fade.
  // A draft keeps its own id when the provider gives the job another.
  function inlineFrame(job, maxW, children) {
    const onHover = (event) => {
      const next = event && event.entered === false ? "" : jobKey(job);
      // Leaving one after entering another must not undo the new one.
      if (next === pointed || (next === "" && pointed !== jobKey(job))) return;
      pointed = next;
      bumpLocal();
    };
    return ui.col({ key: "nyx-inline:" + job.provider + ":" + (job.draftId || job.jobId), w: "full", maxW: maxW, gap: 6, onHover: onHover }, children);
  }

  // The room its files will take, before there are any.
  function inlineRoom(job) {
    if (kindOf(job) === "video") {
      const tall = clampAspect(job.aspect, 9 / 16);
      return { count: 1, across: 1, maxW: tall > 1.15 ? 280 : CODE_BLOCK_WIDTH, tall: tall };
    }
    const list = deps.watcher && typeof deps.watcher.list === "function" ? deps.watcher.list() : [];
    return inlineMod.plan(inlineMod.countOf(job, list), clampAspect(job.aspect, 1));
  }

  function detailsButton(job) {
    const word = T("panel.action.detail", {}, "Details");
    return depCallback("showPanel")
      ? [ui.iconButton({ key: "details", icon: "layout-right", variant: "ghost", size: "small", label: word, help: word, onPress: () => showDetail(job, 0) })]
      : [];
  }

  function inlineRunning(job, style) {
    const kind = kindOf(job);
    // Sound has no picture to keep a place for: one line, whatever the design.
    const look = isSound(kind) ? "line" : style;
    const info = job.state === "completed" ? { percent: 100, measured: true } : progressNow(job);
    const words = percentText(info);
    const room = inlineRoom(job);
    const area = inline.waiting(look, job, room, info.percent, words);
    const label = [ui.shimmer(skeletonLabel(kind, job), { size: 13, color: "text-weak" })];
    const line = ui.row({ key: "said", w: "full", h: 26, gap: 8, align: "center" }, [
      ...(look === "line" ? [inline.mark(info.percent)] : []),
      ui.box({ key: "label", grow: 1, shrink: true, minW: 0, clip: true }, label),
      ...(isPointed(job) ? [ui.row({ key: "do", gap: 2, align: "center", shrink: false }, [...detailsButton(job), actions(job, { shown: true })])] : []),
      ...(look === "outline" ? [] : [ui.text("{1}", { key: "percent", size: 12, color: "text-strong", tabular: true, noWrap: true }, words)]),
      ui.text("{1}", { key: "time", size: 12, color: "text-weaker", tabular: true, noWrap: true }, formatDuration(Math.max(0, now() - job.createdAt))),
    ]);
    return inlineFrame(job, look === "line" || look === "thumbs" ? CODE_BLOCK_WIDTH : Math.max(280, room.maxW), (area ? [area] : []).concat([line]));
  }

  // A draft in the chat: no picture and no frame, but every word of what would be sent, as in the card.
  function inlineApproval(job) {
    const kind = kindOf(job);
    const source = sourceOf(job);
    const got = source ? imageFor(source) : null;
    const whole = promptOf(job);
    const options = approvalOptionsLine(job, true);
    const preset = approvalPresetLine(job);
    const cost = estimatedCostOf(job);
    const balance = balanceNoticeOf(job);
    const small = (key, color, text) => ui.text("{1}", { key: key, size: 12, color: color, wrap: true, w: "full", tabular: true }, text);
    const ask = { image: "Generate this image?", video: "Generate this video?", music: "Generate this song?", speech: "Generate this voice?" };
    // One closed box: the question, what would be sent, and the price beside the button that spends it.
    return inlineFrame(job, CODE_BLOCK_WIDTH, [
      ui.col({ key: "ask", w: "full", pad: 14, gap: 10, radius: 12, fill: "surface-1", border: "border-base" }, [
        ui.row({ key: "said", w: "full", gap: 8, align: "center" }, [
          got && got.id ? ui.image({ image: got.id, w: 32, h: 32, fit: "cover", radius: 6, label: job.prompt || job.model }) : ui.icon(KIND_ICON[kind], { size: 16, color: "icon-base" }),
          ui.box({ grow: 1, shrink: true, minW: 0, clip: true }, [ui.text("{1}", { size: 14, weight: "semibold", color: "text-strong", truncate: true, w: "full" }, T("panel.approval.ask." + kind, {}, ask[kind] || ask.image))]),
          ...detailsButton(job),
        ]),
        ...(job.prompt ? [ui.box({ key: "prompt", w: "full", maxH: PROMPT_LINES * 19, clip: true }, [ui.text("{1}", { size: 13, lineHeight: 19, color: "text-base", wrap: true, w: "full" }, job.prompt)])] : []),
        ...(whole.length > PROMPT_SHOWN
          ? [ui.row({ key: "whole", w: "full" }, [ui.button({ text: T("panel.approval.readAll", { count: whole.length }, `Read all ${whole.length} characters`), variant: "outline", size: "small", onPress: () => openDetail(job) })])]
          : []),
        ui.col({ key: "what", w: "full", gap: 4 }, [
          small("model", "text-base", [job.model || kind, providerName(job.provider)].join(" · ")),
          ...(options ? [small("options", "text-weak", options)] : []),
          ...(preset ? [small("preset", "text-weak", preset)] : []),
          ...referenceRows(job),
        ]),
        ...(balance ? [small("balance", "status-warning", balance)] : []),
        ui.box({ key: "rule", w: "full", h: 1, fill: "border-weak" }, []),
        ui.row({ key: "decide", w: "full", gap: 8, align: "center" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
            ui.text("{1}", { size: 14, weight: "semibold", color: "text-strong", tabular: true, wrap: true, w: "full", help: approvalCostLine(job) }, cost ? "≈ " + cost : approvalCostLine(job)),
            ui.text("{1}", { size: 11, color: "text-weak", wrap: true, w: "full" }, T("panel.approval.note", {}, "Nothing is charged until you press Generate.")),
          ]),
          ...approvalButtons(job),
        ]),
      ]),
    ]);
  }

  // Anything that ended without its files: what happened in plain words, and what can be done.
  function inlineProblem(job) {
    const failed = job.state !== "cancelled" && job.state !== "stopped" && job.state !== "completed";
    // The note of an unconfirmed one already says all of it.
    const said = job.state === "completed" || job.state === "unknown" ? "" : trouble.words(job, T);
    const detail = trouble.read(job).code ? trouble.detail(job.error) : "";
    const note = noteOf(job);
    const help = troubleButton(job);
    return inlineFrame(job, CODE_BLOCK_WIDTH, [
      ui.row({ key: "said", w: "full", gap: 8 }, [
        ui.box({ key: "icon", pt: 3, shrink: false }, [ui.icon(failed ? "outline-hexagonal-warning" : KIND_ICON[kindOf(job)], { size: 14, color: job.state === "failed" ? "status-danger" : failed ? "status-warning" : "icon-weak" })]),
        ui.col({ key: "words", grow: 1, shrink: true, minW: 0, gap: 3 }, [
          ui.text("{1}", { size: 13, color: "text-base", wrap: true, w: "full" }, [stateWord(job.state), said].filter(Boolean).join(" · ")),
          ...(detail ? [ui.text("{1}", { size: 11, color: "text-weaker", wrap: true, w: "full", maxH: 32 }, detail)] : []),
          ...(note ? [ui.text("{1}", { size: 11, color: "text-weaker", wrap: true, w: "full" }, note)] : []),
          ...(help ? [help] : []),
        ]),
        // What helps after a failure is not hidden until the pointer comes.
        ui.row({ key: "do", gap: 2, shrink: false }, [
          ...(canRetryJob(job) ? [ui.button({ key: "retry", text: T("panel.action.retry", {}, "Retry generation"), variant: "ghost", size: "small", onPress: () => callJobCallback("retry", job) })] : []),
          ...(canSaveAgainJob(job) ? [saveAgainButton(job)] : []),
          ...detailsButton(job),
        ]),
      ]),
    ]);
  }

  // The files of a job that has just finished are still on their way: being saved, or being read.
  const LANDING_MS = 60000;
  function landing(job) {
    if (job.state !== "completed" || now() - (Number(job.finishedAt) || 0) > LANDING_MS) return false;
    if (!(job.files || []).length) return job.saveState === "saving" || job.saveState === "retrying";
    return kindOf(job) === "image" && (job.files || []).filter((path) => IMAGE_EXT.test(baseName(path))).some((path) => (imageFor(path) || {}).pending === true);
  }

  // The jobs seen running here whose pictures have just landed, and since when: only those get the change drawn. A chat
  // opened later shows its pictures at once.
  const seenRunning = new Set();
  const arrivals = new Map();
  let tickAsked = false;
  function arrivalVersion(job, style) {
    const key = jobKey(job);
    if (style === "card" || kindOf(job) !== "image") return "";
    if (isRunning(job)) {
      if (seenRunning.size > 200) seenRunning.clear();
      seenRunning.add(key);
      return "";
    }
    if (!seenRunning.has(key)) return "";
    if (job.state !== "completed") {
      seenRunning.delete(key);
      return "";
    }
    if (landing(job)) return "";
    if (!arrivals.has(key)) arrivals.set(key, now());
    const ms = now() - arrivals.get(key);
    if (typeof deps.tick !== "function" || ms >= inlineMod.WARM_MS + (isReducedMotion() ? 0 : inlineMod.LAND_MS)) {
      arrivals.delete(key);
      seenRunning.delete(key);
      return "";
    }
    if (!tickAsked) {
      tickAsked = true;
      deps.defer(8, () => {
        tickAsked = false;
        deps.tick();
      });
    }
    return "in" + ms;
  }

  function inlineJob(job, jobs, style) {
    const kind = kindOf(job);
    if (isRunning(job) || landing(job)) return inlineRunning(job, style);
    if (job.state === "approval") return inlineApproval(job);
    if (job.state !== "completed") return inlineProblem(job);
    if (kind === "video" && videoSourceFor(job, firstFile(job, VIDEO_EXT)) !== "") return chatVideos(job, jobs, style);
    if (isSound(kind) && (job.files || []).length > 0) {
      return inlineFrame(job, CODE_BLOCK_WIDTH, [musicDone(job, CHAT_CARD_WIDTH), compactDone(job, () => openFile(job.files[0]), true)]);
    }
    if (kind === "image" && job.description) return inlineFrame(job, CODE_BLOCK_WIDTH, [imageDone(job, "full")]);
    return (job.files || []).length > 0 ? inlineFrame(job, CODE_BLOCK_WIDTH, [missingTile(job, "full", true), compactDone(job, () => openFile(job.files[0]), true)]) : inlineProblem(job);
  }

  // A job as the chat shows it: its live card while it goes on, and what it made once it is done.
  function chatCard(job, jobs, style) {
    const photos = job.state === "completed" && kindOf(job) === "image" && (job.files || []).some((path) => IMAGE_EXT.test(baseName(path)));
    if (photos && (style === "card" || !landing(job))) return chatGallery(job, jobs, style);
    if (style !== "card") return inlineJob(job, jobs, style);
    if (job.state === "completed" && kindOf(job) === "video") return chatVideos(job, jobs, style);
    if (job.state === "cancelled") return compactDone(job);
    return cardAt(job, CHAT_CARD_WIDTH);
  }

  // The inline designs are built again four times a second: the clock is read so the redraw comes, and is not in the version.
  const INLINE_BEAT = 250;
  function clockBeat(running) {
    if (running && deps.clock) deps.clock.Version();
    return 0;
  }

  // Under a reply: what its agent asked to generate during that turn, and what the user made in the composer after it.
  // `span` is the turn's { from, to } in time.
  function renderReply(memo, props, span) {
    const sessionId = props && typeof props.sessionId === "string" ? props.sessionId : "";
    if (sessionId === "" || !span || !deps.watcher) return null;
    const jobs = deps.watcher
      .list()
      .filter((job) => {
        const at = job.askedAt || job.chatAt;
        return at >= span.from && at < span.to && job.sessionId === sessionId && !fenced.has(jobKey(job));
      });
    if (jobs.length === 0) return null;
    const running = jobs.some(isRunning);
    if (running && typeof deps.ensureTicker === "function") deps.ensureTicker();
    look = lookNow();
    peekImages = false;
    const style = chatStyle();
    const version = [style, pointed, deps.changed ? deps.changed.Version() : 0, style === "card" && running && deps.clock ? deps.clock.Version() : clockBeat(running || seenRunning.size > 0)]
      .concat(jobs.map((job) => arrivalVersion(job, style)))
      .concat(jobs.map((job) => cardVersion(job, CODE_BLOCK_WIDTH, 0, style === "card" ? 0 : INLINE_BEAT)))
      .join("|");
    const build = () => ui.col({ key: "nyx-reply", w: "full", gap: 12 }, jobs.map((job) => chatCard(job, jobs, style)));
    return memo && typeof memo.Memo === "function" ? memo.Memo("nyx-reply:" + props.messageId, version, build) : build();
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
    if (job) {
      fenced.add(jobKey(job));
    }
    const running = isRunning(job);
    if (running && typeof deps.ensureTicker === "function") {
      deps.ensureTicker();
    }
    look = lookNow();
    peekImages = false;
    const style = chatStyle();
    const version = [
      style,
      pointed,
      deps.changed ? deps.changed.Version() : 0,
      style === "card" && running && deps.clock ? deps.clock.Version() : clockBeat(running || seenRunning.size > 0),
      job ? arrivalVersion(job, style) : "",
      job ? cardVersion(job, CODE_BLOCK_WIDTH, 0, style === "card" ? 0 : INLINE_BEAT) : "missing|" + look,
    ].join("|");
    const build = () => {
      if (!job) {
        return notFoundRow();
      }
      return chatCard(job, [job], style);
    };
    if (view && typeof view.Memo === "function") {
      return view.Memo("nyx-code:" + ref.provider + ":" + ref.jobId, version, build);
    }
    return build();
  }

  // Saves a search still waiting for its pause; the editor goes with the plugin.
  function dispose() {
    saveSearch();
    pictures.dispose();
    stage.dispose();
    if (searchEditorConnection && typeof searchEditorConnection.Disconnect === "function") {
      searchEditorConnection.Disconnect();
    }
  }

  return { render, wheel, build, card, cardAt, renderCodeBlock, renderReply, viewer, dispose, imageFor };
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
