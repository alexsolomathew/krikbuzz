import crypto from 'node:crypto';
import type { Redis } from 'ioredis';

/** Sliding-window rate limiter interface returning true if a request is permitted. */
export interface RateLimiter {
  allow(key: string, limit: number, windowMs: number): Promise<boolean>;
}

/** Single-process sliding-window rate limiter for local usage and unit tests. */
export class InMemoryRateLimiter implements RateLimiter {
  private buckets = new Map<string, number[]>();

  async allow(key: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= limit) {
      if (recent.length > 0) {
        this.buckets.set(key, recent);
      } else {
        this.buckets.delete(key);
      }
      return false;
    }
    recent.push(now);
    this.buckets.set(key, recent);
    return true;
  }
}

const SLIDING_WINDOW_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1])
local count = redis.call('ZCARD', KEYS[1])
if count >= tonumber(ARGV[2]) then
  return 0
end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`;

/** Creates a distributed Redis-backed sliding-window rate limiter using a sorted set Lua script. */
export function createRedisRateLimiter(redis: Redis): RateLimiter {
  return {
    async allow(key, limit, windowMs) {
      const now = Date.now();
      const cutoff = now - windowMs;
      const member = `${now}:${crypto.randomUUID()}`;
      const allowed = await redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        key,
        cutoff,
        limit,
        now,
        member,
        windowMs
      );
      return Number(allowed) === 1;
    },
  };
}
