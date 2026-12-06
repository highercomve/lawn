//! Uploads and downloads that outlive a single command.
//!
//! A *job* is one thing the person asked for: upload these files and folders,
//! download this folder, upload this cut. Each job is cut into small *tasks*
//! (prepare, one file, one part, finish) that a few runner loops pull from a
//! shared queue. The runners are jobs on Oriel's worker pool, started with
//! `spawn`; there are never more of them than `max_runners`, so API calls from
//! the page always find a free pool thread.
//!
//! Progress is kept in atomics and pushed to a `Sink` at most every 150 ms per
//! job. Cancel is a flag checked between 64 KiB steps and before every task.
//! Nothing here logs a URL or a token.

const std = @import("std");
const api_mod = @import("api.zig");
const convex = @import("convex.zig");
const storage = @import("storage.zig");
const safepath = @import("safepath.zig");
const localfiles = @import("localfiles.zig");
const multipart = @import("multipart.zig");

const Allocator = std.mem.Allocator;
const log = std.log.scoped(.transfers);

pub const Kind = enum { upload, download, video };
pub const Status = enum { queued, running, done, failed, cancelled };

pub const max_active = 4;
pub const max_errors = 20;
const emit_interval_ms: i64 = 150;
const file_attempts = 3;
/// Signed download URLs last ten minutes; use them for eight.
const url_fresh_ms: i64 = 8 * 60 * 1000;

const oom_text = "cutroom ran out of memory. Close other programs and try again.";
const unexpected_text = "cutroom sent a reply this version of the app doesn't understand. Update the app and try again.";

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

pub const Sink = struct {
    ctx: ?*anyopaque = null,
    onUpdate: *const fn (ctx: ?*anyopaque, view: *const View) void,
};

const Slot = struct {
    used: bool = false,
    name: [96]u8 = undefined,
    name_len: u8 = 0,
    total: u64 = 0,
    loaded: std.atomic.Value(i64) = .init(0),
};

const FileState = enum(u8) { pending, done, failed };

const UploadSpec = struct {
    project_id: []const u8,
    folder_id: ?[]const u8,
    picked: []const []const u8,
    scan: ?localfiles.Scan = null,
    state: []FileState = &.{},
    folders: std.StringHashMapUnmanaged(?[]const u8) = .empty,
    folders_mutex: std.Io.Mutex = .init,
};

const UrlEntry = struct { url: []const u8, at_ms: i64 };

const SingleFile = struct { asset_id: []const u8, filename: []const u8, size: u64 };

const DownloadSpec = struct {
    project_id: []const u8,
    folder_id: ?[]const u8,
    dest: []const u8,
    /// One file straight into `dest`, instead of a folder in a new folder.
    single: ?SingleFile = null,
    plan: ?safepath.Plan = null,
    root_dir: ?std.Io.Dir = null,
    state: []FileState = &.{},
    urls: []?UrlEntry = &.{},
    urls_mutex: std.Io.Mutex = .init,
};

/// How far a cut got, so a retry repeats only what is left.
const VideoStage = enum { none, uploading, uploaded, processing, done };

const VideoSpec = struct {
    project_id: []const u8,
    path: []const u8,
    filename: []const u8,
    content_type: []const u8,
    size: u64,
    video_id: ?[]const u8 = null,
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
    sign_mutex: std.Io.Mutex = .init,
    single_url: ?[]const u8 = null,
};

const Spec = union(Kind) {
    upload: UploadSpec,
    download: DownloadSpec,
    video: VideoSpec,
};

pub const Job = struct {
    mgr: *Manager,
    id: u32,
    kind: Kind,
    /// Everything the job owns lives here; freed with the job.
    arena: std.heap.ArenaAllocator,
    label: []const u8,
    status: Status = .queued,
    /// True once the last event for a finished job has been sent; only then may it be removed.
    finalized: bool = false,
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

    /// A copy of `bytes` that lives as long as the job. Takes the manager's lock.
    fn dupe(job: *Job, bytes: []const u8) Allocator.Error![]const u8 {
        job.mgr.mutex.lockUncancelable(job.mgr.io);
        defer job.mgr.mutex.unlock(job.mgr.io);
        return job.arena.allocator().dupe(u8, bytes);
    }

    /// Records a problem for the page. Never fails: a full list or no memory just drops it.
    fn note(job: *Job, comptime fmt: []const u8, args: anytype) void {
        job.mgr.mutex.lockUncancelable(job.mgr.io);
        defer job.mgr.mutex.unlock(job.mgr.io);
        if (job.errors.items.len >= max_errors) return;
        const a = job.arena.allocator();
        const text = std.fmt.allocPrint(a, fmt, args) catch return;
        job.errors.append(a, text) catch {};
    }

    /// What a prepare step learned: the totals and where a download goes. The
    /// page reads these from other threads, so they change under the lock.
    fn setPlan(job: *Job, total_bytes: u64, files_total: u32, destination: ?[]const u8) void {
        job.mgr.mutex.lockUncancelable(job.mgr.io);
        defer job.mgr.mutex.unlock(job.mgr.io);
        job.total_bytes = total_bytes;
        job.files_total = files_total;
        if (destination) |d| job.destination = d;
    }

    fn setMessage(job: *Job, comptime fmt: []const u8, args: anytype) void {
        job.mgr.mutex.lockUncancelable(job.mgr.io);
        defer job.mgr.mutex.unlock(job.mgr.io);
        job.message = std.fmt.allocPrint(job.arena.allocator(), fmt, args) catch job.message;
    }

    /// Stops the job with a reason; retry starts it again.
    fn fail(job: *Job, comptime fmt: []const u8, args: anytype) void {
        job.setMessage(fmt, args);
        job.fatal.store(true, .release);
    }

    fn cancelled(job: *const Job) bool {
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

const Task = struct { job: *Job, what: What };

/// An error whose explanation has already been added to the job.
const Reported = error.Reported;

fn utf8Prefix(text: []const u8, max: usize) []const u8 {
    if (text.len <= max) return text;
    var n = max;
    while (n > 0 and (text[n] & 0xC0) == 0x80) n -= 1;
    return text[0..n];
}

/// A person-sized sentence for an error we don't have a special case for.
fn messageFor(err: anyerror) []const u8 {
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

pub const Manager = struct {
    gpa: Allocator,
    io: std.Io,
    api: *api_mod.Api,
    store: storage.Backend,
    sink: Sink,
    /// Starts one runner loop on the worker pool. False when it couldn't.
    spawn: *const fn (*Manager) bool,
    max_runners: usize,
    /// Presigned URLs must be https unless the server itself is local http.
    allow_http_storage: bool = false,
    /// Tests turn sleeping between retries off.
    retry_sleep: bool = true,

    mutex: std.Io.Mutex = .init,
    jobs: std.ArrayList(*Job) = .empty,
    queue: std.ArrayList(Task) = .empty,
    queue_head: usize = 0,
    runners: usize = 0,
    next_id: u32 = 1,

    pub fn init(gpa: Allocator, io: std.Io, api: *api_mod.Api, store: storage.Backend, sink: Sink, spawn: *const fn (*Manager) bool, max_runners: usize) Manager {
        return .{ .gpa = gpa, .io = io, .api = api, .store = store, .sink = sink, .spawn = spawn, .max_runners = max_runners };
    }

    /// Frees every job. Only after the runners have stopped (at exit, or in tests).
    pub fn deinit(m: *Manager) void {
        for (m.jobs.items) |job| m.destroyJob(job);
        m.jobs.deinit(m.gpa);
        m.queue.deinit(m.gpa);
    }

    // ------------------------------------------------------------ starting

    /// Publishes a job whose strings already live in `arena`. Takes the arena
    /// on success; on error the caller still owns it.
    fn publish(m: *Manager, arena: std.heap.ArenaAllocator, kind: Kind, label: []const u8, spec: Spec) Allocator.Error!*Job {
        const job = try m.gpa.create(Job);
        errdefer m.gpa.destroy(job);
        try m.jobs.ensureUnusedCapacity(m.gpa, 1);
        job.* = .{ .mgr = m, .id = 0, .kind = kind, .arena = arena, .label = label, .spec = spec };
        m.mutex.lockUncancelable(m.io);
        job.id = m.next_id;
        m.next_id += 1;
        m.jobs.appendAssumeCapacity(job);
        m.mutex.unlock(m.io);
        return job;
    }

    /// Upload files and folders (absolute paths) into a project drive folder.
    pub fn startUpload(m: *Manager, project_id: []const u8, folder_id: ?[]const u8, picked: []const []const u8, label: []const u8) Allocator.Error!u32 {
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        errdefer arena.deinit();
        const a = arena.allocator();
        const paths = try a.alloc([]const u8, picked.len);
        for (picked, 0..) |p, i| paths[i] = try a.dupe(u8, p);
        const spec: UploadSpec = .{
            .project_id = try a.dupe(u8, project_id),
            .folder_id = if (folder_id) |f| try a.dupe(u8, f) else null,
            .picked = paths,
        };
        const job = try m.publish(arena, .upload, try a.dupe(u8, label), .{ .upload = spec });
        return m.begin(job);
    }

    /// Download a drive folder into `dest` (an absolute directory), as a new
    /// folder next to what is already there.
    pub fn startDownload(m: *Manager, project_id: []const u8, folder_id: ?[]const u8, folder_name: []const u8, dest: []const u8) Allocator.Error!u32 {
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        errdefer arena.deinit();
        const a = arena.allocator();
        const spec: DownloadSpec = .{
            .project_id = try a.dupe(u8, project_id),
            .folder_id = if (folder_id) |f| try a.dupe(u8, f) else null,
            .dest = try a.dupe(u8, dest),
        };
        const job = try m.publish(arena, .download, try a.dupe(u8, folder_name), .{ .download = spec });
        return m.begin(job);
    }

    /// Download one file into `dest` (an absolute directory), next to what is there.
    pub fn startDownloadFile(m: *Manager, project_id: []const u8, asset_id: []const u8, filename: []const u8, size: u64, dest: []const u8) Allocator.Error!u32 {
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        errdefer arena.deinit();
        const a = arena.allocator();
        const spec: DownloadSpec = .{
            .project_id = try a.dupe(u8, project_id),
            .folder_id = null,
            .dest = try a.dupe(u8, dest),
            .single = .{ .asset_id = try a.dupe(u8, asset_id), .filename = try a.dupe(u8, filename), .size = size },
        };
        const job = try m.publish(arena, .download, try a.dupe(u8, filename), .{ .download = spec });
        return m.begin(job);
    }

    pub const VideoRequest = struct {
        project_id: []const u8,
        path: []const u8,
        filename: []const u8,
        content_type: []const u8,
        size: u64,
    };

    /// Upload a cut. The caller has checked the file (extension, size).
    pub fn startVideo(m: *Manager, req: VideoRequest) Allocator.Error!u32 {
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        errdefer arena.deinit();
        const a = arena.allocator();
        const spec: VideoSpec = .{
            .project_id = try a.dupe(u8, req.project_id),
            .path = try a.dupe(u8, req.path),
            .filename = try a.dupe(u8, req.filename),
            .content_type = try a.dupe(u8, req.content_type),
            .size = req.size,
        };
        const job = try m.publish(arena, .video, try a.dupe(u8, req.filename), .{ .video = spec });
        job.setPlan(req.size, 0, null);
        return m.begin(job);
    }

    /// The job exists from here on, so nothing below may return an error.
    fn begin(m: *Manager, job: *Job) u32 {
        m.enqueue(job, &.{.prepare}) catch |err| {
            job.fail("{s}", .{messageFor(err)});
            m.mutex.lockUncancelable(m.io);
            job.status = .failed;
            job.finalized = true;
            m.mutex.unlock(m.io);
        };
        m.emitNow(job);
        return job.id;
    }

    // ------------------------------------------------------------- queue

    /// Adds tasks for `job` and makes sure enough runners exist. The job's
    /// pending count rises before the tasks become visible.
    fn enqueue(m: *Manager, job: *Job, tasks: []const What) Allocator.Error!void {
        if (tasks.len == 0) return;
        m.mutex.lockUncancelable(m.io);
        m.queue.ensureUnusedCapacity(m.gpa, tasks.len) catch |err| {
            m.mutex.unlock(m.io);
            return err;
        };
        _ = job.pending.fetchAdd(@intCast(tasks.len), .acq_rel);
        for (tasks) |what| m.queue.appendAssumeCapacity(.{ .job = job, .what = what });
        const waiting = m.queue.items.len - m.queue_head;
        const want = @min(m.max_runners, waiting);
        const to_start = if (want > m.runners) want - m.runners else 0;
        m.runners += to_start;
        m.mutex.unlock(m.io);

        var i: usize = 0;
        while (i < to_start) : (i += 1) {
            if (m.spawn(m)) continue;
            m.mutex.lockUncancelable(m.io);
            m.runners -= 1;
            const none_left = m.runners == 0;
            m.mutex.unlock(m.io);
            log.warn("couldn't start a transfer worker", .{});
            if (none_left) m.failQueued("cutroom's worker pool is busy. Wait a moment and retry.");
            return;
        }
    }

    /// No runner could start: nothing will ever pick these up, so say so.
    fn failQueued(m: *Manager, message: []const u8) void {
        while (true) {
            m.mutex.lockUncancelable(m.io);
            if (m.queue_head >= m.queue.items.len) {
                m.queue.clearRetainingCapacity();
                m.queue_head = 0;
                m.mutex.unlock(m.io);
                return;
            }
            const task = m.queue.items[m.queue_head];
            m.queue_head += 1;
            m.mutex.unlock(m.io);
            task.job.fail("{s}", .{message});
            m.taskDone(task.job);
        }
    }

    /// The loop a pool thread runs. Returns when the queue is empty.
    pub fn runnerLoop(m: *Manager) void {
        while (true) {
            const task = m.nextTask() orelse return;
            m.execute(task);
        }
    }

    fn nextTask(m: *Manager) ?Task {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        if (m.queue_head < m.queue.items.len) {
            const t = m.queue.items[m.queue_head];
            m.queue_head += 1;
            if (m.queue_head == m.queue.items.len) {
                m.queue.clearRetainingCapacity();
                m.queue_head = 0;
            }
            return t;
        }
        m.runners -= 1;
        return null;
    }

    fn execute(m: *Manager, task: Task) void {
        const job = task.job;
        const stop = job.cancelled() or (job.fatal.load(.acquire) and task.what != .finish);
        if (stop) {
            m.taskDone(job);
            return;
        }
        m.setRunning(job);
        switch (job.kind) {
            .upload => switch (task.what) {
                .prepare => m.prepareUpload(job),
                .file => |i| m.uploadFile(job, i),
                else => unreachable,
            },
            .download => switch (task.what) {
                .prepare => m.prepareDownload(job),
                .file => |i| m.downloadFile(job, i),
                else => unreachable,
            },
            .video => switch (task.what) {
                .prepare => m.prepareVideo(job),
                .file => m.sendWholeVideo(job),
                .part => |p| m.sendPart(job, p),
                .finish => m.finishVideo(job),
            },
        }
        m.taskDone(job);
    }

    fn setRunning(m: *Manager, job: *Job) void {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        if (job.status == .queued) job.status = .running;
    }

    fn taskDone(m: *Manager, job: *Job) void {
        if (job.pending.fetchSub(1, .acq_rel) != 1) {
            m.maybeEmit(job);
            return;
        }
        m.finishJob(job);
    }

    fn finishJob(m: *Manager, job: *Job) void {
        // Release what a finished job holds open. A failed download keeps its
        // folder open: retry writes the missing files into it.
        const will_fail = job.files_failed.load(.acquire) > 0 or job.fatal.load(.acquire);
        switch (job.spec) {
            .download => |*d| if (d.root_dir) |dir| {
                if (!will_fail or job.cancelled()) {
                    dir.close(m.io);
                    d.root_dir = null;
                }
            },
            .video => |*v| if (v.file) |f| {
                f.close(m.io);
                v.file = null;
            },
            .upload => {},
        }
        const cancelled = job.cancelled();
        const failed = job.files_failed.load(.acquire) > 0 or job.fatal.load(.acquire);
        if (cancelled and job.kind == .video) m.abortVideo(job);

        if (!cancelled and !failed) {
            m.successMessage(job);
        } else if (!cancelled and job.message == null) {
            job.setMessage("{d} of {d} files didn't make it. Retry to try those again.", .{ job.files_failed.load(.acquire), job.files_total });
        }
        m.mutex.lockUncancelable(m.io);
        job.status = if (cancelled) .cancelled else if (failed) .failed else .done;
        m.mutex.unlock(m.io);
        m.emitNow(job);
        m.mutex.lockUncancelable(m.io);
        job.finalized = true;
        m.mutex.unlock(m.io);
    }

    fn successMessage(m: *Manager, job: *Job) void {
        _ = m;
        if (job.message != null) return;
        var buf: [32]u8 = undefined;
        const size = multipart.formatBytes(&buf, job.total_bytes);
        switch (job.kind) {
            .upload => job.setMessage("Uploaded {d} {s} ({s}).", .{ job.files_total, if (job.files_total == 1) "file" else "files", size }),
            .download => job.setMessage("Downloaded {d} {s} ({s}).", .{ job.files_total, if (job.files_total == 1) "file" else "files", size }),
            .video => {},
        }
    }

    // ----------------------------------------------------------- progress

    fn acquireSlot(m: *Manager, job: *Job, name: []const u8, total: u64) ?usize {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        for (&job.slots, 0..) |*s, i| {
            if (s.used) continue;
            s.used = true;
            const shown = utf8Prefix(name, s.name.len);
            @memcpy(s.name[0..shown.len], shown);
            s.name_len = @intCast(shown.len);
            s.total = total;
            s.loaded.store(0, .release);
            return i;
        }
        return null;
    }

    fn releaseSlot(m: *Manager, job: *Job, slot: ?usize) void {
        const i = slot orelse return;
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        job.slots[i].used = false;
    }

    /// Connects a running task to its job: cancel flag in, progress out.
    const Watch = struct {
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
        fn control(w: *Watch) storage.Control {
            return .{ .ctx = w, .cancelledFn = cancelled, .progressFn = progress };
        }
    };

    fn nowMs(m: *Manager) i64 {
        return @intCast(@divFloor(std.Io.Timestamp.now(m.io, .real).nanoseconds, std.time.ns_per_ms));
    }

    fn maybeEmit(m: *Manager, job: *Job) void {
        const now = m.nowMs();
        const last = job.last_emit_ms.load(.monotonic);
        if (now - last < emit_interval_ms) return;
        if (job.last_emit_ms.cmpxchgStrong(last, now, .monotonic, .monotonic) != null) return;
        m.emitNow(job);
    }

    fn emitNow(m: *Manager, job: *Job) void {
        job.last_emit_ms.store(m.nowMs(), .monotonic);
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        defer arena.deinit();
        m.mutex.lockUncancelable(m.io);
        const view = m.viewLocked(arena.allocator(), job) catch {
            m.mutex.unlock(m.io);
            return;
        };
        m.mutex.unlock(m.io);
        m.sink.onUpdate(m.sink.ctx, &view);
    }

    /// Needs `m.mutex`.
    fn viewLocked(m: *Manager, a: Allocator, job: *Job) Allocator.Error!View {
        _ = m;
        var active: std.ArrayList(ActiveView) = .empty;
        for (&job.slots) |*s| {
            if (!s.used) continue;
            const loaded = s.loaded.load(.monotonic);
            try active.append(a, .{
                .name = try a.dupe(u8, s.name[0..s.name_len]),
                .loaded = if (loaded > 0) @intCast(loaded) else 0,
                .total = s.total,
            });
        }
        const errors = try a.alloc([]const u8, job.errors.items.len);
        for (job.errors.items, 0..) |e, i| errors[i] = try a.dupe(u8, e);
        const loaded = job.loaded.load(.monotonic);
        return .{
            .id = job.id,
            .kind = @tagName(job.kind),
            .label = try a.dupe(u8, job.label),
            .status = @tagName(job.status),
            .loaded = if (loaded > 0) @intCast(loaded) else 0,
            .total = job.total_bytes,
            .filesDone = job.files_done.load(.monotonic),
            .filesTotal = job.files_total,
            .filesFailed = job.files_failed.load(.monotonic),
            .message = if (job.message) |msg| try a.dupe(u8, msg) else null,
            .errors = errors,
            .active = try active.toOwnedSlice(a),
            .canRetry = job.status == .failed,
            .destination = if (job.destination) |d| try a.dupe(u8, d) else null,
        };
    }

    /// Every job, oldest first, for the page when it starts.
    pub fn snapshot(m: *Manager, a: Allocator) Allocator.Error![]View {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        const out = try a.alloc(View, m.jobs.items.len);
        for (m.jobs.items, 0..) |job, i| out[i] = try m.viewLocked(a, job);
        return out;
    }

    // ------------------------------------------------------------ control

    pub const ControlError = error{ NoSuchTransfer, NotRetryable };

    pub fn cancel(m: *Manager, id: u32) ControlError!void {
        const job = m.find(id) orelse return error.NoSuchTransfer;
        job.cancel.store(true, .release);
        m.emitNow(job);
    }

    /// Stop everything (the person signed out: nothing may keep using their account).
    pub fn cancelAll(m: *Manager) void {
        m.mutex.lockUncancelable(m.io);
        for (m.jobs.items) |job| job.cancel.store(true, .release);
        m.mutex.unlock(m.io);
    }

    pub fn retry(m: *Manager, id: u32) (ControlError || Allocator.Error)!void {
        const job = m.find(id) orelse return error.NoSuchTransfer;
        var tasks: std.ArrayList(What) = .empty;
        defer tasks.deinit(m.gpa);
        // Work out what to run before the job is touched, so running out of memory changes nothing.
        switch (job.spec) {
            .upload => |u| for (u.state, 0..) |s, i| {
                if (s != .done) try tasks.append(m.gpa, .{ .file = @intCast(i) });
            },
            .download => |d| for (d.state, 0..) |s, i| {
                if (s != .done) try tasks.append(m.gpa, .{ .file = @intCast(i) });
            },
            .video => {},
        }
        // Nothing planned yet (or a cut): start from the top.
        if (tasks.items.len == 0) try tasks.append(m.gpa, .prepare);

        m.mutex.lockUncancelable(m.io);
        const ok = job.status == .failed and job.finalized;
        if (ok) {
            job.status = .queued;
            job.finalized = false;
            job.message = null;
            job.errors.clearRetainingCapacity();
            job.fatal.store(false, .release);
        }
        m.mutex.unlock(m.io);
        if (!ok) return error.NotRetryable;

        switch (job.spec) {
            .upload => |*u| for (u.state) |*s| {
                if (s.* == .failed) {
                    s.* = .pending;
                    _ = job.files_failed.fetchSub(1, .acq_rel);
                }
            },
            .download => |*d| for (d.state) |*s| {
                if (s.* == .failed) {
                    s.* = .pending;
                    _ = job.files_failed.fetchSub(1, .acq_rel);
                }
            },
            .video => {},
        }
        m.enqueue(job, tasks.items) catch |err| {
            job.fail("{s}", .{messageFor(err)});
            m.mutex.lockUncancelable(m.io);
            job.status = .failed;
            job.finalized = true;
            m.mutex.unlock(m.io);
        };
        m.emitNow(job);
    }

    /// Where a download went, copied into `a`.
    pub fn destinationOf(m: *Manager, a: Allocator, id: u32) Allocator.Error!?[]const u8 {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        for (m.jobs.items) |j| {
            if (j.id != id) continue;
            return if (j.destination) |d| try a.dupe(u8, d) else null;
        }
        return null;
    }

    fn find(m: *Manager, id: u32) ?*Job {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        for (m.jobs.items) |j| if (j.id == id) return j;
        return null;
    }

    /// Forget finished jobs. A failed cut that never finished uploading is
    /// also abandoned on the server, so it doesn't sit there as a stuck upload.
    pub fn clearFinished(m: *Manager) void {
        var doomed: std.ArrayList(*Job) = .empty;
        defer doomed.deinit(m.gpa);
        m.mutex.lockUncancelable(m.io);
        var i: usize = 0;
        while (i < m.jobs.items.len) {
            const job = m.jobs.items[i];
            const terminal = job.finalized and (job.status == .done or job.status == .failed or job.status == .cancelled);
            if (terminal) {
                // If it can't be tracked for cleanup it simply stays in the list.
                if (doomed.append(m.gpa, job)) |_| {
                    _ = m.jobs.orderedRemove(i);
                    continue;
                } else |_| {}
            }
            i += 1;
        }
        m.mutex.unlock(m.io);
        for (doomed.items) |job| {
            if (job.kind == .video and job.status == .failed) m.abortVideo(job);
            m.destroyJob(job);
        }
    }

    fn destroyJob(m: *Manager, job: *Job) void {
        switch (job.spec) {
            .upload => |*u| {
                if (u.scan) |*s| s.deinit();
                if (u.state.len > 0) m.gpa.free(u.state);
                u.folders.deinit(m.gpa);
            },
            .download => |*d| {
                if (d.plan) |*p| p.deinit();
                if (d.root_dir) |dir| dir.close(m.io);
                if (d.state.len > 0) m.gpa.free(d.state);
                if (d.urls.len > 0) m.gpa.free(d.urls);
            },
            .video => |*v| {
                if (v.file) |f| f.close(m.io);
                if (v.pending.len > 0) m.gpa.free(v.pending);
                v.urls.deinit(m.gpa);
                v.etags.deinit(m.gpa);
            },
        }
        job.arena.deinit();
        m.gpa.destroy(job);
    }

    // ------------------------------------------------------------ helpers

    /// A reply's string field.
    fn str(v: std.json.Value, name: []const u8) ?[]const u8 {
        if (v != .object) return null;
        const f = v.object.get(name) orelse return null;
        return if (f == .string) f.string else null;
    }

    fn jsonU64(v: std.json.Value, name: []const u8) ?u64 {
        if (v != .object) return null;
        const f = v.object.get(name) orelse return null;
        return switch (f) {
            .integer => |i| if (i >= 0) @intCast(i) else null,
            .float => |x| if (x >= 0 and x == @floor(x) and x < 9.0e15) @intFromFloat(x) else null,
            else => null,
        };
    }

    fn urlAllowed(m: *Manager, url: []const u8) bool {
        return storage.isHttps(url) or (m.allow_http_storage and std.ascii.startsWithIgnoreCase(url, "http://"));
    }

    fn sleepMs(m: *Manager, job: *Job, ms: u64) void {
        if (!m.retry_sleep) return;
        var left = ms;
        while (left > 0 and !job.cancelled()) {
            const step = @min(left, 100);
            m.io.sleep(.fromMilliseconds(@intCast(step)), .awake) catch return;
            left -= step;
        }
    }

    /// Ends a prepare step that failed on an API call.
    fn apiFail(job: *Job, err: api_mod.CallError) void {
        job.fail("{s}", .{api_mod.describe(err)});
    }

    // ================================================================ upload

    fn prepareUpload(m: *Manager, job: *Job) void {
        const spec = &job.spec.upload;
        if (spec.scan != null) return; // preparation already happened; a retry only re-sends files
        const scan = localfiles.scan(m.gpa, m.io, spec.picked) catch |err| {
            job.fail("{s}", .{switch (err) {
                error.OutOfMemory => oom_text,
                error.PathUnreadable => "Couldn't read what you picked. Check that it still exists and that you can open it, then try again.",
                error.TooManyFiles => "That's more than 100,000 files. Upload it in smaller pieces.",
            }});
            return;
        };
        const files = scan.files;
        if (files.len == 0) {
            var s = scan;
            s.deinit();
            job.fail("There is nothing to upload{s}", .{if (scan.empty > 0) ": empty files are skipped because cutroom can't store them." else "."});
            return;
        }
        const state = m.gpa.alloc(FileState, files.len) catch {
            var s = scan;
            s.deinit();
            return job.fail(oom_text, .{});
        };
        @memset(state, .pending);
        const tasks = m.gpa.alloc(What, files.len) catch {
            var s = scan;
            s.deinit();
            m.gpa.free(state);
            return job.fail(oom_text, .{});
        };
        defer m.gpa.free(tasks);
        for (tasks, 0..) |*t, i| t.* = .{ .file = @intCast(i) };

        spec.scan = scan;
        spec.state = state;
        job.setPlan(scan.total_bytes, @intCast(files.len), null);
        if (scan.empty > 0 or scan.unsupported > 0) {
            job.note("Skipped {d} empty and {d} unsupported items (links, devices, names that aren't valid text).", .{ scan.empty, scan.unsupported });
        }
        m.enqueue(job, tasks) catch job.fail(oom_text, .{});
    }

    /// The server's id for the folder `dirs` under the upload's target,
    /// creating the folders on the way. One request per distinct path.
    fn folderFor(m: *Manager, job: *Job, spec: *UploadSpec, a: Allocator, dirs: []const []const u8) !?[]const u8 {
        if (dirs.len == 0) return spec.folder_id;
        const key = try std.mem.join(a, "/", dirs);
        spec.folders_mutex.lockUncancelable(m.io);
        defer spec.folders_mutex.unlock(m.io);
        if (spec.folders.get(key)) |known| return known;
        const result = try m.api.run(a, .mutation, "projectAssets:ensureFolderPath", .{
            .projectId = spec.project_id,
            .parentId = spec.folder_id,
            .path = dirs,
        });
        switch (result) {
            .fail => |msg| {
                job.note("{s}: {s}", .{ key, msg });
                return Reported;
            },
            .ok => |v| {
                const id: ?[]const u8 = if (v == .string) try job.dupe(v.string) else null;
                const owned_key = try job.dupe(key);
                try spec.folders.put(m.gpa, owned_key, id);
                return id;
            },
        }
    }

    fn uploadFile(m: *Manager, job: *Job, index: u32) void {
        const spec = &job.spec.upload;
        const f = spec.scan.?.files[index];
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        defer arena.deinit();

        const slot = m.acquireSlot(job, f.name, f.size);
        defer m.releaseSlot(job, slot);
        var watch: Watch = .{ .job = job, .slot = slot };
        const ok = if (m.uploadFileInner(job, spec, arena.allocator(), f, &watch)) |_| true else |err| blk: {
            switch (err) {
                error.Cancelled, error.Reported => {},
                else => job.note("{s}: {s}", .{ f.name, messageFor(err) }),
            }
            break :blk false;
        };
        if (ok) {
            spec.state[index] = .done;
            _ = job.files_done.fetchAdd(1, .acq_rel);
        } else if (!job.cancelled()) {
            spec.state[index] = .failed;
            _ = job.files_failed.fetchAdd(1, .acq_rel);
        }
        m.maybeEmit(job);
    }

    fn uploadFileInner(m: *Manager, job: *Job, spec: *UploadSpec, a: Allocator, f: localfiles.LocalFile, watch: *Watch) !void {
        const folder_id = try m.folderFor(job, spec, a, f.dirs);

        var file = std.Io.Dir.cwd().openFile(m.io, f.path, .{}) catch return error.FileGone;
        defer file.close(m.io);
        const stat = file.stat(m.io) catch return error.FileUnreadable;
        if (stat.size != f.size) return error.FileChanged;

        const begun = try m.api.run(a, .action, "projectAssetActions:begin", .{
            .projectId = spec.project_id,
            .folderId = folder_id,
            .filename = f.name,
            .size = f.size,
        });
        const value = switch (begun) {
            .fail => |msg| {
                job.note("{s}: {s}", .{ f.name, msg });
                return Reported;
            },
            .ok => |v| v,
        };
        const asset_id = str(value, "assetId") orelse return error.BadReply;
        const url = str(value, "url") orelse return error.BadReply;
        if (!m.urlAllowed(url)) return error.InvalidUrl;

        var attempt: u32 = 1;
        while (true) : (attempt += 1) {
            const put = m.store.put(m.io, url, file, 0, f.size, null, watch.control()) catch |err| {
                if (err == error.NetworkFailure and attempt < file_attempts) {
                    m.sleepMs(job, 1000 * attempt);
                    continue;
                }
                return err;
            };
            if (put.ok()) break;
            if (attempt < file_attempts and (put.status >= 500 or put.status == 408 or put.status == 429)) {
                m.sleepMs(job, 1000 * attempt);
                continue;
            }
            log.warn("storage refused an upload: HTTP {d}", .{put.status});
            job.note("{s}: storage refused the file (HTTP {d}). Retry the upload; if it keeps failing, the team may be out of space.", .{ f.name, put.status });
            return Reported;
        }

        const finished = try m.api.run(a, .action, "projectAssetActions:finish", .{ .assetId = asset_id });
        switch (finished) {
            .fail => |msg| {
                job.note("{s}: {s}", .{ f.name, msg });
                return Reported;
            },
            .ok => {},
        }
    }

    // =============================================================== download

    fn prepareDownload(m: *Manager, job: *Job) void {
        const spec = &job.spec.download;
        if (spec.plan != null) return;
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        defer arena.deinit();
        const a = arena.allocator();

        const one_file: [1]safepath.ManifestFile = if (spec.single) |one|
            .{.{ .assetId = one.asset_id, .path = one.filename, .size = one.size }}
        else
            undefined;
        const manifest: safepath.Manifest = if (spec.single != null) .{ .name = spec.single.?.filename, .files = &one_file, .totalBytes = spec.single.?.size } else blk: {
            const reply = m.api.run(a, .query, "projectAssets:folderManifest", .{ .projectId = spec.project_id, .folderId = spec.folder_id }) catch |err| return apiFail(job, err);
            const value = switch (reply) {
                .fail => |msg| return job.fail("{s}", .{msg}),
                .ok => |v| v,
            };
            break :blk std.json.parseFromValueLeaky(safepath.Manifest, a, value, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
                error.OutOfMemory => return job.fail(oom_text, .{}),
                else => return job.fail(unexpected_text, .{}),
            };
        };
        var plan = safepath.plan(m.gpa, manifest, safepath.Platform.native) catch return job.fail(oom_text, .{});
        // Until the plan is handed to the job, every early return frees it.
        var plan_owned = true;
        defer if (plan_owned) plan.deinit();

        var dest = std.Io.Dir.cwd().openDir(m.io, spec.dest, .{}) catch {
            return job.fail("Couldn't open the folder you chose. Check that it still exists and that you can write to it, then try again.", .{});
        };
        defer dest.close(m.io);
        const created: Root = if (spec.single != null) blk: {
            // Straight into the chosen folder: keep a handle of its own for the job.
            const own = std.Io.Dir.cwd().openDir(m.io, spec.dest, .{}) catch return job.fail("Couldn't open the folder you chose. Check that it still exists and that you can write to it, then try again.", .{});
            break :blk .{ .dir = own, .name = "" };
        } else createRoot(m.io, dest, plan.root, a) catch |err| {
            return job.fail("Couldn't create a folder in the place you chose ({s}). Pick another folder, or check that you can write there.", .{@errorName(err)});
        };
        var root = created.dir;
        var root_owned = true;
        defer if (root_owned) root.close(m.io);
        for (plan.dirs) |d| {
            root.createDirPath(m.io, d) catch {
                return job.fail("Couldn't create the folders for this download. Check that you can write there and that there is free space.", .{});
            };
        }

        const state = m.gpa.alloc(FileState, plan.files.len) catch return job.fail(oom_text, .{});
        @memset(state, .pending);
        const urls = m.gpa.alloc(?UrlEntry, plan.files.len) catch {
            m.gpa.free(state);
            return job.fail(oom_text, .{});
        };
        @memset(urls, null);
        const tasks = m.gpa.alloc(What, plan.files.len) catch {
            m.gpa.free(state);
            m.gpa.free(urls);
            return job.fail(oom_text, .{});
        };
        defer m.gpa.free(tasks);
        for (tasks, 0..) |*t, i| t.* = .{ .file = @intCast(i) };

        var total: u64 = 0;
        for (plan.files) |f| total += f.size;
        const where = if (created.name.len == 0) spec.dest else std.fs.path.join(a, &.{ spec.dest, created.name }) catch created.name;
        job.setPlan(total, @intCast(plan.files.len), job.dupe(where) catch null);
        spec.plan = plan;
        plan_owned = false;
        spec.root_dir = root;
        root_owned = false;
        spec.state = state;
        spec.urls = urls;
        if (plan.skipped.len > 0) {
            job.note("Skipped {d} items whose names aren't safe to create on this computer, such as \"{s}\".", .{ plan.skipped.len, plan.skipped[0].path });
        }
        if (plan.files.len == 0) return job.setMessage("The folder is empty.", .{});
        m.enqueue(job, tasks) catch job.fail(oom_text, .{});
    }

    const Root = struct { dir: std.Io.Dir, name: []const u8 };

    /// Creates `<dest>/<name>` as a new folder, never reusing one that exists.
    fn createRoot(io: std.Io, dest: std.Io.Dir, name: []const u8, a: Allocator) !Root {
        var n: u32 = 0;
        while (n < 1000) : (n += 1) {
            const candidate = if (n == 0) name else try safepath.withSuffix(a, name, n);
            dest.createDir(io, candidate, .default_dir) catch |err| switch (err) {
                error.PathAlreadyExists => continue,
                else => |e| return e,
            };
            const dir = try dest.openDir(io, candidate, .{});
            return .{ .dir = dir, .name = try a.dupe(u8, candidate) };
        }
        return error.PathAlreadyExists;
    }

    fn downloadFile(m: *Manager, job: *Job, index: u32) void {
        const spec = &job.spec.download;
        const pf = spec.plan.?.files[index];
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        defer arena.deinit();

        const slot = m.acquireSlot(job, std.fs.path.basename(pf.rel), pf.size);
        defer m.releaseSlot(job, slot);
        var watch: Watch = .{ .job = job, .slot = slot };
        const ok = if (m.downloadFileInner(job, spec, arena.allocator(), index, pf, &watch)) |_| true else |err| blk: {
            switch (err) {
                error.Cancelled, error.Reported => {},
                else => job.note("{s}: {s}", .{ pf.rel, messageFor(err) }),
            }
            break :blk false;
        };
        if (ok) {
            spec.state[index] = .done;
            _ = job.files_done.fetchAdd(1, .acq_rel);
        } else if (!job.cancelled()) {
            spec.state[index] = .failed;
            _ = job.files_failed.fetchAdd(1, .acq_rel);
        }
        m.maybeEmit(job);
    }

    /// A signed URL for file `index`: the one fetched earlier while it is
    /// fresh, else the next hundred in one `downloadUrls` call.
    fn urlFor(m: *Manager, job: *Job, spec: *DownloadSpec, a: Allocator, index: u32, force_single: bool) ![]const u8 {
        spec.urls_mutex.lockUncancelable(m.io);
        defer spec.urls_mutex.unlock(m.io);
        const now = m.nowMs();
        const plan = spec.plan.?;
        if (!force_single) {
            if (spec.urls[index]) |e| if (now - e.at_ms < url_fresh_ms) return e.url;
        }
        if (force_single) {
            const r = try m.api.run(a, .action, "projectAssetActions:download", .{ .assetId = plan.files[index].asset_id });
            const v = switch (r) {
                .fail => |msg| {
                    job.note("{s}: {s}", .{ plan.files[index].rel, msg });
                    return Reported;
                },
                .ok => |value| value,
            };
            const url = str(v, "url") orelse return error.BadReply;
            const owned = try job.dupe(url);
            spec.urls[index] = .{ .url = owned, .at_ms = now };
            return owned;
        }
        var ids: std.ArrayList([]const u8) = .empty;
        var which: std.ArrayList(u32) = .empty;
        var i: u32 = index;
        while (i < plan.files.len and ids.items.len < 100) : (i += 1) {
            if (spec.state[i] != .pending) continue;
            if (spec.urls[i]) |e| if (now - e.at_ms < url_fresh_ms) continue;
            try ids.append(a, plan.files[i].asset_id);
            try which.append(a, i);
        }
        const r = try m.api.run(a, .action, "projectAssetActions:downloadUrls", .{ .assetIds = ids.items });
        const v = switch (r) {
            .fail => |msg| {
                job.note("{s}: {s}", .{ plan.files[index].rel, msg });
                return Reported;
            },
            .ok => |value| value,
        };
        if (v != .array) return error.BadReply;
        for (v.array.items) |entry| {
            const id = str(entry, "assetId") orelse continue;
            const url = str(entry, "url") orelse continue;
            for (which.items) |w| {
                if (std.mem.eql(u8, plan.files[w].asset_id, id)) {
                    spec.urls[w] = .{ .url = try job.dupe(url), .at_ms = now };
                    break;
                }
            }
        }
        if (spec.urls[index]) |e| return e.url;
        return error.BadReply;
    }

    fn downloadFileInner(m: *Manager, job: *Job, spec: *DownloadSpec, a: Allocator, index: u32, pf: safepath.PlannedFile, watch: *Watch) !void {
        const root = spec.root_dir orelse return error.NoDestination;
        var url = try m.urlFor(job, spec, a, index, false);
        if (!m.urlAllowed(url)) return error.InvalidUrl;

        var atomic = try root.createFileAtomic(m.io, pf.rel, .{});
        defer atomic.deinit(m.io);

        var attempt: u32 = 1;
        var resigned = false;
        while (true) : (attempt += 1) {
            // A retry starts the file over.
            atomic.file.setLength(m.io, 0) catch {};
            const status = m.store.get(m.io, url, atomic.file, pf.size, watch.control()) catch |err| {
                if (err == error.NetworkFailure and attempt < file_attempts) {
                    m.sleepMs(job, 1000 * attempt);
                    continue;
                }
                return err;
            };
            if (status == 200) break;
            if ((status == 403 or status == 404) and !resigned) {
                resigned = true;
                url = try m.urlFor(job, spec, a, index, true);
                if (!m.urlAllowed(url)) return error.InvalidUrl;
                continue;
            }
            if (attempt < file_attempts and (status >= 500 or status == 408 or status == 429)) {
                m.sleepMs(job, 1000 * attempt);
                continue;
            }
            log.warn("storage refused a download: HTTP {d}", .{status});
            job.note("{s}: storage refused the file (HTTP {d}). Retry the download.", .{ pf.rel, status });
            return Reported;
        }

        // Never replace a file that is already there: take the next free name.
        var final_rel: []const u8 = pf.rel;
        var n: u32 = 0;
        while (true) {
            atomic.dest_sub_path = final_rel;
            atomic.link(m.io) catch |err| switch (err) {
                error.PathAlreadyExists => {
                    n += 1;
                    if (n > 999) return error.PathAlreadyExists;
                    final_rel = try numberedPath(a, pf.rel, n);
                    continue;
                },
                else => |e| return e,
            };
            break;
        }
    }

    /// `dir/name.ext` -> `dir/name (n).ext`.
    fn numberedPath(a: Allocator, rel: []const u8, n: u32) Allocator.Error![]const u8 {
        const sep_at = std.mem.lastIndexOfScalar(u8, rel, std.fs.path.sep);
        const dir = if (sep_at) |s| rel[0 .. s + 1] else "";
        const name = if (sep_at) |s| rel[s + 1 ..] else rel;
        const renamed = try safepath.withSuffix(a, name, n);
        return std.fmt.allocPrint(a, "{s}{s}", .{ dir, renamed });
    }

    // ================================================================= video

    fn prepareVideo(m: *Manager, job: *Job) void {
        const spec = &job.spec.video;
        if (spec.stage == .processing) {
            // The bytes are all there; only the last step failed before.
            m.enqueue(job, &.{.finish}) catch job.fail(oom_text, .{});
            return;
        }
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        defer arena.deinit();
        const a = arena.allocator();

        if (spec.file == null) {
            const f = std.Io.Dir.cwd().openFile(m.io, spec.path, .{}) catch {
                return job.fail("Couldn't open the video. Check that it still exists and that you can read it, then retry.", .{});
            };
            const stat = f.stat(m.io) catch {
                f.close(m.io);
                return job.fail("Couldn't read the video. Check that it still exists, then retry.", .{});
            };
            if (stat.size != spec.size) {
                f.close(m.io);
                return job.fail("The file changed after you picked it. Pick it again.", .{});
            }
            spec.file = f;
        }

        if (spec.video_id == null) {
            const created = m.api.run(a, .mutation, "videos:create", .{
                .projectId = spec.project_id,
                .title = multipart.titleFromFilename(spec.filename),
                .fileSize = spec.size,
                .contentType = spec.content_type,
            }) catch |err| return apiFail(job, err);
            switch (created) {
                .fail => |msg| return job.fail("{s}", .{msg}),
                .ok => |v| {
                    if (v != .string) return job.fail(unexpected_text, .{});
                    spec.video_id = job.dupe(v.string) catch return job.fail(oom_text, .{});
                },
            }
        }
        spec.stage = .uploading;

        const initiated = m.api.run(a, .action, "videoActions:initiateVideoUpload", .{
            .videoId = spec.video_id.?,
            .filename = spec.filename,
            .fileSize = spec.size,
            .contentType = spec.content_type,
        }) catch |err| return apiFail(job, err);
        const v = switch (initiated) {
            .fail => |msg| return job.fail("{s}", .{msg}),
            .ok => |value| value,
        };
        const strategy = str(v, "strategy") orelse return job.fail(unexpected_text, .{});

        if (std.mem.eql(u8, strategy, "already_uploaded")) {
            spec.stage = .uploaded;
            job.loaded.store(@intCast(spec.size), .release);
            m.enqueue(job, &.{.finish}) catch job.fail(oom_text, .{});
            return;
        }
        if (std.mem.eql(u8, strategy, "single")) {
            const url = str(v, "url") orelse return job.fail(unexpected_text, .{});
            if (!m.urlAllowed(url)) return job.fail("The server sent an address this app can't use. Update the app and retry.", .{});
            spec.single_url = job.dupe(url) catch return job.fail(oom_text, .{});
            spec.multipart = false;
            job.loaded.store(0, .release);
            job.setPlan(spec.size, 1, null);
            m.enqueue(job, &.{.{ .file = 0 }}) catch job.fail(oom_text, .{});
            return;
        }
        if (!std.mem.eql(u8, strategy, "multipart")) return job.fail(unexpected_text, .{});

        const part_bytes = jsonU64(v, "partSizeBytes") orelse return job.fail(unexpected_text, .{});
        const part_count = jsonU64(v, "partCount") orelse return job.fail(unexpected_text, .{});
        multipart.validatePlan(spec.size, part_bytes, part_count) catch {
            return job.fail("cutroom's upload plan doesn't match this file. Retry; if it keeps happening, update the app.", .{});
        };

        // Parts the server already holds (a retry, or a resumed upload).
        var done: std.ArrayList(multipart.UploadedPart) = .empty;
        if (v == .object) if (v.object.get("uploadedParts")) |list| if (list == .array) {
            for (list.array.items) |entry| {
                const num = jsonU64(entry, "partNumber") orelse continue;
                const etag = str(entry, "etag") orelse continue;
                done.append(a, .{ .partNumber = @intCast(num), .etag = etag }) catch return job.fail(oom_text, .{});
            }
        };
        const pending = multipart.pendingParts(m.gpa, @intCast(part_count), done.items) catch return job.fail(oom_text, .{});
        const tasks = m.gpa.alloc(What, pending.len) catch {
            m.gpa.free(pending);
            return job.fail(oom_text, .{});
        };
        defer m.gpa.free(tasks);
        for (pending, 0..) |p, i| tasks[i] = .{ .part = p };

        spec.sign_mutex.lockUncancelable(m.io);
        spec.urls.clearRetainingCapacity();
        var stored = true;
        for (done.items) |p| {
            const owned = job.dupe(multipart.etagValue(p.etag)) catch {
                stored = false;
                break;
            };
            spec.etags.put(m.gpa, p.partNumber, owned) catch {
                stored = false;
                break;
            };
        }
        spec.sign_mutex.unlock(m.io);
        if (!stored) {
            m.gpa.free(pending);
            return job.fail(oom_text, .{});
        }

        if (spec.pending.len > 0) m.gpa.free(spec.pending);
        spec.pending = pending;
        spec.multipart = true;
        spec.part_bytes = part_bytes;
        spec.part_count = @intCast(part_count);
        job.setPlan(spec.size, spec.part_count, null);
        job.files_done.store(@intCast(done.items.len), .release);
        job.loaded.store(@intCast(multipart.uploadedBytes(spec.size, part_bytes, done.items)), .release);
        spec.parts_left.store(@intCast(pending.len), .release);
        spec.failed.store(false, .release);

        if (pending.len == 0) {
            spec.stage = .uploaded;
            m.enqueue(job, &.{.finish}) catch job.fail(oom_text, .{});
            return;
        }
        m.enqueue(job, tasks) catch job.fail(oom_text, .{});
    }

    /// A cut small enough for one PUT.
    fn sendWholeVideo(m: *Manager, job: *Job) void {
        const spec = &job.spec.video;
        const slot = m.acquireSlot(job, spec.filename, spec.size);
        defer m.releaseSlot(job, slot);
        var watch: Watch = .{ .job = job, .slot = slot };
        const url = spec.single_url orelse return;
        var attempt: u32 = 1;
        while (true) : (attempt += 1) {
            const put = m.store.put(m.io, url, spec.file.?, 0, spec.size, spec.content_type, watch.control()) catch |err| {
                if (err == error.Cancelled) return;
                if (attempt < multipart.max_part_attempts and err == error.NetworkFailure) {
                    m.sleepMs(job, multipart.retry_base_delay_ms << @intCast(attempt - 1));
                    continue;
                }
                return job.fail("{s}", .{storage.describe(err)});
            };
            if (put.ok()) break;
            if (attempt < multipart.max_part_attempts and (put.status >= 500 or put.status == 408 or put.status == 429)) {
                m.sleepMs(job, multipart.retry_base_delay_ms << @intCast(attempt - 1));
                continue;
            }
            log.warn("storage refused a video upload: HTTP {d}", .{put.status});
            return job.fail("Storage refused the upload (HTTP {d}). Retry it; if it keeps failing, check that your team has room left.", .{put.status});
        }
        spec.stage = .uploaded;
        _ = job.files_done.fetchAdd(1, .acq_rel);
        m.enqueue(job, &.{.finish}) catch job.fail(oom_text, .{});
    }

    /// Signed URLs for `part` and the parts after it that still need one.
    fn urlForPart(m: *Manager, job: *Job, spec: *VideoSpec, a: Allocator, part: u32, force: bool) ![]const u8 {
        spec.sign_mutex.lockUncancelable(m.io);
        defer spec.sign_mutex.unlock(m.io);
        if (!force) if (spec.urls.get(part)) |u| return u;

        var numbers: std.ArrayList(u32) = .empty;
        try numbers.append(a, part);
        if (!force) {
            for (spec.pending) |p| {
                if (numbers.items.len >= multipart.max_sign_batch) break;
                if (p <= part or spec.urls.contains(p) or spec.etags.contains(p)) continue;
                try numbers.append(a, p);
            }
        }
        const r = try m.api.run(a, .action, "videoActions:signUploadParts", .{ .videoId = spec.video_id.?, .partNumbers = numbers.items });
        const v = switch (r) {
            .fail => |msg| {
                job.setMessage("{s}", .{msg});
                return Reported;
            },
            .ok => |value| value,
        };
        if (v != .object) return error.BadReply;
        const parts = v.object.get("parts") orelse return error.BadReply;
        if (parts != .array) return error.BadReply;
        for (parts.array.items) |entry| {
            const num = jsonU64(entry, "partNumber") orelse continue;
            const url = str(entry, "url") orelse continue;
            if (!m.urlAllowed(url)) continue;
            const owned = try job.dupe(url);
            try spec.urls.put(m.gpa, @intCast(num), owned);
        }
        return spec.urls.get(part) orelse error.BadReply;
    }

    fn sendPart(m: *Manager, job: *Job, part: u32) void {
        const spec = &job.spec.video;
        if (spec.failed.load(.acquire)) return;
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        defer arena.deinit();
        const a = arena.allocator();
        const range = multipart.partRange(spec.size, spec.part_bytes, part) orelse return;

        var name_buf: [96]u8 = undefined;
        const name = std.fmt.bufPrint(&name_buf, "part {d} of {d}", .{ part, spec.part_count }) catch "part";
        const slot = m.acquireSlot(job, name, range.len());
        defer m.releaseSlot(job, slot);
        var watch: Watch = .{ .job = job, .slot = slot };

        var url = m.urlForPart(job, spec, a, part, false) catch |err| return m.failPart(job, spec, err);
        var attempt: u32 = 1;
        while (true) : (attempt += 1) {
            const put = m.store.put(m.io, url, spec.file.?, range.start, range.len(), null, watch.control()) catch |err| {
                if (err == error.Cancelled) return;
                if (attempt < multipart.max_part_attempts and err == error.NetworkFailure) {
                    m.sleepMs(job, multipart.retry_base_delay_ms << @intCast(attempt - 1));
                    continue;
                }
                return m.failPart(job, spec, err);
            };
            if (put.ok()) {
                const etag = multipart.etagValue(put.etagSlice());
                if (etag.len == 0) return m.failPart(job, spec, error.NoEtag);
                const owned = job.dupe(etag) catch return m.failPart(job, spec, error.OutOfMemory);
                spec.sign_mutex.lockUncancelable(m.io);
                spec.etags.put(m.gpa, part, owned) catch {
                    spec.sign_mutex.unlock(m.io);
                    return m.failPart(job, spec, error.OutOfMemory);
                };
                spec.sign_mutex.unlock(m.io);
                _ = job.files_done.fetchAdd(1, .acq_rel);
                if (spec.parts_left.fetchSub(1, .acq_rel) == 1 and !spec.failed.load(.acquire)) {
                    spec.stage = .uploaded;
                    m.enqueue(job, &.{.finish}) catch m.failPart(job, spec, error.OutOfMemory);
                }
                return;
            }
            if (attempt < multipart.max_part_attempts and put.status == 403) {
                // The signature expired: ask for a new one, as the web app does.
                url = m.urlForPart(job, spec, a, part, true) catch |err| return m.failPart(job, spec, err);
                continue;
            }
            if (attempt < multipart.max_part_attempts and (put.status >= 500 or put.status == 408 or put.status == 429)) {
                m.sleepMs(job, multipart.retry_base_delay_ms << @intCast(attempt - 1));
                continue;
            }
            log.warn("storage refused part {d}: HTTP {d}", .{ part, put.status });
            if (!spec.failed.swap(true, .acq_rel)) {
                job.fail("Storage refused part {d} (HTTP {d}). Retry the upload; the parts already sent are kept.", .{ part, put.status });
            }
            return;
        }
    }

    /// One part gave up: the others stop starting, and the job can be retried.
    fn failPart(m: *Manager, job: *Job, spec: *VideoSpec, err: anyerror) void {
        _ = m;
        if (spec.failed.swap(true, .acq_rel)) return;
        if (err == error.NoEtag) return job.fail("Storage accepted a part but sent no ETag, so the cut can't be assembled. Retry the upload.", .{});
        job.fail("The upload stopped: {s}", .{if (err == error.Reported) (job.message orelse "cutroom refused it.") else messageFor(err)});
    }

    fn finishVideo(m: *Manager, job: *Job) void {
        const spec = &job.spec.video;
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        defer arena.deinit();
        const a = arena.allocator();

        if (spec.stage != .processing and spec.multipart) {
            var parts: std.ArrayList(multipart.UploadedPart) = .empty;
            var missing = false;
            spec.sign_mutex.lockUncancelable(m.io);
            var n: u32 = 1;
            while (n <= spec.part_count) : (n += 1) {
                const etag = spec.etags.get(n) orelse {
                    missing = true;
                    break;
                };
                parts.append(a, .{ .partNumber = n, .etag = etag }) catch {
                    missing = true;
                    break;
                };
            }
            spec.sign_mutex.unlock(m.io);
            if (missing) return job.fail("Some parts of the upload are missing. Retry the upload.", .{});
            const r = m.api.run(a, .action, "videoActions:completeMultipartUpload", .{ .videoId = spec.video_id.?, .parts = parts.items }) catch |err| return apiFail(job, err);
            switch (r) {
                .fail => |msg| return job.fail("{s}", .{msg}),
                .ok => {},
            }
        }
        // The bytes are in storage; from here on a retry only repeats the last step.
        spec.stage = .processing;
        const r = m.api.run(a, .action, "videoActions:markUploadComplete", .{ .videoId = spec.video_id.? }) catch |err| return apiFail(job, err);
        switch (r) {
            .fail => |msg| return job.fail("The upload finished, but cutroom couldn't start processing the video: {s} Retry to try again.", .{msg}),
            .ok => {},
        }
        spec.stage = .done;
        job.setMessage("Uploaded. cutroom is processing the video; it will appear in the project shortly.", .{});
    }

    /// Cancelling (or abandoning a failed) upload tells the server to drop it.
    fn abortVideo(m: *Manager, job: *Job) void {
        const spec = &job.spec.video;
        const id = spec.video_id orelse return;
        if (spec.stage == .none or spec.stage == .done) return;
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        defer arena.deinit();
        const r = m.api.run(arena.allocator(), .action, "videoActions:abortVideoUpload", .{ .videoId = id }) catch |err| {
            log.warn("couldn't abandon the cancelled upload: {s}", .{@errorName(err)});
            return;
        };
        switch (r) {
            .fail => |msg| log.warn("couldn't abandon the cancelled upload: {s}", .{msg}),
            .ok => {},
        }
    }
};

// ---------------------------------------------------------------- tests

const testing = std.testing;
const session_mod = @import("session.zig");
const transport_mod = @import("transport.zig");
const token_store = @import("token_store.zig");

const fake_refresh = "cmVmcmVzaC10b2tlbi1mb3ItdGVzdHMtMDEyMzQ1Njc4OQ";
const token_reply = "{\"accessToken\":\"tok.one\",\"expiresIn\":3600}";
const ok_null = "{\"status\":\"success\",\"value\":null}";

/// Storage that remembers what it was asked and answers from a script.
const FakeStore = struct {
    const Put = struct { url: []u8, offset: u64, length: u64, content_type: ?[]u8 };
    gpa: Allocator,
    puts: std.ArrayList(Put) = .empty,
    gets: std.ArrayList([]u8) = .empty,
    /// Statuses to answer the next puts with before 200s.
    put_statuses: []const u16 = &.{},
    get_statuses: []const u16 = &.{},
    cancel_after_first_put: ?*Job = null,

    fn deinit(f: *FakeStore) void {
        for (f.puts.items) |p| {
            f.gpa.free(p.url);
            if (p.content_type) |c| f.gpa.free(c);
        }
        f.puts.deinit(f.gpa);
        for (f.gets.items) |g| f.gpa.free(g);
        f.gets.deinit(f.gpa);
    }

    fn backend(f: *FakeStore) storage.Backend {
        return .{ .ctx = f, .putFn = put, .getFn = get };
    }

    fn put(ctx: *anyopaque, io: std.Io, url: []const u8, file: std.Io.File, offset: u64, length: u64, content_type: ?[]const u8, ctl: storage.Control) storage.Error!storage.PutResult {
        _ = io;
        _ = file;
        const f: *FakeStore = @ptrCast(@alignCast(ctx));
        if (ctl.cancelled()) return error.Cancelled;
        const idx = f.puts.items.len;
        f.puts.append(f.gpa, .{
            .url = f.gpa.dupe(u8, url) catch return error.OutOfMemory,
            .offset = offset,
            .length = length,
            .content_type = if (content_type) |c| (f.gpa.dupe(u8, c) catch return error.OutOfMemory) else null,
        }) catch return error.OutOfMemory;
        if (f.cancel_after_first_put) |job| {
            job.cancel.store(true, .release);
            return error.Cancelled;
        }
        const status: u16 = if (idx < f.put_statuses.len) f.put_statuses[idx] else 200;
        if (status < 200 or status >= 300) return .{ .status = status };
        ctl.progress(@intCast(length / 2));
        ctl.progress(@intCast(length - length / 2));
        var r: storage.PutResult = .{ .status = status };
        const etag = std.fmt.bufPrint(&r.etag, "\"etag-{d}\"", .{idx}) catch "";
        r.etag_len = @intCast(etag.len);
        return r;
    }

    fn get(ctx: *anyopaque, io: std.Io, url: []const u8, file: std.Io.File, expected: u64, ctl: storage.Control) storage.Error!u16 {
        const f: *FakeStore = @ptrCast(@alignCast(ctx));
        const idx = f.gets.items.len;
        f.gets.append(f.gpa, f.gpa.dupe(u8, url) catch return error.OutOfMemory) catch return error.OutOfMemory;
        const status: u16 = if (idx < f.get_statuses.len) f.get_statuses[idx] else 200;
        if (status != 200) return status;
        var left = expected;
        var at: u64 = 0;
        const block = [_]u8{'x'} ** 1024;
        while (left > 0) {
            const n: usize = @intCast(@min(left, block.len));
            file.writePositionalAll(io, block[0..n], at) catch return error.FileUnwritable;
            at += n;
            left -= n;
        }
        ctl.progress(@intCast(expected));
        return 200;
    }
};

const Events = struct {
    gpa: Allocator,
    count: usize = 0,
    last_status: [16]u8 = undefined,
    last_status_len: usize = 0,
    max_active: usize = 0,

    fn sink(e: *Events) Sink {
        return .{ .ctx = e, .onUpdate = on };
    }
    fn on(ctx: ?*anyopaque, view: *const View) void {
        const e: *Events = @ptrCast(@alignCast(ctx.?));
        e.count += 1;
        e.last_status_len = view.status.len;
        @memcpy(e.last_status[0..view.status.len], view.status);
        e.max_active = @max(e.max_active, view.active.len);
    }
};

fn inlineSpawn(_: *Manager) bool {
    return true; // the test thread runs the loop itself
}

const Harness = struct {
    tmp: testing.TmpDir,
    mock: transport_mod.Mock,
    session: session_mod.Session,
    api: api_mod.Api,
    store: FakeStore,
    events: Events,
    manager: Manager,
    clock: i64 = 1_000,

    fn init(h: *Harness, replies: []const transport_mod.Mock.Reply) !void {
        h.tmp = testing.tmpDir(.{ .iterate = true });
        errdefer h.tmp.cleanup();
        try token_store.save(testing.io, h.tmp.dir, fake_refresh);
        h.mock = .init(testing.allocator, replies);
        h.session = try session_mod.Session.init(testing.allocator, testing.io, h.mock.transport(), "https://cutroom.test", h.tmp.dir);
        h.session.now_override = &h.clock;
        try h.session.load();
        h.api = .{ .gpa = testing.allocator, .session = &h.session, .transport = h.mock.transport() };
        h.store = .{ .gpa = testing.allocator };
        h.events = .{ .gpa = testing.allocator };
        h.manager = Manager.init(testing.allocator, testing.io, &h.api, h.store.backend(), h.events.sink(), inlineSpawn, 3);
        h.manager.retry_sleep = false;
    }

    fn fixStore(h: *Harness) void {
        h.manager.store = h.store.backend();
    }

    fn deinit(h: *Harness) void {
        h.manager.deinit();
        h.store.deinit();
        h.session.deinit();
        h.mock.deinit();
        h.tmp.cleanup();
    }

    /// Run queued work to completion on this thread.
    fn drain(h: *Harness) void {
        h.manager.runnerLoop();
        h.manager.runners = 0;
    }

    fn job(h: *Harness, id: u32) *Job {
        return h.manager.find(id).?;
    }

    fn path(h: *Harness, sub: []const u8) ![]u8 {
        const root = try h.tmp.dir.realPathFileAlloc(testing.io, ".", testing.allocator);
        defer testing.allocator.free(root);
        return std.fs.path.join(testing.allocator, &.{ root, sub });
    }

    fn requestLog(h: *Harness, needle: []const u8) usize {
        var n: usize = 0;
        for (h.mock.log.items) |line| {
            if (std.mem.indexOf(u8, line, needle) != null) n += 1;
        }
        return n;
    }
};

test "uploading files and a folder: folders are ensured, each file begun, put and finished" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        // Three files in three different folders, in whatever order the walker finds them.
        .{ .body = "{\"status\":\"success\",\"value\":\"folderA\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"assetId\":\"a1\",\"url\":\"https://storage.test/put/1\"}}" },
        .{ .body = ok_null },
        .{ .body = "{\"status\":\"success\",\"value\":\"folderB\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"assetId\":\"a2\",\"url\":\"https://storage.test/put/2\"}}" },
        .{ .body = ok_null },
        .{ .body = "{\"status\":\"success\",\"value\":\"folderC\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"assetId\":\"a3\",\"url\":\"https://storage.test/put/3\"}}" },
        .{ .body = ok_null },
        .{ .body = "{\"status\":\"success\",\"value\":{\"assetId\":\"a4\",\"url\":\"https://storage.test/put/4\"}}" },
        .{ .body = ok_null },
    });
    defer h.deinit();
    try h.tmp.dir.createDirPath(testing.io, "Footage/Day 1");
    try h.tmp.dir.createDirPath(testing.io, "Footage/Day 2");
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "Footage/Day 1/A001.mov", .data = "aaaa" });
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "Footage/Day 2/A002.mov", .data = "bbbbbb" });
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "Footage/notes.txt", .data = "n" });
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "Footage/empty.txt", .data = "" });
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "lonely.pdf", .data = "pdf" });
    const footage = try h.path("Footage");
    defer testing.allocator.free(footage);
    const lonely = try h.path("lonely.pdf");
    defer testing.allocator.free(lonely);

    const id = try h.manager.startUpload("proj1", "folderRoot", &.{ footage, lonely }, "Footage and 1 file");
    h.drain();

    const j = h.job(id);
    try testing.expectEqual(Status.done, j.status);
    try testing.expect(j.finalized);
    try testing.expectEqual(@as(u32, 4), j.files_done.load(.acquire));
    try testing.expectEqual(@as(u32, 4), j.files_total);
    try testing.expectEqual(@as(i64, 4 + 6 + 1 + 3), j.loaded.load(.acquire));
    try testing.expectEqual(@as(usize, 4), h.store.puts.items.len);
    for (h.store.puts.items) |p| try testing.expect(p.content_type == null);
    try testing.expectEqual(@as(usize, 3), h.requestLog("ensureFolderPath"));
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"path\":[\"Footage\",\"Day 1\"]"));
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"path\":[\"Footage\",\"Day 2\"]"));
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"path\":[\"Footage\"]"));
    try testing.expectEqual(@as(usize, 3), h.requestLog("\"parentId\":\"folderRoot\""));
    try testing.expectEqual(@as(usize, 4), h.requestLog("projectAssetActions:begin"));
    try testing.expectEqual(@as(usize, 4), h.requestLog("projectAssetActions:finish"));
    // The file picked on its own goes straight into the target folder.
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"folderId\":\"folderRoot\",\"filename\":\"lonely.pdf\",\"size\":3"));
    try testing.expect(h.events.count > 0);
    try testing.expect(std.mem.startsWith(u8, j.message.?, "Uploaded 4 files"));
}

test "a file the server refuses fails alone, and retry sends only that one" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":{\"assetId\":\"a1\",\"url\":\"https://storage.test/put/1\"}}" },
        .{ .body = ok_null },
        .{ .body = "{\"status\":\"error\",\"errorMessage\":\"x\",\"errorData\":\"Asset files must be between 1 byte and 5 GiB.\"}" },
        // Retry: the failed file only.
        .{ .body = "{\"status\":\"success\",\"value\":{\"assetId\":\"a2\",\"url\":\"https://storage.test/put/2\"}}" },
        .{ .body = ok_null },
    });
    defer h.deinit();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "one.txt", .data = "1" });
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "two.txt", .data = "22" });
    const one = try h.path("one.txt");
    defer testing.allocator.free(one);
    const two = try h.path("two.txt");
    defer testing.allocator.free(two);

    const id = try h.manager.startUpload("proj1", null, &.{ one, two }, "two files");
    h.drain();
    var j = h.job(id);
    try testing.expectEqual(Status.failed, j.status);
    try testing.expectEqual(@as(u32, 1), j.files_done.load(.acquire));
    try testing.expectEqual(@as(u32, 1), j.files_failed.load(.acquire));
    try testing.expectEqual(@as(usize, 1), j.errors.items.len);
    try testing.expect(std.mem.indexOf(u8, j.errors.items[0], "Asset files must be between 1 byte and 5 GiB.") != null);
    try testing.expect(std.mem.indexOf(u8, j.message.?, "1 of 2 files") != null);
    // A root-level upload sends no folderId at all (Convex rejects null).
    try testing.expectEqual(@as(usize, 0), h.requestLog("\"folderId\""));

    try h.manager.retry(id);
    h.drain();
    j = h.job(id);
    try testing.expectEqual(Status.done, j.status);
    try testing.expectEqual(@as(u32, 2), j.files_done.load(.acquire));
    try testing.expectEqual(@as(u32, 0), j.files_failed.load(.acquire));
    try testing.expectEqual(@as(usize, 3), h.requestLog("projectAssetActions:begin"));
}

test "storage that fails then recovers is retried without failing the file" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":{\"assetId\":\"a1\",\"url\":\"https://storage.test/put/1\"}}" },
        .{ .body = ok_null },
    });
    defer h.deinit();
    h.store.put_statuses = &.{ 503, 500 };
    h.fixStore();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "one.txt", .data = "1" });
    const one = try h.path("one.txt");
    defer testing.allocator.free(one);
    const id = try h.manager.startUpload("proj1", null, &.{one}, "one");
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    try testing.expectEqual(@as(usize, 3), h.store.puts.items.len);
    // The same URL is used again; it is not asked for again.
    try testing.expectEqual(@as(usize, 1), h.requestLog("projectAssetActions:begin"));
}

test "a storage URL that isn't https is refused" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":{\"assetId\":\"a1\",\"url\":\"http://evil.test/put\"}}" },
    });
    defer h.deinit();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "one.txt", .data = "1" });
    const one = try h.path("one.txt");
    defer testing.allocator.free(one);
    const id = try h.manager.startUpload("proj1", null, &.{one}, "one");
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try testing.expectEqual(@as(usize, 0), h.store.puts.items.len);
}

test "cancelling stops the work and leaves the job cancelled" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":{\"assetId\":\"a1\",\"url\":\"https://storage.test/put/1\"}}" },
    });
    defer h.deinit();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "one.txt", .data = "1" });
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "two.txt", .data = "22" });
    const one = try h.path("one.txt");
    defer testing.allocator.free(one);
    const two = try h.path("two.txt");
    defer testing.allocator.free(two);
    const id = try h.manager.startUpload("proj1", null, &.{ one, two }, "two files");
    h.store.cancel_after_first_put = h.job(id);
    h.fixStore();
    h.drain();
    const j = h.job(id);
    try testing.expectEqual(Status.cancelled, j.status);
    try testing.expectEqual(@as(usize, 1), h.store.puts.items.len);
    try testing.expectEqual(@as(u32, 0), j.files_done.load(.acquire));
    try testing.expectEqual(@as(u32, 0), j.files_failed.load(.acquire));
    try testing.expectEqual(@as(i64, 0), j.loaded.load(.acquire));
}

const manifest_reply =
    \\{"status":"success","value":{"name":"Spring campaign","folders":["Footage","Footage/Day 1"],
    \\"files":[{"assetId":"a1","path":"brief.pdf","size":10},{"assetId":"a2","path":"Footage/Day 1/A001.mov","size":3000},
    \\{"assetId":"a3","path":"../escape.txt","size":5},{"assetId":"a4","path":"Footage/clip.mov","size":7}],"totalBytes":3022}}
;
const urls_reply =
    \\{"status":"success","value":[{"assetId":"a1","url":"https://storage.test/get/1","filename":"brief.pdf"},
    \\{"assetId":"a2","url":"https://storage.test/get/2","filename":"A001.mov"},{"assetId":"a4","url":"https://storage.test/get/4","filename":"clip.mov"}]}
;

test "downloading a folder keeps its structure, skips unsafe names and never overwrites" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = manifest_reply },
        .{ .body = urls_reply },
        // The second download of the same folder.
        .{ .body = manifest_reply },
        .{ .body = urls_reply },
    });
    defer h.deinit();
    try h.tmp.dir.createDirPath(testing.io, "dest");
    const dest = try h.path("dest");
    defer testing.allocator.free(dest);

    const id = try h.manager.startDownload("proj1", "folder1", "Spring campaign", dest);
    h.drain();
    var j = h.job(id);
    try testing.expectEqual(Status.done, j.status);
    try testing.expectEqual(@as(u32, 3), j.files_done.load(.acquire));
    try testing.expectEqual(@as(i64, 10 + 3000 + 7), j.loaded.load(.acquire));
    try testing.expect(std.mem.endsWith(u8, j.destination.?, "Spring campaign"));
    try testing.expectEqual(@as(usize, 1), j.errors.items.len); // the skipped ../escape.txt
    try testing.expect(std.mem.indexOf(u8, j.errors.items[0], "../escape.txt") != null);
    // One batched signing request, not one per file.
    try testing.expectEqual(@as(usize, 1), h.requestLog("downloadUrls"));
    try testing.expectEqual(@as(usize, 0), h.requestLog("projectAssetActions:download\""));

    var stat = try h.tmp.dir.statFile(testing.io, "dest/Spring campaign/Footage/Day 1/A001.mov", .{});
    try testing.expectEqual(@as(u64, 3000), stat.size);
    stat = try h.tmp.dir.statFile(testing.io, "dest/Spring campaign/brief.pdf", .{});
    try testing.expectEqual(@as(u64, 10), stat.size);
    stat = try h.tmp.dir.statFile(testing.io, "dest/Spring campaign/Footage/clip.mov", .{});
    try testing.expectEqual(@as(u64, 7), stat.size);
    // Nothing escaped the chosen folder.
    try testing.expectError(error.FileNotFound, h.tmp.dir.statFile(testing.io, "dest/escape.txt", .{}));
    try testing.expectError(error.FileNotFound, h.tmp.dir.statFile(testing.io, "escape.txt", .{}));

    // Again: a new folder, and the first is untouched.
    const again = try h.manager.startDownload("proj1", "folder1", "Spring campaign", dest);
    h.drain();
    j = h.job(again);
    try testing.expectEqual(Status.done, j.status);
    stat = try h.tmp.dir.statFile(testing.io, "dest/Spring campaign (1)/brief.pdf", .{});
    try testing.expectEqual(@as(u64, 10), stat.size);
    stat = try h.tmp.dir.statFile(testing.io, "dest/Spring campaign/brief.pdf", .{});
    try testing.expectEqual(@as(u64, 10), stat.size);
}

test "downloading one file puts it straight into the chosen folder, numbered if taken" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":[{\"assetId\":\"a1\",\"url\":\"https://storage.test/one\",\"filename\":\"brief.pdf\"}]}" },
        .{ .body = "{\"status\":\"success\",\"value\":[{\"assetId\":\"a1\",\"url\":\"https://storage.test/two\",\"filename\":\"brief.pdf\"}]}" },
    });
    defer h.deinit();
    try h.tmp.dir.createDirPath(testing.io, "dest");
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "dest/brief.pdf", .data = "mine" });
    const dest = try h.path("dest");
    defer testing.allocator.free(dest);
    const id = try h.manager.startDownloadFile("proj1", "a1", "brief.pdf", 10, dest);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    try testing.expectEqualStrings(dest, h.job(id).destination.?);
    // The file that was already there is untouched; the download is numbered.
    const mine = try h.tmp.dir.readFileAlloc(testing.io, "dest/brief.pdf", testing.allocator, .limited(100));
    defer testing.allocator.free(mine);
    try testing.expectEqualStrings("mine", mine);
    const stat = try h.tmp.dir.statFile(testing.io, "dest/brief (1).pdf", .{});
    try testing.expectEqual(@as(u64, 10), stat.size);
    // Again: (2).
    const again = try h.manager.startDownloadFile("proj1", "a1", "brief.pdf", 10, dest);
    h.drain();
    try testing.expectEqual(Status.done, h.job(again).status);
    _ = try h.tmp.dir.statFile(testing.io, "dest/brief (2).pdf", .{});
    // No manifest request was needed for a single file.
    try testing.expectEqual(@as(usize, 0), h.requestLog("folderManifest"));
}

test "an expired download URL is signed again once" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":{\"name\":\"Docs\",\"folders\":[],\"files\":[{\"assetId\":\"a1\",\"path\":\"a.txt\",\"size\":4}],\"totalBytes\":4}}" },
        .{ .body = "{\"status\":\"success\",\"value\":[{\"assetId\":\"a1\",\"url\":\"https://storage.test/old\",\"filename\":\"a.txt\"}]}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"url\":\"https://storage.test/new\",\"filename\":\"a.txt\"}}" },
    });
    defer h.deinit();
    h.store.get_statuses = &.{403};
    h.fixStore();
    try h.tmp.dir.createDirPath(testing.io, "dest");
    const dest = try h.path("dest");
    defer testing.allocator.free(dest);
    const id = try h.manager.startDownload("proj1", null, "Docs", dest);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    try testing.expectEqual(@as(usize, 2), h.store.gets.items.len);
    try testing.expectEqualStrings("https://storage.test/new", h.store.gets.items[1]);
}

test "a download that storage keeps refusing fails with a reason and a retry" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":{\"name\":\"Docs\",\"folders\":[],\"files\":[{\"assetId\":\"a1\",\"path\":\"a.txt\",\"size\":4}],\"totalBytes\":4}}" },
        .{ .body = "{\"status\":\"success\",\"value\":[{\"assetId\":\"a1\",\"url\":\"https://storage.test/u\",\"filename\":\"a.txt\"}]}" },
    });
    defer h.deinit();
    h.store.get_statuses = &.{ 500, 500, 500 };
    h.fixStore();
    try h.tmp.dir.createDirPath(testing.io, "dest");
    const dest = try h.path("dest");
    defer testing.allocator.free(dest);
    const id = try h.manager.startDownload("proj1", null, "Docs", dest);
    h.drain();
    const j = h.job(id);
    try testing.expectEqual(Status.failed, j.status);
    try testing.expect(std.mem.indexOf(u8, j.errors.items[0], "HTTP 500") != null);
    // Retrying starts the file over and succeeds (the fake recovers).
    try h.manager.retry(id);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    const stat = try h.tmp.dir.statFile(testing.io, "dest/Docs/a.txt", .{});
    try testing.expectEqual(@as(u64, 4), stat.size);
}

test "numberedPath numbers the file, not its folder" {
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    const sep = std.fs.path.sep_str;
    const got = try Manager.numberedPath(arena.allocator(), "Footage" ++ sep ++ "A001.mov", 2);
    try testing.expectEqualStrings("Footage" ++ sep ++ "A001 (2).mov", got);
    try testing.expectEqualStrings("a (1).txt", try Manager.numberedPath(arena.allocator(), "a.txt", 1));
}

/// A sparse file of `size` bytes: enough to plan a multipart upload without writing 300 MiB.
fn makeSparse(h: *Harness, name: []const u8, size: u64) !void {
    const f = try h.tmp.dir.createFile(testing.io, name, .{});
    defer f.close(testing.io);
    try f.setLength(testing.io, size);
}

test "a small cut goes up in one PUT with its content type, then is marked complete" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":\"video1\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"single\",\"url\":\"https://storage.test/put/v\",\"key\":\"k\"}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" },
    });
    defer h.deinit();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "Final cut.mov", .data = "0123456789" });
    const p = try h.path("Final cut.mov");
    defer testing.allocator.free(p);
    const id = try h.manager.startVideo(.{ .project_id = "proj1", .path = p, .filename = "Final cut.mov", .content_type = "video/quicktime", .size = 10 });
    h.drain();
    const j = h.job(id);
    try testing.expectEqual(Status.done, j.status);
    try testing.expectEqualStrings("video/quicktime", h.store.puts.items[0].content_type.?);
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"title\":\"Final cut\""));
    try testing.expectEqual(@as(usize, 1), h.requestLog("videoActions:markUploadComplete"));
    try testing.expectEqual(@as(usize, 0), h.requestLog("completeMultipartUpload"));
    try testing.expect(std.mem.indexOf(u8, j.message.?, "processing") != null);
}

test "a big cut uploads its missing parts, sharing one signing call, and completes with every ETag" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":\"video1\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"multipart\",\"key\":\"k\",\"uploadId\":\"u\",\"partSizeBytes\":67108864,\"partCount\":5,\"uploadedParts\":[{\"partNumber\":2,\"etag\":\"\\\"server-e2\\\"\"}]}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"parts\":[{\"partNumber\":1,\"url\":\"https://storage.test/p1\"},{\"partNumber\":3,\"url\":\"https://storage.test/p3\"},{\"partNumber\":4,\"url\":\"https://storage.test/p4\"},{\"partNumber\":5,\"url\":\"https://storage.test/p5\"}]}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" },
    });
    defer h.deinit();
    try makeSparse(&h, "big.mp4", 300 * multipart.mib);
    const p = try h.path("big.mp4");
    defer testing.allocator.free(p);
    const id = try h.manager.startVideo(.{ .project_id = "proj1", .path = p, .filename = "big.mp4", .content_type = "video/mp4", .size = 300 * multipart.mib });
    h.drain();
    const j = h.job(id);
    try testing.expectEqual(Status.done, j.status);
    try testing.expectEqual(@as(usize, 4), h.store.puts.items.len);
    try testing.expectEqual(@as(usize, 1), h.requestLog("signUploadParts"));
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"partNumbers\":[1,3,4,5]"));
    for (h.store.puts.items) |put| try testing.expect(put.content_type == null);
    // Parts: the server's #2 plus ours; the short last part is 44 MiB.
    try testing.expectEqual(@as(u64, 44 * multipart.mib), h.store.puts.items[3].length);
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"partNumber\":2,\"etag\":\"server-e2\""));
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"partNumber\":5,\"etag\":\"etag-3\""));
    try testing.expectEqual(@as(i64, 300 * multipart.mib), j.loaded.load(.acquire));
    try testing.expectEqual(@as(u32, 5), j.files_done.load(.acquire));
}

test "a part that fails stops the upload, and retry resumes from what the server holds" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":\"video1\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"multipart\",\"key\":\"k\",\"uploadId\":\"u\",\"partSizeBytes\":67108864,\"partCount\":2,\"uploadedParts\":[]}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"parts\":[{\"partNumber\":1,\"url\":\"https://storage.test/p1\"},{\"partNumber\":2,\"url\":\"https://storage.test/p2\"}]}}" },
        // Retry: no video:create again; the server now holds part 1.
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"multipart\",\"key\":\"k\",\"uploadId\":\"u\",\"partSizeBytes\":67108864,\"partCount\":2,\"uploadedParts\":[{\"partNumber\":1,\"etag\":\"\\\"e1\\\"\"}]}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"parts\":[{\"partNumber\":2,\"url\":\"https://storage.test/p2b\"}]}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" },
    });
    defer h.deinit();
    // Part 1 succeeds, then part 2 is refused four times (every attempt).
    h.store.put_statuses = &.{ 200, 500, 500, 500, 500 };
    h.fixStore();
    try makeSparse(&h, "big.mp4", 100 * multipart.mib);
    const p = try h.path("big.mp4");
    defer testing.allocator.free(p);
    const id = try h.manager.startVideo(.{ .project_id = "proj1", .path = p, .filename = "big.mp4", .content_type = "video/mp4", .size = 100 * multipart.mib });
    // 100 MiB is a single PUT by size; force the multipart path the server chose above.
    h.drain();
    var j = h.job(id);
    // The server answered "multipart" regardless of size, so this exercises the part path.
    try testing.expectEqual(Status.failed, j.status);
    try testing.expect(std.mem.indexOf(u8, j.message.?, "part 2") != null);
    try testing.expectEqual(@as(u32, 1), j.files_done.load(.acquire));
    try testing.expect(j.finalized);

    try h.manager.retry(id);
    h.drain();
    j = h.job(id);
    try testing.expectEqual(Status.done, j.status);
    try testing.expectEqual(@as(usize, 1), h.requestLog("videos:create"));
    try testing.expectEqual(@as(usize, 2), h.requestLog("initiateVideoUpload"));
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"partNumber\":1,\"etag\":\"e1\""));
}

test "cancelling a cut tells the server to abandon it" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":\"video1\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"single\",\"url\":\"https://storage.test/put/v\",\"key\":\"k\"}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" },
    });
    defer h.deinit();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "cut.mp4", .data = "0123456789" });
    const p = try h.path("cut.mp4");
    defer testing.allocator.free(p);
    const id = try h.manager.startVideo(.{ .project_id = "proj1", .path = p, .filename = "cut.mp4", .content_type = "video/mp4", .size = 10 });
    h.store.cancel_after_first_put = h.job(id);
    h.fixStore();
    h.drain();
    const j = h.job(id);
    try testing.expectEqual(Status.cancelled, j.status);
    try testing.expectEqual(@as(usize, 1), h.requestLog("abortVideoUpload"));
    try testing.expectEqual(@as(usize, 0), h.requestLog("markUploadComplete"));
}

test "a failed finish step is retried alone: the bytes are not sent again" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":\"video1\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"single\",\"url\":\"https://storage.test/put/v\",\"key\":\"k\"}}" },
        .{ .body = "{\"status\":\"error\",\"errorMessage\":\"Uncaught Error: Mux ingest failed after upload.\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" },
    });
    defer h.deinit();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "cut.mp4", .data = "0123456789" });
    const p = try h.path("cut.mp4");
    defer testing.allocator.free(p);
    const id = try h.manager.startVideo(.{ .project_id = "proj1", .path = p, .filename = "cut.mp4", .content_type = "video/mp4", .size = 10 });
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try testing.expect(std.mem.indexOf(u8, h.job(id).message.?, "couldn't start processing") != null);
    try h.manager.retry(id);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    try testing.expectEqual(@as(usize, 1), h.store.puts.items.len);
    try testing.expectEqual(@as(usize, 2), h.requestLog("markUploadComplete"));
    try testing.expectEqual(@as(usize, 1), h.requestLog("initiateVideoUpload"));
}

test "clearing removes finished jobs and abandons a failed cut on the server" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":\"video1\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"single\",\"url\":\"https://storage.test/put/v\",\"key\":\"k\"}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" },
    });
    defer h.deinit();
    h.store.put_statuses = &.{ 403, 403, 403, 403 };
    h.fixStore();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "cut.mp4", .data = "0123456789" });
    const p = try h.path("cut.mp4");
    defer testing.allocator.free(p);
    const id = try h.manager.startVideo(.{ .project_id = "proj1", .path = p, .filename = "cut.mp4", .content_type = "video/mp4", .size = 10 });
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    h.manager.clearFinished();
    try testing.expectEqual(@as(usize, 0), h.manager.jobs.items.len);
    try testing.expectEqual(@as(usize, 1), h.requestLog("abortVideoUpload"));
}

test "cancelling everything stops queued work in every job" {
    var h: Harness = undefined;
    try h.init(&.{.{ .body = token_reply }});
    defer h.deinit();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "one.txt", .data = "1" });
    const one = try h.path("one.txt");
    defer testing.allocator.free(one);
    const a = try h.manager.startUpload("proj1", null, &.{one}, "first");
    const b = try h.manager.startUpload("proj1", null, &.{one}, "second");
    h.manager.cancelAll();
    h.drain();
    try testing.expectEqual(Status.cancelled, h.job(a).status);
    try testing.expectEqual(Status.cancelled, h.job(b).status);
    try testing.expectEqual(@as(usize, 0), h.store.puts.items.len);
    try testing.expectEqual(@as(usize, 0), h.mock.calls());
}

test "a pool that can't start workers fails the job instead of leaving it queued" {
    const refuse = struct {
        fn f(_: *Manager) bool {
            return false;
        }
    }.f;
    var h: Harness = undefined;
    try h.init(&.{});
    defer h.deinit();
    h.manager.spawn = refuse;
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "one.txt", .data = "1" });
    const one = try h.path("one.txt");
    defer testing.allocator.free(one);
    const id = try h.manager.startUpload("proj1", null, &.{one}, "one");
    const j = h.job(id);
    try testing.expectEqual(Status.failed, j.status);
    try testing.expect(std.mem.indexOf(u8, j.message.?, "busy") != null);
    try testing.expectEqual(@as(usize, 0), h.manager.runners);
}

test "the snapshot lists every job for a page that just started" {
    var h: Harness = undefined;
    try h.init(&.{.{ .body = token_reply }});
    defer h.deinit();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "one.txt", .data = "1" });
    const one = try h.path("one.txt");
    defer testing.allocator.free(one);
    _ = try h.manager.startUpload("proj1", null, &.{one}, "first");
    _ = try h.manager.startUpload("proj1", null, &.{one}, "second");
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    const views = try h.manager.snapshot(arena.allocator());
    try testing.expectEqual(@as(usize, 2), views.len);
    try testing.expectEqualStrings("first", views[0].label);
    try testing.expectEqualStrings("queued", views[0].status);
    try testing.expectEqualStrings("upload", views[1].kind);
    // Let them fail quietly (no replies scripted): the point here is the list.
    h.drain();
}

test "utf8Prefix never cuts a character in half" {
    try testing.expectEqualStrings("abc", utf8Prefix("abcdef", 3));
    try testing.expectEqualStrings("ñ", utf8Prefix("ñandú", 2));
    try testing.expectEqualStrings("", utf8Prefix("ñandú", 1));
    try testing.expectEqualStrings("日本", utf8Prefix("日本語", 7));
}
