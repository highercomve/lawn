# cutroom desktop changelog

Each release is a `desktop-vX.Y.Z` tag; its notes are the section below
with that version (.github/workflows/desktop-release.yml).

## Unreleased

- A connection that dies without a word (after sleep, or a change of Wi-Fi)
  no longer blocks the app: requests stop when nothing moves for a while and
  can be retried, and Cancel works at once on a transfer that stands still.
- Opening a preview, or a file in another app, no longer freezes the window
  while cutroom answers.
- Fixed crashes when transfers were added, retried and cleared at the same
  time, and transfers that could stay queued after the app was very busy.
- Signing in as someone else while the app was renewing its sign-in can't
  mix the two accounts.
- Downloading a folder with thousands of files of the same name uses far
  less memory.
- Clearing or cancelling a cut that cutroom already has in full no longer
  deletes it, and a retry repeats only the step that failed.
- Signing out no longer spoils a transfer that had failed: sign in again and
  Retry goes on with the parts already sent.
- When someone else signs in, the transfers of the previous account leave the
  list, and none of them can go on under the new account.
- Cancelling a cut, or clearing a failed one, no longer ends a newer upload of
  the same video started elsewhere.
- When cutroom turns an upload down, the app says why and a retry sends the
  cut again. An upload that a newer one replaced says so and ends there.
- New notes are no longer missed when more than a hundred arrive between two
  checks, for example while the computer sleeps.
- One file waiting for its download or upload address no longer holds up
  the others.

## 0.2.0 (2026-12-07)

- Review videos in the app: a Videos tab in each project, and a review
  screen with a player, note markers on the scrub bar, notes with replies,
  new notes at the player's time, resolve, delete, versions and the review
  status. The inbox's "Open video" goes there.
- Create, rename and delete projects.
- Preview a drive's files: pictures and text in the app, videos with the
  computer's own decoders (a playable copy is made by cutroom only when they
  can't play it), and "Open in another app".
- A full-screen button on the player (or F, a double click, Esc to leave).
- A calmer design with far fewer lines: no boxes around notes, panels,
  previews or the player; secondary actions as text; text tabs; status
  chips; dimmer control outlines in dark mode.
- Linux: the deb and rpm depend on the GStreamer plugins the player uses.
- Windows: an MSIX package for the Microsoft Store. A copy installed from
  it leaves updates to the Store instead of updating itself.
- Built with Oriel 0.21.0.

## 0.1.0 (2026-12-07)

The first release of the desktop app, drawn with Oriel's native renderer.

- Sign in by approving a code in the browser. The computer then appears
  under Settings, Desktop apps on the website, where it can be removed.
- Comment inbox: open notes across your projects, a notification when new
  ones arrive, and replies, resolving and opening a note in the browser.
- Drive: browse a project's files, upload files, folders and cuts, and
  download a file or a whole folder.
- Light and dark mode, following the system setting.
- Updates itself from the GitHub releases (the AppImage on Linux, Windows
  and macOS); deb and rpm installs are updated by the package manager.
