export type Clock = {
  now(): number;
};

export type RateLimitResult =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number };

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxKeys: number;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly clock: Clock = { now: () => Date.now() },
    maxKeys = 10_000
  ) {
    this.maxKeys = maxKeys;
  }

  check(key: string): RateLimitResult {
    const now = this.clock.now();
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (timestamps.length >= this.limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((timestamps[0]! + this.windowMs - now) / 1000));
      this.buckets.set(key, timestamps);
      return { ok: false, retryAfterSeconds };
    }
    timestamps.push(now);
    this.buckets.set(key, timestamps);
    this.evictIfNeeded();
    return { ok: true };
  }

  private evictIfNeeded(): void {
    if (this.buckets.size <= this.maxKeys) return;
    const first = this.buckets.keys().next().value as string | undefined;
    if (first) this.buckets.delete(first);
  }
}
