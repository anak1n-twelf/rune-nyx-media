"use strict";

// What went wrong, in words a person can use. Providers answer in their own English, each in its own way; this reads
// which of a few known problems it is, so the app can say it in the user's language with the one thing that helps.
// The provider's own message is never lost: it is shown below, smaller.

// The first that fits wins: a full account often answers 403 or 429, and its message says which it was.
const KNOWN = [
  ["balance", /http 402|insufficient|(no|not enough|out of|low) (balance|credits?|funds)|(balance|credits?|quota)[^.]{0,30}(exceed|exhaust|too low|not enough|used up)|billing/],
  ["blocked", /moderation|content.?policy|safety|sensitive|nsfw|prohibited|flagged|violat|copyright|disallowed content/],
  ["key", /http 40[13]\b|key was refused|(invalid|incorrect|wrong|expired)[^.]{0,20}(key|token)|no \S+ key is stored|not signed in|unauthori[sz]ed/],
  ["busy", /http 429|rate.?limit|too many requests|overloaded|at capacity/],
  ["offline", /could not be reached|connection refused|enotfound|econnrefused|dns|error sending request/],
  ["model", /http 404|no such (route|model)|model[^.]{0,40}not (found|exist|available)|unknown model/],
  ["down", /http 5\d\d|internal (server )?error|service unavailable/],
  ["settings", /http 4(00|22)|\boption \S+ (must|needs)|unknown option|invalid (parameter|size|value|request)|unsupported/],
];

// What helps with each: "account" opens the provider in Settings, "edit" takes the request back to the composer.
const HELP = { balance: "account", key: "account", blocked: "edit", model: "edit", settings: "edit" };

function codeOf(text) {
  const words = String(text || "").toLowerCase();
  const found = words === "" ? null : KNOWN.find((one) => one[1].test(words));
  return found ? found[0] : "";
}

// { code, help } of a job that did not end well; code "" when only its own message says it.
function read(job) {
  const code = job.state === "unknown" ? "unsure" : job.state === "failed" || job.state === "error" ? codeOf(job.error) : "";
  return { code: code, help: HELP[code] || "" };
}

// The sentence for a job. say(key, args, fallback) translates.
function words(job, say) {
  const code = read(job).code;
  return code ? say("trouble." + code, {}, "") || job.error || "" : job.error || "";
}

// The provider's own words, without the ones this plugin puts around them.
function detail(text) {
  return String(text || "")
    .replace(/^.*?\bHTTP (\d{3})\b:?\s*/, "HTTP $1 · ")
    .replace(/[.;]*\s*(nothing was (retried|sent|made)|it may have been charged)\b.*$/i, "")
    .trim()
    .replace(/ ·$/, "");
}

module.exports = { codeOf, read, words, detail };
