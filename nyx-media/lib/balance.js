"use strict";

// The account balance of a provider. Nothing is billed; each read is one GET.
//
// reAPI: GET /balance with the API key as a Bearer token, answering {"balance": n} (the same GET
// as the key check in lib/check.js).
//
// CometAPI: GET https://api.cometapi.com/api/user/self/stats, documented at apidoc.cometapi.com/pricing/balance-query.
// It needs a personal access token with the Usage → View permission, NOT the API key. The token goes in the
// Authorization header raw (no "Bearer"), and the balance is data.balance. The user creates the token and stores
// it in Settings; it lives in the keyring under its own name.
//
// BeatAPI: GET /v1/usage with the API key, answering data.credit_balance in US dollars.
//
// The secret travels as a header only, and only the number leaves this module.

const beat = require("./beat-models");
const http = require("./http");
const check = require("./check");
const speech = require("./speech");

// OpenCode is not here: it has no balance of its own, because it spends the providers connected in OpenCode.
const SUPPORTED = ["reapi", "cometapi", "beatapi"].concat(speech.NAMES.filter((name) => speech.PROVIDERS[name].balance));
// Where the number is money and not credits of the provider.
const IN_USD = ["cometapi", "beatapi"].concat(SUPPORTED.filter((name) => speech.has(name) && speech.PROVIDERS[name].balance.usd));

const COMETAPI_STATS_URL = "https://api.cometapi.com/api/user/self/stats";

const BALANCE_FIELDS = {
  reapi: ["balance", "credits", "remaining_credits"],
  cometapi: ["balance"],
  beatapi: ["credit_balance"],
};

function numberOf(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function readBalance(provider, body) {
  if (speech.has(provider)) {
    const left = body && typeof body === "object" ? speech.PROVIDERS[provider].balance.read(body) : null;
    return left === null ? null : { value: left, field: "credit" };
  }
  const roots = [];
  if (body && typeof body === "object") {
    roots.push(body);
    if (body.data && typeof body.data === "object") {
      roots.push(body.data);
    }
  }
  for (const root of roots) {
    for (const field of BALANCE_FIELDS[provider] || []) {
      const value = numberOf(root[field]);
      if (value !== null) {
        return { value: value, field: field };
      }
    }
  }
  return null;
}

// Returns { provider, ok, balance?, field?, status, error? }. Never throws for a network or HTTP failure.
async function fetchBalance(provider, key, options) {
  if (!SUPPORTED.includes(provider)) {
    return { provider: provider, ok: false, status: 0, error: "this provider has no balance endpoint" };
  }
  if (typeof key !== "string" || key.trim() === "") {
    return { provider: provider, ok: false, status: 0, error: "no key stored" };
  }
  const opts = options && typeof options === "object" ? options : {};
  const isCometApi = provider === "cometapi";
  const voice = speech.has(provider) ? speech.PROVIDERS[provider] : null;
  const headers = { ...(voice ? voice.auth(key) : { Authorization: isCometApi ? key : "Bearer " + key }), Accept: "application/json" };
  if (provider === "beatapi") {
    headers["User-Agent"] = beat.USER_AGENT;
  }
  const result = await http.request(
    {
      method: "GET",
      url: voice ? voice.host + voice.balance.path : isCometApi ? COMETAPI_STATS_URL : check.checkUrl(provider),
      headers: headers,
      secret: key,
      timeoutMs: opts.timeoutMs,
    },
    opts.http,
  );
  if (result.error) {
    return { provider: provider, ok: false, status: 0, error: result.error };
  }
  if (!result.ok) {
    return { provider: provider, ok: false, status: result.status, error: `HTTP ${result.status}` };
  }
  const found = readBalance(provider, result.json);
  if (!found) {
    return { provider: provider, ok: false, status: result.status, error: "the answer carried no balance field" };
  }
  return { provider: provider, ok: true, status: result.status, balance: found.value, field: found.field };
}

module.exports = { fetchBalance, readBalance, SUPPORTED, IN_USD, COMETAPI_STATS_URL };
