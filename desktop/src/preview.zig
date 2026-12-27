//! Previews of a project's files that the page draws itself (pictures and
//! text), and the link used to open a file in another app.
//!
//! The renderer has no network, so Zig fetches the file through a signed
//! link from `projectAssetActions:previewUrl` and hands the page a `data:`
//! URI (a picture) or the first part of the text. Signed links are never
//! logged.

const std = @import("std");
const api_mod = @import("api.zig");
const transport_mod = @import("transport.zig");

const Allocator = std.mem.Allocator;

/// Larger pictures are opened in another app instead of drawn here.
pub const max_image_bytes: usize = 25 * 1000 * 1000;
/// How much of a text file is shown.
pub const text_bytes: usize = 64 * 1024;
const text_range = std.fmt.comptimePrint("bytes=0-{d}", .{text_bytes});

/// What `projectAssetActions:previewUrl` answers.
pub const Link = struct {
    url: []const u8,
    filename: []const u8,
    /// "video", "audio", "image", "pdf", "text" or "other".
    kind: []const u8,
    contentType: []const u8,
};

pub const Preview = struct {
    /// "image" and "text" are drawn; every other kind is opened in another app.
    kind: []const u8,
    contentType: []const u8,
    dataUri: ?[]const u8 = null,
    /// A video's signed link, for the page's player.
    url: ?[]const u8 = null,
    text: ?[]const u8 = null,
    /// The text goes on past what is shown.
    truncated: bool = false,
    /// Why it isn't drawn here, when it isn't.
    message: ?[]const u8 = null,
};

pub fn Result(comptime T: type) type {
    return union(enum) { ok: T, fail: []const u8 };
}

/// Pictures Oriel's renderer decodes from a `data:` URI.
pub fn drawable(content_type: []const u8) bool {
    const kinds = [_][]const u8{ "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp" };
    for (kinds) |k| if (std.ascii.eqlIgnoreCase(content_type, k)) return true;
    return false;
}

/// Played straight from the link by another app (no download first).
pub fn streamable(kind: []const u8) bool {
    return std.mem.eql(u8, kind, "video") or std.mem.eql(u8, kind, "audio");
}

pub fn link(api: *api_mod.Api, a: Allocator, asset_id: []const u8) api_mod.CallError!Result(Link) {
    const result = try api.run(a, .action, "projectAssetActions:previewUrl", .{ .assetId = asset_id });
    const value = switch (result) {
        .ok => |v| v,
        .fail => |msg| return .{ .fail = msg },
    };
    const found = parseLink(value) orelse return .{ .fail = unexpected_text };
    if (!api.linkAllowed(found.url)) return .{ .fail = bad_link_text };
    return .{ .ok = found };
}

pub const Original = struct { url: []const u8, contentType: []const u8 };

/// A review video's original, for another app to play from its link.
pub fn originalLink(api: *api_mod.Api, a: Allocator, video_id: []const u8) api_mod.CallError!Result(Original) {
    const value = switch (try api.run(a, .action, "videoActions:getOriginalPlaybackUrl", .{ .videoId = video_id })) {
        .ok => |v| v,
        .fail => |msg| return .{ .fail = msg },
    };
    if (value != .object) return .{ .fail = unexpected_text };
    const url = value.object.get("url") orelse return .{ .fail = unexpected_text };
    if (url != .string) return .{ .fail = unexpected_text };
    if (!api.linkAllowed(url.string)) return .{ .fail = bad_link_text };
    const content_type: ?std.json.Value = value.object.get("contentType");
    const known = content_type != null and content_type.? == .string;
    return .{ .ok = .{ .url = url.string, .contentType = if (known) content_type.?.string else "video/mp4" } };
}

const unexpected_text = "cutroom sent a reply this version of the app doesn't understand. Update the app and try again.";
const bad_link_text = "The server sent an address this app can't use. Update the app and try again.";
const too_large_text = "This picture is too large to show here. Open it in another app.";
const not_shown_text = "The app can't show this kind of file. Open it in another app.";
const not_text_text = "This file isn't plain text. Open it in another app.";
const storage_text = "The file couldn't be read from storage. Try again in a moment.";

fn parseLink(value: std.json.Value) ?Link {
    if (value != .object) return null;
    const o = value.object;
    const str = struct {
        fn get(obj: std.json.ObjectMap, key: []const u8) ?[]const u8 {
            const v = obj.get(key) orelse return null;
            return if (v == .string) v.string else null;
        }
    }.get;
    return .{
        .url = str(o, "url") orelse return null,
        .filename = str(o, "filename") orelse return null,
        .kind = str(o, "kind") orelse return null,
        .contentType = str(o, "contentType") orelse return null,
    };
}

/// The preview of one file. Network trouble with storage is a `fail`; a file
/// that can't be drawn here is an `ok` with a `message`.
pub fn fetch(api: *api_mod.Api, a: Allocator, asset_id: []const u8) (api_mod.CallError)!Result(Preview) {
    const found = switch (try link(api, a, asset_id)) {
        .ok => |l| l,
        .fail => |msg| return .{ .fail = msg },
    };
    const is_image = std.mem.eql(u8, found.kind, "image");
    const is_text = std.mem.eql(u8, found.kind, "text");
    if (is_image and !drawable(found.contentType)) {
        return .{ .ok = .{ .kind = "other", .contentType = found.contentType, .message = not_shown_text } };
    }
    if (std.mem.eql(u8, found.kind, "video")) {
        return .{ .ok = .{ .kind = "video", .contentType = found.contentType, .url = found.url } };
    }
    if (!is_image and !is_text) {
        return .{ .ok = .{ .kind = found.kind, .contentType = found.contentType, .message = not_shown_text } };
    }

    const resp = api.transport.send(a, .{
        .method = .GET,
        .url = found.url,
        .range = if (is_text) text_range else null,
        // One byte over the limit tells "too large" (or "more text") apart.
        .max_response = if (is_text) text_bytes + 1 else max_image_bytes,
    }) catch |err| switch (err) {
        error.ResponseTooLarge => return .{ .ok = .{ .kind = "other", .contentType = found.contentType, .message = too_large_text } },
        else => |e| return .{ .fail = transport_mod.describe(e) },
    };
    if (resp.status != 200 and resp.status != 206) return .{ .fail = storage_text };

    if (is_image) {
        return .{ .ok = .{ .kind = "image", .contentType = found.contentType, .dataUri = try dataUri(a, found.contentType, resp.body) } };
    }
    const truncated = resp.body.len > text_bytes;
    const shown = validUtf8Prefix(resp.body[0..@min(resp.body.len, text_bytes)], truncated) orelse
        return .{ .ok = .{ .kind = "other", .contentType = found.contentType, .message = not_text_text } };
    return .{ .ok = .{ .kind = "text", .contentType = found.contentType, .text = shown, .truncated = truncated } };
}

pub fn dataUri(a: Allocator, content_type: []const u8, bytes: []const u8) Allocator.Error![]const u8 {
    const enc = std.base64.standard.Encoder;
    const prefix_len = "data:".len + content_type.len + ";base64,".len;
    const out = try a.alloc(u8, prefix_len + enc.calcSize(bytes.len));
    _ = std.fmt.bufPrint(out, "data:{s};base64,", .{content_type}) catch unreachable;
    _ = enc.encode(out[prefix_len..], bytes);
    return out;
}

/// The text, or null when it isn't UTF-8 (or holds NUL bytes, as binary
/// files do). When it was cut short, a character split at the end is dropped.
pub fn validUtf8Prefix(bytes: []const u8, cut: bool) ?[]const u8 {
    if (std.mem.indexOfScalar(u8, bytes, 0) != null) return null;
    if (std.unicode.utf8ValidateSlice(bytes)) return bytes;
    if (!cut) return null;
    var drop: usize = 1;
    while (drop <= 3 and drop <= bytes.len) : (drop += 1) {
        const head = bytes[0 .. bytes.len - drop];
        if (std.unicode.utf8ValidateSlice(head)) return head;
    }
    return null;
}

// ---------------------------------------------------------------- tests

const testing = std.testing;

test "only pictures the renderer decodes are drawn" {
    try testing.expect(drawable("image/png"));
    try testing.expect(drawable("IMAGE/JPEG"));
    try testing.expect(!drawable("image/heic"));
    try testing.expect(!drawable("image/svg+xml"));
    try testing.expect(streamable("video"));
    try testing.expect(streamable("audio"));
    try testing.expect(!streamable("image"));
}

test "a data URI carries the type and the bytes" {
    const uri = try dataUri(testing.allocator, "image/png", "hi!");
    defer testing.allocator.free(uri);
    try testing.expectEqualStrings("data:image/png;base64,aGkh", uri);
}

test "text cut inside a character keeps the whole characters" {
    try testing.expectEqualStrings("ab", validUtf8Prefix("ab", false).?);
    // "é" is C3 A9; cut after C3.
    try testing.expectEqualStrings("ab", validUtf8Prefix("ab\xc3", true).?);
    try testing.expect(validUtf8Prefix("ab\xc3", false) == null);
    try testing.expect(validUtf8Prefix("a\x00b", false) == null);
    try testing.expect(validUtf8Prefix("\xff\xfe\xfd\xfc\xfb", true) == null);
}

const session_mod = @import("session.zig");
const token_store = @import("token_store.zig");
const Mock = transport_mod.Mock;

fn withApi(replies: []const Mock.Reply, body: fn (api: *api_mod.Api, mock: *Mock, a: Allocator) anyerror!void) !void {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try token_store.save(testing.io, tmp.dir, "cmVmcmVzaC10b2tlbi1mb3ItdGVzdHMtMDEyMzQ1Njc4OQ");
    var mock: Mock = .init(testing.allocator, replies);
    defer mock.deinit();
    const clock: i64 = 1_000;
    var s = try session_mod.Session.init(testing.allocator, testing.io, mock.transport(), "https://cutroom.test", tmp.dir);
    defer s.deinit();
    s.now_override = &clock;
    try s.load();
    var api: api_mod.Api = .{ .gpa = testing.allocator, .session = &s, .transport = mock.transport() };
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    try body(&api, &mock, arena.allocator());
}

const token_reply: Mock.Reply = .{ .body = "{\"accessToken\":\"tok.one\",\"expiresIn\":3600}" };

test "a text file is read with a range, and longer files say so" {
    var long: [text_bytes + 1]u8 = undefined;
    @memset(&long, 'x');
    try withApi(&.{
        token_reply,
        .{ .body = "{\"status\":\"success\",\"value\":{\"url\":\"https://storage.test/notes.txt?sig\",\"filename\":\"notes.txt\",\"kind\":\"text\",\"contentType\":\"text/plain; charset=utf-8\"}}" },
        .{ .status = 206, .body = &long },
    }, struct {
        fn run(api: *api_mod.Api, mock: *Mock, a: Allocator) !void {
            const got = (try fetch(api, a, "asset1")).ok;
            try testing.expectEqualStrings("text", got.kind);
            try testing.expect(got.truncated);
            try testing.expectEqual(text_bytes, got.text.?.len);
            try testing.expectEqualStrings("GET https://storage.test/notes.txt?sig\n-\n\nRange: bytes=0-65536", mock.log.items[2]);
        }
    }.run);
}

test "a picture comes back as a data URI, without a range" {
    try withApi(&.{
        token_reply,
        .{ .body = "{\"status\":\"success\",\"value\":{\"url\":\"https://storage.test/a.png\",\"filename\":\"a.png\",\"kind\":\"image\",\"contentType\":\"image/png\"}}" },
        .{ .body = "hi!" },
    }, struct {
        fn run(api: *api_mod.Api, mock: *Mock, a: Allocator) !void {
            const got = (try fetch(api, a, "asset1")).ok;
            try testing.expectEqualStrings("data:image/png;base64,aGkh", got.dataUri.?);
            try testing.expectEqualStrings("GET https://storage.test/a.png\n-\n", mock.log.items[2]);
        }
    }.run);
}

test "a video or a HEIC isn't fetched at all" {
    try withApi(&.{
        token_reply,
        .{ .body = "{\"status\":\"success\",\"value\":{\"url\":\"https://storage.test/a.heic\",\"filename\":\"a.heic\",\"kind\":\"image\",\"contentType\":\"image/heic\"}}" },
    }, struct {
        fn run(api: *api_mod.Api, mock: *Mock, a: Allocator) !void {
            const got = (try fetch(api, a, "asset1")).ok;
            try testing.expectEqualStrings("other", got.kind);
            try testing.expect(got.message != null);
            try testing.expectEqual(@as(usize, 2), mock.calls());
        }
    }.run);
}

test "a binary file named .txt is not shown as text" {
    try withApi(&.{
        token_reply,
        .{ .body = "{\"status\":\"success\",\"value\":{\"url\":\"https://storage.test/x.txt\",\"filename\":\"x.txt\",\"kind\":\"text\",\"contentType\":\"text/plain\"}}" },
        .{ .body = "PK\x03\x04\x00\x00" },
    }, struct {
        fn run(api: *api_mod.Api, _: *Mock, a: Allocator) !void {
            const got = (try fetch(api, a, "asset1")).ok;
            try testing.expectEqualStrings("other", got.kind);
            try testing.expectEqualStrings(not_text_text, got.message.?);
        }
    }.run);
}

test "storage refusing the link is a failure for the page to show" {
    try withApi(&.{
        token_reply,
        .{ .body = "{\"status\":\"success\",\"value\":{\"url\":\"https://storage.test/a.png\",\"filename\":\"a.png\",\"kind\":\"image\",\"contentType\":\"image/png\"}}" },
        .{ .status = 403, .body = "<Error/>" },
    }, struct {
        fn run(api: *api_mod.Api, _: *Mock, a: Allocator) !void {
            try testing.expectEqualStrings(storage_text, (try fetch(api, a, "asset1")).fail);
        }
    }.run);
}

test "a link that isn't https is neither fetched nor handed to another app" {
    for ([_][]const u8{ "http://storage.test/a", "file:///etc/passwd", "https://storage.test/a b", "javascript:alert(1)" }) |url| {
        var buf: [300]u8 = undefined;
        const asset = try std.fmt.bufPrint(&buf, "{{\"status\":\"success\",\"value\":{{\"url\":\"{s}\",\"filename\":\"a.txt\",\"kind\":\"text\",\"contentType\":\"text/plain\"}}}}", .{url});
        try withApi(&.{ token_reply, .{ .body = asset }, .{ .body = asset } }, struct {
            fn run(api: *api_mod.Api, mock: *Mock, a: Allocator) !void {
                try testing.expectEqualStrings(bad_link_text, (try fetch(api, a, "asset1")).fail);
                try testing.expectEqualStrings(bad_link_text, (try originalLink(api, a, "video1")).fail);
                try testing.expectEqual(@as(usize, 3), mock.calls()); // the token and the two calls: nothing from storage
            }
        }.run);
    }
}

test "the original's link comes with its type, or mp4" {
    try withApi(&.{
        token_reply,
        .{ .body = "{\"status\":\"success\",\"value\":{\"url\":\"https://storage.test/v\",\"contentType\":\"video/quicktime\"}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{\"url\":\"https://storage.test/v\"}}" },
        .{ .body = "{\"status\":\"success\",\"value\":{}}" },
    }, struct {
        fn run(api: *api_mod.Api, _: *Mock, a: Allocator) !void {
            try testing.expectEqualStrings("video/quicktime", (try originalLink(api, a, "v")).ok.contentType);
            try testing.expectEqualStrings("video/mp4", (try originalLink(api, a, "v")).ok.contentType);
            try testing.expectEqualStrings(unexpected_text, (try originalLink(api, a, "v")).fail);
        }
    }.run);
}
