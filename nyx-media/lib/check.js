"use strict";

// The network half of nyx_media_check_key: exactly one free validation GET per call.
// No generation, no POST, nothing billable. The key goes out as a header and never into a result.
//
// options.http is the host's Http service (Rune plugins have no global fetch); without it the request falls
// back to fetch inside lib/http.js.
//
// UNVERIFIED: how each provider answers a valid key (only the unauthenticated answer was checked), and that
// the host Http service answers this GET in a real Rune run (see lib/http.js).

const http = require("./http");
const beat = require("./beat-models");
const opencode = require("./opencode");
const providers = require("./providers");
const custom = require("./custom");
const speech = require("./speech");

// Free, read-only endpoints. CometAPI's trailing slash is required: without it the server answers 301.
const PATHS = {
  reapi: "/balance",
  cometapi: "/api/usage/token/",
  beatapi: "/v1/usage",
  // OpenCode has no key and no key check route; checkKey asks the Server service for its model list instead.
  opencode: "/api/model?types=image",
};

function checkUrl(provider) {
  if (speech.has(provider)) {
    return speech.PROVIDERS[provider].host + speech.PROVIDERS[provider].check;
  }
  if (provider === custom.NAME) {
    return custom.get().url + "/models";
  }
  return providers.BASE_URLS[provider] + PATHS[provider];
}

function noteFor(provider, result) {
  if (result.error) {
    return "no answer: " + result.error;
  }
  if (provider === custom.NAME) {
    if (result.status === 404 || result.status === 405) return "it answers, but it has no model list to check the key with";
    const list = result.ok && result.json && Array.isArray(result.json.data) ? result.json.data.map((one) => one && one.id) : [];
    const missing = list.length > 0 ? custom.get().models.filter((name) => !list.includes(name)) : [];
    if (missing.length > 0) return "accepted, but its list does not have: " + missing.join(", ");
  }
  if (result.ok) {
    return `accepted: the ${provider} endpoint answered HTTP ${result.status}`;
  }
  const detail =
    result.json && result.json.error && typeof result.json.error.message === "string"
      ? ": " + result.json.error.message.slice(0, 160)
      : "";
  if (result.status === 400 || result.status === 401 || result.status === 403 || result.status === 404) {
    return `refused: the provider answered HTTP ${result.status}${detail || "; the key is missing, wrong or not allowed"}`;
  }
  return `unexpected answer: HTTP ${result.status}${detail}`;
}

// options: { timeoutMs, http } — the timeout exists for tests; the tool uses the 15 s default, and http is
// the host's Http service, passed straight through to lib/http.js.
async function checkKey(provider, key, options) {
  if (!providers.PROVIDERS.includes(provider)) {
    throw new Error(`provider must be one of ${providers.PROVIDERS.join(", ")}; got ${JSON.stringify(provider)}`);
  }
  const opts = options && typeof options === "object" ? options : {};
  // OpenCode needs no key: it uses what the user connected in OpenCode, through the host Server service.
  if (provider === "opencode") {
    if (!opts.server) {
      throw new Error("the opencode check needs the host Server service");
    }
    const listed = await opencode.list(opts.server, { timeout: opts.timeout });
    return {
      provider: provider,
      configured: true,
      status: listed.ok ? 200 : listed.status || 0,
      ok: listed.ok === true,
      note: listed.ok
        ? `accepted: OpenCode offers ${listed.models.length} image/video model(s)`
        : listed.error || "OpenCode could not be reached",
    };
  }
  if (provider === custom.NAME) {
    if (!custom.ready()) throw new Error("your own provider has no address yet");
  } else if (typeof key !== "string" || key.trim() === "") {
    throw new Error("a stored, non-empty key is required");
  }
  const authHeaders = { ...(speech.has(provider) ? speech.PROVIDERS[provider].auth(key) : { Authorization: "Bearer " + key }), Accept: "application/json" };
  if (provider === "beatapi") {
    authHeaders["User-Agent"] = beat.USER_AGENT;
  }
  // A server on this computer may need no key.
  if (!key) delete authHeaders.Authorization;
  const result = await http.request(
    {
      method: "GET",
      url: checkUrl(provider),
      headers: authHeaders,
      secret: key,
      timeoutMs: opts.timeoutMs,
    },
    opts.http,
  );
  // The body is deliberately dropped: status and one sentence are all a key check may return.
  return {
    provider: provider,
    configured: true,
    status: result.status,
    ok: result.ok,
    note: noteFor(provider, result),
  };
}

module.exports = { checkKey, checkUrl, PATHS };
