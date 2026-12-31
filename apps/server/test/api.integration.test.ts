/**
 * S10 DoD integration suite, against real infrastructure:
 * - register/login via Better Auth (drizzle adapter on a fresh database)
 * - short-lived JWT verified by the PowerSync dev instance in compose
 * - settings.update round-trips through the §8 pipeline
 * - replay → noop; rejections logged; rate limit → 429
 *
 * Gated on PRISMS_DB_TEST_URL (admin connection used to create a throwaway
 * database). PowerSync is reached at PRISMS_POWERSYNC_URL, defaulting to
 * localhost:${PRISMS_POWERSYNC_PORT ?? 8080} (the compose service).
 */
import { randomUUID } from 'node:crypto';

import { loadRootEnv } from '@prisms/db';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp, type PrismsServer } from '../src/app';
import { DEV_AUTH_SECRET, DEV_POWERSYNC_SECRET } from '../src/env';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;
const powersyncUrl =
  process.env.PRISMS_POWERSYNC_URL ??
  `http://localhost:${process.env.PRISMS_POWERSYNC_PORT ?? '8080'}`;

const PASSWORD = 'demo-password-123';

function cookiesFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0]!)
    .join('; ');
}

let hlcCounter = 0;
const nextHlc = () =>
  `${(++hlcCounter).toString(16).padStart(12, '0')}-0000-test-device`;

const command = (payload: unknown, name = 'settings.update') => ({
  id: randomUUID(),
  name,
  hlc: nextHlc(),
  payload,
  schema_version: 1, // R6: clients emit the §7.11 version (absent = below-floor)
});

describe.skipIf(!adminUrl)('S10 API integration (auth, PowerSync JWT, settings.update)', () => {
  let testDb: TestDatabase | undefined;
  let url: string;
  let sql: postgres.Sql;
  let server: PrismsServer;
  let cookie: string;
  let userId: string;
  let powersyncToken: string;

  const upload = (commands: unknown[], cookieHeader = cookie, deviceId = 'test-device') =>
    server.app.request('/sync/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieHeader },
      body: JSON.stringify({ device_id: deviceId, commands }),
    });

  beforeAll(async () => {
    testDb = await createTestDatabase('s10_test');
    url = testDb.url;
    sql = postgres(url, { max: 1, onnotice: () => undefined });
    server = createApp({
      databaseUrl: url,
      baseUrl: 'http://localhost',
      betterAuthSecret: DEV_AUTH_SECRET,
      trustedOrigins: ['http://app.prisms.test'],
      powersync: {
        secret: DEV_POWERSYNC_SECRET,
        kid: 'powersync-dev',
        audience: 'powersync-dev',
        ttlSeconds: 300,
      },
      rateLimit: { limit: 10, windowMs: 60_000 },
      // SEC-2/F1: the credential throttle is fail-closed — with no proxy-set
      // X-Real-IP every caller shares one bucket, and this suite makes many
      // deliberate sign-in attempts (CSRF/origin cases). Raise it here so the
      // suite tests what it means to test; the throttle itself is covered by
      // test/auth-throttle.test.ts.
      authRateLimit: { limit: 10_000, windowMs: 60_000 },
      quiet: true,
    });
  });

  afterAll(async () => {
    await server?.close();
    await sql?.end();
    await testDb?.drop();
  });

  it('GET /health answers without auth', async () => {
    const res = await server.app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', service: 'prisms-api' });
  });

  it('registers and logs in (Better Auth email+password)', async () => {
    const signUp = await server.app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Demo', email: 'demo@prisms.test', password: PASSWORD }),
    });
    expect(signUp.status).toBe(200);
    const created = (await signUp.json()) as { user: { id: string } };
    userId = created.user.id;
    // user ids are uuids so they fit every domain user_id column (§6)
    expect(userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    const signIn = await server.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'demo@prisms.test', password: PASSWORD }),
    });
    expect(signIn.status).toBe(200);
    cookie = cookiesFrom(signIn);
    expect(cookie).toContain('better-auth');
  });

  it('issues a short-lived PowerSync JWT for the session user', async () => {
    const unauthenticated = await server.app.request('/api/powersync/token');
    expect(unauthenticated.status).toBe(401);

    const res = await server.app.request('/api/powersync/token', { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string; expires_at: string };
    expect(body.token.split('.')).toHaveLength(3);
    const msLeft = new Date(body.expires_at).getTime() - Date.now();
    expect(msLeft).toBeGreaterThan(0);
    expect(msLeft).toBeLessThanOrEqual(300_000);
    powersyncToken = body.token;

    const claims = JSON.parse(
      Buffer.from(body.token.split('.')[1]!, 'base64url').toString(),
    ) as { sub: string; aud: string };
    expect(claims.sub).toBe(userId);
    expect(claims.aud).toBe('powersync-dev');
  });

  it('PowerSync dev instance verifies the JWT (DoD)', async () => {
    const stream = await fetch(`${powersyncUrl}/sync/stream`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${powersyncToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15_000),
    });
    expect(stream.status).toBe(200);
    await stream.body?.cancel();

    const rejected = await fetch(`${powersyncUrl}/sync/stream`, {
      method: 'POST',
      headers: { authorization: 'Bearer not-a-token', 'content-type': 'application/json' },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15_000),
    });
    expect(rejected.status).toBe(401);
    await rejected.body?.cancel();
  });

  it('scopes two accounts to DISJOINT sync buckets — one user cannot receive another\'s rows (S10-F3a)', async () => {
    // Two fresh accounts on the same server. Each PowerSync token's `sub` is the
    // authenticated user id, and every sync-stream query filters `auth.user_id()`
    // (= that sub; pinned statically in packages/db/test/sync-streams.test.ts with
    // NO client-widenable parameter). So the buckets each device downloads are
    // scoped to disjoint user ids — the isolation mechanism, end to end.
    const mint = async (email: string) => {
      await server.app.request('/api/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: email, email, password: PASSWORD }),
      });
      const signIn = await server.app.request('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      const ck = cookiesFrom(signIn);
      const res = await server.app.request('/api/powersync/token', { headers: { cookie: ck } });
      const { token } = (await res.json()) as { token: string };
      const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sub: string };
      // the PowerSync service accepts each token (JWT verified against the shared key)
      const stream = await fetch(`${powersyncUrl}/sync/stream`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(15_000),
      });
      expect(stream.status).toBe(200);
      await stream.body?.cancel();
      return claims.sub;
    };
    const subA = await mint(`iso-a-${randomUUID()}@prisms.test`);
    const subB = await mint(`iso-b-${randomUUID()}@prisms.test`);
    // distinct subs ⇒ distinct auth.user_id() ⇒ disjoint buckets. There is NO
    // endpoint that mints a token for another user (the sub comes from the session),
    // so one account's device can never subscribe another's data. Cross-account
    // WRITES are separately rejected (dispatcher.integration.test.ts).
    expect(subA).not.toBe(subB);
  });

  const firstUpdate = command({ day_reset_hour: 6, timezone: 'Europe/Paris' });

  it('settings.update round-trips (first wired command)', async () => {
    const res = await upload([firstUpdate]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: { result: string }[] };
    // applied results now carry the provenance link (M5 response contract).
    expect(body.results).toEqual([{ id: firstUpdate.id, result: 'applied', created_by_command_id: firstUpdate.id }]);

    const [row] = await sql`
      SELECT day_reset_hour, timezone, weather_location FROM user_settings
      WHERE user_id = ${userId}`;
    expect(row).toMatchObject({
      day_reset_hour: 6,
      timezone: 'Europe/Paris',
      weather_location: null,
    });
  });

  it('patches are minimal-field (§2.8): untouched fields survive', async () => {
    const setWeather = command({
      weather_location: { lat: 28.36, lon: -80.69, label: 'Merritt Island, FL' },
    });
    expect((await upload([setWeather])).status).toBe(200);
    let [row] = await sql`
      SELECT day_reset_hour, timezone, weather_location FROM user_settings
      WHERE user_id = ${userId}`;
    expect(row!['day_reset_hour']).toBe(6);
    expect(row!['weather_location']).toMatchObject({ label: 'Merritt Island, FL' });

    const clearWeather = command({ weather_location: null });
    expect((await upload([clearWeather])).status).toBe(200);
    [row] = await sql`
      SELECT timezone, weather_location FROM user_settings WHERE user_id = ${userId}`;
    expect(row).toMatchObject({ timezone: 'Europe/Paris', weather_location: null });
  });

  it('replaying a command id is a noop with the original result (§8)', async () => {
    const res = await upload([firstUpdate]);
    const body = (await res.json()) as { results: unknown[] };
    expect(body.results).toEqual([
      { id: firstUpdate.id, result: 'noop', original_result: 'applied' },
    ]);
    const logs = await sql`SELECT result FROM command_log WHERE id = ${firstUpdate.id}`;
    expect(logs).toHaveLength(1);
  });

  it('rejects machine-readably and logs the rejection', async () => {
    const badRange = command({ day_reset_hour: 25 });
    const unknownVerb = command({ id: 'x' }, 'node.update'); // no generic update verb exists
    const res = await upload([badRange, unknownVerb]);
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as {
      results: { result: string; reject_code?: string }[];
    };
    expect(results[0]).toMatchObject({ result: 'rejected', reject_code: 'E_PARSE' });
    expect(results[1]).toMatchObject({ result: 'rejected', reject_code: 'E_UNKNOWN_COMMAND' });

    // logged → replay of a rejection is a noop too
    const replay = await upload([badRange]);
    const replayBody = (await replay.json()) as { results: unknown[] };
    expect(replayBody.results).toEqual([
      { id: badRange.id, result: 'noop', original_result: 'rejected' },
    ]);
  });

  it('a command id another account used is taken, whoever has it', async () => {
    const signUp = await server.app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Two', email: 'two@prisms.test', password: PASSWORD }),
    });
    expect(signUp.status).toBe(200);
    const otherCookie = cookiesFrom(signUp);

    const res = await upload([{ ...firstUpdate, hlc: nextHlc() }], otherCookie);
    const { results } = (await res.json()) as { results: { reject_code?: string }[] };
    expect(results[0]).toMatchObject({ result: 'rejected', reject_code: 'E_DUPLICATE' });
  });

  it('rate limit returns 429 with Retry-After and applies nothing (DoD)', async () => {
    const signUp = await server.app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Three', email: 'three@prisms.test', password: PASSWORD }),
    });
    const limitedCookie = cookiesFrom(signUp);
    const burst = Array.from({ length: 11 }, () => command({ day_reset_hour: 5 }));

    const res = await upload(burst, limitedCookie);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    const body = (await res.json()) as { error: string; verb: string };
    expect(body).toMatchObject({ error: 'E_RATE_LIMITED', verb: 'settings.update' });

    const created = (await signUp.clone().json().catch(() => null)) as {
      user: { id: string };
    } | null;
    if (created) {
      const rows = await sql`SELECT 1 FROM user_settings WHERE user_id = ${created.user.id}`;
      expect(rows).toHaveLength(0);
    }
  });

  it('CSRF (§13): cookie-bearing sign-in requires a trusted Origin', async () => {
    const body = JSON.stringify({ email: 'demo@prisms.test', password: PASSWORD });
    const attempt = (headers: Record<string, string>) =>
      server.app.request('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie, ...headers },
        body,
      });

    // browsers always send Origin on POST: same-origin and trusted ones pass
    expect((await attempt({ origin: 'http://localhost' })).status).toBe(200);
    expect((await attempt({ origin: 'http://app.prisms.test' })).status).toBe(200);
    // cookie without provable origin / untrusted origin ⇒ rejected
    expect((await attempt({})).status).toBe(403);
    expect((await attempt({ origin: 'http://evil.test' })).status).toBe(403);
    // cookie-less first sign-in needs no Origin (native-client first login)
    const fresh = await server.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(fresh.status).toBe(200);
  });

  it('V-13: the cookie routes turn away other sites, and bodies that are not JSON', async () => {
    const body = JSON.stringify({ device_id: 'd', commands: [command({ day_reset_hour: 7 })] });
    const post = (path: string, headers: Record<string, string>) =>
      server.app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', cookie, ...headers }, body });
    for (const path of ['/sync/upload', '/sync/import', '/sync/import?dry_run=1']) {
      expect((await post(path, { origin: 'http://evil.test' })).status, path).toBe(403);
      expect((await post(path, { origin: 'null' })).status, path).toBe(403);
      expect((await post(path, { 'sec-fetch-site': 'cross-site' })).status, path).toBe(403);
      // what a form can send without asking first
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'text/plain; application/json']) {
        expect((await post(path, { 'content-type': type })).status, `${path} ${type}`).toBe(415);
      }
    }
    for (const path of ['/api/powersync/token', '/sync/export', '/sync/journal/export']) {
      const get = (headers: Record<string, string>) => server.app.request(path, { headers: { cookie, ...headers } });
      expect((await get({ origin: 'http://evil.test' })).status, path).toBe(403);
      expect((await get({ 'sec-fetch-site': 'cross-site' })).status, path).toBe(403);
      expect((await get({ 'sec-fetch-site': 'same-origin' })).status, path).toBe(200);
    }
    // our own pages, the trusted one on another site (the desktop app), and a client that is no browser
    for (const headers of [{ origin: 'http://localhost', 'sec-fetch-site': 'same-origin' }, { origin: 'http://app.prisms.test', 'sec-fetch-site': 'cross-site' }, {}] as Record<string, string>[]) {
      expect((await post('/sync/upload', { ...headers, 'content-type': 'application/json; charset=utf-8' })).status).toBe(200);
    }
  });

  it('V-14: tokens, sessions and exports are kept by nobody on the way', async () => {
    for (const path of ['/api/powersync/token', '/sync/export', '/sync/journal/export', '/api/auth/get-session']) {
      const res = await server.app.request(path, { headers: { cookie } });
      expect(res.status, path).toBe(200);
      expect(res.headers.get('cache-control'), path).toBe('no-store, private');
    }
    // and a refusal is no different
    expect((await server.app.request('/sync/export')).headers.get('cache-control')).toBe('no-store, private');
  });

  it('V-11: totals are worked out again after an import, not taken from the file', async () => {
    const exported = (await (await server.app.request('/sync/export', { headers: { cookie } })).json()) as { tables: Record<string, unknown[]> };
    exported.tables['computed_aggregates'] = [];
    const res = await server.app.request('/sync/import', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(exported) });
    expect(res.status).toBe(200);
    expect((await res.json()) as object).toMatchObject({ ok: true, warnings: [] });
  });

  it('CORS: trusted origins get credentialed headers, others stay opaque', async () => {
    const preflight = await server.app.request('/sync/upload', {
      method: 'OPTIONS',
      headers: {
        origin: 'http://app.prisms.test',
        'access-control-request-method': 'POST',
      },
    });
    expect(preflight.headers.get('access-control-allow-origin')).toBe(
      'http://app.prisms.test',
    );
    expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');

    const evil = await server.app.request('/sync/upload', {
      method: 'OPTIONS',
      headers: { origin: 'http://evil.test', 'access-control-request-method': 'POST' },
    });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('rejects unauthenticated and malformed uploads', async () => {
    const noAuth = await upload([command({ day_reset_hour: 5 })], '');
    expect(noAuth.status).toBe(401);

    const badJson = await server.app.request('/sync/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: '{not json',
    });
    expect(badJson.status).toBe(400);

    const badShape = await upload([{ nope: true }]);
    expect(badShape.status).toBe(400);
  });
});
