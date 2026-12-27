//! Files and folders going up to a project's drive: scan what was picked,
//! ensure the folders on the server, then begin, PUT and finish each file.

const std = @import("std");
const localfiles = @import("../localfiles.zig");
const job_mod = @import("job.zig");

const Allocator = std.mem.Allocator;
const Job = job_mod.Job;
const Manager = @import("../transfers.zig").Manager;
const Reported = job_mod.Reported;
const Watch = job_mod.Watch;
const What = job_mod.What;
const oom_text = job_mod.oom_text;
const SharedFileState = job_mod.SharedFileState;
const UploadSpec = job_mod.UploadSpec;
const file_attempts = job_mod.file_attempts;
const log = std.log.scoped(.transfers);

pub fn prepare(m: *Manager, job: *Job) void {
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
    const state = m.gpa.alloc(SharedFileState, files.len) catch {
        var s = scan;
        s.deinit();
        return job.fail(oom_text, .{});
    };
    @memset(state, .init(.pending));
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
    {
        spec.folders_mutex.lockUncancelable(m.io);
        defer spec.folders_mutex.unlock(m.io);
        while (true) {
            if (spec.folders.get(key)) |known| return known;
            if (!spec.creating.taken) break;
            spec.creating.ended.waitUncancelable(m.io, &spec.folders_mutex);
        }
        spec.creating.taken = true;
    }
    defer spec.creating.end(m.io, &spec.folders_mutex);
    const result = try job.api.run(a, .mutation, "projectAssets:ensureFolderPath", .{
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
            spec.folders_mutex.lockUncancelable(m.io);
            defer spec.folders_mutex.unlock(m.io);
            try spec.folders.put(m.gpa, owned_key, id);
            return id;
        },
    }
}

pub fn sendFile(m: *Manager, job: *Job, index: u32) void {
    const spec = &job.spec.upload;
    const f = spec.scan.?.files[index];
    var arena: std.heap.ArenaAllocator = .init(m.gpa);
    defer arena.deinit();

    const slot = m.acquireSlot(job, f.name, f.size);
    defer m.releaseSlot(job, slot);
    var watch: Watch = .{ .job = job, .slot = slot };
    const ok = if (sendBytes(m, job, spec, arena.allocator(), f, &watch)) |_| true else |err| blk: {
        switch (err) {
            error.Cancelled, error.Reported => {},
            else => job.note("{s}: {s}", .{ f.name, job_mod.messageFor(err) }),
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

fn sendBytes(m: *Manager, job: *Job, spec: *UploadSpec, a: Allocator, f: localfiles.LocalFile, watch: *Watch) !void {
    const folder_id = try folderFor(m, job, spec, a, f.dirs);

    var file = std.Io.Dir.cwd().openFile(m.io, f.path, .{}) catch return error.FileGone;
    defer file.close(m.io);
    const stat = file.stat(m.io) catch return error.FileUnreadable;
    if (stat.size != f.size) return error.FileChanged;

    const begun = try job.api.run(a, .action, "projectAssetActions:begin", .{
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
    const asset_id = job_mod.str(value, "assetId") orelse return error.BadReply;
    const url = job_mod.str(value, "url") orelse return error.BadReply;
    if (!job.api.linkAllowed(url)) return error.InvalidUrl;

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

    const finished = try job.api.run(a, .action, "projectAssetActions:finish", .{ .assetId = asset_id });
    switch (finished) {
        .fail => |msg| {
            job.note("{s}: {s}", .{ f.name, msg });
            return Reported;
        },
        .ok => {},
    }
}
