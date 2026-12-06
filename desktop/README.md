# cutroom desktop

The cutroom desktop app: a companion for your project drives and a comment inbox
that lives in the tray. Reviewing video stays in the browser; this app is for
the files around it and for knowing when someone leaves a note.

- **Sign in** with a code you approve on the website. No password in the app.
- **Project drives**: browse teams, projects and folders; upload files and whole
  folders (picked, or files dropped on the window); download a file or a whole
  folder to a folder you choose, with per-file and total progress and cancel.
- **Upload a cut**: single or multipart (64 MiB parts, four at a time), with
  cancel, per-part retry and a retry that resumes from the parts cutroom
  already holds.
- **Comment inbox**: open notes from other people across all your projects.
  Mark resolved, reply, or open the video in the browser. It polls every 60 s,
  posts one grouped notification per poll, and shows the unread count in the
  tray tooltip and menu.

Built with [Oriel](https://github.com/highercomve/Oriel) (Zig) and its **native
renderer**: the page in `frontend/` is plain HTML, CSS and ES modules, drawn with
the platform's own views (no web view, no WebKitGTK). The renderer has no
network, so every call to cutroom is Zig's.

![Sign in](docs/screenshots/signin.png)

| Inbox                                | Project drive                        | Transfers                                    |
| ------------------------------------ | ------------------------------------ | -------------------------------------------- |
| ![Inbox](docs/screenshots/inbox.png) | ![Drive](docs/screenshots/drive.png) | ![Transfers](docs/screenshots/transfers.png) |

The last three were taken against the offline mock (`tools/mock-cutroom.py`),
not against anyone's real account.

## Build, run, test

Needs Zig 0.16 and, on Linux, GTK 4.12+ (`oriel doctor` checks the rest).

```sh
cd desktop
zig build -Dnative_ui run        # build and run (the native renderer is the default)
zig build test                   # unit tests: no network, no window
oriel run                        # the same through the CLI
```

Build options:

| Option                  | Default                               | Meaning                                                                                                                                                                 |
| ----------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-Dcutroom_url=<url>`   | `https://cutroom.devcrowd.it`         | The server. `https://host[:port]` only; plain `http` is accepted for `localhost` alone (checked at compile time).                                                       |
| `-Dkeep_in_tray=<bool>` | Windows and macOS: true, Linux: false | Closing the window hides it to the tray instead of quitting. Off on Linux because a GNOME session without the AppIndicator extension has no tray to bring it back from. |
| `-Dnative_ui=<bool>`    | true                                  | `false` draws with the system web view instead (same page, same Zig).                                                                                                   |

Oriel is pinned in `build.zig.zon` to the `v0.20.20` tag the CLI scaffolds, by
URL and hash. No local path.

## Packages

```sh
oriel package                              # Linux: .deb, .rpm, .AppImage in zig-out/package
oriel package -Dtarget=x86_64-windows      # Windows: -setup.exe (NSIS), also from Linux
```

`oriel doctor` lists what is missing (`nfpm`, `mksquashfs`, `makensis`; `oriel
setup nsis` installs NSIS without admin rights). The native renderer means the
`.deb` and `.rpm` depend on GTK 4 only, not WebKitGTK. The Windows installer is
per-user and unsigned (`osslsigncode`, see Oriel's `docs/signing.md`).

**macOS** cannot be built from Linux: the macOS shell links AppKit from the SDK
(Oriel's `docs/desktop.md`). From Linux you can type-check it:
`zig build check -Dtarget=aarch64-macos -Dnative_ui`. On a Mac with Xcode or the
Command Line Tools:

```sh
cd desktop
oriel package                                  # Cutroom.app and cutroom-0.1.0.dmg, ad-hoc signed (this Mac only)

# For other people's Macs: sign and notarize (Apple Developer ID account)
xcrun notarytool store-credentials cutroom-notary --apple-id you@example.com --team-id TEAMID
oriel package -Dmacos-sign-identity="Developer ID Application: Your Name (TEAMID)" \
              -Dmacos-notarize-profile=cutroom-notary
```

## Where things live

| File                                                       | What                                                                                                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `src/main.zig`                                             | Commands, events, tray, notifications, the inbox poller. The only file that imports Oriel besides `build.zig`. |
| `src/session.zig`, `src/token_store.zig`                   | Device-code sign-in, access-token renewal, the refresh token file.                                             |
| `src/api.zig`, `src/convex.zig`                            | The Convex HTTP API client, the list of functions the page may call, reply parsing.                            |
| `src/transfers.zig`                                        | Upload, download and cut-upload jobs, run by a few runners on Oriel's worker pool.                             |
| `src/storage.zig`                                          | Streaming to and from presigned URLs.                                                                          |
| `src/safepath.zig`                                         | Turning server-provided names into safe local paths.                                                           |
| `src/multipart.zig`, `src/inbox.zig`, `src/localfiles.zig` | Part arithmetic, inbox `since` and notification wording, folder scans.                                         |
| `frontend/`                                                | The page: `app.js` (boot, routing), `sidebar.js`, `views/*.js`.                                                |
| `tools/mock-cutroom.py`                                    | A pretend cutroom for offline development.                                                                     |

The Zig modules other than `main.zig` import only `std`, so `zig build test`
covers them without a window. The tests include
`std.testing.checkAllAllocationFailures` for the allocating parsers and planners.

## Signing in and tokens

1. `POST /http/desktop/link/start {deviceName}` (for example "sergio-laptop
   (Linux)") returns a user code and a device code. The page shows the user code
   and a button that opens the verification URL (only if it is on the cutroom
   origin). The device code never leaves Zig.
2. The page asks Zig to poll every `interval` seconds. 202 is pending, 200
   approved, 403 denied, 410 expired, 400 invalid.
3. The refresh token is saved as `session.json` in the app's data directory
   (`~/.local/share/it.devcrowd.Cutroom` on Linux, `%LOCALAPPDATA%\it.devcrowd.Cutroom`
   on Windows, `~/Library/Application Support/it.devcrowd.Cutroom` on macOS):
   written atomically with mode 0600 and fsynced, never logged. The access token
   lives in memory only and is renewed two minutes before it expires and once
   after a 401. A 401 from `/token` means the session was revoked: the file is
   deleted and the app returns to sign-in. A file that is damaged is set aside as
   `session.json.invalid`; one that merely cannot be read (permissions) leaves
   the app in an error state with the file untouched.
4. Sign out calls `/logout` and deletes the file. If cutroom can't be reached the
   app still signs out locally and tells you to remove the device under Settings,
   Desktop apps on the website.

## Safety

- **Downloads.** Names come from the server. Every path segment is checked:
  empty, `.`, `..`, `/`, `\`, NUL and control characters are refused (the item
  is skipped and listed in the transfer's problems). On Windows, device names
  (`CON`, `nul.txt`, `COM1`...), trailing dots and spaces and `<>:"|?*` are
  rewritten rather than refused, so a file that was legal where it was created
  still downloads, safely. Names that collide in one folder, including
  case-only differences on Windows and macOS, become `name (1).ext`. A download
  is always a new folder next to what is there, files are written to a hidden
  temporary file and linked into place without replacing anything, and nothing
  is written outside the folder you picked.
- **Network.** Only the cutroom origin, and the presigned https storage URLs it
  returns, are contacted. The page can call only the Convex functions listed in
  `src/api.zig` (`page_calls`), with the kind (query, mutation, action) taken
  from that list. The browser is opened only for URLs on the cutroom origin.
  TLS is verified against the system certificate store.
- **Secrets.** Tokens, device codes and presigned URLs are never logged and
  never put in an error shown to the page.
- Oriel's `security.capabilities` only restrict _remote_ origins; the app's own
  page is always trusted, so there are none here and the page's reach is
  limited by the command allow-list above instead.

## Developing offline

`tools/mock-cutroom.py` implements the sign-in endpoints, the Convex functions
the app calls, and storage URLs, in memory, so every screen can be used without
an account (and uploads, downloads and cut uploads can be watched, including
multipart with 1 MiB parts):

```sh
python3 tools/mock-cutroom.py &                                      # 127.0.0.1:3399
zig build -Dnative_ui -Dcutroom_url=http://127.0.0.1:3399 -p zig-out-mock
zig-out-mock/bin/cutroom                                             # signs in by itself after a few seconds
```

`MOCK_SLOW_MS=200` slows storage down to watch progress, `MOCK_TOKEN_TTL=130`
makes access tokens last 10 s past the renewal margin, and
`MOCK_NEW_NOTE_AFTER=20` sets when a fresh inbox note appears.

On a headless machine, run it on a virtual display
(`GDK_BACKEND=x11 GSK_RENDERER=cairo xvfb-run -a zig-out-mock/bin/cutroom`) and
drive the page with `ORIEL_NUI_EXPORT_SCRIPT=<file.js>`, an async script the
native renderer runs once the page has booted. Oriel's agent tooling
(`oriel agent`) does not support `-Dnative_ui` yet.

## Known limits (version 1)

- Dropping a **folder** on the window does nothing: Oriel's native renderer skips
  directories in drops. Use Upload folder. Dropped files work.
- The file picker chooses one file at a time (the drop zone takes several).
- Upload progress counts bytes handed to the network, so it can run slightly
  ahead of what storage has acknowledged.
- A cut upload resumes from the server's parts within a run (Retry), not after
  quitting the app.
- Zero-length files are skipped (cutroom can't store them).
- Network calls have no overall timeout: `std.http.Client` in Zig 0.16 has no
  read timeout, so a connection that goes silent without closing waits until the
  OS gives up. Cancel works between 64 KiB steps.
- On Linux closing the window quits the app by default (see `-Dkeep_in_tray`),
  so notifications arrive only while it runs; minimize instead of closing.
- Screen readers see only the native fields on Linux and Windows (a limit of
  Oriel's native renderer there).
