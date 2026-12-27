//! A drive folder, or one file, coming down: plan safe local paths from the
//! manifest, then stream each file into place without replacing anything.

const std = @import("std");
const safepath = @import("../safepath.zig");
const job_mod = @import("job.zig");

const Allocator = std.mem.Allocator;
const Job = job_mod.Job;
const Manager = @import("../transfers.zig").Manager;
const Reported = job_mod.Reported;
const Watch = job_mod.Watch;
const What = job_mod.What;
const oom_text = job_mod.oom_text;
const DownloadSpec = job_mod.DownloadSpec;
const SharedFileState = job_mod.SharedFileState;
const UrlEntry = job_mod.UrlEntry;
const file_attempts = job_mod.file_attempts;
const unexpected_text = job_mod.unexpected_text;
const log = std.log.scoped(.transfers);

/// Signed download URLs last ten minutes; use them for eight.
const url_fresh_ms: i64 = 8 * 60 * 1000;
/// Files signed in one `downloadUrls` call.
const sign_batch = 100;

pub fn prepare(m: *Manager, job: *Job) void {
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
        const reply = job.api.run(a, .query, "projectAssets:folderManifest", .{ .projectId = spec.project_id, .folderId = spec.folder_id }) catch |err| return job_mod.apiFail(job, err);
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

    const state = m.gpa.alloc(SharedFileState, plan.files.len) catch return job.fail(oom_text, .{});
    @memset(state, .init(.pending));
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

pub fn receiveFile(m: *Manager, job: *Job, index: u32) void {
    const spec = &job.spec.download;
    const pf = spec.plan.?.files[index];
    var arena: std.heap.ArenaAllocator = .init(m.gpa);
    defer arena.deinit();

    const slot = m.acquireSlot(job, std.fs.path.basename(pf.rel), pf.size);
    defer m.releaseSlot(job, slot);
    var watch: Watch = .{ .job = job, .slot = slot };
    const ok = if (receiveBytes(m, job, spec, arena.allocator(), index, pf, &watch)) |_| true else |err| blk: {
        switch (err) {
            error.Cancelled, error.Reported => {},
            else => job.note("{s}: {s}", .{ pf.rel, job_mod.messageFor(err) }),
        }
        break :blk false;
    };
    if (ok) {
        spec.state[index].store(.done, .release);
        _ = job.files_done.fetchAdd(1, .acq_rel);
    } else if (!job.cancelled()) {
        spec.state[index].store(.failed, .release);
        _ = job.files_failed.fetchAdd(1, .acq_rel);
    }
    m.maybeEmit(job);
}

/// The URL signed earlier for file `index`, while it is fresh. Needs `spec.urls_mutex`.
fn freshUrlLocked(m: *Manager, spec: *DownloadSpec, index: usize) ?[]const u8 {
    const entry = spec.urls[index] orelse return null;
    return if (m.nowMs() - entry.at_ms < url_fresh_ms) entry.url else null;
}

/// Keeps a copy of a URL that was asked for at `at_ms`.
fn keepUrl(m: *Manager, job: *Job, spec: *DownloadSpec, index: usize, url: []const u8, at_ms: i64) Allocator.Error![]const u8 {
    const owned = try job.dupe(url);
    spec.urls_mutex.lockUncancelable(m.io);
    defer spec.urls_mutex.unlock(m.io);
    spec.urls[index] = .{ .url = owned, .at_ms = at_ms };
    return owned;
}

/// A signed URL for file `index`: the one fetched earlier while it is
/// fresh, else the next `sign_batch` in one `downloadUrls` call.
fn urlFor(m: *Manager, job: *Job, spec: *DownloadSpec, a: Allocator, index: u32) ![]const u8 {
    const plan = spec.plan.?;
    var ids: std.ArrayList([]const u8) = try .initCapacity(a, sign_batch);
    var which: std.ArrayList(u32) = try .initCapacity(a, sign_batch);
    {
        spec.urls_mutex.lockUncancelable(m.io);
        defer spec.urls_mutex.unlock(m.io);
        while (true) {
            if (freshUrlLocked(m, spec, index)) |url| return url;
            if (!spec.signing.taken) break;
            spec.signing.ended.waitUncancelable(m.io, &spec.urls_mutex);
        }
        spec.signing.taken = true;
        var i: u32 = index;
        while (i < plan.files.len and ids.items.len < sign_batch) : (i += 1) {
            if (spec.state[i].load(.acquire) != .pending) continue;
            if (freshUrlLocked(m, spec, i) != null) continue;
            ids.appendAssumeCapacity(plan.files[i].asset_id);
            which.appendAssumeCapacity(i);
        }
    }
    defer spec.signing.end(m.io, &spec.urls_mutex);
    const now = m.nowMs();
    const r = try job.api.run(a, .action, "projectAssetActions:downloadUrls", .{ .assetIds = ids.items });
    const v = switch (r) {
        .fail => |msg| {
            job.note("{s}: {s}", .{ plan.files[index].rel, msg });
            return Reported;
        },
        .ok => |value| value,
    };
    if (v != .array) return error.BadReply;
    var found: ?[]const u8 = null;
    for (v.array.items) |entry| {
        const id = job_mod.str(entry, "assetId") orelse continue;
        const url = job_mod.str(entry, "url") orelse continue;
        for (which.items) |w| {
            if (std.mem.eql(u8, plan.files[w].asset_id, id)) {
                const kept = try keepUrl(m, job, spec, w, url, now);
                if (w == index) found = kept;
                break;
            }
        }
    }
    return found orelse error.BadReply;
}

/// A new URL for a file whose signed one storage no longer takes.
fn signAgain(m: *Manager, job: *Job, spec: *DownloadSpec, a: Allocator, index: u32) ![]const u8 {
    const now = m.nowMs();
    const file = spec.plan.?.files[index];
    const r = try job.api.run(a, .action, "projectAssetActions:download", .{ .assetId = file.asset_id });
    const v = switch (r) {
        .fail => |msg| {
            job.note("{s}: {s}", .{ file.rel, msg });
            return Reported;
        },
        .ok => |value| value,
    };
    const url = job_mod.str(v, "url") orelse return error.BadReply;
    return keepUrl(m, job, spec, index, url, now);
}

fn receiveBytes(m: *Manager, job: *Job, spec: *DownloadSpec, a: Allocator, index: u32, pf: safepath.PlannedFile, watch: *Watch) !void {
    const root = spec.root_dir orelse return error.NoDestination;
    var url = try urlFor(m, job, spec, a, index);
    if (!job.api.linkAllowed(url)) return error.InvalidUrl;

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
            url = try signAgain(m, job, spec, a, index);
            if (!job.api.linkAllowed(url)) return error.InvalidUrl;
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
pub fn numberedPath(a: Allocator, rel: []const u8, n: u32) Allocator.Error![]const u8 {
    const sep_at = std.mem.lastIndexOfScalar(u8, rel, std.fs.path.sep);
    const dir = if (sep_at) |s| rel[0 .. s + 1] else "";
    const name = if (sep_at) |s| rel[s + 1 ..] else rel;
    const renamed = try safepath.withSuffix(a, name, n);
    return std.fmt.allocPrint(a, "{s}{s}", .{ dir, renamed });
}
