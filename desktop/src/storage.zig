//! Streaming to and from the presigned storage URLs the server hands out
//! (`projectAssetActions:begin`/`download`, `videoActions:signUploadParts`).
//!
//! Bytes move in 64 KiB steps so progress is smooth and a cancel is noticed
//! within one step (or, when the connection stands still, by the watchdog's
//! next look: see `watchdog.zig`). URLs are credentials: they are never logged, and never
//! appear in an error that reaches the page.

const std = @import("std");
const transport = @import("transport.zig");
const watchdog = @import("watchdog.zig");

pub const chunk_bytes = 64 * 1024;

pub const Limits = struct {
    network: watchdog.Limits = .{},
    /// How long storage may take to answer. After an upload that includes
    /// sending what the system still holds in its own buffers, which a slow
    /// line needs.
    reply_ms: i64 = 2 * 60 * 1000,
};

/// How a transfer is watched and told about progress.
pub const Control = struct {
    ctx: ?*anyopaque = null,
    cancelledFn: *const fn (ctx: ?*anyopaque) bool = never,
    /// Bytes moved since the last call; negative when an attempt is rolled back.
    progressFn: *const fn (ctx: ?*anyopaque, delta: i64) void = ignore,

    fn never(_: ?*anyopaque) bool {
        return false;
    }
    fn ignore(_: ?*anyopaque, _: i64) void {}

    pub fn cancelled(c: Control) bool {
        return c.cancelledFn(c.ctx);
    }
    pub fn progress(c: Control, delta: i64) void {
        c.progressFn(c.ctx, delta);
    }
};

pub const Error = error{
    OutOfMemory,
    Cancelled,
    NetworkFailure,
    TlsFailure,
    InvalidUrl,
    /// The local file is shorter than it was when the transfer was planned.
    FileChanged,
    FileUnreadable,
    FileUnwritable,
    /// The server sent a different number of bytes than the manifest promised.
    SizeMismatch,
};

pub const PutResult = struct {
    status: u16,
    etag: [128]u8 = undefined,
    etag_len: u8 = 0,
    /// The start of the reply body when the status wasn't 2xx (for the log).
    note: [160]u8 = undefined,
    note_len: u8 = 0,

    pub fn ok(r: PutResult) bool {
        return r.status >= 200 and r.status < 300;
    }
    pub fn etagSlice(r: *const PutResult) []const u8 {
        return r.etag[0..r.etag_len];
    }
};

/// PUT `length` bytes of `file` starting at `offset` to `url`.
/// The status is returned for the caller to judge (403 means "sign it again").
pub fn putRange(
    client: *std.http.Client,
    io: std.Io,
    limits: Limits,
    url: []const u8,
    file: std.Io.File,
    offset: u64,
    length: u64,
    content_type: ?[]const u8,
    ctl: Control,
) Error!PutResult {
    const uri = std.Uri.parse(url) catch return error.InvalidUrl;
    if (ctl.cancelled()) return error.Cancelled;
    var dog = watch(io, ctl);
    return dog.run(limits.network.connect_ms, Error!PutResult, putBytes, .{ client, &dog, limits, uri, file, offset, length, content_type, ctl }) catch |err| stopError(err);
}

fn watch(io: std.Io, ctl: Control) watchdog.Watchdog {
    return .{ .io = io, .cancel_ctx = ctl.ctx, .cancelledFn = ctl.cancelledFn };
}

fn stopError(err: watchdog.Watchdog.Error) Error {
    return switch (err) {
        error.OutOfMemory => error.OutOfMemory,
        error.Cancelled => error.Cancelled,
        error.Stalled => error.NetworkFailure,
    };
}

fn putBytes(
    client: *std.http.Client,
    dog: *watchdog.Watchdog,
    limits: Limits,
    uri: std.Uri,
    file: std.Io.File,
    offset: u64,
    length: u64,
    content_type: ?[]const u8,
    ctl: Control,
) Error!PutResult {
    var req = client.request(.PUT, uri, .{
        .redirect_behavior = .unhandled,
        .headers = .{
            .user_agent = .{ .override = transport.user_agent },
            .accept_encoding = .{ .override = "identity" },
            .content_type = if (content_type) |c| .{ .override = c } else .default,
        },
    }) catch |err| return mapHttp(err);
    defer req.deinit();
    req.transfer_encoding = .{ .content_length = length };
    dog.step(limits.network.idle_ms);

    var write_buf: [chunk_bytes]u8 = undefined;
    var body = req.sendBodyUnflushed(&write_buf) catch |err| return mapHttp(err);

    var chunk: [chunk_bytes]u8 = undefined;
    var sent: u64 = 0;
    var write_failed = false;
    while (sent < length) {
        if (ctl.cancelled()) {
            ctl.progress(-@as(i64, @intCast(sent)));
            return error.Cancelled;
        }
        const want: usize = @intCast(@min(length - sent, chunk.len));
        const got = file.readPositional(dog.io, &.{chunk[0..want]}, offset + sent) catch {
            ctl.progress(-@as(i64, @intCast(sent)));
            return error.FileUnreadable;
        };
        if (got == 0) {
            ctl.progress(-@as(i64, @intCast(sent)));
            return error.FileChanged;
        }
        body.writer.writeAll(chunk[0..got]) catch {
            write_failed = true;
            break;
        };
        sent += got;
        dog.moved();
        ctl.progress(@intCast(got));
    }

    if (!write_failed) {
        body.end() catch {
            write_failed = true;
        };
        if (!write_failed) req.connection.?.flush() catch {
            write_failed = true;
        };
    }

    // A server that rejects the request early (an expired signature) may close
    // the connection while we are still sending: its answer is still worth
    // reading, unless sending failed because we were told to stop.
    if (dog.stopped()) {
        ctl.progress(-@as(i64, @intCast(sent)));
        return error.NetworkFailure;
    }
    dog.step(limits.reply_ms);
    var redirect_buf: [256]u8 = undefined;
    var response = req.receiveHead(&redirect_buf) catch |err| {
        ctl.progress(-@as(i64, @intCast(sent)));
        return mapHttp(err);
    };
    var result: PutResult = .{ .status = @intFromEnum(response.head.status) };
    if (write_failed and result.ok()) {
        ctl.progress(-@as(i64, @intCast(sent)));
        return error.NetworkFailure;
    }
    var it = response.head.iterateHeaders();
    while (it.next()) |h| {
        if (std.ascii.eqlIgnoreCase(h.name, "etag") and h.value.len <= result.etag.len) {
            @memcpy(result.etag[0..h.value.len], h.value);
            result.etag_len = @intCast(h.value.len);
        }
    }
    var transfer_buf: [256]u8 = undefined;
    const reader = response.reader(&transfer_buf);
    var tail: [160]u8 = undefined;
    const n = reader.readSliceShort(&tail) catch 0;
    if (!result.ok()) {
        @memcpy(result.note[0..n], tail[0..n]);
        result.note_len = @intCast(n);
        ctl.progress(-@as(i64, @intCast(sent)));
    }
    return result;
}

/// GET `url` into `file` (the temporary file of an atomic write). Returns
/// the HTTP status; the body is written only for 200.
pub fn getInto(
    client: *std.http.Client,
    io: std.Io,
    limits: Limits,
    url: []const u8,
    file: std.Io.File,
    expected_size: u64,
    ctl: Control,
) Error!u16 {
    const uri = std.Uri.parse(url) catch return error.InvalidUrl;
    if (ctl.cancelled()) return error.Cancelled;
    var dog = watch(io, ctl);
    return dog.run(limits.network.connect_ms, Error!u16, getBytes, .{ client, &dog, limits, uri, file, expected_size, ctl }) catch |err| stopError(err);
}

fn getBytes(
    client: *std.http.Client,
    dog: *watchdog.Watchdog,
    limits: Limits,
    uri: std.Uri,
    file: std.Io.File,
    expected_size: u64,
    ctl: Control,
) Error!u16 {
    var req = client.request(.GET, uri, .{
        .redirect_behavior = .unhandled,
        .headers = .{
            .user_agent = .{ .override = transport.user_agent },
            .accept_encoding = .{ .override = "identity" },
        },
    }) catch |err| return mapHttp(err);
    defer req.deinit();
    dog.step(limits.reply_ms);
    req.sendBodiless() catch |err| return mapHttp(err);

    var redirect_buf: [256]u8 = undefined;
    var response = req.receiveHead(&redirect_buf) catch |err| return mapHttp(err);
    const status: u16 = @intFromEnum(response.head.status);
    if (status != 200) return status;
    if (response.head.content_length) |len| {
        if (len != expected_size) return error.SizeMismatch;
    }
    dog.step(limits.network.idle_ms);

    var file_buf: [chunk_bytes]u8 = undefined;
    // Positional, so a retry that truncates the file starts again at byte 0.
    var writer = file.writer(dog.io, &file_buf);
    var transfer_buf: [chunk_bytes]u8 = undefined;
    const reader = response.reader(&transfer_buf);
    var received: u64 = 0;
    while (true) {
        if (ctl.cancelled()) {
            ctl.progress(-@as(i64, @intCast(received)));
            return error.Cancelled;
        }
        // Whatever has arrived, so a slow line counts as moving.
        const piece = reader.peekGreedy(1) catch |err| switch (err) {
            error.EndOfStream => break,
            error.ReadFailed => {
                ctl.progress(-@as(i64, @intCast(received)));
                return mapHttp(response.bodyErr() orelse error.ReadFailed);
            },
        };
        const n = piece.len;
        if (received + n > expected_size) {
            ctl.progress(-@as(i64, @intCast(received)));
            return error.SizeMismatch;
        }
        writer.interface.writeAll(piece) catch {
            ctl.progress(-@as(i64, @intCast(received)));
            return error.FileUnwritable;
        };
        reader.toss(n);
        received += n;
        dog.moved();
        ctl.progress(@intCast(n));
    }
    writer.interface.flush() catch {
        ctl.progress(-@as(i64, @intCast(received)));
        return error.FileUnwritable;
    };
    if (received != expected_size) {
        ctl.progress(-@as(i64, @intCast(received)));
        return error.SizeMismatch;
    }
    return 200;
}

fn mapHttp(err: anytype) Error {
    return switch (transport.mapError(err)) {
        error.OutOfMemory => error.OutOfMemory,
        error.TlsFailure => error.TlsFailure,
        error.InvalidUrl => error.InvalidUrl,
        else => error.NetworkFailure,
    };
}

pub fn describe(err: Error) []const u8 {
    return switch (err) {
        error.OutOfMemory => "cutroom ran out of memory. Close other programs and try again.",
        error.Cancelled => "Cancelled.",
        error.NetworkFailure => "The connection to storage was interrupted. Check your connection and retry.",
        error.TlsFailure => "The secure connection to storage failed. Check your computer's date and any proxy or antivirus that inspects HTTPS, then retry.",
        error.InvalidUrl => "The server sent an address this app can't use. Update the app and retry.",
        error.FileChanged => "The file changed or was removed while it was being uploaded. Close whatever is writing to it and retry.",
        error.FileUnreadable => "Couldn't read the file. Check that it still exists and that you can open it, then retry.",
        error.FileUnwritable => "Couldn't write to the folder you chose. Check there is free space and that you can write there, then retry.",
        error.SizeMismatch => "The file arrived with a different size than expected. Retry the download.",
    };
}

/// The seam transfers use, so tests can run a whole upload or download
/// without a network.
pub const Backend = struct {
    ctx: *anyopaque,
    putFn: *const fn (ctx: *anyopaque, io: std.Io, url: []const u8, file: std.Io.File, offset: u64, length: u64, content_type: ?[]const u8, ctl: Control) Error!PutResult,
    getFn: *const fn (ctx: *anyopaque, io: std.Io, url: []const u8, file: std.Io.File, expected_size: u64, ctl: Control) Error!u16,

    pub fn put(b: Backend, io: std.Io, url: []const u8, file: std.Io.File, offset: u64, length: u64, content_type: ?[]const u8, ctl: Control) Error!PutResult {
        return b.putFn(b.ctx, io, url, file, offset, length, content_type, ctl);
    }
    pub fn get(b: Backend, io: std.Io, url: []const u8, file: std.Io.File, expected_size: u64, ctl: Control) Error!u16 {
        return b.getFn(b.ctx, io, url, file, expected_size, ctl);
    }
};

/// The real thing: `std.http.Client`, TLS verified against the system roots.
pub const StdBackend = struct {
    client: *std.http.Client,
    limits: Limits = .{},

    pub fn backend(self: *StdBackend) Backend {
        return .{ .ctx = self, .putFn = put, .getFn = get };
    }

    fn put(ctx: *anyopaque, io: std.Io, url: []const u8, file: std.Io.File, offset: u64, length: u64, content_type: ?[]const u8, ctl: Control) Error!PutResult {
        const self: *StdBackend = @ptrCast(@alignCast(ctx));
        return putRange(self.client, io, self.limits, url, file, offset, length, content_type, ctl);
    }
    fn get(ctx: *anyopaque, io: std.Io, url: []const u8, file: std.Io.File, expected_size: u64, ctl: Control) Error!u16 {
        const self: *StdBackend = @ptrCast(@alignCast(ctx));
        return getInto(self.client, io, self.limits, url, file, expected_size, ctl);
    }
};

test "every storage error has a message that says what to do" {
    inline for (@typeInfo(Error).error_set.?) |e| {
        const err = @field(Error, e.name);
        // "Cancelled." is the user's own action; every failure says what to do.
        if (err != error.Cancelled) try std.testing.expect(describe(err).len > 30);
    }
}
