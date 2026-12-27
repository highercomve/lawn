//! The Convex HTTP API (`POST /api/query|mutation|action`), as cutroom's web
//! app uses it, with `format: "json"`. This file only builds request bodies
//! and reads replies; sending and signing in live in `api.zig`.

const std = @import("std");

/// Arguments for a function that takes none. A bare `.{}` would be written as
/// `[]`, which Convex rejects.
pub const NoArgs = struct {};

pub const Kind = enum {
    query,
    mutation,
    action,

    pub fn endpoint(k: Kind) []const u8 {
        return switch (k) {
            .query => "/api/query",
            .mutation => "/api/mutation",
            .action => "/api/action",
        };
    }
};

/// `{"path":"module:function","args":{...},"format":"json"}`. `args` is any
/// value `std.json` can write: a struct, a `std.json.Value` from the page.
pub fn buildBody(gpa: std.mem.Allocator, path: []const u8, args: anytype) std.mem.Allocator.Error![]u8 {
    var aw: std.Io.Writer.Allocating = .init(gpa);
    errdefer aw.deinit();
    writeBody(&aw.writer, path, args) catch return error.OutOfMemory;
    return aw.toOwnedSlice();
}

fn writeBody(w: *std.Io.Writer, path: []const u8, args: anytype) std.Io.Writer.Error!void {
    // An optional left out must be absent, not null: Convex rejects null for `v.optional(...)`.
    var s: std.json.Stringify = .{ .writer = w, .options = .{ .emit_null_optional_fields = false } };
    try s.beginObject();
    try s.objectField("path");
    try s.write(path);
    try s.objectField("args");
    try s.write(args);
    try s.objectField("format");
    try s.write("json");
    try s.endObject();
}

/// A parsed reply. Everything it points to lives in `arena`.
pub const Reply = struct {
    arena: std.heap.ArenaAllocator,
    outcome: Outcome,

    pub const Failure = struct {
        message: []const u8,
        /// A `ConvexError`'s payload: a string, or `{code, message}` when the app has to tell errors apart.
        data: ?std.json.Value,
    };

    pub const Outcome = union(enum) {
        /// `{"status":"success","value":...}`.
        success: std.json.Value,
        /// `{"status":"error",...}`: the function threw.
        failed: Failure,
        /// HTTP 401: the access token was missing, expired or not accepted.
        unauthorized: []const u8,
        /// Any other non-success HTTP status.
        http_error: struct { status: u16, message: []const u8 },
    };

    pub fn deinit(r: *Reply) void {
        r.arena.deinit();
    }

    pub fn isUnauthorized(r: Reply) bool {
        return r.outcome == .unauthorized;
    }

    /// The `code` of a thrown `{code, message}`.
    pub fn errorCode(r: Reply) ?[]const u8 {
        const data = switch (r.outcome) {
            .failed => |f| f.data orelse return null,
            else => return null,
        };
        return if (data == .object) stringField(data.object, "code") else null;
    }

    /// The returned value, or null for an error.
    pub fn value(r: Reply) ?std.json.Value {
        return switch (r.outcome) {
            .success => |v| v,
            else => null,
        };
    }
};

pub const ParseError = error{
    OutOfMemory,
    /// A 2xx reply that isn't the JSON shape Convex documents.
    MalformedResponse,
};

/// Reads an HTTP reply from `/api/*`. A bad body is `MalformedResponse`; running
/// out of memory is never mistaken for one.
pub fn parseReply(gpa: std.mem.Allocator, status: u16, body: []const u8) ParseError!Reply {
    var arena: std.heap.ArenaAllocator = .init(gpa);
    errdefer arena.deinit();
    const a = arena.allocator();

    const parsed = std.json.parseFromSliceLeaky(std.json.Value, a, body, .{}) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        else => {
            if (status >= 200 and status < 300) return error.MalformedResponse;
            return .{ .arena = arena, .outcome = httpOutcome(status, null) };
        },
    };
    const obj = switch (parsed) {
        .object => |o| o,
        else => {
            if (status >= 200 and status < 300) return error.MalformedResponse;
            return .{ .arena = arena, .outcome = httpOutcome(status, null) };
        },
    };

    if (status == 401) {
        return .{ .arena = arena, .outcome = .{ .unauthorized = stringField(obj, "message") orelse "" } };
    }
    if (obj.get("status")) |st| {
        if (st == .string) {
            if (std.mem.eql(u8, st.string, "success")) {
                return .{ .arena = arena, .outcome = .{ .success = obj.get("value") orelse .null } };
            }
            if (std.mem.eql(u8, st.string, "error")) {
                return .{ .arena = arena, .outcome = .{ .failed = .{
                    .message = stringField(obj, "errorMessage") orelse "",
                    .data = if (obj.get("errorData")) |d| (if (d == .null) null else d) else null,
                } } };
            }
        }
    }
    if (status >= 200 and status < 300) return error.MalformedResponse;
    return .{ .arena = arena, .outcome = httpOutcome(status, obj) };
}

fn httpOutcome(status: u16, obj: ?std.json.ObjectMap) Reply.Outcome {
    return .{ .http_error = .{
        .status = status,
        .message = if (obj) |o| stringField(o, "message") orelse "" else "",
    } };
}

fn stringField(obj: std.json.ObjectMap, name: []const u8) ?[]const u8 {
    const v = obj.get(name) orelse return null;
    return if (v == .string) v.string else null;
}

/// What to tell the person for a reply that isn't a success. Free with `gpa`.
pub fn userMessage(gpa: std.mem.Allocator, reply: Reply) std.mem.Allocator.Error![]u8 {
    switch (reply.outcome) {
        .success => return gpa.dupe(u8, ""),
        .unauthorized => return gpa.dupe(u8, "You're signed out. Sign in again."),
        .http_error => |e| {
            if (e.status == 429) return gpa.dupe(u8, "cutroom is rate limiting this app. Wait a minute and try again.");
            if (e.status >= 500) return std.fmt.allocPrint(gpa, "cutroom is having trouble right now (HTTP {d}). Try again in a moment.", .{e.status});
            return std.fmt.allocPrint(gpa, "cutroom refused the request (HTTP {d}). Update the app and try again.", .{e.status});
        },
        .failed => |f| {
            if (f.data) |d| {
                const text = switch (d) {
                    .string => |text| text,
                    .object => |o| stringField(o, "message") orelse "",
                    else => "",
                };
                if (text.len > 0) return gpa.dupe(u8, text);
            }
            if (uncaughtLine(f.message)) |line| return std.fmt.allocPrint(gpa, "cutroom couldn't do that: {s}", .{line});
            return gpa.dupe(u8, "cutroom couldn't complete that. Try again, and contact support if it keeps happening.");
        },
    }
}

/// The line after "Uncaught Error: " (or "Uncaught ConvexError: ") in a
/// Convex error message, which is the text a function threw.
fn uncaughtLine(message: []const u8) ?[]const u8 {
    const markers = [_][]const u8{ "Uncaught ConvexError: ", "Uncaught Error: " };
    for (markers) |m| {
        if (std.mem.indexOf(u8, message, m)) |at| {
            const rest = message[at + m.len ..];
            const end = std.mem.indexOfScalar(u8, rest, '\n') orelse rest.len;
            const line = std.mem.trim(u8, rest[0..end], " \t\r");
            if (line.len > 0) return line;
        }
    }
    return null;
}

// ---------------------------------------------------------------- tests

fn buildAndFree(gpa: std.mem.Allocator) !void {
    const Args = struct { projectId: []const u8, limit: u32 };
    const body = try buildBody(gpa, "comments:inbox", Args{ .projectId = "p1", .limit = 50 });
    defer gpa.free(body);
}

test "buildBody writes the Convex JSON envelope" {
    const gpa = std.testing.allocator;
    const body = try buildBody(gpa, "teams:list", NoArgs{});
    defer gpa.free(body);
    try std.testing.expectEqualStrings("{\"path\":\"teams:list\",\"args\":{},\"format\":\"json\"}", body);

    const body2 = try buildBody(gpa, "projectAssets:getFolder", .{ .projectId = "abc", .folderId = @as(?[]const u8, null) });
    defer gpa.free(body2);
    try std.testing.expectEqualStrings(
        "{\"path\":\"projectAssets:getFolder\",\"args\":{\"projectId\":\"abc\"},\"format\":\"json\"}",
        body2,
    );
}

test "buildBody survives every allocation failure" {
    try std.testing.checkAllAllocationFailures(std.testing.allocator, buildAndFree, .{});
}

test "parseReply reads a success value" {
    const gpa = std.testing.allocator;
    var reply = try parseReply(gpa, 200, "{\"status\":\"success\",\"value\":[{\"name\":\"Acme\"}]}");
    defer reply.deinit();
    const v = reply.value().?;
    try std.testing.expectEqualStrings("Acme", v.array.items[0].object.get("name").?.string);
}

test "parseReply treats a missing value as null" {
    var reply = try parseReply(std.testing.allocator, 200, "{\"status\":\"success\"}");
    defer reply.deinit();
    try std.testing.expect(reply.value().? == .null);
}

test "parseReply reads a thrown ConvexError" {
    const gpa = std.testing.allocator;
    var reply = try parseReply(gpa, 200,
        \\{"status":"error","errorMessage":"Uncaught ConvexError: A folder named \"Raw\" already exists here.","errorData":"A folder named \"Raw\" already exists here."}
    );
    defer reply.deinit();
    try std.testing.expect(reply.outcome == .failed);
    const msg = try userMessage(gpa, reply);
    defer gpa.free(msg);
    try std.testing.expectEqualStrings("A folder named \"Raw\" already exists here.", msg);
}

test "a thrown {code, message} gives the app the code and the person the message" {
    const gpa = std.testing.allocator;
    var reply = try parseReply(gpa, 200,
        \\{"status":"error","errorMessage":"Uncaught ConvexError: {\"code\":\"UPLOAD_REJECTED\"}","errorData":{"code":"UPLOAD_REJECTED","message":"The file is empty."}}
    );
    defer reply.deinit();
    try std.testing.expectEqualStrings("UPLOAD_REJECTED", reply.errorCode().?);
    const msg = try userMessage(gpa, reply);
    defer gpa.free(msg);
    try std.testing.expectEqualStrings("The file is empty.", msg);

    var plain = try parseReply(gpa, 200, "{\"status\":\"error\",\"errorMessage\":\"x\",\"errorData\":\"UPLOAD_REJECTED\"}");
    defer plain.deinit();
    try std.testing.expect(plain.errorCode() == null);
}

test "parseReply pulls the thrown text out of a plain Error" {
    const gpa = std.testing.allocator;
    var reply = try parseReply(gpa, 200,
        \\{"status":"error","errorMessage":"[CONVEX M(comments:create)] [Request ID: x] Server Error\nUncaught Error: Invalid parent comment\n    at handler"}
    );
    defer reply.deinit();
    const msg = try userMessage(gpa, reply);
    defer gpa.free(msg);
    try std.testing.expectEqualStrings("cutroom couldn't do that: Invalid parent comment", msg);
}

test "parseReply gives a generic message when the server hides the error" {
    const gpa = std.testing.allocator;
    var reply = try parseReply(gpa, 200, "{\"status\":\"error\",\"errorMessage\":\"[Request ID: x] Server Error\"}");
    defer reply.deinit();
    const msg = try userMessage(gpa, reply);
    defer gpa.free(msg);
    try std.testing.expect(std.mem.startsWith(u8, msg, "cutroom couldn't complete that."));
}

test "parseReply flags HTTP 401 as unauthorized" {
    var reply = try parseReply(std.testing.allocator, 401, "{\"code\":\"InvalidAuthHeader\",\"message\":\"Could not parse JWT\"}");
    defer reply.deinit();
    try std.testing.expect(reply.isUnauthorized());
    try std.testing.expectEqualStrings("Could not parse JWT", reply.outcome.unauthorized);
}

test "parseReply keeps HTTP errors with non-JSON bodies" {
    const gpa = std.testing.allocator;
    var reply = try parseReply(gpa, 502, "<html>Bad gateway</html>");
    defer reply.deinit();
    try std.testing.expectEqual(@as(u16, 502), reply.outcome.http_error.status);
    const msg = try userMessage(gpa, reply);
    defer gpa.free(msg);
    try std.testing.expect(std.mem.indexOf(u8, msg, "HTTP 502") != null);
}

test "parseReply rejects a 200 that isn't Convex JSON" {
    try std.testing.expectError(error.MalformedResponse, parseReply(std.testing.allocator, 200, "not json"));
    try std.testing.expectError(error.MalformedResponse, parseReply(std.testing.allocator, 200, "[1,2]"));
    try std.testing.expectError(error.MalformedResponse, parseReply(std.testing.allocator, 200, "{\"other\":true}"));
}

fn parseOnce(gpa: std.mem.Allocator) !void {
    var reply = try parseReply(gpa, 200, "{\"status\":\"success\",\"value\":{\"a\":[1,2,3],\"b\":\"text\"}}");
    reply.deinit();
}

test "parseReply survives every allocation failure" {
    try std.testing.checkAllAllocationFailures(std.testing.allocator, parseOnce, .{});
}

fn messageOnce(gpa: std.mem.Allocator) !void {
    var reply = try parseReply(gpa, 200, "{\"status\":\"error\",\"errorMessage\":\"Uncaught Error: Nope\"}");
    defer reply.deinit();
    const m = try userMessage(gpa, reply);
    gpa.free(m);
}

test "userMessage survives every allocation failure" {
    try std.testing.checkAllAllocationFailures(std.testing.allocator, messageOnce, .{});
}
