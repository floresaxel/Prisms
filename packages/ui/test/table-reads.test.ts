/**
 * Whole-table reads from the JSON PowerSync stores (table-reads.ts) must give exactly what the
 * view gives, for every table this app has and whatever is stored in it, and hand back the very
 * same object for a row that did not change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';

import { clientSchema } from '../src/powersync/schema';
import { readWholeTables, type ReadsRows } from '../src/powersync/table-reads';

import { openTables, putRow, seeded } from './powersync-tables';

type Row = Record<string, unknown>;

let db: Database.Database;
let asked: string[];
let fast: ReadsRows;
const all = (sql: string): Row[] => db.prepare(sql).all() as Row[];

beforeEach(() => {
  db = openTables();
  asked = [];
  fast = readWholeTables<ReadsRows>(
    {
      async getAll<T>(sql: string): Promise<T[]> {
        asked.push(sql);
        return all(sql) as T[];
      },
    },
    clientSchema,
  );
});
afterEach(() => db.close());

const statements = (table: string, columns: readonly string[]) => [`SELECT * FROM ${table}`, ...(columns.includes('deleted_at') ? [`SELECT * FROM ${table} WHERE deleted_at IS NULL`] : [])];
/** Key order counts too, and so does the sign of a zero. */
const text = (rows: readonly Row[]) => JSON.stringify(rows.map((r) => Object.entries(r).map(([k, v]) => [k, Object.is(v, -0) ? 'minus zero' : v])));

describe('a whole-table read', () => {
  it('gives the rows the view gives, for every table and both statements', async () => {
    const { rnd, pick } = seeded(3);
    const value = { TEXT: () => pick(['', 'plain', 'quote " \\ \n\t', 'é漢字😀', '{"a":[1,2]}', '2026-12-26 10:00:00.123Z', '0', 'null', 'true']), INTEGER: () => pick([0, 1, -5, 1e6, 2 ** 40]), REAL: () => pick([0, 1.5, -3.25, rnd() * 1000, 0.1 + 0.2, 7]) };
    for (const t of clientSchema.tables) {
      for (let i = 0; i < 20; i += 1) {
        const row: Row = { not_in_schema: 'x', hlc: 'h' };
        for (const c of t.columns) if (rnd() < 0.85) row[c.name] = rnd() < 0.25 ? null : value[c.type as 'TEXT' | 'INTEGER' | 'REAL']();
        if (rnd() < 0.6) row['deleted_at'] = null;
        db.prepare(`INSERT INTO "${t.internalName}" VALUES (?, ?)`).run(`${pick(['a', 'b', 'c'])}${i}`, JSON.stringify(row));
      }
      for (const sql of statements(t.name, t.columns.map((c) => c.name))) {
        asked.length = 0;
        expect(text(await fast.getAll<Row>(sql)), sql).toBe(text(all(sql)));
        expect(asked, `${sql} was not answered from the stored rows`).toHaveLength(1);
        expect(asked[0]).toContain(t.internalName);
      }
    }
  });

  it.each([
    ['a number in a text column', { title: 5 }],
    ['a boolean', { title: 'x', estimate_minutes: true }],
    ['a number stored as text', { title: 'x', estimate_minutes: '45' }],
    ['a fraction in a whole-number column', { estimate_minutes: 4.5 }],
    ['an object', { attributes: { location: 'home' } }],
    ['a NUL character', { title: 'before\u0000after' }],
  ])('asks the view when a row holds %s, with the same answer', async (_what, odd) => {
    putRow(db, 'nodes', { id: 'fine', title: 'ok' });
    putRow(db, 'nodes', { id: 'odd', ...odd });
    expect(text(await fast.getAll<Row>('SELECT * FROM nodes'))).toBe(text(all('SELECT * FROM nodes')));
    expect(asked.at(-1)).toBe('SELECT * FROM nodes');
    // and once the row is put right, the stored rows serve again
    putRow(db, 'nodes', { id: 'odd', title: 'ok now' });
    asked.length = 0;
    expect(text(await fast.getAll<Row>('SELECT * FROM nodes'))).toBe(text(all('SELECT * FROM nodes')));
    expect(asked).toHaveLength(1);
  });

  it('keeps an unchanged row the very same object, and only that', async () => {
    for (const id of ['a', 'b', 'c']) putRow(db, 'nodes', { id, title: id, deleted_at: null });
    const before = await fast.getAll<Row>('SELECT * FROM nodes');
    db.prepare("UPDATE nodes SET title = 'renamed' WHERE id = 'b'").run();
    putRow(db, 'nodes', { id: 'd', title: 'd', deleted_at: null });
    const after = await fast.getAll<Row>('SELECT * FROM nodes');
    expect(after.map((r) => r['title'])).toEqual(['a', 'renamed', 'c', 'd']);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[2]).toBe(before[2]);
    // the read of the live ones shares them
    expect((await fast.getAll<Row>('SELECT * FROM nodes WHERE deleted_at IS NULL'))[0]).toBe(before[0]);
  });

  it('leaves every other statement alone, and a table this build does not have', async () => {
    const viaView = vi.fn(async () => []);
    const other = readWholeTables<ReadsRows>({ getAll: viaView }, clientSchema);
    for (const [sql, params] of [
      ['SELECT * FROM nodes WHERE id = ? LIMIT 1', ['a']],
      ['SELECT * FROM user_settings LIMIT 1', undefined],
      ['SELECT * FROM tags WHERE deleted_at IS NULL ORDER BY label', undefined],
      ['SELECT * FROM gone_table', undefined],
      ["SELECT count(*) AS n FROM client_commands WHERE status = 'pending'", undefined],
    ] as const) {
      await other.getAll(sql, params as unknown[] | undefined);
      expect(viaView).toHaveBeenLastCalledWith(sql, params);
    }
  });

  it('passes an error on', async () => {
    const other = readWholeTables<ReadsRows>({ getAll: async () => Promise.reject(new Error('disk I/O error')) }, clientSchema);
    await expect(other.getAll('SELECT * FROM nodes')).rejects.toThrow('disk I/O error');
  });
});