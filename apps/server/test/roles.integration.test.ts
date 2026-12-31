/**
 * V-22: the database roles, vs real Postgres. The API and its jobs do everything they do as
 * `prisms_app`, which can change no table; the sync service's role reads what is published
 * and not one row of who may sign in.
 *
 * Roles belong to the whole server, so these have names of their own and go away after.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomBytes, randomUUID } from 'node:crypto';

import { applyRoles, loadRootEnv } from '@prisms/db';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp, type PrismsServer } from '../src/app';
import { startJobs } from '../src/jobs/boss';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

describe.skipIf(!adminUrl)('database roles', () => {
  const tag = randomBytes(4).toString('hex');
  const names = { app: `test_app_${tag}`, replication: `test_repl_${tag}` };
  const passwords = { appPassword: `it's ${tag} % "app"`, replicationPassword: randomBytes(16).toString('hex') };
  let testDb: TestDatabase | undefined;
  let admin: postgres.Sql;
  let app: postgres.Sql;
  let repl: postgres.Sql;
  let appUrl: string;
  let server: PrismsServer | undefined;
  const as = (user: string, password: string) => {
    const url = new URL(testDb!.url);
    url.username = user;
    url.password = encodeURIComponent(password);
    return url.toString();
  };
  const apply = () => applyRoles(testDb!.url, { ...passwords, names, storage: false });

  beforeAll(async () => {
    testDb = await createTestDatabase('roles');
    admin = postgres(testDb.url, { max: 1, onnotice: () => undefined });
    await apply();
    appUrl = as(names.app, passwords.appPassword);
    app = postgres(appUrl, { max: 1, onnotice: () => undefined });
    repl = postgres(as(names.replication, passwords.replicationPassword), { max: 1, onnotice: () => undefined });
  });
  afterAll(async () => {
    await server?.close();
    await app?.end();
    await repl?.end();
    if (admin) {
      for (const role of Object.values(names)) {
        await admin.unsafe(`DROP OWNED BY ${role} CASCADE`);
        await admin.unsafe(`DROP ROLE ${role}`);
      }
      await admin.end();
    }
    await testDb?.drop();
  });

  it('neither is anything special', async () => {
    const roles = await admin`SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication FROM pg_roles WHERE rolname IN (${names.app}, ${names.replication}) ORDER BY rolname`;
    const plain = { rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: false };
    expect(roles).toMatchObject([{ rolname: names.app, ...plain, rolreplication: false }, { rolname: names.replication, ...plain, rolreplication: true }]);
  });

  it('the API works as prisms_app: accounts, commands, the triggers behind them, exports', async () => {
    server = createApp({
      databaseUrl: appUrl,
      baseUrl: 'http://localhost',
      betterAuthSecret: 'test-better-auth-secret-32-bytes-long',
      powersync: { secret: 'test-powersync-secret-32-bytes-long!', kid: 'k', audience: 'a', ttlSeconds: 300, alg: 'EdDSA' },
      rateLimit: { limit: 100, windowMs: 60_000 },
      quiet: true,
    });
    const post = (path: string, body: unknown, cookie = '') => server!.app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie, origin: 'http://localhost' } : {}) }, body: JSON.stringify(body) });
    const signUp = await post('/api/auth/sign-up/email', { name: 'R', email: 'roles@prisms.test', password: 'demo-password-123' });
    expect(signUp.status).toBe(200);
    const cookie = signUp.headers.getSetCookie().map((c) => c.split(';')[0]!).join('; ');
    const command = (name: string, payload: unknown, n: number) => ({ id: randomUUID(), name, hlc: `${String(n).padStart(12, '0')}-0000-d`, payload, schema_version: 1 });
    const upload = await post('/sync/upload', { device_id: 'd', commands: [command('node.create', { id: randomUUID(), node_type: 'activity', title: 'x', sort_order: 'a0' }, 1), command('settings.update', { day_reset_hour: 5 }, 2)] }, cookie);
    expect(((await upload.json()) as { results: { result: string }[] }).results.map((r) => r.result)).toEqual(['applied', 'applied']);
    const exported = (await (await server.app.request('/sync/export', { headers: { cookie } })).json()) as { tables: Record<string, { title: string; ref_number: number }[]> };
    // the Personal vision and the number both come from triggers
    expect(exported.tables['nodes']!.map((n) => n.title).sort()).toEqual(['Personal', 'x']);
    expect(exported.tables['nodes']!.find((n) => n.title === 'x')!.ref_number).toBe(1);
    // the sync service asks for this without a session, and gets the public key
    const keys = (await (await server.app.request('/.well-known/jwks.json')).json()) as { keys: Record<string, unknown>[] };
    expect(keys.keys).toMatchObject([{ kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA' }]);
    expect(keys.keys[0]).not.toHaveProperty('d');
  });

  it('the jobs start, make their queue and start again, as prisms_app', async () => {
    for (let run = 0; run < 2; run += 1) await (await startJobs(appUrl)).stop();
    const owners = await admin`SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'pgboss'`;
    expect(owners.map((o) => o['tableowner'])).toEqual([names.app]);
  });

  it('prisms_app changes rows and no table', async () => {
    for (const statement of ['CREATE TABLE x (id int)', 'ALTER TABLE nodes ADD COLUMN x int', 'DROP TABLE nodes', 'TRUNCATE nodes', 'CREATE SCHEMA x', 'ALTER TABLE nodes DISABLE TRIGGER ALL', `CREATE ROLE x_${tag}`, "COPY nodes TO PROGRAM 'true'"]) {
      await expect(app.unsafe(statement), statement).rejects.toThrow(/permission denied|must be owner/);
    }
  });

  it('powersync_repl reads what is published, writes nothing, and never sees who may sign in', async () => {
    const published = (await admin`SELECT tablename FROM pg_publication_tables WHERE pubname = 'powersync'`).map((t) => t['tablename'] as string);
    expect(published.length).toBeGreaterThan(20);
    for (const table of published) await expect(repl.unsafe(`SELECT count(*) FROM "${table}"`), table).resolves.toBeDefined();
    const all = (await admin`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`).map((t) => t['tablename'] as string);
    const kept = all.filter((t) => !published.includes(t));
    expect(kept).toEqual(expect.arrayContaining(['user', 'session', 'account', 'verification', 'two_factor', 'mcp_tokens', 'push_subscriptions', 'command_log']));
    for (const table of kept) await expect(repl.unsafe(`SELECT 1 FROM "${table}"`), table).rejects.toThrow(/permission denied/);
    for (const statement of ['DELETE FROM nodes', "UPDATE nodes SET title = 'x'", 'CREATE TABLE x (id int)', 'SELECT 1 FROM pgboss.job']) await expect(repl.unsafe(statement), statement).rejects.toThrow(/permission denied/);
  });

  it('applying them again changes nothing, and takes in a table added since', async () => {
    await admin`CREATE TABLE added_later (id int)`;
    await admin`ALTER PUBLICATION powersync ADD TABLE added_later`;
    await expect(app`SELECT 1 FROM added_later`).rejects.toThrow(/permission denied/);
    await apply();
    await expect(app`INSERT INTO added_later VALUES (1)`).resolves.toBeDefined();
    await expect(repl`SELECT id FROM added_later`).resolves.toMatchObject([{ id: 1 }]);
    // and a queue a superuser made before there were roles is handed over whole
    await (await startJobs(testDb!.url)).stop();
    await admin.unsafe('ALTER TABLE pgboss.version OWNER TO CURRENT_USER');
    await apply();
    await (await startJobs(appUrl)).stop();
  });
});
