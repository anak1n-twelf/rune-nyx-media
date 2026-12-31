"use strict";

// A memo redraws only when its version changes, and a field inside it is drawn with it: without the version of its
// editor the field takes the keys and shows nothing. Every memo with a field puts this in its version.
function versionOf(editors) {
  return editors.map((editor) => (editor ? (typeof editor.Version === "function" ? editor.Version() : editor.Text()) : "")).join(",");
}

module.exports = { versionOf: versionOf };
