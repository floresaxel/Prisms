/**
 * V-21: every table that soft-deletes is reclaimed by retention.purge, and in an order the
 * foreign keys allow. The list is written by hand; a table added to the schema and not to
 * it keeps its deleted rows forever. (No database needed, so this runs everywhere.)
 */
import * as schema from '@prisms/db';
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { PURGE_ORDER } from '../src/jobs/retention-purge';

const softDeleted = (Object.values(schema) as unknown[])
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => getTableConfig(table))
  .filter(({ columns }) => columns.some((c) => c.name === 'deleted_at'));
const order: readonly string[] = PURGE_ORDER;

describe('what retention.purge covers', () => {
  it('is every table with a deleted_at, once', () => {
    expect([...order].sort()).toEqual([...new Set(softDeleted.map((t) => t.name))].sort());
  });

  it('goes from the rows that point to the rows pointed at', () => {
    for (const { name, foreignKeys } of softDeleted) {
      for (const key of foreignKeys) {
        const target = getTableConfig(key.reference().foreignTable).name;
        if (target !== name) expect(order.indexOf(name), `${name} points at ${target}`).toBeLessThan(order.indexOf(target));
      }
    }
  });
});
