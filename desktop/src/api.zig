//! Calls to cutroom's Convex functions with the signed-in user's access token.
//!
//! An expired or rejected token is renewed once and the call repeated; every
//! other problem is returned for the caller to show. Replies are parsed into
//! the allocator the caller passes, so a command can hand the value straight
//! back to the page without copying.

const std = @import("std");
const convex = @import("convex.zig");
const session_mod = @import("session.zig");
const transport_mod = @import("transport.zig");

const Allocator = std.mem.Allocator;
const Session = session_mod.Session;

/// Actions talk to storage and the video processor before they answer; queries
/// and mutations are over in seconds.
const action_reply_limit_ms: i64 = 2 * 60 * 1000;
const reply_limit_ms: i64 = 30 * 1000;

pub const CallError = session_mod.Error || convex.ParseError || error{
    /// The server rejected a freshly renewed token.
    Unauthorized,
};

pub fn describe(err: CallError) []const u8 {
    return switch (err) {
        error.Unauthorized => "cutroom didn't accept this app's sign-in. Sign out and sign in again.",
        error.MalformedResponse => "cutroom sent a reply this version of the app doesn't understand. Update the app and try again.",
        else => |e| session_mod.describe(@as(session_mod.Error, e)),
    };
}

/// The Convex functions the page may call through `convex_call`, and the kind
/// of each. The kind comes from here, never from the page, so a query can't be
/// run as a mutation or the other way round. Uploads and downloads call their
/// own functions from Zig (`transfers.zig`) and are not on this list.
pub const page_calls = [_]struct { path: []const u8, kind: convex.Kind }{
    .{ .path = "teams:list", .kind = .query },
    .{ .path = "teams:listWithProjects", .kind = .query },
    .{ .path = "projects:list", .kind = .query },
    .{ .path = "projects:listChildren", .kind = .query },
    .{ .path = "projects:get", .kind = .query },
    .{ .path = "projects:breadcrumb", .kind = .query },
    .{ .path = "projects:create", .kind = .mutation },
    .{ .path = "projects:update", .kind = .mutation },
    // Admins only (the server checks), and only after the page has asked.
    .{ .path = "projects:remove", .kind = .mutation },
    .{ .path = "videos:list", .kind = .query },
    .{ .path = "videos:get", .kind = .query },
    .{ .path = "videos:listVersions", .kind = .query },
    .{ .path = "videos:updateWorkflowStatus", .kind = .mutation },
    .{ .path = "comments:getThreaded", .kind = .query },
    .{ .path = "comments:remove", .kind = .mutation },
    // What the page's <video> plays. The links are signed and short-lived;
    // the page has no network of its own, only the platform's player does.
    .{ .path = "videoActions:getPlaybackSession", .kind = .action },
    .{ .path = "videoActions:getOriginalPlaybackUrl", .kind = .action },
    .{ .path = "projectAssetActions:requestPreview", .kind = .action },
    .{ .path = "projectAssets:getFolder", .kind = .query },
    .{ .path = "projectAssets:list", .kind = .query },
    .{ .path = "projectAssets:createFolder", .kind = .mutation },
    .{ .path = "projectAssets:ensureFolderPath", .kind = .mutation },
    .{ .path = "comments:toggleResolved", .kind = .mutation },
    .{ .path = "comments:create", .kind = .mutation },
};

pub fn pageCallKind(path: []const u8) ?convex.Kind {
    for (page_calls) |c| if (std.mem.eql(u8, c.path, path)) return c.kind;
    return null;
}

pub const Result = union(enum) {
    ok: std.json.Value,
    /// A message for a person: what went wrong, and what to do.
    fail: []const u8,
};

pub const Api = struct {
    gpa: Allocator,
    session: *Session,
    transport: transport_mod.Transport,
    /// Set for work that belongs to one account (`Session.accountNumber`): its
    /// calls fail once someone else is signed in, instead of using their token.
    account: ?u32 = null,

    /// POST `/api/<kind>`. The returned reply's memory comes from `a`.
    pub fn call(self: *Api, a: Allocator, kind: convex.Kind, path: []const u8, args: anytype) CallError!convex.Reply {
        const body = try convex.buildBody(self.gpa, path, args);
        defer self.gpa.free(body);
        const url = try std.fmt.allocPrint(self.gpa, "{s}{s}", .{ self.session.base_url, kind.endpoint() });
        defer self.gpa.free(url);

        const token = try self.session.accessToken(self.account);
        var current = token;
        defer self.session.freeToken(current);

        var reply = try self.send(a, kind, url, body, current);
        if (reply.isUnauthorized()) {
            reply.deinit();
            const renewed = try self.session.renewAfterRejection(current, self.account);
            self.session.freeToken(current);
            current = renewed;
            reply = try self.send(a, kind, url, body, current);
            if (reply.isUnauthorized()) {
                reply.deinit();
                return error.Unauthorized;
            }
        }
        return reply;
    }

    fn send(self: *Api, a: Allocator, kind: convex.Kind, url: []const u8, body: []const u8, token: []const u8) CallError!convex.Reply {
        const bearer = try std.fmt.allocPrint(self.gpa, "Bearer {s}", .{token});
        defer {
            std.crypto.secureZero(u8, bearer);
            self.gpa.free(bearer);
        }
        const resp = try self.transport.send(self.gpa, .{
            .method = .POST,
            .url = url,
            .content_type = "application/json",
            .body = body,
            .authorization = bearer,
            .reply_limit_ms = if (kind == .action) action_reply_limit_ms else reply_limit_ms,
        });
        defer resp.deinit(self.gpa);
        return convex.parseReply(a, resp.status, resp.body);
    }

    /// Whether a link the server sent may be followed or handed to another
    /// app: https, or plain http when the server itself is on this computer.
    pub fn linkAllowed(self: *const Api, url: []const u8) bool {
        if (!session_mod.isPlainUrl(url)) return false;
        return std.ascii.startsWithIgnoreCase(url, "https://") or
            (std.ascii.startsWithIgnoreCase(self.session.base_url, "http://") and std.ascii.startsWithIgnoreCase(url, "http://"));
    }

    /// `call`, with a function that threw turned into a message.
    pub fn run(self: *Api, a: Allocator, kind: convex.Kind, path: []const u8, args: anytype) CallError!Result {
        const reply = try self.call(a, kind, path, args);
        // `reply`'s arena is `a`'s: it lives as long as the caller's allocator does.
        if (reply.value()) |v| return .{ .ok = v };
        return .{ .fail = try convex.userMessage(a, reply) };
    }
};

// ---------------------------------------------------------------- tests

const testing = std.testing;
const Mock = transport_mod.Mock;
const token_store = @import("token_store.zig");

const fake_refresh = "cmVmcmVzaC10b2tlbi1mb3ItdGVzdHMtMDEyMzQ1Njc4OQ";

fn signedInSession(mock: *Mock, tmp: *testing.TmpDir, clock: *const i64) !Session {
    try token_store.save(testing.io, tmp.dir, fake_refresh);
    var s = try Session.init(testing.allocator, testing.io, mock.transport(), "https://cutroom.test", tmp.dir);
    s.now_override = clock;
    try s.load();
    return s;
}

test "a query sends the bearer token and returns the value" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    var mock: Mock = .init(testing.allocator, &.{
        .{ .body = "{\"accessToken\":\"tok.one\",\"expiresIn\":3600}" },
        .{ .body = "{\"status\":\"success\",\"value\":[{\"name\":\"Acme\"}]}" },
    });
    defer mock.deinit();
    const clock: i64 = 1_000;
    var s = try signedInSession(&mock, &tmp, &clock);
    defer s.deinit();
    var api: Api = .{ .gpa = testing.allocator, .session = &s, .transport = mock.transport() };
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();

    const result = try api.run(arena.allocator(), .query, "teams:list", convex.NoArgs{});
    try testing.expectEqualStrings("Acme", result.ok.array.items[0].object.get("name").?.string);
    try testing.expectEqualStrings(
        "POST https://cutroom.test/api/query\nBearer tok.one\n{\"path\":\"teams:list\",\"args\":{},\"format\":\"json\"}",
        mock.log.items[1],
    );
}

test "a 401 renews the token once and repeats the call" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    var mock: Mock = .init(testing.allocator, &.{
        .{ .body = "{\"accessToken\":\"tok.one\",\"expiresIn\":3600}" },
        .{ .status = 401, .body = "{\"code\":\"BadAuthToken\",\"message\":\"expired\"}" },
        .{ .body = "{\"accessToken\":\"tok.two\",\"expiresIn\":3600}" },
        .{ .body = "{\"status\":\"success\",\"value\":7}" },
    });
    defer mock.deinit();
    const clock: i64 = 1_000;
    var s = try signedInSession(&mock, &tmp, &clock);
    defer s.deinit();
    var api: Api = .{ .gpa = testing.allocator, .session = &s, .transport = mock.transport() };
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();

    const result = try api.run(arena.allocator(), .mutation, "comments:toggleResolved", .{ .commentId = "c1" });
    try testing.expectEqual(@as(i64, 7), result.ok.integer);
    try testing.expectEqual(@as(usize, 4), mock.calls());
    try testing.expect(std.mem.indexOf(u8, mock.log.items[1], "Bearer tok.one") != null);
    try testing.expect(std.mem.indexOf(u8, mock.log.items[3], "Bearer tok.two") != null);
    try testing.expect(std.mem.indexOf(u8, mock.log.items[3], "/api/mutation") != null);
}

test "a second 401 is reported, not retried forever" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    var mock: Mock = .init(testing.allocator, &.{
        .{ .body = "{\"accessToken\":\"tok.one\",\"expiresIn\":3600}" },
        .{ .status = 401, .body = "{\"message\":\"no\"}" },
        .{ .body = "{\"accessToken\":\"tok.two\",\"expiresIn\":3600}" },
        .{ .status = 401, .body = "{\"message\":\"no\"}" },
    });
    defer mock.deinit();
    const clock: i64 = 1_000;
    var s = try signedInSession(&mock, &tmp, &clock);
    defer s.deinit();
    var api: Api = .{ .gpa = testing.allocator, .session = &s, .transport = mock.transport() };
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    try testing.expectError(error.Unauthorized, api.run(arena.allocator(), .query, "teams:list", convex.NoArgs{}));
    try testing.expectEqual(@as(usize, 4), mock.calls());
    // Still signed in: the server rejected tokens, not the session.
    try testing.expect(s.isSignedIn());
}

test "a function that threw becomes a message" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    var mock: Mock = .init(testing.allocator, &.{
        .{ .body = "{\"accessToken\":\"tok.one\",\"expiresIn\":3600}" },
        .{ .body = "{\"status\":\"error\",\"errorMessage\":\"x\",\"errorData\":\"A folder named \\\"Raw\\\" already exists here.\"}" },
    });
    defer mock.deinit();
    const clock: i64 = 1_000;
    var s = try signedInSession(&mock, &tmp, &clock);
    defer s.deinit();
    var api: Api = .{ .gpa = testing.allocator, .session = &s, .transport = mock.transport() };
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    const result = try api.run(arena.allocator(), .mutation, "projectAssets:createFolder", .{ .projectId = "p", .name = "Raw" });
    try testing.expectEqualStrings("A folder named \"Raw\" already exists here.", result.fail);
}

test "signed out: no request is made" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    var mock: Mock = .init(testing.allocator, &.{});
    defer mock.deinit();
    const clock: i64 = 0;
    var s = try Session.init(testing.allocator, testing.io, mock.transport(), "https://cutroom.test", tmp.dir);
    s.now_override = &clock;
    defer s.deinit();
    try s.load();
    var api: Api = .{ .gpa = testing.allocator, .session = &s, .transport = mock.transport() };
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    try testing.expectError(error.NotSignedIn, api.call(arena.allocator(), .query, "teams:list", convex.NoArgs{}));
    try testing.expectEqual(@as(usize, 0), mock.calls());
}

test "the page may call only what is on the list, with the kind the list says" {
    try testing.expectEqual(convex.Kind.query, pageCallKind("teams:listWithProjects").?);
    try testing.expectEqual(convex.Kind.mutation, pageCallKind("comments:create").?);
    try testing.expect(pageCallKind("projectAssets:deleteFolder") == null);
    try testing.expectEqual(convex.Kind.mutation, pageCallKind("projects:remove").?);
    try testing.expectEqual(convex.Kind.action, pageCallKind("videoActions:getPlaybackSession").?);
    // Uploads sign their own URLs in Zig.
    try testing.expect(pageCallKind("videoActions:signUploadParts") == null);
    try testing.expect(pageCallKind("desktopAuth:approveLink") == null);
    try testing.expect(pageCallKind("teams:list ") == null);
    try testing.expect(pageCallKind("") == null);
    // No duplicates, and every path is "module:function".
    for (page_calls, 0..) |c, i| {
        try testing.expect(std.mem.indexOfScalar(u8, c.path, ':') != null);
        for (page_calls[i + 1 ..]) |d| try testing.expect(!std.mem.eql(u8, c.path, d.path));
    }
}

test "every call error has a message" {
    inline for (@typeInfo(CallError).error_set.?) |e| {
        const err = @field(CallError, e.name);
        try testing.expect(describe(err).len > 10);
    }
}
