//! A small HTTP seam: everything that talks JSON to cutroom goes through a
//! `Transport`, so tests can swap the network for a script of canned replies.
//! The real one wraps `std.http.Client`, which verifies TLS against the system
//! certificate store.

const std = @import("std");
const watchdog = @import("watchdog.zig");

pub const user_agent = "cutroom-desktop/" ++ version;
pub const version = "0.2.0";

/// Largest JSON reply we read. Inbox pages and drive listings are well below.
pub const default_max_response = 16 * 1024 * 1024;

pub const Request = struct {
    method: std.http.Method,
    url: []const u8,
    /// Sent as `Content-Type` when there is a body.
    content_type: ?[]const u8 = null,
    body: ?[]const u8 = null,
    /// The `Authorization` header's whole value ("Bearer ..."). `std.http.Client`
    /// in Zig 0.16 stores `privileged_headers` but never writes them, so the
    /// credential goes through the client's own `authorization` slot. Redirects
    /// are never followed (see `send`), so it can't be forwarded to another host.
    authorization: ?[]const u8 = null,
    /// Sent as `Range` ("bytes=0-65535"): only part of a file is wanted.
    range: ?[]const u8 = null,
    max_response: usize = default_max_response,
    /// How long the server may think before its answer starts.
    reply_limit_ms: i64 = 30_000,
};

pub const Response = struct {
    status: u16,
    /// Owned by the allocator passed to `send`.
    body: []u8,

    pub fn deinit(r: Response, gpa: std.mem.Allocator) void {
        gpa.free(r.body);
    }
};

/// What can go wrong reaching the server. `OutOfMemory` is a resource failure
/// and is never reported as a network problem.
pub const Error = error{
    OutOfMemory,
    /// DNS, connect, reset, a broken stream, or nothing moving for too long.
    NetworkFailure,
    /// The certificate was not accepted or the handshake failed.
    TlsFailure,
    ResponseTooLarge,
    InvalidUrl,
};

pub const Transport = struct {
    ctx: *anyopaque,
    sendFn: *const fn (ctx: *anyopaque, gpa: std.mem.Allocator, req: Request) Error!Response,

    pub fn send(t: Transport, gpa: std.mem.Allocator, req: Request) Error!Response {
        return t.sendFn(t.ctx, gpa, req);
    }
};

/// The real network. One shared client: its connection pool is thread safe.
pub const StdTransport = struct {
    client: std.http.Client,
    limits: watchdog.Limits = .{},

    pub fn init(gpa: std.mem.Allocator, io: std.Io) StdTransport {
        return .{ .client = .{ .allocator = gpa, .io = io } };
    }

    pub fn deinit(self: *StdTransport) void {
        self.client.deinit();
    }

    pub fn transport(self: *StdTransport) Transport {
        return .{ .ctx = self, .sendFn = send };
    }

    fn send(ctx: *anyopaque, gpa: std.mem.Allocator, req: Request) Error!Response {
        const self: *StdTransport = @ptrCast(@alignCast(ctx));
        const uri = std.Uri.parse(req.url) catch return error.InvalidUrl;
        var dog: watchdog.Watchdog = .{ .io = self.client.io };
        return dog.run(self.limits.connect_ms, Error!Response, exchange, .{ self, &dog, gpa, uri, req }) catch |err| switch (err) {
            error.OutOfMemory => error.OutOfMemory,
            // Nothing cancels a JSON call; it can only stall.
            error.Stalled, error.Cancelled => error.NetworkFailure,
        };
    }

    fn exchange(self: *StdTransport, dog: *watchdog.Watchdog, gpa: std.mem.Allocator, uri: std.Uri, req: Request) Error!Response {
        const range_header = [_]std.http.Header{.{ .name = "Range", .value = req.range orelse "" }};
        var http_req = self.client.request(req.method, uri, .{
            // A redirect that drops the body would silently turn a POST into
            // something else: JSON calls never expect one.
            .redirect_behavior = .unhandled,
            .headers = .{
                .user_agent = .{ .override = user_agent },
                .accept_encoding = .{ .override = "identity" },
                .content_type = if (req.content_type) |c| .{ .override = c } else .default,
                .authorization = if (req.authorization) |a| .{ .override = a } else .default,
            },
            .extra_headers = if (req.range != null) &range_header else &.{},
        }) catch |err| return mapError(err);
        defer http_req.deinit();

        dog.step(self.limits.idle_ms);
        if (req.body) |body| {
            http_req.transfer_encoding = .{ .content_length = body.len };
            var bw = http_req.sendBodyUnflushed(&.{}) catch |err| return mapError(err);
            bw.writer.writeAll(body) catch |err| return mapError(err);
            bw.end() catch |err| return mapError(err);
            http_req.connection.?.flush() catch |err| return mapError(err);
        } else {
            http_req.sendBodiless() catch |err| return mapError(err);
        }

        dog.step(req.reply_limit_ms);
        var redirect_buf: [2048]u8 = undefined;
        var response = http_req.receiveHead(&redirect_buf) catch |err| return mapError(err);
        const status: u16 = @intFromEnum(response.head.status);

        dog.step(self.limits.idle_ms);
        var transfer_buf: [4096]u8 = undefined;
        const reader = response.reader(&transfer_buf);
        var body: std.ArrayList(u8) = .empty;
        errdefer body.deinit(gpa);
        while (true) {
            const piece = reader.peekGreedy(1) catch |err| switch (err) {
                error.EndOfStream => break,
                error.ReadFailed => return mapError(response.bodyErr() orelse error.ReadFailed),
            };
            if (piece.len > req.max_response - body.items.len) return error.ResponseTooLarge;
            try body.appendSlice(gpa, piece);
            reader.toss(piece.len);
            dog.moved();
        }
        return .{ .status = status, .body = try body.toOwnedSlice(gpa) };
    }
};

/// Sorts a `std.http` failure into our small set. Only allocation failure is
/// kept apart; everything else the network can do is `NetworkFailure`, except
/// certificate and handshake trouble, which the user fixes differently.
pub fn mapError(err: anytype) Error {
    const e: anyerror = err;
    if (e == error.OutOfMemory) return error.OutOfMemory;
    const name = @errorName(e);
    if (std.mem.indexOf(u8, name, "Tls") != null or
        std.mem.indexOf(u8, name, "Certificate") != null or
        std.mem.indexOf(u8, name, "Alert") != null) return error.TlsFailure;
    return error.NetworkFailure;
}

/// Words for a person, with what to do about it.
pub fn describe(err: Error) []const u8 {
    return switch (err) {
        error.OutOfMemory => "cutroom ran out of memory. Close other programs and try again.",
        error.NetworkFailure => "Couldn't reach cutroom. Check your connection and try again.",
        error.TlsFailure => "The secure connection to cutroom failed. Check your computer's date and any proxy or antivirus that inspects HTTPS, then try again.",
        error.ResponseTooLarge => "cutroom sent a reply that was too large to read. Try again, and update the app if it keeps happening.",
        error.InvalidUrl => "The cutroom address isn't valid. Reinstall the app or check its settings.",
    };
}

/// A scripted network for tests.
pub const Mock = struct {
    pub const Reply = struct { status: u16 = 200, body: []const u8 = "", fail: ?Error = null };

    gpa: std.mem.Allocator,
    replies: []const Reply,
    next: usize = 0,
    /// Every request seen, as "METHOD url\nAuthorization or -\nbody", then
    /// "\nRange: ..." when one was asked for.
    log: std.ArrayList([]u8) = .empty,

    pub fn init(gpa: std.mem.Allocator, replies: []const Reply) Mock {
        return .{ .gpa = gpa, .replies = replies };
    }

    pub fn deinit(m: *Mock) void {
        for (m.log.items) |line| m.gpa.free(line);
        m.log.deinit(m.gpa);
    }

    pub fn transport(m: *Mock) Transport {
        return .{ .ctx = m, .sendFn = send };
    }

    pub fn calls(m: *const Mock) usize {
        return m.log.items.len;
    }

    fn send(ctx: *anyopaque, gpa: std.mem.Allocator, req: Request) Error!Response {
        const m: *Mock = @ptrCast(@alignCast(ctx));
        const auth: []const u8 = req.authorization orelse "-";
        const line = if (req.range) |r|
            try std.fmt.allocPrint(m.gpa, "{s} {s}\n{s}\n{s}\nRange: {s}", .{ @tagName(req.method), req.url, auth, req.body orelse "", r })
        else
            try std.fmt.allocPrint(m.gpa, "{s} {s}\n{s}\n{s}", .{ @tagName(req.method), req.url, auth, req.body orelse "" });
        m.log.append(m.gpa, line) catch |err| {
            m.gpa.free(line);
            return err;
        };
        if (m.next >= m.replies.len) return error.NetworkFailure;
        const reply = m.replies[m.next];
        m.next += 1;
        if (reply.fail) |f| return f;
        return .{ .status = reply.status, .body = try gpa.dupe(u8, reply.body) };
    }
};

test "mapError keeps allocation failure apart" {
    try std.testing.expectEqual(Error.OutOfMemory, mapError(error.OutOfMemory));
    try std.testing.expectEqual(Error.NetworkFailure, mapError(error.ConnectionRefused));
    try std.testing.expectEqual(Error.TlsFailure, mapError(error.TlsInitializationFailed));
}

test "mock replays its script and records requests" {
    var mock: Mock = .init(std.testing.allocator, &.{ .{ .body = "{}" }, .{ .fail = error.NetworkFailure } });
    defer mock.deinit();
    const t = mock.transport();
    const ok = try t.send(std.testing.allocator, .{ .method = .POST, .url = "https://x/y", .body = "{\"a\":1}" });
    defer ok.deinit(std.testing.allocator);
    try std.testing.expectEqualStrings("{}", ok.body);
    try std.testing.expectError(error.NetworkFailure, t.send(std.testing.allocator, .{ .method = .GET, .url = "https://x/z" }));
    try std.testing.expectEqual(@as(usize, 2), mock.calls());
    try std.testing.expectEqualStrings("POST https://x/y\n-\n{\"a\":1}", mock.log.items[0]);
}
