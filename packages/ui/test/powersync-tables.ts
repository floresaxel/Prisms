/**
 * The on-device tables in plain SQLite, made the way PowerSync makes them: each row one JSON
 * text in `ps_data__x`, a view over it with one CAST(json_extract(…)) per column, triggers that
 * write through the view, and the indexes the schema declares.
 */
import Database from 'better-sqlite3';

import { clientSchema } from '../src/powersync/schema';
import type { SqlExecutor } from '../src/powersync/overlay-store';

const columnOf = (name: string, type: string) => `CAST(json_extract(data, '$.${name}') as ${type})`;

export function openTables(): Database.Database {
  const db = new Database(':memory:');
  for (const t of clientSchema.tables) {
    const from = t.internalName;
    const columns = t.columns.map((c) => ({ name: c.name, type: c.type ?? 'TEXT' }));
    const typeOf = new Map(columns.map((c) => [c.name, c.type]));
    const json = `json_object(${columns.map((c) => `'${c.name}', NEW."${c.name}"`).join(', ')})`;
    db.exec(`CREATE TABLE "${from}"(id TEXT PRIMARY KEY NOT NULL, data TEXT)`);
    for (const ix of t.indexes) db.exec(`CREATE INDEX "${from}__${ix.name}" ON "${from}"(${ix.columns.map((c) => columnOf(c.name, typeOf.get(c.name)!)).join(', ')})`);
    db.exec(`CREATE VIEW ${t.name} AS SELECT id, ${columns.map((c) => `${columnOf(c.name, c.type)} as "${c.name}"`).join(', ')} FROM "${from}"`);
    db.exec(`CREATE TRIGGER ${t.name}_i INSTEAD OF INSERT ON ${t.name} BEGIN INSERT INTO "${from}" VALUES (NEW.id, ${json}); END`);
    db.exec(`CREATE TRIGGER ${t.name}_u INSTEAD OF UPDATE ON ${t.name} BEGIN UPDATE "${from}" SET data = ${json} WHERE id = OLD.id; END`);
    db.exec(`CREATE TRIGGER ${t.name}_d INSTEAD OF DELETE ON ${t.name} BEGIN DELETE FROM "${from}" WHERE id = OLD.id; END`);
  }
  return db;
}

/** An empty database again, for the next account: far quicker than opening another. */
export function emptyTables(db: Database.Database): Database.Database {
  for (const t of clientSchema.tables) db.exec(`DELETE FROM "${t.internalName}"`);
  return db;
}

/** `db` as the stores ask it, with every statement it was sent. */
export function executorOf(db: Database.Database): SqlExecutor & { sent: string[] } {
  const sent: string[] = [];
  const tx = {
    async execute(sql: string, params: unknown[] = []): Promise<unknown> {
      sent.push(sql);
      return db.prepare(sql).run(...(params as never[]));
    },
    async getAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      sent.push(sql);
      return db.prepare(sql).all(...(params as never[])) as T[];
    },
  };
  return {
    ...tx,
    sent,
    async writeTransaction(fn) {
      db.exec('BEGIN');
      try {
        const out = await fn(tx);
        db.exec('COMMIT');
        return out;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

/** A row as sync writes it: straight into the stored JSON. */
export function putRow(db: Database.Database, table: string, row: Record<string, unknown>): void {
  db.prepare(`INSERT OR REPLACE INTO ps_data__${table}(id, data) VALUES (?, ?)`).run(String(row['id']), JSON.stringify(row));
}

/** The same random numbers on every run, so a failure can be looked at again. */
export function seeded(seed: number) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  return { rnd, pick: <T>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)]! };
}