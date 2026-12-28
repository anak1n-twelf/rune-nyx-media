"use strict";

// One song at a time, with play and pause. The host's Audio service plays; this keeps which file it is, whether it
// is playing or paused, and stops it when nobody can reach its controls any more.
//
//   deps.audio()        the host's Audio service, or null
//   deps.start(path)    starts the file; resolves to true when it reached its end
//   deps.spawn(fn)      runs an async function
//   deps.wait(seconds)  optional; without it there is no progress and no automatic stop
//   deps.keep(path, seen)  false once the song must stop (its panel closed, its job removed)
//   deps.changed()      the state changed
//   deps.tick()         the position moved
//   deps.failed(path)   the file could not be played

const TICK_SECONDS = 0.25;

function create(deps) {
  // A replay owns a new run: a late end of the previous one must not touch it.
  let run = null;

  function call(name, arg) {
    try {
      const audio = deps.audio();
      if (audio && typeof audio[name] === "function") {
        return { ok: true, value: arg === undefined ? audio[name]() : audio[name](arg) };
      }
    } catch (err) {
      // An older host without this member.
    }
    return { ok: false, value: null };
  }

  function stop() {
    if (!run) {
      return;
    }
    run = null;
    call("Stop");
    deps.changed();
  }

  // Reads where the song is. False when the host does not say.
  function locate(mine) {
    const at = call("Position").value;
    if (!at || !Number.isFinite(at.time)) {
      return false;
    }
    mine.time = at.time;
    mine.duration = Number.isFinite(at.duration) ? at.duration : 0;
    return true;
  }

  function follow(mine) {
    if (typeof deps.wait !== "function") {
      return;
    }
    deps.spawn(async () => {
      const seen = {};
      while (run === mine) {
        await deps.wait(TICK_SECONDS);
        if (run !== mine) {
          return;
        }
        if (typeof deps.keep === "function" && !deps.keep(mine.path, seen)) {
          stop();
          return;
        }
        if (mine.status === "playing") {
          if (locate(mine)) {
            deps.tick();
          }
        }
      }
    });
  }

  function play(path) {
    if (run) {
      run = null;
      call("Stop");
    }
    const mine = { path: path, status: "playing", time: 0, duration: 0 };
    run = mine;
    deps.changed();
    deps.spawn(async () => {
      let ok = false;
      try {
        ok = (await deps.start(path, () => run === mine)) === true;
      } catch (err) {
        ok = false;
      }
      if (run !== mine) {
        return;
      }
      run = null;
      deps.changed();
      if (!ok) {
        deps.failed(path);
      }
    });
    follow(mine);
  }

  // The button of a song: play, pause, go on.
  function toggle(path) {
    if (!run || run.path !== path) {
      play(path);
      return;
    }
    if (run.status === "paused") {
      run.status = "playing";
      // The host resumes from its last seek, not from where it was paused (measured on dev-1618).
      if (run.time > 0) {
        call("Seek", run.time);
      }
      call("Resume");
      deps.changed();
      return;
    }
    if (run.sounding) {
      locate(run);
    }
    // Not sounding yet (the file is still being read), or a host that cannot pause: the button stops it.
    if (!run.sounding || !call("Pause").ok) {
      stop();
      return;
    }
    run.status = "paused";
    deps.changed();
  }

  return {
    toggle: toggle,
    stop: stop,
    // Called as the bytes are handed to the host: from here on Pause has something to pause.
    sounding: () => {
      if (run) {
        run.sounding = true;
      }
    },
    state: (path) =>
      run && run.path === path ? { status: run.status, time: run.time, duration: run.duration } : { status: "idle", time: 0, duration: 0 },
    active: () => (run ? run.path : ""),
  };
}

module.exports = { create };
