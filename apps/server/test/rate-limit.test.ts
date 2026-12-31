import { describe, expect, it } from 'vitest';

import { createRateLimiter } from '../src/rate-limit';

describe('per-user+verb rate limiter (§13)', () => {
  it('allows up to the limit, then blocks with a retry-after', () => {
    let t = 0;
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, now: () => t });
    expect(limiter.consume('u1:settings.update').allowed).toBe(true);
    expect(limiter.consume('u1:settings.update', 2).allowed).toBe(true);
    const blocked = limiter.consume('u1:settings.update');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(60);
    t = 30_000;
    expect(limiter.consume('u1:settings.update').allowed).toBe(false);
  });

  it('isolates budgets per user and per verb', () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: () => 0 });
    expect(limiter.consume('u1:settings.update').allowed).toBe(true);
    expect(limiter.consume('u2:settings.update').allowed).toBe(true);
    expect(limiter.consume('u1:node.create').allowed).toBe(true);
    expect(limiter.consume('u1:settings.update').allowed).toBe(false);
  });

  it('slides the window', () => {
    let t = 0;
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, now: () => t });
    limiter.consume('k', 2);
    expect(limiter.consume('k').allowed).toBe(false);
    t = 60_001;
    expect(limiter.consume('k').allowed).toBe(true);
  });

  it('rejects an oversized batch atomically without consuming', () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, now: () => 0 });
    limiter.consume('k', 2);
    expect(limiter.consume('k', 2).allowed).toBe(false);
    // the failed batch consumed nothing — one more single still fits
    expect(limiter.consume('k', 1).allowed).toBe(true);
  });

  it('takes from every key of a batch or from none (V-07)', () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, now: () => 0 });
    limiter.consume('b', 3);
    expect(limiter.consumeAll([{ key: 'a', count: 2 }, { key: 'b' }])).toMatchObject({ allowed: false, key: 'b', remaining: 0 });
    expect(limiter.consumeAll([{ key: 'a', count: 3 }])).toMatchObject({ allowed: true, remaining: 0 }); // untouched by the refusal
    expect(limiter.consumeAll([{ key: 'c', count: 5, limit: 5 }]).allowed).toBe(true); // a ceiling of its own
  });

  it('remembers a bounded number of keys, and forgets the one unused longest (V-07)', () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, maxKeys: 100, now: () => 0 });
    limiter.consume('mine', 2);
    for (let i = 0; i < 5_000; i += 1) {
      limiter.consume(`made-up-${i}`);
      expect(limiter.consume('mine').allowed).toBe(false); // in use, so never the one to go
    }
    expect(limiter.size).toBe(100);
  });

  it('keeps nothing for a key that never fit (V-07)', () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, now: () => 0 });
    for (let i = 0; i < 100; i += 1) expect(limiter.consume(`k${i}`, 3).allowed).toBe(false);
    expect(limiter.size).toBe(0);
  });
});
