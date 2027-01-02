/**
 * Acks and reconciliation go to the database in batches. This holds them against the one
 * command at a time version they replaced (kept here for reference, with the one rule that
 * changed since: a delete restored in the same breath, overlay-supersede.test.ts): the same
 * commands cleared, the same rows left in both tables, over random histories — several
 * commands on one row, confirmed deletes, tables this build lacks, writes that are settling.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';

import type { ClientCommand, OverlayEffect, OverlayRow } from '@prisms/core';

import { createSqlOverlayStore, uploadClientCommands, type AckEffect, type OverlayStore, type SqlExecutor } from '../src/index';

import { executorOf, openTables, seeded } from './powersync-tables';

/** The long random runs: a second or two each, more on a busy machine. */
const LONG = 30_000;

// ── the reference ──

const isUuidV7 = (id: string): boolean => id.length === 36 && id[14] === '7';
const supersedes = (stamp: string, commandId: string): boolean => isUuidV7(stamp) && isUuidV7(commandId) && stamp > commandId;
const isMissingTable = (error: unknown): boolean => /no such (table|view)/i.test(error instanceof Error ? error.message : String(error));
const parse = (v: string): Record<string, unknown> => {
  try {
    return JSON.parse(v) as Record<string, unknown>;
  } catch {
    return {};
  }
};

function oneByOne(sql: SqlExecutor, settleMs: number) {
  const arrivedAt = new Map<string, number>();
  return {
    async markApplied(commandId: string, effects?: readonly AckEffect[]): Promise<void> {
      const rewrites: { effectId: string; rowId: string; fields: string }[] = [];
      if (effects && effects.length > 0) {
        const local = await sql.getAll<{ id: string; table_name: string; row_id: string; fields: string }>('SELECT id, table_name, row_id, fields FROM overlay_effects WHERE command_id = ?', [commandId]);
        for (const ack of effects) {
          const matches = local.filter((l) => l.table_name === ack.table);
          if (matches.length !== 1) continue;
          const m = matches[0]!;
          if (m.row_id === ack.row_id) continue;
          rewrites.push({ effectId: m.id, rowId: ack.row_id, fields: JSON.stringify({ ...parse(m.fields), id: ack.row_id }) });
        }
      }
      for (const r of rewrites) await sql.execute("UPDATE overlay_effects SET row_id = ?, op = 'update', fields = ? WHERE id = ?", [r.rowId, r.fields, r.effectId]);
      await sql.execute("UPDATE client_commands SET status = 'applied' WHERE id = ?", [commandId]);
    },
    async reconcileConfirmed(nowMs: number): Promise<{ cleared: string[]; settling?: number }> {
      const cleared: string[] = [];
      let settling = 0;
      const applied = await sql.getAll<{ id: string }>("SELECT id FROM client_commands WHERE status = 'applied'");
      const stillApplied = new Set(applied.map((a) => a.id));
      for (const id of arrivedAt.keys()) if (!stillApplied.has(id)) arrivedAt.delete(id);
      for (const { id: commandId } of applied) {
        const effects = await sql.getAll<{ table_name: string; row_id: string; op: string }>('SELECT table_name, row_id, op FROM overlay_effects WHERE command_id = ?', [commandId]);
        let allArrived = true;
        const restored = new Set<string>();
        for (const e of effects) {
          let canonical: OverlayRow | undefined;
          try {
            [canonical] = await sql.getAll(`SELECT * FROM ${e.table_name} WHERE id = ? LIMIT 1`, [e.row_id]);
          } catch (error) {
            if (isMissingTable(error)) continue;
            allArrived = false;
            break;
          }
          if (e.op === 'delete') {
            if (canonical && canonical['deleted_at'] == null) {
              if (!supersedes(String(canonical['last_modified_by_command_id'] ?? ''), commandId)) { allArrived = false; break; }
              restored.add(`${e.table_name} ${e.row_id}`);
            }
          } else {
            if (!canonical || canonical['deleted_at'] != null) { allArrived = false; break; }
            const stamp = canonical['last_modified_by_command_id'];
            if (stamp != null && String(stamp) !== commandId && !supersedes(String(stamp), commandId)) { allArrived = false; break; }
          }
        }
        if (!allArrived) {
          arrivedAt.delete(commandId);
          continue;
        }
        const since = arrivedAt.get(commandId) ?? nowMs;
        if (nowMs - since < settleMs) {
          arrivedAt.set(commandId, since);
          settling += 1;
          continue;
        }
        arrivedAt.delete(commandId);
        for (const e of effects.filter((x) => x.op === 'delete' && !restored.has(`${x.table_name} ${x.row_id}`))) await sql.execute('DELETE FROM overlay_effects WHERE table_name = ? AND row_id = ?', [e.table_name, e.row_id]);
        await sql.execute('DELETE FROM overlay_effects WHERE command_id = ?', [commandId]);
        await sql.execute('DELETE FROM client_commands WHERE id = ?', [commandId]);
        cleared.push(commandId);
      }
      await sql.execute("DELETE FROM client_commands WHERE status = 'rejected' AND created_at < ?", [new Date(nowMs - 30 * 86_400_000).toISOString()]);
      return settling > 0 ? { cleared, settling } : { cleared };
    },
  };
}

// ── the same histories through both ──

let dbs: [Database.Database, Database.Database];
let ref: ReturnType<typeof executorOf>;
let now: ReturnType<typeof executorOf>;
beforeEach(() => {
  dbs = [openTables(), openTables()];
  [ref, now] = [executorOf(dbs[0]), executorOf(dbs[1])];
});
afterEach(() => {
  for (const db of dbs) db.close();
  vi.restoreAllMocks();
});

const both = async (sql: string, params: unknown[] = []) => {
  for (const x of [ref, now]) await x.execute(sql, params);
};
const left = (db: Database.Database) => [db.prepare('SELECT * FROM client_commands').all(), db.prepare('SELECT * FROM overlay_effects').all()];
const v7 = (n: number) => `018f${String(n).padStart(4, '0')}-0000-7000-8000-000000000000`;
const V4 = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const command = (id: string, n: number): ClientCommand => ({ id, name: 'x', hlc: `h${String(n).padStart(4, '0')}`, payload: { n }, status: 'pending', created_at: 't' });

describe('reconciliation in one pass', () => {
  it('clears what the one by one version cleared, and leaves what it left', async () => {
    const { rnd, pick } = seeded(11);
    const START = Date.parse('2026-12-26T00:00:00Z');
    let cleared = 0;
    let settled = 0;
    for (let history = 0; history < 50; history += 1) {
      for (const t of ['client_commands', 'overlay_effects', 'nodes', 'task_steps', 'time_entries']) await both(`DELETE FROM ${t}`);
      const commands = pick([1, 2, 3, 4, 5, 6]);
      for (let c = 1; c <= commands; c += 1) {
        await both('INSERT INTO client_commands (id, name, hlc, payload, status, created_at) VALUES (?, ?, ?, ?, ?, ?)', [v7(c), 'x', `h${c}`, '{}', pick(['applied', 'applied', 'applied', 'pending', 'rejected']), pick(['2020-01-01', '2026-12-20'])]);
        for (let e = 0; e < Math.floor(rnd() * 4); e += 1) {
          await both('INSERT INTO overlay_effects (id, command_id, hlc, table_name, row_id, op, fields, seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [`${v7(c)}:${e}`, v7(c), `h${c}`, pick(['nodes', 'nodes', 'task_steps', 'time_entries', 'gone_table']), pick(['r1', 'r2', 'r3']), pick(['insert', 'update', 'delete']), '{}', e, 't']);
        }
      }
      const stamp = () => pick([null, v7(1), v7(2), v7(3), v7(9), V4]);
      for (const r of ['r1', 'r2', 'r3']) {
        if (rnd() < 0.7) await both('INSERT INTO nodes (id, title, last_modified_by_command_id, deleted_at) VALUES (?, ?, ?, ?)', [r, 't', stamp(), rnd() < 0.3 ? 'd' : null]);
        if (rnd() < 0.6) await both('INSERT INTO task_steps (id, title, deleted_at) VALUES (?, ?, ?)', [r, 't', rnd() < 0.3 ? 'd' : null]);
        if (rnd() < 0.6) await both('INSERT INTO time_entries (id, last_modified_by_command_id) VALUES (?, ?)', [r, stamp()]);
      }
      const settleMs = pick([0, 0, 500]);
      const old = oneByOne(ref, settleMs);
      const store = createSqlOverlayStore(now, { settleMs });
      let at = START;
      for (let pass = 0; pass < 3; pass += 1) {
        const want = await old.reconcileConfirmed(at);
        expect(await store.reconcileConfirmed(at), `history ${history}, pass ${pass}`).toEqual(want);
        expect(left(dbs[1]), `history ${history}, pass ${pass}`).toEqual(left(dbs[0]));
        cleared += want.cleared.length;
        settled += want.settling ?? 0;
        at += pick([100, 500, 20_000]);
        if (pass === 0 && rnd() < 0.5) await both("UPDATE nodes SET last_modified_by_command_id = ? WHERE id = 'r1'", [v7(9)]);
      }
    }
    expect(cleared).toBeGreaterThan(40); // the histories did exercise it
    expect(settled).toBeGreaterThan(4);
  }, LONG);

  it('a table that cannot be read holds back its own commands only', async () => {
    const store = createSqlOverlayStore({ ...now, getAll: async (sql, params) => (sql.includes('FROM edges') ? Promise.reject(new Error('disk I/O error')) : now.getAll(sql, params)) });
    for (const [n, table] of (['nodes', 'edges'] as const).entries()) {
      await store.enqueue(command(v7(n), n), [{ command_id: v7(n), hlc: 'h', table, row_id: 'r', op: 'insert', fields: {}, seq: 0 }]);
      await store.markApplied(v7(n));
    }
    dbs[1].prepare('INSERT INTO nodes (id, last_modified_by_command_id) VALUES (?, ?)').run('r', v7(0));
    expect((await store.reconcileConfirmed()).cleared).toEqual([v7(0)]);
  });

  it('one transaction however many commands are cleared, and none when nothing is', async () => {
    const store = createSqlOverlayStore(now);
    const writes = vi.spyOn(now, 'writeTransaction');
    for (let c = 0; c < 30; c += 1) {
      await store.enqueue(command(v7(c), c), [{ command_id: v7(c), hlc: `h${c}`, table: 'nodes', row_id: `r${c}`, op: 'insert', fields: { title: 't' }, seq: 0 }]);
      await store.markApplied(v7(c));
    }
    writes.mockClear();
    expect((await store.reconcileConfirmed()).cleared).toEqual([]);
    expect(writes).not.toHaveBeenCalled();
    for (let c = 0; c < 30; c += 1) dbs[1].prepare('INSERT INTO nodes (id, title, last_modified_by_command_id) VALUES (?, ?, ?)').run(`r${c}`, 't', v7(c));
    now.sent.length = 0;
    expect((await store.reconcileConfirmed()).cleared).toHaveLength(30);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(now.sent.filter((q) => q.startsWith('SELECT'))).toHaveLength(3); // the applied ones, their effects, their rows
  });

  it('looks for long-dead rejected rows in the first pass and then once an hour', async () => {
    const store = createSqlOverlayStore(now);
    const prunes = () => now.sent.filter((q) => q.includes("status = 'rejected'")).length;
    const T = Date.parse('2026-12-26T00:00:00Z');
    await store.reconcileConfirmed(T);
    expect(prunes()).toBe(1);
    await store.reconcileConfirmed(T + 15_000);
    await store.reconcileConfirmed(T + 3_599_999);
    expect(prunes()).toBe(1);
    dbs[1].prepare("INSERT INTO client_commands (id, status, created_at) VALUES ('old', 'rejected', '2026-01-01')").run();
    await store.reconcileConfirmed(T + 3_600_000);
    expect(prunes()).toBe(2);
    expect(left(dbs[1])[0]).toEqual([]);
  });
});

describe('a batch of acks', () => {
  it('marks and rewrites what one ack at a time would, and enqueues what one row at a time would', async () => {
    const { rnd, pick } = seeded(5);
    let rewritten = 0;
    for (let batch = 0; batch < 75; batch += 1) {
      for (const t of ['client_commands', 'overlay_effects']) await both(`DELETE FROM ${t}`);
      const store = createSqlOverlayStore(now);
      const acks: { id: string; effects?: AckEffect[] }[] = [];
      for (let c = 0; c < 1 + Math.floor(rnd() * 10); c += 1) {
        const id = `c${c}`;
        const effects: OverlayEffect[] = Array.from({ length: Math.floor(rnd() * 4) + (rnd() < 0.05 ? 120 : 0) }, (_, seq) => ({ command_id: id, hlc: `h${c}`, table: pick(['nodes', 'journal_entries', 'tag_answers']), row_id: `r${pick([1, 2, 3])}`, op: pick(['insert', 'update', 'delete'] as const), fields: { id: 'x', v: seq, deep: { q: "it's" } }, seq }));
        await store.enqueue(command(id, c), effects, c > 0 && rnd() < 0.3 ? ['c0'] : []);
        for (const [table, rows] of [['client_commands', left(dbs[1])[0]!.filter((r) => (r as { id: string }).id === id)], ['overlay_effects', left(dbs[1])[1]!.filter((r) => (r as { command_id: string }).command_id === id)]] as const) {
          for (const r of rows as Record<string, unknown>[]) await ref.execute(`INSERT INTO ${table} (${Object.keys(r).join(', ')}) VALUES (${Object.keys(r).map(() => '?').join(', ')})`, Object.values(r));
        }
        // written as one row at a time would have been: every effect, in order
        expect(left(dbs[1])[1]!.filter((r) => (r as { command_id: string }).command_id === id)).toEqual(effects.map((e) => ({ id: `${id}:${e.seq}`, command_id: id, hlc: e.hlc, table_name: e.table, row_id: e.row_id, op: e.op, fields: JSON.stringify(e.fields), seq: e.seq, created_at: 't' })));
        acks.push({ id, effects: rnd() < 0.3 ? undefined : Array.from({ length: Math.floor(rnd() * 3) }, () => ({ table: pick(['nodes', 'journal_entries', 'tag_answers']), row_id: pick(['r1', 'r2', 'server-id']), op: 'insert' as const })) });
      }
      const old = oneByOne(ref, 0);
      for (const a of acks) await old.markApplied(a.id, a.effects);
      await store.markAppliedMany!(acks);
      expect(left(dbs[1]), `batch ${batch}`).toEqual(left(dbs[0]));
      rewritten += left(dbs[1])[1]!.filter((r) => (r as { row_id: string }).row_id === 'server-id').length;
    }
    expect(rewritten).toBeGreaterThan(2);
  }, LONG);

  const upload = (store: OverlayStore, results: { id: string; result: string }[], onReject = vi.fn()) => ({
    onReject,
    summary: uploadClientCommands({ store, apiBaseUrl: 'http://api.test', deviceId: 'web-1', onReject, fetch: (async () => new Response(JSON.stringify({ results }), { status: 200 })) as never }),
  });

  it('an upload marks its whole answer at once, whatever is mixed in it', async () => {
    const store = createSqlOverlayStore(now);
    for (let c = 0; c < 6; c += 1) await store.enqueue(command(`c${c}`, c), [{ command_id: `c${c}`, hlc: `h${c}`, table: 'nodes', row_id: 'r', op: 'update', fields: {}, seq: 0 }]);
    now.sent.length = 0;
    const { summary, onReject } = upload(store, [{ id: 'c0', result: 'applied' }, { id: 'c1', result: 'noop' }, { id: 'c2', result: 'rejected' }, { id: 'c3', result: 'applied' }, { id: 'c5', result: 'applied' }]);
    expect(await summary).toEqual({ uploaded: 6, applied: 3, rejected: 1, noop: 1 });
    expect(onReject).toHaveBeenCalledWith([expect.objectContaining({ id: 'c2' })]);
    expect((left(dbs[1])[0] as { id: string; status: string }[]).map((r) => r.status)).toEqual(['applied', 'applied', 'rejected', 'applied', 'pending', 'applied']);
    expect(now.sent.filter((q) => q.includes("status = 'applied' WHERE"))).toHaveLength(1);
  });

  it('a store that takes one ack at a time is given them one at a time', async () => {
    const whole = createSqlOverlayStore(now);
    const store: OverlayStore = { ...whole, markAppliedMany: undefined, markApplied: vi.fn(whole.markApplied) };
    for (let c = 0; c < 3; c += 1) await store.enqueue(command(`c${c}`, c), []);
    await upload(store, [0, 1, 2].map((c) => ({ id: `c${c}`, result: 'applied' }))).summary;
    expect(vi.mocked(store.markApplied).mock.calls.map((c) => c[0])).toEqual(['c0', 'c1', 'c2']);
  });

  it('acks that could not be written leave their commands pending, to be sent again', async () => {
    const whole = createSqlOverlayStore(now);
    const store: OverlayStore = { ...whole, markAppliedMany: async () => Promise.reject(new Error('database is locked')) };
    await store.enqueue(command('c0', 0), [{ command_id: 'c0', hlc: 'h', table: 'nodes', row_id: 'r', op: 'insert', fields: { title: 'kept' }, seq: 0 }]);
    await expect(upload(store, [{ id: 'c0', result: 'applied' }]).summary).rejects.toThrow('locked');
    expect(await store.pendingCommands()).toHaveLength(1);
    expect(await store.effectsFor('nodes')).toHaveLength(1);
  });
});