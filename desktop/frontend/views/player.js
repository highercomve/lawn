// A video player drawn by the page around Oriel's native <video>: play and
// pause, a scrub bar with note markers, time, mute and speed, and the J/K/L
// keys. The <video> element must stay in the document for as long as it
// plays (removing it frees the platform's player), so views build the player
// once and redraw everything else around it.

import { h, clear, timecode } from "../dom.js";

const SPEEDS = [1, 1.5, 2, 0.5];

/**
 * `sources` are tried in order; `onAllFailed(message)` runs when none plays.
 * `requireVideo` treats a file whose sound plays but whose picture doesn't
 * (videoWidth 0) as failed, so the caller can fetch a playable copy.
 */
export function createPlayer({ onAllFailed, requireVideo = false, keys = true } = {}) {
  let sources = [];
  let index = 0;
  let dragging = false;
  let disposed = false;
  let markers = [];
  let onSeekMarker = null;

  const video = h("video.player-video", { preload: "metadata" });
  const playBtn = h("button.btn.small.primary.player-play", { "aria-label": "Play" }, "Play");
  const time = h("span.mono.player-time", "0:00 / 0:00");
  // Pad the native range so the thumb stays visible at either playback endpoint.
  const SCALE = 1000;
  const clampPosition = (value) => Math.max(0, Math.min(SCALE, value));
  const scrub = h("input.player-scrub", {
    type: "range",
    min: -15,
    max: SCALE + 15,
    step: "any",
    value: 0,
    "aria-label": "Position in the video",
  });
  const markerStrip = h("div.player-markers");
  const muteBtn = h("button.btn.small", "Mute");
  const speedBtn = h("button.btn.small.mono", { title: "Playback speed" }, "Speed 1x");
  const fullBtn = h("button.btn.small", { title: "Full screen (F)" }, "Full screen");
  const status = h("p.player-status");
  const el = h(
    "section.player",
    h("div.player-frame", video),
    h("div.player-track", markerStrip, scrub),
    h("div.player-controls", playBtn, time, h("span.spacer"), muteBtn, speedBtn, fullBtn),
    status,
  );

  function say(text) {
    status.textContent = text || "";
    status.style.display = text ? "block" : "none";
  }
  say("");

  function duration() {
    return Number.isFinite(video.duration) ? video.duration : 0;
  }

  function drawTime() {
    time.textContent = `${timecode(video.currentTime)} / ${timecode(duration())}`;
    const d = duration();
    if (!dragging)
      scrub.value = String(clampPosition(d ? ((video.currentTime || 0) / d) * SCALE : 0));
  }

  function drawPlay() {
    const playing = !video.paused && !video.ended;
    playBtn.textContent = playing ? "Pause" : "Play";
    playBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
  }

  function drawMarkers() {
    clear(markerStrip);
    const d = duration();
    if (!d) return;
    for (const m of markers) {
      const left = Math.max(0, Math.min(100, (m.t / d) * 100));
      markerStrip.append(
        h(
          "button.player-marker" + (m.resolved ? ".resolved" : ""),
          {
            style: `left: ${left}%`,
            title: `${timecode(m.t)} ${m.label || ""}`.trim(),
            "aria-label": `Note at ${timecode(m.t)}`,
            onclick: () => {
              seek(m.t);
              if (onSeekMarker) onSeekMarker(m);
            },
          },
          h("span.player-marker-tick"),
        ),
      );
    }
  }

  function load(i) {
    index = i;
    if (index >= sources.length) {
      say("");
      if (onAllFailed) onAllFailed(errorText());
      else say(errorText());
      return;
    }
    say("Loading...");
    video.src = sources[index];
  }

  function errorText() {
    const code = video.error ? video.error.code : 0;
    if (code === 4) return "This video's format doesn't play on this computer.";
    if (code === 2) return "The video couldn't be downloaded. Check your connection and try again.";
    return "The video couldn't be played.";
  }

  function seek(t) {
    const d = duration();
    video.currentTime = Math.max(0, d ? Math.min(d, t) : t);
  }

  function toggle() {
    if (video.paused || video.ended) video.play().catch(() => {});
    else video.pause();
  }

  // -------------------------------------------------------- full screen
  // The renderer has no requestFullscreen(): the player fills the window
  // (everything around it is hidden, so no field or menu can sit over the
  // video) and the window goes full screen.
  let full = false;
  const hidden = []; // [element, previous inline style]
  const path = [];

  function setFull(on) {
    if (on === full || disposed) return;
    full = on;
    if (on) {
      for (let node = el; node && node !== document.body; node = node.parentElement) {
        node.classList.add("player-path");
        path.push(node);
        for (const sib of node.parentElement ? node.parentElement.children : []) {
          if (sib === node) continue;
          hidden.push([sib, sib.getAttribute("style")]);
          sib.style.display = "none";
        }
      }
    } else {
      for (const [node, style] of hidden.splice(0)) {
        if (style === null) node.removeAttribute("style");
        else node.setAttribute("style", style);
      }
      for (const node of path.splice(0)) node.classList.remove("player-path");
    }
    el.classList.toggle("full", on);
    fullBtn.textContent = on ? "Exit full screen" : "Full screen";
    try {
      window.oriel.window
        .current()
        .fullscreen(on)
        .catch(() => {});
    } catch (_) {
      // No window API: the player still fills the window.
    }
    drawMarkers();
  }

  fullBtn.addEventListener("click", () => setFull(!full));
  video.addEventListener("dblclick", () => setFull(!full));

  // ------------------------------------------------------------ events

  video.addEventListener("loadedmetadata", () => {
    if (requireVideo && video.videoWidth === 0) {
      // Sound without a picture: the computer lacks the video decoder.
      return load(index + 1);
    }
    say("");
    drawTime();
    drawMarkers();
  });
  video.addEventListener("durationchange", () => {
    drawTime();
    drawMarkers();
  });
  video.addEventListener("timeupdate", drawTime);
  video.addEventListener("seeked", drawTime);
  for (const name of ["play", "playing", "pause", "ended"]) video.addEventListener(name, drawPlay);
  video.addEventListener("waiting", () => say("Buffering..."));
  video.addEventListener("playing", () => say(""));
  video.addEventListener("error", () => load(index + 1));
  video.addEventListener("click", toggle);
  video.addEventListener("volumechange", () => {
    muteBtn.textContent = video.muted ? "Unmute" : "Mute";
  });
  video.addEventListener("ratechange", () => {
    speedBtn.textContent = `Speed ${video.playbackRate}x`;
  });

  playBtn.addEventListener("click", toggle);
  muteBtn.addEventListener("click", () => {
    video.muted = !video.muted;
  });
  speedBtn.addEventListener("click", () => {
    const at = SPEEDS.indexOf(video.playbackRate);
    video.playbackRate = SPEEDS[(at + 1) % SPEEDS.length];
  });
  const scrubTime = () => (clampPosition(Number(scrub.value)) / SCALE) * duration();
  scrub.addEventListener("input", () => {
    dragging = true;
    time.textContent = `${timecode(scrubTime())} / ${timecode(duration())}`;
  });
  scrub.addEventListener("change", () => {
    dragging = false;
    const position = clampPosition(Number(scrub.value));
    seek((position / SCALE) * duration());
    scrub.value = String(position);
  });

  function onKey(e) {
    if (disposed || !el.isConnected) return;
    if (e.key === "Escape" && full) {
      setFull(false);
      e.preventDefault();
      return;
    }
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let handled = true;
    switch (e.key) {
      case "f":
      case "F":
        setFull(!full);
        break;
      case " ":
      case "k":
      case "K":
        toggle();
        break;
      case "j":
      case "J":
        seek(video.currentTime - 10);
        break;
      case "l":
      case "L":
        seek(video.currentTime + 10);
        break;
      case "ArrowLeft":
        seek(video.currentTime - 5);
        break;
      case "ArrowRight":
        seek(video.currentTime + 5);
        break;
      case ",":
        video.pause();
        seek(video.currentTime - 1 / 24);
        break;
      case ".":
        video.pause();
        seek(video.currentTime + 1 / 24);
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  }
  if (keys) document.addEventListener("keydown", onKey);

  return {
    el,
    video,
    /** Play the first of `urls` that works. */
    setSources(urls) {
      sources = urls.filter(Boolean);
      load(0);
    },
    /** Notes as { t, resolved, label }; `onPick(marker)` after a marker is clicked. */
    setMarkers(list, onPick) {
      markers = list;
      onSeekMarker = onPick || null;
      drawMarkers();
    },
    say,
    seek,
    pause: () => video.pause(),
    get currentTime() {
      return video.currentTime || 0;
    },
    get playing() {
      return !video.paused && !video.ended;
    },
    dispose() {
      setFull(false);
      disposed = true;
      if (keys) document.removeEventListener("keydown", onKey);
      video.pause();
      video.removeAttribute("src");
      el.remove();
    },
  };
}
