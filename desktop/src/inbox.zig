//! The comment inbox: the list the page shows (`comments:inbox`), the poll for
//! newer notes (`comments:inboxSince`), and wording the one grouped
//! notification a poll may post.

const std = @import("std");
const api_mod = @import("api.zig");
const Allocator = std.mem.Allocator;

/// One open note from someone else, as `comments:inbox` returns it.
pub const Item = struct {
    commentId: []const u8,
    videoId: []const u8,
    videoTitle: []const u8,
    projectId: []const u8,
    projectName: []const u8,
    teamName: []const u8,
    teamSlug: []const u8,
    authorName: []const u8,
    isGuest: bool = false,
    text: []const u8,
    timestampSeconds: f64 = 0,
    /// The comment's `_creationTime`: milliseconds, with a fraction.
    createdAt: f64,
    webPath: []const u8,
};

pub const poll_interval_seconds = 60;
pub const page_size = 100;
/// Pages one poll reads at most; the next poll goes on from there.
pub const max_pages_per_poll = 10;

/// Reads the array `comments:inbox` returned. Items whose fields don't fit
/// are a malformed reply, not a reason to drop the rest silently.
pub fn parseItems(a: Allocator, value: std.json.Value) (Allocator.Error || error{MalformedResponse})![]Item {
    return std.json.parseFromValueLeaky([]Item, a, value, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => error.OutOfMemory,
        else => error.MalformedResponse,
    };
}

/// What `comments:inboxSince` returns: open notes, oldest first.
const Page = struct {
    items: []const Item,
    /// Everything up to here has been read: the next call's `since`.
    next: f64,
    hasMore: bool,
};

pub const Poll = struct {
    /// The notes nobody has been told about yet, newest first.
    new: []const Item = &.{},
    unread: u32 = 0,
    /// Why the poll stopped early. `new` still has what was read before that.
    problem: ?[]const u8 = null,
};

/// Follows the inbox of whoever is signed in. The poller's thread, the page's
/// calls and the tray use it at once; `mutex` guards everything below it and
/// is never held during a request.
pub const Follower = struct {
    io: std.Io,
    api: *api_mod.Api,

    mutex: std.Io.Mutex = .init,
    /// How far the notes have been read, as the server's `next`. Null until the
    /// first poll: notes that were already there at start are not "new".
    since: ?f64 = null,
    /// New notes since the person last looked at the inbox.
    unread: u32 = 0,
    /// The notes the page showed last (hashes of their ids): they need no announcement.
    shown: [page_size]u64 = undefined,
    shown_len: usize = 0,
    /// Goes up when the account changes, so an answer for the old one is dropped.
    account: u32 = 0,

    pub fn reset(f: *Follower) void {
        f.mutex.lockUncancelable(f.io);
        defer f.mutex.unlock(f.io);
        f.since = null;
        f.unread = 0;
        f.shown_len = 0;
        f.account +%= 1;
    }

    /// The page shows these notes. How far the poll has read stays as it is:
    /// the page's list is cut off, and what it left out must still be announced.
    pub fn show(f: *Follower, items: []const Item) void {
        f.mutex.lockUncancelable(f.io);
        defer f.mutex.unlock(f.io);
        f.shown_len = @min(items.len, f.shown.len);
        for (f.shown[0..f.shown_len], items[0..f.shown_len]) |*id, item| id.* = idHash(item);
    }

    pub fn markRead(f: *Follower) void {
        f.mutex.lockUncancelable(f.io);
        defer f.mutex.unlock(f.io);
        f.unread = 0;
    }

    pub fn unreadCount(f: *Follower) u32 {
        f.mutex.lockUncancelable(f.io);
        defer f.mutex.unlock(f.io);
        return f.unread;
    }

    /// Reads what is new, page by page. The first poll only finds out where
    /// "new" starts. Everything returned lives in `a`.
    pub fn poll(f: *Follower, a: Allocator) Poll {
        f.mutex.lockUncancelable(f.io);
        const account = f.account;
        const start = f.since;
        f.mutex.unlock(f.io);

        var new: std.ArrayList(Item) = .empty;
        var problem: ?[]const u8 = null;
        if (start) |from| {
            f.readPages(a, account, from, &new, &problem) catch |err| {
                problem = api_mod.describe(err);
            };
        } else {
            f.findStart(a, account, &problem) catch |err| {
                problem = api_mod.describe(err);
            };
        }
        std.mem.reverse(Item, new.items);
        return .{ .new = new.items, .unread = f.unreadCount(), .problem = problem };
    }

    /// The newest note there is by the server's clock, which this computer's may not match.
    fn findStart(f: *Follower, a: Allocator, account: u32, problem: *?[]const u8) api_mod.CallError!void {
        const value = switch (try f.api.run(a, .query, "comments:inbox", .{ .limit = 1 })) {
            .ok => |v| v,
            .fail => |msg| {
                problem.* = msg;
                return;
            },
        };
        const items = try parseItems(a, value);
        f.mutex.lockUncancelable(f.io);
        defer f.mutex.unlock(f.io);
        if (f.account != account) return;
        f.since = if (items.len > 0) items[0].createdAt else 0;
    }

    fn readPages(f: *Follower, a: Allocator, account: u32, from: f64, new: *std.ArrayList(Item), problem: *?[]const u8) api_mod.CallError!void {
        var since = from;
        for (0..max_pages_per_poll) |_| {
            const value = switch (try f.api.run(a, .query, "comments:inboxSince", .{ .since = since, .limit = page_size })) {
                .ok => |v| v,
                .fail => |msg| {
                    problem.* = msg;
                    return;
                },
            };
            const page = std.json.parseFromValueLeaky(Page, a, value, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => return error.MalformedResponse,
            };
            // More to read but nothing passed would ask for the same page for ever.
            if (page.next < since or (page.hasMore and page.next == since)) return error.MalformedResponse;
            // Before anything is marked as read: running out of memory must not lose the page.
            try new.ensureUnusedCapacity(a, page.items.len);
            if (!f.take(account, since, page, new)) return;
            since = page.next;
            if (!page.hasMore) return;
        }
    }

    /// Takes a page's new notes and moves on past it. False when the account changed meanwhile.
    fn take(f: *Follower, account: u32, since: f64, page: Page, new: *std.ArrayList(Item)) bool {
        f.mutex.lockUncancelable(f.io);
        defer f.mutex.unlock(f.io);
        if (f.account != account) {
            // What was read before belongs to the old account too.
            new.clearRetainingCapacity();
            return false;
        }
        for (page.items) |item| {
            // Notes past `next` come again with the next page.
            if (item.createdAt <= since or item.createdAt > page.next) continue;
            if (std.mem.indexOfScalar(u64, f.shown[0..f.shown_len], idHash(item)) != null) continue;
            new.appendAssumeCapacity(item);
            f.unread +|= 1;
        }
        f.since = page.next;
        return true;
    }

    fn idHash(item: Item) u64 {
        return std.hash.Wyhash.hash(0, item.commentId);
    }
};

/// "m:ss", with minutes not wrapping at 60 (a 90 minute cut shows 90:00).
pub fn formatTimecode(buf: []u8, seconds: f64) []const u8 {
    const whole: u64 = if (std.math.isFinite(seconds) and seconds > 0) @intFromFloat(@floor(seconds)) else 0;
    return std.fmt.bufPrint(buf, "{d}:{d:0>2}", .{ whole / 60, whole % 60 }) catch "0:00";
}

pub const Notice = struct { title: []u8, body: []u8 };

/// One notification for a poll's new notes. `new` are the items to mention,
/// newest first, and must not be empty.
pub fn composeNotice(gpa: Allocator, new: []const Item) Allocator.Error!Notice {
    std.debug.assert(new.len > 0);
    const first = new[0];
    var tc_buf: [24]u8 = undefined;
    const tc = formatTimecode(&tc_buf, first.timestampSeconds);
    const text = try oneLine(gpa, first.text, 140);
    defer gpa.free(text);
    const who = if (first.isGuest)
        try std.fmt.allocPrint(gpa, "{s} (guest)", .{first.authorName})
    else
        try gpa.dupe(u8, first.authorName);
    defer gpa.free(who);

    const title = if (new.len == 1)
        try std.fmt.allocPrint(gpa, "New note on {s}", .{first.videoTitle})
    else
        try std.fmt.allocPrint(gpa, "{d} new notes on cutroom", .{new.len});
    errdefer gpa.free(title);
    const body = if (new.len == 1)
        try std.fmt.allocPrint(gpa, "{s} at {s}: {s}", .{ who, tc, text })
    else
        try std.fmt.allocPrint(gpa, "{s} on {s} at {s}: {s}\nand {d} more", .{ who, first.videoTitle, tc, text, new.len - 1 });
    return .{ .title = title, .body = body };
}

/// Newlines and runs of spaces collapsed, cut to `max` bytes on a character
/// boundary with an ellipsis. Owned by `gpa`.
pub fn oneLine(gpa: Allocator, text: []const u8, max: usize) Allocator.Error![]u8 {
    var out: std.ArrayList(u8) = .empty;
    errdefer out.deinit(gpa);
    var pending_space = false;
    var truncated = false;
    for (text) |c| {
        const is_space = c == ' ' or c == '\n' or c == '\r' or c == '\t';
        if (is_space) {
            pending_space = out.items.len > 0;
            continue;
        }
        if (out.items.len + 1 + @as(usize, @intFromBool(pending_space)) > max) {
            truncated = true;
            break;
        }
        if (pending_space) {
            try out.append(gpa, ' ');
            pending_space = false;
        }
        try out.append(gpa, c);
    }
    if (truncated) {
        // Back up to the start of a character, then add the ellipsis.
        while (out.items.len > 0 and (out.items[out.items.len - 1] & 0xC0) == 0x80) out.items.len -= 1;
        if (out.items.len > 0 and out.items[out.items.len - 1] >= 0xC0) out.items.len -= 1;
        try out.appendSlice(gpa, "…");
    }
    return out.toOwnedSlice(gpa);
}

// ---------------------------------------------------------------- tests

const testing = std.testing;
const session_mod = @import("session.zig");
const token_store = @import("token_store.zig");
const transport_mod = @import("transport.zig");

fn note(created: f64, author: []const u8, text: []const u8) Item {
    return .{
        .commentId = "c",
        .videoId = "v",
        .videoTitle = "Cut v2",
        .projectId = "p",
        .projectName = "Spring",
        .teamName = "Acme",
        .teamSlug = "acme",
        .authorName = author,
        .text = text,
        .timestampSeconds = 83.4,
        .createdAt = created,
        .webPath = "/dashboard/acme/p/v",
    };
}

/// cutroom's side of the inbox: notes with their times, answered page by page.
const FakeServer = struct {
    const Note = struct { at: f64, own: bool = false };

    notes: []const Note,
    /// Calls to the inbox so far, and the one that fails (counted from 1).
    asked: usize = 0,
    fail_at: usize = 0,
    /// Told of every call before it is answered.
    during: ?*Follower = null,

    fn transport(s: *FakeServer) transport_mod.Transport {
        return .{ .ctx = s, .sendFn = send };
    }

    fn send(ctx: *anyopaque, gpa: Allocator, req: transport_mod.Request) transport_mod.Error!transport_mod.Response {
        const s: *FakeServer = @ptrCast(@alignCast(ctx));
        if (std.mem.endsWith(u8, req.url, "/token")) return .{ .status = 200, .body = try gpa.dupe(u8, "{\"accessToken\":\"tok\",\"expiresIn\":3600}") };
        s.asked += 1;
        if (s.asked == s.fail_at) return error.NetworkFailure;
        if (s.during) |f| f.reset();
        const Call = struct { path: []const u8, args: struct { since: f64 = 0, limit: usize } };
        const call = std.json.parseFromSlice(Call, gpa, req.body.?, .{ .ignore_unknown_fields = true }) catch return error.NetworkFailure;
        defer call.deinit();
        const args = call.value.args;

        var arena: std.heap.ArenaAllocator = .init(gpa);
        defer arena.deinit();
        const a = arena.allocator();
        var items: std.ArrayList(Item) = .empty;
        if (std.mem.eql(u8, call.value.path, "comments:inbox")) {
            var i = s.notes.len;
            while (i > 0 and items.items.len < args.limit) {
                i -= 1;
                if (!s.notes[i].own) try items.append(a, try item(a, s.notes[i].at));
            }
            return answer(gpa, items.items);
        }
        // A page is `limit` notes read, own ones included.
        var next = args.since;
        var read: usize = 0;
        var more = false;
        for (s.notes) |n| {
            if (n.at <= args.since) continue;
            if (read == args.limit) {
                more = true;
                break;
            }
            read += 1;
            next = n.at;
            if (!n.own) try items.append(a, try item(a, n.at));
        }
        return answer(gpa, .{ .items = items.items, .next = next, .hasMore = more });
    }

    fn item(a: Allocator, at: f64) Allocator.Error!Item {
        var n = note(at, "Ana", "hi");
        n.commentId = try std.fmt.allocPrint(a, "c{d}", .{at});
        return n;
    }

    fn answer(gpa: Allocator, value: anytype) Allocator.Error!transport_mod.Response {
        return .{ .status = 200, .body = try std.json.Stringify.valueAlloc(gpa, .{ .status = "success", .value = value }, .{}) };
    }
};

const Rig = struct {
    tmp: testing.TmpDir,
    server: FakeServer,
    session: session_mod.Session,
    api: api_mod.Api,
    follower: Follower,
    arena: std.heap.ArenaAllocator,

    fn init(r: *Rig, notes: []const FakeServer.Note) !void {
        r.tmp = testing.tmpDir(.{});
        errdefer r.tmp.cleanup();
        try token_store.save(testing.io, r.tmp.dir, "cmVmcmVzaC10b2tlbi1mb3ItdGVzdHMtMDEyMzQ1Njc4OQ");
        r.server = .{ .notes = notes };
        r.session = try session_mod.Session.init(testing.allocator, testing.io, r.server.transport(), "https://cutroom.test", r.tmp.dir);
        errdefer r.session.deinit();
        try r.session.load();
        r.api = .{ .gpa = testing.allocator, .session = &r.session, .transport = r.server.transport() };
        r.follower = .{ .io = testing.io, .api = &r.api };
        r.arena = .init(testing.allocator);
    }
    fn deinit(r: *Rig) void {
        r.arena.deinit();
        r.session.deinit();
        r.tmp.cleanup();
    }
    fn poll(r: *Rig) Poll {
        return r.follower.poll(r.arena.allocator());
    }
};

/// Notes at 1, 2, 3 and so on.
fn notesUpTo(comptime n: usize) [n]FakeServer.Note {
    var out: [n]FakeServer.Note = undefined;
    for (&out, 1..) |*o, i| o.* = .{ .at = @floatFromInt(i) };
    return out;
}

test "the first poll only finds out where new notes start" {
    const notes = notesUpTo(5);
    var r: Rig = undefined;
    try r.init(notes[0..3]);
    defer r.deinit();
    try testing.expectEqual(@as(usize, 0), r.poll().new.len);
    try testing.expectEqual(@as(f64, 3), r.follower.since.?);
    try testing.expectEqual(@as(usize, 0), r.poll().new.len);

    r.server.notes = &notes;
    const p = r.poll();
    try testing.expect(p.problem == null);
    try testing.expectEqual(@as(usize, 2), p.new.len);
    try testing.expectEqual(@as(f64, 5), p.new[0].createdAt); // newest first
    try testing.expectEqual(@as(u32, 2), p.unread);
    try testing.expectEqual(@as(usize, 0), r.poll().new.len);
    r.follower.markRead();
    try testing.expectEqual(@as(u32, 0), r.follower.unreadCount());
}

test "notes that come after an empty first poll are new" {
    var r: Rig = undefined;
    try r.init(&.{});
    defer r.deinit();
    _ = r.poll();
    r.server.notes = &.{.{ .at = 1_733_512_345_678.123456 }};
    try testing.expectEqual(@as(usize, 1), r.poll().new.len);
    // The time goes to the server and back without losing its fraction.
    try testing.expectEqual(@as(f64, 1_733_512_345_678.123456), r.follower.since.?);
    try testing.expectEqual(@as(usize, 0), r.poll().new.len);
}

test "a burst of more notes than a page holds is announced whole, in one poll" {
    const notes = notesUpTo(251);
    var r: Rig = undefined;
    try r.init(notes[0..1]);
    defer r.deinit();
    _ = r.poll();
    r.server.notes = &notes;
    const p = r.poll();
    try testing.expectEqual(@as(usize, 250), p.new.len);
    try testing.expectEqual(@as(f64, 2), p.new[249].createdAt); // the oldest isn't skipped
    try testing.expectEqual(@as(u32, 250), p.unread);
    try testing.expectEqual(@as(usize, 1 + 3), r.server.asked);
}

test "a poll reads a limited number of pages, and the next one goes on from there" {
    const notes = comptime blk: {
        @setEvalBranchQuota(10_000);
        break :blk notesUpTo(max_pages_per_poll * page_size + 51);
    };
    var r: Rig = undefined;
    try r.init(notes[0..1]);
    defer r.deinit();
    _ = r.poll();
    r.server.notes = &notes;
    try testing.expectEqual(@as(usize, max_pages_per_poll * page_size), r.poll().new.len);
    const rest = r.poll();
    try testing.expectEqual(@as(usize, 50), rest.new.len);
    try testing.expectEqual(@as(u32, notes.len - 1), rest.unread);
}

test "a page of only the person's own notes doesn't hide the note behind it" {
    var notes = notesUpTo(151);
    for (notes[1..150]) |*n| n.own = true;
    var r: Rig = undefined;
    try r.init(notes[0..1]);
    defer r.deinit();
    _ = r.poll();
    r.server.notes = &notes;
    const p = r.poll();
    try testing.expectEqual(@as(usize, 1), p.new.len);
    try testing.expectEqual(@as(f64, 151), p.new[0].createdAt);
}

test "a poll that fails half way announces what it read, and the next one the rest" {
    const notes = notesUpTo(151);
    var r: Rig = undefined;
    try r.init(notes[0..1]);
    defer r.deinit();
    _ = r.poll();
    r.server.notes = &notes;
    r.server.fail_at = 3; // the second page
    const first = r.poll();
    try testing.expect(first.problem != null);
    try testing.expectEqual(@as(usize, 100), first.new.len);
    const second = r.poll();
    try testing.expect(second.problem == null);
    try testing.expectEqual(@as(usize, 50), second.new.len);
    try testing.expectEqual(@as(u32, 150), second.unread);
}

test "notes the page has shown aren't announced, but the ones its list left out are" {
    const notes = notesUpTo(151);
    var r: Rig = undefined;
    try r.init(notes[0..1]);
    defer r.deinit();
    _ = r.poll();
    r.server.notes = &notes;
    // The page's list: the newest hundred.
    const a = r.arena.allocator();
    const listed = (try r.api.run(a, .query, "comments:inbox", .{ .limit = page_size })).ok;
    r.follower.show(try parseItems(a, listed));
    const p = r.poll();
    try testing.expectEqual(@as(usize, 50), p.new.len);
    try testing.expectEqual(@as(f64, 51), p.new[0].createdAt);
}

test "an answer that arrives after the account changed is dropped" {
    const notes = notesUpTo(3);
    var r: Rig = undefined;
    try r.init(notes[0..1]);
    defer r.deinit();
    r.server.during = &r.follower;
    _ = r.poll(); // the first poll
    try testing.expect(r.follower.since == null);

    r.server.during = null;
    _ = r.poll();
    r.server.notes = &notes;
    r.server.during = &r.follower;
    try testing.expectEqual(@as(usize, 0), r.poll().new.len);
    try testing.expect(r.follower.since == null);
    try testing.expectEqual(@as(u32, 0), r.follower.unreadCount());
}

test "a server that never moves on isn't asked for ever" {
    const Stuck = struct {
        fn send(_: *anyopaque, gpa: Allocator, req: transport_mod.Request) transport_mod.Error!transport_mod.Response {
            const token = std.mem.endsWith(u8, req.url, "/token");
            return .{ .status = 200, .body = try gpa.dupe(u8, if (token) "{\"accessToken\":\"tok\",\"expiresIn\":3600}" else "{\"status\":\"success\",\"value\":{\"items\":[],\"next\":7,\"hasMore\":true}}") };
        }
    };
    var r: Rig = undefined;
    try r.init(&.{});
    defer r.deinit();
    r.api.transport.sendFn = Stuck.send;
    r.follower.since = 7;
    const p = r.poll();
    try testing.expect(p.problem != null);
    try testing.expectEqual(@as(f64, 7), r.follower.since.?);
}

test "timecodes are m:ss" {
    var buf: [24]u8 = undefined;
    try testing.expectEqualStrings("0:00", formatTimecode(&buf, 0));
    try testing.expectEqualStrings("0:09", formatTimecode(&buf, 9.9));
    try testing.expectEqualStrings("1:23", formatTimecode(&buf, 83.4));
    try testing.expectEqualStrings("90:00", formatTimecode(&buf, 5400));
    try testing.expectEqualStrings("0:00", formatTimecode(&buf, -3));
    try testing.expectEqualStrings("0:00", formatTimecode(&buf, std.math.nan(f64)));
}

test "one new note names the video, the author and the timecode" {
    const n = try composeNotice(testing.allocator, &.{note(1, "Ana", "Cut the\nlong pause here")});
    defer testing.allocator.free(n.title);
    defer testing.allocator.free(n.body);
    try testing.expectEqualStrings("New note on Cut v2", n.title);
    try testing.expectEqualStrings("Ana at 1:23: Cut the long pause here", n.body);
}

test "several new notes become one grouped notification" {
    var guest = note(3, "Visitor", "Love it");
    guest.isGuest = true;
    const n = try composeNotice(testing.allocator, &.{ guest, note(2, "Bo", "b"), note(1, "Cy", "c") });
    defer testing.allocator.free(n.title);
    defer testing.allocator.free(n.body);
    try testing.expectEqualStrings("3 new notes on cutroom", n.title);
    try testing.expectEqualStrings("Visitor (guest) on Cut v2 at 1:23: Love it\nand 2 more", n.body);
}

test "oneLine cuts on a character boundary" {
    const gpa = testing.allocator;
    const cut = try oneLine(gpa, "ñandú ñandú ñandú", 8);
    defer gpa.free(cut);
    try testing.expect(std.unicode.utf8ValidateSlice(cut));
    try testing.expect(std.mem.endsWith(u8, cut, "…"));
    const short = try oneLine(gpa, "  hi   there \n", 50);
    defer gpa.free(short);
    try testing.expectEqualStrings("hi there", short);
}

test "parseItems reads the server's shape" {
    const text =
        \\[{"commentId":"c1","videoId":"v1","videoTitle":"Cut","projectId":"p1","projectName":"Spring",
        \\"teamName":"Acme","teamSlug":"acme","authorName":"Ana","isGuest":false,"text":"hi",
        \\"timestampSeconds":12.5,"createdAt":1733512345678.5,"webPath":"/dashboard/acme/p1/v1","extra":1}]
    ;
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    const value = try std.json.parseFromSliceLeaky(std.json.Value, arena.allocator(), text, .{});
    const items = try parseItems(arena.allocator(), value);
    try testing.expectEqual(@as(usize, 1), items.len);
    try testing.expectEqualStrings("Ana", items[0].authorName);
    try testing.expectEqual(@as(f64, 1733512345678.5), items[0].createdAt);

    const bad = try std.json.parseFromSliceLeaky(std.json.Value, arena.allocator(), "[{\"commentId\":1}]", .{});
    try testing.expectError(error.MalformedResponse, parseItems(arena.allocator(), bad));
}

fn noticeOnce(gpa: Allocator) !void {
    const n = try composeNotice(gpa, &.{ note(2, "Ana", "some text here"), note(1, "Bo", "x") });
    gpa.free(n.title);
    gpa.free(n.body);
}

test "composeNotice survives every allocation failure" {
    try testing.checkAllAllocationFailures(testing.allocator, noticeOnce, .{});
}

fn lineOnce(gpa: Allocator) !void {
    const s = try oneLine(gpa, "a rather long line of text that gets cut", 10);
    gpa.free(s);
}

test "oneLine survives every allocation failure" {
    try testing.checkAllAllocationFailures(testing.allocator, lineOnce, .{});
}
