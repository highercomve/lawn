//! `zig build test` entry: every module that needs only `std`.

const std = @import("std");

/// The code under test logs warnings on purpose (a refused upload, an
/// unreadable sign-in file); keep them out of the test output.
pub const std_options: std.Options = .{ .log_level = .err };

test {
    _ = @import("transport.zig");
    _ = @import("convex.zig");
    _ = @import("token_store.zig");
    _ = @import("session.zig");
    _ = @import("safepath.zig");
    _ = @import("multipart.zig");
    _ = @import("inbox.zig");
    _ = @import("localfiles.zig");
    _ = @import("storage.zig");
    _ = @import("api.zig");
    _ = @import("transfers/tests.zig");
    _ = @import("network_tests.zig");
    _ = @import("preview.zig");
}
