"use strict";

// Speech: a text read aloud by ElevenLabs, xAI Grok or Fish Audio. One table holds all that differs between them; the
// catalog, the key check, the balance, the prices and the request come from it. Read from their docs on 2026-12-30.
//
// The sound goes straight to disk through curl: an hour of speech is larger than all the memory a plugin may use.
// The key, the text and the address travel on curl's stdin, never in its command line, which other programs can read.
// No redirect is followed, so the key reaches the provider's own host only. One attempt, never repeated: it is billed.

const { CURL_PROGRAMS, joinPath, safePart } = require("./download");

const KIND = "speech";
const REDACTED = "<redacted>";
const VOICE = /^[A-Za-z0-9_-]{1,100}$/;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

const unit = (example) => ({ type: "number", min: 0, max: 1, example: example });
const text = (example, maxLength) => ({ type: "string", example: example, maxLength: maxLength });
const list = (values) => ({ type: "enum", values: values, example: values[0] });
const flag = () => ({ type: "boolean", example: true });

const elevenControls = (more) => ({
  voice: text("JBFqnCBsd6RMkjVDRZzb", 100),
  speed: { type: "number", min: 0.7, max: 1.2, example: 1 },
  format: list(["mp3", "mp3 192", "opus", "wav"]),
  stability: unit(0.5),
  similarity: unit(0.75),
  style: unit(0),
  seed: { type: "integer", min: 0, max: 4294967295, example: 42 },
  ...more,
});
const ELEVEN_FORMATS = { mp3: "mp3_44100_128", "mp3 192": "mp3_44100_192", opus: "opus_48000_128", wav: "wav_44100" };

const fishControls = (free) => ({
  voice: text("933563129e564b19a115bedd57b7406a", 100),
  ...(free ? {} : { speed: { type: "number", min: 0.5, max: 2, example: 1 } }),
  format: list(["mp3", "opus", "wav"]),
  temperature: unit(0.7),
  top_p: unit(0.7),
});

const XAI_LANGUAGES = [
  "auto", "en", "es-ES", "es-MX", "pt-BR", "pt-PT", "fr", "de", "it", "ja", "ko", "zh", "hi", "bn", "id", "ru", "tr", "vi",
  "ar-EG", "ar-SA", "ar-AE",
];

const PROVIDERS = {
  elevenlabs: {
    host: "https://api.elevenlabs.io",
    keyPage: "https://elevenlabs.io/app/settings/api-keys",
    auth: (key) => ({ "xi-api-key": key }),
    check: "/v2/voices?page_size=1&include_total_count=false",
    voiceRequired: true,
    searches: true,
    // `usd` is for a thousand characters.
    models: {
      eleven_v4: { usd: 0.08, max: 100000, controls: elevenControls({ language: text("es", 10) }) },
      eleven_v3: { usd: 0.08, max: 5000, controls: elevenControls({ language: text("es", 10) }) },
      eleven_multilingual_v2: { usd: 0.08, max: 10000, controls: elevenControls({}) },
      eleven_flash_v2_5: { usd: 0.04, max: 40000, controls: elevenControls({ language: text("es", 10) }) },
    },
    balance: {
      path: "/v1/user/subscription",
      read: (body) => (Number.isFinite(body.character_limit) && Number.isFinite(body.character_count) ? body.character_limit - body.character_count : null),
    },
    request(model, prompt, o) {
      const settings = {};
      if (o.stability !== undefined) settings.stability = o.stability;
      if (o.similarity !== undefined) settings.similarity_boost = o.similarity;
      if (o.style !== undefined) settings.style = o.style;
      if (o.speed !== undefined) settings.speed = o.speed;
      const body = { text: prompt, model_id: model };
      if (o.language !== undefined) body.language_code = o.language;
      if (o.seed !== undefined) body.seed = o.seed;
      if (Object.keys(settings).length > 0) body.voice_settings = settings;
      return { path: "/v1/text-to-speech/" + o.voice + "?output_format=" + ELEVEN_FORMATS[o.format || "mp3"], body: body };
    },
    voices: (query) => ["/v2/voices?page_size=100&include_total_count=false" + (query ? "&search=" + encodeURIComponent(query) : "")],
    voicesOf: (body) =>
      (Array.isArray(body.voices) ? body.voices : []).map((one) => ({
        id: one.voice_id,
        name: one.name,
        about: Object.values(one.labels && typeof one.labels === "object" ? one.labels : {}).filter((label) => typeof label === "string"),
        sample: one.preview_url,
      })),
  },
  xai: {
    host: "https://api.grok.com",
    keyPage: "https://console.x.ai",
    auth: (key) => ({ Authorization: "Bearer " + key }),
    check: "/v1/tts/voices",
    voiceRequired: false,
    models: {
      "grok-tts": {
        usd: 0.015,
        max: 60000,
        controls: {
          voice: text("eve", 100),
          language: list(XAI_LANGUAGES),
          speed: { type: "number", min: 0.7, max: 1.5, example: 1 },
          format: list(["mp3", "wav"]),
          text_normalization: flag(),
        },
      },
    },
    request(model, prompt, o) {
      const wav = o.format === "wav";
      const body = {
        text: prompt,
        language: o.language || "auto",
        output_format: wav ? { codec: "wav", sample_rate: 44100 } : { codec: "mp3", sample_rate: 44100, bit_rate: 192000 },
      };
      if (o.voice !== undefined) body.voice_id = o.voice;
      if (o.speed !== undefined) body.speed = o.speed;
      if (o.text_normalization !== undefined) body.text_normalization = o.text_normalization;
      return { path: "/v1/tts", body: body };
    },
    voices: () => ["/v1/tts/voices"],
    voicesOf: (body) =>
      (Array.isArray(body.voices) ? body.voices : []).map((one) => ({ id: one.voice_id, name: one.name, about: [one.language] })),
  },
  fishaudio: {
    host: "https://api.fish.audio",
    keyPage: "https://fish.audio/app/api-keys/",
    auth: (key) => ({ Authorization: "Bearer " + key }),
    check: "/wallet/self/api-credit",
    voiceRequired: true,
    searches: true,
    // Fish counts bytes: an accent is two.
    bytes: true,
    models: {
      "s3-pro": { usd: 0.015, controls: fishControls(false) },
      "s3-pro-free": { usd: 0, controls: fishControls(true) },
      "drama-3": { usd: 0.05, controls: fishControls(false) },
    },
    balance: {
      path: "/wallet/self/api-credit",
      usd: true,
      read: (body) => (body.credit !== undefined && body.credit !== "" && Number.isFinite(Number(body.credit)) ? Number(body.credit) : null),
    },
    request(model, prompt, o) {
      const body = { text: prompt, reference_id: o.voice, format: o.format || "mp3", latency: "normal" };
      if (body.format === "mp3") body.mp3_bitrate = 192;
      if (o.speed !== undefined) body.prosody = { speed: o.speed };
      if (o.temperature !== undefined) body.temperature = o.temperature;
      if (o.top_p !== undefined) body.top_p = o.top_p;
      return { path: "/v1/tts", body: body, headers: { model: model } };
    },
    // The user's own voices come first, then the public ones.
    voices: (query) => {
      const title = query ? "&title=" + encodeURIComponent(query) : "";
      return ["/model?self=true&page_size=50" + title, "/model?page_size=50" + title];
    },
    voicesOf: (body) =>
      (Array.isArray(body.items) ? body.items : [])
        .filter((one) => one && one.type === "tts" && one.state === "trained")
        .map((one) => ({
          id: one._id,
          name: one.title,
          about: Array.isArray(one.languages) ? one.languages : [],
          sample: Array.isArray(one.samples) && one.samples[0] ? one.samples[0].audio : "",
        })),
  },
};

const NAMES = Object.keys(PROVIDERS);

function has(provider) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, provider);
}

function modelOf(provider, model) {
  return has(provider) && Object.prototype.hasOwnProperty.call(PROVIDERS[provider].models, model) ? PROVIDERS[provider].models[model] : null;
}

function checkOption(name, value, control, where) {
  const wrong = (what) => {
    throw new Error(`option ${name} must be ${what} for ${where} (got ${JSON.stringify(value)})`);
  };
  if (control.type === "enum" && !control.values.includes(value)) wrong("one of " + control.values.join(", "));
  if (control.type === "boolean" && typeof value !== "boolean") wrong("a boolean");
  if (control.type === "number" || control.type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value) || value < control.min || value > control.max) wrong(`from ${control.min} to ${control.max}`);
    if (control.type === "integer" && !Number.isInteger(value)) wrong("a whole number");
  }
  if (name === "voice" && !(typeof value === "string" && VOICE.test(value))) wrong("a voice id");
  if (name === "language" && control.type === "string" && !(typeof value === "string" && LANGUAGE.test(value))) wrong('a language code such as "es"');
}

// The request without its key, which run() adds as it leaves.
function build(provider, model, prompt, options) {
  const def = modelOf(provider, model);
  if (!def) throw new Error(`unknown speech model ${JSON.stringify(model)} for ${provider}; known: ${has(provider) ? Object.keys(PROVIDERS[provider].models).join(", ") : NAMES.join(", ")}`);
  if (typeof prompt !== "string" || prompt.trim() === "") throw new Error("the text to read must not be empty");
  if (def.max && prompt.length > def.max) throw new Error(`the text has ${prompt.length} characters and ${model} reads ${def.max} at most`);
  const given = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  for (const name of Object.keys(given)) {
    if (!def.controls[name]) throw new Error(`unknown option "${name}" for ${model}; allowed: ${Object.keys(def.controls).join(", ")}`);
    checkOption(name, given[name], def.controls[name], model);
  }
  const from = PROVIDERS[provider];
  if (from.voiceRequired && given.voice === undefined) throw new Error("choose a voice first");
  const made = from.request(model, prompt, given);
  const headers = { "Content-Type": "application/json", ...made.headers };
  for (const name of Object.keys(from.auth(REDACTED))) headers[name] = from.auth(REDACTED)[name];
  return { url: from.host + made.path, headers: headers, body: made.body };
}

function utf8Length(value) {
  let bytes = 0;
  for (const letter of value) {
    const code = letter.codePointAt(0);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

// What reading this text costs, in dollars; null while there is no text.
function usd(provider, model, prompt) {
  const def = modelOf(provider, model);
  if (!def || typeof prompt !== "string" || prompt === "") return null;
  return ((PROVIDERS[provider].bytes ? utf8Length(prompt) : prompt.length) * def.usd) / 1000;
}

function extensionFor(options) {
  return String((options && options.format) || "mp3").split(" ")[0];
}

// One line of a curl config file. What it carries is plain ASCII with no line break: see bodyText.
function configLine(name, value) {
  if (/[\r\n\0]/.test(value)) throw new Error("a line break is not allowed in " + name);
  return name + ' = "' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"\n';
}

function bodyText(body) {
  return JSON.stringify(body).replace(/[\u007f-\uffff]/g, (letter) => "\\u" + letter.charCodeAt(0).toString(16).padStart(4, "0"));
}

// Says what is in the file of a refused request, and deletes it.
const REFUSED_SCRIPT =
  "$ErrorActionPreference = 'SilentlyContinue'; $f = $env:NYX_FILE; if (Test-Path -LiteralPath $f -PathType Leaf) { " +
  "$s = [IO.File]::OpenRead($f); $b = New-Object byte[] 2048; $n = $s.Read($b, 0, 2048); $s.Close(); " +
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Out.Write([Text.Encoding]::UTF8.GetString($b, 0, $n)); Remove-Item -LiteralPath $f -Force }";

function messageOf(raw) {
  let body = null;
  try {
    body = JSON.parse(raw);
  } catch (err) {
    return "";
  }
  const detail = body && body.detail;
  const found = [
    detail && detail.message,
    Array.isArray(detail) && detail[0] && detail[0].msg,
    detail,
    body && body.message,
    body && body.error && body.error.message,
    body && body.error,
  ].find((one) => typeof one === "string" && one.trim() !== "");
  return found ? found.trim().slice(0, 240) : "";
}

function unknown(message) {
  const err = new Error(message + "; it may have been charged, so look at the provider's balance before trying again");
  err.unknownOutcome = true;
  return err;
}

// Reads the text aloud into `folder`. input: { provider, model, prompt, options, folder, confirmSpend }.
async function run(input, key, deps) {
  if (!input || input.confirmSpend !== true) throw new Error("confirmSpend must be the boolean true; nothing was sent.");
  if (typeof key !== "string" || key.trim() === "" || /[\r\n\0]/.test(key)) throw new Error("a stored, valid key is required; nothing was sent");
  const processService = deps && deps.process;
  if (!processService || typeof processService.RunAsync !== "function") throw new Error("the host has no Process service, so the sound cannot be saved; nothing was sent");
  const request = build(input.provider, input.model, input.prompt, input.options);
  const jobId = "speech-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1679616).toString(36);
  const target = joinPath(input.folder, safePart(jobId, jobId) + "." + extensionFor(input.options));
  const headers = { ...request.headers, ...PROVIDERS[input.provider].auth(key) };
  const seconds = Math.min(1200, 120 + Math.ceil(input.prompt.length / 50));
  const spec = {
    // -q first: without it curl reads the user's .curlrc too.
    args: ["-q", "-sS", "--proto", "=https", "--create-dirs", "--max-time", String(seconds), "-o", target, "-w", "%{http_code} %{size_download} %{content_type}", "--config", "-"],
    stdin:
      configLine("url", request.url) +
      Object.keys(headers).map((name) => configLine("header", name + ": " + headers[name])).join("") +
      configLine("data-binary", bodyText(request.body)),
    timeout: seconds + 5,
  };
  let out = null;
  for (const program of CURL_PROGRAMS) {
    out = (await processService.RunAsync({ program: program, ...spec })) || { error: "no output" };
    // With an error and no exit code it never started.
    if (!(out.error && (out.code === undefined || out.code === null))) break;
    if (program === CURL_PROGRAMS[CURL_PROGRAMS.length - 1] && !out.timedOut) throw new Error("curl could not be started; nothing was sent");
  }
  const [status, size, type] = String(out.stdout || "").trim().split(/\s+/);
  const code = Number(status) || 0;
  const good = (out.ok === true || out.code === 0) && code >= 200 && code < 300 && Number(size) > 0;
  if (good && !/json|text|html/i.test(type || "")) {
    return { provider: input.provider, model: input.model, jobId: jobId, files: [target], folder: input.folder, usd: usd(input.provider, input.model, input.prompt) };
  }
  let said = "";
  try {
    const read = await processService.RunAsync({
      program: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", REFUSED_SCRIPT],
      env: { NYX_FILE: target },
      timeout: 20,
    });
    said = messageOf(String((read && read.stdout) || "")).split(key).join(REDACTED);
  } catch (err) {
    // The status is enough.
  }
  if (code >= 400 && code < 500) {
    const why = code === 401 ? "the key was refused" : code === 402 ? "there is no balance left" : code === 429 ? "too many requests at once" : "HTTP " + code;
    throw new Error(`${why}${said ? ": " + said : ""}. Nothing was made`);
  }
  // Names not found, refused connections and certificates: nothing left this computer.
  if (code === 0 && [5, 6, 7, 35, 60].includes(out.code)) throw new Error("the provider could not be reached; nothing was sent");
  throw unknown(code >= 500 ? `the provider failed (HTTP ${code})${said ? ": " + said : ""}` : "the sound did not arrive whole");
}

// ---- Voices. The lists are kept while the app is open: { status: "loading" | "ready" | "failed", list, error }.

const known = new Map();

function voicesIn(provider, body) {
  if (!body || typeof body !== "object") return [];
  return PROVIDERS[provider]
    .voicesOf(body)
    .filter((one) => typeof one.id === "string" && VOICE.test(one.id) && typeof one.name === "string" && one.name.trim() !== "")
    .map((one) => ({
      id: one.id,
      name: one.name.trim().slice(0, 80),
      about: (one.about || []).filter((word) => typeof word === "string" && word !== "").slice(0, 3).join(" · ").replace(/_/g, " ").slice(0, 80),
      sample: typeof one.sample === "string" && /^https:\/\//.test(one.sample) ? one.sample : "",
    }));
}

// get(path) answers { ok, status, json, error } for one GET with the key.
async function loadVoices(provider, query, get) {
  const seen = new Set();
  const out = [];
  let error = "";
  for (const path of PROVIDERS[provider].voices(query)) {
    const answer = await get(path);
    if (!answer || !answer.ok) {
      error = error || (answer && answer.error) || "HTTP " + ((answer && answer.status) || 0);
      continue;
    }
    for (const voice of voicesIn(provider, answer.json)) {
      if (seen.has(voice.id)) continue;
      seen.add(voice.id);
      out.push(voice);
    }
  }
  return out.length === 0 && error ? { status: "failed", list: [], error: error } : { status: "ready", list: out, error: "" };
}

function voices(provider, query) {
  return known.get(provider + "\n" + (query || "")) || null;
}

function keepVoices(provider, query, value) {
  if (known.size > 40) known.delete(known.keys().next().value);
  known.set(provider + "\n" + (query || ""), value);
}

// One search, or all that is known of a provider (its key changed).
function forgetVoices(provider, query) {
  if (query !== undefined) {
    known.delete(provider + "\n" + query);
    return;
  }
  for (const key of [...known.keys()]) if (key.startsWith(provider + "\n")) known.delete(key);
}

// What the voice list shows for a query. What is missing is asked for with start(provider, query), which must end in
// keepVoices or forgetVoices.
function find(provider, query, start) {
  const ask = (wanted) => {
    if (!voices(provider, wanted)) {
      keepVoices(provider, wanted, { status: "loading", list: [], error: "" });
      start(provider, wanted);
    }
    return voices(provider, wanted);
  };
  const all = ask("");
  if (!query) return all;
  const words = query.toLowerCase().split(/\s+/);
  const near = all.list.filter((one) => words.every((word) => (one.name + " " + one.about).toLowerCase().includes(word)));
  const far = PROVIDERS[provider].searches ? ask(query) : all;
  const more = far === all ? [] : far.list.filter((one) => !near.some((same) => same.id === one.id));
  return { status: near.length + more.length > 0 ? "ready" : far.status, list: near.concat(more), error: far.error };
}

// The name of a voice seen in any list, for showing a choice.
function voiceName(provider, id) {
  for (const [key, value] of known) {
    const found = key.startsWith(provider + "\n") && value.list.find((one) => one.id === id);
    if (found) return found.name;
  }
  return "";
}

module.exports = { KIND, NAMES, PROVIDERS, has, modelOf, build, usd, run, extensionFor, loadVoices, voices, keepVoices, forgetVoices, find, voiceName };
