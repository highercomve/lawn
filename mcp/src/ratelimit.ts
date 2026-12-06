/** A per-key limit on requests per minute (sliding window, in memory). */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records a request. Returns 0 if allowed, else the seconds to wait. */
  take(id: string): number {
    const now = this.now();
    const cutoff = now - 60_000;
    const recent = (this.hits.get(id) ?? []).filter((time) => time > cutoff);
    if (recent.length >= this.perMinute) {
      this.hits.set(id, recent);
      return Math.max(1, Math.ceil(((recent[0] ?? now) + 60_000 - now) / 1000));
    }
    recent.push(now);
    this.hits.set(id, recent);
    if (this.hits.size > 5000) this.sweep(cutoff);
    return 0;
  }

  private sweep(cutoff: number) {
    for (const [id, times] of this.hits) {
      if (times.every((time) => time <= cutoff)) this.hits.delete(id);
    }
  }
}
