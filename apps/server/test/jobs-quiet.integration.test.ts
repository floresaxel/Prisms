/**
 * The scheduled jobs when there is little or nothing to do, which is nearly always: they
 * write only what changed (every rewritten row is synced to every device), read only what
 * a decision needs, and share what several accounts ask for. Plus the queue around them.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomUUID } from 'node:crypto';

import { spawnedTaskId } from '@prisms/core';
import { loadRootEnv } from '@prisms/db';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { runAggregatesRecompute } from '../src/jobs/aggregates-recompute';
import { runEach, startJobs } from '../src/jobs/boss';
import { runPastdueScan } from '../src/jobs/pastdue-scan';
import { runWeatherPoll, type DailyForecast } from '../src/jobs/weather-poll';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

/** Noon (New York) on 2026-06-13. */
const NOW_MS = Date.parse('2026-06-13T16:00:00.000Z');
const clockAt = (ms: number) => ({ now: () => ms });

let hlc = 0;
const cmd = (name: string, payload: unknown) => ({
  id: randomUUID(),
  name,
  hlc: `${(++hlc).toString(16).padStart(12, '0')}-0000-seed`,
  payload,
  schema_version: 1,
});

describe('runEach', () => {
  it('does every job before one failure fails the batch, and passes on the first', async () => {
    const done: number[] = [];
    const run = async (n: number) => {
      done.push(n);
      if (n % 2 === 0) throw new Error(`job ${n}`);
    };
    await expect(runEach([1, 2, 3, 4], run)).rejects.toThrow('job 2');
    expect(done).toEqual([1, 2, 3, 4]);
    await expect(runEach([1, 3], run)).resolves.toBeUndefined();
    // even a failure that says nothing
    await expect(
      runEach([1], async () => {
        throw undefined;
      }),
    ).rejects.toBeUndefined();
  });
});

describe.skipIf(!adminUrl)('jobs with little to do', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let db: PostgresJsDatabase;
  let dispatcher: Dispatcher;
  const queries: string[] = [];

  const apply = async (user: string, commands: ReturnType<typeof cmd>[]) => {
    const res = await dispatcher.handleUpload(user, { device_id: 'seed', commands });
    if (res.kind !== 'ok') throw new Error(res.kind);
    expect(res.results.map((r) => r.reject_reason ?? r.result)).toEqual(commands.map(() => 'applied'));
  };
  const project = async (user: string) => {
    const ids = { vision: randomUUID(), roadmap: randomUUID(), project: randomUUID() };
    await apply(user, [
      cmd('node.create', { id: ids.vision, node_type: 'vision', title: 'V', sort_order: 'a0' }),
      cmd('node.create', { id: ids.roadmap, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: ids.vision }),
      cmd('node.create', { id: ids.project, node_type: 'project', title: 'P', sort_order: 'a0', parent_id: ids.roadmap }),
    ]);
    return ids;
  };
  const task = (parent: string, extra: Record<string, unknown> = {}, id: string = randomUUID()) =>
    cmd('node.create', { id, node_type: 'task', title: 'T', sort_order: 'a0', parent_id: parent, ...extra });

  beforeAll(async () => {
    testDb = await createTestDatabase('quiet');
    sql = postgres(testDb.url, { max: 6, onnotice: () => undefined });
    db = drizzle(sql, { logger: { logQuery: (query) => void queries.push(query) } });
    dispatcher = createDispatcher(db, createRateLimiter({ limit: 100_000, windowMs: 60_000 }));
  });
  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  it('aggregates.recompute writes a value once, then only when it changes or is not the server’s', async () => {
    const user = randomUUID();
    const p = await project(user);
    const habit = randomUUID();
    const [done, open] = [randomUUID(), randomUUID()];
    const [tag, block, placement] = [randomUUID(), randomUUID(), randomUUID()];
    await apply(user, [
      task(p.project, {}, done),
      task(p.project, {}, open),
      cmd('node.check_off', { id: done, completed_at: '2026-06-13T10:00:00.000Z' }),
      cmd('habit.create', { id: habit, vision_id: p.vision, title: 'Run', rrule: 'FREQ=DAILY', streak_mode: 'daily' }),
      cmd('block.create', { id: block, task_id: open, starts_at: '2026-06-13T10:00:00Z', ends_at: '2026-06-13T11:00:00Z' }),
      cmd('tag.create', { id: tag, label: 'on time?', habit_id: habit }),
      cmd('tag.place', { id: placement, block_id: block, tag_id: tag }),
    ]);
    const rows = async () =>
      new Map((await sql`SELECT metric, value, computed_by, updated_at FROM computed_aggregates WHERE user_id = ${user}`).map((r) => [r['metric'] as string, r]));
    const at = (r: postgres.Row | undefined) => new Date(r!['updated_at'] as string).getTime();
    const run = (ms: number) => runAggregatesRecompute(db, user, clockAt(ms));

    // the counts are what was computed, whether or not it had to be written
    expect(await run(NOW_MS)).toEqual({ habits: 1, projects: 1, aggregates: 4 });
    const first = await rows();
    expect([...first.keys()].sort()).toEqual(['practice_hours', 'progress', 'streak', 'tag_confirmation']);
    expect(first.get('tag_confirmation')!['value']).toEqual({ yes: 0, no: 0, pending: 1 });
    expect([...first.values()].every((r) => r['computed_by'] === 'server' && at(r) === NOW_MS)).toBe(true);

    // an hour later nothing moved, so nothing is touched
    const hour = 3_600_000;
    expect(await run(NOW_MS + hour)).toEqual({ habits: 1, projects: 1, aggregates: 4 });
    expect(await rows()).toEqual(first);

    // one answer changes one row
    await apply(user, [cmd('tag.answer', { id: randomUUID(), placement_id: placement, value: 'yes', answered_at: '2026-06-13T11:00:00.000Z' })]);
    await run(NOW_MS + 2 * hour);
    const third = await rows();
    expect(third.get('tag_confirmation')).toMatchObject({ value: { yes: 1, no: 0, pending: 0 } });
    expect([...third].filter(([, r]) => at(r) !== NOW_MS).map(([metric]) => metric)).toEqual(['tag_confirmation']);

    // the right value, but a client's: the server puts its name to it
    await sql`UPDATE computed_aggregates SET computed_by = 'client' WHERE user_id = ${user} AND metric = 'progress'`;
    await run(NOW_MS + 3 * hour);
    const fourth = await rows();
    expect(fourth.get('progress')).toMatchObject({ computed_by: 'server', value: first.get('progress')!['value'] });
    expect(at(fourth.get('progress'))).toBe(NOW_MS + 3 * hour);
  });

  it('pastdue.scan: a task it can do nothing for is counted, and nothing else is read', async () => {
    const user = randomUUID();
    const p = await project(user);
    await apply(user, [task(p.project, { due_date: '2026-06-10' })]); // no estimate: no block can be sized
    queries.length = 0;
    expect(await runPastdueScan(db, user, clockAt(NOW_MS))).toEqual({ pastDue: 1, suggested: 0, notifications: [] });
    expect(queries.some((q) => q.includes('from "edges"'))).toBe(false);
    expect(queries).toHaveLength(3); // settings, overdue tasks, their blocks

    const nobody = randomUUID();
    queries.length = 0;
    expect(await runPastdueScan(db, nobody, clockAt(NOW_MS))).toEqual({ pastDue: 0, suggested: 0, notifications: [] });
    expect(queries).toHaveLength(2);
  });

  it('pastdue.scan: each task is placed on its own, around busy time and after what it waits on', async () => {
    const user = randomUUID();
    const p = await project(user);
    const [short, long, waiting, before, planned, done] = Array.from({ length: 6 }, () => randomUUID()) as [string, string, string, string, string, string];
    const due = '2026-06-10';
    await apply(user, [
      cmd('settings.update', { timezone: 'UTC' }),
      task(p.project, { due_date: due, estimate_minutes: 30 }, short),
      task(p.project, { due_date: due, estimate_minutes: 90 }, long),
      task(p.project, { due_date: due, estimate_minutes: 60 }, waiting),
      task(p.project, { estimate_minutes: 60 }, before),
      task(p.project, { due_date: due, estimate_minutes: 60 }, planned),
      task(p.project, { due_date: due, estimate_minutes: 60 }, done),
      cmd('node.check_off', { id: done, completed_at: '2026-06-11T10:00:00.000Z' }),
      // waits until two days after a block that lies in the past
      cmd('edge.create', { id: randomUUID(), predecessor_id: before, successor_id: waiting, edge_type: 'FS', lag_minutes: 2 * 24 * 60 }),
      cmd('block.create', { id: randomUUID(), task_id: before, starts_at: '2026-06-12T09:00:00Z', ends_at: '2026-06-12T10:00:00Z' }),
      // already planned again: nothing to suggest
      cmd('block.create', { id: randomUUID(), task_id: planned, starts_at: '2026-06-15T09:00:00Z', ends_at: '2026-06-15T10:00:00Z' }),
      cmd('block.create', { id: randomUUID(), block_kind: 'timeblock', title: 'Busy', blocks_others: true, starts_at: '2026-06-13T16:30:00Z', ends_at: '2026-06-13T18:00:00Z' }),
    ]);
    const result = await runPastdueScan(db, user, clockAt(NOW_MS));
    expect({ ...result, notifications: result.notifications.map((n) => n.taskId).sort() }).toEqual({ pastDue: 3, suggested: 3, notifications: [short, long, waiting].sort() });
    const slots = await sql`SELECT task_id, starts_at, ends_at FROM schedule_blocks WHERE user_id = ${user} AND status = 'suggested'`;
    const slotOf = (id: string) => {
      const s = slots.find((r) => r['task_id'] === id)!;
      return [s['starts_at'], s['ends_at']].map((v) => new Date(v as string).toISOString());
    };
    expect(slotOf(short)).toEqual(['2026-06-13T16:00:00.000Z', '2026-06-13T16:30:00.000Z']);
    expect(slotOf(long)).toEqual(['2026-06-13T18:00:00.000Z', '2026-06-13T19:30:00.000Z']);
    expect(slotOf(waiting)).toEqual(['2026-06-14T10:00:00.000Z', '2026-06-14T11:00:00.000Z']);
  });

  it('weather.poll asks once for a place several users share, and a failure counts for each of them', async () => {
    const [a, b, c, d] = Array.from({ length: 4 }, () => randomUUID()) as [string, string, string, string];
    const place = (lat: number, label: string) => cmd('settings.update', { weather_location: { lat, lon: -80, label } });
    await apply(a, [place(10, 'Here')]);
    await apply(b, [place(10, 'Same, other name')]);
    await apply(c, [place(20, 'Down')]);
    await apply(d, [place(20, 'Down')]);
    const day = (date: string, high_c: number): DailyForecast => ({ date, high_c, low_c: 1, precip_prob: 0.5, wind_kph: 3 });
    const asked: number[] = [];
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const poll = () =>
      runWeatherPoll(db, clockAt(NOW_MS), async (lat) => {
        asked.push(lat);
        if (lat === 20) throw new Error('unreachable');
        return [day('2026-06-13', 20), day('2026-06-14', 21), day('2026-06-14', 22)]; // a day twice: the last one stands
      });
    expect(await poll()).toEqual({ users: 4, facts: 6, failed: 2 });
    expect(asked.sort()).toEqual([10, 20]);
    expect(await poll()).toEqual({ users: 4, facts: 6, failed: 2 }); // asked again on the next run, and written in place
    quiet.mockRestore();
    const facts = await sql`SELECT user_id, key, payload FROM external_facts WHERE user_id IN (${a}, ${b}) ORDER BY key`;
    expect(facts.map((f) => [f['key'], (f['payload'] as DailyForecast).high_c])).toEqual([
      ['here/2026-06-13', 20],
      ['here/2026-06-14', 22],
      ['same-other-name/2026-06-13', 20],
      ['same-other-name/2026-06-14', 22],
    ]);
  });

  it('a queued backstop wakes its worker instead of waiting for the next look at the queue', async () => {
    const user = randomUUID();
    const p = await project(user);
    const rule = randomUUID();
    const tasks = [randomUUID(), randomUUID(), randomUUID()];
    await apply(user, [
      ...tasks.map((id) => task(p.project, {}, id)),
      cmd('rule.create', { id: rule, trigger: 'task_completed', conditions: { all: [] }, actions: [{ action: 'spawn_task', slot: 0, template: { title: 'next', parent: 'same_as_trigger' } }] }),
    ]);
    // completed where no automation ran, so the backstop has something to fill
    await sql`UPDATE nodes SET completed_at = '2026-06-13T14:00:00Z' WHERE id = ANY(${tasks}::uuid[])`;
    const jobs = await startJobs(testDb!.url, { clock: clockAt(NOW_MS), pushAdapters: {}, fetchForecast: async () => [] });
    try {
      await new Promise((resolve) => setTimeout(resolve, 1_500)); // the workers have had their first look and are waiting
      const sent = Date.now();
      for (const nodeId of tasks) jobs.enqueueBackstop({ userId: user, trigger: 'task_completed', nodeId });
      const spawned = tasks.map((id) => spawnedTaskId(rule, id, 0));
      await vi.waitFor(async () => expect(await sql`SELECT 1 FROM nodes WHERE id = ANY(${spawned}::uuid[])`).toHaveLength(3), { timeout: 8_000, interval: 50 });
      expect(Date.now() - sent).toBeLessThan(8_000);
    } finally {
      await jobs.stop();
    }
  });
});
