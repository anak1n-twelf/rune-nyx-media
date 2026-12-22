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
const providers = require("./providers");

// Free, read-only endpoints. CometAPI's trailing slash is required: without it the server answers 301.
const PATHS = {
  reapi: "/balance",
  cometapi: "/api/usage/token/",
  openai: "/models",
  google: "/models",
};

function checkUrl(provider) {
  return providers.BASE_URLS[provider] + PATHS[provider];
}

function noteFor(provider, result) {
  if (result.error) {
    return "no answer: " + result.error;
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
  if (typeof key !== "string" || key.trim() === "") {
    throw new Error("a stored, non-empty key is required");
  }
  const opts = options && typeof options === "object" ? options : {};
  const authHeaders =
    provider === "google"
      ? { "x-goog-api-key": key, Accept: "application/json" }
      : { Authorization: "Bearer " + key, Accept: "application/json" };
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
