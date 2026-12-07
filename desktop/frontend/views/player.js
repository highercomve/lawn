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
  // A fixed 0-1000 scale: the native slider keeps the range it was made with.
  const SCALE = 1000;
  const scrub = h("input.player-scrub", {
    type: "range",
    min: 0,
    max: SCALE,
    step: "any",
    value: 0,
    "aria-label": "Position in the video",
  });
  const markerStrip = h("div.player-markers");
  const muteBtn = h("button.btn.small", "Mute");
  const speedBtn = h("button.btn.small.mono", { title: "Playback speed" }, "1x");
  const status = h("p.player-status");
  const el = h(
    "section.player",
    h("div.player-frame", video),
    h("div.player-track", markerStrip, scrub),
    h("div.player-controls", playBtn, time, h("span.spacer"), muteBtn, speedBtn),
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
    if (!dragging) scrub.value = String(d ? ((video.currentTime || 0) / d) * SCALE : 0);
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
        h("button.player-marker" + (m.resolved ? ".resolved" : ""), {
          style: `left: ${left}%`,
          title: `${timecode(m.t)} ${m.label || ""}`.trim(),
          "aria-label": `Note at ${timecode(m.t)}`,
          onclick: () => {
            seek(m.t);
            if (onSeekMarker) onSeekMarker(m);
          },
        }),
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
    speedBtn.textContent = `${video.playbackRate}x`;
  });

  playBtn.addEventListener("click", toggle);
  muteBtn.addEventListener("click", () => {
    video.muted = !video.muted;
  });
  speedBtn.addEventListener("click", () => {
    const at = SPEEDS.indexOf(video.playbackRate);
    video.playbackRate = SPEEDS[(at + 1) % SPEEDS.length];
  });
  const scrubTime = () => (Number(scrub.value) / SCALE) * duration();
  scrub.addEventListener("input", () => {
    dragging = true;
    time.textContent = `${timecode(scrubTime())} / ${timecode(duration())}`;
  });
  scrub.addEventListener("change", () => {
    dragging = false;
    seek(scrubTime());
  });

  function onKey(e) {
    if (disposed || !el.isConnected) return;
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let handled = true;
    switch (e.key) {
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
      disposed = true;
      if (keys) document.removeEventListener("keydown", onKey);
      video.pause();
      video.removeAttribute("src");
      el.remove();
    },
  };
}
