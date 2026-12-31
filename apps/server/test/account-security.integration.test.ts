/**
 * Who can get into an account (security audit, section 5), against the real Better Auth on
 * a real database: ending sessions, changing a password, and two-step sign-in.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { createHmac, randomUUID } from 'node:crypto';

import { authSchema, loadRootEnv } from '@prisms/db';
import { getAuthTables } from 'better-auth/db';
import { getTableColumns } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp, type PrismsServer } from '../src/app';
import { DEV_AUTH_SECRET, DEV_POWERSYNC_SECRET } from '../src/env';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;
const PASSWORD = 'a password for the tests';

/** RFC 6238, as the app on a phone does it: from the base32 key alone. */
function codeFor(key: string, at = Date.now()): string {
  const bits = [...key].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const secret = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac('sha1', secret).update(step).digest();
  const from = mac[19]! & 15;
  return String((mac.readUInt32BE(from) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

describe.skipIf(!adminUrl)('the account', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let server: PrismsServer;

  /** A device: it keeps cookies the way a browser does. */
  class Device {
    readonly jar = new Map<string, string>();
    constructor(readonly name = 'Test/1.0') {}
    async ask(path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
      const res = await server.app.request(path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost', 'user-agent': this.name, cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      for (const set of res.headers.getSetCookie()) {
        const [pair, ...rules] = set.split(';').map((s) => s.trim());
        const [name, ...value] = pair!.split('=');
        if (value.join('=') === '' || rules.some((r) => /^max-age=0$/i.test(r))) this.jar.delete(name!);
        else this.jar.set(name!, value.join('='));
      }
      return { status: res.status, body: ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown> };
    }
    auth = (path: string, body?: unknown) => this.ask(`/api/auth/${path}`, body);
    signIn = (email: string, password = PASSWORD) => this.auth('sign-in/email', { email, password });
    /** What counts: whether the server gives it the account's data. */
    isIn = async () => (await this.ask('/api/powersync/token')).status === 200;
  }
  const newAccount = async () => {
    const email = `${randomUUID()}@prisms.test`;
    const device = new Device();
    expect((await device.auth('sign-up/email', { name: 'T', email, password: PASSWORD })).status).toBe(200);
    return { email, device };
  };
  /** Turned on, as Settings › Account does it. */
  const withTwoStep = async () => {
    const made = await newAccount();
    const { body } = await made.device.auth('two-factor/enable', { password: PASSWORD });
    const key = new URL(body['totpURI'] as string).searchParams.get('secret')!;
    expect((await made.device.auth('two-factor/verify-totp', { code: codeFor(key) })).status).toBe(200);
    return { ...made, key, backupCodes: body['backupCodes'] as string[] };
  };

  beforeAll(async () => {
    testDb = await createTestDatabase('account');
    sql = postgres(testDb.url, { max: 2, onnotice: () => undefined });
    server = createApp({
      databaseUrl: testDb.url,
      baseUrl: 'http://localhost',
      betterAuthSecret: DEV_AUTH_SECRET,
      powersync: { secret: DEV_POWERSYNC_SECRET, kid: 'powersync-dev', audience: 'powersync-dev', ttlSeconds: 300 },
      rateLimit: { limit: 1000, windowMs: 60_000 },
      authRateLimit: { limit: 10_000, windowMs: 60_000 },
      quiet: true,
    });
  });
  afterAll(async () => {
    await server?.close();
    await sql?.end();
    await testDb?.drop();
  });

  it('has a column for everything this version of Better Auth keeps', () => {
    const want = getAuthTables(server.auth.options);
    for (const [model, { fields }] of Object.entries(want)) {
      const table = Object.entries(authSchema).find(([name]) => name === model)?.[1];
      expect(table, model).toBeDefined();
      expect(Object.keys(getTableColumns(table!)), model).toEqual(expect.arrayContaining(['id', ...Object.keys(fields)]));
    }
  });

  describe('its sessions', () => {
    it('can be seen, and ended one by one or all but this one', async () => {
      const { email, device } = await newAccount();
      const [phone, laptop, library] = [new Device('okhttp/4.12.0'), new Device('Laptop'), new Device('Library')];
      for (const d of [phone, laptop, library]) await d.signIn(email);
      const list = (await device.auth('list-sessions')).body as unknown as { token: string; userAgent: string }[];
      expect(list.map((s) => s.userAgent).sort()).toEqual(['Laptop', 'Library', 'Test/1.0', 'okhttp/4.12.0']);

      await device.auth('revoke-session', { token: list.find((s) => s.userAgent === 'Library')!.token });
      expect([await library.isIn(), await phone.isIn(), await device.isIn()]).toEqual([false, true, true]);
      await device.auth('revoke-other-sessions', {});
      expect([await phone.isIn(), await laptop.isIn(), await device.isIn()]).toEqual([false, false, true]);
    });

    it('cannot be ended by somebody else', async () => {
      const { device } = await newAccount();
      const other = await newAccount();
      const [mine] = (await device.auth('list-sessions')).body as unknown as { token: string }[];
      await other.device.auth('revoke-session', { token: mine!.token });
      expect(await device.isIn()).toBe(true);
    });

    it('all end with a changed password but the one it was changed in, also when nobody asked for that', async () => {
      for (const asked of [{}, { revokeOtherSessions: false }]) {
        const { email, device } = await newAccount();
        const thief = new Device();
        await thief.signIn(email);
        expect((await device.auth('change-password', { currentPassword: 'not it, but long enough', newPassword: 'another password, longer' })).status).toBe(400);
        expect(await thief.isIn()).toBe(true);
        expect((await device.auth('change-password', { currentPassword: PASSWORD, newPassword: 'another password, longer', ...asked })).status).toBe(200);
        expect([await thief.isIn(), await device.isIn()]).toEqual([false, true]);
        expect((await thief.signIn(email)).status).toBe(401);
      }
    });

    it('and all of them with one that was reset', () => {
      // there is no mail to reset one by yet; the day there is, this must already be so
      expect(server.auth.options.emailAndPassword.revokeSessionsOnPasswordReset).toBe(true);
    });
  });

  describe('two-step sign-in', () => {
    it('takes the password to set up, and is not on before a code has worked', async () => {
      const { email, device } = await newAccount();
      expect((await device.auth('two-factor/enable', { password: 'not it, but long enough' })).status).toBe(400);
      const { status, body } = await device.auth('two-factor/enable', { password: PASSWORD });
      expect(status).toBe(200);
      const again = new Device();
      expect((await again.signIn(email)).body).toMatchObject({ user: { email } });
      expect(await again.isIn()).toBe(true);

      // neither the key nor the codes can be read off the database
      const key = new URL(body['totpURI'] as string).searchParams.get('secret')!;
      const [row] = await sql`SELECT t.* FROM two_factor t JOIN "user" u ON u.id = t.user_id WHERE u.email = ${email}`;
      const stored = JSON.stringify(row);
      for (const secret of [key, ...(body['backupCodes'] as string[])]) expect(stored).not.toContain(secret);
    });

    it('lets nobody in with the password alone', async () => {
      const { email, key } = await withTwoStep();
      const device = new Device();
      const first = await device.signIn(email);
      expect(first.body).toMatchObject({ twoFactorRedirect: true });
      expect(first.body['user'] ?? first.body['token']).toBeUndefined();
      expect(await device.isIn()).toBe(false);
      expect((await device.auth('two-factor/verify-totp', { code: '000000' })).status).toBe(401);
      expect(await device.isIn()).toBe(false);
      expect((await device.auth('two-factor/verify-totp', { code: codeFor(key) })).body).toMatchObject({ user: { email } });
      expect(await device.isIn()).toBe(true);
      // without a password first there is nothing to give a code for
      expect((await new Device().auth('two-factor/verify-totp', { code: codeFor(key) })).status).toBe(401);
    });

    it('locks after ten wrong codes, however many times one starts over', async () => {
      const { email, key } = await withTwoStep();
      for (let i = 0; i < 10; i++) {
        const guesser = new Device();
        await guesser.signIn(email);
        expect((await guesser.auth('two-factor/verify-totp', { code: '000000' })).status, `try ${i}`).toBe(401);
      }
      const device = new Device();
      await device.signIn(email);
      const right = await device.auth('two-factor/verify-totp', { code: codeFor(key) });
      expect(right).toMatchObject({ status: 429, body: { code: 'ACCOUNT_TEMPORARILY_LOCKED' } });
      expect(await device.isIn()).toBe(false);

      await sql`UPDATE two_factor SET locked_until = now() - interval '1 second' WHERE user_id = (SELECT id FROM "user" WHERE email = ${email})`;
      await device.signIn(email);
      expect((await device.auth('two-factor/verify-totp', { code: codeFor(key) })).status).toBe(200);
    });

    it('takes a backup code instead, once', async () => {
      const { email, backupCodes } = await withTwoStep();
      expect(backupCodes.length).toBeGreaterThanOrEqual(8);
      const use = async () => {
        const device = new Device();
        await device.signIn(email);
        await device.auth('two-factor/verify-backup-code', { code: backupCodes[0] });
        return device.isIn();
      };
      expect([await use(), await use()]).toEqual([true, false]);
    });

    it('is turned off with the password, and then the password is enough again', async () => {
      const { email, device } = await withTwoStep();
      expect((await device.auth('two-factor/disable', { password: 'not it, but long enough' })).status).toBe(400);
      expect((await device.auth('two-factor/disable', { password: PASSWORD })).status).toBe(200);
      expect(await device.isIn()).toBe(true);
      const again = new Device();
      await again.signIn(email);
      expect(await again.isIn()).toBe(true);
    });

    it('goes with the account', async () => {
      const { email } = await withTwoStep();
      await sql`DELETE FROM "user" WHERE email = ${email}`;
      expect(Number((await sql`SELECT count(*) AS n FROM two_factor t WHERE NOT EXISTS (SELECT 1 FROM "user" u WHERE u.id = t.user_id)`)[0]!['n'])).toBe(0);
    });
  });
});
