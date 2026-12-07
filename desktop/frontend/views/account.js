// Who is signed in, which server, and how to sign out.

import { h, clear, append, bar } from "../dom.js";
import { cmd, errorText } from "../bridge.js";
import { state, on } from "../state.js";
import { upd, checkUpdate, runUpdate, autoCheckOn, setAutoCheck, isStoreCopy } from "../updates.js";

function megabytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function appFile(info) {
  if (!info.appFile) return "-";
  return info.appFileBytes ? `${megabytes(info.appFileBytes)} · ${info.appFile}` : info.appFile;
}

export function mountAccount(root) {
  let disposed = false;
  let busy = false;
  let result = null;
  const view = h("div.view.account");
  root.append(view);

  async function signOut() {
    busy = true;
    result = null;
    draw();
    try {
      const out = await cmd("signout");
      result = { kind: out.revoked ? "ok" : "warn", text: out.message };
    } catch (error) {
      result = { kind: "error", text: errorText(error) };
    }
    busy = false;
    if (!disposed) draw();
  }

  function updateButtonText() {
    if (upd.ready) return "Restart now";
    if (upd.info && upd.info.mode !== "install") return `Get ${upd.version}`;
    return `Update to ${upd.version}`;
  }

  function updatesPanel() {
    if (isStoreCopy())
      return h(
        "section.panel",
        h("h2", "Updates"),
        h("p", "The Microsoft Store installed this copy, so the Store keeps it up to date."),
      );
    const auto = autoCheckOn();
    return h(
      "section.panel",
      h("h2", "Updates"),
      h(
        "p",
        upd.status ||
          (auto
            ? "cutroom checks for a new version shortly after it starts, then every few hours."
            : "Automatic checks are off."),
      ),
      upd.progress !== null ? bar(upd.progress) : null,
      h(
        "div.actions",
        upd.version || upd.ready
          ? h("button.btn.primary", { onclick: runUpdate, disabled: upd.busy }, updateButtonText())
          : null,
        h(
          "button.btn",
          { onclick: () => checkUpdate(false), disabled: upd.busy || upd.ready },
          upd.busy && upd.progress === null ? "Checking..." : "Check now",
        ),
        h(
          "button.btn.link",
          { onclick: () => setAutoCheck(!auto) },
          auto ? "Turn off automatic checks" : "Turn on automatic checks",
        ),
      ),
    );
  }

  function row(label, value) {
    return h("div.kv", h("span.kv-k", label), h("span.kv-v.mono", value));
  }

  function draw() {
    if (disposed) return;
    clear(view);
    const user = state.auth.user;
    const info = state.info || {};
    view.append(
      h(
        "header.head",
        h(
          "div",
          h("p.eyebrow", "Account"),
          h("h1.display", user && user.name ? user.name : "Account"),
        ),
      ),
      h(
        "div.scroll",
        h(
          "section.panel",
          h("h2", "Signed in"),
          row("Email", user ? user.email || user.name || "" : "-"),
          row("Server", info.baseUrl || ""),
          row("This computer", info.deviceName || ""),
          row("Saved sign-in", info.dataDir || ""),
        ),
        h(
          "section.panel",
          h("h2", "Versions"),
          row("cutroom", info.version || "-"),
          row("Oriel", info.orielVersion || "-"),
          row("Zig", info.zigVersion || "-"),
          row("Commit", info.commit || "-"),
          row("Build", info.buildMode || "-"),
          row("Platform", `${info.os || ""} ${info.arch || ""}`.trim() || "-"),
          row("App file", appFile(info)),
        ),
        updatesPanel(),
        h(
          "section.panel",
          h("h2", "Sign out"),
          h(
            "p",
            "Signing out ends this computer's session on cutroom and deletes the saved sign-in from this computer. Your files and notes stay where they are.",
          ),
          h(
            "p.hint",
            "Lost the computer? Remove it under Settings, Desktop apps on the website instead.",
          ),
          result ? h("div.notice." + result.kind, h("p", result.text)) : null,
          h(
            "button.btn.danger",
            { onclick: signOut, disabled: busy },
            busy ? "Signing out..." : "Sign out",
          ),
        ),
        h(
          "section.panel",
          h("h2", "Closing the window"),
          h(
            "p",
            info.keepInTray && info.trayAvailable
              ? "Closing the window keeps cutroom running in the tray so it can tell you about new notes. Use Quit in the tray menu to stop it."
              : "Closing the window quits the app, so new notes are only announced while it is open. Minimize it instead to keep getting notifications.",
          ),
        ),
      ),
    );
  }

  const offUpdates = on("updates", draw);
  draw();
  return () => {
    disposed = true;
    offUpdates();
    view.remove();
  };
}
