/**
 * A habit's first day (`starts_on`, 0038) through the dispatcher: set when it is made
 * or later, cleared, never ahead of the calendar, last writer wins — and carried by a
 * backup, while a backup from before the column restores as "the day it was made".
 */
import { randomUUID } from 'node:crypto';

import { addDays } from '@prisms/core';
import { loadRootEnv } from '@prisms/db';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { runBackupSnapshot } from '../src/jobs/backup-snapshot';
import { systemClock } from '../src/jobs/clock';
import { runImportRestore } from '../src/jobs/import-restore';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

let seq = 0;
const cmd = (name: string, payload: unknown, at = ++seq) => ({ id: randomUUID(), name, hlc: `${at.toString(16).padStart(12, '0')}-0000-test-device`, payload, schema_version: 1 });
const today = new Date().toISOString().slice(0, 10);

describe.skipIf(!adminUrl)("a habit's first day", () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let dispatcher: Dispatcher;
  const user = randomUUID();
  const vision = randomUUID();

  const send = async (...commands: ReturnType<typeof cmd>[]) => {
    const out = await dispatcher.handleUpload(user, { device_id: 'dev-1', commands });
    if (out.kind !== 'ok') throw new Error(`upload not ok: ${out.kind}`);
    return out.results;
  };
  const make = async (more: Record<string, unknown> = {}) => {
    const id = randomUUID();
    const [r] = await send(cmd('habit.create', { id, vision_id: vision, title: 'Stretch', rrule: 'FREQ=DAILY', streak_mode: 'daily', ...more }));
    return { id, r: r! };
  };
  const startOf = async (id: string): Promise<string | null> => (await sql<{ d: string | null }[]>`SELECT starts_on::text AS d FROM habits WHERE id = ${id}`)[0]!.d;

  beforeAll(async () => {
    testDb = await createTestDatabase('hstart');
    sql = postgres(testDb.url, { max: 4, onnotice: () => undefined });
    dispatcher = createDispatcher(drizzle(sql), createRateLimiter({ limit: 10_000, windowMs: 60_000 }));
    await send(cmd('node.create', { id: vision, node_type: 'vision', title: 'Vision', sort_order: 'a0' }));
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  it('is empty unless given, and can be set, moved and cleared', async () => {
    expect(await startOf((await make()).id)).toBeNull();
    const { id, r } = await make({ starts_on: '2026-06-01' });
    expect(r.result).toBe('applied');
    expect(await startOf(id)).toBe('2026-06-01');
    await send(cmd('habit.update', { id, starts_on: '2026-05-20' }));
    expect(await startOf(id)).toBe('2026-05-20');
    await send(cmd('habit.update', { id, title: 'Stretch more' })); // another field leaves it be
    expect(await startOf(id)).toBe('2026-05-20');
    await send(cmd('habit.update', { id, starts_on: null }));
    expect(await startOf(id)).toBeNull();
  });

  it('cannot be a day still to come, anywhere on Earth', async () => {
    const later = addDays(today, 2);
    expect((await make({ starts_on: later })).r).toMatchObject({ result: 'rejected', reject_code: 'E_INVALID_INTERVAL' });
    const { id } = await make({ starts_on: today });
    const [r] = await send(cmd('habit.update', { id, starts_on: later }));
    expect(r).toMatchObject({ result: 'rejected', reject_code: 'E_INVALID_INTERVAL' });
    expect(await startOf(id)).toBe(today);
  });

  it('the later of two devices wins', async () => {
    const { id } = await make();
    const [early, late] = [++seq, ++seq];
    await send(cmd('habit.update', { id, starts_on: '2026-06-10' }, late));
    await send(cmd('habit.update', { id, starts_on: '2026-06-05' }, early));
    expect(await startOf(id)).toBe('2026-06-10');
  });

  it('a backup brings it back, and one from before the column leaves it empty', async () => {
    const { id } = await make({ starts_on: '2026-06-01' });
    const db = drizzle(sql);
    const manifest = await runBackupSnapshot(db, user, systemClock);
    const wipe = async () => {
      await sql`DELETE FROM habit_completions WHERE user_id = ${user}`;
      await sql`DELETE FROM habits WHERE user_id = ${user}`;
    };
    await wipe();
    expect((await runImportRestore(db, user, manifest, systemClock)).ok).toBe(true);
    expect(await startOf(id)).toBe('2026-06-01');

    await wipe();
    const old = structuredClone(manifest);
    for (const row of old.tables['habits'] as Record<string, unknown>[]) delete row['starts_on'];
    expect((await runImportRestore(db, user, old, systemClock)).ok).toBe(true);
    expect(await startOf(id)).toBeNull();
  });
});
