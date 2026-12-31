"use strict";

// The user's own image provider: any server that speaks OpenAI's images API (POST <address>/images/generations), such as
// a LiteLLM gateway, a hosted service or a program on this computer. Its address and its models are typed in Settings.
//
// - Only the user writes the address, in Settings: no agent tool can. The key belongs to it: another host drops the key.
// - Plain http goes only to this computer or the local network, because the key would travel readable.

const NAME = "custom";
const SIZES = ["1024x1024", "1536x1024", "1024x1536", "1792x1024", "1024x1792", "2048x2048"];
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,199}$/;
const MAX_MODELS = 50;
const EMPTY = { url: "", models: [] };

let current = EMPTY;

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  throw err;
}

function isNear(host) {
  const name = host.toLowerCase();
  if (name === "[::1]" || /^[a-z0-9-]*[a-z][a-z0-9-]*$/.test(name) || /\.(localhost|local|lan|internal)$/.test(name)) return true;
  const parts = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(name);
  if (!parts) return false;
  const [a, b] = [Number(parts[1]), Number(parts[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

// The address as it is kept: no slash at the end, and without the route when the whole one was pasted.
function addressOf(raw) {
  const text = String(raw === undefined || raw === null ? "" : raw).trim().replace(/\/+$/, "").replace(/\/images\/generations$/i, "");
  const found = /^(https?):\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?((?:\/[A-Za-z0-9._~%-]+)*)$/i.exec(text);
  if (!found || text.length > 500 || /(^|\/)\.\.?(\/|$)/.test(found[3])) fail("address", "the address must look like https://example.com/v1");
  if (found[1].toLowerCase() === "http" && !isNear(found[2])) fail("http", "an address outside your network must start with https://, or the key would travel readable");
  return text;
}

function modelsOf(raw) {
  const list = (Array.isArray(raw) ? raw : String(raw || "").split(/[\s,;]+/)).map((one) => String(one).trim()).filter(Boolean);
  const wrong = list.find((one) => !MODEL.test(one) || one.includes(".."));
  if (wrong) fail("model", "not a model name: " + wrong.slice(0, 60));
  return [...new Set(list)].slice(0, MAX_MODELS);
}

function originOf(url) {
  const found = /^https?:\/\/[^/]+/i.exec(url || "");
  return found ? found[0].toLowerCase() : "";
}

// What Settings saves. Throws, with a code the page can say in the user's language, when a field is wrong.
function parse(address, models) {
  const url = addressOf(address);
  const names = modelsOf(models);
  if (names.length === 0) fail("model", "write at least one model name");
  return { url: url, models: names };
}

// The stored text read back; anything that would not be accepted today counts as nothing.
function load(raw) {
  try {
    const kept = JSON.parse(raw);
    current = parse(kept.url, kept.models);
  } catch (err) {
    current = EMPTY;
  }
  return current;
}

const get = () => current;
const ready = () => current.url !== "" && current.models.length > 0;

function build(model, prompt, options) {
  if (!ready()) throw new Error("your own provider has no address yet; add it in Settings › Nyx Studio. Nothing was sent");
  if (!current.models.includes(model)) throw new Error(`unknown model ${JSON.stringify(model)} for your own provider; known: ${current.models.join(", ")}`);
  for (const name of Object.keys(options)) {
    if (name !== "size") throw new Error(`unknown option "${name}" for ${model}; allowed: size`);
  }
  const body = { model: model, prompt: prompt, n: 1 };
  if (options.size !== undefined) {
    if (!SIZES.includes(options.size)) throw new Error("option size must be one of " + SIZES.join(", "));
    body.size = options.size;
  }
  // The picture inside the answer, not a link that may only open from the server. OpenAI's own models always do
  // that and refuse the field.
  if (!/(^|\/)(chat)?gpt-image/i.test(model)) body.response_format = "b64_json";
  return { url: current.url + "/images/generations", body: body };
}

module.exports = { NAME, SIZES, parse, load, get, ready, originOf, build };
