/**
 * Where an event is (0045) through the real upload, a backup and its restore: what the server
 * keeps and refuses. And the two weather routes: whose they are, and what they answer.
 *
 * Gated on PRISMS_DB_TEST_URL (skips without the compose stack).
 */
import { randomUUID } from 'node:crypto';

import { loadRootEnv } from '@prisms/db';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp, type PrismsServer } from '../src/app';
import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { runBackupSnapshot } from '../src/jobs/backup-snapshot';
import { systemClock } from '../src/jobs/clock';
import { runImportRestore } from '../src/jobs/import-restore';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

let hlc = 0;
const cmd = (name: string, payload: unknown, at = ++hlc) => ({ id: randomUUID(), name, hlc: `${at.toString(16).padStart(12, '0')}-0000-test-device`, payload, schema_version: 1 });
const SPAN = { starts_at: '2027-01-05T19:30:00.000Z', ends_at: '2027-01-05T20:15:00.000Z' };
const SPOT = { lat: 53.4, lon: -2.9, label: 'Harbour Road' };
const ORIGIN = 'http://localhost:3001';

describe.skipIf(!adminUrl)('an event’s place', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let db: PostgresJsDatabase<Record<string, never>>;
  let dispatcher: Dispatcher;
  let server: PrismsServer | undefined;

  const send = async (user: string, ...commands: ReturnType<typeof cmd>[]) => {
    const res = await dispatcher.handleUpload(user, { device_id: 'dev-1', commands });
    if (res.kind !== 'ok') throw new Error(`upload not ok: ${res.kind}`);
    return res.results.map((r) => (r.result === 'rejected' ? r.reject_code : r.result));
  };
  const placeOf = async (id: string) => (await sql`SELECT place FROM schedule_blocks WHERE id = ${id}`)[0]!['place'];
  const event = (id: string, extra: object = {}) => cmd('block.create', { id, block_kind: 'timeblock', title: 'Look at worktops', place: SPOT, ...SPAN, ...extra });

  beforeAll(async () => {
    testDb = await createTestDatabase('place');
    sql = postgres(testDb.url, { max: 4, onnotice: () => undefined });
    db = drizzle(sql);
    dispatcher = createDispatcher(db, createRateLimiter({ limit: 10_000, windowMs: 60_000 }), {});
    server = createApp({
      databaseUrl: testDb.url,
      baseUrl: ORIGIN,
      betterAuthSecret: 'test-secret-that-is-long-enough-for-better-auth',
      powersync: { secret: 'prisms-dev-secret-change-me-32by', kid: 'test', audience: 'test', ttlSeconds: 60 } as never,
      rateLimit: { limit: 1_000, windowMs: 60_000 },
      quiet: true,
      weather: {
        forecast: async (places) => places.map((p) => (p.lat > 50 ? { hours: [], days: [] } : null)),
        search: async (q) => {
          if (q === 'down') throw new Error('open-meteo 503');
          return [{ ...SPOT, where: q }];
        },
        spot: async (p) => ({ town: p.lat > 50 ? { label: 'Liverpool', where: 'England, United Kingdom' } : null, timezone: 'Europe/London' }),
      },
    });
  });
  afterAll(async () => {
    await server?.close();
    await sql?.end();
    await testDb?.drop();
  });

  it('is kept, changed, taken off, and the later change wins', async () => {
    const user = randomUUID();
    const id = randomUUID();
    expect(await send(user, event(id))).toEqual(['applied']);
    expect(await placeOf(id)).toEqual(SPOT);
    const [early, late] = [++hlc, ++hlc];
    await send(user, cmd('block.update', { id, place: null }, late));
    await send(user, cmd('block.update', { id, place: { ...SPOT, label: 'Mill Lane' } }, early));
    expect(await placeOf(id)).toBeNull();
    // a move says nothing about it
    await send(user, cmd('block.update', { id, place: SPOT }), cmd('block.move', { id, starts_at: SPAN.starts_at, ends_at: '2027-01-05T21:00:00.000Z' }));
    expect(await placeOf(id)).toEqual(SPOT);
  });

  it('is not for a task’s block, nor for one that becomes a task’s', async () => {
    const user = randomUUID();
    const [task, id] = [randomUUID(), randomUUID()];
    await send(user, cmd('node.create', { id: task, node_type: 'activity', title: 'Return the drill', sort_order: 'a0' }), event(id));
    expect(await send(user, cmd('block.create', { id: randomUUID(), task_id: task, place: SPOT, ...SPAN }))).toEqual(['E_PARSE']);
    expect(await send(user, cmd('block.update', { id, task_id: task }))).toEqual(['applied']);
    expect(await placeOf(id)).toBeNull();
    await expect(sql`UPDATE schedule_blocks SET place = '"Harbour Road"'::jsonb WHERE id = ${id}`).rejects.toThrow(/blocks_place_check/);
  });

  it('is in a backup, and comes back with it', async () => {
    const user = randomUUID();
    const id = randomUUID();
    await send(user, event(id));
    const backup = JSON.parse(JSON.stringify(await runBackupSnapshot(db, user, systemClock))) as unknown;
    await sql`DELETE FROM schedule_blocks WHERE id = ${id}`;
    expect((await runImportRestore(db, user, backup, systemClock)).ok).toBe(true);
    expect(await placeOf(id)).toEqual(SPOT);
  });

  it('the weather and the places are for who is signed in, from Prisms’ own pages', async () => {
    const { app } = server!;
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: JSON.stringify(body) });
    expect((await post('/api/weather', { places: [SPOT] })).status).toBe(401);
    const signUp = await post('/api/auth/sign-up/email', { name: 'P', email: `place-${randomUUID()}@prisms.test`, password: 'a-long-enough-password' });
    expect(signUp.status).toBe(200);
    const cookie = signUp.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const spot = { lat: SPOT.lat, lon: SPOT.lon };

    const res = await post('/api/weather', { places: [spot, { lat: 1, lon: 2 }] }, { cookie });
    expect(await res.json()).toEqual({ places: [{ hours: [], days: [] }, null] });
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect((await post('/api/weather', { places: [] }, { cookie })).status).toBe(400);
    expect((await post('/api/weather', { places: [spot] }, { cookie, origin: 'https://elsewhere.example' })).status).toBe(403);
    expect(await (await post('/api/places', { q: ' Harbour ' }, { cookie })).json()).toEqual({ places: [{ ...SPOT, where: 'Harbour' }] });
    expect((await post('/api/places', { q: 'x' }, { cookie })).status).toBe(400);
    expect((await post('/api/places', { q: 'down' }, { cookie })).status).toBe(502);
    expect((await post('/api/places/here', spot)).status).toBe(401);
    expect((await post('/api/places/here', spot, { cookie, origin: 'https://elsewhere.example' })).status).toBe(403);
    expect((await post('/api/places/here', { lat: 91, lon: 0 }, { cookie })).status).toBe(400);
    expect(await (await post('/api/places/here', spot, { cookie })).json()).toEqual({ town: { label: 'Liverpool', where: 'England, United Kingdom' }, timezone: 'Europe/London' });
  });
});
