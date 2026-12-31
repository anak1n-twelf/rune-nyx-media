"use strict";

// The one video that is playing. A video at rest is drawn as its poster; a press puts it on stage, where it has
// sound and controls. The viewer and the full screen show the same handle, so it goes on where it was, and there is
// never a second one sounding behind. It is drawn in one place at a time ("chat", "panel" or "viewer").
//
// Nobody hears a video they cannot see: the host plays a handle on whether it is drawn or not, so this looks four times
// a second at whether its place is still on screen (deps.here) and lets it go when it is not.
//
// The host has the whole file in a moment, but only takes it in when the window paints again: on a still window a clip
// stayed "loading" for ever. So while it loads this asks for a redraw every 50 ms, and `beat` gives what draws it
// something that changes (wake() in the panel and the viewer), because an equal drawing is not painted.
//
// deps: video (the host's Video service or null), changed(), wait(seconds) -> promise,
//       here(place) -> what identifies the screen it plays on, "" while it is not showing

function create(deps) {
  const video = deps.video || null;
  let now = null;
  let beats = 0;

  const failed = new Set();
  const played = new Set();

  // The host starts a clip again at its end, also with loop off: here it stops at the start, ready for another press.
  async function watch(id) {
    let last = 0;
    let mark = "";
    let loading = true;
    let tries = 0;
    while (now && now.id === id) {
      // After ten seconds it is a slow link, not a window that does not paint.
      await deps.wait(loading && tries < 200 ? 0.05 : 0.25);
      tries += 1;
      if (!now || now.id !== id) return;
      if (now.here !== "" && now.here !== hereOf(now.place)) {
        stop();
        return;
      }
      let at = null;
      try {
        at = video.State(id);
      } catch (err) {
        return;
      }
      if (!at) return;
      // A change of status, play or error reaches the next redraw even when the service fires no signal.
      const next = [at.status, at.playing, at.time > 0, at.error || ""].join(",");
      if (at.status === "failed") {
        failed.add(now.key);
        release();
        deps.changed();
        return;
      }
      loading = at.status === "loading";
      if (loading) beats += 1;
      if (next !== mark || loading) {
        mark = next;
        deps.changed();
      }
      if (at.playing && at.duration > 0 && last > at.duration - 0.8 && at.time < last - at.duration / 2) {
        video.Pause(id);
        video.Seek(id, 0);
        last = 0;
        deps.changed();
      } else {
        last = at.time;
      }
    }
  }

  function hereOf(place) {
    return typeof deps.here === "function" ? deps.here(place) : "";
  }

  function release() {
    const old = now;
    now = null;
    if (old && typeof video.Release === "function") {
      try {
        video.Release(old.id);
      } catch (err) {
        // The host may have dropped it already.
      }
    }
    return Boolean(old);
  }

  // Plays `src` under `key` at `place`; one already on stage only moves there. False when this host cannot.
  function play(key, src, place) {
    if (now && now.key === key) {
      if (now.place !== place) {
        now.place = place;
        now.here = hereOf(place);
        deps.changed();
      }
      return true;
    }
    if (!video || typeof video.Open !== "function" || !src) return false;
    release();
    played.add(src);
    let id = null;
    try {
      id = video.Open(src, { playing: true, muted: false, loop: false });
    } catch (err) {
      id = null;
    }
    if (id === null || id === undefined) return false;
    failed.clear();
    now = { key: key, id: id, place: place, here: hereOf(place), waiting: false };
    if (typeof deps.wait === "function") watch(id);
    // The small loader comes over the still after 0.4 s without a picture.
    if (typeof deps.defer === "function") {
      const current = now;
      deps.defer(400, () => {
        if (now === current && now.waiting !== true) {
          now.waiting = true;
          deps.changed();
        }
      });
    }
    deps.changed();
    return true;
  }

  // Moves on with the clip, so what is memoized around it draws its time and buttons again.
  // Status and error are part of it: loading, playing and failed each redraw the tile.
  function tick(key) {
    if (!now || now.key !== key) return "";
    try {
      const at = video.State(now.id);
      return now.place + (at.status === "loading" ? beats : "") + [at.status, at.playing, at.muted, at.duration, Math.floor(at.time * 4), at.error || ""].join(",");
    } catch (err) {
      return now.place;
    }
  }

  // The host's state of the clip on stage under `key`, or null when it is another one.
  function state(key) {
    if (!now || now.key !== key || !video) return null;
    try {
      return video.State(now.id) || null;
    } catch (err) {
      return null;
    }
  }

  // Whether the clip has a picture to show yet: ready, with a real time and length. The host draws nothing before it.
  function drawn(key) {
    const at = state(key);
    if (!at) return false;
    const ready = ["ready", "playing", "paused", "ended"].includes(at.status) || (at.status === undefined && at.playing === true);
    return ready && Number(at.duration) > 0 && Number(at.time) > 0;
  }

  // A clip the host could not play, until any clip is played again.
  function hasFailed(key) {
    return failed.has(key) || (state(key) || {}).status === "failed";
  }

  // Counts up while the clip loads: whoever draws it shows this somehow, so the window paints.
  function beat() {
    return beats;
  }

  // Whether 0.4 s passed since this clip started without a picture.
  function waiting(key) {
    return Boolean(now && now.key === key && now.waiting === true);
  }

  function stop() {
    if (release()) deps.changed();
  }

  return { play, stop, wasPlayed: (src) => played.has(src), tick, beat, waiting, drawn, hasFailed, on: (place) => (now && now.place === place ? now.key : ""), idFor: (key, place) => (now && now.key === key && now.place === place ? now.id : null), dispose: release };
}

module.exports = { create };
