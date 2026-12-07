# cutroom desktop changelog

Each release is a `desktop-vX.Y.Z` tag; its notes are the section below
with that version (.github/workflows/desktop-release.yml).

## Unreleased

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
