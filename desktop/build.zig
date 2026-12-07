const std = @import("std");
const oriel = @import("oriel");

/// cutroom desktop: the drive companion and comment inbox.
///
///   zig build -Dnative_ui run          run it (the native renderer is the default)
///   zig build test                     unit tests (no network, no window)
///   zig build -Dtarget=x86_64-windows  cross-compile for Windows
///   zig build package                  deb, rpm, AppImage / setup.exe, .msix / .app, .dmg
///   zig build package-executable       the checked executable alone (Windows update payload)
///   zig build sign-update / combine-manifests   the signed latest.json (release CI)
///
/// Options:
///   -Dcutroom_url=<https url>   the cutroom server (default https://cutroom.devcrowd.it)
///   -Dkeep_in_tray=<bool>       hide on close when a tray host is available
///   -Dnative_ui=<bool>          draw with native views (default true; false uses the web view)
///   -Dmsix_store=<bool>         the .msix for the Microsoft Store (store_identity), not a test one
pub fn build(b: *std.Build) void {
    // On macOS, a target without a version builds for macOS 13+ (not just
    // the Mac building it); pass this target to every executable you add.
    const target = oriel.resolveTarget(b, b.standardTargetOptions(.{}));
    const optimize = b.standardOptimizeOption(.{});

    const cutroom_url = b.option([]const u8, "cutroom_url", "The cutroom server: an https URL (default https://cutroom.devcrowd.it)") orelse "https://cutroom.devcrowd.it";
    const keep_in_tray = b.option(bool, "keep_in_tray", "Hide on close when a tray host is available") orelse true;
    const native_ui = b.option(bool, "native_ui", "Draw the page with native views instead of a web view (default true)") orelse true;
    const msix_store = b.option(bool, "msix_store", "Give the .msix the Microsoft Store's identity (store_identity) instead of an unsigned test one") orelse false;

    const version = "0.2.0";

    const options = b.addOptions();
    options.addOption([]const u8, "base_url", cutroom_url);
    options.addOption(bool, "keep_in_tray", keep_in_tray);
    options.addOption([]const u8, "version", version);
    options.addOption([]const u8, "commit", gitCommit(b) orelse "unknown");
    options.addOption([]const u8, "oriel_version", orielVersion(b) orelse "unknown");

    // Oriel's built-in modules. Only what the app uses is compiled in.
    const dep = b.dependency("oriel", .{
        .target = target,
        .optimize = optimize,
        .tray = true, // the "Open cutroom" / "Quit" menu and the unread count
        .notification = true, // one grouped notification per inbox poll
        .dialog = true, // folder and file pickers
        .menu = false,
        .store = false,
        .updater = true, // updates from the GitHub releases (src/updates.zig)
        .sql = false,
        .fs_watch = false,
        .media_server = false,
        .video = false,
        .global_shortcut = false,
        .input = false,
        .clipboard = false,
        .native_ui = native_ui,
    });

    _ = oriel.addApp(b, dep, .{
        .name = "cutroom",
        .root_source_file = b.path("src/main.zig"),
        .icon = b.path("icon.png"), // rendered from public/logo.svg
        // The release manifests (latest.json) are signed with the matching
        // private key, kept out of the repository: the CUTROOM_UPDATE_KEY
        // secret (.github/workflows/desktop-release.yml).
        .update_public_key = "0ucQWbr7/KiA9J2YlXUGhrvrpsmmqFAGgzDcAgplkz8=",
        .frontend = .{
            // A static page: embedded as-is, no npm and no dev server.
            .dir = "frontend",
            .dist = ".",
            .build_command = null,
            .install_command = null,
            .dev = null,
            .types_path = null,
        },
        .imports = &.{.{ .name = "build_options", .module = options.createModule() }},
        .package = .{
            .id = "it.devcrowd.Cutroom",
            .name = "Cutroom",
            .summary = "Review videos, browse project drives and answer notes, on your desktop",
            .description = "Watch your cutroom videos and leave timecoded notes, create and manage projects, preview and sync project drives, upload cuts and folders, and get a notification when someone leaves a note on your video.",
            .publisher = "DevCrowdIT <hello@devcrowd.it>",
            .homepage = "https://cutroom.devcrowd.it",
            .license = "Proprietary",
            .categories = "AudioVideo;Video;Network;",
            .version = version,
            // Windows: the NSIS setup.exe (updates itself from GitHub) and the
            // MSIX for the Microsoft Store, which signs it and updates it.
            .formats = if (target.result.os.tag == .windows) &.{ .nsis, .msix } else null,
            .msix = msixOptions(msix_store),
            // The review player is GStreamer on Linux (loaded when a video
            // first plays): http and MP4, HLS, and the common codecs.
            .extra_deb_depends = &.{ "gstreamer1.0-plugins-good", "gstreamer1.0-plugins-bad", "gstreamer1.0-libav" },
            .extra_rpm_depends = &.{ "gstreamer1-plugins-good", "gstreamer1-plugins-bad-free", "gstreamer1-plugin-libav" },
        },
        // The inbox's "new notes" notification (a declaration, no OS prompt on Linux and Windows).
        .permissions = .{ .notifications = "cutroom tells you when someone leaves a note on your video." },
    });

    // `zig build test`: the parts of the app that don't need a window or the
    // network. They import only `std`, so the tests build without Oriel.
    const tests = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/tests.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });
    const run_tests = b.addRunArtifact(tests);
    const test_step = b.step("test", "Run the unit tests");
    test_step.dependOn(&run_tests.step);
}

/// The Microsoft Store's identity for the app, from Partner Center (the
/// app's Product identity page: Package/Identity/Name, Publisher and
/// PublisherDisplayName). Not secret. Store ID 9P3HS5M57WQN:
/// https://apps.microsoft.com/detail/9P3HS5M57WQN
const store_identity: ?struct { name: []const u8, publisher: []const u8, display_name: []const u8 } = .{
    .name = "DevCrowdIT.Cutroom",
    .publisher = "CN=03AE4E82-A6BC-4EE8-A163-3327A5E4870E",
    .display_name = "DevCrowdIT",
};

/// The .msix's identity. Without -Dmsix_store it is an unsigned test
/// package (installs with `Add-AppxPackage -AllowUnsigned`); with it, the
/// Store's identity, for a package uploaded to Partner Center, which signs it.
fn msixOptions(store: bool) @FieldType(oriel.PackageOptions, "msix") {
    if (!store) return .{ .identity_name = "DevCrowdIT.Cutroom", .publisher_display_name = "DevCrowdIT" };
    const id = store_identity orelse @panic("-Dmsix_store needs store_identity in build.zig (from Partner Center)");
    return .{ .identity_name = id.name, .publisher = id.publisher, .publisher_display_name = id.display_name, .store = true };
}

/// The commit being built (`+` when the tree has uncommitted changes).
fn gitCommit(b: *std.Build) ?[]const u8 {
    const root = b.build_root.path orelse ".";
    var code: u8 = 0;
    const out = b.runAllowFail(&.{ "git", "-C", root, "rev-parse", "--short=10", "HEAD" }, &code, .ignore) catch return null;
    const commit = std.mem.trim(u8, out, " \n\r");
    if (commit.len == 0) return null;
    const status = b.runAllowFail(&.{ "git", "-C", root, "status", "--porcelain", "--untracked-files=no" }, &code, .ignore) catch return commit;
    return if (std.mem.trim(u8, status, " \n\r").len > 0) b.fmt("{s}+", .{commit}) else commit;
}

/// The Oriel version pinned in build.zig.zon, read from its package hash
/// (`oriel-<version>-<digest>`).
fn orielVersion(b: *std.Build) ?[]const u8 {
    const zon = b.build_root.handle.readFileAlloc(b.graph.io, "build.zig.zon", b.allocator, .limited(64 * 1024)) catch return null;
    const marker = "\"oriel-";
    const start = (std.mem.indexOf(u8, zon, marker) orelse return null) + marker.len;
    const end = std.mem.indexOfScalarPos(u8, zon, start, '-') orelse return null;
    return zon[start..end];
}
