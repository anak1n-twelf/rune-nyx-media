"use strict";

// What a request costs before it is made, in US dollars, or null when nobody can say. Only published prices are used:
// the provider's own bill is what counts, so the interface shows these with "≈".
const beat = require("./beat-models");
const catalog = require("./catalog");
const mjops = require("./mjops");
const reapiModels = require("./reapi-models");
const speech = require("./speech");

// reAPI: 1,000 credits are one dollar.
const USD_PER_CREDIT = 0.001;

function creditsOf(request) {
  const kind = request.kind || "image";
  const model = String(request.model || "");
  const options = request.options && typeof request.options === "object" ? request.options : {};
  if ((kind === "image" && model === "midjourney") || (kind === "video" && model === "midjourney-video")) {
    return mjops.credits(kind, options);
  }
  if (kind === "image" && model === "midjourney-v9") {
    return mjops.creditsV9(options);
  }
  if (kind === "image" && reapiModels.has(model)) {
    return reapiModels.credits(model, options);
  }
  return null;
}

function usdOf(request) {
  if (!request || typeof request !== "object" || !request.model) return null;
  if (request.provider === "reapi") {
    let credits = null;
    try {
      credits = creditsOf(request);
    } catch (err) {
      // Options that do not fit have no price; the builder says what is wrong.
    }
    if (typeof credits === "number" && Number.isFinite(credits)) return credits * USD_PER_CREDIT;
  }
  if (speech.has(request.provider)) return speech.usd(request.provider, request.model, request.prompt);
  if (request.provider === "beatapi") return beat.usd(request.model, request.options);
  const known = catalog.estimateCost({ provider: request.provider, kind: request.kind || "image", model: request.model });
  return known && known.known === true ? known.amountUsd : null;
}

// Cents need no more than two decimals; what costs less than a dollar shows its tenths of a cent.
function money(usd) {
  if (usd === 0) return "0";
  if (usd < 0.1) return usd.toFixed(3);
  return usd < 1 ? usd.toFixed(3).replace(/0$/, "") : usd.toFixed(2);
}

module.exports = { money, usdOf: usdOf };
