const std = @import("std");
const oriel = @import("oriel");

/// cutroom desktop: the drive companion and comment inbox.
///
///   zig build -Dnative_ui run          run it (the native renderer is the default)
///   zig build test                     unit tests (no network, no window)
///   zig build -Dtarget=x86_64-windows  cross-compile for Windows
///   zig build package                  deb, rpm, AppImage / setup.exe / .app, .dmg
///
/// Options:
///   -Dcutroom_url=<https url>   the cutroom server (default https://cutroom.devcrowd.it)
///   -Dkeep_in_tray=<bool>       closing the window hides it (default: Windows and macOS)
///   -Dnative_ui=<bool>          draw with native views (default true; false uses the web view)
pub fn build(b: *std.Build) void {
    // On macOS, a target without a version builds for macOS 13+ (not just
    // the Mac building it); pass this target to every executable you add.
    const target = oriel.resolveTarget(b, b.standardTargetOptions(.{}));
    const optimize = b.standardOptimizeOption(.{});

    const cutroom_url = b.option([]const u8, "cutroom_url", "The cutroom server: an https URL (default https://cutroom.devcrowd.it)") orelse "https://cutroom.devcrowd.it";
    const keep_in_tray = b.option(bool, "keep_in_tray", "Closing the window hides it to the tray (default: on Windows and macOS)") orelse
        (target.result.os.tag != .linux);
    const native_ui = b.option(bool, "native_ui", "Draw the page with native views instead of a web view (default true)") orelse true;

    const version = "0.1.0";

    const options = b.addOptions();
    options.addOption([]const u8, "base_url", cutroom_url);
    options.addOption(bool, "keep_in_tray", keep_in_tray);
    options.addOption([]const u8, "version", version);

    // Oriel's built-in modules. Only what the app uses is compiled in.
    const dep = b.dependency("oriel", .{
        .target = target,
        .optimize = optimize,
        .tray = true, // the "Open cutroom" / "Quit" menu and the unread count
        .notification = true, // one grouped notification per inbox poll
        .dialog = true, // folder and file pickers
        .menu = false,
        .store = false,
        .updater = false,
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
            .summary = "Your cutroom drive and comment inbox, on your desktop",
            .description = "Browse and sync your cutroom project drives, upload cuts and folders, and get a notification when someone leaves a note on your video. Reviewing video itself stays in the browser.",
            .publisher = "DevCrowdIT <hello@devcrowd.it>",
            .homepage = "https://cutroom.devcrowd.it",
            .license = "Proprietary",
            .categories = "AudioVideo;Video;Network;",
            .version = version,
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
