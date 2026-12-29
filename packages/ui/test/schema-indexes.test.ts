/**
 * An index costs a little on every synced row and every write, so each one has to serve a WHERE
 * this app sends — and SQLite has to pick it for that query, through the view.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { clientSchema } from '../src/powersync/schema';

import { openTables } from './powersync-tables';

const src = fileURLToPath(new URL('../src', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
const sql = files(src)
  .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/(['"`])((?:SELECT|UPDATE|DELETE)\b(?:(?!\1).)*)\1/gs)].map((m) => m[2]!));

const declared = clientSchema.tables.flatMap((t) => t.indexes.map((ix) => ({ table: t.name, index: ix.name, column: ix.columns[0]!.name, internal: `${t.internalName}__${ix.name}` })));

describe('local indexes', () => {
  it('there are only these', () => {
    expect(declared.map((d) => `${d.table}.${d.index}`).sort()).toEqual(['client_commands.by_status', 'nodes.by_created', 'overlay_effects.by_command', 'overlay_effects.by_row', 'task_steps.by_task']);
  });

  it.each(declared)('$table.$index serves a query this app sends', ({ table, column, internal }) => {
    const asked = sql.filter((q) => new RegExp(`\\bFROM\\s+${table}\\b[^;]*\\bWHERE\\b[^;]*\\b${column}\\b`, 'i').test(q));
    expect(asked, `no query filters ${table} by ${column}`).not.toEqual([]);
    const db = openTables();
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM ${table} WHERE ${column} ${column === 'created_at' ? '>=' : '='} ?`).all('x') as { detail: string }[];
    expect(plan.map((p) => p.detail).join(' ')).toContain(internal);
    db.close();
  });

  it("a table's effects come back in the order they were written, not by row id", () => {
    const db = openTables();
    for (const [i, row] of ['z', 'a', 'm'].entries()) db.prepare('INSERT INTO overlay_effects (id, command_id, table_name, row_id, op, seq) VALUES (?, ?, ?, ?, ?, ?)').run(`c${i}:0`, `c${i}`, 'nodes', row, 'insert', 0);
    expect((db.prepare('SELECT * FROM overlay_effects WHERE table_name = ?').all('nodes') as { row_id: string }[]).map((r) => r.row_id)).toEqual(['z', 'a', 'm']);
    db.close();
  });
});