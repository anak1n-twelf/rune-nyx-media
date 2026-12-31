"use strict";

// Node-only checks for lib/sref.js. Run with: node test/sref.test.js

const assert = require("node:assert/strict");
const sref = require("../lib/sref");

const {
  MAX_STYLE_REFS,
  normalize,
  normalizeVersion,
  read,
  withCode,
  styleVersionWarning,
  keyForRows,
  normalizeLibrary,
  upsertStyle,
  deleteStyle,
} = sref;

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("ok - " + name);
  } catch (err) {
    failures.push({ name: name, err: err });
    console.error("FAIL - " + name);
    console.error(err && err.stack ? err.stack : err);
  }
}

// -----------------------------------------------------------------------------------------------
// Exports

test("exports every helper and MAX_STYLE_REFS", () => {
  assert.equal(MAX_STYLE_REFS, 200);
  assert.equal(sref.MAX_STYLE_REFS, 200);
  for (const name of [
    "normalize",
    "normalizeVersion",
    "read",
    "withCode",
    "styleVersionWarning",
    "keyForRows",
    "normalizeLibrary",
    "upsertStyle",
    "deleteStyle",
  ]) {
    assert.equal(typeof sref[name], "function", name);
  }
});

// -----------------------------------------------------------------------------------------------
// normalize

test("normalize accepts plain and prefixed numeric codes", () => {
  assert.equal(normalize("12345"), "12345");
  assert.equal(normalize("0"), "0");
  assert.equal(normalize("  --sref 12345  "), "12345");
  assert.equal(normalize("--SREF\t99"), "99");
  assert.equal(normalize("12345678901234567890"), "12345678901234567890");
});

test("normalize rejects everything else", () => {
  assert.equal(normalize(""), "");
  assert.equal(normalize("   "), "");
  assert.equal(normalize(null), "");
  assert.equal(normalize(undefined), "");
  assert.equal(normalize({}), "");
  assert.equal(normalize("abc"), "");
  assert.equal(normalize("-123"), "");
  assert.equal(normalize("12a"), "");
  assert.equal(normalize("123 456"), "");
  assert.equal(normalize("123456789012345678901"), "");
  assert.equal(normalize("--sref "), "");
  assert.equal(normalize("--sref abc"), "");
  assert.equal(normalize("--sref --sv 6"), "");
});

// -----------------------------------------------------------------------------------------------
// normalizeVersion

test("normalizeVersion accepts only Auto, 4 and 6, plain or prefixed", () => {
  assert.equal(normalizeVersion(""), "");
  assert.equal(normalizeVersion("  "), "");
  assert.equal(normalizeVersion(null), "");
  assert.equal(normalizeVersion(undefined), "");
  assert.equal(normalizeVersion("4"), "4");
  assert.equal(normalizeVersion("6"), "6");
  assert.equal(normalizeVersion(" --sv 4 "), "4");
  assert.equal(normalizeVersion("--SV\t6"), "6");
  assert.equal(normalizeVersion("--sv"), null);
});

test("normalizeVersion returns null for invalid versions", () => {
  assert.equal(normalizeVersion("5"), null);
  assert.equal(normalizeVersion("7"), null);
  assert.equal(normalizeVersion("8"), null);
  assert.equal(normalizeVersion("46"), null);
  assert.equal(normalizeVersion("v4"), null);
  assert.equal(normalizeVersion("abc"), null);
  assert.equal(normalizeVersion("--sv 7"), null);
  assert.equal(normalizeVersion("--sv --sref 123"), null);
});

// -----------------------------------------------------------------------------------------------
// read

test("read reports absence cleanly", () => {
  assert.deepEqual(read("a cat at sunrise"), { present: false, code: "", label: "", sv: "" });
  assert.deepEqual(read(""), { present: false, code: "", label: "", sv: "" });
  assert.deepEqual(read(null), { present: false, code: "", label: "", sv: "" });
});

test("read parses --sref without eating trailing prose", () => {
  assert.deepEqual(read("a cat --sref 123 at sunrise"), {
    present: true,
    code: "123",
    label: "123",
    sv: "",
  });
  assert.deepEqual(read("a cat --sref 123 --sw 200 --ar 16:9"), {
    present: true,
    code: "123",
    label: "123",
    sv: "",
  });
});

test("read parses --sref and --sv together", () => {
  assert.deepEqual(read("a cat --sref 123 --sv 6"), {
    present: true,
    code: "123",
    label: "123",
    sv: "6",
  });
  assert.deepEqual(read("a cat --sref 123 --sv 4 at night"), {
    present: true,
    code: "123",
    label: "123",
    sv: "4",
  });
});

test("read uses the last --sref and the last --sv", () => {
  assert.deepEqual(read("a --sref 111 --sref 222 --sv 4 --sv 6"), {
    present: true,
    code: "222",
    label: "222",
    sv: "6",
  });
});

test("read keeps multiple numeric codes in label and leaves code empty", () => {
  assert.deepEqual(read("a cat --sref 123 456 --sw 200"), {
    present: true,
    code: "",
    label: "123 456",
    sv: "",
  });
});

test("read reports --sv even when no --sref is present", () => {
  assert.deepEqual(read("a cat --sv 6"), { present: false, code: "", label: "", sv: "6" });
});

// -----------------------------------------------------------------------------------------------
// withCode

test("withCode inserts into a prompt with no flags", () => {
  assert.equal(withCode("a cat", "123"), "a cat --sref 123");
  assert.equal(withCode("", "123"), "--sref 123");
  assert.equal(withCode("a cat", "--sref 123"), "a cat --sref 123");
});

test("withCode inserts --sv 4 or --sv 6 when the third argument is passed", () => {
  assert.equal(withCode("a cat", "123", "4"), "a cat --sref 123 --sv 4");
  assert.equal(withCode("a cat", "123", "6"), "a cat --sref 123 --sv 6");
  assert.equal(withCode("a cat", "123", "--sv 6"), "a cat --sref 123 --sv 6");
});

test("withCode replaces existing --sref while preserving --sw, --ar and trailing prose", () => {
  const prompt = "a cat --sref 111 --sw 200 --ar 16:9";
  const out = withCode(prompt, "456");
  assert.equal(out, "a cat --sw 200 --ar 16:9 --sref 456");
  assert.ok(out.includes("--sw 200"));
  assert.ok(out.includes("--ar 16:9"));
  assert.equal((out.match(/--sref/g) || []).length, 1);

  const prose = "a castle --sref 123 at sunrise --sw 200";
  const proseOut = withCode(prose, "789");
  assert.equal(proseOut, "a castle at sunrise --sw 200 --sref 789");
  assert.ok(proseOut.includes("at sunrise"));
  assert.ok(!proseOut.includes("789 at"));
});

test("withCode replaces the --sref/--sv pair deterministically without duplicates", () => {
  const messy = "a --sref 1 --sref 2 --sv 4 b";
  assert.equal(withCode(messy, "9", "6"), "a b --sref 9 --sv 6");

  const paired = "a cat --sref 1 --sv 4 --sw 200";
  assert.equal(withCode(paired, "2", "6"), "a cat --sw 200 --sref 2 --sv 6");

  const once = withCode("a cat --sw 200 --ar 16:9 at dusk", "123", "6");
  const twice = withCode(once, "123", "6");
  assert.equal(twice, once);
  assert.equal((twice.match(/--sref/g) || []).length, 1);
  assert.equal((twice.match(/--sv/g) || []).length, 1);
});

test("withCode keeps handwritten --sv on two-argument calls", () => {
  assert.equal(withCode("a cat --sref 1 --sv 4", "2"), "a cat --sv 4 --sref 2");
});

test("withCode removes --sv when called with an explicit empty version", () => {
  assert.equal(withCode("a cat --sref 1 --sv 4", "2", ""), "a cat --sref 2");
  assert.equal(withCode("a cat --sref 1 --sv 6 --sw 200", "2", ""), "a cat --sw 200 --sref 2");
});

test("withCode deletes --sref and preserves the rest of the prompt", () => {
  assert.equal(
    withCode("a cat --sref 123 at sunrise --sw 200", ""),
    "a cat at sunrise --sw 200",
  );
  assert.equal(withCode("--sref 123", ""), "");
  assert.equal(withCode("a cat --sref 1 --sv 6", ""), "a cat --sv 6");
});

test("withCode deletion with a third argument removes --sref and --sv", () => {
  assert.equal(withCode("a cat --sref 1 --sv 6 --sw 200", "", ""), "a cat --sw 200");
  assert.equal(withCode("a cat --sref 1 --sv 6", "", "4"), "a cat");
});

test("withCode throws on an invalid code", () => {
  assert.throws(() => withCode("a cat", "abc"), Error);
  assert.throws(() => withCode("a cat", "123456789012345678901"), Error);
  assert.throws(() => withCode("a cat", "--sref abc"), Error);
  assert.throws(() => withCode("a cat", "12 34"), Error);
  assert.throws(() => withCode("a cat", "   "), Error);
});

test("withCode throws on an invalid sv", () => {
  assert.throws(() => withCode("a cat", "123", "5"), Error);
  assert.throws(() => withCode("a cat", "123", "7"), Error);
  assert.throws(() => withCode("a cat", "123", "--sv 7"), Error);
  assert.throws(() => withCode("a cat", "123", "abc"), Error);
});

// -----------------------------------------------------------------------------------------------
// styleVersionWarning

test("styleVersionWarning warns for reAPI Midjourney V8.1 and V8.2 with --sv", () => {
  const model = { provider: "reapi", id: "midjourney" };
  const prompt = "a cat --sref 123 --sv 6";
  const w81 = styleVersionWarning(model, prompt, { version: "8.1" });
  assert.ok(w81.length > 0);
  assert.ok(w81.includes("V8.1"));
  assert.ok(w81.includes("--sv 6"));
  assert.ok(w81.includes("reAPI"));
  assert.equal(prompt, "a cat --sref 123 --sv 6");

  const w82 = styleVersionWarning(model, prompt, { version: "8.2" });
  assert.ok(w82.includes("V8.2"));
  assert.ok(w82.includes("--sv 6"));
});

test("styleVersionWarning returns empty for V7 and other non-V8.1/V8.2 versions", () => {
  const model = { provider: "reapi", id: "midjourney" };
  const prompt = "a cat --sref 123 --sv 4";
  assert.equal(styleVersionWarning(model, prompt, { version: "7" }), "");
  assert.equal(styleVersionWarning(model, prompt, { version: "6.1" }), "");
  assert.equal(styleVersionWarning(model, prompt, {}), "");
});

test("styleVersionWarning returns empty when the prompt has no --sv", () => {
  const model = { provider: "reapi", id: "midjourney" };
  assert.equal(styleVersionWarning(model, "a cat --sref 123", { version: "8.1" }), "");
  assert.equal(styleVersionWarning(model, "a cat", { version: "8.2" }), "");
});

test("styleVersionWarning returns empty for other providers and models", () => {
  assert.equal(
    styleVersionWarning({ provider: "cometapi", id: "midjourney" }, "a cat --sv 6", { version: "8.1" }),
    "",
  );
  assert.equal(
    styleVersionWarning({ provider: "reapi", id: "gpt-image-2.4" }, "a cat --sv 6", { version: "8.1" }),
    "",
  );
  assert.equal(styleVersionWarning(null, "a cat --sv 6", { version: "8.1" }), "");
});

test("styleVersionWarning reads the version from the model id and control default", () => {
  assert.ok(
    styleVersionWarning({ provider: "reapi", id: "midjourney-v8-2" }, "a cat --sv 4").includes("V8.2"),
  );
  assert.ok(
    styleVersionWarning({ provider: "reapi", id: "midjourney-v8-1" }, "a cat --sv 6").includes("V8.1"),
  );
  const withDefault = {
    provider: "reapi",
    id: "midjourney",
    controls: [{ key: "version", default: "8.2" }],
  };
  assert.ok(styleVersionWarning(withDefault, "a cat --sv 6", {}).includes("V8.2"));
});

test("styleVersionWarning supports string model forms and provider in settings", () => {
  assert.ok(
    styleVersionWarning("reapi:midjourney", "a cat --sv 6", { version: "8.1" }).includes("V8.1"),
  );
  assert.ok(
    styleVersionWarning("midjourney", "a cat --sv 6", { provider: "reapi", version: "8.2" }).includes("V8.2"),
  );
  assert.equal(
    styleVersionWarning("midjourney", "a cat --sv 6", { provider: "cometapi", version: "8.1" }),
    "",
  );
});

// -----------------------------------------------------------------------------------------------
// keyForRows

test("keyForRows returns the matching saved id", () => {
  const rows = [
    { id: "a", code: "111", sv: "" },
    { id: "b", code: "222", sv: "4" },
    { id: "c", code: "222", sv: "6" },
    { id: "d", code: "333" },
  ];
  assert.equal(keyForRows(rows, "cat --sref 111"), "a");
  assert.equal(keyForRows(rows, "cat --sref 222 --sv 4"), "b");
  assert.equal(keyForRows(rows, "cat --sref 222 --sv 6 at dawn"), "c");
  assert.equal(keyForRows(rows, "cat --sref 333 --sw 200"), "d");
});

test("keyForRows detects manual, missing and non-matching prompts", () => {
  const rows = [
    { id: "a", code: "111", sv: "" },
    { id: "b", code: "222", sv: "4" },
  ];
  assert.equal(keyForRows(rows, "cat with no style"), "");
  assert.equal(keyForRows(rows, "cat --sref 222"), "__manual");
  assert.equal(keyForRows(rows, "cat --sref 999 --sv 4"), "__manual");
  assert.equal(keyForRows(rows, "cat --sref abc"), "__manual");
  assert.equal(keyForRows([], "cat --sref 123"), "__manual");
  assert.equal(keyForRows(null, "cat --sref 123"), "__manual");
  assert.equal(keyForRows(rows, "cat --sv 4"), "");
});

// -----------------------------------------------------------------------------------------------
// normalizeLibrary

test("normalizeLibrary accepts a JSON string or an array and cleans entries", () => {
  const longNotes = "n".repeat(300);
  const input = [
    null,
    "nope",
    [],
    {},
    { id: "a", name: "  Film  ", code: "--sref 123", sv: "--sv 6", notes: "  grain  ", extra: true },
    { id: "b", name: "Clean", code: "456", notes: longNotes },
    { id: "c", name: "   ", code: "789", sv: "" },
    { id: "d", name: "Bad code", code: "abc", sv: "" },
    { id: "e", name: "Bad sv", code: "999", sv: "7" },
    { id: "f", name: "No sv", code: "111" },
  ];
  const expected = [
    { id: "a", name: "Film", code: "123", sv: "6", notes: "grain" },
    { id: "b", name: "Clean", code: "456", sv: "", notes: "n".repeat(240) },
    { id: "f", name: "No sv", code: "111", sv: "", notes: "" },
  ];
  assert.deepEqual(normalizeLibrary(input), expected);
  assert.deepEqual(normalizeLibrary(JSON.stringify(input)), expected);
});

test("normalizeLibrary handles invalid JSON and non-array inputs", () => {
  assert.deepEqual(normalizeLibrary("not json"), []);
  assert.deepEqual(normalizeLibrary("{}"), []);
  assert.deepEqual(normalizeLibrary("42"), []);
  assert.deepEqual(normalizeLibrary("null"), []);
  assert.deepEqual(normalizeLibrary(null), []);
  assert.deepEqual(normalizeLibrary(undefined), []);
  assert.deepEqual(normalizeLibrary({ id: "a", name: "A", code: "1" }), []);
});

test("normalizeLibrary caps at MAX_STYLE_REFS and generates missing ids", () => {
  const many = [];
  for (let i = 0; i < MAX_STYLE_REFS + 5; i += 1) {
    many.push({ id: "s" + i, name: "Style " + i, code: String(1000 + i) });
  }
  const capped = normalizeLibrary(many);
  assert.equal(capped.length, MAX_STYLE_REFS);
  assert.equal(capped[0].id, "s0");
  assert.equal(capped[MAX_STYLE_REFS - 1].id, "s" + (MAX_STYLE_REFS - 1));

  const generated = normalizeLibrary([{ name: "No id", code: "77" }]);
  assert.equal(generated.length, 1);
  assert.equal(generated[0].id, "sref-77");
});

// -----------------------------------------------------------------------------------------------
// upsertStyle

test("upsertStyle adds an entry, trims fields and does not mutate the input list", () => {
  const base = [];
  const out = upsertStyle(base, {
    id: "one",
    name: "  Cinematic ",
    code: "--sref 12345",
    sv: "--sv 4",
    notes: "  moody  ",
    ignored: true,
  });
  assert.deepEqual(out, [
    { id: "one", name: "Cinematic", code: "12345", sv: "4", notes: "moody" },
  ]);
  assert.deepEqual(base, []);
});

test("upsertStyle defaults optional sv and notes, and truncates notes to 240 chars", () => {
  const plain = upsertStyle([], { id: "p", name: "Plain", code: "9" });
  assert.deepEqual(plain, [{ id: "p", name: "Plain", code: "9", sv: "", notes: "" }]);

  const long = upsertStyle([], { id: "l", name: "Long", code: "9", sv: "6", notes: "x".repeat(300) });
  assert.equal(long[0].notes.length, 240);
  assert.equal(long[0].notes, "x".repeat(240));
});

test("upsertStyle generates deterministic unique ids when missing", () => {
  const first = upsertStyle([], { name: "A", code: "77", sv: "6" });
  assert.equal(first[0].id, "sref-77-sv-6");
  const second = upsertStyle(first, { name: "B", code: "77", sv: "6" });
  assert.equal(second.length, 2);
  assert.equal(second[1].id, "sref-77-sv-6-2");
  assert.notEqual(second[0].id, second[1].id);
});

test("upsertStyle updates an existing id in place", () => {
  const first = upsertStyle([], { id: "x", name: "Old", code: "1", sv: "4", notes: "old" });
  const second = upsertStyle(first, { id: "y", name: "Second", code: "2", sv: "", notes: "" });
  const updated = upsertStyle(second, { id: "x", name: "New", code: "3", sv: "6" });
  assert.equal(updated.length, 2);
  assert.deepEqual(updated[0], { id: "x", name: "New", code: "3", sv: "6", notes: "" });
  assert.equal(updated[1].id, "y");
  assert.equal(second[0].name, "Old");
});

test("upsertStyle rejects invalid entries", () => {
  assert.throws(() => upsertStyle([], null), Error);
  assert.throws(() => upsertStyle([], "nope"), Error);
  assert.throws(() => upsertStyle([], { name: "", code: "123" }), Error);
  assert.throws(() => upsertStyle([], { name: "   ", code: "123" }), Error);
  assert.throws(() => upsertStyle([], { name: "No code", code: "" }), Error);
  assert.throws(() => upsertStyle([], { name: "Bad code", code: "abc" }), Error);
  assert.throws(
    () => upsertStyle([], { name: "Too long", code: "123456789012345678901" }),
    Error,
  );
  assert.throws(() => upsertStyle([], { name: "Bad sv", code: "123", sv: "5" }), Error);
  assert.throws(() => upsertStyle([], { name: "Bad sv", code: "123", sv: "7" }), Error);
  assert.throws(() => upsertStyle([], { name: "Bad sv", code: "123", sv: "46" }), Error);
});

test("upsertStyle enforces MAX_STYLE_REFS on additions but still allows updates", () => {
  let lib = [];
  for (let i = 1; i <= MAX_STYLE_REFS; i += 1) {
    lib = upsertStyle(lib, {
      id: "id-" + i,
      name: "Style " + i,
      code: String(i),
      sv: i % 2 ? "4" : "",
    });
  }
  assert.equal(lib.length, MAX_STYLE_REFS);

  assert.throws(
    () => upsertStyle(lib, { id: "id-new", name: "Overflow", code: "999" }),
    /full/i,
  );
  assert.throws(() => upsertStyle(lib, { name: "Overflow", code: "999" }), /full/i);
  assert.equal(lib.length, MAX_STYLE_REFS);

  const updated = upsertStyle(lib, { id: "id-1", name: "Edited", code: "555", sv: "6" });
  assert.equal(updated.length, MAX_STYLE_REFS);
  assert.deepEqual(updated[0], {
    id: "id-1",
    name: "Edited",
    code: "555",
    sv: "6",
    notes: "",
  });

  const deleted = deleteStyle(updated, "id-2");
  assert.equal(deleted.length, MAX_STYLE_REFS - 1);
  const readded = upsertStyle(deleted, { id: "id-new", name: "Now fits", code: "999" });
  assert.equal(readded.length, MAX_STYLE_REFS);
  assert.equal(readded[readded.length - 1].id, "id-new");
});

// -----------------------------------------------------------------------------------------------
// deleteStyle

test("deleteStyle removes by id without mutating the input list", () => {
  const source = [
    { id: "a", name: "A", code: "1", sv: "", notes: "" },
    { id: "b", name: "B", code: "2", sv: "4", notes: "n" },
  ];
  const out = deleteStyle(source, "a");
  assert.deepEqual(out, [{ id: "b", name: "B", code: "2", sv: "4", notes: "n" }]);
  assert.equal(source.length, 2);
  assert.equal(deleteStyle(out, "a").length, 1);
});

test("deleteStyle tolerates unknown ids, invalid lists and JSON strings", () => {
  const source = [
    { id: "a", name: "A", code: "1", sv: "", notes: "" },
    { id: "b", name: "B", code: "2", sv: "4", notes: "n" },
  ];
  assert.equal(deleteStyle(source, "missing").length, 2);
  assert.deepEqual(deleteStyle(null, "a"), []);
  assert.deepEqual(deleteStyle(undefined, "a"), []);
  assert.deepEqual(deleteStyle("not json", "a"), []);
  assert.deepEqual(deleteStyle(JSON.stringify(source), "b"), [
    { id: "a", name: "A", code: "1", sv: "", notes: "" },
  ]);
});

if (failures.length) {
  console.error("\n" + passed + " passed, " + failures.length + " failed");
  process.exitCode = 1;
} else {
  console.log("\n" + passed + " passed, 0 failed (100%)");
}
