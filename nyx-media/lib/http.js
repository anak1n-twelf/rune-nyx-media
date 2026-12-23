"use strict";

// One HTTP round trip for nyx-media. Exactly one attempt, always: a POST may already have been billed.
//
// Two transports, one shape. Rune plugins have no global `fetch`: the host hands out an Http service
// (ctx.GetService("Http")) whose FetchAsync({ url, method, headers, body, json, timeout }) answers
// { ok, status, text }. When that service is passed in, it is used; when it is not, the standard `fetch` path
// below still runs, and with neither the request fails with an error result instead of a crash.
//
// The credential is used as a header and never returned: no result carries the request headers, and every
// returned string is scrubbed of the key, in case a provider echoes it back. Nothing here logs.
//
// UNVERIFIED: that the host Http service answers the Check GET in a real Rune run. The shape used here was
// read from a working plugin (go-usage, its usage export) and from the host's HttpRequest type: a method that
// defaults to GET, a SECONDS timeout, a string `body`, a JSON `json`, and no res.json — the body is read from
// res.text and parsed here. That the host really honours `json` (and `body`) for a POST is UNVERIFIED until a
// live run in Rune; the fetch path is tested with Node's fetch only.

const DEFAULT_TIMEOUT_MS = 15000;
const BODY_LIMIT = 2048; // bytes kept from a body, per the milestone: 2 KB
const JSON_LIMIT = 65536; // a bigger body is text only

// A byte body to text. Latin-1 first, in chunks, because a multi-megabyte base64 answer is pure ASCII and a
// loop over every byte would hold the window; only a body that really has other characters is decoded as UTF-8.
const DECODE_CHUNK = 8192;
function textOfBytes(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += DECODE_CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.slice(i, i + DECODE_CHUNK)));
  }
  const raw = parts.join("");
  if (!/[\u0080-\u00ff]/.test(raw)) {
    return raw;
  }
  return raw.replace(/[\u00c2-\u00df][\u0080-\u00bf]|[\u00e0-\u00ef][\u0080-\u00bf]{2}|[\u00f0-\u00f4][\u0080-\u00bf]{3}/g, (seq) => {
    const a = seq.charCodeAt(0);
    let code = seq.length === 2 ? a & 0x1f : seq.length === 3 ? a & 0x0f : a & 0x07;
    for (let i = 1; i < seq.length; i += 1) {
      code = code * 64 + (seq.charCodeAt(i) & 0x3f);
    }
    if (code < 0x10000) {
      return String.fromCharCode(code);
    }
    code -= 0x10000;
    return String.fromCharCode(0xd800 + Math.floor(code / 1024), 0xdc00 + (code % 1024));
  });
}

function scrubString(value, secret) {
  if (typeof value !== "string" || !secret) {
    return value;
  }
  return value.split(secret).join("<redacted>");
}

// A provider may echo the credential back inside a JSON body; nothing returned may carry it.
function scrubJson(value, secret) {
  if (!secret) {
    return value;
  }
  if (typeof value === "string") {
    return scrubString(value, secret);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubJson(item, secret));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      out[scrubString(key, secret)] = scrubJson(value[key], secret);
    }
    return out;
  }
  return value;
}

// options: { method, url, headers, body, secret, timeoutMs, maxJsonBytes, largeBody }
// largeBody asks the host for the answer as bytes: its text mode stops at 16 MiB, below a 4K or 8K image in base64.
// hostHttp: the host's Http service, or null/undefined to use global fetch.
// Returns { status, ok, json, text, error }: status 0 and error set when no answer arrived.
//
// body is optional and may be a string (already encoded) or a plain object (JSON). A method that carries no
// body never sends one. On the host path a string goes in `body` and an object in `json`, so the host sets the
// content type; on the fetch path the object is stringified. UNVERIFIED which field the host honours for a POST.
async function request(options, hostHttp) {
  const opts = options && typeof options === "object" ? options : {};
  const method = typeof opts.method === "string" ? opts.method.toUpperCase() : "GET";
  const timeoutMs =
    typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? Math.floor(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const secret = typeof opts.secret === "string" ? opts.secret : "";
  const result = { status: 0, ok: false, json: null, text: "", error: null };

  function failed(message) {
    result.error = scrubString(String(message === undefined ? "unknown error" : message), secret);
    return result;
  }

  // Scrub first, then clip, so a key cannot sit across the cut with its tail returned.
  const jsonLimit =
    typeof opts.maxJsonBytes === "number" && opts.maxJsonBytes > JSON_LIMIT
      ? Math.floor(opts.maxJsonBytes)
      : JSON_LIMIT;

  function finish(raw, status) {
    result.status = typeof status === "number" ? status : 0;
    result.ok = result.status >= 200 && result.status < 300;
    result.text = scrubString(raw, secret).slice(0, BODY_LIMIT);
    if (raw.length <= jsonLimit) {
      try {
        const parsed = JSON.parse(raw);
        result.json = secret && raw.includes(secret) ? scrubJson(parsed, secret) : parsed;
      } catch (err) {
        result.json = null;
      }
    }
    return result;
  }

  if (typeof opts.url !== "string" || !/^https?:\/\//i.test(opts.url)) {
    return failed("url must be an absolute http(s) URL");
  }

  // Only the caller's own headers travel; this wrapper never adds a credential and never returns them.
  const headers = opts.headers && typeof opts.headers === "object" ? opts.headers : {};
  // A body is either a string (multipart or already encoded) or an object (JSON). The host takes them in two
  // different fields, `body` and `json`, so the object is kept as an object for the host path and stringified
  // only for the fetch path.
  const rawBody = opts.body === undefined || opts.body === null ? null : opts.body;
  const jsonBody = rawBody !== null && typeof rawBody === "object" ? rawBody : null;
  const body = typeof rawBody === "string" ? rawBody : jsonBody ? JSON.stringify(jsonBody) : null;
  const carriesBody = method !== "GET" && method !== "HEAD";

  // The host transport. No retry here either, and no AbortController: the service takes its own timeout,
  // which is in seconds, so the millisecond budget is rounded up to whole seconds.
  if (hostHttp && typeof hostHttp.FetchAsync === "function") {
    let res;
    try {
      // The method always travels, uppercased: the host defaults to GET, which turned every POST into a GET
      // and answered HTTP 405. A JSON body goes in `json` so the host sets the content type; a string in `body`.
      const call = { method: method, url: opts.url, headers: headers, timeout: Math.ceil(timeoutMs / 1000) };
      if (carriesBody && jsonBody !== null) {
        call.json = jsonBody;
      } else if (carriesBody && body !== null) {
        call.body = body;
      }
      if (opts.largeBody === true) {
        call.responseType = "bytes";
      }
      res = await hostHttp.FetchAsync(call);
    } catch (err) {
      return failed((err && err.message) || err);
    }
    if (!res || typeof res !== "object") {
      return failed("the Http service returned no answer object");
    }
    // The host does not throw when nobody answers: it resolves with status 0 and says why in `error`.
    if (typeof res.status !== "number" || res.status <= 0) {
      return failed(res.error || "no answer");
    }
    const hasBytes = Boolean(res.bytes && typeof res.bytes.length === "number" && res.bytes.length > 0);
    const raw = hasBytes ? textOfBytes(res.bytes) : typeof res.text === "string" ? res.text : "";
    // The headers arrived but the body did not (cut, or over the host's limit): the POST may have been charged.
    if (res.error && raw === "") {
      return failed(res.error);
    }
    return finish(raw, res.status);
  }

  if (typeof fetch !== "function") {
    return failed("fetch is not available in this runtime");
  }
  if (typeof AbortController !== "function") {
    return failed("AbortController is not available in this runtime, so no timeout can be enforced");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;

  const init = { method, headers, signal: controller.signal };
  if (body !== null && carriesBody) {
    init.body = body;
  }

  try {
    // One attempt. No loop, no retry, whatever the method.
    response = await fetch(opts.url, init);
  } catch (err) {
    clearTimeout(timer);
    const aborted = controller.signal.aborted === true || (err && err.name === "AbortError");
    return failed(aborted ? `no answer within ${timeoutMs} ms` : (err && err.message) || err);
  }

  let raw = "";
  try {
    raw = await response.text();
  } catch (err) {
    clearTimeout(timer);
    return failed(`the answer body could not be read: ${(err && err.message) || err}`);
  }
  clearTimeout(timer);

  return finish(raw, response.status);
}

module.exports = { request, textOfBytes, DEFAULT_TIMEOUT_MS, BODY_LIMIT };
