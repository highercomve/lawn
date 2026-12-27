// Updates: signed releases from GitHub (src/updates.zig), as NomadFS does.
// Checks shortly after start and every few hours; the Account screen shows
// the state and the button, the sidebar marks Account when one is out.

import { cmd, listen, openInBrowser, errorText } from "./bridge.js";
import { state, emit } from "./state.js";

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const FIRST_CHECK_MS = 15 * 1000;

// What this copy can do ("install": it replaces itself; "manual": deb,
// rpm or a build from source; "store": the Microsoft Store updates it, so
// the app never checks), then what the last check found.
export const upd = {
  info: null,
  version: null, // the newer version, when there is one
  busy: false,
  ready: false, // installed, waiting for a restart
  status: "",
  progress: null, // 0-100 while downloading
};

/** Oriel's updater errors, as something a person can act on. */
function updateErrorText(error) {
  const raw = errorText(error);
  const name = (error && error.original && String(error.original.message || error.original)) || raw;
  const known = {
    BadHttpStatus: "the release server has no update for this app yet, or didn't answer",
    ServerError: "the release server didn't answer",
    Timeout: "the release server took too long to answer",
    SignatureVerificationFailed: "the update isn't signed with cutroom's key, so it was refused",
    PayloadHashMismatch: "the download doesn't match the signed release, so it was refused",
    PayloadSizeMismatch: "the download doesn't match the signed release, so it was refused",
    ManifestExpired: "the release information is out of date",
    InvalidSystemTime: "this computer's clock is wrong",
    UpdateTooLarge: "the update is larger than expected, so it was refused",
    UpdaterBusy: "an update check or install is already running",
    ManagedByFlatpak: "Flatpak installed this copy, so Flatpak updates it",
    RenameFailed: "the app file couldn't be replaced (check that its folder is writable)",
    RestartFailed: "the app couldn't restart itself",
  };
  for (const [key, text] of Object.entries(known))
    if (name.includes(key) || raw.includes(key)) return text;
  if (/Connection|Network|HostName|Tls|Certificate/i.test(name))
    return "the release server couldn't be reached. Check your connection";
  return raw;
}

function changed(status) {
  if (status !== undefined) upd.status = status;
  state.updateAvailable = !!upd.version;
  emit("updates");
  emit("sidebar");
}

/** Installed from the Microsoft Store, which keeps it up to date. */
export function isStoreCopy() {
  return !!upd.info && upd.info.mode === "store";
}

export function autoCheckOn() {
  try {
    return localStorage.getItem("updateAuto") !== "0";
  } catch (_) {
    return true;
  }
}

export function setAutoCheck(on) {
  try {
    localStorage.setItem("updateAuto", on ? "1" : "0");
  } catch (_) {
    // Remembered for this run only.
  }
  emit("updates");
}

/** Asks the release server. `quiet` (the automatic checks) leaves the
 *  status alone when the check fails. */
export async function checkUpdate(quiet) {
  if (upd.busy || upd.ready || isStoreCopy()) return;
  upd.busy = true;
  changed(quiet ? undefined : "Checking for updates...");
  try {
    upd.info = upd.info || (await cmd("update_info"));
    const r = await cmd("updater_check");
    upd.version = r.available ? r.version : null;
    changed(
      upd.version
        ? `cutroom ${upd.version} is available (you have ${upd.info.current}).`
        : `cutroom ${upd.info.current} is the latest version.`,
    );
  } catch (error) {
    if (!quiet) changed(`Couldn't check for updates: ${updateErrorText(error)}.`);
  } finally {
    upd.busy = false;
    changed();
  }
}

/** The button: install (or restart into) the update, or open the release
 *  page for a copy the package manager updates. */
export async function runUpdate() {
  if (upd.ready) {
    try {
      await cmd("updater_restart");
    } catch (error) {
      changed(`Couldn't restart: ${updateErrorText(error)}. Quit and open cutroom again.`);
    }
    return;
  }
  if (!upd.version || upd.busy) return;
  if (!upd.info || upd.info.mode !== "install") {
    openInBrowser(
      upd.info ? upd.info.releases : "https://github.com/highercomve/lawn/releases/latest",
    );
    changed("Install it with your package manager, or download it from the release page.");
    return;
  }
  upd.busy = true;
  upd.progress = 0;
  changed(`Downloading cutroom ${upd.version}...`);
  try {
    await cmd("updater_install");
    upd.ready = true;
    changed(`cutroom ${upd.version} is installed. Restart to use it.`);
  } catch (error) {
    changed(`The update failed: ${updateErrorText(error)}. The current version stays in place.`);
  } finally {
    upd.busy = false;
    upd.progress = null;
    changed();
  }
}

/** Once, from app.js: the download progress and the automatic checks. */
export function startUpdates() {
  listen("updater://progress", ({ downloaded, total }) => {
    if (!total) return;
    upd.progress = Math.round((downloaded / total) * 100);
    emit("updates");
  });
  cmd("update_info")
    .then((info) => {
      upd.info = info;
      emit("updates");
    })
    .catch(() => {});
  setTimeout(() => autoCheckOn() && checkUpdate(true), FIRST_CHECK_MS);
  setInterval(() => autoCheckOn() && checkUpdate(true), CHECK_EVERY_MS);
}
