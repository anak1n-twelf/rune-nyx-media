"use strict";

// The billable half of nyx-media: nyx_media_generate creates one job, nyx_media_job_status reads it.
//
// Spend rules, enforced here and not only in the tool wrapper:
// - createJob checks confirmSpend === true first, before the key, the builder or the transport. A missing or
//   non-boolean-true confirmSpend throws, so no request can exist.
// - Exactly one POST, never retried: lib/http.js makes one attempt and this module adds no loop.
// - The key travels as a header only. lib/http.js scrubs it out of every returned string, and this module
//   returns selected fields only: no headers and no create/job body is ever returned whole.
//
// The host cuts a tool call at 30 to 45 s, so a create returns at once and a job is checked in short calls.
// Nothing here downloads an artifact; a completed job returns its URLs only.
//
// UNVERIFIED: the live shape of the reAPI and CometAPI create and poll answers (only the local mock was
// used), the exact job id field of each provider (reAPI task_id, CometAPI id), and the CometAPI poll URL per
// model family. The mock covers the code paths, not the providers.

const http = require("./http");
const providers = require("./providers");

const JOB_ID_MAX = 200;
// No slash, no whitespace, and not only dots ("." or ".."), so a jobId cannot reshape a poll URL.
const JOB_ID_PATTERN = /^(?!\.+$)[A-Za-z0-9._-]{1,200}$/;

// The field a create answer is expected to carry, most likely first. Both are accepted for both providers
// because the reference does not settle which one each answers with.
const ID_FIELDS = { reapi: ["task_id", "id"], cometapi: ["id", "task_id"] };

// Kling on CometAPI ends with "succeed" and Flux with "Ready" (apidoc.cometapi.com, read 2026-12-22). Flux's
// refusals are phrases, matched whole after lowercasing.
const COMPLETED = ["completed", "complete", "succeeded", "succeed", "success", "done", "finished", "ready"];
const FAILED = [
  "failed", "failure", "error", "errored", "cancelled", "canceled", "rejected",
  "request moderated", "content moderated", "task not found",
];
const PROCESSING = ["processing", "in_progress", "inprogress", "running", "generating", "started"];
const QUEUED = ["queued", "queue", "pending", "in_queue", "inqueue", "created", "submitted", "waiting", "not_started"];
const MODAL = ["modal", "action_required", "awaiting_action", "awaiting_input"];

// The provider's own word for the job state, or "" when the answer carries none.
const STATUS_FIELDS = ["status", "state", "task_status", "job_status"];

function objectOf(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

// The objects a status, an id or an output may sit in: the body itself and the wrappers both providers use.
function rootsOf(body) {
  const roots = [];
  const top = objectOf(body);
  if (!top) {
    return roots;
  }
  const add = (value) => {
    const obj = objectOf(value);
    if (obj && !roots.includes(obj)) {
      roots.push(obj);
    }
  };
  add(top);
  for (const name of ["data", "task", "result", "output"]) {
    add(top[name]);
  }
  // Kling answers the task itself or inside an envelope, which a gateway may wrap once more: data.data.
  add(objectOf(top.data) && top.data.data);
  // CometAPI wraps the job in data.output; the unwrapped reAPI shape has output at the top.
  for (const name of ["data", "task", "result"]) {
    add(objectOf(top[name]) && top[name].output);
  }
  return roots;
}

// One word for the state, whatever the provider calls it. An unknown or missing word is "other".
function mapStatus(value) {
  if (typeof value !== "string") {
    return "other";
  }
  const word = value.trim().toLowerCase();
  if (COMPLETED.includes(word)) {
    return "completed";
  }
  if (FAILED.includes(word)) {
    return "failed";
  }
  if (PROCESSING.includes(word)) {
    return "processing";
  }
  if (QUEUED.includes(word)) {
    return "queued";
  }
  if (MODAL.includes(word)) {
    return "modal";
  }
  return "other";
}

function rawStatusOf(body) {
  for (const root of rootsOf(body)) {
    for (const field of STATUS_FIELDS) {
      if (typeof root[field] === "string" && root[field].trim() !== "") {
        return root[field];
      }
    }
  }
  // CometAPI's model-routes poll wraps the job in an array: data[0].status carries the state.
  const top = objectOf(body);
  if (top && Array.isArray(top.data)) {
    for (const item of top.data) {
      const task = objectOf(item);
      if (!task) {
        continue;
      }
      for (const field of STATUS_FIELDS) {
        if (typeof task[field] === "string" && task[field].trim() !== "") {
          return task[field];
        }
      }
    }
  }
  return "";
}

function applyAuth(provider, headers, key) {
  if (provider === "google") {
    delete headers.Authorization;
    headers["x-goog-api-key"] = key;
  } else {
    headers.Authorization = "Bearer " + key;
  }
}

// The create answer's id, checked against the job id grammar so a bad answer cannot become a poll URL.
function readJobId(provider, body) {
  if (provider === "google") {
    const top = objectOf(body);
    if (top && typeof top.id === "string" && JOB_ID_PATTERN.test(top.id.trim())) {
      return top.id.trim();
    }
    const opName = top && typeof top.name === "string" ? top.name.trim() : "";
    const match = opName.match(/(?:^|\/)(?:operations|interactions)\/([A-Za-z0-9._-]{1,200})$/);
    if (match && JOB_ID_PATTERN.test(match[1])) {
      return match[1];
    }
  }
  const fields = ID_FIELDS[provider] || ["id", "task_id"];
  for (const root of rootsOf(body)) {
    for (const field of fields) {
      const value = root[field];
      if (typeof value === "number" && Number.isFinite(value)) {
        return String(value);
      }
      if (typeof value === "string" && JOB_ID_PATTERN.test(value.trim())) {
        return value.trim();
      }
    }
  }
  return null;
}

function pushUrls(list, value) {
  if (!Array.isArray(value)) {
    return;
  }
  for (const item of value) {
    const url = typeof item === "string" ? item : objectOf(item) && typeof item.url === "string" ? item.url : "";
    if (/^https?:\/\//i.test(url) && !list.includes(url)) {
      list.push(url);
    }
  }
}

// reAPI: output.image_urls, output.video_urls, output.audio_urls and output.tracks[].url. The arrays are
// index-aligned with tracks, so the order is kept and nothing is sorted.
// CometAPI OpenAI-style poll answers carry the artifact as data[].url (or result.data[].url / output[].url),
// where data is an array and rootsOf() therefore never sees the items: scan those arrays explicitly.
function artifactUrls(body) {
  const urls = [];
  const roots = rootsOf(body);
  for (const root of roots) {
    for (const field of ["image_urls", "video_urls", "audio_urls", "tracks"]) {
      pushUrls(urls, root[field]);
    }
    // Kling: task_result.videos[].url. Flux: result.sample.
    const taskResult = objectOf(root.task_result);
    if (taskResult) {
      pushUrls(urls, taskResult.videos);
      pushUrls(urls, taskResult.images);
    }
    pushUrls(urls, [root.sample]);
  }
  // CometAPI's model-routes poll: the artifacts sit in data[0].outputs[] ({type, url, duration}).
  const top = objectOf(body);
  if (top && Array.isArray(top.data)) {
    for (const item of top.data) {
      const task = objectOf(item);
      if (!task) {
        continue;
      }
      pushUrls(urls, task.outputs);
      pushUrls(urls, task.output);
    }
  }
  const containers = [objectOf(body)].concat(roots).filter(Boolean);
  for (const container of containers) {
    for (const field of ["data", "result", "output", "images"]) {
      const value = container[field];
      pushUrls(urls, value);
      const single = objectOf(value);
      if (single && typeof single.url === "string" && /^https?:\/\//i.test(single.url) && !urls.includes(single.url)) {
        urls.push(single.url);
      }
      if (single) {
        for (const nested of ["image_urls", "video_urls", "audio_urls", "tracks"]) {
          pushUrls(urls, single[nested]);
        }
      }
    }
  }
  return urls;
}

// The provider's own percentage for a running job (0 to 100, a number or "45%"), or null when it reports none.
// CometAPI's video polls carry it; reAPI documents none, so the panel estimates there.
function progressOf(body) {
  const top = objectOf(body);
  const roots = rootsOf(body).concat(top && Array.isArray(top.data) ? top.data.map(objectOf).filter(Boolean) : []);
  for (const root of roots) {
    const raw = root.progress;
    const value = typeof raw === "string" && /^\s*\d+(\.\d+)?\s*%?\s*$/.test(raw) ? parseFloat(raw) : raw;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100) {
      return value;
    }
  }
  return null;
}

// usage.credits, when the provider reports it. Absent is not zero, so this returns null and the field is omitted.
function creditsOf(body) {
  for (const root of rootsOf(body)) {
    const usage = objectOf(root.usage);
    if (usage && typeof usage.credits === "number" && Number.isFinite(usage.credits)) {
      return usage.credits;
    }
  }
  return null;
}

// What a provider says about its own refusal, never the headers and never the key: `error.message` and
// `error.code` when the answer is JSON, the first 200 characters of the text when it is not. A JSON answer that
// carries neither is reported as the status alone, so no whole body is ever returned.
const REFUSAL_TEXT_MAX = 200;

function scrub(value, secret) {
  if (typeof value !== "string" || !secret) {
    return value;
  }
  return value.split(secret).join("<redacted>");
}

function refusalOf(result, secret) {
  const text = typeof result.text === "string" ? result.text : "";
  let body;
  try {
    body = JSON.parse(text);
  } catch (err) {
    // Not JSON: the clipped text is the only thing the provider said.
    const clipped = scrub(text.trim().replace(/\s+/g, " "), secret).slice(0, REFUSAL_TEXT_MAX);
    return clipped ? ": " + clipped : "";
  }
  const error = objectOf(body) && objectOf(body.error);
  if (!error) {
    return "";
  }
  let detail = "";
  if (typeof error.message === "string" && error.message.trim() !== "") {
    detail = scrub(error.message.trim(), secret);
  }
  const code =
    typeof error.code === "number" || (typeof error.code === "string" && error.code.trim() !== "")
      ? scrub(String(error.code).trim(), secret)
      : "";
  if (code !== "") {
    detail = detail === "" ? "code " + code : detail + " (code " + code + ")";
  }
  return detail === "" ? "" : ": " + detail;
}

// CometAPI's poll URL is per model family, so a status call that names no kind infers it from the model.
function kindOf(model) {
  if (/^kling/i.test(model) || /^(seedance|minimax-h3|veo3\.1)/.test(model)) {
    return "video";
  }
  return "image";
}

// A create call whose outcome nobody knows: the job may exist and be charged. The mark travels on the error so the
// job is stored as "unknown" (retry only after an explicit confirmation) instead of "failed".
function unknownOutcome(text) {
  const err = new Error(text);
  err.unknownOutcome = true;
  return err;
}

const MAY_BE_CHARGED =
  "nothing was retried. The provider may still have created (and charged) the job: check its dashboard or" +
  " balance before sending the same request again";

function noteForCompleted(count) {
  if (count === 0) {
    return "completed, but the answer carried no artifact URL; nothing was downloaded";
  }
  return `completed: ${count} artifact URL(s) returned; no file was downloaded`;
}

const NOTE_BY_STATUS = {
  failed: "the provider reported a failure; nothing was downloaded",
  processing: "still running at the provider; call again in a short interval",
  queued: "queued at the provider; call again in a short interval",
  modal: "waiting for an action at the provider; nothing was done here",
  other: "unrecognised job status; nothing was downloaded",
};

// input: { provider, kind, model, prompt, options, confirmSpend }
// key: the stored API key. options: { http, timeoutMs } — http is the host Http service.
async function createJob(input, key, options) {
  const args = input && typeof input === "object" ? input : {};

  // The spend guard, first: no key read, no builder, no transport can happen before it passes.
  if (args.confirmSpend !== true) {
    throw new Error(
      "confirmSpend must be the boolean true: nyx_media_generate creates a billable job at the provider." +
        " Nothing was sent.",
    );
  }
  if (typeof key !== "string" || key.trim() === "") {
    throw new Error("a stored, non-empty key is required; nothing was sent");
  }

  // The existing builder decides every model. An unknown provider, kind, model or option throws here, before
  // any request exists.
  const request = providers.buildRequest({
    provider: args.provider,
    kind: args.kind,
    model: args.model,
    prompt: args.prompt,
    options: args.options,
  });
  // A model that answers in the POST has no job to check, so it stays out of the billable path.
  if (!request.poll) {
    throw new Error(
      `model ${request.model} answers in the POST with no job to check, so it is not in the generation path;` +
        " nothing was sent",
    );
  }

  const opts = options && typeof options === "object" ? options : {};
  const headers = {};
  for (const name of Object.keys(request.headers)) {
    headers[name] = request.headers[name];
  }
  applyAuth(request.provider, headers, key);
  // The builder answers either an already-encoded multipart string or a JSON object, and the http layer sends
  // each in the field the host expects (`body` / `json`). The body travels unchanged: nothing is rebuilt here.
  const body = request.body;
  if (!(typeof body === "string" || (body && typeof body === "object"))) {
    throw new Error("the request builder returned no usable body; nothing was sent");
  }

  // Exactly one POST. lib/http.js makes one attempt, and nothing here retries.
  const result = await http.request(
    { method: "POST", url: request.url, headers: headers, body: body, secret: key, timeoutMs: opts.timeoutMs },
    opts.http,
  );

  if (result.error) {
    throw unknownOutcome(`no answer from ${request.provider}: ${result.error}; ${MAY_BE_CHARGED}`);
  }
  if (result.status >= 500) {
    throw unknownOutcome(
      `the ${request.provider} create call failed with HTTP ${result.status}${refusalOf(result, key)}; ${MAY_BE_CHARGED}`,
    );
  }
  if (!result.ok) {
    // The status and the provider's own message, key-scrubbed and headers never: the body is not returned whole.
    throw new Error(
      `the ${request.provider} create call failed with HTTP ${result.status}` +
        `${refusalOf(result, key)}; nothing was retried`,
    );
  }

  const jobId = readJobId(request.provider, result.json);
  if (!jobId) {
    throw unknownOutcome(
      `the ${request.provider} create call answered HTTP ${result.status} with no job id, so there is nothing` +
        " to check; the body is not returned. The job may exist and be charged: check the provider's dashboard or" +
        " balance before sending the same request again",
    );
  }

  const raw = rawStatusOf(result.json);
  return {
    provider: request.provider,
    model: request.model,
    jobId: jobId,
    status: raw ? mapStatus(raw) : "queued",
    note:
      "job created at the provider; this call may already have spent credits. Check it with" +
      " nyx_media_job_status in short calls; no file is downloaded here.",
  };
}

// Synchronous generation for models that answer directly in the POST (OpenAI gpt-image, CometAPI gpt-image-*
// and CometAPI gemini-nano-banana-3). Same spend guard: confirmSpend === true, one POST, never retried.
async function runSyncJob(input, key, options) {
  const args = input && typeof input === "object" ? input : {};
  if (args.confirmSpend !== true) {
    throw new Error("confirmSpend must be the boolean true; nothing was sent.");
  }
  if (typeof key !== "string" || key.trim() === "") {
    throw new Error("a stored, non-empty key is required; nothing was sent");
  }
  const request = providers.buildRequest({
    provider: args.provider,
    kind: args.kind,
    model: args.model,
    prompt: args.prompt,
    options: args.options,
  });
  const opts = options && typeof options === "object" ? options : {};
  const headers = {};
  for (const name of Object.keys(request.headers)) {
    headers[name] = request.headers[name];
  }
  applyAuth(request.provider, headers, key);
  const body = request.body;
  if (!(typeof body === "string" || (body && typeof body === "object"))) {
    throw new Error("the request builder returned no usable body; nothing was sent");
  }
  const result = await http.request(
    {
      method: "POST",
      url: request.url,
      headers: headers,
      body: body,
      secret: key,
      timeoutMs: opts.timeoutMs || 60000,
      maxJsonBytes: 64 * 1024 * 1024,
      largeBody: true,
    },
    opts.http,
  );
  if (result.error) {
    throw unknownOutcome(`no answer from ${request.provider}: ${result.error}; ${MAY_BE_CHARGED}`);
  }
  if (result.status >= 500) {
    throw unknownOutcome(
      `the ${request.provider} create call failed with HTTP ${result.status}${refusalOf(result, key)}; ${MAY_BE_CHARGED}`,
    );
  }
  if (!result.ok) {
    throw new Error(`the ${request.provider} create call failed with HTTP ${result.status}${refusalOf(result, key)}; nothing was retried`);
  }
  if (!result.json) {
    throw unknownOutcome(
      `the ${request.provider} call answered HTTP ${result.status} but its body could not be read (cut or too large); ${MAY_BE_CHARGED}`,
    );
  }
  const artifacts = artifactUrls(result.json);
  const b64Images = [];
  let detectedExt = "";
  const top = objectOf(result.json);
  const list = top && Array.isArray(top.data) ? top.data : [];
  for (const item of list) {
    if (item && typeof item.b64_json === "string" && item.b64_json.length > 0) {
      b64Images.push(item.b64_json);
    }
  }
  // Google Gemini generateContent returns inlineData { mimeType, data } inside candidates[].content.parts[].
  const candidates = top && Array.isArray(top.candidates) ? top.candidates : [];
  for (const cand of candidates) {
    const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
    for (const part of parts) {
      const inline = part && (part.inlineData || part.inline_data);
      if (inline && typeof inline.data === "string" && inline.data.length > 0) {
        b64Images.push(inline.data);
        const mime = String(inline.mimeType || inline.mime_type || "").toLowerCase();
        if (!detectedExt) {
          if (mime.includes("jpeg") || mime.includes("jpg")) detectedExt = "jpg";
          else if (mime.includes("webp")) detectedExt = "webp";
          else if (mime.includes("png")) detectedExt = "png";
        }
      }
    }
  }
  const ext =
    detectedExt ||
    (args.options && typeof args.options.output_format === "string" && /^(png|jpe?g|webp)$/i.test(args.options.output_format)
      ? args.options.output_format.toLowerCase().replace("jpeg", "jpg")
      : "png");
  if (artifacts.length === 0 && b64Images.length === 0) {
    let reason = "";
    if (candidates.length > 0) {
      const c0 = candidates[0] || {};
      const fin = typeof c0.finishReason === "string" ? c0.finishReason : "";
      const parts0 = c0.content && Array.isArray(c0.content.parts) ? c0.content.parts : [];
      const textPart = parts0.find((p) => p && typeof p.text === "string" && p.text.trim() !== "");
      if (fin && fin !== "STOP") reason = "finishReason=" + fin;
      if (textPart) reason = (reason ? reason + ": " : "") + scrub(textPart.text.trim(), key).slice(0, 180);
    }
    throw new Error(
      `the ${request.provider} response contained no image or artifact URL` + (reason ? ` (${reason})` : ""),
    );
  }
  const jobId = readJobId(request.provider, result.json) || "sync-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1679616).toString(36);
  return {
    provider: request.provider,
    model: request.model,
    jobId: jobId,
    status: "completed",
    sync: true,
    artifacts: artifacts,
    b64Images: b64Images,
    ext: ext,
    credits: creditsOf(result.json),
  };
}

// input: { provider, jobId, model?, kind? }
// One GET, once. No loop and no wait.
async function jobStatus(input, key, options) {
  const args = input && typeof input === "object" ? input : {};
  if (!providers.PROVIDERS.includes(args.provider)) {
    throw new Error(
      `provider must be one of ${providers.PROVIDERS.join(", ")}; got ${JSON.stringify(args.provider)}`,
    );
  }
  const provider = args.provider;
  if (typeof key !== "string" || key.trim() === "") {
    throw new Error("a stored, non-empty key is required; nothing was sent");
  }

  const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
  if (jobId === "") {
    throw new Error("jobId must be a non-empty string");
  }
  // Refused before any request: a slash or a dot-dot could reshape the poll URL.
  if (!JOB_ID_PATTERN.test(jobId)) {
    throw new Error(
      `jobId must match [A-Za-z0-9._-] and be 1 to ${JOB_ID_MAX} characters; got ${JSON.stringify(args.jobId)}`,
    );
  }

  const model = typeof args.model === "string" && args.model.trim() !== "" ? args.model.trim() : "";
  let kind = args.kind;
  if (provider === "cometapi") {
    // CometAPI's poll URL belongs to the model family, so the same model as the create call is required.
    if (model === "") {
      throw new Error(
        "model is required to check a cometapi job: its poll URL is per model family; pass the create call's model",
      );
    }
    if (kind !== "image" && kind !== "video" && kind !== "music") {
      kind = kindOf(model);
    }
  }

  const poll = providers.pollUrlFor(provider, kind, model);
  if (!poll) {
    throw new Error(
      `provider ${provider} has no job to poll${model ? " for model " + model : ""}: its call answers in the POST`,
    );
  }
  const url = poll.url.split("{id}").join(encodeURIComponent(jobId));

  const opts = options && typeof options === "object" ? options : {};
  const pollHeaders = { Accept: "application/json" };
  applyAuth(provider, pollHeaders, key);
  const result = await http.request(
    {
      method: "GET",
      url: url,
      headers: pollHeaders,
      secret: key,
      timeoutMs: opts.timeoutMs,
      maxJsonBytes: provider === "google" ? 64 * 1024 * 1024 : undefined,
      largeBody: provider === "google",
    },
    opts.http,
  );

  if (result.error) {
    throw new Error(`no answer from ${provider}: ${result.error}`);
  }
  if (!result.ok) {
    throw new Error(`the ${provider} job lookup failed with HTTP ${result.status}`);
  }

  if (provider === "google") {
    const top = objectOf(result.json);
    const urls = [];
    const inline = [];
    if (!top) {
      throw new Error("the google job lookup answered with a body that could not be read");
    }
    let status = "processing";
    if (top && typeof top.status === "string") {
      // Interactions API (gemini-omni-1.2-flash)
      const st = top.status.trim().toLowerCase();
      if (st === "completed" || st === "active" || st === "succeeded") status = "completed";
      else if (st === "failed" || st === "cancelled" || st === "canceled" || st === "error") status = "failed";
      else status = "processing";
      const outputs = (Array.isArray(top.outputs) ? top.outputs : []).slice();
      // The REST answer carries the video in steps[].content[], and a GET gives it as base64 in `data` even when
      // the job was created with URI delivery (ai.google.dev/gemini-api/docs/omni, read 2026-12-22). Only the
      // model's own output counts: a user_input step holds the reference images.
      for (const step of Array.isArray(top.steps) ? top.steps : []) {
        if (objectOf(step) && step.type === "model_output" && Array.isArray(step.content)) {
          for (const part of step.content) {
            if (objectOf(part) && part.type === "video") outputs.push(part);
          }
        }
      }
      if (objectOf(top.output_video)) outputs.push(top.output_video);
      for (const item of outputs) {
        if (objectOf(item) && typeof item.data === "string" && item.data !== "") {
          if (!inline.some((have) => have.data === item.data)) {
            inline.push({ data: item.data, mimeType: typeof item.mime_type === "string" ? item.mime_type : "video/mp4" });
          }
          continue;
        }
        const uri =
          item && typeof item.uri === "string"
            ? item.uri
            : item && item.video && typeof item.video.uri === "string"
              ? item.video.uri
              : item && typeof item.url === "string"
                ? item.url
                : "";
        if (/^https?:\/\//i.test(uri) && !urls.includes(uri)) urls.push(uri);
      }
    } else {
      // Legacy predictLongRunning operations API
      const done = top && top.done === true;
      const failed = top && top.error != null;
      status = failed ? "failed" : done ? "completed" : "processing";
      const samples =
        top &&
        top.response &&
        top.response.generateVideoResponse &&
        Array.isArray(top.response.generateVideoResponse.generatedSamples)
          ? top.response.generateVideoResponse.generatedSamples
          : [];
      for (const s of samples) {
        const uri = s && s.video && typeof s.video.uri === "string" ? s.video.uri : "";
        if (/^https?:\/\//i.test(uri) && !urls.includes(uri)) urls.push(uri);
      }
    }
    const out = {
      provider: provider,
      jobId: jobId,
      status: status,
      note:
        status !== "completed"
          ? NOTE_BY_STATUS[status]
          : inline.length > 0
            ? `completed: ${inline.length} file(s) came inside the answer`
            : noteForCompleted(urls.length),
    };
    if (status === "completed") {
      out.artifacts = urls;
      if (inline.length > 0) out.inline = inline;
    }
    return out;
  }

  const raw = rawStatusOf(result.json);
  const status = raw ? mapStatus(raw) : "other";
  const out = {
    provider: provider,
    jobId: jobId,
    status: status,
    note: status === "completed" ? noteForCompleted(artifactUrls(result.json).length) : NOTE_BY_STATUS[status],
  };
  if (raw) {
    out.providerStatus = raw;
  }
  if (status === "processing" || status === "queued") {
    const progress = progressOf(result.json);
    if (progress !== null) {
      out.progress = progress;
    }
  }
  if (status === "completed") {
    out.artifacts = artifactUrls(result.json);
    const credits = creditsOf(result.json);
    if (credits !== null) {
      out.credits = credits;
    }
  }
  return out;
}

module.exports = {
  createJob,
  runSyncJob,
  jobStatus,
  mapStatus,
  readJobId,
  JOB_ID_PATTERN,
  JOB_ID_MAX,
};
