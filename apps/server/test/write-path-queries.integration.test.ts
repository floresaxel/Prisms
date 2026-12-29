/**
 * How the write path reads and writes: what a command asks the database for, and that the
 * writes that go out together leave what one-by-one writes would.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomUUID } from 'node:crypto';

import { renormalizedOrders, spawnedTaskId } from '@prisms/core';
import { loadRootEnv } from '@prisms/db';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { runAutomationBackstop } from '../src/jobs/automation-backstop';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

let tick = 0x1000;
const hlcAt = (n: number, device = 'dev') => `${n.toString(16).padStart(12, '0')}-0000-${device}`;
const cmd = (name: string, payload: unknown, hlc = hlcAt(++tick)) => ({ id: randomUUID(), name, hlc, payload, schema_version: 1 });

describe.skipIf(!adminUrl)('the write path’s queries', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let db: PostgresJsDatabase;
  let dispatcher: Dispatcher;
  const queries: string[] = [];

  const upload = async (user: string, commands: ReturnType<typeof cmd>[]) => {
    const res = await dispatcher.handleUpload(user, { device_id: 'dev', commands });
    if (res.kind !== 'ok') throw new Error(res.kind);
    return res.results;
  };
  /** The reads of a table that are not narrowed to a row, a parent, a type or a deletion: the ones that grow with the account. */
  const wholeReads = (table: string) =>
    queries.filter((q) => q.startsWith('select') && q.includes(`from "${table}" where`) && !/"(id|parent_id|node_type|successor_id)" (=|in)/i.test(q.slice(q.indexOf(' where '))));
  const project = async (user: string) => {
    const ids = { vision: randomUUID(), roadmap: randomUUID(), project: randomUUID(), task: randomUUID() };
    await upload(user, [
      cmd('node.create', { id: ids.vision, node_type: 'vision', title: 'V', sort_order: 'a0' }),
      cmd('node.create', { id: ids.roadmap, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: ids.vision }),
      cmd('node.create', { id: ids.project, node_type: 'project', title: 'P', sort_order: 'a0', parent_id: ids.roadmap }),
      cmd('node.create', { id: ids.task, node_type: 'task', title: 'T', sort_order: 'a0', parent_id: ids.project }),
    ]);
    return ids;
  };

  beforeAll(async () => {
    testDb = await createTestDatabase('wpq');
    sql = postgres(testDb.url, { max: 4, onnotice: () => undefined });
    db = drizzle(sql, { logger: { logQuery: (query) => void queries.push(query) } });
    dispatcher = createDispatcher(db, createRateLimiter({ limit: 100_000, windowMs: 60_000 }));
  });
  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  describe('a rule that cannot fire costs no scan of the account', () => {
    const create = (parent: string, title: string, id = randomUUID()) => cmd('node.create', { id, node_type: 'task', title, sort_order: 'a1', parent_id: parent });

    it('no rules at all', async () => {
      const user = randomUUID();
      const p = await project(user);
      queries.length = 0;
      await upload(user, [create(p.project, 'x'), cmd('node.check_off', { id: p.task, completed_at: '2026-06-13T10:00:00.000Z' })]);
      const job = await runAutomationBackstop(db, { userId: user, trigger: 'task_completed', nodeId: p.task });
      expect(job).toEqual({ nodesInserted: 0, edgesInserted: 0, driftItems: 0, reviewItemIds: [], noop: true });
      expect(queries.length).toBeGreaterThan(0);
      expect(wholeReads('nodes')).toEqual([]);
      expect(wholeReads('edges')).toEqual([]);
    });

    it('a rule whose condition is not met: the task’s own surroundings say so', async () => {
      const user = randomUUID();
      const p = await project(user);
      const rule = randomUUID();
      const before = randomUUID();
      await upload(user, [
        create(p.project, 'before', before),
        cmd('edge.create', { id: randomUUID(), predecessor_id: before, successor_id: p.task, edge_type: 'SS' }),
        cmd('rule.create', {
          id: rule,
          trigger: 'task_completed',
          conditions: { all: [{ fact: 'ancestor.type', op: 'eq', value: 'vision' }, { fact: 'graph.unfinished_predecessors', op: 'eq', value: 0 }] },
          actions: [{ action: 'spawn_task', slot: 0, template: { title: 'next', parent: 'same_as_trigger' } }],
        }),
      ]);
      queries.length = 0;
      await upload(user, [cmd('node.check_off', { id: p.task, completed_at: '2026-06-13T10:00:00.000Z' })]);
      await runAutomationBackstop(db, { userId: user, trigger: 'task_completed', nodeId: p.task });
      expect(wholeReads('nodes')).toEqual([]);
      expect(await sql`SELECT 1 FROM nodes WHERE id = ${spawnedTaskId(rule, p.task, 0)}`).toHaveLength(0);

      // once what it waits on is done, the same rule fires
      await upload(user, [
        cmd('node.uncheck', { id: p.task }),
        cmd('node.check_off', { id: before, completed_at: '2026-06-13T11:00:00.000Z' }),
        cmd('node.check_off', { id: p.task, completed_at: '2026-06-13T12:00:00.000Z' }),
      ]);
      expect(await sql`SELECT 1 FROM nodes WHERE id = ${spawnedTaskId(rule, p.task, 0)}`).toHaveLength(1);
    });
  });

  describe('field versions written together', () => {
    const stamp = (n: number) => hlcAt(n, n % 2 ? 'phone' : 'laptop');
    /** Winning, losing, equal and never-seen fields of one block, in one command or one each. */
    const edits = async (together: boolean) => {
      const user = randomUUID();
      const p = await project(user);
      const id = randomUUID();
      const base = tick + 100;
      tick += 1000;
      await upload(user, [cmd('block.create', { id, task_id: p.task, starts_at: '2026-06-13T10:00:00Z', ends_at: '2026-06-13T11:00:00Z' })]);
      await upload(user, [cmd('block.update', { id, note: 'later note' }, stamp(base + 9))]); // newer than the edit below
      await upload(user, [cmd('block.update', { id, blocks_others: true }, stamp(base + 4))]); // the same instant: neither wins nor conflicts
      await upload(user, [cmd('block.update', { id, anchor_type: 'start' }, stamp(base + 1))]); // older
      const fields = { note: 'my note', blocks_others: false, anchor_type: 'both' };
      const at = stamp(base + 4);
      if (together) await upload(user, [cmd('block.update', { id, ...fields }, at)]);
      else for (const [field, value] of Object.entries(fields)) await upload(user, [cmd('block.update', { id, [field]: value }, at)]);
      const [row] = await sql`SELECT note, blocks_others, anchor_type, hlc FROM schedule_blocks WHERE id = ${id}`;
      const versions = await sql`SELECT field, hlc FROM command_field_versions WHERE row_id = ${id} ORDER BY field`;
      const conflicts = await sql`SELECT title, detail FROM sync_review_items WHERE user_id = ${user} AND item_type = 'hlc_conflict'`;
      const relative = (hlc: string) => parseInt(hlc.slice(0, 12), 16) - base;
      return {
        row: { ...row, hlc: relative(row!['hlc'] as string) },
        versions: versions.map((v) => [v['field'], relative(v['hlc'] as string)]),
        conflicts: conflicts.map((c) => [c['title'], (c['detail'] as Record<string, unknown>)['winning_value'], (c['detail'] as Record<string, unknown>)['losing_value']]),
      };
    };

    it('leaves the row, versions and conflicts that one command per field would', async () => {
      const [together, apart] = [await edits(true), await edits(false)];
      expect(together).toEqual(apart);
      expect(together.row).toEqual({ note: 'later note', blocks_others: true, anchor_type: 'both', hlc: 4 });
      expect(together.versions).toEqual([['anchor_type', 4], ['blocks_others', 4], ['note', 9]]);
      expect(together.conflicts).toEqual([['A concurrent edit to schedule_blocks.note won; your older value was not applied', 'later note', 'my note']]);
    });
  });

  describe('layout.renormalize_order in one go', () => {
    it('200 siblings: a repeated id keeps its first place, a newer reorder wins, and it takes a handful of queries', async () => {
      const user = randomUUID();
      const p = await project(user);
      const tasks = Array.from({ length: 200 }, () => randomUUID());
      for (let i = 0; i < tasks.length; i += 100) {
        await upload(user, tasks.slice(i, i + 100).map((id, k) => cmd('node.create', { id, node_type: 'task', title: 't', sort_order: `z${i + k}`, parent_id: p.project })));
      }
      const moved = tasks[7]!;
      const at = ++tick;
      await upload(user, [cmd('node.reorder', { id: moved, sort_order: 'kept' }, hlcAt(at + 50, 'phone'))]);
      tick += 100;

      const order = [...tasks, tasks[3]!];
      queries.length = 0;
      const [result] = await upload(user, [cmd('layout.renormalize_order', { parent_id: p.project, node_ids: order }, hlcAt(at))]);
      expect(result).toEqual({ id: result!.id, result: 'applied', created_by_command_id: result!.id });
      expect(queries.length).toBeLessThan(15);

      const expected = renormalizedOrders(order.length);
      const rows = new Map((await sql`SELECT id, sort_order, hlc, last_modified_by_command_id AS by FROM nodes WHERE id = ANY(${tasks}::uuid[])`).map((r) => [r['id'], r]));
      tasks.forEach((id, i) => {
        if (id === moved) expect(rows.get(id)).toMatchObject({ sort_order: 'kept' });
        else expect(rows.get(id)).toMatchObject({ sort_order: expected[i], hlc: hlcAt(at), by: result!.id });
      });
      const conflicts = await sql`SELECT detail FROM sync_review_items WHERE user_id = ${user} AND item_type = 'hlc_conflict'`;
      expect(conflicts.map((c) => c['detail'])).toMatchObject([{ row_id: moved, field: 'sort_order', winning_value: 'kept', losing_value: expected[7] }]);
    });

    it('names the first node that is not there or not ours, and moves nothing', async () => {
      const user = randomUUID();
      const other = randomUUID();
      const [p, theirs] = [await project(user), await project(other)];
      const ghost = randomUUID();
      const [foreign] = await upload(user, [cmd('layout.renormalize_order', { parent_id: null, node_ids: [p.task, theirs.task, ghost] })]);
      expect(foreign).toMatchObject({ reject_code: 'E_OWNERSHIP', reject_reason: `node ${theirs.task} belongs to another user` });
      const [missing] = await upload(user, [cmd('layout.renormalize_order', { parent_id: null, node_ids: [p.task, ghost, theirs.task] })]);
      expect(missing).toMatchObject({ reject_code: 'E_NOT_FOUND', reject_reason: `node ${ghost} not found` });
      expect((await sql`SELECT sort_order FROM nodes WHERE id = ${p.task}`)[0]).toMatchObject({ sort_order: 'a0' });
    });
  });

  it('depends_on many earlier commands takes one lookup, and reads them in the order given', async () => {
    const user = randomUUID();
    const p = await project(user);
    const done = [cmd('node.rename', { id: p.task, title: '1' }), cmd('node.rename', { id: p.task, title: '2' })];
    const refused = cmd('node.rename', { id: randomUUID(), title: 'nobody' });
    await upload(user, [...done, refused]);
    const unknown = randomUUID();
    const after = async (deps: string[]) => (await upload(user, [{ ...cmd('node.rename', { id: p.task, title: '3' }), depends_on: deps } as ReturnType<typeof cmd>]))[0]!;

    queries.length = 0;
    expect(await after([done[0]!.id, done[1]!.id.toUpperCase()])).toMatchObject({ result: 'applied' });
    expect(queries.filter((q) => q.includes('from "command_log"'))).toHaveLength(2); // was it sent before, and what it depends on
    expect(await after([done[0]!.id, unknown, refused.id])).toMatchObject({ reject_code: 'E_UNKNOWN_TARGET' });
    expect(await after([done[0]!.id, refused.id, unknown])).toMatchObject({ reject_code: 'E_DEPENDENCY_REJECTED' });
  });

  it('accept_suggestion: only an anchored block that really overlaps is in the way', async () => {
    const user = randomUUID();
    const p = await project(user);
    const suggest = async () => {
      const id = randomUUID();
      await sql`INSERT INTO schedule_blocks (id, user_id, task_id, starts_at, ends_at, status, suggestion_reason, updated_at)
        VALUES (${id}, ${user}, ${p.task}, '2026-06-13T10:00:00Z', '2026-06-13T11:00:00Z', 'suggested', 'past_due_reschedule', now())`;
      return id;
    };
    const block = (starts_at: string, ends_at: string, anchor_type: string) => cmd('block.create', { id: randomUUID(), task_id: p.task, starts_at, ends_at, anchor_type });
    // touching on both sides, a day away, and overlapping but free to move
    await upload(user, [
      block('2026-06-13T09:00:00Z', '2026-06-13T10:00:00Z', 'both'),
      block('2026-06-13T11:00:00Z', '2026-06-13T12:00:00Z', 'both'),
      block('2026-06-14T10:00:00Z', '2026-06-14T11:00:00Z', 'start'),
      block('2026-06-13T10:15:00Z', '2026-06-13T10:30:00Z', 'none'),
    ]);
    expect((await upload(user, [cmd('block.accept_suggestion', { id: await suggest() })]))[0]).toMatchObject({ result: 'applied' });

    const inTheWay = block('2026-06-13T10:59:00Z', '2026-06-13T13:00:00Z', 'start');
    await upload(user, [inTheWay]);
    expect((await upload(user, [cmd('block.accept_suggestion', { id: await suggest() })]))[0]).toMatchObject({
      reject_code: 'E_SUGGESTION_OVERLAPS_ANCHOR',
      reject_reason: `suggestion overlaps anchored block ${(inTheWay.payload as { id: string }).id} (I9)`,
    });
  });
});
