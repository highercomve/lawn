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
//!
//! This file owns the queue and the jobs' lifetime; `transfers/` has the job
//! itself and the steps of each kind.

const std = @import("std");
const api_mod = @import("api.zig");
const storage = @import("storage.zig");
const multipart = @import("multipart.zig");
const job_mod = @import("transfers/job.zig");
const upload = @import("transfers/upload.zig");
const download = @import("transfers/download.zig");
const video = @import("transfers/video.zig");

const Allocator = std.mem.Allocator;
const SharedFileState = job_mod.SharedFileState;
const Status = job_mod.Status;
const Job = job_mod.Job;
const Spec = job_mod.Spec;
const Task = job_mod.Task;
const What = job_mod.What;
const messageFor = job_mod.messageFor;
const log = std.log.scoped(.transfers);

pub const View = job_mod.View;
const emit_interval_ms: i64 = 150;

pub const Sink = struct {
    ctx: ?*anyopaque = null,
    onUpdate: *const fn (ctx: ?*anyopaque, view: *const View) void,
    /// A download made to be opened is done: the folder that holds its one
    /// file, and the file's type. The strings are only valid during the call.
    onOpen: *const fn (ctx: ?*anyopaque, dir: []const u8, mime: []const u8) void = ignoreOpen,

    fn ignoreOpen(_: ?*anyopaque, _: []const u8, _: []const u8) void {}
};

pub const Manager = struct {
    gpa: Allocator,
    io: std.Io,
    api: *api_mod.Api,
    store: storage.Backend,
    sink: Sink,
    /// Starts one runner loop on the worker pool. False when it couldn't.
    spawn: *const fn (*Manager) bool,
    max_runners: usize,
    /// Tests turn sleeping between retries off.
    retry_sleep: bool = true,

    /// Guards everything below and the parts of a job that several threads use.
    mutex: std.Io.Mutex = .init,
    /// Held from reading a job's state to handing it to the sink, so the page
    /// never gets an older state after a newer one, nor hears from a job after
    /// it was cleared. Taken before `mutex`.
    emit_mutex: std.Io.Mutex = .init,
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
    /// on success; on error the caller still owns it. The caller gets a
    /// reference of its own, which `begin` releases.
    fn publish(m: *Manager, arena: *std.heap.ArenaAllocator, label: []const u8, spec: Spec) Allocator.Error!*Job {
        const owned_label = try arena.allocator().dupe(u8, label);
        const job = try m.gpa.create(Job);
        errdefer m.gpa.destroy(job);
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        // Growing the list moves it, so that needs the lock as much as reading it.
        try m.jobs.append(m.gpa, job);
        // Read under the lock, so `dropOtherAccounts` can't miss a job that is being added.
        var api = m.api.*;
        api.account = m.api.session.accountNumber();
        job.* = .{ .mgr = m, .api = api, .id = m.next_id, .kind = spec, .arena = arena.*, .label = owned_label, .spec = spec, .refs = 2 };
        m.next_id += 1;
        return job;
    }

    /// Upload files and folders (absolute paths) into a project drive folder.
    pub fn startUpload(m: *Manager, project_id: []const u8, folder_id: ?[]const u8, picked: []const []const u8, label: []const u8) Allocator.Error!u32 {
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        errdefer arena.deinit();
        const a = arena.allocator();
        const paths = try a.alloc([]const u8, picked.len);
        for (picked, 0..) |p, i| paths[i] = try a.dupe(u8, p);
        const spec: job_mod.UploadSpec = .{
            .project_id = try a.dupe(u8, project_id),
            .folder_id = if (folder_id) |f| try a.dupe(u8, f) else null,
            .picked = paths,
        };
        const job = try m.publish(&arena, label, .{ .upload = spec });
        return m.begin(job);
    }

    /// Download a drive folder into `dest` (an absolute directory), as a new
    /// folder next to what is already there.
    pub fn startDownload(m: *Manager, project_id: []const u8, folder_id: ?[]const u8, folder_name: []const u8, dest: []const u8) Allocator.Error!u32 {
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        errdefer arena.deinit();
        const a = arena.allocator();
        const spec: job_mod.DownloadSpec = .{
            .project_id = try a.dupe(u8, project_id),
            .folder_id = if (folder_id) |f| try a.dupe(u8, f) else null,
            .dest = try a.dupe(u8, dest),
        };
        const job = try m.publish(&arena, folder_name, .{ .download = spec });
        return m.begin(job);
    }

    /// Download one file into `dest` (an absolute directory), next to what is
    /// there. With `open_as` (its MIME type) the sink is told to open it when it's done.
    pub fn startDownloadFile(m: *Manager, project_id: []const u8, asset_id: []const u8, filename: []const u8, size: u64, dest: []const u8, open_as: ?[]const u8) Allocator.Error!u32 {
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        errdefer arena.deinit();
        const a = arena.allocator();
        const spec: job_mod.DownloadSpec = .{
            .project_id = try a.dupe(u8, project_id),
            .folder_id = null,
            .dest = try a.dupe(u8, dest),
            .single = .{ .asset_id = try a.dupe(u8, asset_id), .filename = try a.dupe(u8, filename), .size = size },
        };
        const mime = if (open_as) |t| try a.dupe(u8, t) else null;
        const job = try m.publish(&arena, filename, .{ .download = spec });
        job.open_as = mime; // read only once the job has finished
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
        const spec: job_mod.VideoSpec = .{
            .project_id = try a.dupe(u8, req.project_id),
            .path = try a.dupe(u8, req.path),
            .filename = try a.dupe(u8, req.filename),
            .content_type = try a.dupe(u8, req.content_type),
            .size = req.size,
        };
        const job = try m.publish(&arena, req.filename, .{ .video = spec });
        job.setPlan(req.size, 0, null);
        return m.begin(job);
    }

    /// The job exists from here on, so nothing below may return an error.
    /// Releases the reference `publish` gave the caller.
    fn begin(m: *Manager, job: *Job) u32 {
        defer m.release(job);
        m.emitNow(job);
        m.queueOrFail(job, &.{.prepare});
        return job.id;
    }

    /// Queues a job that isn't running. Without memory for that it ends as failed.
    fn queueOrFail(m: *Manager, job: *Job, tasks: []const What) void {
        m.enqueue(job, tasks) catch |err| {
            job.fail("{s}", .{messageFor(err)});
            m.emit(job, .failed);
        };
    }

    // --------------------------------------------------------- ownership

    /// Needs `m.mutex`. The job is only safe to use after the lock is released
    /// with a reference: `retain` it before unlocking.
    pub fn findLocked(m: *Manager, id: u32) ?*Job {
        for (m.jobs.items) |j| if (j.id == id) return j;
        return null;
    }

    /// Needs `m.mutex`, and a job that is still referenced (it is in the list, or the caller has one).
    fn retainLocked(job: *Job, count: u32) void {
        std.debug.assert(job.refs > 0);
        job.refs += count;
    }

    /// Gives up one reference; the last one frees the job.
    fn release(m: *Manager, job: *Job) void {
        m.mutex.lockUncancelable(m.io);
        std.debug.assert(job.refs > 0);
        job.refs -= 1;
        const last = job.refs == 0;
        m.mutex.unlock(m.io);
        if (last) m.destroyJob(job);
    }

    // ------------------------------------------------------------- queue

    /// Adds tasks for `job` and makes sure enough runners exist. The job's
    /// pending count rises, and each task gets its reference to the job,
    /// before the tasks become visible.
    pub fn enqueue(m: *Manager, job: *Job, tasks: []const What) Allocator.Error!void {
        if (tasks.len == 0) return;
        const to_start = blk: {
            m.mutex.lockUncancelable(m.io);
            defer m.mutex.unlock(m.io);
            try m.queue.ensureUnusedCapacity(m.gpa, tasks.len);
            _ = job.pending.fetchAdd(@intCast(tasks.len), .acq_rel);
            retainLocked(job, @intCast(tasks.len));
            for (tasks) |what| m.queue.appendAssumeCapacity(.{ .job = job, .what = what });
            const waiting = m.queue.items.len - m.queue_head;
            const want = @min(m.max_runners, waiting);
            const missing = want -| m.runners;
            m.runners += missing;
            break :blk missing;
        };

        for (0..to_start) |started| {
            if (m.spawn(m)) continue;
            // None of the rest will be started either: give all their places back.
            m.mutex.lockUncancelable(m.io);
            m.runners -= to_start - started;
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
                .prepare => upload.prepare(m, job),
                .file => |i| upload.sendFile(m, job, i),
                else => unreachable,
            },
            .download => switch (task.what) {
                .prepare => download.prepare(m, job),
                .file => |i| download.receiveFile(m, job, i),
                else => unreachable,
            },
            .video => switch (task.what) {
                .prepare => video.prepare(m, job),
                .file => video.sendWhole(m, job),
                .part => |p| video.sendPart(m, job, p),
                .finish => video.finish(m, job),
            },
        }
        m.taskDone(job);
    }

    fn setRunning(m: *Manager, job: *Job) void {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        if (job.status == .queued) job.status = .running;
    }

    /// Ends a task and gives up its reference to the job.
    fn taskDone(m: *Manager, job: *Job) void {
        defer m.release(job);
        // Before the count drops: once it is zero another runner may finish
        // the job, and progress must not reach the page after that.
        m.maybeEmit(job);
        if (job.pending.fetchSub(1, .acq_rel) == 1) m.finishJob(job);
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
        if (cancelled and job.kind == .video) video.cancelled(m, job);

        if (!cancelled and !failed) {
            successMessage(job);
        } else if (!cancelled and job.message == null) {
            job.setMessage("{d} of {d} files didn't make it. Retry to try those again.", .{ job.files_failed.load(.acquire), job.files_total });
        }
        // From here on a failed job may be retried and any job cleared.
        m.emit(job, if (cancelled) .cancelled else if (failed) .failed else .done);
        if (!cancelled and !failed) if (job.open_as) |mime| if (job.destination) |dir| m.sink.onOpen(m.sink.ctx, dir, mime);
    }

    fn successMessage(job: *Job) void {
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

    pub fn acquireSlot(m: *Manager, job: *Job, name: []const u8, total: u64) ?usize {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        for (&job.slots, 0..) |*s, i| {
            if (s.used) continue;
            s.used = true;
            const shown = job_mod.utf8Prefix(name, s.name.len);
            @memcpy(s.name[0..shown.len], shown);
            s.name_len = @intCast(shown.len);
            s.total = total;
            s.loaded.store(0, .release);
            return i;
        }
        return null;
    }

    pub fn releaseSlot(m: *Manager, job: *Job, slot: ?usize) void {
        const i = slot orelse return;
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        job.slots[i].used = false;
    }

    pub fn nowMs(m: *Manager) i64 {
        return @intCast(@divFloor(std.Io.Timestamp.now(m.io, .real).nanoseconds, std.time.ns_per_ms));
    }

    pub fn maybeEmit(m: *Manager, job: *Job) void {
        const now = m.nowMs();
        const last = job.last_emit_ms.load(.monotonic);
        if (now - last < emit_interval_ms) return;
        if (job.last_emit_ms.cmpxchgStrong(last, now, .monotonic, .monotonic) != null) return;
        m.emitNow(job);
    }

    fn emitNow(m: *Manager, job: *Job) void {
        m.emit(job, null);
    }

    /// Tells the page about a job. With `end` the job ends that way in the same step.
    fn emit(m: *Manager, job: *Job, end: ?Status) void {
        job.last_emit_ms.store(m.nowMs(), .monotonic);
        var arena: std.heap.ArenaAllocator = .init(m.gpa);
        defer arena.deinit();
        m.emit_mutex.lockUncancelable(m.io);
        defer m.emit_mutex.unlock(m.io);
        const view = blk: {
            m.mutex.lockUncancelable(m.io);
            defer m.mutex.unlock(m.io);
            if (end) |status| job.status = status;
            if (!job.listed) return;
            break :blk viewLocked(arena.allocator(), job) catch return;
        };
        m.sink.onUpdate(m.sink.ctx, &view);
    }

    /// Needs `m.mutex`.
    fn viewLocked(a: Allocator, job: *Job) Allocator.Error!View {
        var active: std.ArrayList(job_mod.ActiveView) = .empty;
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
            .canRetry = job.status == .failed and job.can_retry,
            .destination = if (job.destination) |d| try a.dupe(u8, d) else null,
        };
    }

    /// Every job, oldest first, for the page when it starts.
    pub fn snapshot(m: *Manager, a: Allocator) Allocator.Error![]View {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        const out = try a.alloc(View, m.jobs.items.len);
        for (m.jobs.items, 0..) |job, i| out[i] = try viewLocked(a, job);
        return out;
    }

    // ------------------------------------------------------------ control

    pub const ControlError = error{ NoSuchTransfer, NotRetryable };

    pub fn cancel(m: *Manager, id: u32) ControlError!void {
        const job = blk: {
            m.mutex.lockUncancelable(m.io);
            defer m.mutex.unlock(m.io);
            const found = m.findLocked(id) orelse return error.NoSuchTransfer;
            found.cancel.store(true, .release);
            retainLocked(found, 1);
            break :blk found;
        };
        defer m.release(job);
        m.emitNow(job);
    }

    /// Stop everything (the person signed out: nothing may keep using their
    /// account). What had already ended stays as it is, so a failed job can be
    /// retried when they sign in again.
    pub fn cancelAll(m: *Manager) void {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        for (m.jobs.items) |job| {
            if (job.status == .queued or job.status == .running) job.cancel.store(true, .release);
        }
    }

    /// Someone signed in: forget the jobs of any other account. One that is
    /// still stopping is freed when its last task ends.
    pub fn dropOtherAccounts(m: *Manager) void {
        while (m.takeOtherAccountsJob()) |job| m.release(job); // the list's reference
    }

    fn takeOtherAccountsJob(m: *Manager) ?*Job {
        m.emit_mutex.lockUncancelable(m.io);
        defer m.emit_mutex.unlock(m.io);
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        const account = m.api.session.accountNumber();
        for (m.jobs.items, 0..) |job, i| {
            if (job.api.account == account) continue;
            job.cancel.store(true, .release);
            return m.unlistLocked(i);
        }
        return null;
    }

    /// Takes a job off the list. The caller gets the list's reference. Needs
    /// `m.emit_mutex` and `m.mutex`.
    fn unlistLocked(m: *Manager, index: usize) *Job {
        const job = m.jobs.orderedRemove(index);
        job.listed = false;
        return job;
    }

    pub fn retry(m: *Manager, id: u32) (ControlError || Allocator.Error)!void {
        var tasks: std.ArrayList(What) = .empty;
        defer tasks.deinit(m.gpa);
        const job = blk: {
            m.mutex.lockUncancelable(m.io);
            defer m.mutex.unlock(m.io);
            const found = m.findLocked(id) orelse return error.NoSuchTransfer;
            try m.restartLocked(found, &tasks);
            retainLocked(found, 1);
            break :blk found;
        };
        defer m.release(job);
        m.emitNow(job);
        m.queueOrFail(job, tasks.items);
    }

    /// Puts a failed job back to queued and lists what is left to run. Needs
    /// `m.mutex`: once the job is queued `clearFinished` leaves it alone.
    fn restartLocked(m: *Manager, job: *Job, tasks: *std.ArrayList(What)) (ControlError || Allocator.Error)!void {
        if (job.status != .failed or !job.can_retry) return error.NotRetryable;
        const files: []SharedFileState = switch (job.spec) {
            .upload => |u| u.state,
            .download => |d| d.state,
            .video => &.{},
        };
        // List the work before the job is touched, so running out of memory changes nothing.
        for (files, 0..) |*state, i| {
            if (state.load(.acquire) != .done) try tasks.append(m.gpa, .{ .file = @intCast(i) });
        }
        // Nothing planned yet (or a cut): start from the top.
        if (tasks.items.len == 0) try tasks.append(m.gpa, .prepare);

        for (files) |*state| {
            if (state.load(.acquire) == .failed) state.store(.pending, .release);
        }
        job.files_failed.store(0, .release);
        job.status = .queued;
        job.message = null;
        job.errors.clearRetainingCapacity();
        // A cancel that came as the job was failing had nothing left to stop.
        job.cancel.store(false, .release);
        job.fatal.store(false, .release);
    }

    /// Where a download went, copied into `a`.
    pub fn destinationOf(m: *Manager, a: Allocator, id: u32) Allocator.Error!?[]const u8 {
        m.mutex.lockUncancelable(m.io);
        defer m.mutex.unlock(m.io);
        const job = m.findLocked(id) orelse return null;
        return if (job.destination) |d| try a.dupe(u8, d) else null;
    }

    /// Forget finished jobs. A failed cut that never finished uploading is
    /// also abandoned on the server, so it doesn't sit there as a stuck upload.
    pub fn clearFinished(m: *Manager) void {
        var doomed: std.ArrayList(*Job) = .empty;
        defer doomed.deinit(m.gpa);
        m.emit_mutex.lockUncancelable(m.io);
        m.mutex.lockUncancelable(m.io);
        var i: usize = 0;
        while (i < m.jobs.items.len) {
            const job = m.jobs.items[i];
            const terminal = job.status == .done or job.status == .failed or job.status == .cancelled;
            if (terminal) {
                // If it can't be tracked for cleanup it simply stays in the list.
                if (doomed.append(m.gpa, job)) |_| {
                    _ = m.unlistLocked(i);
                    continue;
                } else |_| {}
            }
            i += 1;
        }
        m.mutex.unlock(m.io);
        m.emit_mutex.unlock(m.io);
        for (doomed.items) |job| {
            if (job.kind == .video and job.status == .failed) video.abort(m, job);
            m.release(job); // the list's reference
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

    /// Waits before another attempt; a cancel ends the wait.
    pub fn sleepMs(m: *Manager, job: *Job, ms: u64) void {
        if (!m.retry_sleep) return;
        var left = ms;
        while (left > 0 and !job.cancelled()) {
            const step = @min(left, 100);
            m.io.sleep(.fromMilliseconds(@intCast(step)), .awake) catch return;
            left -= step;
        }
    }
};
