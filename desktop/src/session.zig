//! Who is signed in, and the tokens that prove it.
//!
//! The refresh token lives on disk (`token_store.zig`) and is the only
//! long-lived secret. The access token is an hour-lived ES256 JWT kept in
//! memory only; it is renewed shortly before it expires and once more when
//! the server answers 401. A 401 from `/token` means the session was revoked:
//! the stored token is deleted and the app returns to sign-in.
//!
//! Nothing here logs a token, a device code or a request body.

const std = @import("std");
const transport_mod = @import("transport.zig");
const token_store = @import("token_store.zig");

const Allocator = std.mem.Allocator;
const Transport = transport_mod.Transport;

/// Renew the access token this long before it expires.
pub const refresh_margin_ms: i64 = 2 * 60 * 1000;

pub const Error = transport_mod.Error || error{
    /// There is no session: sign in first.
    NotSignedIn,
    /// The server revoked or no longer knows this session. Already cleaned up.
    SignedOutByServer,
    /// 5xx, 503 "not set up", or a status we don't understand.
    ServerUnavailable,
    /// A 2xx reply that isn't what the API documents.
    BadResponse,
    /// The sign-in file can't be read or written. Not the same as signed out.
    StorageUnavailable,
    /// `poll` before `start`, or after the code expired.
    LinkNotStarted,
};

/// Words for a person, with what to do about it.
pub fn describe(err: Error) []const u8 {
    return switch (err) {
        error.NotSignedIn => "You're signed out. Sign in again.",
        error.SignedOutByServer => "cutroom signed this computer out (the device was removed, or the session expired). Sign in again.",
        error.ServerUnavailable => "cutroom isn't answering properly right now. Try again in a minute.",
        error.BadResponse => "cutroom sent a reply this version of the app doesn't understand. Update the app and try again.",
        error.StorageUnavailable => "Couldn't read or write the saved sign-in on this computer. Check that your user can write to the app's data folder, then try again.",
        error.LinkNotStarted => "That sign-in code is no longer active. Start the sign-in again.",
        else => |e| transport_mod.describe(@as(transport_mod.Error, e)),
    };
}

pub const User = struct {
    name: []const u8 = "",
    email: []const u8 = "",
    picture_url: ?[]const u8 = null,
};

const OwnedUser = struct {
    name: []u8,
    email: []u8,
    picture_url: ?[]u8,

    fn dupe(gpa: Allocator, u: User) Allocator.Error!OwnedUser {
        const name = try gpa.dupe(u8, u.name);
        errdefer gpa.free(name);
        const email = try gpa.dupe(u8, u.email);
        errdefer gpa.free(email);
        const pic = if (u.picture_url) |p| try gpa.dupe(u8, p) else null;
        return .{ .name = name, .email = email, .picture_url = pic };
    }

    fn deinit(o: OwnedUser, gpa: Allocator) void {
        gpa.free(o.name);
        gpa.free(o.email);
        if (o.picture_url) |p| gpa.free(p);
    }

    fn view(o: OwnedUser) User {
        return .{ .name = o.name, .email = o.email, .picture_url = o.picture_url };
    }
};

pub const Phase = enum { signed_out, signed_in, storage_error };

pub const Change = enum { signed_in, signed_out, signed_out_by_server };

pub const Listener = struct {
    ctx: ?*anyopaque = null,
    onChange: *const fn (ctx: ?*anyopaque, change: Change) void,
};

/// A copy of the state for the page, allocated in the caller's arena.
pub const Snapshot = struct {
    state: []const u8,
    user: ?User,
    /// Why the app is in this state, when it isn't the plain one.
    message: ?[]const u8,
};

pub const LinkInfo = struct {
    user_code: []const u8,
    verification_url: []const u8,
    expires_in: u32,
    interval: u32,
};

pub const PollResult = union(enum) {
    pending,
    approved: User,
    denied,
    expired,
    invalid,
};

const Link = struct {
    device_code: []u8,
    interval: u32,
};

pub const Session = struct {
    gpa: Allocator,
    io: std.Io,
    transport: Transport,
    /// `https://host` with no trailing slash. Owned.
    base_url: []u8,
    dir: std.Io.Dir,
    /// Tests pin the clock here (milliseconds since the epoch).
    now_override: ?*const i64 = null,
    listener: ?Listener = null,

    /// Guards everything below. Never held across the network.
    state: std.Io.Mutex = .init,
    /// Serializes token refreshes so concurrent callers share one round trip.
    refresh_gate: std.Io.Mutex = .init,
    /// Held while the saved token and the one in memory change together.
    account_gate: std.Io.Mutex = .init,
    phase: Phase = .signed_out,
    refresh_token: ?[]u8 = null,
    access_token: ?[]u8 = null,
    expires_at_ms: i64 = 0,
    user: ?OwnedUser = null,
    /// Who was signed in before the last sign-out, to recognise them when they return.
    last_user: ?OwnedUser = null,
    /// Goes up when someone else signs in, so work can be tied to the account it was started with.
    account: u32 = 0,
    note: ?[]u8 = null,
    link: ?Link = null,

    pub fn init(gpa: Allocator, io: std.Io, transport: Transport, base_url: []const u8, dir: std.Io.Dir) Allocator.Error!Session {
        const trimmed = std.mem.trimEnd(u8, base_url, "/");
        return .{ .gpa = gpa, .io = io, .transport = transport, .base_url = try gpa.dupe(u8, trimmed), .dir = dir };
    }

    pub fn deinit(s: *Session) void {
        freeSecret(s.gpa, &s.refresh_token);
        freeSecret(s.gpa, &s.access_token);
        if (s.user) |u| u.deinit(s.gpa);
        if (s.last_user) |u| u.deinit(s.gpa);
        if (s.note) |n| s.gpa.free(n);
        if (s.link) |l| {
            std.crypto.secureZero(u8, l.device_code);
            s.gpa.free(l.device_code);
        }
        s.gpa.free(s.base_url);
        s.* = undefined;
    }

    // ------------------------------------------------------------ state

    /// Reads the saved token. A damaged file is set aside and the app starts
    /// signed out; a file that can't be read leaves the app in
    /// `storage_error` with the file untouched, so a later save can't
    /// replace a token that was merely unreadable.
    pub fn load(s: *Session) Allocator.Error!void {
        const loaded = token_store.load(s.gpa, s.io, s.dir) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            error.InvalidTokenFile => {
                token_store.quarantine(s.io, s.dir) catch |qerr| {
                    std.log.warn("session: couldn't set the damaged sign-in file aside ({s})", .{@errorName(qerr)});
                    try s.setPhase(.storage_error, "The saved sign-in is damaged and couldn't be moved aside. Delete session.json in the app's data folder, then restart.");
                    return;
                };
                try s.setPhase(.signed_out, "The saved sign-in was damaged, so it was set aside. Sign in again.");
                return;
            },
            else => |e| {
                std.log.warn("session: couldn't read the saved sign-in ({s})", .{@errorName(e)});
                try s.setPhase(.storage_error, "Couldn't read the saved sign-in. Check the permissions of the app's data folder, then restart.");
                return;
            },
        };
        const token = loaded orelse {
            try s.setPhase(.signed_out, null);
            return;
        };
        s.state.lockUncancelable(s.io);
        defer s.state.unlock(s.io);
        replaceSecret(s.gpa, &s.refresh_token, token);
        s.phase = .signed_in;
        s.setNoteLocked(null) catch {};
    }

    fn setPhase(s: *Session, phase: Phase, note: ?[]const u8) Allocator.Error!void {
        const copy = if (note) |n| try s.gpa.dupe(u8, n) else null;
        s.state.lockUncancelable(s.io);
        defer s.state.unlock(s.io);
        if (s.note) |old| s.gpa.free(old);
        s.note = copy;
        s.phase = phase;
    }

    fn setNoteLocked(s: *Session, note: ?[]const u8) Allocator.Error!void {
        const copy = if (note) |n| try s.gpa.dupe(u8, n) else null;
        if (s.note) |old| s.gpa.free(old);
        s.note = copy;
    }

    pub fn snapshot(s: *Session, a: Allocator) Allocator.Error!Snapshot {
        s.state.lockUncancelable(s.io);
        defer s.state.unlock(s.io);
        const user: ?User = if (s.user) |u| .{
            .name = try a.dupe(u8, u.name),
            .email = try a.dupe(u8, u.email),
            .picture_url = if (u.picture_url) |p| try a.dupe(u8, p) else null,
        } else null;
        return .{
            .state = @tagName(s.phase),
            .user = user,
            .message = if (s.note) |n| try a.dupe(u8, n) else null,
        };
    }

    pub fn isSignedIn(s: *Session) bool {
        s.state.lockUncancelable(s.io);
        defer s.state.unlock(s.io);
        return s.phase == .signed_in;
    }

    /// The account in use, or the last one while signed out. The same person
    /// signing in again keeps the number; anyone else gets a new one.
    pub fn accountNumber(s: *Session) u32 {
        s.state.lockUncancelable(s.io);
        defer s.state.unlock(s.io);
        return s.account;
    }

    /// Needs `state`. An account whose email isn't known is taken for another one.
    fn isSameUserLocked(s: *const Session, user: OwnedUser) bool {
        const known = s.user orelse s.last_user orelse return false;
        return known.email.len > 0 and std.mem.eql(u8, known.email, user.email);
    }

    fn now(s: *const Session) i64 {
        if (s.now_override) |p| return p.*;
        return @intCast(@divFloor(std.Io.Timestamp.now(s.io, .real).nanoseconds, std.time.ns_per_ms));
    }

    fn notify(s: *Session, change: Change) void {
        if (s.listener) |l| l.onChange(l.ctx, change);
    }

    // ---------------------------------------------------------- sign in

    /// Step 1 of the device flow: ask for a code to show the person.
    pub fn startLink(s: *Session, a: Allocator, device_name: []const u8) Error!LinkInfo {
        {
            s.state.lockUncancelable(s.io);
            defer s.state.unlock(s.io);
            if (s.phase == .storage_error) return error.StorageUnavailable;
        }
        const url = try std.fmt.allocPrint(s.gpa, "{s}/http/desktop/link/start", .{s.base_url});
        defer s.gpa.free(url);
        const body = try std.json.Stringify.valueAlloc(s.gpa, .{ .deviceName = device_name }, .{});
        defer s.gpa.free(body);

        const resp = try s.transport.send(s.gpa, .{ .method = .POST, .url = url, .content_type = "application/json", .body = body });
        defer resp.deinit(s.gpa);
        if (resp.status != 200) return error.ServerUnavailable;

        const Wire = struct {
            deviceCode: []const u8,
            userCode: []const u8,
            verificationUrl: []const u8,
            expiresIn: u32 = 600,
            interval: u32 = 3,
        };
        const parsed = try parseJson(Wire, s.gpa, resp.body);
        defer parsed.deinit();
        const w = parsed.value;
        if (w.deviceCode.len == 0 or w.userCode.len == 0) return error.BadResponse;
        if (!s.sameOrigin(w.verificationUrl)) return error.BadResponse;

        const device_code = try s.gpa.dupe(u8, w.deviceCode);
        errdefer {
            std.crypto.secureZero(u8, device_code);
            s.gpa.free(device_code);
        }
        const info: LinkInfo = .{
            .user_code = try a.dupe(u8, w.userCode),
            .verification_url = try a.dupe(u8, w.verificationUrl),
            .expires_in = w.expiresIn,
            .interval = @max(w.interval, 1),
        };

        s.state.lockUncancelable(s.io);
        defer s.state.unlock(s.io);
        if (s.link) |old| {
            std.crypto.secureZero(u8, old.device_code);
            s.gpa.free(old.device_code);
        }
        s.link = .{ .device_code = device_code, .interval = info.interval };
        return info;
    }

    /// Whether `url` is an https address on this server's host.
    fn sameOrigin(s: *const Session, url: []const u8) bool {
        return urlHasOrigin(url, s.base_url);
    }

    /// Step 2: ask whether the person approved the code. On approval the
    /// refresh token is saved before this returns.
    pub fn pollLink(s: *Session, a: Allocator) Error!PollResult {
        const device_code = blk: {
            s.state.lockUncancelable(s.io);
            defer s.state.unlock(s.io);
            const l = s.link orelse return error.LinkNotStarted;
            break :blk try s.gpa.dupe(u8, l.device_code);
        };
        defer {
            std.crypto.secureZero(u8, device_code);
            s.gpa.free(device_code);
        }
        const url = try std.fmt.allocPrint(s.gpa, "{s}/http/desktop/link/poll", .{s.base_url});
        defer s.gpa.free(url);
        const body = try std.json.Stringify.valueAlloc(s.gpa, .{ .deviceCode = device_code }, .{});
        defer {
            std.crypto.secureZero(u8, body);
            s.gpa.free(body);
        }
        const resp = try s.transport.send(s.gpa, .{ .method = .POST, .url = url, .content_type = "application/json", .body = body });
        defer {
            std.crypto.secureZero(u8, resp.body);
            resp.deinit(s.gpa);
        }

        switch (resp.status) {
            202 => return .pending,
            403 => {
                s.dropLink();
                return .denied;
            },
            410 => {
                s.dropLink();
                return .expired;
            },
            400 => {
                s.dropLink();
                return .invalid;
            },
            200 => {},
            else => return error.ServerUnavailable,
        }

        const Wire = struct {
            status: []const u8 = "",
            refreshToken: []const u8 = "",
            user: User_ = .{},
            const User_ = struct { name: []const u8 = "", email: []const u8 = "", pictureUrl: ?[]const u8 = null };
        };
        const parsed = try parseJson(Wire, s.gpa, resp.body);
        defer parsed.deinit();
        const w = parsed.value;
        if (!std.mem.eql(u8, w.status, "approved") or !token_store.isPlausibleToken(w.refreshToken)) return error.BadResponse;

        // Prepare everything that can fail on memory, then save, then commit.
        const token = try s.gpa.dupe(u8, w.refreshToken);
        errdefer {
            std.crypto.secureZero(u8, token);
            s.gpa.free(token);
        }
        const user = try OwnedUser.dupe(s.gpa, .{ .name = w.user.name, .email = w.user.email, .picture_url = w.user.pictureUrl });
        errdefer user.deinit(s.gpa);
        const view: User = .{
            .name = try a.dupe(u8, w.user.name),
            .email = try a.dupe(u8, w.user.email),
            .picture_url = if (w.user.pictureUrl) |p| try a.dupe(u8, p) else null,
        };

        {
            s.account_gate.lockUncancelable(s.io);
            defer s.account_gate.unlock(s.io);
            token_store.save(s.io, s.dir, token) catch |err| {
                std.log.warn("session: couldn't save the sign-in ({s})", .{@errorName(err)});
                return error.StorageUnavailable;
            };
            s.state.lockUncancelable(s.io);
            defer s.state.unlock(s.io);
            replaceSecret(s.gpa, &s.refresh_token, token);
            freeSecret(s.gpa, &s.access_token);
            s.expires_at_ms = 0;
            if (!s.isSameUserLocked(user)) s.account += 1;
            if (s.user) |old| old.deinit(s.gpa);
            s.user = user;
            s.phase = .signed_in;
            s.setNoteLocked(null) catch {};
            if (s.link) |l| {
                std.crypto.secureZero(u8, l.device_code);
                s.gpa.free(l.device_code);
                s.link = null;
            }
        }
        s.notify(.signed_in);
        return .{ .approved = view };
    }

    fn dropLink(s: *Session) void {
        s.state.lockUncancelable(s.io);
        defer s.state.unlock(s.io);
        if (s.link) |l| {
            std.crypto.secureZero(u8, l.device_code);
            s.gpa.free(l.device_code);
            s.link = null;
        }
    }

    /// Forget a pending sign-in (the person closed the code screen).
    pub fn cancelLink(s: *Session) void {
        s.dropLink();
    }

    // ----------------------------------------------------------- tokens

    /// A valid access token, renewed first if it is missing or about to
    /// expire. Free with `freeToken`. With `account`, only while that account
    /// is the one signed in.
    pub fn accessToken(s: *Session, account: ?u32) Error![]u8 {
        {
            s.state.lockUncancelable(s.io);
            defer s.state.unlock(s.io);
            if (s.phase != .signed_in) return if (s.phase == .storage_error) error.StorageUnavailable else error.NotSignedIn;
            if (!s.isAccountLocked(account)) return error.NotSignedIn;
            if (s.access_token) |t| {
                if (s.now() < s.expires_at_ms - refresh_margin_ms) return try s.gpa.dupe(u8, t);
            }
        }
        return s.refresh(null, account);
    }

    /// Needs `state`.
    fn isAccountLocked(s: *const Session, account: ?u32) bool {
        return if (account) |wanted| wanted == s.account else true;
    }

    /// Renew after the server rejected `stale` with 401. If another caller
    /// already renewed, their token is returned without a request.
    pub fn renewAfterRejection(s: *Session, stale: []const u8, account: ?u32) Error![]u8 {
        return s.refresh(stale, account);
    }

    pub fn freeToken(s: *Session, token: []u8) void {
        std.crypto.secureZero(u8, token);
        s.gpa.free(token);
    }

    fn refresh(s: *Session, stale: ?[]const u8, account: ?u32) Error![]u8 {
        s.refresh_gate.lockUncancelable(s.io);
        defer s.refresh_gate.unlock(s.io);

        const refresh_token = blk: {
            s.state.lockUncancelable(s.io);
            defer s.state.unlock(s.io);
            if (s.phase != .signed_in) return if (s.phase == .storage_error) error.StorageUnavailable else error.NotSignedIn;
            if (!s.isAccountLocked(account)) return error.NotSignedIn;
            if (s.access_token) |t| {
                const fresh = s.now() < s.expires_at_ms - refresh_margin_ms;
                const changed = if (stale) |old| !std.mem.eql(u8, old, t) else true;
                if (fresh and changed) return try s.gpa.dupe(u8, t);
            }
            const rt = s.refresh_token orelse return error.NotSignedIn;
            break :blk try s.gpa.dupe(u8, rt);
        };
        defer {
            std.crypto.secureZero(u8, refresh_token);
            s.gpa.free(refresh_token);
        }

        const url = try std.fmt.allocPrint(s.gpa, "{s}/http/desktop/token", .{s.base_url});
        defer s.gpa.free(url);
        const body = try std.json.Stringify.valueAlloc(s.gpa, .{ .refreshToken = refresh_token }, .{});
        defer {
            std.crypto.secureZero(u8, body);
            s.gpa.free(body);
        }
        const resp = try s.transport.send(s.gpa, .{ .method = .POST, .url = url, .content_type = "application/json", .body = body });
        defer {
            std.crypto.secureZero(u8, resp.body);
            resp.deinit(s.gpa);
        }

        if (resp.status == 401) {
            try s.forgetLocally(.signed_out_by_server, refresh_token);
            return error.SignedOutByServer;
        }
        if (resp.status != 200) return error.ServerUnavailable;

        const Wire = struct {
            accessToken: []const u8,
            expiresIn: u32 = 3600,
            user: ?struct { name: []const u8 = "", email: []const u8 = "", pictureUrl: ?[]const u8 = null } = null,
        };
        const parsed = try parseJson(Wire, s.gpa, resp.body);
        defer parsed.deinit();
        const w = parsed.value;
        if (w.accessToken.len == 0) return error.BadResponse;

        const access = try s.gpa.dupe(u8, w.accessToken);
        errdefer {
            std.crypto.secureZero(u8, access);
            s.gpa.free(access);
        }
        const result = try s.gpa.dupe(u8, w.accessToken);
        errdefer {
            std.crypto.secureZero(u8, result);
            s.gpa.free(result);
        }
        const user: ?OwnedUser = if (w.user) |u|
            try OwnedUser.dupe(s.gpa, .{ .name = u.name, .email = u.email, .picture_url = u.pictureUrl })
        else
            null;
        errdefer if (user) |u| u.deinit(s.gpa);

        s.state.lockUncancelable(s.io);
        defer s.state.unlock(s.io);
        // Signed out, or in as someone else, while the server was answering:
        // this token belongs to an account the app no longer uses.
        if (!s.usesTokenLocked(refresh_token)) return error.NotSignedIn;
        replaceSecret(s.gpa, &s.access_token, access);
        s.expires_at_ms = s.now() + @as(i64, w.expiresIn) * std.time.ms_per_s;
        if (user) |u| {
            if (s.user) |old| old.deinit(s.gpa);
            s.user = u;
        }
        return result;
    }

    // ---------------------------------------------------------- sign out

    /// Drop the session on this computer: delete the stored token first (so a
    /// failure leaves the app signed in and says so), then forget it in memory.
    /// With `only`, does nothing when the session uses another refresh token.
    fn forgetLocally(s: *Session, change: Change, only: ?[]const u8) Error!void {
        {
            s.account_gate.lockUncancelable(s.io);
            defer s.account_gate.unlock(s.io);
            if (only) |token| {
                s.state.lockUncancelable(s.io);
                defer s.state.unlock(s.io);
                if (!s.usesTokenLocked(token)) return error.NotSignedIn;
            }
            try s.dropAccount(change);
        }
        s.notify(change);
    }

    /// Needs `state`.
    fn usesTokenLocked(s: *const Session, refresh_token: []const u8) bool {
        const current = s.refresh_token orelse return false;
        return std.mem.eql(u8, current, refresh_token);
    }

    /// Needs `account_gate`.
    fn dropAccount(s: *Session, change: Change) Error!void {
        token_store.clear(s.io, s.dir) catch |err| {
            std.log.warn("session: couldn't delete the saved sign-in ({s})", .{@errorName(err)});
            if (change == .signed_out_by_server) {
                // The server has already ended the session, so a leftover
                // file is dead weight; the next launch removes it the same way.
            } else return error.StorageUnavailable;
        };
        {
            s.state.lockUncancelable(s.io);
            defer s.state.unlock(s.io);
            freeSecret(s.gpa, &s.refresh_token);
            freeSecret(s.gpa, &s.access_token);
            s.expires_at_ms = 0;
            if (s.user) |u| {
                if (s.last_user) |old| old.deinit(s.gpa);
                s.last_user = u;
            }
            s.user = null;
            s.phase = .signed_out;
            const msg: ?[]const u8 = if (change == .signed_out_by_server) describe(error.SignedOutByServer) else null;
            s.setNoteLocked(msg) catch {};
        }
    }

    pub const SignOutResult = struct {
        /// False when cutroom couldn't be reached, so the device stays in the
        /// website's "Desktop apps" list until it is removed there.
        revoked_on_server: bool,
    };

    /// Revoke the session on the server, then delete the stored token.
    pub fn signOut(s: *Session) Error!SignOutResult {
        const refresh_token: ?[]u8 = blk: {
            s.state.lockUncancelable(s.io);
            defer s.state.unlock(s.io);
            break :blk if (s.refresh_token) |t| try s.gpa.dupe(u8, t) else null;
        };
        var revoked = true;
        if (refresh_token) |rt| {
            defer {
                std.crypto.secureZero(u8, rt);
                s.gpa.free(rt);
            }
            revoked = s.revoke(rt) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => false,
            };
        }
        try s.forgetLocally(.signed_out, null);
        return .{ .revoked_on_server = revoked };
    }

    fn revoke(s: *Session, refresh_token: []const u8) Error!bool {
        const url = try std.fmt.allocPrint(s.gpa, "{s}/http/desktop/logout", .{s.base_url});
        defer s.gpa.free(url);
        const body = try std.json.Stringify.valueAlloc(s.gpa, .{ .refreshToken = refresh_token }, .{});
        defer {
            std.crypto.secureZero(u8, body);
            s.gpa.free(body);
        }
        const resp = try s.transport.send(s.gpa, .{ .method = .POST, .url = url, .content_type = "application/json", .body = body });
        defer resp.deinit(s.gpa);
        return resp.status == 204 or resp.status == 200;
    }
};

fn parseJson(comptime T: type, gpa: Allocator, body: []const u8) Error!std.json.Parsed(T) {
    return std.json.parseFromSlice(T, gpa, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        else => return error.BadResponse,
    };
}

fn freeSecret(gpa: Allocator, slot: *?[]u8) void {
    if (slot.*) |t| {
        std.crypto.secureZero(u8, t);
        gpa.free(t);
        slot.* = null;
    }
}

/// Takes ownership of `new` and releases whatever was there.
fn replaceSecret(gpa: Allocator, slot: *?[]u8, new: []u8) void {
    freeSecret(gpa, slot);
    slot.* = new;
}

/// `url` starts with `origin` ("https://host[:port]") followed by `/`, `?`, `#` or nothing.
pub fn urlHasOrigin(url: []const u8, origin: []const u8) bool {
    if (!std.mem.startsWith(u8, url, origin)) return false;
    if (url.len == origin.len) return true;
    return switch (url[origin.len]) {
        '/', '?', '#' => true,
        else => false,
    };
}

/// A server address the app may talk to: `https://host[:port]` and nothing else
/// (no path, credentials, query or spaces). Plain `http` is accepted only for
/// a server on this computer, for developing against a local backend.
pub fn validBaseUrl(url: []const u8) bool {
    const trimmed = std.mem.trimEnd(u8, url, "/");
    const https = "https://";
    const http = "http://";
    var host: []const u8 = undefined;
    var loopback_only = false;
    if (std.ascii.startsWithIgnoreCase(trimmed, https)) {
        host = trimmed[https.len..];
    } else if (std.ascii.startsWithIgnoreCase(trimmed, http)) {
        host = trimmed[http.len..];
        loopback_only = true;
    } else return false;
    if (host.len == 0) return false;
    for (host) |c| switch (c) {
        'a'...'z', 'A'...'Z', '0'...'9', '-', '.', ':', '[', ']' => {},
        else => return false,
    };
    if (loopback_only) {
        const name = if (host[0] == '[') host else if (std.mem.lastIndexOfScalar(u8, host, ':')) |i| host[0..i] else host;
        const bracketed = if (host[0] == '[') name[0 .. (std.mem.indexOfScalar(u8, name, ']') orelse name.len - 1) + 1] else name;
        const ok = std.ascii.eqlIgnoreCase(bracketed, "localhost") or std.mem.eql(u8, bracketed, "127.0.0.1") or std.mem.eql(u8, bracketed, "[::1]");
        if (!ok) return false;
    }
    return true;
}

/// Whether `url` is on `origin` and plain enough to hand to the system browser.
pub fn isOpenableUrl(url: []const u8, origin: []const u8) bool {
    return urlHasOrigin(url, origin) and isPlainUrl(url);
}

/// Whether `url` has no character that means something to a shell or a desktop
/// launcher: no control characters, spaces, quotes, backslashes or angle brackets.
pub fn isPlainUrl(url: []const u8) bool {
    for (url) |c| {
        if (c <= 0x20 or c == 0x7f or c == '\\' or c == '"' or c == '\'' or c == '<' or c == '>') return false;
    }
    return std.unicode.utf8ValidateSlice(url);
}

// ---------------------------------------------------------------- tests

const testing = std.testing;
const Mock = transport_mod.Mock;

test "validBaseUrl accepts https hosts and local http only" {
    try testing.expect(validBaseUrl("https://cutroom.devcrowd.it"));
    try testing.expect(validBaseUrl("https://cutroom.devcrowd.it/"));
    try testing.expect(validBaseUrl("https://staging.example.com:8443"));
    try testing.expect(validBaseUrl("http://localhost:3211"));
    try testing.expect(validBaseUrl("http://127.0.0.1:3211"));
    try testing.expect(validBaseUrl("http://[::1]:3211"));
    try testing.expect(!validBaseUrl("http://cutroom.devcrowd.it"));
    try testing.expect(!validBaseUrl("http://localhost.evil.com"));
    try testing.expect(!validBaseUrl("https://"));
    try testing.expect(!validBaseUrl("cutroom.devcrowd.it"));
    try testing.expect(!validBaseUrl("https://user:pw@cutroom.devcrowd.it"));
    try testing.expect(!validBaseUrl("https://cutroom.devcrowd.it/app"));
    try testing.expect(!validBaseUrl("https://cutroom devcrowd.it"));
    try testing.expect(!validBaseUrl("file:///etc/passwd"));
    try testing.expect(!validBaseUrl(""));
}

test "isOpenableUrl keeps the browser on cutroom and rejects odd characters" {
    const o = "https://cutroom.devcrowd.it";
    try testing.expect(isOpenableUrl("https://cutroom.devcrowd.it/dashboard/acme/p1/v1", o));
    try testing.expect(isOpenableUrl("https://cutroom.devcrowd.it/desktop/link?code=ABCD-2345", o));
    try testing.expect(!isOpenableUrl("https://cutroom.devcrowd.it.evil.com/x", o));
    try testing.expect(!isOpenableUrl("https://evil.com/https://cutroom.devcrowd.it", o));
    try testing.expect(!isOpenableUrl("https://cutroom.devcrowd.it/a b", o));
    try testing.expect(!isOpenableUrl("https://cutroom.devcrowd.it/a\\b", o));
    try testing.expect(!isOpenableUrl("javascript:alert(1)", o));
}

const base = "https://cutroom.test";
const fake_refresh = "cmVmcmVzaC10b2tlbi1mb3ItdGVzdHMtMDEyMzQ1Njc4OQ";
const start_reply =
    \\{"deviceCode":"device-secret-code","userCode":"ABCD-2345","verificationUrl":"https://cutroom.test/desktop/link?code=ABCD-2345","expiresIn":600,"interval":3}
;
const approved_reply = "{\"status\":\"approved\",\"refreshToken\":\"" ++ fake_refresh ++ "\",\"user\":{\"name\":\"Sergio\",\"email\":\"s@example.com\"}}";
const token_reply =
    \\{"accessToken":"access.jwt.one","expiresIn":3600,"user":{"name":"Sergio","email":"s@example.com"}}
;

fn testSession(mock: *Mock, dir: std.Io.Dir, clock: *const i64) !Session {
    var s = try Session.init(testing.allocator, testing.io, mock.transport(), base ++ "/", dir);
    s.now_override = clock;
    return s;
}

test "sign-in: start shows the code, polling pending then approved saves the token" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    var mock: Mock = .init(testing.allocator, &.{
        .{ .body = start_reply },
        .{ .status = 202, .body = "{\"status\":\"pending\"}" },
        .{ .body = approved_reply },
    });
    defer mock.deinit();
    const clock: i64 = 1_000_000;
    var s = try testSession(&mock, tmp.dir, &clock);
    defer s.deinit();
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();

    const info = try s.startLink(arena.allocator(), "sergio-laptop (Linux)");
    try testing.expectEqualStrings("ABCD-2345", info.user_code);
    try testing.expectEqual(@as(u32, 3), info.interval);
    try testing.expect(std.mem.indexOf(u8, mock.log.items[0], "\"deviceName\":\"sergio-laptop (Linux)\"") != null);
    try testing.expect(std.mem.startsWith(u8, mock.log.items[0], "POST https://cutroom.test/http/desktop/link/start"));

    try testing.expect((try s.pollLink(arena.allocator())) == .pending);
    try testing.expect(!s.isSignedIn());

    const result = try s.pollLink(arena.allocator());
    try testing.expectEqualStrings("Sergio", result.approved.name);
    try testing.expect(s.isSignedIn());

    const saved = (try token_store.load(testing.allocator, testing.io, tmp.dir)).?;
    defer testing.allocator.free(saved);
    try testing.expectEqualStrings(fake_refresh, saved);
    // The device code is what is polled with, never the user code.
    try testing.expect(std.mem.indexOf(u8, mock.log.items[1], "device-secret-code") != null);
}

test "sign-in: denied, expired and invalid end the attempt" {
    const cases = [_]struct { status: u16, want: std.meta.Tag(PollResult) }{
        .{ .status = 403, .want = .denied },
        .{ .status = 410, .want = .expired },
        .{ .status = 400, .want = .invalid },
    };
    for (cases) |c| {
        var tmp = testing.tmpDir(.{});
        defer tmp.cleanup();
        var mock: Mock = .init(testing.allocator, &.{ .{ .body = start_reply }, .{ .status = c.status, .body = "{}" } });
        defer mock.deinit();
        const clock: i64 = 0;
        var s = try testSession(&mock, tmp.dir, &clock);
        defer s.deinit();
        var arena: std.heap.ArenaAllocator = .init(testing.allocator);
        defer arena.deinit();
        _ = try s.startLink(arena.allocator(), "d");
        try testing.expectEqual(c.want, std.meta.activeTag(try s.pollLink(arena.allocator())));
        try testing.expectError(error.LinkNotStarted, s.pollLink(arena.allocator()));
        try testing.expect(!s.isSignedIn());
    }
}

test "sign-in: a verification URL on another host is refused" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    var mock: Mock = .init(testing.allocator, &.{.{ .body =
        \\{"deviceCode":"x","userCode":"ABCD-2345","verificationUrl":"https://evil.example/desktop/link?code=ABCD-2345","expiresIn":600,"interval":3}
    }});
    defer mock.deinit();
    const clock: i64 = 0;
    var s = try testSession(&mock, tmp.dir, &clock);
    defer s.deinit();
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    try testing.expectError(error.BadResponse, s.startLink(arena.allocator(), "d"));
}

test "urlHasOrigin only matches the whole host" {
    try testing.expect(urlHasOrigin("https://cutroom.test/a", "https://cutroom.test"));
    try testing.expect(urlHasOrigin("https://cutroom.test", "https://cutroom.test"));
    try testing.expect(!urlHasOrigin("https://cutroom.test.evil.com/a", "https://cutroom.test"));
    try testing.expect(!urlHasOrigin("https://cutroom.test@evil.com/a", "https://cutroom.test"));
    try testing.expect(!urlHasOrigin("http://cutroom.test/a", "https://cutroom.test"));
}

test "tokens: refreshed on first use, reused while fresh, renewed near expiry" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try token_store.save(testing.io, tmp.dir, fake_refresh);
    var mock: Mock = .init(testing.allocator, &.{
        .{ .body = token_reply },
        .{ .body = "{\"accessToken\":\"access.jwt.two\",\"expiresIn\":3600}" },
    });
    defer mock.deinit();
    var clock: i64 = 1_000_000;
    var s = try testSession(&mock, tmp.dir, &clock);
    defer s.deinit();
    try s.load();
    try testing.expect(s.isSignedIn());

    const t1 = try s.accessToken(null);
    defer s.freeToken(t1);
    try testing.expectEqualStrings("access.jwt.one", t1);
    try testing.expectEqual(@as(usize, 1), mock.calls());
    try testing.expect(std.mem.indexOf(u8, mock.log.items[0], "\"refreshToken\":\"" ++ fake_refresh ++ "\"") != null);

    // Still fresh 10 minutes later: no request.
    clock += 10 * 60 * 1000;
    const t2 = try s.accessToken(null);
    defer s.freeToken(t2);
    try testing.expectEqualStrings("access.jwt.one", t2);
    try testing.expectEqual(@as(usize, 1), mock.calls());

    // Inside the two-minute margin before expiry: renewed.
    clock += 49 * 60 * 1000;
    const t3 = try s.accessToken(null);
    defer s.freeToken(t3);
    try testing.expectEqualStrings("access.jwt.two", t3);
    try testing.expectEqual(@as(usize, 2), mock.calls());
}

test "tokens: renewing after a 401 skips the request when someone else renewed" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try token_store.save(testing.io, tmp.dir, fake_refresh);
    var mock: Mock = .init(testing.allocator, &.{
        .{ .body = token_reply },
        .{ .body = "{\"accessToken\":\"access.jwt.two\",\"expiresIn\":3600}" },
    });
    defer mock.deinit();
    const clock: i64 = 5_000_000;
    var s = try testSession(&mock, tmp.dir, &clock);
    defer s.deinit();
    try s.load();

    const first = try s.accessToken(null);
    defer s.freeToken(first);
    // The server rejected `first`: one renewal.
    const second = try s.renewAfterRejection(first, null);
    defer s.freeToken(second);
    try testing.expectEqualStrings("access.jwt.two", second);
    try testing.expectEqual(@as(usize, 2), mock.calls());
    // A second caller whose copy of `first` was also rejected reuses the new token.
    const third = try s.renewAfterRejection(first, null);
    defer s.freeToken(third);
    try testing.expectEqualStrings("access.jwt.two", third);
    try testing.expectEqual(@as(usize, 2), mock.calls());
}

/// Answers `/token` only after the person has signed in as someone else.
const SwitchingTransport = struct {
    session: *Session = undefined,
    token_status: u16,
    new_refresh: []const u8,

    fn transport(t: *SwitchingTransport) Transport {
        return .{ .ctx = t, .sendFn = send };
    }

    fn send(ctx: *anyopaque, gpa: Allocator, req: transport_mod.Request) transport_mod.Error!transport_mod.Response {
        const t: *SwitchingTransport = @ptrCast(@alignCast(ctx));
        if (std.mem.endsWith(u8, req.url, "/link/poll")) {
            return .{ .status = 200, .body = try std.fmt.allocPrint(gpa, "{{\"status\":\"approved\",\"refreshToken\":\"{s}\",\"user\":{{\"name\":\"Other\"}}}}", .{t.new_refresh}) };
        }
        if (std.mem.endsWith(u8, req.url, "/link/start")) return .{ .status = 200, .body = try gpa.dupe(u8, start_reply) };
        var arena: std.heap.ArenaAllocator = .init(gpa);
        defer arena.deinit();
        _ = t.session.startLink(arena.allocator(), "d") catch return error.NetworkFailure;
        _ = t.session.pollLink(arena.allocator()) catch return error.NetworkFailure;
        return .{ .status = t.token_status, .body = try gpa.dupe(u8, token_reply) };
    }
};

test "tokens: a renewal answered after a change of account leaves the new account alone" {
    const other_refresh = "b3RoZXItcmVmcmVzaC10b2tlbi1mb3ItdGVzdHMtMDEyMzQ1Ng";
    for ([_]u16{ 200, 401 }) |status| {
        var tmp = testing.tmpDir(.{});
        defer tmp.cleanup();
        try token_store.save(testing.io, tmp.dir, fake_refresh);
        var net: SwitchingTransport = .{ .token_status = status, .new_refresh = other_refresh };
        var s = try Session.init(testing.allocator, testing.io, net.transport(), base, tmp.dir);
        defer s.deinit();
        net.session = &s;
        try s.load();

        try testing.expectError(error.NotSignedIn, s.accessToken(null));
        // The old account's token wasn't kept, and the new sign-in is intact.
        try testing.expect(s.access_token == null);
        try testing.expect(s.isSignedIn());
        try testing.expectEqualStrings("Other", s.user.?.name);
        const saved = (try token_store.load(testing.allocator, testing.io, tmp.dir)).?;
        defer testing.allocator.free(saved);
        try testing.expectEqualStrings(other_refresh, saved);
    }
}

test "the account number stays for the same person and changes for anyone else" {
    const cases = [_]struct { before: []const u8, after: []const u8, same: bool }{
        .{ .before = "s@example.com", .after = "s@example.com", .same = true },
        .{ .before = "s@example.com", .after = "other@example.com", .same = false },
        // Unknown isn't the same as equal.
        .{ .before = "", .after = "", .same = false },
    };
    for (cases) |c| {
        var arena: std.heap.ArenaAllocator = .init(testing.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        var tmp = testing.tmpDir(.{});
        defer tmp.cleanup();
        try token_store.save(testing.io, tmp.dir, fake_refresh);
        var mock: Mock = .init(testing.allocator, &.{
            .{ .body = try std.fmt.allocPrint(a, "{{\"accessToken\":\"one\",\"user\":{{\"email\":\"{s}\"}}}}", .{c.before}) },
            .{ .status = 204 },
            .{ .body = start_reply },
            .{ .body = try std.fmt.allocPrint(a, "{{\"status\":\"approved\",\"refreshToken\":\"{s}\",\"user\":{{\"email\":\"{s}\"}}}}", .{ fake_refresh, c.after }) },
            .{ .body = token_reply },
        });
        defer mock.deinit();
        const clock: i64 = 0;
        var s = try testSession(&mock, tmp.dir, &clock);
        defer s.deinit();
        try s.load();
        const before = s.accountNumber();
        s.freeToken(try s.accessToken(before));
        _ = try s.signOut();
        try testing.expectEqual(before, s.accountNumber());
        _ = try s.startLink(a, "test");
        try testing.expect(try s.pollLink(a) == .approved);
        try testing.expectEqual(c.same, s.accountNumber() == before);
        if (c.same) {
            s.freeToken(try s.accessToken(before));
        } else {
            try testing.expectError(error.NotSignedIn, s.accessToken(before));
            try testing.expectError(error.NotSignedIn, s.renewAfterRejection("one", before));
        }
    }
}

const ChangeLog = struct {
    last: ?Change = null,
    fn on(ctx: ?*anyopaque, change: Change) void {
        const self: *ChangeLog = @ptrCast(@alignCast(ctx.?));
        self.last = change;
    }
};

test "tokens: 401 from /token signs out, deletes the file and tells the listener" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try token_store.save(testing.io, tmp.dir, fake_refresh);
    var mock: Mock = .init(testing.allocator, &.{.{ .status = 401, .body = "{\"error\":\"Signed out. Sign in again.\"}" }});
    defer mock.deinit();
    const clock: i64 = 0;
    var s = try testSession(&mock, tmp.dir, &clock);
    defer s.deinit();
    var log: ChangeLog = .{};
    s.listener = .{ .ctx = &log, .onChange = ChangeLog.on };
    try s.load();

    try testing.expectError(error.SignedOutByServer, s.accessToken(null));
    try testing.expect(!s.isSignedIn());
    try testing.expectEqual(Change.signed_out_by_server, log.last.?);
    try testing.expect((try token_store.load(testing.allocator, testing.io, tmp.dir)) == null);
    try testing.expectError(error.NotSignedIn, s.accessToken(null));
    try testing.expectEqual(@as(usize, 1), mock.calls());
}

test "tokens: a network failure keeps the session" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try token_store.save(testing.io, tmp.dir, fake_refresh);
    var mock: Mock = .init(testing.allocator, &.{ .{ .fail = error.NetworkFailure }, .{ .status = 503, .body = "{}" } });
    defer mock.deinit();
    const clock: i64 = 0;
    var s = try testSession(&mock, tmp.dir, &clock);
    defer s.deinit();
    try s.load();
    try testing.expectError(error.NetworkFailure, s.accessToken(null));
    try testing.expectError(error.ServerUnavailable, s.accessToken(null));
    try testing.expect(s.isSignedIn());
    const still = (try token_store.load(testing.allocator, testing.io, tmp.dir)).?;
    testing.allocator.free(still);
}

test "sign out revokes on the server, deletes the file, and survives an offline server" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try token_store.save(testing.io, tmp.dir, fake_refresh);
    var mock: Mock = .init(testing.allocator, &.{ .{ .status = 204 }, .{ .fail = error.NetworkFailure } });
    defer mock.deinit();
    const clock: i64 = 0;
    var s = try testSession(&mock, tmp.dir, &clock);
    defer s.deinit();
    try s.load();

    const first = try s.signOut();
    try testing.expect(first.revoked_on_server);
    try testing.expect(std.mem.indexOf(u8, mock.log.items[0], "/http/desktop/logout") != null);
    try testing.expect(std.mem.indexOf(u8, mock.log.items[0], fake_refresh) != null);
    try testing.expect(!s.isSignedIn());
    try testing.expect((try token_store.load(testing.allocator, testing.io, tmp.dir)) == null);

    // Signed in again, but offline: still signed out locally, and told so.
    try token_store.save(testing.io, tmp.dir, fake_refresh);
    try s.load();
    const second = try s.signOut();
    try testing.expect(!second.revoked_on_server);
    try testing.expect(!s.isSignedIn());
    try testing.expect((try token_store.load(testing.allocator, testing.io, tmp.dir)) == null);
}

test "load: a damaged file is set aside and the app starts signed out" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try tmp.dir.writeFile(testing.io, .{ .sub_path = token_store.file_name, .data = "garbage" });
    var mock: Mock = .init(testing.allocator, &.{});
    defer mock.deinit();
    const clock: i64 = 0;
    var s = try testSession(&mock, tmp.dir, &clock);
    defer s.deinit();
    try s.load();
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    const snap = try s.snapshot(arena.allocator());
    try testing.expectEqualStrings("signed_out", snap.state);
    try testing.expect(std.mem.indexOf(u8, snap.message.?, "damaged") != null);
    const kept = try tmp.dir.readFileAlloc(testing.io, token_store.quarantine_name, testing.allocator, .limited(64));
    testing.allocator.free(kept);
}

test "load: an unreadable file is a storage error, not a sign-out, and blocks a new sign-in" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    // A directory where the file should be: reading it fails, its content isn't "invalid".
    try tmp.dir.createDir(testing.io, token_store.file_name, .default_dir);
    var mock: Mock = .init(testing.allocator, &.{});
    defer mock.deinit();
    const clock: i64 = 0;
    var s = try testSession(&mock, tmp.dir, &clock);
    defer s.deinit();
    try s.load();
    var arena: std.heap.ArenaAllocator = .init(testing.allocator);
    defer arena.deinit();
    const snap = try s.snapshot(arena.allocator());
    try testing.expectEqualStrings("storage_error", snap.state);
    try testing.expectError(error.StorageUnavailable, s.startLink(arena.allocator(), "d"));
    try testing.expectEqual(@as(usize, 0), mock.calls());
    // The original is untouched.
    _ = try tmp.dir.statFile(testing.io, token_store.file_name, .{});
}

fn startLinkOnce(gpa: Allocator, dir: std.Io.Dir) !void {
    var mock: Mock = .init(std.heap.page_allocator, &.{ .{ .body = start_reply }, .{ .body = approved_reply } });
    defer mock.deinit();
    const clock: i64 = 0;
    var s = try Session.init(gpa, testing.io, mock.transport(), base, dir);
    defer s.deinit();
    s.now_override = &clock;
    var arena: std.heap.ArenaAllocator = .init(gpa);
    defer arena.deinit();
    _ = try s.startLink(arena.allocator(), "d");
    _ = try s.pollLink(arena.allocator());
}

test "sign-in survives every allocation failure without leaking" {
    var tmp = testing.tmpDir(.{});
    defer tmp.cleanup();
    try testing.checkAllAllocationFailures(testing.allocator, startLinkOnce, .{tmp.dir});
}
