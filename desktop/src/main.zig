//! cutroom desktop: the drive companion and comment inbox.
//!
//! The page (frontend/) draws everything with Oriel's native renderer, which
//! has no network of its own, so every call to cutroom happens here, in Zig:
//! sign-in and tokens (`session.zig`), the Convex functions the page may call
//! (`api.zig`), uploads and downloads on the worker pool (`transfers.zig`),
//! and the inbox poller that raises a notification and moves the tray's count.
//! Anything that can be tested without a window lives in its own file and is
//! covered by `zig build test`.

const std = @import("std");
const builtin = @import("builtin");
const oriel = @import("oriel");
const app = @import("oriel_app");
const build_options = @import("build_options");

const api_mod = @import("api.zig");
const convex = @import("convex.zig");
const inbox = @import("inbox.zig");
const multipart = @import("multipart.zig");
const preview = @import("preview.zig");
const session_mod = @import("session.zig");
const storage = @import("storage.zig");
const transfers = @import("transfers.zig");
const transport_mod = @import("transport.zig");
const updates = @import("updates.zig");

comptime {
    if (!session_mod.validBaseUrl(build_options.base_url)) {
        @compileError("-Dcutroom_url must be https://host[:port] (http is accepted only for localhost)");
    }
}

/// Logs go to stderr and to a file: `~/.local/share/<id>/app.log` (Linux),
/// `%LOCALAPPDATA%\<id>\app.log` (Windows), `~/Library/Logs/<id>/app.log`
/// (macOS). Tokens, codes and presigned URLs are never logged.
pub const std_options: std.Options = .{ .logFn = oriel.log.logFn };

const log = std.log.scoped(.cutroom);
const gpa = std.heap.smp_allocator;

// ------------------------------------------------------------------ events

pub const AuthView = struct {
    /// "starting", "signed_out", "signed_in" or "storage_error".
    state: []const u8,
    user: ?struct { name: []const u8, email: []const u8, pictureUrl: ?[]const u8 },
    message: ?[]const u8,
};

pub const Events = struct {
    /// The sign-in state changed (signed in, signed out, or the server ended the session).
    auth: AuthView,
    /// A transfer's progress or state.
    transfer: transfers.View,
    /// New notes arrived (the poller's `since` result), and how many are unread.
    inbox_new: struct { items: []const inbox.Item, unread: u32 },
    /// Whether the last inbox poll worked; `message` says what to do when it didn't.
    inbox_status: struct { ok: bool, message: []const u8 },
    /// Show this screen (a notification or the tray asked for it).
    navigate: struct { to: []const u8 },
    /// While `updater_install` downloads (updates.zig).
    @"updater://progress": struct { downloaded: u64, total: ?u64 },
};
const events = oriel.App.events(Events);

// ------------------------------------------------------------------- state

const State = struct {
    io: std.Io,
    transport: transport_mod.StdTransport,
    session: session_mod.Session,
    api: api_mod.Api,
    backend: storage.StdBackend,
    manager: transfers.Manager,
    device_name: []u8,
    data_path: []const u8,

    /// Downloads to open in another app when they finish: transfer id ->
    /// the folder made for it and the file's type.
    opening_mutex: std.Io.Mutex = .init,
    opening: std.AutoHashMapUnmanaged(u32, Opening) = .empty,

    notes_mutex: std.Io.Mutex = .init,
    tracker: inbox.Tracker = .{},
    last_poll_ok: bool = true,
    poll_now: std.atomic.Value(bool) = .init(true),
    stop: std.atomic.Value(bool) = .init(false),
};

const Opening = struct { dir: []u8, mime: []u8 };

var state: ?*State = null;
var startup_problem: ?[]const u8 = null;
var main_io: std.Io = undefined;
var main_device_name: []const u8 = "cutroom desktop";

fn ready() error{CommandFailed}!*State {
    return state orelse if (startup_problem) |p|
        oriel.ipc.fail("cutroom couldn't start: {s}", .{p})
    else
        oriel.ipc.fail("cutroom is still starting. Try again in a moment.", .{});
}

fn authView(a: std.mem.Allocator, s: *State) std.mem.Allocator.Error!AuthView {
    const snap = try s.session.snapshot(a);
    return .{
        .state = snap.state,
        .user = if (snap.user) |u| .{ .name = u.name, .email = u.email, .pictureUrl = u.picture_url } else null,
        .message = snap.message,
    };
}

/// The session changed: tell the page, and start polling right away when signed in.
fn onAuthChange(ctx: ?*anyopaque, change: session_mod.Change) void {
    const s: *State = @ptrCast(@alignCast(ctx.?));
    var arena: std.heap.ArenaAllocator = .init(gpa);
    defer arena.deinit();
    if (authView(arena.allocator(), s)) |view| events.emit(.auth, view) else |_| {}
    if (change == .signed_in) {
        s.poll_now.store(true, .release);
    } else {
        s.manager.cancelAll();
        s.notes_mutex.lockUncancelable(s.io);
        s.tracker = .{};
        s.notes_mutex.unlock(s.io);
        oriel.App.runOnMain(@as(u32, 0), applyTray);
    }
}

fn emitTransfer(_: ?*anyopaque, view: *const transfers.View) void {
    events.emit(.transfer, view.*);
    const finished = std.mem.eql(u8, view.status, "done") or std.mem.eql(u8, view.status, "failed") or std.mem.eql(u8, view.status, "cancelled");
    if (finished) if (state) |s| finishOpening(s, view.id, std.mem.eql(u8, view.status, "done"));
}

/// A download made to open a file finished: open what it saved.
fn finishOpening(s: *State, id: u32, done: bool) void {
    s.opening_mutex.lockUncancelable(s.io);
    const entry = s.opening.fetchRemove(id);
    s.opening_mutex.unlock(s.io);
    const o = (entry orelse return).value;
    defer gpa.free(o.mime);
    defer gpa.free(o.dir);
    if (!done) return;
    const path = onlyFileIn(s.io, o.dir) catch |err| {
        log.warn("the copy to open isn't there: {s}", .{@errorName(err)});
        return;
    };
    const mime = gpa.dupeZ(u8, o.mime) catch {
        gpa.free(path);
        return;
    };
    oriel.App.runOnMain(OpenTask{ .path = path, .mime = mime }, openOnMain);
}

const OpenTask = struct { path: [:0]u8, mime: [:0]u8 };

fn openOnMain(t: OpenTask) void {
    defer gpa.free(t.path);
    defer gpa.free(t.mime);
    oriel.App.openPath(t.path, t.mime);
}

/// The file a single download wrote into its own new folder.
fn onlyFileIn(io: std.Io, dir_path: []const u8) ![:0]u8 {
    var dir = try std.Io.Dir.cwd().openDir(io, dir_path, .{ .iterate = true });
    defer dir.close(io);
    var it = dir.iterate();
    while (try it.next(io)) |entry| {
        if (entry.kind != .file) continue;
        return std.fs.path.joinZ(gpa, &.{ dir_path, entry.name });
    }
    return error.FileNotFound;
}

/// Copies opened in another app live under `<data>/open`; ones older than a
/// week are removed at start-up.
const open_dir_name = "open";
const open_keep_ns: i96 = 7 * std.time.ns_per_day;

fn pruneOpenCopies(io: std.Io, data_path: []const u8) void {
    const root_path = std.fs.path.join(gpa, &.{ data_path, open_dir_name }) catch return;
    defer gpa.free(root_path);
    var root = std.Io.Dir.cwd().openDir(io, root_path, .{ .iterate = true }) catch return;
    defer root.close(io);
    const now = std.Io.Clock.real.now(io).nanoseconds;
    var it = root.iterate();
    while (it.next(io) catch null) |entry| {
        if (entry.kind != .directory) continue;
        const st = root.statFile(io, entry.name, .{}) catch continue;
        if (now - st.mtime.nanoseconds < open_keep_ns) continue;
        root.deleteTree(io, entry.name) catch |err| log.warn("couldn't remove an old copy: {s}", .{@errorName(err)});
    }
}

fn spawnRunner(m: *transfers.Manager) bool {
    oriel.App.spawn(runTransfers, .{m}) catch |err| {
        log.warn("couldn't start a transfer worker: {s}", .{@errorName(err)});
        return false;
    };
    return true;
}

fn runTransfers(m: *transfers.Manager) void {
    m.runnerLoop();
}

// ---------------------------------------------------------------- commands

/// A command's text for the page, built from one of our own messages.
fn fail(comptime fmt: []const u8, args: anytype) error{CommandFailed} {
    return oriel.ipc.fail(fmt, args);
}

const LinkView = struct { userCode: []const u8, verificationUrl: []const u8, expiresIn: u32, interval: u32 };
const PollView = struct {
    /// "pending", "approved", "denied", "expired", "invalid", "error" or "storage_error".
    status: []const u8,
    message: ?[]const u8 = null,
    user: ?struct { name: []const u8, email: []const u8, pictureUrl: ?[]const u8 } = null,
};

pub const Commands = struct {
    /// Everything that waits on the network, a dialog or the disk runs on the
    /// worker pool; the rest only reads memory.
    pub const async_commands = .{
        "signin_start", "signin_poll", "signout",    "convex_call",  "inbox_refresh",
        "pick_folder",  "pick_file",   "pick_video", "upload_video", "transfer_clear",
        "update_info",
    } ++ updates.Updater.async_commands;

    // ------------------------------------------------------------- updates

    /// `invoke("update_info")`: how this copy updates (updates.zig).
    pub fn update_info(a: std.mem.Allocator, io: std.Io) updates.Info {
        return updates.info(a, io);
    }
    /// `invoke("updater_check")`: { available, version }.
    pub const updater_check = updates.Updater.updater_check;
    /// `invoke("updater_install")`: downloads and swaps in the update.
    pub const updater_install = updates.Updater.updater_install;
    /// `invoke("updater_restart")`: restarts as the new version.
    pub const updater_restart = updates.Updater.updater_restart;

    /// What the page needs to know about this build.
    pub fn app_info(a: std.mem.Allocator) !struct {
        version: []const u8,
        baseUrl: []const u8,
        os: []const u8,
        arch: []const u8,
        deviceName: []const u8,
        keepInTray: bool,
        trayAvailable: bool,
        dataDir: []const u8,
        pathSeparator: []const u8,
        commit: []const u8,
        orielVersion: []const u8,
        zigVersion: []const u8,
        buildMode: []const u8,
        appFile: []const u8,
        appFileBytes: u64,
    } {
        var exe_buf: [std.fs.max_path_bytes]u8 = undefined;
        const exe_path: []const u8 = if (std.process.executablePath(main_io, &exe_buf)) |n| exe_buf[0..n] else |_| "";
        const exe_bytes: u64 = if (exe_path.len == 0) 0 else if (std.Io.Dir.cwd().statFile(main_io, exe_path, .{})) |st| st.size else |_| 0;
        return .{
            .commit = build_options.commit,
            .orielVersion = build_options.oriel_version,
            .zigVersion = builtin.zig_version_string,
            .buildMode = @tagName(builtin.mode),
            .appFile = try a.dupe(u8, exe_path),
            .appFileBytes = exe_bytes,
            .version = build_options.version,
            .baseUrl = build_options.base_url,
            .os = @tagName(builtin.os.tag),
            .arch = @tagName(builtin.cpu.arch),
            .deviceName = main_device_name,
            .keepInTray = keep_in_tray,
            .trayAvailable = tray_host_available,
            .dataDir = if (state) |s| try a.dupe(u8, s.data_path) else "",
            .pathSeparator = std.fs.path.sep_str,
        };
    }

    // ------------------------------------------------------------- sign in

    pub fn auth_status(a: std.mem.Allocator) !AuthView {
        const s = state orelse return .{
            .state = if (startup_problem != null) "storage_error" else "starting",
            .user = null,
            .message = startup_problem,
        };
        return authView(a, s);
    }

    /// Asks cutroom for a code to show; the device code stays here.
    pub fn signin_start(a: std.mem.Allocator) !LinkView {
        const s = try ready();
        const info = s.session.startLink(a, s.device_name) catch |err| return fail("{s}", .{session_mod.describe(err)});
        return .{ .userCode = info.user_code, .verificationUrl = info.verification_url, .expiresIn = info.expires_in, .interval = info.interval };
    }

    /// One check for approval. Network trouble is a normal answer here ("error"),
    /// because the page just tries again at the next interval.
    pub fn signin_poll(a: std.mem.Allocator) !PollView {
        const s = try ready();
        const result = s.session.pollLink(a) catch |err| return switch (err) {
            error.LinkNotStarted => .{ .status = "invalid", .message = session_mod.describe(err) },
            error.StorageUnavailable => .{ .status = "storage_error", .message = session_mod.describe(err) },
            else => .{ .status = "error", .message = session_mod.describe(err) },
        };
        return switch (result) {
            .pending => .{ .status = "pending" },
            .denied => .{ .status = "denied", .message = "The sign-in was denied on the website. Start again if that was a mistake." },
            .expired => .{ .status = "expired", .message = "That code expired. Get a new one." },
            .invalid => .{ .status = "invalid", .message = "That sign-in isn't valid any more (it may already have been used). Get a new code." },
            .approved => |u| .{
                .status = "approved",
                .user = .{ .name = u.name, .email = u.email, .pictureUrl = u.picture_url },
            },
        };
    }

    pub fn signin_cancel() void {
        if (state) |s| s.session.cancelLink();
    }

    pub fn signout() !struct { revoked: bool, message: []const u8 } {
        const s = try ready();
        const result = s.session.signOut() catch |err| return fail("{s}", .{session_mod.describe(err)});
        return .{
            .revoked = result.revoked_on_server,
            .message = if (result.revoked_on_server)
                "Signed out."
            else
                "Signed out on this computer, but cutroom couldn't be reached to end the session. Remove this device under Settings, Desktop apps on the website.",
        };
    }

    // -------------------------------------------------------- Convex calls

    /// A cutroom function the page may call. Anything not on the list in
    /// `api.zig` is refused, whatever the page asks for.
    pub fn convex_call(a: std.mem.Allocator, args: struct { path: []const u8, args: ?std.json.Value = null }) !std.json.Value {
        const s = try ready();
        const kind = api_mod.pageCallKind(args.path) orelse return fail("The app tried to call something it isn't allowed to ({s}). Update the app.", .{args.path});
        const result = (if (args.args) |v|
            s.api.run(a, kind, args.path, v)
        else
            s.api.run(a, kind, args.path, convex.NoArgs{})) catch |err| return fail("{s}", .{api_mod.describe(err)});
        return switch (result) {
            .ok => |v| v,
            .fail => |msg| fail("{s}", .{msg}),
        };
    }

    // --------------------------------------------------------------- inbox

    /// The open notes from other people, newest first. Showing them also moves
    /// the poller's baseline, so they aren't announced a second time.
    pub fn inbox_refresh(a: std.mem.Allocator) ![]const inbox.Item {
        const s = try ready();
        const result = s.api.run(a, .query, "comments:inbox", .{ .limit = inbox.page_size }) catch |err| return fail("{s}", .{api_mod.describe(err)});
        const value = switch (result) {
            .ok => |v| v,
            .fail => |msg| return fail("{s}", .{msg}),
        };
        const items = inbox.parseItems(a, value) catch |err| return switch (err) {
            error.OutOfMemory => fail("cutroom ran out of memory. Close other programs and try again.", .{}),
            error.MalformedResponse => fail("cutroom sent an inbox this version of the app doesn't understand. Update the app and try again.", .{}),
        };
        s.notes_mutex.lockUncancelable(s.io);
        s.tracker.advance(items);
        s.notes_mutex.unlock(s.io);
        return items;
    }

    /// The person is looking at the inbox: nothing is unread.
    pub fn inbox_mark_read() void {
        const s = state orelse return;
        s.notes_mutex.lockUncancelable(s.io);
        s.tracker.markRead();
        s.notes_mutex.unlock(s.io);
        oriel.App.runOnMain(@as(u32, 0), applyTray);
    }

    // ------------------------------------------------------------- pickers

    /// A folder chosen in the system's dialog, or null when cancelled.
    pub fn pick_folder(a: std.mem.Allocator, args: struct { title: []const u8 = "Choose a folder" }) !?[]const u8 {
        const folder = (oriel.dialog.openFolder(a, .{ .title = args.title }) catch return fail("The folder dialog couldn't open. Try again.", .{})) orelse return null;
        return folder.id;
    }

    pub fn pick_file(a: std.mem.Allocator, args: struct { title: []const u8 = "Choose a file" }) !?[]const u8 {
        return oriel.dialog.openFile(a, .{ .title = args.title }) catch return fail("The file dialog couldn't open. Try again.", .{});
    }

    pub fn pick_video(a: std.mem.Allocator) !?[]const u8 {
        return oriel.dialog.openFile(a, .{
            .title = "Choose a cut to upload",
            .filter = .{ .name = "Video", .extensions = &.{ "mp4", "m4v", "mov", "webm", "mkv" } },
        }) catch return fail("The file dialog couldn't open. Try again.", .{});
    }

    // ----------------------------------------------------------- transfers

    pub fn upload_paths(args: struct {
        projectId: []const u8,
        folderId: ?[]const u8 = null,
        paths: []const []const u8,
        label: ?[]const u8 = null,
    }) !u32 {
        const s = try ready();
        if (args.paths.len == 0) return fail("Nothing was picked to upload.", .{});
        if (args.paths.len > 1000) return fail("That's too many items at once. Upload them in smaller groups.", .{});
        for (args.paths) |p| {
            if (!std.fs.path.isAbsolute(p)) return fail("The app can only upload files it was given a full path for. Pick them with the buttons, or drop them from your file manager.", .{});
        }
        var label_buf: [160]u8 = undefined;
        const label = args.label orelse if (args.paths.len == 1)
            std.fs.path.basename(args.paths[0])
        else
            std.fmt.bufPrint(&label_buf, "{d} items", .{args.paths.len}) catch "items";
        return s.manager.startUpload(args.projectId, args.folderId, args.paths, label) catch return fail("cutroom ran out of memory. Close other programs and try again.", .{});
    }

    pub fn upload_video(io: std.Io, args: struct { projectId: []const u8, path: []const u8 }) !u32 {
        const s = try ready();
        if (!std.fs.path.isAbsolute(args.path)) return fail("The app can only upload a file it was given a full path for. Pick it with the button.", .{});
        const name = std.fs.path.basename(args.path);
        const content_type = multipart.contentTypeFor(name) orelse
            return fail("cutroom accepts mp4, m4v, mov, webm and mkv videos. \"{s}\" isn't one of those.", .{name});
        const stat = std.Io.Dir.cwd().statFile(io, args.path, .{}) catch return fail("Couldn't read \"{s}\". Check that it still exists and that you can open it.", .{name});
        if (stat.kind != .file) return fail("\"{s}\" isn't a file.", .{name});
        if (stat.size == 0) return fail("\"{s}\" is empty, so there is nothing to upload.", .{name});
        if (multipart.isTooLarge(stat.size)) return fail("\"{s}\" is bigger than 75 GiB, the most cutroom accepts.", .{name});
        return s.manager.startVideo(.{
            .project_id = args.projectId,
            .path = args.path,
            .filename = name,
            .content_type = content_type,
            .size = stat.size,
        }) catch return fail("cutroom ran out of memory. Close other programs and try again.", .{});
    }

    pub fn download_folder(args: struct { projectId: []const u8, folderId: ?[]const u8 = null, name: []const u8, dest: []const u8 }) !u32 {
        const s = try ready();
        if (!std.fs.path.isAbsolute(args.dest)) return fail("Pick a folder to download into.", .{});
        return s.manager.startDownload(args.projectId, args.folderId, args.name, args.dest) catch return fail("cutroom ran out of memory. Close other programs and try again.", .{});
    }

    pub fn download_file(args: struct { projectId: []const u8, assetId: []const u8, filename: []const u8, size: u64, dest: []const u8 }) !u32 {
        const s = try ready();
        if (!std.fs.path.isAbsolute(args.dest)) return fail("Pick a folder to download into.", .{});
        return s.manager.startDownloadFile(args.projectId, args.assetId, args.filename, args.size, args.dest) catch return fail("cutroom ran out of memory. Close other programs and try again.", .{});
    }

    pub fn transfer_list(a: std.mem.Allocator) ![]transfers.View {
        const s = state orelse return &.{};
        return s.manager.snapshot(a);
    }

    pub fn transfer_cancel(args: struct { id: u32 }) !void {
        const s = try ready();
        s.manager.cancel(args.id) catch return fail("That transfer is no longer listed.", .{});
    }

    pub fn transfer_retry(args: struct { id: u32 }) !void {
        const s = try ready();
        s.manager.retry(args.id) catch |err| return switch (err) {
            error.NoSuchTransfer => fail("That transfer is no longer listed.", .{}),
            error.NotRetryable => fail("That transfer can't be retried right now.", .{}),
            error.OutOfMemory => fail("cutroom ran out of memory. Close other programs and try again.", .{}),
        };
    }

    /// Forget finished transfers (and abandon an unfinished cut on the server).
    pub fn transfer_clear() void {
        if (state) |s| s.manager.clearFinished();
    }

    /// Show a finished download in the file manager.
    pub fn transfer_reveal(a: std.mem.Allocator, args: struct { id: u32 }) !void {
        const s = try ready();
        const dest = (s.manager.destinationOf(a, args.id) catch return fail("cutroom ran out of memory. Close other programs and try again.", .{})) orelse
            return fail("That download's folder isn't known.", .{});
        const z = try a.dupeZ(u8, dest);
        oriel.App.openPath(z, "inode/directory");
    }

    // ------------------------------------------------------------ previews

    /// A picture (as a `data:` URI) or the start of a text file, for the
    /// page to draw. Other kinds say why they aren't drawn.
    pub fn asset_preview(a: std.mem.Allocator, args: struct { assetId: []const u8 }) !preview.Preview {
        const s = try ready();
        const result = preview.fetch(&s.api, a, args.assetId) catch |err| return fail("{s}", .{api_mod.describe(err)});
        return switch (result) {
            .ok => |p| p,
            .fail => |msg| fail("{s}", .{msg}),
        };
    }

    /// Open a project's file in the computer's app for it. On Linux a video
    /// or sound file streams from its link (VLC, mpv and the like play it
    /// as it arrives); otherwise a copy is downloaded under Transfers and
    /// opened when it finishes. Changes to that copy aren't uploaded.
    pub fn open_asset(a: std.mem.Allocator, args: struct { projectId: []const u8, assetId: []const u8, filename: []const u8, size: u64 }) !struct { mode: []const u8, id: ?u32 } {
        const s = try ready();
        const found = switch (preview.link(&s.api, a, args.assetId) catch |err| return fail("{s}", .{api_mod.describe(err)})) {
            .ok => |l| l,
            .fail => |msg| return fail("{s}", .{msg}),
        };
        if (builtin.os.tag == .linux and preview.streamable(found.kind)) {
            oriel.App.openExternalAs(try a.dupeZ(u8, found.url), try a.dupeZ(u8, found.contentType));
            return .{ .mode = "stream", .id = null };
        }

        const stamp = std.Io.Clock.real.now(main_io).toMilliseconds();
        const leaf = try std.fmt.allocPrint(a, "{s}-{d}", .{ args.assetId, stamp });
        const dir = try std.fs.path.join(gpa, &.{ s.data_path, open_dir_name, leaf });
        errdefer gpa.free(dir);
        std.Io.Dir.cwd().createDirPath(main_io, dir) catch return fail("The app couldn't make a folder for the copy in {s}. Check that its data folder can be written.", .{s.data_path});
        const mime = try gpa.dupe(u8, found.contentType);
        errdefer gpa.free(mime);

        // Registered once the job exists. The lock isn't held while it starts:
        // a job that fails at once reports from this thread, and its report
        // takes the same lock. A download can't finish before this runs (it
        // first asks cutroom for a link), so nothing is missed.
        const id = s.manager.startDownloadFile(args.projectId, args.assetId, args.filename, args.size, dir) catch
            return fail("cutroom ran out of memory. Close other programs and try again.", .{});
        s.opening_mutex.lockUncancelable(s.io);
        defer s.opening_mutex.unlock(s.io);
        s.opening.put(gpa, id, .{ .dir = dir, .mime = mime }) catch
            return fail("cutroom ran out of memory. Close other programs and try again.", .{});
        return .{ .mode = "download", .id = id };
    }

    /// Play a review video's original in the computer's video app, streamed
    /// from its link. Linux only: elsewhere there's no default app that
    /// takes a link, and the page doesn't offer it.
    pub fn open_video(a: std.mem.Allocator, args: struct { videoId: []const u8 }) !void {
        if (builtin.os.tag != .linux) return fail("Opening a review video in another app isn't available on this system yet.", .{});
        const s = try ready();
        const result = s.api.run(a, .action, "videoActions:getOriginalPlaybackUrl", .{ .videoId = args.videoId }) catch |err| return fail("{s}", .{api_mod.describe(err)});
        const value = switch (result) {
            .ok => |v| v,
            .fail => |msg| return fail("{s}", .{msg}),
        };
        const url = if (value == .object) value.object.get("url") else null;
        const ct = if (value == .object) value.object.get("contentType") else null;
        if (url == null or url.? != .string) return fail("{s}", .{api_mod.describe(error.MalformedResponse)});
        const mime: []const u8 = if (ct != null and ct.? == .string) ct.?.string else "video/mp4";
        oriel.App.openExternalAs(try a.dupeZ(u8, url.?.string), try a.dupeZ(u8, mime));
    }

    // ------------------------------------------------------------- browser

    /// Open a page of cutroom in the browser. Nothing else is opened.
    pub fn open_in_browser(a: std.mem.Allocator, args: struct { url: []const u8 }) !void {
        if (!session_mod.isOpenableUrl(args.url, build_options.base_url)) {
            return fail("The app only opens pages on {s}.", .{build_options.base_url});
        }
        const z = try a.dupeZ(u8, args.url);
        oriel.App.openExternal(z);
    }
};

// -------------------------------------------------------------------- tray

const keep_in_tray = build_options.keep_in_tray and oriel.tray.available;

var tray_host_available = false;
var tray_watch: if (oriel.tray.available) ?*oriel.tray.HostWatch else void = if (oriel.tray.available) null else {};

fn updateTrayHost(available: bool) void {
    tray_host_available = available;
    if (oriel.App.getWindow("main")) |window| {
        const was_hiding = window.hideOnClose();
        window.setHideOnClose(keep_in_tray and available);
        if (was_hiding and !available) window.show();
    }
}

fn stopTrayWatch() void {
    if (comptime !oriel.tray.available) return;
    if (tray_watch) |watch| {
        tray_watch = null;
        watch.deinit();
    }
}

var tray: if (oriel.tray.available) ?*oriel.tray.Tray else void = if (oriel.tray.available) null else {};

fn showMain() void {
    if (oriel.App.getWindow("main")) |w| {
        w.show();
        w.focus();
    }
}

fn onTrayMenu(id: []const u8, _: ?bool) void {
    if (std.mem.eql(u8, id, "open")) return showMain();
    if (std.mem.eql(u8, id, "quit")) {
        if (state) |s| s.stop.store(true, .release);
        stopTrayWatch();
        if (comptime oriel.tray.available) {
            if (tray) |t| {
                tray = null;
                t.deinit();
            }
        }
        oriel.App.quit(0);
    }
}

fn onTrayActivate() void {
    if (oriel.App.getWindow("main")) |w| w.toggle();
}

/// Main thread: the tray's tooltip and first menu item carry the unread count.
fn applyTray(_: u32) void {
    if (comptime !oriel.tray.available) return;
    const t = tray orelse return;
    const s = state orelse return;
    s.notes_mutex.lockUncancelable(s.io);
    const unread = s.tracker.unread;
    s.notes_mutex.unlock(s.io);

    var tip: [96]u8 = undefined;
    var label: [64]u8 = undefined;
    const tip_text = if (unread == 0) "cutroom" else std.fmt.bufPrint(&tip, "cutroom: {d} new {s}", .{ unread, if (unread == 1) "note" else "notes" }) catch "cutroom";
    const label_text = if (unread == 0) "Open cutroom" else std.fmt.bufPrint(&label, "Open cutroom ({d} new)", .{unread}) catch "Open cutroom";
    t.setTooltip(tip_text) catch {};
    t.setTitle(tip_text) catch {};
    t.setMenu(&.{
        .{ .item = .{ .id = "open", .label = label_text } },
        .separator,
        .{ .item = .{ .id = "quit", .label = "Quit" } },
    }) catch {};
}

fn createTray() void {
    if (comptime !oriel.tray.available) return;
    tray = oriel.tray.Tray.create(gpa, .{
        .id = app.build.id,
        .title = "cutroom",
        .tooltip = "cutroom",
        .icon = .{ .png = @embedFile("tray.png") },
        .menu = &.{
            .{ .item = .{ .id = "open", .label = "Open cutroom" } },
            .separator,
            .{ .item = .{ .id = "quit", .label = "Quit" } },
        },
        .on_menu = onTrayMenu,
        .on_activate = onTrayActivate,
    }) catch |err| {
        log.warn("no tray icon: {s}", .{@errorName(err)});
        return;
    };
    tray_watch = oriel.tray.HostWatch.create(gpa, updateTrayHost) catch |err| {
        log.warn("cannot check the tray host: {s}", .{@errorName(err)});
        return;
    };
    updateTrayHost(tray_watch.?.available());
}

// ------------------------------------------------------------ notifications

fn onNotificationAction(_: []const u8, _: ?[]const u8) void {
    showMain();
    events.emit(.navigate, .{ .to = "inbox" });
}

// ------------------------------------------------------------------ poller

/// Polls the inbox once a minute while signed in. It runs on a thread of its
/// own (not the transfer pool), so a long upload can never delay a notification.
fn pollerMain(s: *State) void {
    const interval_ms: u64 = inbox.poll_interval_seconds * 1000;
    const tick_ms: u64 = 500;
    var waited: u64 = 0;
    while (!s.stop.load(.acquire)) {
        s.io.sleep(.fromMilliseconds(@intCast(tick_ms)), .awake) catch return;
        waited += tick_ms;
        const asked = s.poll_now.swap(false, .acq_rel);
        if (!asked and waited < interval_ms) continue;
        waited = 0;
        if (!s.session.isSignedIn()) continue;
        pollOnce(s);
    }
}

fn setPollStatus(s: *State, ok: bool, message: []const u8) void {
    s.notes_mutex.lockUncancelable(s.io);
    const changed = s.last_poll_ok != ok;
    s.last_poll_ok = ok;
    s.notes_mutex.unlock(s.io);
    if (changed or !ok) events.emit(.inbox_status, .{ .ok = ok, .message = message });
}

fn pollOnce(s: *State) void {
    var arena: std.heap.ArenaAllocator = .init(gpa);
    defer arena.deinit();
    const a = arena.allocator();

    s.notes_mutex.lockUncancelable(s.io);
    const since = s.tracker.since();
    s.notes_mutex.unlock(s.io);

    const result = (if (since) |t|
        s.api.run(a, .query, "comments:inbox", .{ .limit = inbox.page_size, .since = t })
    else
        s.api.run(a, .query, "comments:inbox", .{ .limit = inbox.page_size })) catch |err| {
        var buf: [160]u8 = undefined;
        const text = std.fmt.bufPrint(&buf, "{s} Retrying in {d} s.", .{ api_mod.describe(err), inbox.poll_interval_seconds }) catch api_mod.describe(err);
        return setPollStatus(s, false, text);
    };
    const value = switch (result) {
        .ok => |v| v,
        .fail => |msg| {
            var buf: [240]u8 = undefined;
            const text = std.fmt.bufPrint(&buf, "{s} Retrying in {d} s.", .{ msg, inbox.poll_interval_seconds }) catch msg;
            return setPollStatus(s, false, text);
        },
    };
    const items = inbox.parseItems(a, value) catch {
        return setPollStatus(s, false, "cutroom sent an inbox this version of the app doesn't understand. Update the app.");
    };
    setPollStatus(s, true, "");

    s.notes_mutex.lockUncancelable(s.io);
    const seen = s.tracker.observe(items);
    const unread = s.tracker.unread;
    s.notes_mutex.unlock(s.io);
    if (seen.baseline or seen.new_count == 0) return;

    const fresh = items[0..seen.new_count];
    events.emit(.inbox_new, .{ .items = fresh, .unread = unread });
    oriel.App.runOnMain(@as(u32, unread), applyTray);

    // One grouped notification per poll, never one per note.
    const notice = inbox.composeNotice(gpa, fresh) catch return;
    defer gpa.free(notice.title);
    defer gpa.free(notice.body);
    oriel.notification.notify(.{
        .id = "cutroom-inbox",
        .title = notice.title,
        .body = notice.body,
        .actions = &.{.{ .id = "open", .label = "Open inbox" }},
    }) catch |err| log.warn("couldn't show a notification: {s}", .{@errorName(err)});
}

// ------------------------------------------------------------------- setup

/// Transfers share Oriel's worker pool (one thread per CPU, 2 to 16) with the
/// page's own calls; leave at least one thread for them.
fn transferWorkers() usize {
    const cpus = std.Thread.getCpuCount() catch 2;
    const pool = std.math.clamp(cpus, 2, 16);
    return std.math.clamp(pool - 1, 1, 4);
}

fn startUp() !void {
    const io = main_io;
    const data_path = try oriel.paths.appData(gpa, .{ .name = app.build.id });
    errdefer gpa.free(data_path);
    const dir = try std.Io.Dir.cwd().openDir(io, data_path, .{});
    errdefer dir.close(io);

    const s = try gpa.create(State);
    errdefer gpa.destroy(s);
    s.* = .{
        .io = io,
        .transport = .init(gpa, io),
        .session = undefined,
        .api = undefined,
        .backend = undefined,
        .manager = undefined,
        .device_name = try gpa.dupe(u8, main_device_name),
        .data_path = data_path,
    };
    s.session = try session_mod.Session.init(gpa, io, s.transport.transport(), build_options.base_url, dir);
    try s.session.load();
    s.session.listener = .{ .ctx = s, .onChange = onAuthChange };
    s.api = .{ .gpa = gpa, .session = &s.session, .transport = s.transport.transport() };
    s.backend = .{ .client = &s.transport.client };
    s.manager = transfers.Manager.init(gpa, io, &s.api, s.backend.backend(), .{ .onUpdate = emitTransfer }, spawnRunner, transferWorkers());
    s.manager.allow_http_storage = std.ascii.startsWithIgnoreCase(build_options.base_url, "http://");
    state = s;
    pruneOpenCopies(io, data_path);

    const poller = try std.Thread.spawn(.{}, pollerMain, .{s});
    poller.detach();
}

fn setup() !void {
    startUp() catch |err| {
        startup_problem = switch (err) {
            error.OutOfMemory => "it ran out of memory",
            else => "the app's data folder couldn't be opened. Check its permissions and restart",
        };
        log.err("start-up failed: {s}", .{@errorName(err)});
        return;
    };
    if (comptime oriel.tray.available) createTray();
    if (comptime oriel.notification.available) oriel.notification.onAction(onNotificationAction);
}

/// "sergio-laptop (Linux)": what the website's Desktop apps list shows.
fn deviceNameFor(buf: []u8, environ: *const std.process.Environ.Map) []const u8 {
    var host_buf: [256]u8 = undefined;
    const host: []const u8 = switch (builtin.os.tag) {
        .windows => environ.get("COMPUTERNAME") orelse "",
        else => std.posix.gethostname(host_buf[0..std.posix.HOST_NAME_MAX]) catch "",
    };
    const os_name = switch (builtin.os.tag) {
        .linux => "Linux",
        .windows => "Windows",
        .macos => "macOS",
        else => @tagName(builtin.os.tag),
    };
    if (host.len == 0 or !std.unicode.utf8ValidateSlice(host)) {
        return std.fmt.bufPrint(buf, "cutroom desktop ({s})", .{os_name}) catch "cutroom desktop";
    }
    return std.fmt.bufPrint(buf, "{s} ({s})", .{ host[0..@min(host.len, 60)], os_name }) catch "cutroom desktop";
}

var device_name_buf: [128]u8 = undefined;

pub fn main(init: std.process.Init) !u8 {
    main_io = init.io;
    main_device_name = deviceNameFor(&device_name_buf, init.environ_map);
    defer stopTrayWatch();
    return oriel.main(init, .{ .commands = Commands, .events = Events }, .{
        .app = app.build,
        .window = .{
            .title = "cutroom",
            .width = 1180,
            .height = 760,
            .min_width = 880,
            .min_height = 560,
        },
        .security = .{
            // The page is the app's own embedded code and talks to nothing:
            // every network call is Zig's. No remote origins, and the browser
            // is reached only through `open_in_browser`.
            .local_commands = &.{
                "app_info",
                "auth_status",
                "signin_start",
                "signin_poll",
                "signin_cancel",
                "signout",
                "convex_call",
                "inbox_refresh",
                "inbox_mark_read",
                "pick_folder",
                "pick_file",
                "pick_video",
                "upload_paths",
                "upload_video",
                "download_folder",
                "download_file",
                "transfer_list",
                "transfer_cancel",
                "transfer_retry",
                "transfer_clear",
                "transfer_reveal",
                "open_in_browser",
                "asset_preview",
                "open_asset",
                "open_video",
                "update_info",
                "updater_check",
                "updater_install",
                "updater_restart",
            },
            .external_links = .deny,
            .open_external_schemes = &.{"https"},
        },
        .setup = setup,
    });
}
