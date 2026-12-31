/**
 * SEC-2/F1, V-12: the credential-endpoint throttle must not be steerable by the client,
 * and must cover every route that takes a password.
 *
 * The first bug: nginx used `X-Forwarded-For $proxy_add_x_forwarded_for` (append) and
 * better-auth resolves the client IP as `xff.split(",")[0]` — the element the
 * client controls. Rotating that header per request gave every password guess a
 * fresh bucket, so the sign-in cap never fired.
 *
 * These tests run the middleware of app.ts itself (no DB): the auth handler is never
 * reached, because the 429 is returned before it.
 */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { TRUSTED_CLIENT_IP_HEADER } from '../src/auth';
import { ACCOUNT_LIMIT_FACTOR, createAuthThrottle, isCredentialPath, type AuthThrottleOptions } from '../src/auth-throttle';

function throttleApp(limit: number, options: Partial<AuthThrottleOptions> = {}) {
  const app = new Hono();
  app.use('/api/auth/*', createAuthThrottle({ limit, windowMs: 60_000, trustProxy: 'any', ...options }));
  // the handler still gets the body the throttle looked into
  app.all('/api/auth/*', async (c) => c.json({ reached: true, body: await c.req.text() }));
  return app;
}

const from = (ip: string) => ({ [TRUSTED_CLIENT_IP_HEADER]: ip });
const signIn = (app: Hono, headers: Record<string, string> = {}, email?: string) =>
  app.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { ...(email === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(email === undefined ? {} : { body: JSON.stringify({ email, password: 'x' }) }),
  });

describe('SEC-2/F1 — credential throttle', () => {
  it('throttles repeated sign-in attempts from one client', async () => {
    const app = throttleApp(3);
    const ip = from('203.0.113.7');
    for (let i = 0; i < 3; i += 1) expect((await signIn(app, ip)).status).toBe(200);

    const blocked = await signIn(app, ip);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();
    await expect(blocked.json()).resolves.toMatchObject({ error: 'E_RATE_LIMITED' });
  });

  it('REGRESSION: a rotating X-Forwarded-For no longer buys fresh buckets', async () => {
    const app = throttleApp(3);
    // The exact attack: a different forged XFF on every request. The limiter keys
    // on the proxy-set header, which the attacker cannot write, so all of these
    // land in the SAME bucket.
    const attempt = (n: number) =>
      signIn(app, {
        ...from('198.51.100.9'), // what nginx observed
        'x-forwarded-for': `10.0.0.${n}, 198.51.100.9`, // what the attacker claims
      });

    for (let i = 1; i <= 3; i += 1) expect((await attempt(i)).status).toBe(200);
    expect((await attempt(4)).status).toBe(429);
    expect((await attempt(5)).status).toBe(429);
  });

  it('keeps distinct real clients in distinct buckets', async () => {
    const app = throttleApp(2);
    expect((await signIn(app, from('203.0.113.1'))).status).toBe(200);
    expect((await signIn(app, from('203.0.113.1'))).status).toBe(200);
    expect((await signIn(app, from('203.0.113.1'))).status).toBe(429);
    // the other is unaffected by the first one's exhaustion.
    expect((await signIn(app, from('203.0.113.2'))).status).toBe(200);
  });

  it('fails CLOSED into a shared bucket when no address is known, and says so once', async () => {
    const said: string[] = [];
    const app = throttleApp(2, { warn: (line) => said.push(line) });
    // better-auth would skip limiting entirely here (`if (!ip) return null`).
    // Over-throttling is the safe failure; unbounded guessing is not.
    expect((await signIn(app)).status).toBe(200);
    expect((await signIn(app)).status).toBe(200);
    expect((await signIn(app)).status).toBe(429);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/SINGLE shared bucket/);
  });

  it('does not throttle session reads or signing out', async () => {
    const app = throttleApp(2);
    for (const path of ['get-session', 'sign-out', 'list-sessions']) {
      for (let i = 0; i < 20; i += 1) expect((await app.request(`/api/auth/${path}`, { headers: from('203.0.113.5') })).status).toBe(200);
    }
  });
});

describe('V-12 — every route that takes a password is covered', () => {
  it.each([
    'sign-in/email',
    'sign-up/email',
    'change-password',
    'change-email',
    'forget-password',
    'reset-password',
    'request-password-reset',
    'verify-password',
    'delete-user',
    'send-verification-email',
    'verify-email',
    // the same, spelled so that a plain comparison misses them
    'sign%2Din/email',
    'sign%252Din/email',
    'SIGN-IN/email',
    '/sign-in/email',
    'verify%2dpassword',
  ])('%s', async (path) => {
    const app = throttleApp(1);
    const attempt = () => app.request(`/api/auth/${path}`, { method: 'POST', headers: from('203.0.113.9') });
    expect((await attempt()).status).toBe(200);
    expect((await attempt()).status).toBe(429);
  });

  it('a path that cannot be decoded counts as one', () => {
    expect(isCredentialPath('/api/auth/%E0%A4%A')).toBe(true);
    expect(isCredentialPath('/api/auth/get-session')).toBe(false);
  });
});

describe('V-12 — one account, many addresses', () => {
  const LIMIT = 2;
  it('counts guesses at one email together, wherever they come from', async () => {
    const app = throttleApp(LIMIT);
    const spellings = ['Nora@prisms.test', ' nora@prisms.test', 'NORA@PRISMS.TEST'];
    for (let i = 0; i < LIMIT * ACCOUNT_LIMIT_FACTOR; i += 1) {
      expect((await signIn(app, from(`198.51.100.${i}`), spellings[i % spellings.length])).status).toBe(200);
    }
    expect((await signIn(app, from('198.51.100.200'), 'nora@prisms.test')).status).toBe(429);
    expect((await signIn(app, from('198.51.100.201'), 'someone-else@prisms.test')).status).toBe(200);
  });

  it('asking for reset mail for one email counts too', async () => {
    const app = throttleApp(LIMIT);
    const ask = (i: number) =>
      app.request('/api/auth/request-password-reset', { method: 'POST', headers: { 'content-type': 'application/json', ...from(`198.51.100.${i}`) }, body: '{"email":"nora@prisms.test"}' });
    for (let i = 0; i < LIMIT * ACCOUNT_LIMIT_FACTOR; i += 1) expect((await ask(i)).status).toBe(200);
    expect((await ask(99)).status).toBe(429);
  });

  it('a signed-in request that names no email is counted by whose session it is', async () => {
    const app = throttleApp(LIMIT, { sessionUserId: async (headers) => headers.get('cookie') });
    const change = (i: number, cookie: string) => app.request('/api/auth/change-password', { method: 'POST', headers: { cookie, ...from(`198.51.100.${i}`) } });
    for (let i = 0; i < LIMIT * ACCOUNT_LIMIT_FACTOR; i += 1) expect((await change(i, 'user-1')).status).toBe(200);
    expect((await change(99, 'user-1')).status).toBe(429);
    expect((await change(99, 'user-2')).status).toBe(200);
  });

  it('leaves the body for the handler', async () => {
    const res = await signIn(throttleApp(LIMIT), from('198.51.100.1'), 'nora@prisms.test');
    expect(JSON.parse(((await res.json()) as { body: string }).body)).toEqual({ email: 'nora@prisms.test', password: 'x' });
  });
});

describe('V-12 — who may say what the client’s address is (TRUST_PROXY)', () => {
  /** Three sign-ins with a new X-Real-IP each, limit 2: is the third let through? */
  const believes = async (trustProxy: AuthThrottleOptions['trustProxy'], peer: string | null) => {
    const said: string[] = [];
    const app = throttleApp(2, { trustProxy, peerAddress: () => peer, warn: (line) => said.push(line) });
    const statuses = [];
    for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) statuses.push((await signIn(app, from(ip))).status);
    return { third: statuses[2] === 200, said };
  };

  it('nobody, unless it is set: the connection’s own address counts', async () => {
    const { third, said } = await believes(false, '203.0.113.1');
    expect(third).toBe(false);
    expect(said[0]).toMatch(/TRUST_PROXY/);
  });

  it('any peer with 1; only this machine with loopback', async () => {
    expect((await believes('any', '10.0.0.2')).third).toBe(true);
    expect((await believes('loopback', '127.0.0.1')).third).toBe(true);
    expect((await believes('loopback', '::ffff:127.0.0.1')).third).toBe(true);
    expect((await believes('loopback', '::1')).third).toBe(true);
    expect((await believes('loopback', '192.168.1.20')).third).toBe(false);
    expect((await believes('loopback', null)).third).toBe(false);
  });
});
