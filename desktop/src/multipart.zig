//! The arithmetic of cutroom's video uploads, ported from the web app
//! (`src/lib/uploadLimits.ts`, `src/lib/videoUpload.ts`) and the server's
//! `convex/uploadLimits.ts`: when a file is split, how big a part is, which
//! byte range a part covers, and which content types the server accepts.

const std = @import("std");
const Allocator = std.mem.Allocator;

pub const mib: u64 = 1024 * 1024;
pub const gib: u64 = 1024 * mib;

/// The server refuses video files above this.
pub const max_video_bytes: u64 = 75 * gib;
/// Files up to this go in one PUT; bigger ones are multipart.
pub const single_put_max_bytes: u64 = 256 * mib;
/// The part size the server plans with. The server's reply is authoritative.
pub const default_part_bytes: u64 = 64 * mib;
/// Parts in flight at once, across the whole file.
pub const part_concurrency: usize = 4;
/// `signUploadParts` takes at most this many part numbers per call.
pub const max_sign_batch: usize = 20;
/// S3 allows 10,000 parts.
pub const max_parts: u64 = 10_000;
/// Attempts per part before the upload is reported as failed (and can be retried).
pub const max_part_attempts: u32 = 4;
pub const retry_base_delay_ms: u64 = 500;

pub fn usesMultipart(file_size: u64) bool {
    return file_size > single_put_max_bytes;
}

pub fn isTooLarge(file_size: u64) bool {
    return file_size > max_video_bytes;
}

pub const PlanError = error{
    EmptyFile,
    InvalidPartSize,
    TooManyParts,
    /// The server's part count doesn't cover the file with its part size.
    PlanMismatch,
};

/// `ceil(file_size / part_bytes)`.
pub fn partCount(file_size: u64, part_bytes: u64) PlanError!u32 {
    if (file_size == 0) return error.EmptyFile;
    if (part_bytes == 0) return error.InvalidPartSize;
    const n = std.math.divCeil(u64, file_size, part_bytes) catch unreachable;
    if (n > max_parts) return error.TooManyParts;
    return @intCast(n);
}

/// Checks the plan the server returned against the file we are about to read.
pub fn validatePlan(file_size: u64, part_bytes: u64, parts: u64) PlanError!void {
    const want = try partCount(file_size, part_bytes);
    if (parts != want) return error.PlanMismatch;
}

pub const Range = struct {
    start: u64,
    end: u64,

    pub fn len(r: Range) u64 {
        return r.end - r.start;
    }
};

/// The bytes of part `part_number` (1-based), or null when the number is
/// outside the plan.
pub fn partRange(file_size: u64, part_bytes: u64, part_number: u32) ?Range {
    if (part_number == 0 or part_bytes == 0) return null;
    const start = (@as(u64, part_number) - 1) * part_bytes;
    if (start >= file_size) return null;
    return .{ .start = start, .end = @min(start + part_bytes, file_size) };
}

pub const UploadedPart = struct { partNumber: u32, etag: []const u8 };

/// Part numbers still to upload, in order, given the parts the server already
/// holds (`uploadedParts` of `initiateVideoUpload`).
pub fn pendingParts(gpa: Allocator, part_count: u32, done: []const UploadedPart) Allocator.Error![]u32 {
    var out: std.ArrayList(u32) = .empty;
    errdefer out.deinit(gpa);
    var n: u32 = 1;
    while (n <= part_count) : (n += 1) {
        var have = false;
        for (done) |d| {
            if (d.partNumber == n) {
                have = true;
                break;
            }
        }
        if (!have) try out.append(gpa, n);
    }
    return out.toOwnedSlice(gpa);
}

/// Bytes of the parts already uploaded (they count towards progress).
pub fn uploadedBytes(file_size: u64, part_bytes: u64, done: []const UploadedPart) u64 {
    var total: u64 = 0;
    for (done) |d| {
        if (partRange(file_size, part_bytes, d.partNumber)) |r| total += r.len();
    }
    return total;
}

/// S3 returns the ETag in quotes; the server wants it back and re-quotes it.
pub fn etagValue(raw: []const u8) []const u8 {
    const trimmed = std.mem.trim(u8, raw, " \t\r\n");
    return std.mem.trim(u8, trimmed, "\"");
}

/// The content type the server accepts for a video file name, or null when
/// the extension isn't one it accepts (mp4, m4v, mov, webm, mkv).
pub fn contentTypeFor(filename: []const u8) ?[]const u8 {
    const dot = std.mem.lastIndexOfScalar(u8, filename, '.') orelse return null;
    const ext = filename[dot + 1 ..];
    const table = [_]struct { ext: []const u8, mime: []const u8 }{
        .{ .ext = "mp4", .mime = "video/mp4" },
        .{ .ext = "m4v", .mime = "video/x-m4v" },
        .{ .ext = "mov", .mime = "video/quicktime" },
        .{ .ext = "webm", .mime = "video/webm" },
        .{ .ext = "mkv", .mime = "video/x-matroska" },
    };
    for (table) |t| if (std.ascii.eqlIgnoreCase(ext, t.ext)) return t.mime;
    return null;
}

/// The video's title: the file name without its extension, as the web app does
/// (`name.replace(/\.[^/.]+$/, "")`).
pub fn titleFromFilename(filename: []const u8) []const u8 {
    const dot = std.mem.lastIndexOfScalar(u8, filename, '.') orelse return filename;
    if (dot + 1 >= filename.len) return filename;
    return filename[0..dot];
}

/// A readable size: "1.5 GB".
pub fn formatBytes(buf: []u8, bytes: u64) []const u8 {
    const units = [_][]const u8{ "B", "KB", "MB", "GB", "TB" };
    var value: f64 = @floatFromInt(bytes);
    var i: usize = 0;
    while (value >= 1000 and i < units.len - 1) : (i += 1) value /= 1000;
    if (i == 0) return std.fmt.bufPrint(buf, "{d} B", .{bytes}) catch "?";
    return std.fmt.bufPrint(buf, "{d:.1} {s}", .{ value, units[i] }) catch "?";
}

// ---------------------------------------------------------------- tests

const testing = std.testing;

test "files up to 256 MiB are one PUT, bigger ones are multipart" {
    try testing.expect(!usesMultipart(1));
    try testing.expect(!usesMultipart(single_put_max_bytes));
    try testing.expect(usesMultipart(single_put_max_bytes + 1));
    try testing.expect(!isTooLarge(max_video_bytes));
    try testing.expect(isTooLarge(max_video_bytes + 1));
}

test "part count is the ceiling of size over part size" {
    try testing.expectEqual(@as(u32, 1), try partCount(1, default_part_bytes));
    try testing.expectEqual(@as(u32, 1), try partCount(default_part_bytes, default_part_bytes));
    try testing.expectEqual(@as(u32, 2), try partCount(default_part_bytes + 1, default_part_bytes));
    try testing.expectEqual(@as(u32, 5), try partCount(300 * mib, default_part_bytes));
    try testing.expectEqual(@as(u32, 1200), try partCount(max_video_bytes, default_part_bytes));
    try testing.expectError(error.EmptyFile, partCount(0, default_part_bytes));
    try testing.expectError(error.InvalidPartSize, partCount(5, 0));
    try testing.expectError(error.TooManyParts, partCount(max_parts * 10 + 1, 10));
}

test "part ranges tile the file exactly, with a short last part" {
    const size = 300 * mib;
    const n = try partCount(size, default_part_bytes);
    var covered: u64 = 0;
    var expect_start: u64 = 0;
    var p: u32 = 1;
    while (p <= n) : (p += 1) {
        const r = partRange(size, default_part_bytes, p).?;
        try testing.expectEqual(expect_start, r.start);
        try testing.expect(r.len() > 0 and r.len() <= default_part_bytes);
        covered += r.len();
        expect_start = r.end;
    }
    try testing.expectEqual(@as(u64, size), covered);
    try testing.expectEqual(@as(u64, 44 * mib), partRange(size, default_part_bytes, 5).?.len());
    try testing.expect(partRange(size, default_part_bytes, 0) == null);
    try testing.expect(partRange(size, default_part_bytes, 6) == null);
}

test "an exact multiple has no empty trailing part" {
    const size = 2 * default_part_bytes;
    try testing.expectEqual(@as(u32, 2), try partCount(size, default_part_bytes));
    try testing.expectEqual(default_part_bytes, partRange(size, default_part_bytes, 2).?.len());
    try testing.expect(partRange(size, default_part_bytes, 3) == null);
}

test "the server's plan must match the file" {
    try validatePlan(300 * mib, default_part_bytes, 5);
    try testing.expectError(error.PlanMismatch, validatePlan(300 * mib, default_part_bytes, 4));
    try testing.expectError(error.PlanMismatch, validatePlan(300 * mib, default_part_bytes, 6));
    try testing.expectError(error.InvalidPartSize, validatePlan(300 * mib, 0, 1));
}

test "pending parts skip what the server already has" {
    const gpa = testing.allocator;
    const done = [_]UploadedPart{ .{ .partNumber = 2, .etag = "a" }, .{ .partNumber = 4, .etag = "b" } };
    const pending = try pendingParts(gpa, 5, &done);
    defer gpa.free(pending);
    try testing.expectEqualSlices(u32, &.{ 1, 3, 5 }, pending);
    try testing.expectEqual(@as(u64, 2 * default_part_bytes), uploadedBytes(300 * mib, default_part_bytes, &done));
    // Part 5 is the short one.
    const last = [_]UploadedPart{.{ .partNumber = 5, .etag = "z" }};
    try testing.expectEqual(@as(u64, 44 * mib), uploadedBytes(300 * mib, default_part_bytes, &last));
}

fn pendingOnce(gpa: Allocator) !void {
    const p = try pendingParts(gpa, 12, &.{.{ .partNumber = 3, .etag = "x" }});
    gpa.free(p);
}

test "pending parts survive every allocation failure" {
    try testing.checkAllAllocationFailures(testing.allocator, pendingOnce, .{});
}

test "etags lose their quotes" {
    try testing.expectEqualStrings("abc123", etagValue("\"abc123\""));
    try testing.expectEqualStrings("abc123", etagValue("  \"abc123\"\r\n"));
    try testing.expectEqualStrings("abc123", etagValue("abc123"));
}

test "content types match what the server accepts" {
    try testing.expectEqualStrings("video/mp4", contentTypeFor("cut v3.mp4").?);
    try testing.expectEqualStrings("video/quicktime", contentTypeFor("A001.MOV").?);
    try testing.expectEqualStrings("video/x-matroska", contentTypeFor("a.b.mkv").?);
    try testing.expectEqualStrings("video/webm", contentTypeFor("x.webm").?);
    try testing.expectEqualStrings("video/x-m4v", contentTypeFor("x.m4v").?);
    try testing.expect(contentTypeFor("notes.txt") == null);
    try testing.expect(contentTypeFor("noextension") == null);
    try testing.expect(contentTypeFor("movie.mp4.exe") == null);
}

test "titles drop the extension" {
    try testing.expectEqualStrings("Final cut v2", titleFromFilename("Final cut v2.mp4"));
    try testing.expectEqualStrings("a.b", titleFromFilename("a.b.mov"));
    try testing.expectEqualStrings("noext", titleFromFilename("noext"));
    try testing.expectEqualStrings("trailing.", titleFromFilename("trailing."));
}

test "formatBytes" {
    var buf: [32]u8 = undefined;
    try testing.expectEqualStrings("512 B", formatBytes(&buf, 512));
    try testing.expectEqualStrings("1.5 GB", formatBytes(&buf, 1_500_000_000));
    try testing.expectEqualStrings("75.0 GB", formatBytes(&buf, 75_000_000_000));
}
