//! The comment inbox: reading `comments:inbox`, remembering what has been
//! seen so each poll asks only for newer notes, and wording the one grouped
//! notification a poll may post.

const std = @import("std");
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

/// Reads the array `comments:inbox` returned. Items whose fields don't fit
/// are a malformed reply, not a reason to drop the rest silently.
pub fn parseItems(a: Allocator, value: std.json.Value) (Allocator.Error || error{MalformedResponse})![]Item {
    return std.json.parseFromValueLeaky([]Item, a, value, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => error.OutOfMemory,
        else => error.MalformedResponse,
    };
}

/// What the poller remembers between polls.
pub const Tracker = struct {
    /// The newest `createdAt` seen, sent back as `since`. Null until the first
    /// poll: notes that were already there at start are not "new".
    newest: ?f64 = null,
    /// New notes since the person last looked at the inbox.
    unread: u32 = 0,

    pub const Observation = struct {
        /// How many of the items are new (they are the first `new_count`, as the list is newest first).
        new_count: usize,
        /// True for the very first poll, which only sets the baseline.
        baseline: bool,
    };

    /// The `since` argument for the next poll.
    pub fn since(t: Tracker) ?f64 {
        return t.newest;
    }

    /// Account for a poll's items (newest first).
    pub fn observe(t: *Tracker, items: []const Item) Observation {
        const previous = t.newest;
        // An empty first poll still leaves a baseline (0 asks for everything,
        // like no `since`), so notes that arrive next count as new.
        var newest: f64 = previous orelse 0;
        var new_count: usize = 0;
        for (items) |item| {
            if (item.createdAt > newest) newest = item.createdAt;
            if (previous) |p| {
                if (item.createdAt > p) new_count += 1;
            }
        }
        t.newest = newest;
        const baseline = previous == null;
        if (!baseline) t.unread +|= @intCast(new_count);
        return .{ .new_count = if (baseline) 0 else new_count, .baseline = baseline };
    }

    /// A manual refresh showed these notes already: move the baseline forward
    /// without counting them as unread or notifying.
    pub fn advance(t: *Tracker, items: []const Item) void {
        var newest: f64 = t.newest orelse 0;
        for (items) |item| {
            if (item.createdAt > newest) newest = item.createdAt;
        }
        t.newest = newest;
    }

    pub fn markRead(t: *Tracker) void {
        t.unread = 0;
    }
};

/// `since` as JSON text. Printing a double with the shortest digits that read
/// back identically keeps the value the server compares against exact.
pub fn writeSince(w: *std.Io.Writer, since: f64) std.Io.Writer.Error!void {
    try w.print("{}", .{since});
}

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

test "the first poll sets a baseline and reports nothing new" {
    var t: Tracker = .{};
    try testing.expect(t.since() == null);
    const items = [_]Item{ note(300, "Ana", "a"), note(200, "Bo", "b") };
    const o = t.observe(&items);
    try testing.expect(o.baseline);
    try testing.expectEqual(@as(usize, 0), o.new_count);
    try testing.expectEqual(@as(f64, 300), t.since().?);
    try testing.expectEqual(@as(u32, 0), t.unread);
}

test "later polls count only notes newer than the newest seen" {
    var t: Tracker = .{};
    _ = t.observe(&.{note(300, "Ana", "a")});
    const o = t.observe(&.{ note(500, "Bo", "b"), note(400, "Cy", "c"), note(300, "Ana", "a again") });
    try testing.expect(!o.baseline);
    try testing.expectEqual(@as(usize, 2), o.new_count);
    try testing.expectEqual(@as(f64, 500), t.since().?);
    try testing.expectEqual(@as(u32, 2), t.unread);

    const empty = t.observe(&.{});
    try testing.expectEqual(@as(usize, 0), empty.new_count);
    try testing.expectEqual(@as(f64, 500), t.since().?);

    t.markRead();
    try testing.expectEqual(@as(u32, 0), t.unread);
    _ = t.observe(&.{note(600, "Di", "d")});
    try testing.expectEqual(@as(u32, 1), t.unread);
}

test "a refresh moves the baseline without counting unread" {
    var t: Tracker = .{};
    t.advance(&.{ note(300, "Ana", "a"), note(200, "Bo", "b") });
    try testing.expectEqual(@as(f64, 300), t.since().?);
    try testing.expectEqual(@as(u32, 0), t.unread);
    t.advance(&.{note(100, "Old", "c")});
    try testing.expectEqual(@as(f64, 300), t.since().?);
    const o = t.observe(&.{note(400, "Cy", "d")});
    try testing.expect(!o.baseline);
    try testing.expectEqual(@as(usize, 1), o.new_count);
}

test "an empty first poll still makes the next notes count as new" {
    var t: Tracker = .{};
    const first = t.observe(&.{});
    try testing.expect(first.baseline);
    try testing.expect(t.since() != null);
    const second = t.observe(&.{note(1_733_512_345_678.5, "Ana", "hi")});
    try testing.expect(!second.baseline);
    try testing.expectEqual(@as(usize, 1), second.new_count);
}

test "since survives the trip through JSON text exactly" {
    const created: f64 = 1_733_512_345_678.123456;
    var buf: [64]u8 = undefined;
    var w: std.Io.Writer = .fixed(&buf);
    try writeSince(&w, created);
    const back = try std.fmt.parseFloat(f64, w.buffered());
    try testing.expectEqual(created, back);
    // And through std.json, which is how the request body is written.
    const body = try std.json.Stringify.valueAlloc(testing.allocator, .{ .since = created }, .{});
    defer testing.allocator.free(body);
    const parsed = try std.json.parseFromSlice(struct { since: f64 }, testing.allocator, body, .{});
    defer parsed.deinit();
    try testing.expectEqual(created, parsed.value.since);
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
