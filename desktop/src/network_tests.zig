//! The real HTTP client against a listener on this computer that misbehaves:
//! answers late, stops half way or never answers.

const std = @import("std");
const storage = @import("storage.zig");
const transport_mod = @import("transport.zig");
const watchdog = @import("watchdog.zig");

const testing = std.testing;
const io = testing.io;

const short: watchdog.Limits = .{ .connect_ms = 300, .idle_ms = 300 };
const short_storage: storage.Limits = .{ .network = short, .reply_ms = 300 };

/// Listens on a free port. Connections are accepted by the system, so a server
/// that never calls `accept` looks like one that never answers.
const Listener = struct {
    server: std.Io.net.Server,
    url_buf: [64]u8 = undefined,

    fn init() !Listener {
        const address: std.Io.net.IpAddress = .{ .ip4 = .loopback(0) };
        return .{ .server = try address.listen(io, .{}) };
    }
    fn deinit(l: *Listener) void {
        l.server.deinit(io);
    }
    fn url(l: *Listener, scheme: []const u8) ![]const u8 {
        return std.fmt.bufPrint(&l.url_buf, "{s}://127.0.0.1:{d}/x", .{ scheme, l.server.socket.address.getPort() });
    }

    /// Takes one connection, sends `pieces` with `gap_ms` before each, then
    /// keeps the connection open until the client leaves.
    fn answer(l: *Listener, pieces: []const []const u8, gap_ms: i64) void {
        const stream = l.server.accept(io) catch return;
        defer stream.close(io);
        var write_buf: [256]u8 = undefined;
        var writer = stream.writer(io, &write_buf);
        for (pieces) |piece| {
            io.sleep(.fromMilliseconds(gap_ms), .awake) catch return;
            writer.interface.writeAll(piece) catch return;
            writer.interface.flush() catch return;
        }
        var read_buf: [256]u8 = undefined;
        var reader = stream.reader(io, &read_buf);
        _ = reader.interface.discardRemaining() catch return;
    }
};

fn elapsedMs(since: std.Io.Timestamp) i64 {
    return @intCast(@divFloor(std.Io.Clock.awake.now(io).nanoseconds - since.nanoseconds, std.time.ns_per_ms));
}

test "a server that never answers a JSON call is a network failure, not a wait without end" {
    var l = try Listener.init();
    defer l.deinit();
    var net: transport_mod.StdTransport = .init(testing.allocator, io);
    defer net.deinit();
    net.limits = short;
    const start = std.Io.Clock.awake.now(io);
    try testing.expectError(error.NetworkFailure, net.transport().send(testing.allocator, .{ .method = .POST, .url = try l.url("http"), .body = "{}", .reply_limit_ms = 300 }));
    try testing.expect(elapsedMs(start) < 5_000);
}

test "a TLS handshake that never answers ends at the connect limit" {
    var l = try Listener.init();
    defer l.deinit();
    var net: transport_mod.StdTransport = .init(testing.allocator, io);
    defer net.deinit();
    net.limits = short;
    try testing.expectError(error.NetworkFailure, net.transport().send(testing.allocator, .{ .method = .GET, .url = try l.url("https") }));
}

test "a reply that stops half way is a network failure, and its memory is freed" {
    var l = try Listener.init();
    defer l.deinit();
    const server = try std.Thread.spawn(.{}, Listener.answer, .{ &l, &.{"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhalf"}, 0 });
    defer server.join();
    var net: transport_mod.StdTransport = .init(testing.allocator, io);
    defer net.deinit();
    net.limits = short;
    try testing.expectError(error.NetworkFailure, net.transport().send(testing.allocator, .{ .method = .GET, .url = try l.url("http") }));
}

test "a slow reply that keeps moving may take longer than every limit" {
    var l = try Listener.init();
    defer l.deinit();
    const pieces = [_][]const u8{"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n"} ++ [_][]const u8{"x"} ** 10;
    const server = try std.Thread.spawn(.{}, Listener.answer, .{ &l, &pieces, 60 });
    defer server.join();
    var net: transport_mod.StdTransport = .init(testing.allocator, io);
    defer net.deinit();
    net.limits = short;
    const start = std.Io.Clock.awake.now(io);
    const r = try net.transport().send(testing.allocator, .{ .method = .GET, .url = try l.url("http") });
    defer r.deinit(testing.allocator);
    try testing.expectEqualStrings("xxxxxxxxxx", r.body);
    try testing.expect(elapsedMs(start) > short.idle_ms);
}

test "a reply over the caller's limit is refused, one of exactly that size is not" {
    for ([_]usize{ 10, 9 }) |max| {
        var l = try Listener.init();
        defer l.deinit();
        const server = try std.Thread.spawn(.{}, Listener.answer, .{ &l, &.{"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n0123456789"}, 0 });
        defer server.join();
        var net: transport_mod.StdTransport = .init(testing.allocator, io);
        defer net.deinit();
        const result = net.transport().send(testing.allocator, .{ .method = .GET, .url = try l.url("http"), .max_response = max });
        if (max == 9) {
            try testing.expectError(error.ResponseTooLarge, result);
        } else {
            const r = try result;
            defer r.deinit(testing.allocator);
            try testing.expectEqualStrings("0123456789", r.body);
        }
    }
}

/// Counts what a transfer reported and cancels it when told to.
const Meter = struct {
    moved: std.atomic.Value(i64) = .init(0),
    cancel: std.atomic.Value(bool) = .init(false),

    fn control(m: *Meter) storage.Control {
        return .{ .ctx = m, .cancelledFn = cancelled, .progressFn = progress };
    }
    fn cancelled(ctx: ?*anyopaque) bool {
        const m: *Meter = @ptrCast(@alignCast(ctx.?));
        return m.cancel.load(.acquire);
    }
    fn progress(ctx: ?*anyopaque, delta: i64) void {
        const m: *Meter = @ptrCast(@alignCast(ctx.?));
        _ = m.moved.fetchAdd(delta, .monotonic);
    }
    fn cancelSoon(m: *Meter) void {
        io.sleep(.fromMilliseconds(150), .awake) catch {};
        m.cancel.store(true, .release);
    }
};

const Rig = struct {
    tmp: testing.TmpDir,
    client: std.http.Client,
    file: std.Io.File,

    fn init(size: u64) !Rig {
        var tmp = testing.tmpDir(.{});
        errdefer tmp.cleanup();
        const file = try tmp.dir.createFile(io, "f", .{ .read = true });
        try file.setLength(io, size);
        return .{ .tmp = tmp, .client = .{ .allocator = testing.allocator, .io = io }, .file = file };
    }
    fn deinit(r: *Rig) void {
        r.client.deinit();
        r.file.close(io);
        r.tmp.cleanup();
    }
};

test "an upload that storage never reads or answers stops, and takes back its progress" {
    // Small enough for the system's buffers (waits for the answer), and far
    // too big for them (waits to send).
    for ([_]u64{ 1000, 64 * 1024 * 1024 }) |size| {
        var l = try Listener.init();
        defer l.deinit();
        var rig = try Rig.init(size);
        defer rig.deinit();
        var meter: Meter = .{};
        try testing.expectError(error.NetworkFailure, storage.putRange(&rig.client, io, short_storage, try l.url("http"), rig.file, 0, size, null, meter.control()));
        try testing.expectEqual(@as(i64, 0), meter.moved.load(.monotonic));
    }
}

test "a download that stops half way ends as a network failure" {
    var l = try Listener.init();
    defer l.deinit();
    const server = try std.Thread.spawn(.{}, Listener.answer, .{ &l, &.{"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhalf"}, 0 });
    defer server.join();
    var rig = try Rig.init(0);
    defer rig.deinit();
    var meter: Meter = .{};
    try testing.expectError(error.NetworkFailure, storage.getInto(&rig.client, io, short_storage, try l.url("http"), rig.file, 100, meter.control()));
    try testing.expectEqual(@as(i64, 0), meter.moved.load(.monotonic));
}

test "a slow download that keeps moving finishes, byte for byte" {
    var l = try Listener.init();
    defer l.deinit();
    const pieces = [_][]const u8{"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n"} ++ [_][]const u8{ "a", "b", "c", "d", "e", "f", "g", "h", "i", "j" };
    const server = try std.Thread.spawn(.{}, Listener.answer, .{ &l, &pieces, 60 });
    defer server.join();
    var rig = try Rig.init(0);
    defer rig.deinit();
    var meter: Meter = .{};
    try testing.expectEqual(@as(u16, 200), try storage.getInto(&rig.client, io, short_storage, try l.url("http"), rig.file, 10, meter.control()));
    try testing.expectEqual(@as(i64, 10), meter.moved.load(.monotonic));
    const saved = try rig.tmp.dir.readFileAlloc(io, "f", testing.allocator, .limited(100));
    defer testing.allocator.free(saved);
    try testing.expectEqualStrings("abcdefghij", saved);
}

test "cancelling a transfer that stands still doesn't wait for the idle limit" {
    var l = try Listener.init();
    defer l.deinit();
    var rig = try Rig.init(1000);
    defer rig.deinit();
    var meter: Meter = .{};
    const canceller = try std.Thread.spawn(.{}, Meter.cancelSoon, .{&meter});
    defer canceller.join();
    const start = std.Io.Clock.awake.now(io);
    // The real limits: a minute and more.
    try testing.expectError(error.Cancelled, storage.putRange(&rig.client, io, .{}, try l.url("http"), rig.file, 0, 1000, null, meter.control()));
    try testing.expect(elapsedMs(start) < 10_000);
}
