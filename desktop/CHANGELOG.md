# cutroom desktop changelog

Each release is a `desktop-vX.Y.Z` tag; its notes are the section below
with that version (.github/workflows/desktop-release.yml).

## Unreleased

- Windows: an MSIX package for the Microsoft Store. A copy installed from
  it leaves updates to the Store instead of updating itself.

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
