/**
 * What a command reads before it writes. The store can answer for one row, for the newest nodes
 * and for the creates still waiting, and a command asks for those instead of whole tables. A
 * store without them is asked for the tables, so the same commands through both must queue the
 * same things: that is what this checks, and how much is read on the way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';

import { buildFactContext, buildTreeIndex, checkClockIn, checkNodeMove, getNode, isBlockedForAcceptance, type Instant } from '@prisms/core';

import { createCommands, createSqlDeletedSnapshots, createSqlOverlayStore, readMergedRows, type CommandContext, type OverlayStore, type PrismsCommands } from '../src/index';
import { readMergedRow } from '../src/powersync/overlay-store';
import { toBlockerRule, toEdge, toExternalFact, toNode, toTimeEntry } from '../src/powersync/rows';

import { emptyTables, executorOf, openTables, putRow, seeded } from './powersync-tables';

/** The long random runs: a second or two each, more on a busy machine. */
const LONG = 30_000;

// The row ids the app mints itself are random; here both sides mint the same ones.
const minted = vi.hoisted(() => ({ n: 0 }));
vi.mock('../src/powersync/client-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/powersync/client-runtime')>()),
  newId: () => `02900000-0000-7000-8000-${String((minted.n += 1)).padStart(12, '0')}`,
}));

type Row = Record<string, unknown>;

const uid = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const NOW = Date.parse('2026-12-26T10:00:00.000Z');
const iso = (ms: number) => new Date(NOW + ms).toISOString();

/** `store` as one written before the narrow reads: only what the interface asks of every store. */
function wholeTablesOnly(store: OverlayStore): OverlayStore {
  return { ...store, replicaRow: undefined, nodesCreatedSince: undefined, insertsOf: undefined };
}

function side(db: Database.Database, only: (s: OverlayStore) => OverlayStore = (s) => s) {
  const sql = executorOf(db);
  const clock = { at: 0 };
  let ids = 0;
  let ticks = 0;
  const ctx: CommandContext = { userId: 'u1', deviceId: 'dev-1', now: () => iso(clock.at) };
  const store = only(createSqlOverlayStore(sql));
  const commands = createCommands(
    store,
    ctx,
    { mintId: () => `01900000-0000-7000-8000-${String((ids += 1)).padStart(12, '0')}`, nextHlc: () => `hlc-${String((ticks += 1)).padStart(6, '0')}`, now: () => iso(clock.at) },
    { snapshots: createSqlDeletedSnapshots(sql, () => NOW) },
  );
  return { db, sql, store, commands, clock };
}

let a: ReturnType<typeof side>;
let b: ReturnType<typeof side>;
beforeEach(() => {
  a = side(openTables(), wholeTablesOnly);
  b = side(openTables());
});
afterEach(() => {
  a.db.close();
  b.db.close();
});

/** Everything queued, and what was kept of the deleted. */
const queued = (db: Database.Database): string =>
  JSON.stringify([db.prepare('SELECT * FROM client_commands').all(), db.prepare('SELECT * FROM overlay_effects').all(), db.prepare('SELECT * FROM deleted_snapshots').all()]);
const DEFAULTS = { task_defaults: { estimate_minutes: 90, description: 'Checklist below', location: 'Studio', steps: ['Draft', 'Review'] } };

describe('narrow reads queue what whole tables queued', () => {
  it('over random accounts and commands', async () => {
    const { rnd, pick } = seeded(17);
    let refused = 0;
    let spawned = 0;
    for (let h = 0; h < 60; h += 1) {
      a = side(emptyTables(a.db), wholeTablesOnly);
      b = side(emptyTables(b.db));
      const put = (table: string, row: Row) => {
        for (const s of [a, b]) putRow(s.db, table, row);
      };
      // every way a stamp arrives: this device's, the server's, with an offset, without a fraction; some newer than this clock
      const stamp = () => {
        const at = NOW + pick([-9e9, -2e8, -9e7, -1000, -1, 0, 1, 700, 5000, 3.6e6]);
        const s = new Date(at).toISOString();
        return pick([s, s.replace('T', ' '), s.replace('T', ' ').replace('Z', '+00'), s.replace(/\.\d+Z/, 'Z'), new Date(at + 7.2e6).toISOString().replace('Z', '+02:00'), '', 'not a date']);
      };
      const base = () => ({ user_id: 'u1', deleted_at: rnd() < 0.08 ? iso(-5) : null, created_at: stamp(), updated_at: iso(-9e8) });
      for (let i = 1; i <= 26; i += 1) {
        const type = i < 3 ? 'vision' : i < 6 ? 'roadmap' : i < 10 ? 'project' : i < 12 ? 'milestone' : i < 24 ? 'task' : i === 24 ? 'activity' : 'template';
        const parent = type === 'roadmap' ? uid(pick([1, 2])) : type === 'project' ? uid(pick([3, 4, 5])) : type === 'milestone' ? uid(pick([6, 7, 8, 9])) : type === 'task' ? uid(pick([6, 7, 8, 9, 10, 11])) : null;
        const attributes = type === 'project' && rnd() < 0.6 ? DEFAULTS : type === 'template' ? { task_defaults: { location: 'Desk', steps: ['One'] } } : type === 'roadmap' ? pick([{}, { archived_at: iso(-9e8) }, { expires_on: '2026-12-20' }]) : {};
        put('nodes', { id: uid(i), ...base(), node_type: type, title: `N${i}`, parent_id: parent, sort_order: `a${i % 7}`, attributes: JSON.stringify(attributes), description: pick(['', 'mine']), estimate_minutes: pick([null, 30]), completed_at: type === 'task' && rnd() < 0.3 ? iso(-4e8) : null });
      }
      for (let i = 0; i < 6; i += 1) put('edges', { id: uid(100 + i), ...base(), predecessor_id: uid(12 + i), successor_id: uid(13 + i), edge_type: 'FS', lag_minutes: 0 });
      for (let i = 0; i < 8; i += 1) put('time_entries', { id: uid(200 + i), ...base(), task_id: uid(12 + Math.floor(rnd() * 12)), started_at: iso(-9e6 * (i + 1)), ended_at: rnd() < 0.7 ? iso(-9e6 * (i + 1) + 6e6) : null, edited: 0, planned: 1 });
      const rule = pick([null, 'task_completed', 'task_created']);
      if (rule) put('automation_rules', { id: uid(400), user_id: 'u1', deleted_at: null, created_at: iso(-9e9), updated_at: iso(-9e9), trigger: rule, conditions: '{"all":[]}', actions: JSON.stringify([{ action: 'spawn_task', slot: 0, template: { title: 'Follow up' } }]), enabled: rnd() < 0.8 ? 1 : 0 });

      for (let k = 0; k < 8; k += 1) {
        a.clock.at = b.clock.at = a.clock.at + pick([0, 1, 1000, 60_000]);
        const task = uid(12 + Math.floor(rnd() * 13));
        const entry = uid(200 + Math.floor(rnd() * 9));
        const own = uid(5000 + k);
        const made = uid(5000 + Math.max(0, k - 1));
        const parent = pick([uid(6), uid(10), made]);
        const act = pick<(c: PrismsCommands) => Promise<unknown>>([
          (c) => c.createTask({ id: own, parentId: parent, title: 'New', sortOrder: 'a5' }),
          (c) => c.createProject({ id: own, roadmapId: uid(3), title: 'P', sortOrder: 'a1' }),
          (c) => c.promoteActivity(uid(24), { parentId: uid(6) }),
          (c) => c.checkOff(task),
          (c) => c.clockIn(task),
          (c) => c.clockOut(entry),
          (c) => c.softDelete(made),
          (c) => c.softDelete(uid(7)),
          (c) => c.moveNode(task, uid(8), 'a1'),
          (c) => c.restoreRoadmap(uid(4)),
          (c) => c.setRoadmapExpiry(uid(4), '2027-02-01'),
          (c) => c.saveTaskAsTemplate(task),
          (c) => c.addFromTemplate(uid(25), uid(7)),
          (c) => c.patchTemplate(uid(26), () => ({ location: 'Home' })),
          (c) => c.adjustEntry(entry, { startedAt: iso(-9e7) }),
          (c) => c.restoreEntry(entry),
          (c) => c.createEdge({ id: own, predecessorId: task, successorId: made }),
          (c) => c.addStep({ id: own, taskId: made, title: 's', sortOrder: 'a9' }),
        ]);
        const run = (c: PrismsCommands) => act(c).then(() => 'done', (e: Error) => `${e.name}: ${e.message}`);
        const from = minted.n;
        const x = await run(a.commands);
        minted.n = from;
        const y = await run(b.commands);
        expect(y, `account ${h}, command ${k}`).toBe(x);
        expect(queued(b.db), `account ${h}, command ${k}`).toBe(queued(a.db));
        if (x !== 'done') refused += 1;
      }
      spawned += (b.db.prepare("SELECT count(*) AS n FROM overlay_effects WHERE fields LIKE '%automation%'").get() as { n: number }).n;
    }
    expect(refused).toBeGreaterThan(5);
    expect(spawned).toBeGreaterThan(5);
  }, LONG);

  it('one merged row is the row the whole table would hold', async () => {
    const { rnd, pick } = seeded(23);
    for (let h = 0; h < 60; h += 1) {
      b.db.exec('DELETE FROM nodes; DELETE FROM overlay_effects');
      for (let i = 0; i < 6; i += 1) if (rnd() < 0.7) putRow(b.db, 'nodes', { id: `n${i}`, title: 't', deleted_at: rnd() < 0.2 ? 'd' : null });
      for (let i = 0; i < 6; i += 1) {
        const row = `n${Math.floor(rnd() * 8)}`;
        const op = pick(['insert', 'update', 'delete']);
        b.db.prepare('INSERT INTO overlay_effects (id, command_id, hlc, table_name, row_id, op, fields, seq) VALUES (?, ?, ?, ?, ?, ?, ?, 0)').run(`c${i}:0`, `c${i}`, `h${pick([1, 2, 3])}`, pick(['nodes', 'nodes', 'edges']), row, op, JSON.stringify(op === 'insert' ? { id: row, title: 'new' } : op === 'update' ? pick([{ title: 'edited' }, { id: row, title: 'whole' }]) : {}));
      }
      const all = await readMergedRows(b.store, 'nodes');
      for (let i = 0; i < 8; i += 1) expect(await readMergedRow(b.store, 'nodes', `n${i}`)).toEqual(all.find((r) => r['id'] === `n${i}`));
    }
  });
});

describe('a refusal needs no more than the task and what holds it', () => {
  /** The checks as they were made over the whole account. */
  async function whole(store: OverlayStore, name: 'clock in' | 'move', id: string, to: string | null): Promise<string | null> {
    const read = async <T,>(table: string, map: (r: Row) => T) => (await readMergedRows(store, table)).map((r) => map(r as Row));
    const nodes = await read('nodes', toNode);
    if (name === 'move') {
      const tree = buildTreeIndex(nodes);
      if (!getNode(tree, id) || (to !== null && !getNode(tree, to))) return null;
      const moved = checkNodeMove(tree, { id, new_parent_id: to });
      return moved.ok ? null : `${moved.error.code} ${moved.error.message}`;
    }
    const entries = await read('time_entries', toTimeEntry);
    const facts = buildFactContext({ nodes, edges: await read('edges', toEdge), time_entries: entries, blocker_rules: await read('blocker_rules', toBlockerRule), external_facts: await read('external_facts', toExternalFact) });
    const task = facts.node(id);
    if (!task) return null;
    const clocked = checkClockIn(task, id, entries.filter((e) => e.ended_at === null && e.deleted_at === null).map((e) => e.task_id));
    if (!clocked.ok) return `${clocked.error.code} ${clocked.error.message}`;
    return isBlockedForAcceptance(task, facts, NOW as Instant) ? `E_BLOCKED_TASK task ${id} is blocked; clock in with force to override (§8)` : null;
  }

  it('over random dependencies, rules, milestones and moves', async () => {
    const { rnd, pick } = seeded(31);
    const seen: Record<string, number> = {};
    for (let h = 0; h < 180; h += 1) {
      b = side(emptyTables(b.db));
      const base = () => ({ user_id: 'u1', deleted_at: rnd() < 0.08 ? iso(-5) : null, created_at: iso(-9e8), updated_at: iso(-9e8), sort_order: 'a0' });
      const milestones = rnd() < 0.4 ? { milestones: [{ id: 'm1', name: 'Gate', x: 1, y: 1, blocking: true, projectIds: [uid(6)] }] } : {};
      for (let i = 1; i <= 18; i += 1) {
        const type = i < 3 ? 'vision' : i < 5 ? 'roadmap' : i < 9 ? 'project' : i < 11 ? 'milestone' : 'task';
        const parent = type === 'vision' ? null : type === 'roadmap' ? uid(pick([1, 2])) : type === 'project' ? uid(pick([3, 4])) : type === 'milestone' ? uid(pick([5, 6, 7])) : uid(pick([5, 6, 7, 8, 9, 10]));
        putRow(b.db, 'nodes', { ...base(), id: uid(i), node_type: type, title: `N${i}`, parent_id: parent, attributes: JSON.stringify(type === 'roadmap' ? milestones : {}), completed_at: type === 'task' && rnd() < 0.3 ? iso(-4e8) : null });
      }
      for (let i = 0; i < pick([0, 1, 4]); i += 1) putRow(b.db, 'edges', { ...base(), id: uid(100 + i), predecessor_id: uid(5 + Math.floor(rnd() * 14)), successor_id: uid(5 + Math.floor(rnd() * 14)), edge_type: pick(['FS', 'SS', 'FF']), lag_minutes: pick([0, 0, 600_000]) });
      for (let i = 0; i < pick([0, 1, 3]); i += 1) putRow(b.db, 'time_entries', { ...base(), id: uid(200 + i), task_id: uid(11 + Math.floor(rnd() * 8)), started_at: iso(-9e6 * (i + 1)), ended_at: rnd() < 0.5 ? null : iso(-1e6), planned: 1 });
      if (rnd() < 0.3) putRow(b.db, 'blocker_rules', { ...base(), id: uid(300), scope: '{}', predicate: JSON.stringify({ all: [{ fact: 'node.title', op: 'eq', value: `N${11 + Math.floor(rnd() * 8)}` }] }), label: 'L', enabled: rnd() < 0.7 ? 1 : 0 });
      if (rnd() < 0.3) await b.commands.rename(uid(3 + Math.floor(rnd() * 15)), 'pending');

      const name = pick(['clock in', 'clock in', 'move'] as const);
      const id = uid(name === 'move' ? 3 + Math.floor(rnd() * 17) : 11 + Math.floor(rnd() * 9)); // some are not here
      const to = pick([null, uid(3), uid(6), uid(9), uid(12), id, uid(99)]);
      const want = await whole(b.store, name, id, to);
      const got = await (name === 'move' ? b.commands.moveNode(id, to, 'a1') : b.commands.clockIn(id)).then(() => null, (e: { code: string; message: string }) => `${e.code} ${e.message}`);
      expect(got, `account ${h}: ${name} ${id} → ${to}`).toBe(want);
      const kind = want?.split(' ')[0] ?? 'fine';
      seen[`${name}: ${kind}`] = (seen[`${name}: ${kind}`] ?? 0) + 1;
    }
    // every answer came up
    expect(Object.keys(seen).sort()).toEqual(expect.arrayContaining(['clock in: E_BLOCKED_TASK', 'clock in: E_TIMER_ALREADY_RUNNING', 'clock in: fine', 'move: E_HIERARCHY', 'move: fine']));
  }, LONG);
});

describe('how much a command reads', () => {
  const reads = () => b.sql.sent.filter((q) => q.startsWith('SELECT'));
  const whole = () => reads().filter((q) => /^SELECT \* FROM (?!overlay_effects)\w+$/.test(q));
  beforeEach(() => {
    const base = { user_id: 'u1', deleted_at: null, created_at: iso(-9e9), updated_at: iso(-9e9), attributes: '{}', sort_order: 'a0' };
    putRow(b.db, 'nodes', { ...base, id: uid(1), node_type: 'vision', title: 'V' });
    putRow(b.db, 'nodes', { ...base, id: uid(3), node_type: 'roadmap', title: 'R', parent_id: uid(1) });
    putRow(b.db, 'nodes', { ...base, id: uid(6), node_type: 'project', title: 'P', parent_id: uid(3) });
    for (let i = 0; i < 200; i += 1) putRow(b.db, 'nodes', { ...base, id: uid(1000 + i), node_type: 'task', title: `T${i}`, parent_id: uid(6) });
    b.sql.sent.length = 0;
  });

  it('creating a task reads no whole table of tasks, and little else', async () => {
    await b.commands.createTask({ parentId: uid(6), title: 'New', sortOrder: 'a1' });
    expect(whole()).toEqual(['SELECT * FROM automation_rules']);
    expect(reads().length).toBeLessThanOrEqual(9);
  });

  it('checking off reads the rules and the sessions, not the tasks', async () => {
    await b.commands.checkOff(uid(1000));
    expect(whole()).toEqual(['SELECT * FROM automation_rules', 'SELECT * FROM time_entries']);
    expect(reads()).toHaveLength(4);
  });

  it('with a rule that listens, the tasks are read — and it still fires', async () => {
    putRow(b.db, 'automation_rules', { id: uid(400), user_id: 'u1', deleted_at: null, created_at: iso(0), updated_at: iso(0), trigger: 'task_completed', conditions: '{"all":[]}', actions: JSON.stringify([{ action: 'spawn_task', slot: 0, template: { title: 'Apply stain' } }]), enabled: 1 });
    await b.commands.checkOff(uid(1000));
    expect(whole()).toContain('SELECT * FROM nodes');
    expect(b.db.prepare("SELECT count(*) AS n FROM overlay_effects WHERE op = 'insert' AND table_name = 'nodes'").get()).toEqual({ n: 1 });
  });

  it('clocking in to a task nothing holds up reads the sessions and the dependencies, not the tasks', async () => {
    await b.commands.clockIn(uid(1000));
    expect(whole().sort()).toEqual(['SELECT * FROM blocker_rules', 'SELECT * FROM edges', 'SELECT * FROM time_entries']);
  });

  it('moving a task reads it and what it goes under, not the others', async () => {
    putRow(b.db, 'nodes', { id: uid(7), user_id: 'u1', deleted_at: null, created_at: iso(-9e9), updated_at: iso(-9e9), attributes: '{}', sort_order: 'a1', node_type: 'project', title: 'Q', parent_id: uid(3) });
    await b.commands.moveNode(uid(1000), uid(7), 'a1');
    expect(whole()).toEqual([]);
    expect(reads().length).toBeLessThanOrEqual(8);
  });

  it('deleting a project reads the tasks once, and queues its 201 effects in a few statements', async () => {
    await b.commands.softDelete(uid(6));
    expect(whole().filter((q) => q === 'SELECT * FROM nodes')).toHaveLength(1);
    expect(b.db.prepare('SELECT count(*) AS n FROM overlay_effects').get()).toEqual({ n: 201 });
    expect(b.sql.sent.filter((q) => q.startsWith('INSERT INTO overlay_effects'))).toHaveLength(5);
  });

  it('nothing is minted or queued for a command that is refused', async () => {
    await b.commands.clockIn(uid(1000));
    const before = queued(b.db);
    await expect(b.commands.clockIn(uid(1000))).rejects.toThrow(/already running/i);
    expect(queued(b.db)).toBe(before);
    await b.commands.rename(uid(1000), 'Next');
    // the refused one left no gap in the ids or the clock
    expect(b.db.prepare('SELECT id, hlc FROM client_commands ORDER BY hlc DESC LIMIT 1').get()).toEqual({ id: '01900000-0000-7000-8000-000000000002', hlc: 'hlc-000002' });
  });
});