/**
 * Whole-table reads taken from the JSON PowerSync stores, instead of through its view.
 *
 * PowerSync keeps each row as one JSON text (`ps_data__nodes(id, data)`) and puts a view
 * over it that runs `CAST(json_extract(data, '$.x') AS …)` once per column. Over 5,000
 * tasks that is 150,000 of those, for every watch that re-reads the table. Reading the
 * stored text and parsing it once gives the same rows ten times sooner.
 *
 * It also lets a row that did not change stay the very same object from one read to the
 * next, which is what the provider's index and every memo after it go by. Rows are
 * therefore shared between readers: nobody may write to one.
 *
 * Only `SELECT * FROM <table>` and `… WHERE deleted_at IS NULL` are answered here. Any
 * other statement, and any stored value the view would have converted (a number in a text
 * column), goes to the view exactly as before.
 */
import type { Schema } from '@powersync/common';

type Row = Record<string, unknown>;

const WHOLE_TABLE = /^SELECT \* FROM ([a-z_]+)( WHERE deleted_at IS NULL)?$/;

interface Shape {
  /** The table under the view: `ps_data__nodes`, or `ps_data_local__…` for a local-only one. */
  from: string;
  columns: readonly string[];
  types: readonly string[];
}
interface Kept {
  /** The text the row was made from, as its length and `fingerprint`: the text itself would double what the rows hold. */
  length: number;
  a: number;
  b: number;
  row: Row;
}

/** Where `fingerprint` leaves its two halves: it runs once per row per read, so it makes no object. */
const print = { a: 0, b: 0 };
/**
 * 64 bits over every character. Each step can be undone, so two texts that differ in one
 * character never share a half; any other two share both once in 2^64.
 */
function fingerprint(text: string): void {
  let a = 0x2545f491;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x9e3779b1);
    b = Math.imul(b ^ c, 0x5f356495);
  }
  print.a = a;
  print.b = b;
}

/** The one method this replaces, as every PowerSync database (web, native) has it. */
export interface ReadsRows {
  getAll<T>(sql: string, parameters?: unknown[]): Promise<T[]>;
}

/** Is this stored value what the view's CAST to `type` gives back unchanged? (null and absent are handled before) */
function asIs(value: unknown, type: string): boolean {
  if (type === 'TEXT') return typeof value === 'string';
  // JSON.parse keeps a minus on zero, which SQLite drops from a whole number
  if (typeof value !== 'number' || Object.is(value, -0)) return false;
  return type === 'INTEGER' ? Number.isSafeInteger(value) : Number.isFinite(value);
}

/** A NUL, which ends a text in SQLite, or half of an emoji, which it replaces: JSON.parse keeps both. */
const UNLIKE_SQLITE = /\\u(?:0000|d[89a-f])/i;

/** The row the view would give for this stored text, or null when the view has to be asked. */
function rowOf(id: string, data: string, { columns, types }: Shape): Row | null {
  if (data.includes('\\u') && UNLIKE_SQLITE.test(data)) return null;
  let stored: Row | null;
  try {
    stored = JSON.parse(data) as Row | null;
  } catch {
    return null;
  }
  if (stored === null) return null;
  const row: Row = { id };
  for (let i = 0; i < columns.length; i++) {
    const name = columns[i]!;
    const value = stored[name];
    if (value === null || value === undefined) row[name] = null;
    else if (asIs(value, types[i]!)) row[name] = value;
    else return null;
  }
  return row;
}

/** Make `db` answer whole-table reads from the stored JSON, keeping unchanged rows identical. Returns the same `db`. */
export function readWholeTables<T extends ReadsRows>(db: T, schema: Pick<Schema, 'tables'>): T {
  const shapes = new Map<string, Shape>(
    schema.tables.map((t) => [t.name, { from: t.internalName, columns: t.columns.map((c) => c.name), types: t.columns.map((c) => c.type ?? 'TEXT') }]),
  );
  /** The rows of each table's last read, with what tells whether their text is still the same. */
  const kept = new Map<string, ReadonlyMap<string, Kept>>();
  // Read off the instance lazily, at call time, like `watchTablesFromSql`: a test double may not have it.
  const viaView = db.getAll;
  db.getAll = async function getAll<R>(this: T, sql: string, parameters?: unknown[]): Promise<R[]> {
    const asked = parameters && parameters.length > 0 ? null : WHOLE_TABLE.exec(sql);
    const shape = asked ? shapes.get(asked[1]!) : undefined;
    if (!asked || !shape) return viaView.call(this, sql, parameters) as Promise<R[]>;
    const live = asked[2] === undefined ? '' : " WHERE json_extract(data, '$.deleted_at') IS NULL";
    const stored = (await viaView.call(this, `SELECT id, data FROM "${shape.from}"${live}`, [])) as { id: string; data: string }[];
    const before = kept.get(shape.from);
    const after = new Map<string, Kept>();
    const rows: Row[] = [];
    for (const { id, data } of stored) {
      if (typeof data !== 'string') return viaView.call(this, sql, parameters) as Promise<R[]>;
      let k = before?.get(id);
      fingerprint(data);
      const { a, b } = print;
      if (k === undefined || k.a !== a || k.b !== b || k.length !== data.length) {
        const row = rowOf(id, data, shape);
        if (row === null) return viaView.call(this, sql, parameters) as Promise<R[]>;
        k = { length: data.length, a, b, row };
      }
      after.set(id, k);
      rows.push(k.row);
    }
    kept.set(shape.from, after);
    return rows as R[];
  } as T['getAll'];
  return db;
}
