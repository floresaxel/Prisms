/**
 * Week, month and quarter notes (migration 0043) on a real Postgres: one live note per
 * period, two devices that begin the same one, its title, tags and lock, deleting and
 * starting again, and the journal export that carries them.
 */
import { randomUUID } from 'node:crypto';

import { loadRootEnv } from '@prisms/db';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { runPeriodNotesExport } from '../src/jobs/journal-export';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

describe.skipIf(!adminUrl)('period notes', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let db: PostgresJsDatabase;
  let dispatcher: Dispatcher;
  let clock = 0;

  const send = async (user: string, name: string, payload: object, { device = 'deva', at = ++clock }: { device?: string; at?: number } = {}) => {
    const res = await dispatcher.handleUpload(user, {
      device_id: device,
      commands: [{ id: randomUUID(), name, hlc: `${at.toString(16).padStart(12, '0')}-0000-${device}`, payload, schema_version: 1 }],
    });
    if (res.kind !== 'ok') throw new Error(`upload not ok: ${res.kind}`);
    return res.results[0]!;
  };
  const write = (user: string, id: string, content: string, opts?: { device?: string; at?: number }) => send(user, 'period_note.write', { id, period: 'week', starts_on: '2026-12-28', content }, opts);
  const live = (user: string) => sql`SELECT id, period, starts_on::text, content, title, tags, locked FROM period_notes WHERE user_id = ${user} AND deleted_at IS NULL ORDER BY starts_on, period`;
  const conflicts = (user: string) => sql`SELECT detail FROM sync_review_items WHERE user_id = ${user} AND item_type = 'hlc_conflict'`;

  beforeAll(async () => {
    testDb = await createTestDatabase('periodnotes');
    sql = postgres(testDb.url, { max: 4, onnotice: () => undefined });
    db = drizzle(sql);
    dispatcher = createDispatcher(db, createRateLimiter({ limit: 100_000, windowMs: 60_000 }), { enqueueBackstop: () => undefined });
  });
  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  it('one note per period: a later write edits it, and the same dates at another scale are another note', async () => {
    const user = randomUUID();
    const week = randomUUID();
    expect((await write(user, week, 'first')).result).toBe('applied');
    await write(user, week, 'second');
    await send(user, 'period_note.write', { id: randomUUID(), period: 'month', starts_on: '2026-10-01', content: 'October' });
    await send(user, 'period_note.write', { id: randomUUID(), period: 'quarter', starts_on: '2026-10-01', content: 'Q4' });
    expect((await live(user)).map((r) => [r['period'], r['starts_on'], r['content']])).toEqual([
      ['month', '2026-10-01', 'October'],
      ['quarter', '2026-10-01', 'Q4'],
      ['week', '2026-12-28', 'second'],
    ]);
    // the row of one week cannot be written as another's
    expect(await send(user, 'period_note.write', { id: week, period: 'week', starts_on: '2026-12-21', content: 'x' })).toMatchObject({ result: 'rejected', reject_code: 'E_DUPLICATE' });
    // nor is a day that starts no such period taken, by the command or by the table itself
    expect((await send(user, 'period_note.write', { id: randomUUID(), period: 'week', starts_on: '2026-12-29', content: 'x' })).result).toBe('rejected');
    await expect(sql`INSERT INTO period_notes (id, user_id, updated_at, period, starts_on) VALUES (${randomUUID()}, ${user}, now(), 'quarter', '2026-11-01')`).rejects.toThrow(/period_notes_starts_on_check/);
  });

  it('two devices begin the same week: one note, the later text, and the earlier one kept for review', async () => {
    const user = randomUUID();
    const [a, b] = [randomUUID(), randomUUID()];
    const t = (clock += 10);
    await write(user, a, 'from a', { device: 'deva', at: t });
    const second = await write(user, b, 'from b', { device: 'devb', at: t + 1 });
    expect(second).toMatchObject({ result: 'applied', effects: [{ table: 'period_notes', row_id: a, op: 'update' }] }); // so device b finds its note
    expect(await live(user)).toMatchObject([{ id: a, content: 'from b' }]);
    expect((await conflicts(user)).map((r) => (r['detail'] as { losing_value: string }).losing_value)).toEqual(['from a']);
    // one that arrives late with an older text changes nothing, and is kept too
    await write(user, randomUUID(), 'older', { device: 'devc', at: t - 1 });
    expect(await live(user)).toMatchObject([{ content: 'from b' }]);
    expect(await conflicts(user)).toHaveLength(2);
    clock = t + 1;
  });

  it('typing into a new note under two ids from one device is no conflict', async () => {
    const user = randomUUID();
    await write(user, randomUUID(), 'c');
    await write(user, randomUUID(), 'cd');
    expect(await live(user)).toMatchObject([{ content: 'cd' }]);
    expect(await conflicts(user)).toHaveLength(0);
  });

  it('title, tags and lock are fields of their own: a late rename leaves the text alone', async () => {
    const user = randomUUID();
    const id = randomUUID();
    await write(user, id, 'text');
    await send(user, 'period_note.update', { id, title: 'Launch', tags: ['#Work', 'work'], locked: true });
    await send(user, 'period_note.update', { id, title: 'too late' }, { device: 'devb', at: 1 });
    expect(await live(user)).toMatchObject([{ content: 'text', title: 'Launch', tags: ['work'], locked: true }]);
    // nobody else's note can be reached
    const other = randomUUID();
    for (const [name, payload] of [['period_note.update', { id, title: 'hijack' }], ['period_note.delete', { id }], ['period_note.write', { id, period: 'week', starts_on: '2026-12-28', content: 'x' }]] as const) {
      expect((await send(other, name, payload)).result).toBe('rejected');
    }
    expect(await live(user)).toMatchObject([{ title: 'Launch' }]);
  });

  it('a deleted note can be started again, and the export holds the live ones alone', async () => {
    const user = randomUUID();
    const id = randomUUID();
    await write(user, id, 'gone');
    await send(user, 'period_note.delete', { id });
    expect(await live(user)).toHaveLength(0);
    await write(user, randomUUID(), 'again 🎉');
    await send(user, 'period_note.write', { id: randomUUID(), period: 'quarter', starts_on: '2026-10-01', content: 'the quarter' });
    expect((await runPeriodNotesExport(db, user)).map(({ period, starts_on, content }) => ({ period, starts_on, content }))).toEqual([
      { period: 'quarter', starts_on: '2026-10-01', content: 'the quarter' },
      { period: 'week', starts_on: '2026-12-28', content: 'again 🎉' },
    ]);
    expect(await runPeriodNotesExport(db, randomUUID())).toEqual([]);
  });
});
