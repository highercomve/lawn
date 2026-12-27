// cutroom desktop: the page. Boots, follows the sign-in state, routes by hash
// and feeds the views from Zig's events.

import { h, clear, plural } from "./dom.js";
import { cmd, convex, listen, errorText } from "./bridge.js";
import { startUpdates } from "./updates.js";
import { state, on, emit } from "./state.js";
import { mountSignIn } from "./views/signin.js";
import { mountInbox } from "./views/inbox.js";
import { mountDrive } from "./views/drive.js";
import { mountVideos } from "./views/videos.js";
import { mountReview } from "./views/review.js";
import { mountTransfers } from "./views/transfers.js";
import { mountAccount } from "./views/account.js";
import { mountSidebar } from "./sidebar.js";

const root = document.getElementById("app");

let shell = null; // { el, main, sidebar }
let current = null; // { key, dispose }
let signinView = null;

// ---------------------------------------------------------------- routing

export function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [head, a, b] = parts;
  switch (head) {
    case "signin":
      return { name: "signin" };
    case "transfers":
      return { name: "transfers" };
    case "account":
      return { name: "account" };
    case "p":
      return a ? { name: "drive", projectId: a, folderId: b || null } : { name: "inbox" };
    case "pv":
      return a ? { name: "videos", projectId: a } : { name: "inbox" };
    case "v":
      return a ? { name: "review", videoId: a } : { name: "inbox" };
    default:
      return { name: "inbox" };
  }
}

function routeKey(route) {
  if (route.name === "drive") return `drive/${route.projectId}/${route.folderId || ""}`;
  if (route.name === "videos") return `videos/${route.projectId}`;
  if (route.name === "review") return `review/${route.videoId}`;
  return route.name;
}

function ensureShell() {
  if (shell) return shell;
  clear(root);
  root.classList.remove("boot");
  const sidebarEl = h("aside.sidebar");
  const main = h("main.main");
  const el = h("div.shell", sidebarEl, main);
  root.append(el);
  shell = { el, main, sidebar: mountSidebar(sidebarEl) };
  return shell;
}

function dropShell() {
  if (current) current.dispose();
  current = null;
  if (shell) shell.el.remove();
  shell = null;
}

function route() {
  const r = parseRoute();
  if (state.auth.state !== "signed_in") {
    return showSignIn();
  }
  if (signinView) {
    signinView();
    signinView = null;
    root.classList.remove("boot");
  }
  const { main } = ensureShell();
  const key = routeKey(r);
  if (current && current.key === key) return;
  if (current) current.dispose();
  clear(main);
  let dispose = () => {};
  switch (r.name) {
    case "drive":
      dispose = mountDrive(main, { projectId: r.projectId, folderId: r.folderId });
      break;
    case "videos":
      dispose = mountVideos(main, { projectId: r.projectId });
      break;
    case "review":
      dispose = mountReview(main, { videoId: r.videoId });
      break;
    case "transfers":
      dispose = mountTransfers(main);
      break;
    case "account":
      dispose = mountAccount(main);
      break;
    default:
      dispose = mountInbox(main);
  }
  current = { key, dispose };
  emit("route", r);
}

function showSignIn() {
  if (signinView) return;
  dropShell();
  clear(root);
  root.classList.remove("boot");
  signinView = mountSignIn(root, {
    onSignedIn: async () => {
      await refreshAuth();
      location.hash = "#/inbox";
      route();
    },
  });
}

// ------------------------------------------------------------ data loading

export async function loadTeams() {
  try {
    state.teams = await convex("teams:listWithProjects");
    state.teamsError = null;
  } catch (error) {
    state.teamsError = errorText(error);
    if (!state.teams) state.teams = null;
  }
  emit("sidebar");
}

async function refreshAuth() {
  state.auth = await cmd("auth_status");
  if (state.auth.state === "signed_in") {
    loadTeams();
    loadTransfers();
  }
}

async function loadTransfers() {
  // What is here may be of the account that was signed in before.
  state.transfers.clear();
  try {
    const list = await cmd("transfer_list");
    for (const view of list) state.transfers.set(view.id, view);
    emit("transfer");
  } catch (_) {
    // The list is only a head start; events fill it in.
  }
}

function resetAccountData() {
  state.teams = null;
  state.teamsError = null;
  state.children.clear();
  state.expanded.clear();
  state.unread = 0;
  state.inbox = { items: null, error: null, status: { ok: true, message: "" }, refreshedAt: 0 };
  state.transfers.clear();
  state.origins.clear();
}

// ----------------------------------------------------------------- events

function wireEvents() {
  listen("auth", (view) => {
    const was = state.auth.state;
    state.auth = view;
    if (was === "signed_in" && view.state !== "signed_in") {
      resetAccountData();
      signinView = null;
      showSignIn();
    } else if (view.state === "signed_in" && was !== "signed_in") {
      loadTeams();
    }
    emit("auth");
  });
  listen("transfer", (view) => {
    const before = state.transfers.get(view.id);
    state.transfers.set(view.id, view);
    emit("transfer", view);
    const finished = ["done", "failed", "cancelled"].includes(view.status);
    if (finished && (!before || before.status !== view.status)) emit("transfer-finished", view);
  });
  listen("inbox_new", ({ items, unread }) => {
    state.unread = unread;
    if (state.inbox.items) {
      const known = new Set(state.inbox.items.map((i) => i.commentId));
      state.inbox.items = [...items.filter((i) => !known.has(i.commentId)), ...state.inbox.items];
    }
    emit("inbox");
    emit("sidebar");
  });
  listen("inbox_status", (status) => {
    state.inbox.status = status;
    emit("inbox");
  });
  listen("navigate", ({ to }) => {
    location.hash = `#/${to}`;
  });
}

// -------------------------------------------------------------------- boot

async function waitForCore() {
  for (let i = 0; i < 50; i += 1) {
    state.auth = await cmd("auth_status");
    if (state.auth.state !== "starting") return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function showBootError(text) {
  clear(root);
  root.append(
    h(
      "div.boot-error",
      h("h1.display", "cutroom can't start"),
      h("p", text),
      h("button.btn.primary", { onclick: () => location.reload() }, "Try again"),
    ),
  );
}

async function boot() {
  try {
    state.info = await cmd("app_info");
    await waitForCore();
  } catch (error) {
    return showBootError(errorText(error));
  }
  if (state.auth.state === "starting")
    return showBootError("The app didn't finish starting. Restart it.");
  if (state.auth.state === "storage_error") {
    return showBootError(
      state.auth.message || "The saved sign-in can't be read. Check the app's data folder.",
    );
  }
  wireEvents();
  startUpdates();
  window.addEventListener("hashchange", route);
  on("auth", route);
  if (state.auth.state === "signed_in") {
    loadTeams();
    loadTransfers();
  }
  route();
}

boot();
