// Sliding-window limiter. In-memory: correct for one process. Behind several instances it must move to Redis (blueprint 28); the interface is the same.
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private max: number;
  private windowMs: number;
  private now: () => number;
  constructor(max: number, windowMs: number, now: () => number = Date.now) { this.max = max; this.windowMs = windowMs; this.now = now; }
  private prune(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const live = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (live.length) this.hits.set(key, live); else this.hits.delete(key);
    return live;
  }
  /** Whether another attempt is allowed right now, and if not how long until the oldest hit expires. */
  check(key: string): { allowed: boolean; retryAfterSec: number } {
    const live = this.prune(key);
    if (live.length < this.max) return { allowed: true, retryAfterSec: 0 };
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((live[0] + this.windowMs - this.now()) / 1000)) };
  }
  hit(key: string): void { const live = this.prune(key); live.push(this.now()); this.hits.set(key, live); }
  reset(key: string): void { this.hits.delete(key); }
  /** Bound memory: drop keys whose hits have all expired. */
  sweep(): void { for (const k of [...this.hits.keys()]) this.prune(k); }
  get size(): number { return this.hits.size; }
}
