//! Turning names the server sent into paths we are willing to write.
//!
//! Folder and file names in a project drive are data from a server, so they
//! are treated as hostile: a name is one path segment or it is refused. What
//! is refused outright, on every platform: empty names, `.` and `..`, any `/`
//! or `\`, NUL and control characters. Names that are only awkward on one
//! platform (Windows device names such as `CON` or `nul.txt`, trailing dots
//! and spaces, `<>:"|?*`) are rewritten instead, so a file that was legal
//! where it was created is still downloaded, safely. Names that end up the
//! same in one directory (including case-only differences on Windows and
//! macOS) get " (1)", " (2)" ... and nothing is ever overwritten.

const std = @import("std");
const builtin = @import("builtin");
const Allocator = std.mem.Allocator;

pub const Platform = struct {
    /// Rewrite names Windows can't hold.
    windows_names: bool,
    /// Two names that differ only in case are the same file.
    case_insensitive: bool,
    /// What joins segments in the paths this plan produces.
    sep: u8,

    pub const native: Platform = forOs(builtin.os.tag);

    pub fn forOs(os: std.Target.Os.Tag) Platform {
        return switch (os) {
            .windows => .{ .windows_names = true, .case_insensitive = true, .sep = '\\' },
            .macos => .{ .windows_names = false, .case_insensitive = true, .sep = '/' },
            else => .{ .windows_names = false, .case_insensitive = false, .sep = '/' },
        };
    }
};

pub const UnsafeName = error{UnsafeName};

/// True when `name` can't be used as a path segment on any platform.
pub fn isUnsafe(name: []const u8) bool {
    if (name.len == 0) return true;
    if (std.mem.eql(u8, name, ".") or std.mem.eql(u8, name, "..")) return true;
    for (name) |c| {
        if (c == '/' or c == '\\' or c < 0x20 or c == 0x7f) return true;
    }
    return !std.unicode.utf8ValidateSlice(name);
}

const reserved_stems = [_][]const u8{ "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$" };

fn isReservedWindowsName(name: []const u8) bool {
    // The device name is what comes before the first dot: "nul.txt" is NUL.
    const stem_end = std.mem.indexOfScalar(u8, name, '.') orelse name.len;
    var stem = name[0..stem_end];
    stem = std.mem.trimEnd(u8, stem, " ");
    for (reserved_stems) |r| if (std.ascii.eqlIgnoreCase(stem, r)) return true;
    if (stem.len == 4 and (std.ascii.startsWithIgnoreCase(stem, "COM") or std.ascii.startsWithIgnoreCase(stem, "LPT"))) {
        return stem[3] >= '0' and stem[3] <= '9';
    }
    return false;
}

/// One validated path segment, owned by `gpa`. On Windows, names that the
/// platform can't hold are rewritten; see the module comment.
pub fn safeSegment(gpa: Allocator, raw: []const u8, platform: Platform) (UnsafeName || Allocator.Error)![]u8 {
    if (isUnsafe(raw)) return error.UnsafeName;
    if (!platform.windows_names) return gpa.dupe(u8, raw);

    var out: std.ArrayList(u8) = .empty;
    errdefer out.deinit(gpa);
    try out.ensureTotalCapacity(gpa, raw.len + 1);
    for (raw) |c| {
        out.appendAssumeCapacity(switch (c) {
            '<', '>', ':', '"', '|', '?', '*' => '_',
            else => c,
        });
    }
    // Windows drops trailing dots and spaces, which would make two names one.
    while (out.items.len > 0 and (out.items[out.items.len - 1] == '.' or out.items[out.items.len - 1] == ' ')) {
        out.items.len -= 1;
    }
    if (out.items.len == 0) try out.append(gpa, '_');
    if (isReservedWindowsName(out.items)) try out.insertSlice(gpa, 0, "_");
    return out.toOwnedSlice(gpa);
}

/// `name` with " (n)" before its extension: "report.pdf" -> "report (1).pdf",
/// ".bashrc" -> ".bashrc (1)". Owned by `gpa`.
pub fn withSuffix(gpa: Allocator, name: []const u8, n: u32) Allocator.Error![]u8 {
    const dot = std.mem.lastIndexOfScalar(u8, name, '.');
    if (dot) |d| {
        if (d > 0 and name.len - d <= 17) {
            return std.fmt.allocPrint(gpa, "{s} ({d}){s}", .{ name[0..d], n, name[d..] });
        }
    }
    return std.fmt.allocPrint(gpa, "{s} ({d})", .{ name, n });
}

// ---------------------------------------------------------------- plan

pub const ManifestFile = struct {
    assetId: []const u8,
    /// Relative to the downloaded folder, segments joined by "/".
    path: []const u8,
    size: u64,
};

/// `projectAssets:folderManifest`'s reply.
pub const Manifest = struct {
    name: []const u8,
    folders: []const []const u8 = &.{},
    files: []const ManifestFile = &.{},
    totalBytes: u64 = 0,
};

pub const PlannedFile = struct {
    asset_id: []const u8,
    /// Relative to the root folder, joined with `Platform.sep`.
    rel: []const u8,
    size: u64,
};

pub const Skipped = struct { path: []const u8, why: []const u8 };

/// Where everything of a downloaded folder will go. All strings live in `arena`.
pub const Plan = struct {
    arena: std.heap.ArenaAllocator,
    /// The name of the folder to create inside the chosen one.
    root: []const u8,
    /// Directories to create under the root, parents before children.
    dirs: []const []const u8,
    files: []const PlannedFile,
    skipped: []const Skipped,

    pub fn deinit(p: *Plan) void {
        p.arena.deinit();
    }
};

/// The root folder's name: it comes from a project or folder name, which may
/// hold anything, so it is repaired rather than refused.
pub fn rootName(gpa: Allocator, raw: []const u8, platform: Platform) Allocator.Error![]u8 {
    var cleaned: std.ArrayList(u8) = .empty;
    defer cleaned.deinit(gpa);
    for (raw) |c| try cleaned.append(gpa, if (c == '/' or c == '\\' or c < 0x20 or c == 0x7f) '-' else c);
    var text: []const u8 = std.mem.trim(u8, cleaned.items, " ");
    if (!std.unicode.utf8ValidateSlice(text)) text = "";
    if (text.len == 0 or std.mem.eql(u8, text, ".") or std.mem.eql(u8, text, "..")) text = "cutroom download";
    return safeSegment(gpa, text, platform) catch |err| switch (err) {
        error.OutOfMemory => error.OutOfMemory,
        error.UnsafeName => gpa.dupe(u8, "cutroom download"),
    };
}

const Builder = struct {
    a: Allocator,
    platform: Platform,
    /// Original directory path ("A/B") -> its sanitized relative path, or null if refused.
    dir_map: std.StringHashMapUnmanaged(?[]const u8) = .empty,
    /// Every relative path already used (lowercased when case-insensitive),
    /// and the number to try first for the next file of that name.
    taken: std.StringHashMapUnmanaged(u32) = .empty,
    dirs: std.ArrayList([]const u8) = .empty,
    files: std.ArrayList(PlannedFile) = .empty,
    skipped: std.ArrayList(Skipped) = .empty,

    fn key(b: *Builder, rel: []const u8) Allocator.Error![]const u8 {
        if (!b.platform.case_insensitive) return rel;
        const lower = try b.a.alloc(u8, rel.len);
        for (rel, 0..) |c, i| lower[i] = std.ascii.toLower(c);
        return lower;
    }

    /// `parent` + name, made unique among everything planned so far.
    fn claim(b: *Builder, parent: []const u8, name: []const u8) Allocator.Error![]const u8 {
        const plain = try b.join(parent, name);
        const plain_key = try b.key(plain);
        const first = try b.taken.getOrPut(b.a, plain_key);
        if (!first.found_existing) {
            first.value_ptr.* = 1;
            return plain;
        }
        // Go on from the last number given: starting over would try, and keep
        // in the plan's arena, every name before it for each file.
        var n = first.value_ptr.*;
        while (true) : (n += 1) {
            const rel = try b.join(parent, try withSuffix(b.a, name, n));
            const slot = try b.taken.getOrPut(b.a, try b.key(rel));
            if (slot.found_existing) continue;
            slot.value_ptr.* = 1;
            b.taken.getPtr(plain_key).?.* = n + 1;
            return rel;
        }
    }

    fn join(b: *Builder, parent: []const u8, name: []const u8) Allocator.Error![]const u8 {
        if (parent.len == 0) return name;
        return std.fmt.allocPrint(b.a, "{s}{c}{s}", .{ parent, b.platform.sep, name });
    }

    /// The sanitized path of the directory `orig` ("A/B"), creating it (and
    /// its parents) in the plan. Null when a segment is refused.
    fn resolveDir(b: *Builder, orig: []const u8) Allocator.Error!?[]const u8 {
        if (orig.len == 0) return "";
        if (b.dir_map.get(orig)) |known| return known;
        if (orig[0] == '/') {
            // Absolute: manifests never produce these, so it is hostile or broken.
            try b.dir_map.put(b.a, orig, null);
            return null;
        }
        const cut = std.mem.lastIndexOfScalar(u8, orig, '/');
        const parent_orig = if (cut) |c| orig[0..c] else "";
        const leaf = if (cut) |c| orig[c + 1 ..] else orig;
        const result: ?[]const u8 = blk: {
            const parent_rel = (try b.resolveDir(parent_orig)) orelse break :blk null;
            const seg = safeSegment(b.a, leaf, b.platform) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                error.UnsafeName => break :blk null,
            };
            const rel = try b.claim(parent_rel, seg);
            try b.dirs.append(b.a, rel);
            break :blk rel;
        };
        try b.dir_map.put(b.a, orig, result);
        return result;
    }
};

/// Maps a folder manifest from the server to local paths. Only memory can
/// make this fail; unsafe names are collected in `skipped`.
pub fn plan(gpa: Allocator, manifest: Manifest, platform: Platform) Allocator.Error!Plan {
    var arena: std.heap.ArenaAllocator = .init(gpa);
    errdefer arena.deinit();
    const a = arena.allocator();
    var b: Builder = .{ .a = a, .platform = platform };

    const root = try rootName(a, manifest.name, platform);

    for (manifest.folders) |folder| {
        if ((try b.resolveDir(folder)) == null) {
            try b.skipped.append(a, .{ .path = try a.dupe(u8, folder), .why = "the folder name isn't safe to create on this computer" });
        }
    }
    for (manifest.files) |file| {
        if (file.path.len > 0 and file.path[0] == '/') {
            try b.skipped.append(a, .{ .path = try a.dupe(u8, file.path), .why = "its path is absolute" });
            continue;
        }
        const cut = std.mem.lastIndexOfScalar(u8, file.path, '/');
        const dir_orig = if (cut) |c| file.path[0..c] else "";
        const leaf = if (cut) |c| file.path[c + 1 ..] else file.path;
        const dir_rel = (try b.resolveDir(dir_orig)) orelse {
            try b.skipped.append(a, .{ .path = try a.dupe(u8, file.path), .why = "it is inside a folder whose name isn't safe" });
            continue;
        };
        const seg = safeSegment(a, leaf, platform) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            error.UnsafeName => {
                try b.skipped.append(a, .{ .path = try a.dupe(u8, file.path), .why = "the file name isn't safe to create on this computer" });
                continue;
            },
        };
        const rel = try b.claim(dir_rel, seg);
        try b.files.append(a, .{ .asset_id = try a.dupe(u8, file.assetId), .rel = rel, .size = file.size });
    }

    return .{
        .arena = arena,
        .root = root,
        .dirs = try b.dirs.toOwnedSlice(a),
        .files = try b.files.toOwnedSlice(a),
        .skipped = try b.skipped.toOwnedSlice(a),
    };
}

// ---------------------------------------------------------------- tests

const testing = std.testing;
const posix: Platform = .{ .windows_names = false, .case_insensitive = false, .sep = '/' };
const win: Platform = .{ .windows_names = true, .case_insensitive = true, .sep = '\\' };
const mac: Platform = .{ .windows_names = false, .case_insensitive = true, .sep = '/' };

fn expectSegment(platform: Platform, raw: []const u8, want: []const u8) !void {
    const got = try safeSegment(testing.allocator, raw, platform);
    defer testing.allocator.free(got);
    try testing.expectEqualStrings(want, got);
}

test "traversal, separators, NUL and control characters are refused everywhere" {
    const bad = [_][]const u8{
        "",            ".",           "..",        "../x",       "a/b",     "a\\b",              "/etc/passwd", "\\\\server\\share", "C:\\x\\..\\y",
        "nul\x00byte", "line\nbreak", "tab\there", "esc\x1b[0m", "del\x7f", "\xff\xfe-not-utf8",
    };
    for ([_]Platform{ posix, win, mac }) |p| {
        for (bad) |name| {
            try testing.expectError(error.UnsafeName, safeSegment(testing.allocator, name, p));
        }
    }
}

test "ordinary names, including dots and unicode, pass untouched on POSIX" {
    for ([_][]const u8{ "report.pdf", ".hidden", "..hidden", "a...b", "trailing.", "trailing ", "Día 1 — cámara A.mov", "CON", "a:b", "what?.txt" }) |name| {
        try expectSegment(posix, name, name);
    }
}

test "Windows: forbidden characters, trailing dots and spaces, and device names are rewritten" {
    try expectSegment(win, "a<b>c:d\"e|f?g*h.txt", "a_b_c_d_e_f_g_h.txt");
    try expectSegment(win, "report. ", "report");
    try expectSegment(win, "...", "_");
    try expectSegment(win, "CON", "_CON");
    try expectSegment(win, "con", "_con");
    try expectSegment(win, "Nul.txt", "_Nul.txt");
    try expectSegment(win, "COM1", "_COM1");
    try expectSegment(win, "com9.log", "_com9.log");
    try expectSegment(win, "LPT3", "_LPT3");
    try expectSegment(win, "COM0", "_COM0");
    try expectSegment(win, "CONIN$", "_CONIN$");
    try expectSegment(win, "COM", "COM");
    try expectSegment(win, "COM10", "COM10");
    try expectSegment(win, "console.txt", "console.txt");
    try expectSegment(win, "ok name.mov", "ok name.mov");
}

test "withSuffix keeps the extension" {
    const gpa = testing.allocator;
    const cases = [_]struct { in: []const u8, out: []const u8 }{
        .{ .in = "report.pdf", .out = "report (1).pdf" },
        .{ .in = ".bashrc", .out = ".bashrc (1)" },
        .{ .in = "noext", .out = "noext (1)" },
        .{ .in = "a.tar.gz", .out = "a.tar (1).gz" },
    };
    for (cases) |c| {
        const got = try withSuffix(gpa, c.in, 1);
        defer gpa.free(got);
        try testing.expectEqualStrings(c.out, got);
    }
}

test "rootName repairs instead of refusing" {
    const gpa = testing.allocator;
    const cases = [_]struct { in: []const u8, out: []const u8 }{
        .{ .in = "Acme / Spring campaign assets", .out = "Acme - Spring campaign assets" },
        .{ .in = "..", .out = "cutroom download" },
        .{ .in = "", .out = "cutroom download" },
        .{ .in = "  Raw footage  ", .out = "Raw footage" },
        .{ .in = "a\\b", .out = "a-b" },
    };
    for (cases) |c| {
        const got = try rootName(gpa, c.in, posix);
        defer gpa.free(got);
        try testing.expectEqualStrings(c.out, got);
    }
    const got = try rootName(gpa, "NUL", win);
    defer gpa.free(got);
    try testing.expectEqualStrings("_NUL", got);
}

const sample_manifest: Manifest = .{
    .name = "Spring campaign",
    .folders = &.{ "Footage", "Footage/Day 1", "Footage/Day 2", "Stills" },
    .files = &.{
        .{ .assetId = "a1", .path = "brief.pdf", .size = 10 },
        .{ .assetId = "a2", .path = "Footage/Day 1/A001.mov", .size = 2000 },
        .{ .assetId = "a3", .path = "Footage/Day 2/A002.mov", .size = 3000 },
        .{ .assetId = "a4", .path = "Stills/hero.png", .size = 40 },
    },
    .totalBytes = 5050,
};

test "plan keeps the structure and joins with the platform separator" {
    var p = try plan(testing.allocator, sample_manifest, posix);
    defer p.deinit();
    try testing.expectEqualStrings("Spring campaign", p.root);
    try testing.expectEqual(@as(usize, 4), p.dirs.len);
    try testing.expectEqualStrings("Footage", p.dirs[0]);
    try testing.expectEqualStrings("Footage/Day 1", p.dirs[1]);
    try testing.expectEqual(@as(usize, 4), p.files.len);
    try testing.expectEqualStrings("brief.pdf", p.files[0].rel);
    try testing.expectEqualStrings("Footage/Day 1/A001.mov", p.files[1].rel);
    try testing.expectEqualStrings("a2", p.files[1].asset_id);
    try testing.expectEqual(@as(u64, 2000), p.files[1].size);
    try testing.expectEqual(@as(usize, 0), p.skipped.len);

    var w = try plan(testing.allocator, sample_manifest, win);
    defer w.deinit();
    try testing.expectEqualStrings("Footage\\Day 1\\A001.mov", w.files[1].rel);
    try testing.expectEqualStrings("Footage\\Day 1", w.dirs[1]);
}

test "plan never lets a hostile manifest leave the root" {
    const hostile: Manifest = .{
        .name = "../../etc",
        .folders = &.{ "ok", "../escape", "ok/../../escape2", "/abs", "a\\b" },
        .files = &.{
            .{ .assetId = "1", .path = "../../etc/passwd", .size = 1 },
            .{ .assetId = "2", .path = "/etc/passwd", .size = 1 },
            .{ .assetId = "3", .path = "ok/../../x", .size = 1 },
            .{ .assetId = "4", .path = "ok/fine.txt", .size = 1 },
            .{ .assetId = "5", .path = "../escape/inside.txt", .size = 1 },
            .{ .assetId = "6", .path = "C:\\Windows\\system32\\x.dll", .size = 1 },
            .{ .assetId = "7", .path = "", .size = 1 },
            .{ .assetId = "8", .path = "ok//double.txt", .size = 1 },
        },
    };
    for ([_]Platform{ posix, win }) |platform| {
        var p = try plan(testing.allocator, hostile, platform);
        defer p.deinit();
        try testing.expectEqualStrings("..-..-etc", p.root);
        try testing.expectEqual(@as(usize, 1), p.files.len);
        try testing.expectEqualStrings("4", p.files[0].asset_id);
        for (p.dirs) |d| try expectContained(d);
        for (p.files) |f| try expectContained(f.rel);
        try testing.expectEqual(@as(usize, 11), p.skipped.len);
    }
}

/// A planned relative path has no empty, "." or ".." segment and isn't absolute.
fn expectContained(rel: []const u8) !void {
    try testing.expect(rel.len > 0);
    try testing.expect(rel[0] != '/' and rel[0] != '\\');
    var it = std.mem.tokenizeAny(u8, rel, "/\\");
    var n: usize = 0;
    while (it.next()) |seg| : (n += 1) {
        try testing.expect(!std.mem.eql(u8, seg, ".") and !std.mem.eql(u8, seg, ".."));
    }
    try testing.expect(n > 0);
}

test "plan numbers duplicates and case-only collisions, keeping every file" {
    const dupes: Manifest = .{
        .name = "Dupes",
        .folders = &.{ "Raw", "raw" },
        .files = &.{
            .{ .assetId = "1", .path = "Raw/take.mov", .size = 1 },
            .{ .assetId = "2", .path = "Raw/take.mov", .size = 2 },
            .{ .assetId = "3", .path = "Raw/Take.MOV", .size = 3 },
            .{ .assetId = "4", .path = "raw/take.mov", .size = 4 },
            .{ .assetId = "5", .path = "a?.txt", .size = 5 },
            .{ .assetId = "6", .path = "a_.txt", .size = 6 },
        },
    };
    var p = try plan(testing.allocator, dupes, posix);
    defer p.deinit();
    // POSIX: names differing in case are different; only the exact repeat is numbered.
    try testing.expectEqualStrings("Raw/take.mov", p.files[0].rel);
    try testing.expectEqualStrings("Raw/take (1).mov", p.files[1].rel);
    try testing.expectEqualStrings("Raw/Take.MOV", p.files[2].rel);
    try testing.expectEqualStrings("raw/take.mov", p.files[3].rel);

    var m = try plan(testing.allocator, dupes, mac);
    defer m.deinit();
    try testing.expectEqualStrings("Raw", m.dirs[0]);
    try testing.expectEqualStrings("raw (1)", m.dirs[1]);
    try testing.expectEqualStrings("Raw/take.mov", m.files[0].rel);
    try testing.expectEqualStrings("Raw/take (1).mov", m.files[1].rel);
    try testing.expectEqualStrings("Raw/Take (2).MOV", m.files[2].rel);
    // The second "raw" folder became "raw (1)", and its file follows it.
    try testing.expectEqualStrings("raw (1)/take.mov", m.files[3].rel);

    var w = try plan(testing.allocator, dupes, win);
    defer w.deinit();
    // "a?.txt" is rewritten to "a_.txt", which collides with the real "a_.txt".
    try testing.expectEqualStrings("a_.txt", w.files[4].rel);
    try testing.expectEqualStrings("a_ (1).txt", w.files[5].rel);
    var seen = std.StringHashMap(void).init(testing.allocator);
    defer seen.deinit();
    for (w.files) |f| {
        var lower: [64]u8 = undefined;
        const k = std.ascii.lowerString(lower[0..f.rel.len], f.rel);
        const slot = try seen.getOrPut(try testing.allocator.dupe(u8, k));
        if (slot.found_existing) {
            testing.allocator.free(slot.key_ptr.*);
            return error.TestUnexpectedResult;
        }
    }
    var it = seen.keyIterator();
    while (it.next()) |k| testing.allocator.free(k.*);
}

test "numbering skips names that are already taken by real files" {
    const m: Manifest = .{ .name = "R", .files = &.{
        .{ .assetId = "1", .path = "a (1).txt", .size = 1 },
        .{ .assetId = "2", .path = "a.txt", .size = 1 },
        .{ .assetId = "3", .path = "a.txt", .size = 1 },
        .{ .assetId = "4", .path = "a (1).txt", .size = 1 },
        .{ .assetId = "5", .path = "a.txt", .size = 1 },
    } };
    var p = try plan(testing.allocator, m, posix);
    defer p.deinit();
    for ([_][]const u8{ "a (1).txt", "a.txt", "a (2).txt", "a (1) (1).txt", "a (3).txt" }, p.files) |want, f| {
        try testing.expectEqualStrings(want, f.rel);
    }
}

test "planning thousands of files of one name stays small" {
    const files = try testing.allocator.alloc(ManifestFile, 2000);
    defer testing.allocator.free(files);
    @memset(files, .{ .assetId = "a", .path = "Footage/clip.mov", .size = 1 });
    var p = try plan(testing.allocator, .{ .name = "R", .files = files }, posix);
    defer p.deinit();
    try testing.expectEqualStrings("Footage/clip (1999).mov", p.files[1999].rel);
    // About a megabyte; starting the numbers over for every file took over 70 MB.
    try testing.expect(p.arena.queryCapacity() < 4 * 1024 * 1024);
}

test "plan puts files whose folder is missing from the folder list in place" {
    const odd: Manifest = .{
        .name = "Odd",
        .files = &.{.{ .assetId = "1", .path = "A/B/c.txt", .size = 1 }},
    };
    var p = try plan(testing.allocator, odd, posix);
    defer p.deinit();
    try testing.expectEqual(@as(usize, 2), p.dirs.len);
    try testing.expectEqualStrings("A", p.dirs[0]);
    try testing.expectEqualStrings("A/B", p.dirs[1]);
    try testing.expectEqualStrings("A/B/c.txt", p.files[0].rel);
}

fn planOnce(gpa: Allocator) !void {
    var p = try plan(gpa, sample_manifest, win);
    p.deinit();
}

test "plan survives every allocation failure" {
    try testing.checkAllAllocationFailures(testing.allocator, planOnce, .{});
}

fn segmentOnce(gpa: Allocator) !void {
    const s = try safeSegment(gpa, "CON.txt", win);
    gpa.free(s);
}

test "safeSegment survives every allocation failure" {
    try testing.checkAllAllocationFailures(testing.allocator, segmentOnce, .{});
}

fn rootOnce(gpa: Allocator) !void {
    const s = try rootName(gpa, "A / B", win);
    gpa.free(s);
}

test "rootName survives every allocation failure" {
    try testing.checkAllAllocationFailures(testing.allocator, rootOnce, .{});
}
