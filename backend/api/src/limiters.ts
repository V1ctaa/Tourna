// Shared rate limiters (blueprint 28). Sliding window in Redis (sorted set per key, one atomic Lua call),
// so several API servers share one count. If Redis is unset or unreachable, each call falls back to this
// process's in-memory limiter: availability over strictness, and the fallback is logged once.
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { RateLimiter } from './ratelimit.ts';

export const LIMITERS = Symbol('LIMITERS');

export interface AsyncLimiter {
  check(key: string): Promise<{ allowed: boolean; retryAfterSec: number }>;
  hit(key: string): Promise<void>;
  reset(key: string): Promise<void>;
}

// KEYS[1]=zset, ARGV: now(ms), window(ms), max. Returns {allowed, retryAfterMs}.
const CHECK_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
local n = redis.call('ZCARD', KEYS[1])
if n < tonumber(ARGV[3]) then return {1, 0} end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return {0, tonumber(oldest[2]) + tonumber(ARGV[2]) - tonumber(ARGV[1])}
`;

class RedisLimiter implements AsyncLimiter {
  private fallback: RateLimiter;
  constructor(private redis: Redis, private name: string, private max: number, private windowMs: number, private warn: (e: unknown) => void) {
    this.fallback = new RateLimiter(max, windowMs);
  }
  private k(key: string): string { return `arena:rl:${this.name}:${key}`; }
  async check(key: string) {
    try {
      const [allowed, retryMs] = (await this.redis.eval(CHECK_LUA, 1, this.k(key), Date.now(), this.windowMs, this.max)) as [number, number];
      return allowed ? { allowed: true, retryAfterSec: 0 } : { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
    } catch (e) { this.warn(e); return this.fallback.check(key); }
  }
  async hit(key: string) {
    try {
      const now = Date.now();
      await this.redis.multi().zadd(this.k(key), now, `${now}-${randomUUID()}`).pexpire(this.k(key), this.windowMs + 1000).exec();
    } catch (e) { this.warn(e); this.fallback.hit(key); }
  }
  async reset(key: string) {
    try { await this.redis.del(this.k(key)); } catch (e) { this.warn(e); }
    this.fallback.reset(key);
  }
}

class MemoryLimiter implements AsyncLimiter {
  private rl: RateLimiter;
  constructor(max: number, windowMs: number) { this.rl = new RateLimiter(max, windowMs); }
  async check(key: string) { return this.rl.check(key); }
  async hit(key: string) { this.rl.hit(key); }
  async reset(key: string) { this.rl.reset(key); }
}

export class LimiterFactory {
  private redis: Redis | null = null;
  private warned = false;
  constructor(redisUrl: string | null) {
    if (redisUrl) {
      this.redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: true, commandTimeout: 800, lazyConnect: false, retryStrategy: (n) => Math.min(n * 200, 2000) });
      this.redis.on('error', (e) => this.warn(e));
    }
  }
  private warn = (e: unknown): void => {
    if (this.warned) return;
    this.warned = true;
    console.warn(`[rate-limit] Redis unavailable (${(e as Error)?.message ?? e}); using per-process limits until it returns`);
  };
  make(name: string, max: number, windowMs: number): AsyncLimiter {
    return this.redis ? new RedisLimiter(this.redis, name, max, windowMs, this.warn) : new MemoryLimiter(max, windowMs);
  }
  async onModuleDestroy(): Promise<void> { await this.close(); }
  async close(): Promise<void> { if (this.redis) { try { await this.redis.quit(); } catch { this.redis.disconnect(); } } }
}
