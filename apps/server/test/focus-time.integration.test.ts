/**
 * Focus time (0042) through the real upload and the real jobs: what the server keeps
 * and refuses, and that a pooled task is not offered another time.
 *
 * Gated on PRISMS_DB_TEST_URL (skips without the compose stack).
 */
import { randomUUID } from 'node:crypto';

import { loadRootEnv } from '@prisms/db';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { runPastdueScan } from '../src/jobs/pastdue-scan';
import { loadSchedulerInput } from '../src/jobs/scheduler-context';
import { World } from '../src/mcp/world';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

let hlc = 0;
const cmd = (name: string, payload: unknown, at = ++hlc) => ({ id: randomUUID(), name, hlc: `${at.toString(16).padStart(12, '0')}-0000-test-device`, payload, schema_version: 1 });
const NOW = Date.parse('2026-06-13T16:00:00.000Z');
const SPAN = { starts_at: '2026-06-14T09:00:00.000Z', ends_at: '2026-06-14T11:00:00.000Z' };

describe.skipIf(!adminUrl)('focus time', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let db: PostgresJsDatabase<Record<string, never>>;
  let dispatcher: Dispatcher;

  const send = async (user: string, ...commands: ReturnType<typeof cmd>[]) => {
    const res = await dispatcher.handleUpload(user, { device_id: 'dev-1', commands });
    if (res.kind !== 'ok') throw new Error(`upload not ok: ${res.kind}`);
    return res.results.map((r) => (r.result === 'rejected' ? r.reject_code : r.result));
  };
  const pool = async (id: string) => (await sql`SELECT focus_tasks, block_kind, task_id FROM schedule_blocks WHERE id = ${id}`)[0]!;

  /** A user with `n` overdue one-hour tasks under a project. */
  async function seed(n: number) {
    const user = randomUUID();
    const [v, r, p] = [randomUUID(), randomUUID(), randomUUID()];
    const tasks = Array.from({ length: n }, () => randomUUID());
    const made = await send(
      user,
      cmd('settings.update', { timezone: 'UTC' }),
      cmd('node.create', { id: v, node_type: 'vision', title: 'V', sort_order: 'a0' }),
      cmd('node.create', { id: r, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: v }),
      cmd('node.create', { id: p, node_type: 'project', title: 'P', sort_order: 'a0', parent_id: r }),
      ...tasks.map((id) => cmd('node.create', { id, node_type: 'task', title: 'T', sort_order: 'a0', parent_id: p, estimate_minutes: 60, due_date: '2026-06-10' })),
    );
    expect(new Set(made)).toEqual(new Set(['applied']));
    return { user, project: p, tasks };
  }
  const focus = (tasks: readonly string[], id = randomUUID()) => ({ id, block_kind: 'timeblock', title: 'Focus time', focus_tasks: tasks, ...SPAN });

  beforeAll(async () => {
    testDb = await createTestDatabase('focus');
    sql = postgres(testDb.url, { max: 4, onnotice: () => undefined });
    db = drizzle(sql);
    dispatcher = createDispatcher(db, createRateLimiter({ limit: 10_000, windowMs: 60_000 }), {});
  });
  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  it('keeps the pool as sent, changes it whole, and lets the later change win', async () => {
    const { user, tasks } = await seed(5);
    const b = focus(tasks.slice(0, 2));
    expect(await send(user, cmd('block.create', b))).toEqual(['applied']);
    expect((await pool(b.id))['focus_tasks']).toEqual(tasks.slice(0, 2));
    const early = ++hlc;
    expect(await send(user, cmd('block.update', { id: b.id, focus_tasks: tasks }))).toEqual(['applied']);
    await send(user, cmd('block.update', { id: b.id, focus_tasks: [] }, early)); // made before the one above, arrived after it
    expect((await pool(b.id))['focus_tasks']).toEqual(tasks);
    await send(user, cmd('block.update', { id: b.id, focus_tasks: [] }));
    expect((await pool(b.id))['focus_tasks']).toEqual([]);
  });

  it('an ordinary block has none', async () => {
    const { user, tasks } = await seed(1);
    const id = randomUUID();
    await send(user, cmd('block.create', { id, task_id: tasks[0], ...SPAN }));
    expect((await pool(id))['focus_tasks']).toBeNull();
  });

  it('refuses a sixth task, another user’s, one that does not exist, and what is no task', async () => {
    const { user, project, tasks } = await seed(6);
    const other = await seed(1);
    expect(await send(user, cmd('block.create', focus(tasks)))).toEqual(['E_PARSE']);
    expect(await send(user, cmd('block.create', focus([tasks[0]!, other.tasks[0]!])))).toEqual(['E_OWNERSHIP']);
    expect(await send(user, cmd('block.create', focus([randomUUID()])))).toEqual(['E_NOT_FOUND']);
    expect(await send(user, cmd('block.create', focus([project])))).toEqual(['E_NOT_FOUND']);
    const b = focus([tasks[0]!]);
    await send(user, cmd('block.create', b));
    expect(await send(user, cmd('block.update', { id: b.id, focus_tasks: [tasks[0], other.tasks[0]] }))).toEqual(['E_OWNERSHIP']);
    expect((await pool(b.id))['focus_tasks']).toEqual([tasks[0]]);
  });

  it('a task finished or deleted since does not stand in the way of changing the pool', async () => {
    const { user, tasks } = await seed(3);
    const b = focus(tasks.slice(0, 2));
    await send(user, cmd('block.create', b), cmd('node.check_off', { id: tasks[0], completed_at: '2026-06-13T15:00:00.000Z', completed_in_block_id: b.id }), cmd('node.delete', { id: tasks[1] }));
    expect(await send(user, cmd('block.update', { id: b.id, focus_tasks: tasks }))).toEqual(['applied']);
    expect((await pool(b.id))['focus_tasks']).toEqual(tasks);
  });

  it('made into one task’s own block, it pools nothing; and that block takes no pool', async () => {
    const { user, tasks } = await seed(3);
    const b = focus(tasks.slice(0, 2));
    await send(user, cmd('block.create', b), cmd('block.update', { id: b.id, block_kind: 'task', task_id: tasks[2] }));
    expect(await pool(b.id)).toMatchObject({ focus_tasks: null, block_kind: 'task', task_id: tasks[2] });
    expect(await send(user, cmd('block.update', { id: b.id, focus_tasks: [tasks[0]] }))).toEqual(['E_PARSE']);
  });

  it('an assistant sees it as focus time, with its tasks and what is done', async () => {
    const { user, tasks } = await seed(2);
    const b = focus(tasks);
    await send(user, cmd('block.create', b), cmd('node.check_off', { id: tasks[1], completed_at: '2026-06-13T15:00:00.000Z' }));
    const w = await World.load(db, user);
    const view = w.blockView(w.block(b.id));
    expect(view).toMatchObject({ kind: 'focus', title: 'Focus time', task: null, minutes: 120 });
    expect((view['focus_tasks'] as { title: string; done: boolean | null }[]).map((x) => [x.title, x.done])).toEqual([['T', null], ['T', true]]);
  });

  it('the scheduler and the overdue scan leave its tasks alone while it is ahead', async () => {
    const { user, tasks } = await seed(3);
    const b = focus(tasks.slice(0, 2));
    await send(user, cmd('block.create', b));
    const input = await loadSchedulerInput(db, user, { now: NOW, mode: 'optimize' });
    expect(input.tasks.map((t) => t.id)).toEqual([tasks[2]]);
    expect(input.committed.map((c) => c.taskId).sort()).toEqual([...tasks.slice(0, 2)].sort());
    expect(await runPastdueScan(db, user, { now: () => NOW })).toMatchObject({ pastDue: 1, suggested: 1 });

    // the session gone by with nothing finished: they need a time again
    const after = Date.parse('2026-06-14T12:00:00.000Z');
    expect((await loadSchedulerInput(db, user, { now: after, mode: 'optimize' })).tasks).toHaveLength(3);
    expect(await runPastdueScan(db, user, { now: () => after })).toMatchObject({ pastDue: 3, suggested: 2 });
  });
});
