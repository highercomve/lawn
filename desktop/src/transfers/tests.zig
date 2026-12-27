//! Whole transfers against a scripted server and storage: no network, no window.

const std = @import("std");
const api_mod = @import("../api.zig");
const multipart = @import("../multipart.zig");
const session_mod = @import("../session.zig");
const storage = @import("../storage.zig");
const token_store = @import("../token_store.zig");
const transport_mod = @import("../transport.zig");
const transfers = @import("../transfers.zig");
const download = @import("download.zig");
const job_mod = @import("job.zig");

const testing = std.testing;
const Allocator = std.mem.Allocator;
const Job = job_mod.Job;
const Manager = transfers.Manager;
const Sink = transfers.Sink;
const Status = job_mod.Status;
const View = transfers.View;
const utf8Prefix = job_mod.utf8Prefix;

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
        h.manager.mutex.lockUncancelable(testing.io);
        defer h.manager.mutex.unlock(testing.io);
        return h.manager.findLocked(id).?;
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
    const id = try h.manager.startDownloadFile("proj1", "a1", "brief.pdf", 10, dest, null);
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
    const again = try h.manager.startDownloadFile("proj1", "a1", "brief.pdf", 10, dest, null);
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
    const got = try download.numberedPath(arena.allocator(), "Footage" ++ sep ++ "A001.mov", 2);
    try testing.expectEqualStrings("Footage" ++ sep ++ "A001 (2).mov", got);
    try testing.expectEqualStrings("a (1).txt", try download.numberedPath(arena.allocator(), "a.txt", 1));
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

/// A server's refusal that the app has to tell apart from the others.
fn refusal(comptime code: []const u8, comptime message: []const u8) transport_mod.Mock.Reply {
    return .{ .body = "{\"status\":\"error\",\"errorMessage\":\"x\",\"errorData\":{\"code\":\"" ++ code ++ "\",\"message\":\"" ++ message ++ "\"}}" };
}

const video_created: transport_mod.Mock.Reply = .{ .body = "{\"status\":\"success\",\"value\":\"video1\"}" };
const send_whole: transport_mod.Mock.Reply = .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"single\",\"url\":\"https://storage.test/put/v\",\"key\":\"k\"}}" };
const send_two_parts: transport_mod.Mock.Reply = .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"multipart\",\"key\":\"k\",\"uploadId\":\"u\",\"partSizeBytes\":67108864,\"partCount\":2,\"uploadedParts\":[]}}" };
const two_parts_signed: transport_mod.Mock.Reply = .{ .body = "{\"status\":\"success\",\"value\":{\"parts\":[{\"partNumber\":1,\"url\":\"https://storage.test/p1\"},{\"partNumber\":2,\"url\":\"https://storage.test/p2\"}]}}" };
const accepted: transport_mod.Mock.Reply = .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" };

fn startCut(h: *Harness, size: u64) !u32 {
    try makeSparse(h, "cut.mp4", size);
    const p = try h.path("cut.mp4");
    defer testing.allocator.free(p);
    return h.manager.startVideo(.{ .project_id = "proj1", .path = p, .filename = "cut.mp4", .content_type = "video/mp4", .size = size });
}

test "clearing a cut that failed after its bytes were accepted doesn't abandon it" {
    var h: Harness = undefined;
    // The last step fails; its answer may only have been lost.
    try h.init(&.{ .{ .body = token_reply }, video_created, send_whole, .{ .fail = error.NetworkFailure }, accepted });
    defer h.deinit();
    const id = try startCut(&h, 10);
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    h.manager.clearFinished();
    try testing.expectEqual(@as(usize, 0), h.manager.jobs.items.len);
    try testing.expectEqual(@as(usize, 0), h.requestLog("abortVideoUpload"));
}

test "cancelling a cut that storage already has doesn't abandon it, and says so" {
    var h: Harness = undefined;
    try h.init(&.{ .{ .body = token_reply }, video_created, send_whole, .{ .fail = error.NetworkFailure }, accepted });
    defer h.deinit();
    const id = try startCut(&h, 10);
    h.drain();
    try h.manager.retry(id);
    try h.manager.cancel(id);
    h.drain();
    try testing.expectEqual(Status.cancelled, h.job(id).status);
    try testing.expectEqual(@as(usize, 0), h.requestLog("abortVideoUpload"));
    try testing.expect(std.mem.indexOf(u8, h.job(id).message.?, "already had the whole cut") != null);
}

test "putting the parts together is retried alone: nothing is planned or sent again" {
    var h: Harness = undefined;
    try h.init(&.{ .{ .body = token_reply }, video_created, send_two_parts, two_parts_signed, .{ .fail = error.NetworkFailure }, accepted, accepted });
    defer h.deinit();
    const id = try startCut(&h, 100 * multipart.mib);
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try h.manager.retry(id);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    try testing.expectEqual(@as(usize, 2), h.requestLog("completeMultipartUpload"));
    try testing.expectEqual(@as(usize, 1), h.requestLog("initiateVideoUpload"));
    try testing.expectEqual(@as(usize, 2), h.store.puts.items.len);
}

test "an upload the server gave up says why, and a retry sends the cut again" {
    var h: Harness = undefined;
    try h.init(&.{ .{ .body = token_reply }, video_created, send_whole, refusal("UPLOAD_REJECTED", "The file is empty."), send_whole, refusal("UPLOAD_REJECTED", "Still empty.") });
    defer h.deinit();
    const id = try startCut(&h, 10);
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try testing.expectEqualStrings("The file is empty.", h.job(id).message.?);
    try h.manager.retry(id);
    h.drain();
    try testing.expectEqualStrings("Still empty.", h.job(id).message.?);
    try testing.expectEqual(@as(usize, 2), h.store.puts.items.len);
    try testing.expectEqual(@as(u32, 1), h.job(id).files_done.load(.acquire));
    // The same video, not a second one next to it.
    try testing.expectEqual(@as(usize, 1), h.requestLog("videos:create"));
    // There is nothing left on the server to abandon.
    h.manager.clearFinished();
    try testing.expectEqual(@as(usize, 0), h.requestLog("abortVideoUpload"));
}

test "an upload replaced by a newer one ends there: no retry, and the newer one is left alone" {
    var h: Harness = undefined;
    try h.init(&.{ .{ .body = token_reply }, video_created, send_two_parts, two_parts_signed, refusal("UPLOAD_SUPERSEDED", "A newer upload replaced this one."), accepted });
    defer h.deinit();
    const id = try startCut(&h, 100 * multipart.mib);
    h.drain();
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    const view = (try h.manager.snapshot(arena.allocator()))[0];
    try testing.expectEqualStrings("failed", view.status);
    try testing.expectEqualStrings("A newer upload replaced this one.", view.message.?);
    try testing.expect(!view.canRetry);
    try testing.expectError(error.NotRetryable, h.manager.retry(id));
    h.manager.clearFinished();
    try testing.expectEqual(@as(usize, 0), h.requestLog("abortVideoUpload"));
}

const cut_with_key: transport_mod.Mock.Reply = .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"multipart\",\"key\":\"first\",\"uploadId\":\"u\",\"partSizeBytes\":67108864,\"partCount\":2,\"uploadedParts\":[]}}" };

test "every call about an upload names it, and a restarted one names the new upload" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        video_created,
        cut_with_key,
        two_parts_signed,
        // Retry: the server starts a new upload.
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"multipart\",\"key\":\"second\",\"uploadId\":\"u2\",\"partSizeBytes\":67108864,\"partCount\":2,\"uploadedParts\":[]}}" },
        two_parts_signed,
        accepted,
        accepted,
    });
    defer h.deinit();
    h.store.put_statuses = &.{400};
    h.fixStore();
    const id = try startCut(&h, 100 * multipart.mib);
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"s3Key\":\"first\""));
    try h.manager.retry(id);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"s3Key\":\"first\""));
    // Signing, putting the parts together and the last step.
    try testing.expectEqual(@as(usize, 3), h.requestLog("\"s3Key\":\"second\""));
}

test "abandoning a failed cut names its upload, so a newer one is left alone" {
    var h: Harness = undefined;
    try h.init(&.{ .{ .body = token_reply }, video_created, cut_with_key, two_parts_signed, accepted });
    defer h.deinit();
    h.store.put_statuses = &.{400};
    h.fixStore();
    _ = try startCut(&h, 100 * multipart.mib);
    h.drain();
    h.manager.clearFinished();
    const last = h.mock.log.items[h.mock.log.items.len - 1];
    try testing.expect(std.mem.indexOf(u8, last, "abortVideoUpload") != null);
    try testing.expect(std.mem.indexOf(u8, last, "\"s3Key\":\"first\"") != null);
}

test "processing a file that cutroom already has names that file" {
    var h: Harness = undefined;
    try h.init(&.{ .{ .body = token_reply }, video_created, .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"already_uploaded\",\"key\":\"stored\"}}" }, accepted });
    defer h.deinit();
    const id = try startCut(&h, 10);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    try testing.expectEqual(@as(usize, 1), h.requestLog("markUploadComplete"));
    try testing.expectEqual(@as(usize, 1), h.requestLog("\"s3Key\":\"stored\""));
}

test "an upload found replaced while its parts are signed ends there, without a retry" {
    var h: Harness = undefined;
    try h.init(&.{ .{ .body = token_reply }, video_created, send_two_parts, refusal("UPLOAD_SUPERSEDED", "A newer upload replaced this one.") });
    defer h.deinit();
    const id = try startCut(&h, 100 * multipart.mib);
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try testing.expectEqualStrings("A newer upload replaced this one.", h.job(id).message.?);
    try testing.expectError(error.NotRetryable, h.manager.retry(id));
}

// ------------------------------------------------- signing out and in again

fn tokenFor(comptime token: []const u8, comptime email: []const u8) transport_mod.Mock.Reply {
    return .{ .body = "{\"accessToken\":\"" ++ token ++ "\",\"expiresIn\":3600,\"user\":{\"name\":\"N\",\"email\":\"" ++ email ++ "\"}}" };
}
const signed_out: transport_mod.Mock.Reply = .{ .status = 204 };
const link_started: transport_mod.Mock.Reply = .{ .body = "{\"deviceCode\":\"device\",\"userCode\":\"ABCD\",\"verificationUrl\":\"https://cutroom.test/link\"}" };
fn approvedFor(comptime email: []const u8) transport_mod.Mock.Reply {
    return .{ .body = "{\"status\":\"approved\",\"refreshToken\":\"" ++ fake_refresh ++ "\",\"user\":{\"name\":\"N\",\"email\":\"" ++ email ++ "\"}}" };
}

/// Signs out and in with the next three replies: `signed_out`, `link_started`, `approvedFor`.
fn changeSession(h: *Harness) !void {
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    _ = try h.session.signOut();
    _ = try h.session.startLink(arena.allocator(), "test");
    try testing.expect(try h.session.pollLink(arena.allocator()) == .approved);
}

test "a failed cut is resumed after the same person signs out and in again" {
    var h: Harness = undefined;
    try h.init(&.{
        tokenFor("tok.one", "ana@example.com"),
        video_created,
        send_two_parts,
        two_parts_signed,
        signed_out,
        link_started,
        approvedFor("ana@example.com"),
        tokenFor("tok.two", "ana@example.com"),
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"multipart\",\"key\":\"k\",\"uploadId\":\"u\",\"partSizeBytes\":67108864,\"partCount\":2,\"uploadedParts\":[{\"partNumber\":1,\"etag\":\"e1\"}]}}" },
        two_parts_signed,
        accepted,
        accepted,
    });
    defer h.deinit();
    // Part 1 arrives, part 2 is refused.
    h.store.put_statuses = &.{ 200, 400 };
    h.fixStore();
    const id = try startCut(&h, 100 * multipart.mib);
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);

    h.manager.cancelAll();
    try changeSession(&h);
    h.manager.dropOtherAccounts();
    try h.manager.retry(id);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    try testing.expectEqual(@as(usize, 0), h.requestLog("abortVideoUpload"));
    // Part 1 wasn't sent again.
    try testing.expectEqual(@as(usize, 3), h.store.puts.items.len);
}

test "a cancel that comes after a transfer failed doesn't stop its retry" {
    var h: Harness = undefined;
    try h.init(&.{ .{ .body = token_reply }, video_created, send_whole, .{ .fail = error.NetworkFailure }, accepted });
    defer h.deinit();
    const id = try startCut(&h, 10);
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try h.manager.cancel(id);
    try h.manager.retry(id);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
}

test "when someone else signs in, the previous account's transfers are forgotten" {
    var h: Harness = undefined;
    try h.init(&.{
        tokenFor("tok.ana", "ana@example.com"),
        // Done, then failed; the other two never get to run.
        video_created,
        send_whole,
        accepted,
        video_created,
        send_whole,
        .{ .fail = error.NetworkFailure },
        signed_out,
        link_started,
        approvedFor("bea@example.com"),
    });
    defer h.deinit();
    const done = try startCut(&h, 10);
    h.drain();
    const failed = try startCut(&h, 10);
    h.drain();
    const cancelled = try startCut(&h, 10);
    try h.manager.cancel(cancelled);
    h.drain();
    const stopping = try startCut(&h, 10);
    for ([_]u32{ done, failed, cancelled, stopping }, [_]Status{ .done, .failed, .cancelled, .queued }) |id, status| {
        try testing.expectEqual(status, h.job(id).status);
    }

    h.manager.cancelAll();
    try changeSession(&h);
    h.manager.dropOtherAccounts();
    try testing.expectEqual(@as(usize, 0), h.manager.jobs.items.len);
    try testing.expectError(error.NoSuchTransfer, h.manager.retry(failed));

    // The one still stopping ends without a word to the page or to cutroom,
    // and is freed (the test's allocator reports what isn't).
    const heard = h.events.count;
    const asked = h.mock.calls();
    h.drain();
    try testing.expectEqual(heard, h.events.count);
    try testing.expectEqual(asked, h.mock.calls());

    // The new account's own transfers stay.
    _ = try startCut(&h, 10);
    h.manager.dropOtherAccounts();
    try testing.expectEqual(@as(usize, 1), h.manager.jobs.items.len);
    h.drain();
}

test "a transfer never makes a call as an account that didn't start it" {
    var h: Harness = undefined;
    try h.init(&.{
        tokenFor("tok.ana", "ana@example.com"),
        video_created,
        send_whole,
        .{ .fail = error.NetworkFailure },
        signed_out,
        link_started,
        approvedFor("bea@example.com"),
        tokenFor("tok.bea", "bea@example.com"),
        accepted,
    });
    defer h.deinit();
    const id = try startCut(&h, 10);
    h.drain();
    // Someone else is signed in, and the manager hasn't been told yet.
    try changeSession(&h);
    const asked = h.mock.calls();
    try h.manager.retry(id);
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try testing.expectEqual(asked, h.mock.calls());
}

test "a step without what it needs fails the cut instead of reporting it as uploaded" {
    for ([_]job_mod.What{ .{ .file = 0 }, .{ .part = 1 } }) |step| {
        var h: Harness = undefined;
        try h.init(&.{});
        defer h.deinit();
        const id = try startCut(&h, 10);
        // The step runs without the prepare that gives it a URL or a plan.
        h.manager.queue.items[0].what = step;
        h.drain();
        try testing.expectEqual(Status.failed, h.job(id).status);
        try testing.expect(h.job(id).message != null);
    }
}

/// Retries a job from another thread at the moment the page hears it failed.
const EagerRetry = struct {
    manager: *Manager,
    thread: ?std.Thread = null,
    refused: bool = false,

    fn on(ctx: ?*anyopaque, view: *const View) void {
        const e: *EagerRetry = @ptrCast(@alignCast(ctx.?));
        if (!view.canRetry or e.thread != null) return;
        e.thread = std.Thread.spawn(.{}, retry, .{ e, view.id }) catch return;
        // Time enough to land before the job's end is over.
        testing.io.sleep(.fromMilliseconds(50), .awake) catch {};
    }
    fn retry(e: *EagerRetry, id: u32) void {
        e.manager.retry(id) catch {
            e.refused = true;
        };
    }
};

test "a transfer can be retried as soon as the page hears it failed" {
    var h: Harness = undefined;
    try h.init(&.{});
    defer h.deinit();
    var eager: EagerRetry = .{ .manager = &h.manager };
    h.manager.sink = .{ .ctx = &eager, .onUpdate = EagerRetry.on };
    _ = try h.manager.startUpload("proj1", null, &.{"/nowhere"}, "x");
    h.manager.runnerLoop();
    eager.thread.?.join();
    try testing.expect(!eager.refused);
    // The retry runs here when it came too late for the first loop.
    if (h.manager.runners > 0) h.manager.runnerLoop();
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

test "a lost reply to the last step can be retried, without sending the cut again" {
    var h: Harness = undefined;
    try h.init(&.{
        .{ .body = token_reply },
        .{ .body = "{\"status\":\"success\",\"value\":\"video1\"}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"strategy\":\"single\",\"url\":\"https://storage.test/put/v\",\"key\":\"k\"}}" },
        // cutroom started processing, but its answer never arrived. Asked
        // again, it says yes again.
        .{ .fail = error.NetworkFailure },
        .{ .body = "{\"status\":\"success\",\"value\":{\"success\":true}}" },
    });
    defer h.deinit();
    try h.tmp.dir.writeFile(testing.io, .{ .sub_path = "cut.mp4", .data = "0123456789" });
    const p = try h.path("cut.mp4");
    defer testing.allocator.free(p);
    const id = try h.manager.startVideo(.{ .project_id = "proj1", .path = p, .filename = "cut.mp4", .content_type = "video/mp4", .size = 10 });
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try h.manager.retry(id);
    h.drain();
    try testing.expectEqual(Status.done, h.job(id).status);
    try testing.expectEqual(@as(usize, 1), h.store.puts.items.len);
    try testing.expectEqual(@as(usize, 2), h.requestLog("markUploadComplete"));
    try testing.expectEqual(@as(usize, 1), h.requestLog("initiateVideoUpload"));
}

test "a pool that starts only some workers gives back the places of the rest" {
    const Pool = struct {
        var free: usize = 0;
        fn spawn(_: *Manager) bool {
            if (free == 0) return false;
            free -= 1;
            return true;
        }
    };
    var h: Harness = undefined;
    // Three files that cutroom refuses: the point is who runs them.
    const refused: transport_mod.Mock.Reply = .{ .body = "{\"status\":\"error\",\"errorMessage\":\"no\"}" };
    try h.init(&.{ .{ .body = token_reply }, refused, refused, refused });
    defer h.deinit();
    h.manager.spawn = Pool.spawn;
    var paths: [3][]const u8 = undefined;
    for ([_][]const u8{ "1.txt", "2.txt", "3.txt" }, &paths) |name, *path| {
        try h.tmp.dir.writeFile(testing.io, .{ .sub_path = name, .data = "1" });
        path.* = try h.path(name);
    }
    defer for (paths) |path| testing.allocator.free(path);

    // One worker starts. It queues three files and asks for two more, and the pool has none.
    Pool.free = 1;
    _ = try h.manager.startUpload("proj1", null, &paths, "three");
    try testing.expectEqual(@as(usize, 1), h.manager.runners);
    h.manager.runnerLoop();
    // That worker has ended, so the next transfer must start one.
    try testing.expectEqual(@as(usize, 0), h.manager.runners);
    Pool.free = 1;
    _ = try h.manager.startUpload("proj1", null, paths[0..1], "one more");
    try testing.expectEqual(@as(usize, 0), Pool.free);
    h.manager.runnerLoop();
    try testing.expectEqual(@as(usize, 0), h.manager.runners);
}

const Opened = struct {
    count: usize = 0,
    mime: [32]u8 = undefined,
    mime_len: usize = 0,
    dir_ok: bool = false,
    want_dir: []const u8,

    fn sink(o: *Opened) Sink {
        return .{ .ctx = o, .onUpdate = ignore, .onOpen = on };
    }
    fn ignore(_: ?*anyopaque, _: *const View) void {}
    fn on(ctx: ?*anyopaque, dir: []const u8, mime: []const u8) void {
        const o: *Opened = @ptrCast(@alignCast(ctx.?));
        o.count += 1;
        o.dir_ok = std.mem.eql(u8, dir, o.want_dir);
        o.mime_len = mime.len;
        @memcpy(o.mime[0..mime.len], mime);
    }
};

test "a download made to be opened is opened when it's done, and only then" {
    const urls = "{\"status\":\"success\",\"value\":[{\"assetId\":\"a1\",\"url\":\"https://storage.test/one\",\"filename\":\"brief.pdf\"}]}";
    var h: Harness = undefined;
    try h.init(&.{ .{ .body = token_reply }, .{ .body = urls }, .{ .body = urls } });
    defer h.deinit();
    h.store.get_statuses = &.{ 500, 500, 500 };
    try h.tmp.dir.createDirPath(testing.io, "dest");
    const dest = try h.path("dest");
    defer testing.allocator.free(dest);
    var opened: Opened = .{ .want_dir = dest };
    h.manager.sink = opened.sink();

    const id = try h.manager.startDownloadFile("proj1", "a1", "brief.pdf", 10, dest, "application/pdf");
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);
    try testing.expectEqual(@as(usize, 0), opened.count);

    try h.manager.retry(id);
    h.drain();
    try testing.expectEqual(@as(usize, 1), opened.count);
    try testing.expect(opened.dir_ok);
    try testing.expectEqualStrings("application/pdf", opened.mime[0..opened.mime_len]);

    // One that fails before it is even queued leaves nothing behind.
    h.manager.spawn = struct {
        fn refuse(_: *Manager) bool {
            return false;
        }
    }.refuse;
    _ = try h.manager.startDownloadFile("proj1", "a1", "brief.pdf", 10, dest, "application/pdf");
    try testing.expectEqual(@as(usize, 1), opened.count);
}

/// An allocator that looks at what the manager is doing whenever it is used.
const WatchedAllocator = struct {
    manager: *Manager = undefined,
    /// The job list's buffer moved or was freed while other threads could read it.
    moved_unlocked: bool = false,
    /// Clears finished jobs on another thread at the next allocation.
    clear_next: bool = false,
    clearer: ?std.Thread = null,

    fn allocator(w: *WatchedAllocator) Allocator {
        return .{ .ptr = w, .vtable = &.{ .alloc = alloc, .resize = resize, .remap = remap, .free = free } };
    }
    fn alloc(ctx: *anyopaque, len: usize, alignment: std.mem.Alignment, ra: usize) ?[*]u8 {
        const w: *WatchedAllocator = @ptrCast(@alignCast(ctx));
        if (w.clear_next) {
            w.clear_next = false;
            w.clearer = std.Thread.spawn(.{}, Manager.clearFinished, .{w.manager}) catch null;
            // Time enough to free the job, if nothing holds it back.
            testing.io.sleep(.fromMilliseconds(100), .awake) catch {};
        }
        return testing.allocator.rawAlloc(len, alignment, ra);
    }
    fn resize(_: *anyopaque, memory: []u8, alignment: std.mem.Alignment, len: usize, ra: usize) bool {
        return testing.allocator.rawResize(memory, alignment, len, ra);
    }
    fn remap(ctx: *anyopaque, memory: []u8, alignment: std.mem.Alignment, len: usize, ra: usize) ?[*]u8 {
        check(ctx, memory);
        return testing.allocator.rawRemap(memory, alignment, len, ra);
    }
    fn free(ctx: *anyopaque, memory: []u8, alignment: std.mem.Alignment, ra: usize) void {
        check(ctx, memory);
        testing.allocator.rawFree(memory, alignment, ra);
    }
    fn check(ctx: *anyopaque, memory: []u8) void {
        const w: *WatchedAllocator = @ptrCast(@alignCast(ctx));
        const m = w.manager;
        if (m.jobs.capacity == 0 or @intFromPtr(m.jobs.items.ptr) != @intFromPtr(memory.ptr)) return;
        if (!m.mutex.tryLock()) return;
        m.mutex.unlock(testing.io);
        w.moved_unlocked = true;
    }
};

test "the job list only moves under its lock" {
    var h: Harness = undefined;
    try h.init(&.{});
    defer h.deinit();
    var watched: WatchedAllocator = .{ .manager = &h.manager };
    h.manager.gpa = watched.allocator();
    for (0..100) |_| _ = try h.manager.startUpload("proj1", null, &.{"/nowhere"}, "x");
    try testing.expect(!watched.moved_unlocked);
    h.drain();
}

test "a transfer cleared while it is being retried is kept, not freed under the retry" {
    var h: Harness = undefined;
    try h.init(&.{});
    defer h.deinit();
    var watched: WatchedAllocator = .{ .manager = &h.manager };
    h.manager.gpa = watched.allocator();
    const id = try h.manager.startUpload("proj1", null, &.{"/nowhere"}, "x");
    h.drain();
    try testing.expectEqual(Status.failed, h.job(id).status);

    watched.clear_next = true;
    const result = h.manager.retry(id);
    watched.clearer.?.join();
    try result;
    try testing.expectEqual(Status.queued, h.job(id).status);
    h.drain();
}

/// A server and storage where the address of one file (or part) takes until
/// all the others have been moved: they must not have to wait for it.
const SlowSigner = struct {
    const Why = enum { left_out, expired };
    const slow = "n1";

    why: Why,
    others: u32,
    manager: *Manager = undefined,
    moved: std.atomic.Value(u32) = .init(0),
    refused: std.atomic.Value(bool) = .init(false),
    batches: std.atomic.Value(u32) = .init(0),
    /// The slow answer came while the others were done already.
    overlapped: std.atomic.Value(bool) = .init(false),

    /// A download starts with one runner, so that file 0 is sure to ask for the
    /// first addresses. The others come while it does.
    fn addRunners(s: *SlowSigner) void {
        for (0..2) |_| {
            s.manager.mutex.lockUncancelable(testing.io);
            s.manager.runners += 1;
            s.manager.mutex.unlock(testing.io);
            _ = Stress.spawn(s.manager);
        }
    }

    fn waitForOthers(s: *SlowSigner) void {
        for (0..200) |_| {
            if (s.moved.load(.acquire) == s.others) return s.overlapped.store(true, .release);
            testing.io.sleep(.fromMilliseconds(10), .awake) catch return;
        }
    }

    fn send(ctx: *anyopaque, gpa: Allocator, req: transport_mod.Request) transport_mod.Error!transport_mod.Response {
        const s: *SlowSigner = @ptrCast(@alignCast(ctx));
        if (std.mem.endsWith(u8, req.url, "/token")) return .{ .status = 200, .body = try gpa.dupe(u8, token_reply) };
        const body = req.body.?;
        var out: std.Io.Writer.Allocating = .init(gpa);
        defer out.deinit();
        s.answer(body, &out.writer) catch return error.OutOfMemory;
        return .{ .status = 200, .body = try out.toOwnedSlice() };
    }

    fn asks(body: []const u8, comptime path: []const u8) bool {
        return std.mem.indexOf(u8, body, "\"" ++ path ++ "\"") != null;
    }

    fn answer(s: *SlowSigner, body: []const u8, w: *std.Io.Writer) !void {
        const count = s.others + 1;
        try w.writeAll("{\"status\":\"success\",\"value\":");
        if (asks(body, "projectAssets:folderManifest")) {
            try w.writeAll("{\"name\":\"Docs\",\"folders\":[],\"files\":[");
            for (0..count) |i| try w.print("{s}{{\"assetId\":\"n{d}\",\"path\":\"{d}.txt\",\"size\":1}}", .{ if (i == 0) "" else ",", i, i });
            try w.print("],\"totalBytes\":{d}}}", .{count});
        } else if (asks(body, "projectAssetActions:downloadUrls")) {
            const first = s.batches.fetchAdd(1, .acq_rel) == 0;
            if (first) s.addRunners() else s.waitForOthers();
            try w.writeAll("[");
            var comma = false;
            for (0..count) |i| {
                if (first and s.why == .left_out and i == 1) continue;
                try w.print("{s}{{\"assetId\":\"n{d}\",\"url\":\"https://storage.test/n{d}\"}}", .{ if (comma) "," else "", i, i });
                comma = true;
            }
            try w.writeAll("]");
        } else if (asks(body, "projectAssetActions:download")) {
            s.waitForOthers();
            try w.writeAll("{\"url\":\"https://storage.test/" ++ slow ++ "\"}");
        } else if (asks(body, "videos:create")) {
            try w.writeAll("\"video1\"");
        } else if (asks(body, "videoActions:initiateVideoUpload")) {
            try w.print("{{\"strategy\":\"multipart\",\"key\":\"k\",\"partSizeBytes\":67108864,\"partCount\":{d},\"uploadedParts\":[]}}", .{count});
        } else if (asks(body, "videoActions:signUploadParts")) {
            if (s.batches.fetchAdd(1, .acq_rel) != 0) s.waitForOthers();
            try w.writeAll("{\"parts\":[");
            for (1..count + 1) |i| try w.print("{s}{{\"partNumber\":{d},\"url\":\"https://storage.test/n{d}\"}}", .{ if (i == 1) "" else ",", i, i });
            try w.writeAll("]}");
        } else try w.writeAll("null");
        try w.writeAll("}");
    }

    /// 403 for the slow one's first address, when that is the case under test.
    fn status(s: *SlowSigner, url: []const u8) u16 {
        if (!std.mem.endsWith(u8, url, "/" ++ slow)) {
            _ = s.moved.fetchAdd(1, .acq_rel);
            return 200;
        }
        return if (s.why == .expired and !s.refused.swap(true, .acq_rel)) 403 else 200;
    }
    fn put(ctx: *anyopaque, _: std.Io, url: []const u8, _: std.Io.File, _: u64, _: u64, _: ?[]const u8, _: storage.Control) storage.Error!storage.PutResult {
        const s: *SlowSigner = @ptrCast(@alignCast(ctx));
        var result: storage.PutResult = .{ .status = s.status(url) };
        result.etag[0] = 'e';
        result.etag_len = 1;
        return result;
    }
    fn get(ctx: *anyopaque, _: std.Io, url: []const u8, _: std.Io.File, _: u64, _: storage.Control) storage.Error!u16 {
        const s: *SlowSigner = @ptrCast(@alignCast(ctx));
        return s.status(url);
    }
    /// Makes the harness talk to this server, on real threads.
    fn attach(s: *SlowSigner, h: *Harness) void {
        h.session.transport = .{ .ctx = s, .sendFn = send };
        h.api.transport = h.session.transport;
        h.manager.store = .{ .ctx = s, .putFn = put, .getFn = get };
        h.manager.spawn = Stress.spawn;
        s.manager = &h.manager;
    }
};

test "files whose address is known are downloaded while another file waits for its own" {
    for ([_]SlowSigner.Why{ .left_out, .expired }) |why| {
        var h: Harness = undefined;
        try h.init(&.{});
        defer h.deinit();
        var server: SlowSigner = .{ .why = why, .others = 60 };
        server.attach(&h);
        h.manager.max_runners = 1;
        try h.tmp.dir.createDirPath(testing.io, "dest");
        const dest = try h.path("dest");
        defer testing.allocator.free(dest);
        const id = try h.manager.startDownload("proj1", null, "Docs", dest);
        try Stress.join();
        try testing.expect(server.overlapped.load(.acquire));
        try testing.expectEqual(Status.done, h.job(id).status);
        try testing.expectEqual(@as(u32, 61), h.job(id).files_done.load(.acquire));
        // The addresses are still asked for together, and only once.
        try testing.expectEqual(@as(u32, if (why == .left_out) 2 else 1), server.batches.load(.acquire));
    }
}

test "the parts of a cut keep going while the address of one is signed again" {
    var h: Harness = undefined;
    try h.init(&.{});
    defer h.deinit();
    var server: SlowSigner = .{ .why = .expired, .others = 9 };
    server.attach(&h);
    const id = try startCut(&h, 10 * 64 * multipart.mib);
    try Stress.join();
    try testing.expect(server.overlapped.load(.acquire));
    try testing.expectEqual(Status.done, h.job(id).status);
}

/// Answers from any number of threads at once, and drops one request in five.
const BusyServer = struct {
    asked: std.atomic.Value(u32) = .init(0),
    got: std.atomic.Value(u32) = .init(0),

    const folder = manifest: {
        var files: []const u8 = "";
        var urls: []const u8 = "";
        for (0..8) |i| {
            const comma = if (i == 0) "" else ",";
            files = files ++ std.fmt.comptimePrint("{s}{{\"assetId\":\"a{d}\",\"path\":\"{d}.txt\",\"size\":1}}", .{ comma, i, i });
            urls = urls ++ std.fmt.comptimePrint("{s}{{\"assetId\":\"a{d}\",\"url\":\"https://storage.test/g\"}}", .{ comma, i });
        }
        break :manifest .{
            .manifest = "{\"status\":\"success\",\"value\":{\"name\":\"Docs\",\"folders\":[],\"files\":[" ++ files ++ "],\"totalBytes\":8}}",
            .urls = "{\"status\":\"success\",\"value\":[" ++ urls ++ "]}",
        };
    };

    fn transport(b: *BusyServer) transport_mod.Transport {
        return .{ .ctx = b, .sendFn = send };
    }
    fn send(ctx: *anyopaque, gpa: Allocator, req: transport_mod.Request) transport_mod.Error!transport_mod.Response {
        const b: *BusyServer = @ptrCast(@alignCast(ctx));
        if (std.mem.endsWith(u8, req.url, "/token")) return .{ .status = 200, .body = try gpa.dupe(u8, token_reply) };
        if (b.asked.fetchAdd(1, .monotonic) % 5 == 4) return error.NetworkFailure;
        const replies = [_][2][]const u8{
            .{ "\"projectAssetActions:begin\"", "{\"status\":\"success\",\"value\":{\"assetId\":\"a\",\"url\":\"https://storage.test/p\"}}" },
            .{ "\"projectAssets:folderManifest\"", folder.manifest },
            .{ "\"projectAssetActions:downloadUrls\"", folder.urls },
            .{ "\"projectAssetActions:download\"", "{\"status\":\"success\",\"value\":{\"url\":\"https://storage.test/g\"}}" },
        };
        const reply = for (replies) |r| {
            if (std.mem.indexOf(u8, req.body orelse "", r[0]) != null) break r[1];
        } else ok_null;
        return .{ .status = 200, .body = try gpa.dupe(u8, reply) };
    }

    fn backend(b: *BusyServer) storage.Backend {
        return .{ .ctx = b, .putFn = put, .getFn = get };
    }
    fn put(_: *anyopaque, _: std.Io, _: []const u8, _: std.Io.File, _: u64, length: u64, _: ?[]const u8, ctl: storage.Control) storage.Error!storage.PutResult {
        if (ctl.cancelled()) return error.Cancelled;
        ctl.progress(@intCast(length));
        return .{ .status = 200 };
    }
    fn get(ctx: *anyopaque, _: std.Io, _: []const u8, _: std.Io.File, _: u64, ctl: storage.Control) storage.Error!u16 {
        const b: *BusyServer = @ptrCast(@alignCast(ctx));
        if (ctl.cancelled()) return error.Cancelled;
        return switch (b.got.fetchAdd(1, .monotonic) % 7) {
            3 => 403, // signed too long ago
            5 => 410,
            else => 200,
        };
    }
};

/// What the page last heard about each job.
const LastSeen = struct {
    /// Indexed by job id. Written under the manager's emit lock only.
    terminal: [all_stress_jobs + 1]bool = @splat(false),

    fn sink(l: *LastSeen) Sink {
        return .{ .ctx = l, .onUpdate = on };
    }
    fn on(ctx: ?*anyopaque, view: *const View) void {
        const l: *LastSeen = @ptrCast(@alignCast(ctx.?));
        l.terminal[view.id] = !std.mem.eql(u8, view.status, "queued") and !std.mem.eql(u8, view.status, "running");
    }
};

const stress_jobs = 2000;
const stress_downloads = 300;
const all_stress_jobs = stress_jobs + stress_downloads;

const Stress = struct {
    var live: std.atomic.Value(u32) = .init(0);
    var stop: std.atomic.Value(bool) = .init(false);

    fn spawn(m: *Manager) bool {
        _ = live.fetchAdd(1, .acq_rel);
        const t = std.Thread.spawn(.{}, runner, .{m}) catch {
            _ = live.fetchSub(1, .acq_rel);
            return false;
        };
        t.detach();
        return true;
    }
    fn runner(m: *Manager) void {
        m.runnerLoop();
        _ = live.fetchSub(1, .acq_rel);
    }
    fn add(m: *Manager, paths: []const []const u8) void {
        for (0..stress_jobs / 2) |_| _ = m.startUpload("proj1", null, paths, "files") catch return;
    }
    fn addDownloads(m: *Manager, dest: []const u8) void {
        for (0..stress_downloads) |_| _ = m.startDownload("proj1", null, "Docs", dest) catch return;
    }
    /// Waits for every runner to end.
    fn join() !void {
        while (live.load(.acquire) > 0) try testing.io.sleep(.fromMilliseconds(1), .awake);
    }
    fn list(m: *Manager) void {
        while (!stop.load(.acquire)) {
            var arena: std.heap.ArenaAllocator = .init(testing.allocator);
            defer arena.deinit();
            _ = m.snapshot(arena.allocator()) catch return;
        }
    }
    fn control(m: *Manager) void {
        var id: u32 = 1;
        while (!stop.load(.acquire)) : (id = id % all_stress_jobs + 1) {
            m.retry(id) catch {};
            if (id % 7 == 0) m.cancel(id) catch {};
        }
    }
    fn clear(m: *Manager) void {
        while (!stop.load(.acquire)) {
            // Long enough for the list to grow in between.
            testing.io.sleep(.fromMilliseconds(2), .awake) catch return;
            m.clearFinished();
        }
    }
};

test "adding, listing, cancelling, retrying and clearing at once keeps every job alive while it is used" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try token_store.save(testing.io, tmp.dir, fake_refresh);
    var server: BusyServer = .{};
    var session = try session_mod.Session.init(testing.allocator, testing.io, server.transport(), "https://cutroom.test", tmp.dir);
    defer session.deinit();
    try session.load();
    var api: api_mod.Api = .{ .gpa = testing.allocator, .session = &session, .transport = server.transport() };
    var seen: LastSeen = .{};
    var m = Manager.init(testing.allocator, testing.io, &api, server.backend(), seen.sink(), Stress.spawn, 4);
    m.retry_sleep = false;

    const root = try tmp.dir.realPathFileAlloc(testing.io, ".", testing.allocator);
    defer testing.allocator.free(root);
    var paths: [3][]const u8 = undefined;
    for ([_][]const u8{ "1.txt", "2.txt", "3.txt" }, &paths) |name, *path| {
        try tmp.dir.writeFile(testing.io, .{ .sub_path = name, .data = "1" });
        path.* = try std.fs.path.join(testing.allocator, &.{ root, name });
    }
    defer for (paths) |path| testing.allocator.free(path);

    try tmp.dir.createDirPath(testing.io, "dest");
    const dest = try std.fs.path.join(testing.allocator, &.{ root, "dest" });
    defer testing.allocator.free(dest);

    Stress.stop.store(false, .release);
    const adders = [_]std.Thread{
        try std.Thread.spawn(.{}, Stress.add, .{ &m, &paths }),
        try std.Thread.spawn(.{}, Stress.add, .{ &m, &paths }),
        try std.Thread.spawn(.{}, Stress.addDownloads, .{ &m, dest }),
    };
    const others = [_]std.Thread{
        try std.Thread.spawn(.{}, Stress.list, .{&m}),
        try std.Thread.spawn(.{}, Stress.control, .{&m}),
        try std.Thread.spawn(.{}, Stress.control, .{&m}),
        try std.Thread.spawn(.{}, Stress.clear, .{&m}),
    };
    for (adders) |t| t.join();
    Stress.stop.store(true, .release);
    for (others) |t| t.join();
    try Stress.join();

    // Everything ended, nobody is still counted as running, and the last thing
    // the page heard about every job is how it ended.
    try testing.expectEqual(@as(usize, 0), m.runners);
    try testing.expectEqual(@as(u32, all_stress_jobs + 1), m.next_id);
    for (m.jobs.items) |job| {
        try testing.expect(job.status != .queued and job.status != .running);
        try testing.expectEqual(@as(u32, 1), job.refs); // the list's own
    }
    for (seen.terminal[1..]) |terminal| try testing.expect(terminal);
    m.clearFinished();
    try testing.expectEqual(@as(usize, 0), m.jobs.items.len);
    m.deinit();
}
