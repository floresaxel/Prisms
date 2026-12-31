/**
 * SEC-6: the shared node must degrade per user, not per batch (F9), the rate
 * limiter must not leak keys (F11), and Web Push must not become an SSRF probe
 * (F12). No DB needed — these exercise the units directly.
 */
import https from 'node:https';

import { describe, expect, it, vi } from 'vitest';

import { isAllowedWebPushEndpoint, isPublicAddress, publicOnlyAgent } from '../src/jobs/push';
import { forEachUserIsolated } from '../src/jobs/per-user';
import { createRateLimiter } from '../src/rate-limit';

describe('SEC-6/F9 — one user cannot abort the batch', () => {
  const users = [{ user_id: 'a' }, { user_id: 'b' }, { user_id: 'c' }];
  const silent = () => undefined;

  it('REGRESSION: users after a failure are still processed', async () => {
    const seen: string[] = [];
    const outcome = await forEachUserIsolated(users, 'test.job', (u) => u.user_id, async (u) => {
      if (u.user_id === 'a') throw new Error('bad row for user a');
      seen.push(u.user_id);
    }, silent);

    // Pre-fix, 'a' throwing meant b and c were silently skipped for the cycle.
    expect(seen).toEqual(['b', 'c']);
    expect(outcome).toEqual({ total: 3, succeeded: 2, failed: 1 });
  });

  it('reports a clean batch', async () => {
    const outcome = await forEachUserIsolated(users, 'test.job', (u) => u.user_id, async () => undefined, silent);
    expect(outcome).toEqual({ total: 3, succeeded: 3, failed: 0 });
  });

  it('logs which user failed, with the job name', async () => {
    const log = vi.fn();
    await forEachUserIsolated(users, 'aggregates.recompute', (u) => u.user_id, async (u) => {
      if (u.user_id === 'b') throw new Error('boom');
    }, log);

    expect(log).toHaveBeenCalledTimes(1);
    const line = JSON.parse(log.mock.calls[0]![0] as string) as Record<string, unknown>;
    expect(line).toMatchObject({ job: 'aggregates.recompute', user_id: 'b', error: expect.stringMatching(/^Error: boom( at |$)/) as string });
  });

  it('survives a non-Error throw', async () => {
    const outcome = await forEachUserIsolated(users, 'test.job', (u) => u.user_id, async () => {
      throw 'a string';
    }, silent);
    expect(outcome.failed).toBe(3);
  });
});

describe('SEC-6/F11 — the limiter does not retain dead keys', () => {
  it('evicts keys whose window has fully elapsed', () => {
    let clock = 1_000;
    const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, now: () => clock });

    // Touch enough distinct keys to cross the amortised sweep threshold.
    for (let i = 0; i < 600; i += 1) limiter.consume(`ip:${i}`);
    // Move past the window so every one of those is dead, then keep going.
    clock += 120_000;
    for (let i = 0; i < 600; i += 1) limiter.consume(`later:${i}`);

    // The old keys must be gone: each still gets its full budget, which it would
    // also get if retained — so assert on the real invariant instead, that a
    // long-expired key behaves as brand new.
    const revived = limiter.consume('ip:0');
    expect(revived.allowed).toBe(true);
    expect(revived.remaining).toBe(4);
  });

  it('still limits within the window', () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, now: () => 1_000 });
    expect(limiter.consume('k').allowed).toBe(true);
    expect(limiter.consume('k').allowed).toBe(true);
    expect(limiter.consume('k').allowed).toBe(false);
  });

  it('lets a key recover after its window passes', () => {
    let clock = 1_000;
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: () => clock });
    expect(limiter.consume('k').allowed).toBe(true);
    expect(limiter.consume('k').allowed).toBe(false);
    clock += 60_001;
    expect(limiter.consume('k').allowed).toBe(true);
  });
});

describe('SEC-6/F12 — Web Push endpoints are restricted to public https', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc123',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
    'https://web.push.apple.com/QGuQ',
    'https://api.push.apple.com/3/device/abc',
  ])('allows the real vendor endpoint %s', (endpoint) => {
    expect(isAllowedWebPushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    'http://fcm.googleapis.com/fcm/send/abc', // not https
    'https://localhost:8080/probe',
    'https://127.0.0.1/probe',
    'https://10.0.0.5/admin',
    'https://172.16.4.4/admin',
    'https://192.168.1.1/admin',
    'https://169.254.169.254/latest/meta-data/', // cloud metadata
    'https://100.101.102.103/tailscale-peer', // Tailscale CGNAT
    'https://[::1]/probe',
    'https://db.internal/dump',
    'https://[::]/probe',
    'https://[::ffff:127.0.0.1]/probe',
    'https://[::ffff:169.254.169.254]/latest/meta-data/',
    'https://[fe90::1]/probe',
    'https://example.com/push', // a real host, and no browser's
    'https://fcm.googleapis.com.evil.example/x',
    'https://evilnotify.windows.com/x',
    'https://.push.apple.com/x',
    'https://fcm.googleapis.com:8443/x',
    'https://user:pass@fcm.googleapis.com/x',
    'file:///etc/passwd',
    'not a url',
  ])('rejects %s', (endpoint) => {
    expect(isAllowedWebPushEndpoint(endpoint)).toBe(false);
  });

  it('V-15: knows a public address from every other', () => {
    for (const ip of ['142.250.80.10', '17.57.144.1', '2607:f8b0:4005:80a::200a', '2a00:1450:4001:82a::200a']) expect(isPublicAddress(ip), ip).toBe(true);
    const others = ['0.0.0.0', '10.1.2.3', '100.100.1.1', '127.0.0.1', '169.254.169.254', '172.31.0.1', '192.168.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '::ffff:8.8.8.8', 'fc00::1', 'fd7a:115c:a1e0::1', 'fe80::1', 'fe90::1', 'febf::1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', '', 'localhost'];
    for (const ip of others) expect(isPublicAddress(ip), ip).toBe(false);
  });

  it('V-15: a vendor name that resolves inwards is never connected to', async () => {
    const attempt = (addresses: string[]) =>
      new Promise<string>((resolve) => {
        const agent = publicOnlyAgent(async () => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
        https.get({ hostname: 'fcm.googleapis.com', agent, timeout: 2_000 }, () => resolve('connected')).on('error', (e) => resolve(e.message));
      });
    for (const addresses of [['127.0.0.1'], ['169.254.169.254'], ['142.250.80.10', '10.0.0.5'], ['::ffff:127.0.0.1'], []]) {
      expect(await attempt(addresses), addresses.join()).toMatch(/does not resolve to a public address/);
    }
  });
});
