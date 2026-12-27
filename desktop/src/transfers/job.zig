//! One transfer: what the page is shown for it, what it still has to do, and
//! the few helpers its steps share. The queue and the job's lifetime are the
//! `Manager`'s (`transfers.zig`).
//!
//! Several runners, the page's calls and the sink use a job at once. Each field
//! has one way of being shared:
//! - what the page is shown (`status`, `message`, `errors`, the totals, the
//!   slots' names) and the arena: under the manager's lock;
//! - counters, flags and each file's state: atomics;
//! - the maps the runners fill (folders, URLs, ETags): the lock next to them,
//!   never held during a request. A `Turn` keeps runners from making the same
//!   request twice;
//! - the rest of a spec: written by a step that runs alone (prepare, finish, the
//!   last part), before it queues the next tasks or the job ends.

const std = @import("std");
const api_mod = @import("../api.zig");
const storage = @import("../storage.zig");
const safepath = @import("../safepath.zig");
const localfiles = @import("../localfiles.zig");
const Manager = @import("../transfers.zig").Manager;

const Allocator = std.mem.Allocator;

pub const Kind = enum { upload, download, video };
pub const Status = enum { queued, running, done, failed, cancelled };

pub const max_active = 4;
pub const max_errors = 20;
/// Attempts per drive file before it is reported as failed (and can be retried).
pub const file_attempts = 3;

pub const oom_text = "cutroom ran out of memory. Close other programs and try again.";
pub const unexpected_text = "cutroom sent a reply this version of the app doesn't understand. Update the app and try again.";

/// What the page is shown for one job.
pub const View = struct {
    id: u32,
    kind: []const u8,
    label: []const u8,
    status: []const u8,
    loaded: u64,
    total: u64,
    filesDone: u32,
    filesTotal: u32,
    filesFailed: u32,
    /// A summary, or the reason it stopped.
    message: ?[]const u8,
    /// What went wrong, file by file (the first few).
    errors: []const []const u8,
    /// The files moving right now.
    active: []const ActiveView,
    canRetry: bool,
    /// Where a download went.
    destination: ?[]const u8,
};

pub const ActiveView = struct { name: []const u8, loaded: u64, total: u64 };

const Slot = struct {
    used: bool = false,
    name: [96]u8 = undefined,
    name_len: u8 = 0,
    total: u64 = 0,
    loaded: std.atomic.Value(i64) = .init(0),
};

pub const FileState = enum(u8) { pending, done, failed };
/// Written by the runner that has the file, read by the others.
pub const SharedFileState = std.atomic.Value(FileState);

/// One runner makes a request that others can use the answer of. They wait for
/// it to end, look again for what they need, and take a turn if it isn't there.
/// `taken` belongs to the lock that guards the answers.
pub const Turn = struct {
    taken: bool = false,
    ended: std.Io.Condition = .init,

    pub fn end(t: *Turn, io: std.Io, mutex: *std.Io.Mutex) void {
        mutex.lockUncancelable(io);
        t.taken = false;
        mutex.unlock(io);
        t.ended.broadcast(io);
    }
};

pub const UploadSpec = struct {
    project_id: []const u8,
    folder_id: ?[]const u8,
    picked: []const []const u8,
    scan: ?localfiles.Scan = null,
    state: []SharedFileState = &.{},
    folders: std.StringHashMapUnmanaged(?[]const u8) = .empty,
    /// Guards `folders` and `creating`.
    folders_mutex: std.Io.Mutex = .init,
    /// One folder is created at a time, so each is asked for once.
    creating: Turn = .{},
};

pub const UrlEntry = struct { url: []const u8, at_ms: i64 };

pub const SingleFile = struct { asset_id: []const u8, filename: []const u8, size: u64 };

pub const DownloadSpec = struct {
    project_id: []const u8,
    folder_id: ?[]const u8,
    dest: []const u8,
    /// One file straight into `dest`, instead of a folder in a new folder.
    single: ?SingleFile = null,
    plan: ?safepath.Plan = null,
    root_dir: ?std.Io.Dir = null,
    state: []SharedFileState = &.{},
    urls: []?UrlEntry = &.{},
    /// Guards the entries of `urls`, and `signing`.
    urls_mutex: std.Io.Mutex = .init,
    /// One call signs the next hundred files.
    signing: Turn = .{},
};

/// How far a cut got, so a retry repeats only what is left. From `uploaded` on
/// storage has all of it, and it is never abandoned on the server.
pub const VideoStage = enum { none, uploading, uploaded, processing, done };

pub const VideoSpec = struct {
    project_id: []const u8,
    path: []const u8,
    filename: []const u8,
    content_type: []const u8,
    size: u64,
    video_id: ?[]const u8 = null,
    /// The upload this job is sending (`key` of `initiateVideoUpload`), named in
    /// every later call so a newer upload of the same video isn't touched. Null
    /// until the server has named one. In the job's arena.
    key: ?[]const u8 = null,
    stage: VideoStage = .none,
    multipart: bool = false,
    part_bytes: u64 = 0,
    part_count: u32 = 0,
    file: ?std.Io.File = null,
    /// Parts still to send, in order (multipart). Owned by the manager's allocator.
    pending: []const u32 = &.{},
    parts_left: std.atomic.Value(u32) = .init(0),
    failed: std.atomic.Value(bool) = .init(false),
    urls: std.AutoHashMapUnmanaged(u32, []const u8) = .empty,
    etags: std.AutoHashMapUnmanaged(u32, []const u8) = .empty,
    /// Guards `urls`, `etags` and `signing`.
    parts_mutex: std.Io.Mutex = .init,
    /// One call signs the next parts.
    signing: Turn = .{},
    single_url: ?[]const u8 = null,
};

pub const Spec = union(Kind) {
    upload: UploadSpec,
    download: DownloadSpec,
    video: VideoSpec,
};

pub const Job = struct {
    mgr: *Manager,
    /// Makes the job's calls, only as the account that started it. Never changes.
    api: api_mod.Api,
    id: u32,
    kind: Kind,
    /// Everything the job owns lives here; freed with the job.
    arena: std.heap.ArenaAllocator,
    label: []const u8,
    status: Status = .queued,
    /// Whether a failed job can be started again.
    can_retry: bool = true,
    message: ?[]const u8 = null,
    errors: std.ArrayList([]const u8) = .empty,
    destination: ?[]const u8 = null,
    total_bytes: u64 = 0,
    files_total: u32 = 0,
    loaded: std.atomic.Value(i64) = .init(0),
    files_done: std.atomic.Value(u32) = .init(0),
    files_failed: std.atomic.Value(u32) = .init(0),
    cancel: std.atomic.Value(bool) = .init(false),
    pending: std.atomic.Value(u32) = .init(0),
    fatal: std.atomic.Value(bool) = .init(false),
    last_emit_ms: std.atomic.Value(i64) = .init(0),
    slots: [max_active]Slot = [_]Slot{.{}} ** max_active,
    spec: Spec,
    /// The app to open a finished download with (a MIME type), when that is why it was made.
    open_as: ?[]const u8 = null,
    /// Who still uses the job: the manager's list, each of its tasks (queued or
    /// running) and each call working on it. Changes under the manager's lock;
    /// the job is freed when it reaches zero (`Manager.release`).
    refs: u32,
    /// Whether the job is in the manager's list; the page hears nothing about it
    /// afterwards. Changes under the manager's locks.
    listed: bool = true,

    /// A copy of `bytes` that lives as long as the job. Takes the manager's lock.
    pub fn dupe(job: *Job, bytes: []const u8) Allocator.Error![]const u8 {
        job.mgr.mutex.lockUncancelable(job.mgr.io);
        defer job.mgr.mutex.unlock(job.mgr.io);
        return job.arena.allocator().dupe(u8, bytes);
    }

    /// Records a problem for the page. Never fails: a full list or no memory just drops it.
    pub fn note(job: *Job, comptime fmt: []const u8, args: anytype) void {
        job.mgr.mutex.lockUncancelable(job.mgr.io);
        defer job.mgr.mutex.unlock(job.mgr.io);
        if (job.errors.items.len >= max_errors) return;
        const a = job.arena.allocator();
        const text = std.fmt.allocPrint(a, fmt, args) catch return;
        job.errors.append(a, text) catch {};
    }

    /// What a prepare step learned: the totals and where a download goes. The
    /// page reads these from other threads, so they change under the lock.
    pub fn setPlan(job: *Job, total_bytes: u64, files_total: u32, destination: ?[]const u8) void {
        job.mgr.mutex.lockUncancelable(job.mgr.io);
        defer job.mgr.mutex.unlock(job.mgr.io);
        job.total_bytes = total_bytes;
        job.files_total = files_total;
        if (destination) |d| job.destination = d;
    }

    pub fn setMessage(job: *Job, comptime fmt: []const u8, args: anytype) void {
        job.mgr.mutex.lockUncancelable(job.mgr.io);
        defer job.mgr.mutex.unlock(job.mgr.io);
        job.message = std.fmt.allocPrint(job.arena.allocator(), fmt, args) catch job.message;
    }

    /// Stops the job with a reason; retry starts it again.
    pub fn fail(job: *Job, comptime fmt: []const u8, args: anytype) void {
        job.setMessage(fmt, args);
        job.fatal.store(true, .release);
    }

    /// Stops the job with a reason that trying again can't change.
    pub fn failForGood(job: *Job, reason: []const u8) void {
        job.fail("{s}", .{reason});
        job.mgr.mutex.lockUncancelable(job.mgr.io);
        defer job.mgr.mutex.unlock(job.mgr.io);
        job.can_retry = false;
    }

    pub fn cancelled(job: *const Job) bool {
        return job.cancel.load(.acquire);
    }
};

pub const What = union(enum) {
    prepare,
    /// The nth file (upload, download), or the single PUT of a small video.
    file: u32,
    part: u32,
    finish,
};

pub const Task = struct { job: *Job, what: What };

/// An error whose explanation has already been added to the job.
pub const Reported = error.Reported;

pub fn utf8Prefix(text: []const u8, max: usize) []const u8 {
    if (text.len <= max) return text;
    var n = max;
    while (n > 0 and (text[n] & 0xC0) == 0x80) n -= 1;
    return text[0..n];
}

/// A person-sized sentence for an error we don't have a special case for.
pub fn messageFor(err: anyerror) []const u8 {
    inline for (@typeInfo(storage.Error).error_set.?) |e| {
        if (err == @as(anyerror, @field(storage.Error, e.name))) return storage.describe(@field(storage.Error, e.name));
    }
    inline for (@typeInfo(api_mod.CallError).error_set.?) |e| {
        if (err == @as(anyerror, @field(api_mod.CallError, e.name))) return api_mod.describe(@field(api_mod.CallError, e.name));
    }
    return switch (err) {
        error.FileGone => "The file was moved or deleted. Pick it again.",
        error.BadReply => unexpected_text,
        error.NoDestination => "The download folder is gone. Start the download again.",
        else => "Couldn't create the file here. Check the folder's permissions and free space, then retry.",
    };
}

/// Connects a running task to its job: cancel flag in, progress out.
pub const Watch = struct {
    job: *Job,
    slot: ?usize,

    fn cancelled(ctx: ?*anyopaque) bool {
        const w: *Watch = @ptrCast(@alignCast(ctx.?));
        return w.job.cancelled();
    }
    fn progress(ctx: ?*anyopaque, delta: i64) void {
        const w: *Watch = @ptrCast(@alignCast(ctx.?));
        _ = w.job.loaded.fetchAdd(delta, .monotonic);
        if (w.slot) |i| _ = w.job.slots[i].loaded.fetchAdd(delta, .monotonic);
        w.job.mgr.maybeEmit(w.job);
    }
    pub fn control(w: *Watch) storage.Control {
        return .{ .ctx = w, .cancelledFn = cancelled, .progressFn = progress };
    }
};

/// A reply's string field.
pub fn str(v: std.json.Value, name: []const u8) ?[]const u8 {
    if (v != .object) return null;
    const f = v.object.get(name) orelse return null;
    return if (f == .string) f.string else null;
}

pub fn jsonU64(v: std.json.Value, name: []const u8) ?u64 {
    if (v != .object) return null;
    const f = v.object.get(name) orelse return null;
    return switch (f) {
        .integer => |i| if (i >= 0) @intCast(i) else null,
        .float => |x| if (x >= 0 and x == @floor(x) and x < 9.0e15) @intFromFloat(x) else null,
        else => null,
    };
}

/// Ends a prepare step that failed on an API call.
pub fn apiFail(job: *Job, err: api_mod.CallError) void {
    job.fail("{s}", .{api_mod.describe(err)});
}
