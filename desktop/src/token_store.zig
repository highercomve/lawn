//! The refresh token on disk: `session.json` in the app's data directory.
//!
//! The file holds the only long-lived secret the app has, so it is written
//! atomically (a half-written token can never replace a good one), readable
//! by the user alone (mode 0600 on POSIX; Windows keeps it in the per-user
//! profile) and never logged. Reading separates "the file is bad" from "the
//! file couldn't be read": only the first quarantines it.

const std = @import("std");
const builtin = @import("builtin");

pub const file_name = "session.json";
pub const quarantine_name = "session.json.invalid";
const max_file_bytes = 4096;

pub const private_permissions: std.Io.File.Permissions = if (builtin.os.tag == .windows or builtin.os.tag == .wasi)
    .default_file
else
    @enumFromInt(0o600);

/// The file exists but isn't a token we wrote. Not a read failure.
pub const InvalidTokenFile = error.InvalidTokenFile;

/// A refresh token is URL-safe base64 from the server; anything else is not
/// ours (or was damaged), and is never sent anywhere.
pub fn isPlausibleToken(token: []const u8) bool {
    if (token.len < 16 or token.len > 512) return false;
    for (token) |c| switch (c) {
        'A'...'Z', 'a'...'z', '0'...'9', '-', '_' => {},
        else => return false,
    };
    return true;
}

const Stored = struct { v: u32 = 1, refreshToken: []const u8 };

/// The saved token (owned by `gpa`), or null when there is none.
/// `error.InvalidTokenFile` means the contents are unusable; every other
/// error is a failure to read and must not be treated as "signed out".
pub fn load(gpa: std.mem.Allocator, io: std.Io, dir: std.Io.Dir) !?[]u8 {
    const bytes = dir.readFileAlloc(io, file_name, gpa, .limited(max_file_bytes)) catch |err| switch (err) {
        error.FileNotFound => return null,
        error.StreamTooLong => return error.InvalidTokenFile,
        else => |e| return e,
    };
    defer gpa.free(bytes);
    return try parse(gpa, bytes);
}

fn parse(gpa: std.mem.Allocator, bytes: []const u8) !?[]u8 {
    const parsed = std.json.parseFromSlice(Stored, gpa, bytes, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        else => return error.InvalidTokenFile,
    };
    defer parsed.deinit();
    if (parsed.value.v != 1) return error.InvalidTokenFile;
    if (!isPlausibleToken(parsed.value.refreshToken)) return error.InvalidTokenFile;
    return try gpa.dupe(u8, parsed.value.refreshToken);
}

/// Replaces the saved token. Either the old file or the new one survives a
/// crash; the temporary file is unique per call and removed on failure.
pub fn save(io: std.Io, dir: std.Io.Dir, token: []const u8) !void {
    if (!isPlausibleToken(token)) return error.InvalidToken;
    var atomic = try dir.createFileAtomic(io, file_name, .{
        .permissions = private_permissions,
        .replace = true,
    });
    defer atomic.deinit(io);

    var buf: [1024]u8 = undefined;
    var w = atomic.file.writer(io, &buf);
    try std.json.Stringify.value(Stored{ .refreshToken = token }, .{}, &w.interface);
    try w.interface.flush();
    // std.Io has no directory fsync; the file itself is synced before the rename.
    try atomic.file.sync(io);
    try atomic.replace(io);
}

/// Deletes the saved token. A missing file is fine.
pub fn clear(io: std.Io, dir: std.Io.Dir) !void {
    dir.deleteFile(io, file_name) catch |err| switch (err) {
        error.FileNotFound => {},
        else => |e| return e,
    };
}

/// Moves an unusable file aside (replacing an older quarantine) so a new
/// sign-in doesn't destroy evidence, and the bad file isn't read again.
pub fn quarantine(io: std.Io, dir: std.Io.Dir) !void {
    dir.rename(file_name, dir, quarantine_name, io) catch |err| switch (err) {
        error.FileNotFound => {},
        else => |e| return e,
    };
}

// ---------------------------------------------------------------- tests

const sample_token = "dGhpcy1pcy1hLWZha2UtcmVmcmVzaC10b2tlbi0xMjM0NTY3ODkw";

test "save then load round-trips" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try std.testing.expect((try load(std.testing.allocator, io, tmp.dir)) == null);
    try save(io, tmp.dir, sample_token);
    const got = (try load(std.testing.allocator, io, tmp.dir)).?;
    defer std.testing.allocator.free(got);
    try std.testing.expectEqualStrings(sample_token, got);
}

test "save replaces the previous token and leaves no temporary file" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{ .iterate = true });
    defer tmp.cleanup();
    try save(io, tmp.dir, sample_token);
    try save(io, tmp.dir, "another_token_value-0123456789");
    const got = (try load(std.testing.allocator, io, tmp.dir)).?;
    defer std.testing.allocator.free(got);
    try std.testing.expectEqualStrings("another_token_value-0123456789", got);

    var it = tmp.dir.iterate();
    var count: usize = 0;
    while (try it.next(io)) |entry| {
        count += 1;
        try std.testing.expectEqualStrings(file_name, entry.name);
    }
    try std.testing.expectEqual(@as(usize, 1), count);
}

test "the token file is private to the user" {
    if (builtin.os.tag == .windows) return error.SkipZigTest;
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try save(io, tmp.dir, sample_token);
    const st = try tmp.dir.statFile(io, file_name, .{});
    try std.testing.expectEqual(@as(u32, 0o600), @as(u32, @intCast(@intFromEnum(st.permissions))) & 0o777);
}

test "a damaged file is invalid, not a read error" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    const bad = [_][]const u8{
        "not json",
        "{}",
        "{\"v\":2,\"refreshToken\":\"" ++ sample_token ++ "\"}",
        "{\"v\":1,\"refreshToken\":\"short\"}",
        "{\"v\":1,\"refreshToken\":\"has spaces and / slashes ........\"}",
    };
    for (bad) |contents| {
        try tmp.dir.writeFile(io, .{ .sub_path = file_name, .data = contents });
        try std.testing.expectError(error.InvalidTokenFile, load(std.testing.allocator, io, tmp.dir));
    }
}

test "quarantine moves the file aside and a later load sees no token" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(io, .{ .sub_path = file_name, .data = "garbage" });
    try quarantine(io, tmp.dir);
    try std.testing.expect((try load(std.testing.allocator, io, tmp.dir)) == null);
    const kept = try tmp.dir.readFileAlloc(io, quarantine_name, std.testing.allocator, .limited(100));
    defer std.testing.allocator.free(kept);
    try std.testing.expectEqualStrings("garbage", kept);
}

test "clear removes the file and tolerates a missing one" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try save(io, tmp.dir, sample_token);
    try clear(io, tmp.dir);
    try clear(io, tmp.dir);
    try std.testing.expect((try load(std.testing.allocator, io, tmp.dir)) == null);
}

test "save refuses a token that could not have come from the server" {
    const io = std.testing.io;
    var tmp = std.testing.tmpDir(.{});
    defer tmp.cleanup();
    try std.testing.expectError(error.InvalidToken, save(io, tmp.dir, "has a space in it..."));
    try std.testing.expect((try load(std.testing.allocator, io, tmp.dir)) == null);
}

fn parseOnce(gpa: std.mem.Allocator) !void {
    const t = (try parse(gpa, "{\"v\":1,\"refreshToken\":\"" ++ sample_token ++ "\"}")).?;
    gpa.free(t);
}

test "parsing the token file survives every allocation failure" {
    try std.testing.checkAllAllocationFailures(std.testing.allocator, parseOnce, .{});
}
