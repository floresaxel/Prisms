/**
 * An import writes many rows to a statement. This holds it against the plain way, one
 * statement per row in the same order (kept here as the reference): the same tables, the
 * same counts and the same conflicts, for a file with uneven columns, a row given twice,
 * rows that lose to newer ones, and rows of another account.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { EXPORT_FORMAT, EXPORT_FORMAT_VERSION, importSourceDetail, ROW_SCHEMA_VERSION, type ExportManifest } from '@prisms/core';
import { command_log, edges, loadRootEnv, nodes, time_entries } from '@prisms/db';
import { getTableColumns } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runImportRestore } from '../src/jobs/import-restore';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

const NOW_MS = Date.parse('2026-06-13T16:00:00.000Z');
const at = new Date(NOW_MS).toISOString();
const uuid = (kind: number, n: number) => `${kind.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const hlcAt = (n: number) => `${n.toString(16).padStart(12, '0')}-0000-dev`;
type Row = Record<string, unknown>;

const ME = uuid(1, 1);
const SOMEONE = uuid(1, 2);
const MY_PERSONAL = uuid(2, 1);
const THEIR_PERSONAL = uuid(2, 2);

/** An export of another account: 520 nodes under its Personal vision, edges, sessions and commands (crosses INSERT_BATCH = 500). */
function manifest(): ExportManifest {
  const base = (id: string, n: number): Row => ({ id, user_id: SOMEONE, created_at: at, updated_at: at, deleted_at: null, hlc: hlcAt(1000 + n) });
  const rows: Row[] = [
    { ...base(THEIR_PERSONAL, 0), node_type: 'vision', title: 'Mine', sort_order: 'a0', attributes: { personal: true } },
    { ...base(uuid(3, 1), 0), node_type: 'template', title: 'Tpl', sort_order: 'a0', attributes: {}, ref_number: 7 },
    { ...base(uuid(3, 2), 0), node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: THEIR_PERSONAL, attributes: { waits: { [THEIR_PERSONAL]: [`see ${THEIR_PERSONAL}`, 3, null] } } },
    { ...base(uuid(3, 3), 0), node_type: 'project', title: 'P', sort_order: 'a0', parent_id: uuid(3, 2), attributes: {} },
  ];
  for (let i = 0; i < 516; i += 1) {
    rows.push({
      ...base(uuid(4, i), i),
      node_type: 'task',
      title: `task ${i}`,
      sort_order: `a${i}`,
      parent_id: uuid(3, 3),
      // columns come and go: an export from an older server lacks some
      ...(i % 7 === 0 ? {} : { description: i % 2 ? `about ${THEIR_PERSONAL}` : '' }),
      ...(i % 100 < 50 ? { attributes: { n: i }, estimate_minutes: i % 3 ? 30 : null } : {}),
      ...(i % 5 === 0 ? { template_id: uuid(3, 1) } : {}),
      ...(i % 11 === 0 ? { ref_number: 5000 + i } : {}),
    });
  }
  const sessions: Row[] = Array.from({ length: 510 }, (_, i) => ({
    ...base(uuid(0xabc, i), i),
    task_id: uuid(4, i),
    started_at: at,
    ended_at: i % 9 ? at : null,
    device_id: 'd',
    ...(i % 4 ? { focus_factor: 0.5 } : {}),
  }));
  // the same row again, right after itself and with other columns the second time: the newer one stands
  sessions.splice(2, 0, { ...sessions[1]!, hlc: hlcAt(5000), focus_factor: 0.1 });
  sessions.push({ ...sessions[21]!, id: String(sessions[21]!['id']).toUpperCase(), hlc: hlcAt(5000), focus_factor: 0.2, device_id: 'capitals' });
  return {
    format: EXPORT_FORMAT,
    format_version: EXPORT_FORMAT_VERSION,
    schema_version: ROW_SCHEMA_VERSION,
    exported_at: at,
    device_id: 'elsewhere',
    hlc_high_water: hlcAt(9999),
    tables: {
      nodes: rows,
      edges: Array.from({ length: 100 }, (_, i) => ({ ...base(uuid(5, i), i), predecessor_id: uuid(4, i), successor_id: uuid(4, i + 1), ...(i % 2 ? { edge_type: 'SS' } : {}) })),
      time_entries: sessions,
    } as ExportManifest['tables'],
    command_history: Array.from({ length: 520 }, (_, i) => ({
      id: uuid(7, i % 510), // the last ten are repeats
      user_id: SOMEONE,
      name: 'node.rename',
      payload: { i },
      device_id: 'd',
      hlc: hlcAt(i),
      result: 'applied',
      applied_at: at,
      ...(i % 3 ? { depends_on: [uuid(7, 0)] } : {}),
    })) as ExportManifest['command_history'],
  };
}

/** What was here before: my Personal vision, a newer and an older copy of two rows, and someone's row under an id of the file. */
async function occupy(sql: postgres.Sql): Promise<void> {
  await sql`INSERT INTO nodes (id, user_id, node_type, title, sort_order, attributes, hlc, updated_at) VALUES
    (${MY_PERSONAL}, ${ME}, 'vision', 'Personal', 'e0', '{"personal": true}'::jsonb, ${hlcAt(1)}, now()),
    (${uuid(4, 5)}, ${ME}, 'activity', 'newer here', 'a0', '{}'::jsonb, ${hlcAt(90_000)}, now()),
    (${uuid(4, 6)}, ${ME}, 'activity', 'older here', 'a0', '{}'::jsonb, ${hlcAt(2)}, now()),
    (${uuid(4, 7)}, ${SOMEONE}, 'activity', 'not mine', 'a0', '{}'::jsonb, ${hlcAt(2)}, now())`;
}

/** One statement per row, in the order the import takes them (templates, then parents first). */
async function rowByRow(db: PostgresJsDatabase, m: ExportManifest): Promise<Record<string, number>> {
  // the file's Personal vision becomes ours, wherever its id stands on its own (not inside a text)
  const exported = JSON.parse(JSON.stringify(m.tables).replaceAll(`"${THEIR_PERSONAL}"`, `"${MY_PERSONAL}"`)) as Record<string, Row[]>;
  const detail = importSourceDetail(m);
  const counts: Record<string, number> = {};
  const values = (row: Row, cols: Record<string, PgColumn>) => {
    const v: Row = {};
    for (const key of Object.keys(cols)) if (key in row) v[key] = row[key];
    v['user_id'] = ME;
    return v;
  };
  await db.transaction(async (tx) => {
    for (const [name, table] of [['nodes', nodes], ['edges', edges], ['time_entries', time_entries]] as [string, PgTable][]) {
      const cols = getTableColumns(table) as Record<string, PgColumn>;
      const rows = exported[name]!;
      const ordered = name === 'nodes' ? [...rows.filter((r) => r['node_type'] === 'template'), ...rows.filter((r) => r['node_type'] !== 'template')] : rows;
      counts[name] = 0;
      for (const row of ordered) {
        if (name === 'nodes' && [uuid(4, 5), uuid(4, 7)].includes(row['id'] as string)) continue; // newer here, not ours
        if ([row['task_id'], row['predecessor_id'], row['successor_id']].includes(uuid(4, 7))) continue; // points at someone's row
        const v: Row = { ...values(row, cols), source_kind: 'import', source_detail: detail, source_id: null };
        const { id: _id, ref_number: _ref, template_number: _template, ...set } = v;
        void [_id, _ref, _template];
        await tx.insert(table).values(v as typeof table.$inferInsert).onConflictDoUpdate({ target: cols['id']!, set });
        counts[name] += 1;
      }
    }
    const cols = getTableColumns(command_log) as Record<string, PgColumn>;
    for (const row of m.command_history as Row[]) await tx.insert(command_log).values(values(row, cols) as typeof command_log.$inferInsert).onConflictDoNothing();
    counts['command_log'] = m.command_history!.length;
  });
  return counts;
}

describe.skipIf(!adminUrl)('an import in batches', () => {
  const dbs: TestDatabase[] = [];
  const clients: postgres.Sql[] = [];
  beforeAll(async () => {
    dbs.push(await createTestDatabase('imp'), await createTestDatabase('impref'));
    clients.push(...dbs.map((d) => postgres(d.url, { max: 2, onnotice: () => undefined })));
    for (const client of clients) await occupy(client);
  });
  afterAll(async () => {
    for (const client of clients) await client.end();
    for (const db of dbs) await db.drop();
  });

  it('leaves what one statement per row would', async () => {
    const [batched, reference] = clients as [postgres.Sql, postgres.Sql];
    const m = manifest();
    const untouched = JSON.stringify(m);
    const result = await runImportRestore(drizzle(batched), ME, m, { now: () => NOW_MS });
    expect(JSON.stringify(m)).toBe(untouched); // the caller's file is not written to
    expect(result.ok).toBe(true);
    expect(result.restored).toEqual({ nodes: 518, edges: 98, time_entries: 511, command_log: 520 }); // a row given twice counts twice, as it always did
    expect(result.restored).toEqual(await rowByRow(drizzle(reference), m));
    expect(result.conflicts).toEqual([
      { table: 'nodes', id: MY_PERSONAL, reason: 'existing row overwritten by newer imported row' },
      { table: 'nodes', id: uuid(4, 5), reason: 'a newer local row was kept (LWW); import skipped' },
      { table: 'nodes', id: uuid(4, 6), reason: 'existing row overwritten by newer imported row' },
      { table: 'nodes', id: uuid(4, 7), reason: 'id conflict; import skipped' },
      { table: 'edges', id: uuid(5, 6), reason: 'invalid row skipped (successor_id: points at nothing in this file or account)' },
      { table: 'edges', id: uuid(5, 7), reason: 'invalid row skipped (predecessor_id: points at nothing in this file or account)' },
      { table: 'time_entries', id: uuid(0xabc, 7), reason: 'invalid row skipped (task_id: points at nothing in this file or account)' },
    ]);

    for (const table of ['nodes', 'edges', 'time_entries', 'command_log', 'ref_counters']) {
      const dump = async (client: postgres.Sql) =>
        (await client.unsafe(`SELECT * FROM ${table}`))
          .map((row) => {
            const kept = { ...row } as Row;
            // the rows put there by `occupy` carry each database's own clock
            if ([uuid(4, 5), uuid(4, 6), uuid(4, 7), MY_PERSONAL].includes(kept['id'] as string)) delete kept['created_at'];
            if ([uuid(4, 5), uuid(4, 7)].includes(kept['id'] as string)) delete kept['updated_at'];
            return JSON.stringify(kept);
          })
          .sort();
      const [got, want] = [await dump(batched), await dump(reference)];
      expect(got.length, table).toBeGreaterThan(0);
      expect(got, table).toEqual(want);
    }
    const twice = await batched`SELECT focus_factor, device_id FROM time_entries WHERE id IN (${uuid(0xabc, 1)}, ${uuid(0xabc, 20)}) ORDER BY id`;
    expect(twice).toMatchObject([{ focus_factor: 0.1, device_id: 'd' }, { focus_factor: 0.2, device_id: 'capitals' }]);
    const [roadmap] = await batched`SELECT parent_id, attributes FROM nodes WHERE id = ${uuid(3, 2)}`;
    expect(roadmap).toEqual({ parent_id: MY_PERSONAL, attributes: { waits: { [MY_PERSONAL]: [`see ${THEIR_PERSONAL}`, 3, null] } } });
  });
});
