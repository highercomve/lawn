const WINDOW_MS = 60_000;

/** A per-key limit on events per minute (sliding window, in memory). */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private nextSweep = 0;

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds until this key may continue, or 0. Records nothing. */
  waitFor(id: string): number {
    const now = this.now();
    const recent = this.recent(id, now);
    if (recent.length < this.perMinute) return 0;
    return Math.max(1, Math.ceil(((recent[0] ?? now) + WINDOW_MS - now) / 1000));
  }

  /** Records an event. Returns 0 if allowed, else the seconds to wait. */
  take(id: string): number {
    const wait = this.waitFor(id);
    if (wait > 0) return wait;
    const now = this.now();
    this.hits.set(id, [...this.recent(id, now), now]);
    this.sweep(now);
    return 0;
  }

  /** Takes back the latest event of a key, one that turned out not to count. */
  undo(id: string) {
    this.hits.get(id)?.pop();
  }

  private recent(id: string, now: number) {
    return (this.hits.get(id) ?? []).filter((time) => time > now - WINDOW_MS);
  }

  // At most once per window, so the cost stays constant per event however many
  // keys there are.
  private sweep(now: number) {
    if (now < this.nextSweep) return;
    this.nextSweep = now + WINDOW_MS;
    for (const [id, times] of this.hits) {
      if ((times.at(-1) ?? 0) <= now - WINDOW_MS) this.hits.delete(id);
    }
  }
}
