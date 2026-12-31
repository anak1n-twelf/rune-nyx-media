"use strict";

// The Styles screen of the panel: the saved Midjourney styles (--sref codes) with a picture each, and the ones found
// in the history that are not saved yet. It draws and edits the library of lib/sref.js; it sends nothing.
const { versionOf } = require("./fields");
const sref = require("./sref");

const ADD_KEY = "nyx-style-add";

function create(deps) {
  const ui = deps.ui;
  const T = deps.t;
  const refresh = deps.refresh;
  let renaming = "";
  let adding = false;
  let error = "";
  let nameEditor = null;
  let codeEditor = null;

  function rows() {
    try {
      return sref.normalizeLibrary(deps.store.get());
    } catch (err) {
      return [];
    }
  }

  function save(list) {
    deps.store.set(JSON.stringify(list));
    refresh();
  }

  function textOf(editor) {
    return editor && typeof editor.Text === "function" ? String(editor.Text() || "").trim() : "";
  }

  function editors(name) {
    if (!nameEditor) nameEditor = deps.createEditor("");
    if (!codeEditor) codeEditor = deps.createEditor("");
    nameEditor.SetText(name || "");
    codeEditor.SetText("");
  }

  function startRename(row) {
    editors(row.name);
    adding = false;
    error = "";
    renaming = row.id;
    refresh();
  }

  function stopEditing() {
    renaming = "";
    adding = false;
    error = "";
    refresh();
  }

  function store(entry) {
    try {
      const next = sref.upsertStyle(rows(), entry);
      renaming = "";
      adding = false;
      error = "";
      save(next);
      return next;
    } catch (err) {
      error = err && err.message ? err.message : String(err);
      refresh();
      return null;
    }
  }

  // Saves a code found in the history, with its picture, and asks for its name at once.
  function keep(found, thumb) {
    const saved = store({ name: T("styles.defaultName", { code: found.code }, "Style " + found.code), code: found.code, sv: found.sv, thumb: thumb || found.files[0] || "" });
    if (saved) startRename(saved[saved.length - 1]);
  }

  // The Midjourney a style opens in.
  function midjourney() {
    return Object.assign({ kind: "image" }, typeof deps.midjourney === "function" ? deps.midjourney() : { provider: "reapi", model: "midjourney" });
  }

  function use(style) {
    const target = midjourney();
    deps.openStudio(Object.assign({}, target, { prompt: sref.withCode("", style.code, target.model === "mj-v9" ? "" : style.sv || "") }));
  }

  async function more(row) {
    const picked = await deps.menu({
      anchorKey: "style-more:" + row.id,
      label: row.name,
      items: [
        { id: "rename", title: T("styles.rename", {}, "Rename"), icon: "pencil-line" },
        { id: "copy", title: T("styles.copy", {}, "Copy --sref"), icon: "outline-copy" },
        { kind: "separator" },
        { id: "delete", title: T("styles.delete", {}, "Delete style"), icon: "outline-trash", danger: true },
      ],
    });
    if (picked === "rename") startRename(row);
    else if (picked === "copy") deps.copyText(sref.withCode("", row.code, row.sv || ""));
    else if (picked === "delete") save(sref.deleteStyle(rows(), row.id));
  }

  function picture(paths, size) {
    const shown = paths.map((path) => deps.imageFor(path)).filter(Boolean);
    const first = shown.find((got) => got.id);
    if (first) {
      return ui.image({ image: first.id, w: size, h: size, fit: "cover", radius: 10, placeholder: "surface-2" });
    }
    return ui.box({ w: size, h: size, radius: 10, fill: "surface-2", center: true }, [
      ui.icon("appearance", { size: 22, color: "icon-weak" }),
    ]);
  }

  function editRow(onSave, withCodeField) {
    const nameProps = { key: "nyx-style-name", w: "full", editor: nameEditor, placeholder: T("studio.sref.name", {}, "Style name") };
    if (!withCodeField) nameProps.onSubmit = onSave;
    const fields = [ui.field(nameProps)];
    if (withCodeField) {
      fields.push(ui.field({ key: "nyx-style-code", w: "full", editor: codeEditor, placeholder: T("styles.codePlaceholder", {}, "--sref code, such as 1234567"), onSubmit: onSave }));
    }
    if (error) fields.push(ui.text("{1}", { size: 11, color: "status-danger", wrap: true, w: "full" }, error));
    fields.push(
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.spacer(),
        ui.button({ text: T("panel.approval.cancel", {}, "Cancel"), variant: "ghost", size: "small", onPress: stopEditing }),
        ui.button({ key: "nyx-style-save", text: T("styles.save", {}, "Save"), variant: "contrast", size: "small", onPress: onSave }),
      ]),
    );
    return ui.col({ w: "full", gap: 6 }, fields);
  }

  function tile(key, size, paths, title, detail, controls, help) {
    return ui.col({ key: key, w: size, pad: 8, gap: 8, radius: 14, fill: "surface-1", border: "border-weak" }, [
      picture(paths, size - 16),
      ...(title
        ? [
            ui.col({ w: "full", gap: 1 }, [
              ui.text("{1}", { size: 12, weight: "semibold", color: "text-strong", truncate: true, w: "full" }, title),
              ui.text("{1}", Object.assign({ size: 11, color: "text-weak", truncate: true, tabular: true, w: "full" }, help ? { help: help } : {}), detail),
            ]),
          ]
        : []),
      ...controls,
    ]);
  }

  function savedTile(row, size, found) {
    const paths = [row.thumb].concat(found ? found.files : []).filter(Boolean).slice(0, 2);
    if (renaming === row.id) {
      return tile("style:" + row.id, size, paths, "", "", [
        editRow(() => store({ id: row.id, name: textOf(nameEditor), code: row.code, sv: row.sv, notes: row.notes, thumb: row.thumb })),
      ]);
    }
    return tile("style:" + row.id, size, paths, row.name, "--sref " + row.code + (row.sv ? " --sv " + row.sv : ""), [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.button({ text: T("styles.use", {}, "Use"), variant: "neutral", size: "small", onPress: () => use(row) }),
        ui.spacer(),
        ui.iconButton({
          key: "style-more:" + row.id,
          icon: "outline-dots",
          variant: "ghost",
          size: "small",
          menuTrigger: true,
          label: T("panel.action.more", {}, "More"),
          help: T("panel.action.more", {}, "More"),
          onPress: () => deps.run(() => more(row)),
        }),
      ]),
    ]);
  }

  function foundTile(found, size) {
    return tile(
      "found:" + found.code + found.sv,
      size,
      found.files.slice(0, 2),
      "--sref " + found.code + (found.sv ? " --sv " + found.sv : ""),
      T("styles.used", { count: found.count }, "Used " + found.count + "×"),
      [
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.button({ text: T("styles.save", {}, "Save"), variant: "neutral", size: "small", onPress: () => keep(found) }),
          ui.button({ text: T("styles.use", {}, "Use"), variant: "ghost", size: "small", onPress: () => use(found) }),
        ]),
      ],
      found.prompt,
    );
  }

  function gridOf(nodes, cols) {
    const out = [];
    for (let i = 0; i < nodes.length; i += cols) out.push(ui.row({ w: "full", gap: 8 }, nodes.slice(i, i + cols)));
    return ui.col({ w: "full", gap: 8 }, out);
  }

  function heading(text) {
    return ui.text("{1}", { size: 12, weight: "semibold", color: "text-strong" }, text);
  }

  // Everything it draws besides the job list, for the panel's version.
  function version() {
    return [renaming, adding ? "add" : "", error, deps.store.get(), versionOf([nameEditor, codeEditor])].join("|");
  }

  // The pictures it needs: asking for them here lets the panel follow their state.
  function pictures(list) {
    const found = sref.discover(list);
    const out = [];
    for (const row of rows()) if (row.thumb) out.push(row.thumb);
    for (const item of found) out.push(...item.files.slice(0, 2));
    return Array.from(new Set(out)).slice(0, 60);
  }

  function render(list, width, footPad, page) {
    const inner = Math.max(220, width - 24);
    const cols = Math.max(2, Math.floor((inner + 8) / 210));
    const size = Math.floor((inner - 8 * (cols - 1)) / cols);
    const saved = rows();
    const found = sref.discover(list);
    const fresh = found.filter((item) => !sref.savedOf(saved, item.code, item.sv));
    const children = [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.iconButton({ key: "nyx-styles-back", icon: "arrow-left", variant: "ghost", size: "small", label: T("panel.detail.back", {}, "Back"), help: T("panel.detail.back", {}, "Back"), onPress: deps.close }),
        ui.box({ grow: 1, shrink: true, minW: 0 }, [ui.text("{1}", { size: 14, weight: "semibold", color: "text-strong" }, T("styles.title", {}, "Midjourney styles"))]),
        ui.button({
          key: ADD_KEY,
          text: T("styles.add", {}, "Add code"),
          icon: "plus",
          variant: "neutral",
          size: "small",
          onPress: () => {
            editors("");
            renaming = "";
            error = "";
            adding = !adding;
            refresh();
          },
        }),
      ]),
      ui.text("{1}", { size: 12, color: "text-weak", wrap: true, w: "full" }, T("styles.intro", {}, "A --sref code gives new images the same look. Save the ones you like and reuse them with one press.")),
      ui.row({ w: "full", gap: 8, pad: 8, radius: 12, align: "center", fill: "surface-1", border: "border-weak" }, [
        ui.icon("outline-photo", { size: 16, color: "icon-base" }),
        ui.box({ grow: 1, shrink: true, minW: 0 }, [
          ui.text("{1}", { size: 12, color: "text-base", wrap: true, w: "full" }, T("styles.random", {}, "Try a random style. Its code shows up here when the image is ready.")),
        ]),
        ui.button({
          text: T("styles.randomButton", {}, "Random"),
          variant: "contrast",
          size: "small",
          onPress: () => deps.openStudio(Object.assign({}, midjourney(), { prompt: "--sref random" })),
        }),
      ]),
    ];
    if (adding) {
      children.push(
        ui.col({ w: "full", pad: 10, radius: 12, fill: "surface-1", border: "border-base" }, [
          editRow(() => store({ name: textOf(nameEditor) || T("styles.defaultName", { code: sref.normalize(textOf(codeEditor)) }, "Style " + sref.normalize(textOf(codeEditor))), code: textOf(codeEditor) }), true),
        ]),
      );
    }
    if (saved.length > 0) {
      children.push(heading(T("styles.saved", { count: saved.length }, "Saved · " + saved.length)));
      children.push(gridOf(saved.map((row) => savedTile(row, size, found.find((item) => item.code === row.code && item.sv === (row.sv || "")))), cols));
    }
    if (fresh.length > 0) {
      children.push(heading(T("styles.found", { count: fresh.length }, "Found in your images · " + fresh.length)));
      children.push(gridOf(fresh.map((item) => foundTile(item, size)), cols));
    }
    if (saved.length === 0 && fresh.length === 0 && !adding) {
      children.push(
        ui.text("{1}", { size: 12, color: "text-weaker", wrap: true, w: "full" }, T("styles.empty", {}, "No styles yet. Add a code you know, or start with a random one.")),
      );
    }
    const props = { px: 12, pt: 12, pb: footPad || 16, gap: 12 };
    if (page) return page("styles", width, Object.assign({ key: "nyx-styles" }, props), children);
    return ui.col(Object.assign({ key: "nyx-styles", w: "full", grow: 1, minH: 0, scrollY: true }, props), children);
  }

  return { render: render, version: version, pictures: pictures, keep: keep, rows: rows };
}

module.exports = { create: create };
