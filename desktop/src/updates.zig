//! Updates from the GitHub releases, with Oriel's updater, as NomadFS does.
//! Each desktop release (a `desktop-vX.Y.Z` tag, built and published by
//! .github/workflows/desktop-release.yml) carries a `latest.json` signed
//! with the release key; the app checks it, and how it updates depends on
//! how it was installed:
//!
//! - AppImage (Linux): downloads the new AppImage, swaps it in, restarts.
//! - Windows: downloads the new cutroom.exe, swaps it in, restarts (the
//!   installer puts it in the user's own folder, so no admin).
//! - macOS: downloads the new Cutroom.app (.app.tar.gz) and replaces the
//!   bundle the app runs from.
//! - deb, rpm or a copy built from source: the package manager or the
//!   user updates it; the page links the release.
//! - The Microsoft Store's MSIX (Windows, running with a package identity):
//!   the Store updates it. Store apps may not update themselves, and the
//!   package's folder is read-only anyway, so the app doesn't check.
//!
//! The manifest is read from the repository's latest release, so every
//! release published in highercomve/lawn must be a desktop release.

const std = @import("std");
const builtin = @import("builtin");
const oriel = @import("oriel");
const app = @import("oriel_app");
const build_options = @import("build_options");

const repo = "https://github.com/highercomve/lawn";

/// `updater_check`, `updater_install`, `updater_restart`.
pub const Updater = oriel.updater.Commands(.{
    .app_id = "it.devcrowd.Cutroom",
    .manifest_url = repo ++ "/releases/latest/download/latest.json",
    .current_version = build_options.version,
    .public_key_b64 = app.update_public_key orelse @compileError("set update_public_key in build.zig"),
    .target = oriel.updater.DEFAULT_TARGET,
});

pub const Info = struct {
    /// "install": updates itself (AppImage, Windows, macOS). "manual":
    /// updated outside the app (deb, rpm, a build from source); the page
    /// links the release. "store": the Microsoft Store updates it (MSIX);
    /// the app never checks.
    mode: []const u8,
    current: []const u8,
    /// The release page, for "manual".
    releases: []const u8 = repo ++ "/releases/latest",
};

/// `invoke("update_info")`: how this copy updates.
pub fn info(gpa: std.mem.Allocator, io: std.Io) Info {
    const mode = if (builtin.os.tag == .linux and (oriel.updater.runningAsAppImage(io, gpa) catch false))
        "install"
    else if (builtin.os.tag == .windows and runningAsPackage())
        "store"
    else if (builtin.os.tag == .windows or builtin.os.tag == .macos)
        "install"
    else
        "manual";
    return .{ .mode = mode, .current = build_options.version };
}

/// Windows: true when the app runs with a package identity (installed from
/// an MSIX, which is how the Microsoft Store installs it).
fn runningAsPackage() bool {
    if (builtin.os.tag != .windows) return false;
    var len: u32 = 0;
    // ERROR_INSUFFICIENT_BUFFER (122) means there is a name to return;
    // APPMODEL_ERROR_NO_PACKAGE (15700) means an ordinary install.
    return GetCurrentPackageFullName(&len, null) == 122;
}

extern "kernel32" fn GetCurrentPackageFullName(len: *u32, name: ?[*]u16) callconv(.winapi) i32;
