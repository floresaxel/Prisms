/**
 * Per-user+verb rate limiter (§13). Sliding window over an in-memory map —
 * sufficient for the single-node v1 server; a multi-node deployment would
 * move this to postgres/redis without changing the call sites.
 *
 * Keys are `${userId}:${verb}`. Batches consume atomically: a batch larger
 * than the remaining budget is rejected whole and consumes nothing, so a 429
 * never leaves an upload half-applied. That holds over several keys too
 * (`consumeAll`): either every one of them has room, or none is touched.
 */
export interface RateLimiterOptions {
  limit: number;
  windowMs: number;
  /** V-07: how many keys are remembered at once; past it the one unused longest goes. */
  maxKeys?: number;
  /** Injected for tests. */
  now?: () => number;
}

export interface ConsumeResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface ConsumeEntry {
  key: string;
  /** Default 1. */
  count?: number;
  /** A ceiling of this key's own, instead of the limiter's. */
  limit?: number;
}

export interface RateLimiter {
  /** The default ceiling per key. */
  readonly limit: number;
  /** Keys held right now. */
  readonly size: number;
  consume(key: string, count?: number, limit?: number): ConsumeResult;
  /** All of them or none. When refused, `key` is the first without room. Keys must differ. */
  consumeAll(entries: readonly ConsumeEntry[]): ConsumeResult & { key?: string };
}

/**
 * SEC-6/F11: how often (in `consume` calls) to sweep fully-expired keys.
 * Amortised so the common path stays O(1)-ish rather than O(keys).
 */
const SWEEP_EVERY = 512;
const DEFAULT_MAX_KEYS = 50_000;

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { limit, windowMs, maxKeys = DEFAULT_MAX_KEYS } = options;
  const now = options.now ?? Date.now;
  /** By key, the one used longest ago first (a key is put back at the end each time it is used). */
  const hits = new Map<string, number[]>();
  let sinceSweep = 0;

  /**
   * SEC-6/F11: drop keys whose window has fully elapsed. Keys include the auth
   * limiter's per-client-IP entries, so an unauthenticated caller could otherwise
   * inflate the map indefinitely — an unbounded memory leak on a long-lived
   * single-node process.
   */
  const sweep = (t: number): void => {
    const cutoff = t - windowMs;
    for (const [key, stamps] of hits) {
      if (stamps.length === 0 || stamps[stamps.length - 1]! <= cutoff) hits.delete(key);
    }
  };

  /** Keep `stamps` for `key`, or forget the key: an empty array carries no information. */
  const keep = (key: string, stamps: number[]): void => {
    hits.delete(key);
    if (stamps.length === 0) return;
    hits.set(key, stamps);
    // V-07: sweeping only takes what has expired, and within one window nothing has.
    if (hits.size > maxKeys) hits.delete(hits.keys().next().value!);
  };

  const consumeAll = (entries: readonly ConsumeEntry[]): ConsumeResult & { key?: string } => {
    const t = now();
    const cutoff = t - windowMs;
    sinceSweep += entries.length;
    if (sinceSweep >= SWEEP_EVERY) {
      sinceSweep = 0;
      sweep(t);
    }

    const wanted = entries.map(({ key, count = 1, limit: max = limit }) => ({ key, count, max, recent: (hits.get(key) ?? []).filter((ts) => ts > cutoff) }));
    const full = wanted.find(({ recent, count, max }) => recent.length + count > max);
    if (full !== undefined) {
      keep(full.key, full.recent);
      return {
        allowed: false,
        key: full.key,
        remaining: Math.max(0, full.max - full.recent.length),
        retryAfterSeconds: Math.max(1, Math.ceil(((full.recent[0] ?? t) + windowMs - t) / 1000)),
      };
    }

    let remaining = Infinity;
    for (const { key, count, max, recent } of wanted) {
      for (let i = 0; i < count; i += 1) recent.push(t);
      keep(key, recent);
      remaining = Math.min(remaining, max - recent.length);
    }
    return { allowed: true, remaining, retryAfterSeconds: 0 };
  };

  return {
    limit,
    get size() {
      return hits.size;
    },
    consume: (key, count = 1, max = limit) => consumeAll([{ key, count, limit: max }]),
    consumeAll,
  };
}
