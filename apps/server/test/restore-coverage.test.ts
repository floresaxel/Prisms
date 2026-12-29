/**
 * Every table a backup carries is put back by a restore. The export takes whatever is in
 * the `tables` registry, the restore goes by a list written by hand: a table added to the
 * first and not to the second is lost on restore, with nothing but a warning. (No database
 * needed, so this runs everywhere.)
 */
import { tables } from '@prisms/db';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { RESTORE_ORDER, RESTORED_APART } from '../src/jobs/import-restore';

const order: readonly string[] = RESTORE_ORDER;
const configOf = (name: string) => getTableConfig((tables as Record<string, PgTable>)[name]!);

describe('what a restore covers', () => {
  it('is every exported table, each in one place', () => {
    const covered = [...order, ...Object.keys(RESTORED_APART)];
    expect(covered.sort()).toEqual(Object.keys(tables).sort());
  });

  it('puts what a row points at back before the row', () => {
    for (const [at, name] of order.entries()) {
      for (const key of configOf(name).foreignKeys) {
        const parent = getTableConfig(key.reference().foreignTable).name;
        if (parent === name) continue; // nodes' own parent_id: ordered row by row
        expect(order.indexOf(parent), `${name} points at ${parent}`).toBeGreaterThanOrEqual(0);
        expect(order.indexOf(parent), `${name} points at ${parent}`).toBeLessThan(at);
      }
    }
  });

  it('finds existing rows by id and settles them by hlc, so each table has both', () => {
    for (const name of order) expect(configOf(name).columns.map((c) => c.name), name).toEqual(expect.arrayContaining(['id', 'hlc', 'user_id']));
  });
});
