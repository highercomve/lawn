// Who is signed in, which server, and how to sign out.

import { h, clear, append } from "../dom.js";
import { cmd, errorText } from "../bridge.js";
import { state } from "../state.js";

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
          row("Signed in as", user ? user.email || user.name || "" : "-"),
          row("Server", info.baseUrl || ""),
          row("This computer", info.deviceName || ""),
          row("App version", `${info.version || ""} (${info.os || ""} ${info.arch || ""})`),
          row("Saved sign-in", info.dataDir || ""),
        ),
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

  draw();
  return () => {
    disposed = true;
    view.remove();
  };
}
