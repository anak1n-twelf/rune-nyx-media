// A see-through window theme (Minimal Pond) knows the app's surfaces by their colours, so the dark parts of a picture
// passed for one and the wallpaper came through them. It hands out a shader that writes a mark too faint to see in the
// last bits of each colour, "this is a picture": here every image and video goes through it, only while the theme runs.
"use strict";

const CONTRACT = "minimal-pond.pictures";

function create(ctx) {
  let live = null;
  let shaders = null;
  let id = null;
  let source = "";
  try {
    shaders = ctx.GetService("Shaders");
    live = ctx.GetService("Contracts").Use(CONTRACT);
  } catch (_err) {
    live = null;
  }

  // The mark's shader, or null while nobody asks for it. Read in every render, so it follows the theme on and off.
  function shader() {
    if (live === null || !shaders) return null;
    let given = null;
    try {
      given = live.Get();
    } catch (_err) {
      given = null;
    }
    const wanted = given && given.v === 1 && typeof given.wgsl === "string" ? given.wgsl : "";
    if (wanted !== source) {
      if (id !== null) shaders.Release(id);
      source = wanted;
      id = wanted === "" ? null : shaders.Create(wanted);
    }
    return id;
  }

  function over(ui, props, node) {
    const stamp = shader();
    // What is pinned is a light over a block that is still being made, not a picture.
    if (stamp === null || props.pin || props.w === undefined || props.h === undefined) return node;
    const outer = { shader: stamp, pending: "unshaded", w: props.w, h: props.h };
    if (props.key !== undefined) outer.key = props.key + ":marked";
    return ui.shader(outer, [node]);
  }

  // The same `ui`, with the mark on its images and videos.
  function wrap(ui) {
    if (live === null || !shaders || typeof ui.shader !== "function") return ui;
    const own = Object.assign({}, ui);
    // A host whose `ui` cannot be copied keeps its own.
    if (typeof own.box !== "function") return ui;
    for (const name of ["image", "video"]) {
      if (typeof ui[name] === "function") own[name] = (props) => over(ui, props, ui[name](props));
    }
    return own;
  }

  return { wrap: wrap };
}

module.exports = { create: create, CONTRACT: CONTRACT };
