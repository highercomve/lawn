# cutroom desktop

The cutroom desktop app: review videos with timecoded notes, manage projects
and their drives, and a comment inbox that lives in the tray.

- **Sign in** with a code you approve on the website. No password in the app.
- **Review**: a project's Videos tab, and for each video a player (HLS, falling
  back to the original) with note markers on the scrub bar, notes in time
  order with their replies, new notes at the player's time, reply, resolve and
  delete, versions and the review status. J/K/L, the arrow keys and `,`/`.`
  move through it. On Linux "Play in another app" streams the original to the
  computer's video player.
- **Projects**: create one (in a team or inside another project), rename, and
  delete (admins; asks first).
- **Previews**: click a file in a drive. Pictures and text are drawn in the
  app; videos play with the computer's own decoders first, and only when they
  can't is cutroom asked for a playable copy (one per file, made once). "Open
  in another app" streams video and sound to the default player on Linux, and
  elsewhere opens a downloaded copy (changes to it aren't uploaded; copies
  older than a week are removed).
- **Project drives**: browse teams, projects and folders; upload files and whole
  folders (picked, or files dropped on the window); download a file or a whole
  folder to a folder you choose, with per-file and total progress and cancel.
- **Upload a cut**: single or multipart (64 MiB parts, four at a time), with
  cancel, per-part retry and a retry that resumes from the parts cutroom
  already holds.
- **Comment inbox**: open notes from other people across all your projects.
  Mark resolved, reply, or open the video in the app. It polls every 60 s,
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

Needs Zig 0.16 and, on Linux, GTK 4.12+ (`oriel doctor` checks the rest). The
player needs GStreamer on Linux (`gst-plugins-good`, `-bad` and `gst-libav`;
the deb and rpm depend on them), Media Foundation on Windows (an "N" edition
needs the Media Feature Pack) and AVFoundation on macOS.

```sh
cd desktop
zig build -Dnative_ui run        # build and run (the native renderer is the default)
zig build test                   # unit tests: no network, no window
oriel run                        # the same through the CLI
```

Build options:

| Option                  | Default                       | Meaning                                                                                                           |
| ----------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `-Dcutroom_url=<url>`   | `https://cutroom.devcrowd.it` | The server. `https://host[:port]` only; plain `http` is accepted for `localhost` alone (checked at compile time). |
| `-Dkeep_in_tray=<bool>` | true                          | Closing the window hides it when a tray host is available. Set to false to quit on close.                         |
| `-Dnative_ui=<bool>`    | true                          | `false` draws with the system web view instead (same page, same Zig).                                             |

Oriel is pinned in `build.zig.zon` to the `v0.21.0` tag by URL and hash.

## Packages

```sh
oriel package                              # Linux: .deb, .rpm, .AppImage in zig-out/package
oriel package -Dtarget=x86_64-windows      # Windows: -setup.exe (NSIS), also from Linux
```

`oriel doctor` lists what is missing (`nfpm`, `mksquashfs`, `makensis`; `oriel
setup nsis` installs NSIS without admin rights). The native renderer means the
`.deb` and `.rpm` depend on GTK 4 only, not WebKitGTK. The Windows installer is
per-user and unsigned (`osslsigncode`, see Oriel's `docs/signing.md`).

**Microsoft Store (MSIX).** `oriel package -Dtarget=x86_64-windows` also writes
`cutroom-<version>.msix`. Without options it is an unsigned test package
(identity `DevCrowdIT.Cutroom`): install it with
`Add-AppxPackage -Path cutroom-0.1.0.msix -AllowUnsigned`, as CI's
`windows-run` job does. For the Store, build with `-Dmsix_store=true`: it
takes `store_identity` in `build.zig` (copied from Partner Center's Product
identity page; Store ID 9P3HS5M57WQN) and leaves the package unsigned, since
Partner Center signs what is uploaded. CI uploads it as the `msix-store`
artifact. A copy installed from the package runs with a package
identity, and the app then leaves updates to the Store (`src/updates.zig`,
mode `"store"`): Store apps may not update themselves.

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

## CI, releases and updates

`.github/workflows/desktop.yml` builds and tests the app on every change to
`desktop/` (and on pull requests), as NomadFS does: the unit tests and the
`.AppImage`, `.deb` and `.rpm` on Linux, the Windows installer and update
payload (cross-built, then installed silently and started on a real Windows
runner), and the macOS `.app`/`.dmg` (started on a Mac). Each job's files
are artifacts of the run.

A release is a tag. Bump `version` in `build.zig` and `build.zig.zon`, add a
`## X.Y.Z` section to `CHANGELOG.md`, commit, then:

```sh
git tag desktop-vX.Y.Z && git push origin desktop-vX.Y.Z
```

`.github/workflows/desktop-release.yml` checks the versions match, builds
every platform with `desktop.yml`, signs `latest.json` with the
`CUTROOM_UPDATE_KEY` secret and publishes the GitHub release.

Each release also carries the installers under fixed names
(`cutroom-windows-x86_64-setup.exe`, `cutroom-macos-arm64.dmg`,
`cutroom-linux-x86_64.AppImage`, `cutroom-linux-amd64.deb`,
`cutroom-linux-x86_64.rpm`): the download page at
https://cutroom.devcrowd.it/desktop links to
`releases/latest/download/<name>`, so it never needs a change for a release.

Installed apps check
`https://github.com/highercomve/lawn/releases/latest/download/latest.json`
shortly after they start and every few hours (Account, Updates; it can be
turned off). The manifest is verified against `update_public_key` in
`build.zig` before anything is downloaded, and the download against the
manifest's SHA-256 before it replaces anything (`src/updates.zig`):

- AppImage, Windows and macOS replace themselves, then restart.
- `.deb`, `.rpm` and builds from source are updated by the package manager
  or by hand; the app links the release page.

So every non-prerelease release in `highercomve/lawn` must be a desktop
release. The private key is kept out of the repository (the secret, and a
local copy the maintainer keeps); a lost key means a new key pair, and
installed apps can't verify updates signed with it until they are
reinstalled once.

## Where things live

| File                                                       | What                                                                                                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `src/main.zig`                                             | Commands, events, tray, notifications, the inbox poller. The only file that imports Oriel besides `build.zig`. |
| `src/session.zig`, `src/token_store.zig`                   | Device-code sign-in, access-token renewal, the refresh token file.                                             |
| `src/api.zig`, `src/convex.zig`                            | The Convex HTTP API client, the list of functions the page may call, reply parsing.                            |
| `src/transfers.zig`                                        | Upload, download and cut-upload jobs, run by a few runners on Oriel's worker pool.                             |
| `src/transfers/`                                           | One job's state (`job.zig`) and the steps of each kind: `upload.zig`, `download.zig`, `video.zig`.             |
| `src/watchdog.zig`                                         | Stops a request when nothing moves for its limit, or when it is cancelled.                                     |
| `src/storage.zig`                                          | Streaming to and from presigned URLs.                                                                          |
| `src/safepath.zig`                                         | Turning server-provided names into safe local paths.                                                           |
| `src/multipart.zig`, `src/inbox.zig`, `src/localfiles.zig` | Part arithmetic, polling the inbox and wording its notification, folder scans.                                 |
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
  never put in an error shown to the page. The page receives signed playback
  links (they last minutes to hours) only to hand them to `<video>`.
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
native renderer runs once the page has booted. Linux native development builds
also support `oriel agent`.

## Known limits (version 1)

- The file picker chooses one file at a time (the drop zone takes several).
- Upload progress counts bytes handed to the network, so it can run slightly
  ahead of what storage has acknowledged.
- A cut upload resumes from the server's parts within a run (Retry), not after
  quitting the app.
- Zero-length files are skipped (cutroom can't store them).
- Network calls have no overall timeout: `std.http.Client` in Zig 0.16 has no
  read timeout, so a connection that goes silent without closing waits until the
  OS gives up. Cancel works between 64 KiB steps.
- On a Linux desktop without a tray host, closing the window quits the app.
  Minimize the window to keep receiving notifications.
- Screen readers see only the native fields on Linux and Windows (a limit of
  Oriel's native renderer there).
