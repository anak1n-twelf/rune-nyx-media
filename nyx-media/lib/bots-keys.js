"use strict";

// The voice keys the user already gave to the Bots plugin, so that they need not be pasted twice. Bots keeps them in
// `.env` in its own data folder, beside this plugin's. They are only read: a key saved in Nyx Studio comes first, and
// nothing here writes, copies or deletes what belongs to Bots.
//
// findstr hands over the lines of these three names and no other. Its command line carries the names, never a key.

const LINES = { elevenlabs: "ELEVENLABS_API_KEY", xai: "XAI_API_KEY", fishaudio: "FISH_API_KEY" };
// Several questions at once cost one reading; after this long the keys are not kept in memory.
const KEEP_MS = 10000;

// Bots' file, from this plugin's data folder: they are neighbours.
function fileOf(dataDir) {
  const at = typeof dataDir === "string" ? dataDir.replace(/[\\/]+$/, "") : "";
  const cut = Math.max(at.lastIndexOf("\\"), at.lastIndexOf("/"));
  return cut > 0 && !at.includes('"') ? at.slice(0, cut) + "\\bots\\.env" : "";
}

function parse(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    // The first line of the file may start with a byte order mark, in whatever way it was decoded.
    const found = /^[^A-Za-z#]*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    const provider = found && Object.keys(LINES).find((one) => LINES[one] === found[1]);
    const value = found ? found[2].replace(/^["']|["']$/g, "") : "";
    if (provider && !out[provider] && /^[\x21-\x7e]{1,500}$/.test(value)) out[provider] = value;
  }
  return out;
}

// deps: { process, dataDir: () => string, now }
function create(deps) {
  const now = deps.now || Date.now;
  let last = null;

  async function read() {
    const file = fileOf(deps.dataDir());
    if (!file || !deps.process || typeof deps.process.RunAsync !== "function") return {};
    try {
      const out = await deps.process.RunAsync({
        program: "findstr.exe",
        args: Object.values(LINES).map((name) => "/C:" + name).concat(file),
        timeout: 10,
      });
      return parse(out && out.stdout);
    } catch (err) {
      return {};
    }
  }

  return {
    has: (provider) => Object.prototype.hasOwnProperty.call(LINES, provider),
    get: async (provider) => {
      if (!last || now() - last.at >= KEEP_MS) {
        const mine = { at: now(), keys: read() };
        last = mine;
        if (deps.wait) deps.wait(KEEP_MS / 1000, () => last === mine && (last = null));
      }
      return (await last.keys)[provider] || "";
    },
  };
}

module.exports = { create, parse, fileOf };
