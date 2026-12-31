"use strict";

// What can be done next with ONE finished image: the provider's own follow-up actions, as requests that become an
// approval draft. Pure: the panel lists them and init.js turns the chosen one into the draft.
const beat = require("./beat-models");
const mjops = require("./mjops");

const VARY = [
  { id: "vary-subtle", key: "followup.varySubtle", title: "Vary subtly", icon: "branch", main: true, options: { action: "low_variation" } },
  { id: "vary-strong", key: "followup.varyStrong", title: "Vary strongly", icon: "branch-out", main: true, options: { action: "high_variation" } },
  { id: "upscale", key: "followup.upscale", title: "Upscale", icon: "outline-maximize", main: true, options: { action: "upscale" } },
  { id: "animate", key: "followup.animate", title: "Animate", icon: "outline-video", main: true, video: true, options: {} },
  { id: "reroll", key: "followup.reroll", title: "Make four more", icon: "refresh", whole: true, options: { action: "reroll" } },
  { id: "zoom-1.5", key: "followup.zoom15", title: "Zoom out 1.5×", icon: "outline-magnifier-minus", options: { action: "zoom", zoom_ratio: 1.5 } },
  { id: "zoom-2", key: "followup.zoom2", title: "Zoom out 2×", icon: "outline-magnifier-minus", options: { action: "zoom", zoom_ratio: 2 } },
  { id: "pan-left", key: "followup.panLeft", title: "Extend to the left", icon: "arrow-left", options: { action: "pan", direction: "left" } },
  { id: "pan-right", key: "followup.panRight", title: "Extend to the right", icon: "arrow-right", options: { action: "pan", direction: "right" } },
  { id: "pan-up", key: "followup.panUp", title: "Extend upwards", icon: "arrow-up", options: { action: "pan", direction: "up" } },
  { id: "pan-down", key: "followup.panDown", title: "Extend downwards", icon: "outline-chevron-down", options: { action: "pan", direction: "down" } },
];

// Midjourney V9 on BeatAPI goes on in one way: four variations of an image.
const BEAT = [{ id: "vary", key: "followup.vary", title: "Vary", icon: "branch", main: true, options: { action: "variation" } }];

const USD_PER_CREDIT = 0.001;

function isBeat(job) {
  return Boolean(job && job.provider === "beatapi" && beat.isMidjourney(job.model));
}

function specsOf(job) {
  return isBeat(job) ? BEAT : VARY;
}

// A 4K picture there has no follow-up.
function continues(job) {
  return ((job.retryRequest && job.retryRequest.options) || {}).quality !== "4k";
}

function isMidjourney(job) {
  return Boolean(
    job &&
      (job.provider === "reapi" ? job.model === "midjourney" : isBeat(job) && continues(job)) &&
      job.state === "completed" &&
      (job.kind || "image") === "image" &&
      typeof job.jobId === "string" &&
      job.jobId !== "" &&
      job.jobId !== job.draftId,
  );
}

// Whether the files are the provider's images one by one, in its order: only then does a position name the same image.
function countOf(job) {
  const files = Array.isArray(job.files) ? job.files.length : 0;
  const artifacts = Array.isArray(job.artifacts) ? job.artifacts.length : 0;
  if (artifacts > 0 && files > 0 && artifacts !== files) return 0;
  const count = artifacts || files;
  return count <= 4 ? count : 0;
}

function speedOf(job) {
  const options = (job.retryRequest && job.retryRequest.options) || {};
  return typeof options.speed === "string" ? options.speed : undefined;
}

function requestOf(job, index, spec) {
  if (spec.video) {
    return {
      provider: "reapi",
      kind: "video",
      model: "midjourney-video",
      prompt: promptOf(job),
      options: { task_id: job.jobId, index: index },
    };
  }
  const options = Object.assign({ task_id: job.jobId }, spec.options);
  if (!spec.whole) options.index = index + 1;
  // It runs at the quality of its source, which it knows.
  if (isBeat(job)) return { provider: "beatapi", kind: "image", model: job.model, prompt: promptOf(job), options: options };
  const speed = speedOf(job);
  if (speed) options.speed = speed;
  return { provider: "reapi", kind: "image", model: "midjourney", prompt: promptOf(job), options: options };
}

function promptOf(job) {
  const kept = job.retryRequest && typeof job.retryRequest.prompt === "string" ? job.retryRequest.prompt : "";
  return kept || job.prompt || "Midjourney";
}

// The follow-ups of the image at `index` (from 0): { id, key, title, icon, main, usd, request }.
function list(job, index) {
  const at = Number.isInteger(index) && index >= 0 ? index : 0;
  if (!isMidjourney(job)) return [];
  const count = countOf(job);
  return specsOf(job).filter((spec) => spec.whole || at < count).map((spec) => {
    const request = requestOf(job, at, spec);
    const quality = ((job.retryRequest && job.retryRequest.options) || {}).quality;
    const credits = isBeat(job) ? null : mjops.credits(request.kind, request.options);
    return {
      id: spec.id,
      key: spec.key,
      title: spec.title,
      icon: spec.icon,
      main: spec.main === true,
      usd: isBeat(job)
        ? beat.usd(job.model, { quality: quality })
        : typeof credits === "number" ? credits * USD_PER_CREDIT : null,
      request: request,
    };
  });
}

function find(job, index, id) {
  return list(job, index).find((item) => item.id === id) || null;
}

// What a stored request does to which image: { spec, index } from 0 (null for the whole grid), or null when it is a
// plain creation.
function read(job) {
  const request = (job && (job.request || job.retryRequest)) || {};
  const options = request.options || {};
  if (typeof options.task_id !== "string") return null;
  const video = job.model === "midjourney-video";
  if (!video && job.model !== "midjourney" && !beat.isMidjourney(job.model)) return null;
  const spec = specsOf(job).find((one) => (video ? one.video === true : one.video !== true && Object.keys(one.options).every((key) => one.options[key] === options[key])));
  if (!spec) return null;
  const at = Number.isInteger(options.index) ? options.index - (video ? 0 : 1) : null;
  return { id: spec.id, key: spec.key, title: spec.title, index: spec.whole ? null : at, taskId: options.task_id, speed: options.speed };
}

module.exports = { read: read, list: list, find: find, isMidjourney: isMidjourney, promptOf: promptOf };
