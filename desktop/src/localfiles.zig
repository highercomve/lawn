//! What to upload: files and folders the person picked or dropped, expanded
//! into a flat list of files that each remember the folders they sit in
//! ("Footage/Day 1/A001.mov" -> dirs ["Footage", "Day 1"]), the way the web
//! app's `collectFiles.ts` does for a picked folder.

const std = @import("std");
const Allocator = std.mem.Allocator;

pub const LocalFile = struct {
    /// Where to read it.
    path: []const u8,
    /// The folders it sits in, relative to what was picked (starting with the
    /// picked folder's own name).
    dirs: []const []const u8,
    name: []const u8,
    size: u64,
};

pub const max_files: usize = 100_000;

pub const Scan = struct {
    arena: std.heap.ArenaAllocator,
    files: []const LocalFile,
    /// Zero-length files: the server refuses them.
    empty: u32,
    /// Links, devices, sockets and names that aren't valid UTF-8.
    unsupported: u32,
    total_bytes: u64,

    pub fn deinit(s: *Scan) void {
        s.arena.deinit();
    }
};

pub const ScanError = Allocator.Error || error{
    /// A picked path doesn't exist or can't be read.
    PathUnreadable,
    TooManyFiles,
};

/// A failure to look at a picked path: memory stays memory, the rest is "unreadable".
fn ioError(err: anytype) ScanError {
    if (@as(anyerror, err) == error.OutOfMemory) return error.OutOfMemory;
    return error.PathUnreadable;
}

fn isJunk(name: []const u8) bool {
    return std.mem.eql(u8, name, ".DS_Store") or std.mem.eql(u8, name, "Thumbs.db") or std.mem.eql(u8, name, "desktop.ini");
}

/// Expands picked paths (absolute) into files.
pub fn scan(gpa: Allocator, io: std.Io, paths: []const []const u8) ScanError!Scan {
    var arena: std.heap.ArenaAllocator = .init(gpa);
    errdefer arena.deinit();
    const a = arena.allocator();

    var files: std.ArrayList(LocalFile) = .empty;
    var empty: u32 = 0;
    var unsupported: u32 = 0;
    var total: u64 = 0;
    const cwd = std.Io.Dir.cwd();

    for (paths) |picked| {
        const stat = cwd.statFile(io, picked, .{}) catch |err| return ioError(err);
        switch (stat.kind) {
            .file => {
                const name = std.fs.path.basename(picked);
                if (!std.unicode.utf8ValidateSlice(name)) {
                    unsupported += 1;
                    continue;
                }
                if (isJunk(name)) continue;
                if (stat.size == 0) {
                    empty += 1;
                    continue;
                }
                if (files.items.len >= max_files) return error.TooManyFiles;
                try files.append(a, .{ .path = try a.dupe(u8, picked), .dirs = &.{}, .name = try a.dupe(u8, name), .size = stat.size });
                total += stat.size;
            },
            .directory => {
                const top = std.fs.path.basename(picked);
                if (!std.unicode.utf8ValidateSlice(top) or top.len == 0) {
                    unsupported += 1;
                    continue;
                }
                var dir = cwd.openDir(io, picked, .{ .iterate = true }) catch |err| return ioError(err);
                defer dir.close(io);
                var walker = try dir.walk(gpa);
                defer walker.deinit();
                while (walker.next(io) catch |err| return ioError(err)) |entry| {
                    if (entry.kind != .file) {
                        if (entry.kind != .directory) unsupported += 1;
                        continue;
                    }
                    if (isJunk(entry.basename)) continue;
                    if (!std.unicode.utf8ValidateSlice(entry.path)) {
                        unsupported += 1;
                        continue;
                    }
                    const file_stat = entry.dir.statFile(io, entry.basename, .{}) catch |err| {
                        // A file that vanished or can't be read is skipped; running out of memory is not.
                        if (@as(anyerror, err) == error.OutOfMemory) return error.OutOfMemory;
                        unsupported += 1;
                        continue;
                    };
                    if (file_stat.size == 0) {
                        empty += 1;
                        continue;
                    }
                    if (files.items.len >= max_files) return error.TooManyFiles;

                    var dirs: std.ArrayList([]const u8) = .empty;
                    try dirs.append(a, try a.dupe(u8, top));
                    var parts = std.mem.splitScalar(u8, entry.path, std.fs.path.sep);
                    var pending: ?[]const u8 = parts.next();
                    while (pending) |part| {
                        const next = parts.next();
                        if (next != null) try dirs.append(a, try a.dupe(u8, part));
                        pending = next;
                    }
                    try files.append(a, .{
                        .path = try std.fs.path.join(a, &.{ picked, entry.path }),
                        .dirs = try dirs.toOwnedSlice(a),
                        .name = try a.dupe(u8, entry.basename),
                        .size = file_stat.size,
                    });
                    total += file_stat.size;
                }
            },
            else => unsupported += 1,
        }
    }
    return .{ .arena = arena, .files = try files.toOwnedSlice(a), .empty = empty, .unsupported = unsupported, .total_bytes = total };
}

// ---------------------------------------------------------------- tests

const testing = std.testing;

fn writeSample(io: std.Io, dir: std.Io.Dir) !void {
    try dir.createDirPath(io, "Footage/Day 1");
    try dir.createDirPath(io, "Footage/Day 2");
    try dir.writeFile(io, .{ .sub_path = "Footage/Day 1/A001.mov", .data = "aaaa" });
    try dir.writeFile(io, .{ .sub_path = "Footage/Day 2/A002.mov", .data = "bbbbbb" });
    try dir.writeFile(io, .{ .sub_path = "Footage/notes.txt", .data = "n" });
    try dir.writeFile(io, .{ .sub_path = "Footage/empty.txt", .data = "" });
    try dir.writeFile(io, .{ .sub_path = "Footage/.DS_Store", .data = "junk" });
    try dir.writeFile(io, .{ .sub_path = "lonely.pdf", .data = "pdf" });
}

fn containsFile(s: Scan, name: []const u8, dirs: []const []const u8) bool {
    for (s.files) |f| {
        if (!std.mem.eql(u8, f.name, name) or f.dirs.len != dirs.len) continue;
        var same = true;
        for (dirs, f.dirs) |want, got| {
            if (!std.mem.eql(u8, want, got)) same = false;
        }
        if (same) return true;
    }
    return false;
}

test "a picked folder keeps its structure, a picked file has none" {
    const io = testing.io;
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try writeSample(io, tmp.dir);
    const root = try tmp.dir.realPathFileAlloc(io, ".", testing.allocator);
    defer testing.allocator.free(root);
    const footage = try std.fs.path.join(testing.allocator, &.{ root, "Footage" });
    defer testing.allocator.free(footage);
    const lonely = try std.fs.path.join(testing.allocator, &.{ root, "lonely.pdf" });
    defer testing.allocator.free(lonely);

    var s = try scan(testing.allocator, io, &.{ footage, lonely });
    defer s.deinit();
    try testing.expectEqual(@as(usize, 4), s.files.len);
    try testing.expectEqual(@as(u32, 1), s.empty);
    try testing.expectEqual(@as(u64, 4 + 6 + 1 + 3), s.total_bytes);
    try testing.expect(containsFile(s, "A001.mov", &.{ "Footage", "Day 1" }));
    try testing.expect(containsFile(s, "A002.mov", &.{ "Footage", "Day 2" }));
    try testing.expect(containsFile(s, "notes.txt", &.{"Footage"}));
    try testing.expect(containsFile(s, "lonely.pdf", &.{}));
    for (s.files) |f| try testing.expect(std.fs.path.isAbsolute(f.path));
}

test "a path that doesn't exist is reported, not skipped" {
    try testing.expectError(error.PathUnreadable, scan(testing.allocator, testing.io, &.{"/definitely/not/here/cutroom-test"}));
}

test "symbolic links are not followed" {
    const io = testing.io;
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.createDirPath(io, "d");
    try tmp.dir.writeFile(io, .{ .sub_path = "secret.txt", .data = "secret" });
    tmp.dir.symLink(io, "../secret.txt", "d/link.txt", .{}) catch return error.SkipZigTest;
    const root = try tmp.dir.realPathFileAlloc(io, "d", testing.allocator);
    defer testing.allocator.free(root);
    var s = try scan(testing.allocator, io, &.{root});
    defer s.deinit();
    try testing.expectEqual(@as(usize, 0), s.files.len);
    try testing.expectEqual(@as(u32, 1), s.unsupported);
}

fn scanOnce(gpa: Allocator, root: []const u8) !void {
    var s = try scan(gpa, testing.io, &.{root});
    s.deinit();
}

test "scan survives every allocation failure" {
    const io = testing.io;
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try writeSample(io, tmp.dir);
    const root = try tmp.dir.realPathFileAlloc(io, "Footage", testing.allocator);
    defer testing.allocator.free(root);
    try testing.checkAllAllocationFailures(testing.allocator, scanOnce, .{root});
}
