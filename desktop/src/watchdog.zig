//! Stops network work that stands still.
//!
//! `std.http.Client` has no timeouts in Zig 0.16 (and `std.Io.Threaded` panics
//! when a connect is given one), so a connection that dies without a word, as
//! after a laptop sleeps or changes Wi-Fi, would block its thread for as long
//! as the system keeps the socket. A `Watchdog` runs the request as a
//! cancelable `std.Io` task and cancels it, which interrupts the blocked
//! system call on Linux, macOS and Windows, when nothing has moved for the
//! current step's limit or when the person cancelled the transfer. The total
//! time is never limited: a slow transfer that keeps moving goes on.
//!
//! One step can't be interrupted: macOS resolves names with `getaddrinfo`,
//! which ignores the cancel and ends on the resolver's own limit.

const std = @import("std");

/// How long each step of a request may stand still, in milliseconds.
pub const Limits = struct {
    /// Name lookup, connect and TLS handshake together.
    connect_ms: i64 = 30_000,
    /// Between two pieces of a body, sent or received.
    idle_ms: i64 = 60_000,
};

/// How often a waiting caller looks at the clock and the cancel flag.
const tick_ms = 100;

pub const Watchdog = struct {
    io: std.Io,
    cancel_ctx: ?*anyopaque = null,
    cancelledFn: *const fn (ctx: ?*anyopaque) bool = never,
    limit_ms: std.atomic.Value(i64) = .init(0),
    moved_at_ms: std.atomic.Value(i64) = .init(0),
    stopping: std.atomic.Value(bool) = .init(false),
    done: std.Io.Event = .unset,

    fn never(_: ?*anyopaque) bool {
        return false;
    }

    pub const Error = error{
        /// Nothing moved for the step's limit.
        Stalled,
        Cancelled,
        /// The task couldn't be started: no memory or no thread for it.
        OutOfMemory,
    };

    /// The work starts a step that may stand still for `limit_ms`.
    pub fn step(w: *Watchdog, limit_ms: i64) void {
        w.moved();
        w.limit_ms.store(limit_ms, .release);
    }

    /// The work made progress.
    pub fn moved(w: *Watchdog) void {
        w.moved_at_ms.store(w.nowMs(), .release);
    }

    /// The work was told to stop. A cancel interrupts only one call, so work
    /// that goes on after a failed call must check this first.
    pub fn stopped(w: *const Watchdog) bool {
        return w.stopping.load(.acquire);
    }

    /// Runs `func(args)`, whose first step may stand still for `limit_ms`, and
    /// returns what it returned, or why it was stopped. `func` has always
    /// ended when this returns.
    pub fn run(w: *Watchdog, limit_ms: i64, comptime Result: type, comptime func: anytype, args: anytype) Error!Result {
        const Task = struct {
            fn start(dog: *Watchdog, task_args: @TypeOf(args)) Result {
                defer dog.done.set(dog.io);
                return @call(.auto, func, task_args);
            }
        };
        w.step(limit_ms);
        var future = w.io.concurrent(Task.start, .{ w, args }) catch return error.OutOfMemory;
        const why = w.watch() orelse return future.await(w.io);
        w.stopping.store(true, .release);
        const result = future.cancel(w.io);
        // It may have finished just before the cancel reached it.
        if (result) |_| return result else |_| return why;
    }

    /// Waits for the work to end (null) or for a reason to stop it.
    fn watch(w: *Watchdog) ?Error {
        const tick: std.Io.Timeout = .{ .duration = .{ .raw = .fromMilliseconds(tick_ms), .clock = .awake } };
        while (true) {
            if (w.done.waitTimeout(w.io, tick)) |_| return null else |_| {}
            if (w.cancelledFn(w.cancel_ctx)) return error.Cancelled;
            if (w.nowMs() - w.moved_at_ms.load(.acquire) > w.limit_ms.load(.acquire)) return error.Stalled;
        }
    }

    /// The awake clock: time the computer spends asleep doesn't count.
    fn nowMs(w: *const Watchdog) i64 {
        return std.Io.Clock.awake.now(w.io).toMilliseconds();
    }
};
