//! A cut going up: create the video, send it whole or in parts, then ask
//! cutroom to process it. A retry repeats only the step that failed.

const std = @import("std");
const convex = @import("../convex.zig");
const multipart = @import("../multipart.zig");
const storage = @import("../storage.zig");
const job_mod = @import("job.zig");

const Allocator = std.mem.Allocator;
const Job = job_mod.Job;
const Manager = @import("../transfers.zig").Manager;
const Reported = job_mod.Reported;
const Watch = job_mod.Watch;
const What = job_mod.What;
const oom_text = job_mod.oom_text;
const VideoSpec = job_mod.VideoSpec;
const unexpected_text = job_mod.unexpected_text;
const log = std.log.scoped(.transfers);

pub fn prepare(m: *Manager, job: *Job) void {
    const spec = &job.spec.video;
    if (spec.stage == .uploaded or spec.stage == .processing) {
        // Storage has all of it; only one of the last steps failed before.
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
        const created = job.api.run(a, .mutation, "videos:create", .{
            .projectId = spec.project_id,
            .title = multipart.titleFromFilename(spec.filename),
            .fileSize = spec.size,
            .contentType = spec.content_type,
        }) catch |err| return job_mod.apiFail(job, err);
        switch (created) {
            .fail => |msg| return job.fail("{s}", .{msg}),
            .ok => |v| {
                if (v != .string) return job.fail(unexpected_text, .{});
                spec.video_id = job.dupe(v.string) catch return job.fail(oom_text, .{});
            },
        }
    }
    spec.stage = .uploading;

    const initiated = job.api.run(a, .action, "videoActions:initiateVideoUpload", .{
        .videoId = spec.video_id.?,
        .filename = spec.filename,
        .fileSize = spec.size,
        .contentType = spec.content_type,
    }) catch |err| return job_mod.apiFail(job, err);
    const v = switch (initiated) {
        .fail => |msg| return job.fail("{s}", .{msg}),
        .ok => |value| value,
    };
    const strategy = job_mod.str(v, "strategy") orelse return job.fail(unexpected_text, .{});
    const key = job_mod.str(v, "key") orelse return job.fail(unexpected_text, .{});
    spec.key = job.dupe(key) catch return job.fail(oom_text, .{});

    if (std.mem.eql(u8, strategy, "already_uploaded")) {
        // In one piece already: there are no parts to put together.
        spec.multipart = false;
        spec.stage = .uploaded;
        job.loaded.store(@intCast(spec.size), .release);
        m.enqueue(job, &.{.finish}) catch job.fail(oom_text, .{});
        return;
    }
    if (std.mem.eql(u8, strategy, "single")) {
        const url = job_mod.str(v, "url") orelse return job.fail(unexpected_text, .{});
        if (!job.api.linkAllowed(url)) return job.fail("The server sent an address this app can't use. Update the app and retry.", .{});
        spec.single_url = job.dupe(url) catch return job.fail(oom_text, .{});
        spec.multipart = false;
        job.loaded.store(0, .release);
        job.files_done.store(0, .release);
        job.setPlan(spec.size, 1, null);
        m.enqueue(job, &.{.{ .file = 0 }}) catch job.fail(oom_text, .{});
        return;
    }
    if (!std.mem.eql(u8, strategy, "multipart")) return job.fail(unexpected_text, .{});

    const part_bytes = job_mod.jsonU64(v, "partSizeBytes") orelse return job.fail(unexpected_text, .{});
    const part_count = job_mod.jsonU64(v, "partCount") orelse return job.fail(unexpected_text, .{});
    multipart.validatePlan(spec.size, part_bytes, part_count) catch {
        return job.fail("cutroom's upload plan doesn't match this file. Retry; if it keeps happening, update the app.", .{});
    };

    // Parts the server already holds (a retry, or a resumed upload).
    var done: std.ArrayList(multipart.UploadedPart) = .empty;
    if (v == .object) if (v.object.get("uploadedParts")) |list| if (list == .array) {
        for (list.array.items) |entry| {
            const num = job_mod.jsonU64(entry, "partNumber") orelse continue;
            const etag = job_mod.str(entry, "etag") orelse continue;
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

    spec.parts_mutex.lockUncancelable(m.io);
    spec.urls.clearRetainingCapacity();
    // The server's list counts: what was sent before may belong to an upload it gave up.
    spec.etags.clearRetainingCapacity();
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
    spec.parts_mutex.unlock(m.io);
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
pub fn sendWhole(m: *Manager, job: *Job) void {
    const spec = &job.spec.video;
    const slot = m.acquireSlot(job, spec.filename, spec.size);
    defer m.releaseSlot(job, slot);
    var watch: Watch = .{ .job = job, .slot = slot };
    const url = spec.single_url orelse return job.fail(unexpected_text, .{});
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

/// A signed URL for `part`. When it needs one, the parts after it that do get theirs in the same call.
fn urlForPart(m: *Manager, job: *Job, spec: *VideoSpec, a: Allocator, part: u32) ![]const u8 {
    var numbers: std.ArrayList(u32) = try .initCapacity(a, multipart.max_sign_batch);
    numbers.appendAssumeCapacity(part);
    {
        spec.parts_mutex.lockUncancelable(m.io);
        defer spec.parts_mutex.unlock(m.io);
        while (true) {
            if (spec.urls.get(part)) |url| return url;
            if (!spec.signing.taken) break;
            spec.signing.ended.waitUncancelable(m.io, &spec.parts_mutex);
        }
        spec.signing.taken = true;
        for (spec.pending) |p| {
            if (numbers.items.len >= multipart.max_sign_batch) break;
            if (p <= part or spec.urls.contains(p) or spec.etags.contains(p)) continue;
            numbers.appendAssumeCapacity(p);
        }
    }
    defer spec.signing.end(m.io, &spec.parts_mutex);
    return signParts(m, job, spec, a, numbers.items);
}

/// Has the server sign `numbers` and returns the URL of the first.
fn signParts(m: *Manager, job: *Job, spec: *VideoSpec, a: Allocator, numbers: []const u32) ![]const u8 {
    const reply = try job.api.call(a, .action, "videoActions:signUploadParts", .{ .videoId = spec.video_id.?, .s3Key = spec.key, .partNumbers = numbers });
    const v = reply.value() orelse {
        const reason = try convex.userMessage(a, reply);
        // A retry would start the video's upload over and end the newer one.
        if (isSuperseded(reply)) job.failForGood(reason) else job.setMessage("The upload stopped: {s}", .{reason});
        return Reported;
    };
    if (v != .object) return error.BadReply;
    const parts = v.object.get("parts") orelse return error.BadReply;
    if (parts != .array) return error.BadReply;
    var first: ?[]const u8 = null;
    for (parts.array.items) |entry| {
        const num = job_mod.jsonU64(entry, "partNumber") orelse continue;
        const url = job_mod.str(entry, "url") orelse continue;
        if (!job.api.linkAllowed(url)) continue;
        const owned = try job.dupe(url);
        if (num == numbers[0]) first = owned;
        spec.parts_mutex.lockUncancelable(m.io);
        defer spec.parts_mutex.unlock(m.io);
        try spec.urls.put(m.gpa, @intCast(num), owned);
    }
    return first orelse error.BadReply;
}

pub fn sendPart(m: *Manager, job: *Job, part: u32) void {
    const spec = &job.spec.video;
    if (spec.failed.load(.acquire)) return;
    var arena: std.heap.ArenaAllocator = .init(m.gpa);
    defer arena.deinit();
    const a = arena.allocator();
    const range = multipart.partRange(spec.size, spec.part_bytes, part) orelse return failPart(job, spec, error.BadReply);

    var name_buf: [96]u8 = undefined;
    const name = std.fmt.bufPrint(&name_buf, "part {d} of {d}", .{ part, spec.part_count }) catch "part";
    const slot = m.acquireSlot(job, name, range.len());
    defer m.releaseSlot(job, slot);
    var watch: Watch = .{ .job = job, .slot = slot };

    var url = urlForPart(m, job, spec, a, part) catch |err| return failPart(job, spec, err);
    var attempt: u32 = 1;
    while (true) : (attempt += 1) {
        const put = m.store.put(m.io, url, spec.file.?, range.start, range.len(), null, watch.control()) catch |err| {
            if (err == error.Cancelled) return;
            if (attempt < multipart.max_part_attempts and err == error.NetworkFailure) {
                m.sleepMs(job, multipart.retry_base_delay_ms << @intCast(attempt - 1));
                continue;
            }
            return failPart(job, spec, err);
        };
        if (put.ok()) {
            const etag = multipart.etagValue(put.etagSlice());
            if (etag.len == 0) return failPart(job, spec, error.NoEtag);
            const owned = job.dupe(etag) catch return failPart(job, spec, error.OutOfMemory);
            spec.parts_mutex.lockUncancelable(m.io);
            const stored = spec.etags.put(m.gpa, part, owned);
            spec.parts_mutex.unlock(m.io);
            stored catch return failPart(job, spec, error.OutOfMemory);
            _ = job.files_done.fetchAdd(1, .acq_rel);
            if (spec.parts_left.fetchSub(1, .acq_rel) == 1 and !spec.failed.load(.acquire)) {
                spec.stage = .uploaded;
                m.enqueue(job, &.{.finish}) catch failPart(job, spec, error.OutOfMemory);
            }
            return;
        }
        if (attempt < multipart.max_part_attempts and put.status == 403) {
            // The signature expired: ask for a new one, as the web app does.
            url = signParts(m, job, spec, a, &.{part}) catch |err| return failPart(job, spec, err);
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
fn failPart(job: *Job, spec: *VideoSpec, err: anyerror) void {
    if (spec.failed.swap(true, .acq_rel)) return;
    switch (err) {
        error.NoEtag => job.fail("Storage accepted a part but sent no ETag, so the cut can't be assembled. Retry the upload.", .{}),
        // `signParts` has already set the job's message.
        error.Reported => job.fatal.store(true, .release),
        else => job.fail("The upload stopped: {s}", .{job_mod.messageFor(err)}),
    }
}

pub fn finish(m: *Manager, job: *Job) void {
    const spec = &job.spec.video;
    var arena: std.heap.ArenaAllocator = .init(m.gpa);
    defer arena.deinit();
    const a = arena.allocator();

    if (spec.stage != .processing and spec.multipart) {
        const parts = a.alloc(multipart.UploadedPart, spec.part_count) catch return job.fail(oom_text, .{});
        const complete = blk: {
            spec.parts_mutex.lockUncancelable(m.io);
            defer spec.parts_mutex.unlock(m.io);
            for (parts, 1..) |*p, n| {
                const number: u32 = @intCast(n);
                p.* = .{ .partNumber = number, .etag = spec.etags.get(number) orelse break :blk false };
            }
            break :blk true;
        };
        if (!complete) {
            // Ask the server again which parts it has.
            spec.stage = .uploading;
            return job.fail("Some parts of the upload are missing. Retry the upload.", .{});
        }
        if (!lastStep(job, a, "videoActions:completeMultipartUpload", .{ .videoId = spec.video_id.?, .s3Key = spec.key, .parts = parts }, "{s}")) return;
    }
    // The bytes are in storage; from here on a retry only repeats the last step.
    spec.stage = .processing;
    if (!lastStep(job, a, "videoActions:markUploadComplete", .{ .videoId = spec.video_id.?, .s3Key = spec.key }, "The upload finished, but cutroom couldn't start processing the video: {s} Retry to try again.")) return;
    spec.stage = .done;
    job.setMessage("Uploaded. cutroom is processing the video; it will appear in the project shortly.", .{});
}

/// One of the calls after the bytes are in storage. False when it failed: the
/// job then has the reason (`failure` words the ordinary ones), and the
/// server's error code has decided what a retry does.
fn lastStep(job: *Job, a: Allocator, path: []const u8, args: anytype, comptime failure: []const u8) bool {
    const reply = job.api.call(a, .action, path, args) catch |err| {
        job_mod.apiFail(job, err);
        return false;
    };
    if (reply.value() != null) return true;
    const reason = convex.userMessage(a, reply) catch {
        job.fail(oom_text, .{});
        return false;
    };
    if (std.mem.eql(u8, reply.errorCode() orelse "", "UPLOAD_REJECTED")) {
        // The server has given this upload up: a retry sends the cut again.
        job.spec.video.stage = .none;
        job.fail("{s}", .{reason});
    } else if (isSuperseded(reply)) {
        // The video belongs to a newer upload now, so this one has nothing left to do.
        job.failForGood(reason);
    } else {
        // The bytes are kept: a retry repeats this step.
        job.fail(failure, .{reason});
    }
    return false;
}

/// Whether the server refused a call because a newer upload has replaced this one.
fn isSuperseded(reply: convex.Reply) bool {
    return std.mem.eql(u8, reply.errorCode() orelse "", "UPLOAD_SUPERSEDED");
}

/// The person cancelled the upload. Too late once storage has all of the cut:
/// then it stays, and they are told.
pub fn cancelled(m: *Manager, job: *Job) void {
    switch (job.spec.video.stage) {
        .none, .uploading => abort(m, job),
        .uploaded, .processing, .done => job.setMessage("cutroom already had the whole cut when you cancelled, so it wasn't removed. Delete it from the project if you don't want it.", .{}),
    }
}

/// Tells the server to drop an upload that was cancelled or cleared before all of it was sent.
pub fn abort(m: *Manager, job: *Job) void {
    const spec = &job.spec.video;
    if (spec.stage != .uploading) return;
    var arena: std.heap.ArenaAllocator = .init(m.gpa);
    defer arena.deinit();
    const r = job.api.run(arena.allocator(), .action, "videoActions:abortVideoUpload", .{ .videoId = spec.video_id.?, .s3Key = spec.key }) catch |err| {
        log.warn("couldn't abandon the cancelled upload: {s}", .{@errorName(err)});
        return;
    };
    switch (r) {
        .fail => |msg| log.warn("couldn't abandon the cancelled upload: {s}", .{msg}),
        .ok => {},
    }
}
