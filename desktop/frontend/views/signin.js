// Sign in with a device code: the app shows a code, the person approves it on
// the website, and this screen notices by asking the app every few seconds.

import { h, clear, timecode } from "../dom.js";
import { cmd, openInBrowser, errorText } from "../bridge.js";
import { state } from "../state.js";

const RETRY_START_SECONDS = 10;

export function mountSignIn(root, { onSignedIn }) {
  let disposed = false;
  let link = null; // { userCode, verificationUrl, expiresIn, interval }
  let expiresAt = 0;
  let phase = "starting"; // starting | waiting | denied | expired | invalid | storage | failed
  let message = "";
  let pollTimer = null;
  let tickTimer = null;
  let retryTimer = null;
  let retryIn = 0;
  let pollProblem = "";
  let opening = "";
  const countdown = h("span.mono");

  const view = h("div.signin");
  root.append(view);

  function stopTimers() {
    clearTimeout(pollTimer);
    clearInterval(tickTimer);
    clearInterval(retryTimer);
    pollTimer = tickTimer = retryTimer = null;
  }

  async function start() {
    stopTimers();
    phase = "starting";
    message = "";
    pollProblem = "";
    link = null;
    draw();
    try {
      link = await cmd("signin_start");
    } catch (error) {
      if (disposed) return;
      phase = "failed";
      message = errorText(error);
      beginRetryCountdown();
      draw();
      return;
    }
    if (disposed) return;
    expiresAt = Date.now() + link.expiresIn * 1000;
    phase = "waiting";
    draw();
    tickTimer = setInterval(updateCountdown, 1000);
    schedulePoll();
  }

  /** "Couldn't reach cutroom ... retrying in 10 s", counting down, then trying again. */
  function beginRetryCountdown() {
    retryIn = RETRY_START_SECONDS;
    clearInterval(retryTimer);
    retryTimer = setInterval(() => {
      retryIn -= 1;
      if (retryIn <= 0) {
        clearInterval(retryTimer);
        retryTimer = null;
        start();
      } else {
        const el = view.querySelector(".retry-line");
        if (el) el.textContent = retryLine();
      }
    }, 1000);
  }

  function retryLine() {
    return `Retrying in ${retryIn} s.`;
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, Math.max(1, link ? link.interval : 3) * 1000);
  }

  async function poll() {
    if (disposed || phase !== "waiting") return;
    let result;
    try {
      result = await cmd("signin_poll");
    } catch (error) {
      pollProblem = errorText(error);
      draw();
      return schedulePoll();
    }
    if (disposed || phase !== "waiting") return;
    switch (result.status) {
      case "pending":
        if (pollProblem) {
          pollProblem = "";
          draw();
        }
        return schedulePoll();
      case "approved":
        stopTimers();
        return onSignedIn(result.user);
      case "error":
        pollProblem = result.message || "Couldn't reach cutroom.";
        draw();
        return schedulePoll();
      case "denied":
      case "expired":
      case "invalid":
        stopTimers();
        phase = result.status;
        message = result.message || "";
        return draw();
      case "storage_error":
        stopTimers();
        phase = "storage";
        message = result.message || "";
        return draw();
      default:
        return schedulePoll();
    }
  }

  function updateCountdown() {
    const left = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
    countdown.textContent = timecode(left);
    if (left === 0 && phase === "waiting") {
      stopTimers();
      phase = "expired";
      message = "That code expired. Get a new one.";
      cmd("signin_cancel").catch(() => {});
      draw();
    }
  }

  async function openApproval() {
    opening = "";
    try {
      await openInBrowser(link.verificationUrl);
      opening =
        "Opened in your browser. If nothing appeared, copy this address: " + link.verificationUrl;
    } catch (error) {
      opening = errorText(error);
    }
    draw();
  }

  function codeBlock() {
    if (!link) {
      return h("div.code.code-wait", phase === "failed" ? "----" : "...");
    }
    return h("div.code", link.userCode);
  }

  function statusBlock() {
    switch (phase) {
      case "starting":
        return h("p.status", "Asking cutroom for a code...");
      case "failed":
        return h(
          "div.notice.error",
          h("p", message),
          h("p.retry-line", retryLine()),
          h("button.btn", { onclick: start }, "Try now"),
        );
      case "waiting":
        return h(
          "div",
          h(
            "p.status",
            "Waiting for you to approve it. This screen continues by itself. Code valid for ",
            countdown,
            ".",
          ),
          pollProblem
            ? h(
                "div.notice.error",
                h("p", pollProblem),
                h("p", `Still checking every ${link.interval} s.`),
              )
            : null,
        );
      case "denied":
        return h(
          "div.notice.error",
          h("p", message || "The sign-in was denied."),
          h("button.btn.primary", { onclick: start }, "Get a new code"),
        );
      case "expired":
      case "invalid":
        return h(
          "div.notice.error",
          h("p", message || "That code is no longer valid."),
          h("button.btn.primary", { onclick: start }, "Get a new code"),
        );
      case "storage":
        return h(
          "div.notice.error",
          h("p", message),
          h("button.btn", { onclick: () => location.reload() }, "Check again"),
        );
      default:
        return null;
    }
  }

  function draw() {
    if (disposed) return;
    clear(view);
    updateCountdown();
    view.append(
      h(
        "div.signin-card",
        h("p.eyebrow", "cutroom desktop"),
        h("h1.display", "Sign in"),
        state.auth.message ? h("div.notice.warn", h("p", state.auth.message)) : null,
        h(
          "p.lead",
          "Approve this computer in your browser. You stay signed in until you sign out here or remove the device on the website.",
        ),
        codeBlock(),
        phase === "waiting" && link
          ? h(
              "div.actions",
              h("button.btn.primary.big", { onclick: openApproval }, "Open cutroom to approve"),
              h("button.btn", { onclick: start }, "Get a new code"),
            )
          : null,
        opening ? h("p.hint.wrap", opening) : null,
        statusBlock(),
        h(
          "ol.steps",
          h("li", "Open cutroom in your browser and sign in if it asks."),
          h("li", "Check that the code there matches the one above, then approve."),
          h("li", "Come back here. That's it."),
        ),
        h(
          "p.hint",
          `This computer will appear as "${(state.info && state.info.deviceName) || "this computer"}" under Settings, Desktop apps.`,
        ),
      ),
    );
  }

  start();

  return function dispose() {
    disposed = true;
    stopTimers();
    cmd("signin_cancel").catch(() => {});
    view.remove();
  };
}
