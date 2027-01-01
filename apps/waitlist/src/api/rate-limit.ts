export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
}

export interface RateLimiter {
  check(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

/**
 * Process-local fixed-window rate limiter used in tests and local Vite dev.
 */
export class MemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();

  async check(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const nowMs = Date.now();
    if (this.buckets.size > 1000) {
      for (const [k, v] of this.buckets) {
        if (v.resetAtMs <= nowMs) this.buckets.delete(k);
      }
    }
    const existing = this.buckets.get(key);

    if (!existing || existing.resetAtMs <= nowMs) {
      const resetAtMs = nowMs + windowSeconds * 1000;
      this.buckets.set(key, { count: 1, resetAtMs });
      return { allowed: true, remaining: Math.max(0, limit - 1), resetAtMs };
    }

    if (existing.count >= limit) {
      return { allowed: false, remaining: 0, resetAtMs: existing.resetAtMs };
    }

    existing.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, limit - existing.count),
      resetAtMs: existing.resetAtMs,
    };
  }
}

/**
 * Cloudflare KV-backed fixed-window rate limiter for Pages Functions.
 */
export class KvRateLimiter implements RateLimiter {
  constructor(private readonly kv: KVNamespace) {}

  async check(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const nowMs = Date.now();
    const windowId = Math.floor(nowMs / (windowSeconds * 1000));
    const bucketKey = `rl:${key}:${windowId}`;
    const resetAtMs = (windowId + 1) * windowSeconds * 1000;

    const raw = await this.kv.get(bucketKey);
    const current = raw ? Number.parseInt(raw, 10) : 0;
    const count = Number.isFinite(current) ? current : 0;

    if (count >= limit) {
      return { allowed: false, remaining: 0, resetAtMs };
    }

    await this.kv.put(bucketKey, String(count + 1), {
      expirationTtl: Math.max(60, windowSeconds * 2),
    });

    return {
      allowed: true,
      remaining: Math.max(0, limit - (count + 1)),
      resetAtMs,
    };
  }
}
