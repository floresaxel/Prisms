/**
 * The security audit of 2026-12-29, the rest of the server vs real Postgres: V-07 budgets
 * and what a rejection keeps, V-16 command names, V-05/V-06 rules at the door, V-20
 * settings, V-21 the purge.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomUUID as uuidV4 } from 'node:crypto';

import { MAX_RULES_PER_USER } from '@prisms/core';
import { loadRootEnv } from '@prisms/db';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { PURGE_ORDER, RETENTION_DAYS, runRetentionPurge } from '../src/jobs/retention-purge';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;
const randomUUID = (): string => uuidV4();

let seq = 0;
const cmd = (name: string, payload: unknown, device = 'seed') => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-${device}`, payload, schema_version: 1 });

describe.skipIf(!adminUrl)('security audit, server', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let db: PostgresJsDatabase;
  let dispatcher: Dispatcher;

  const send = async (userId: string, commands: ReturnType<typeof cmd>[], to = dispatcher) => {
    const res = await to.handleUpload(userId, { device_id: 'seed', commands });
    if (res.kind !== 'ok') throw new Error(JSON.stringify(res));
    return res.results;
  };
  const limited = (limit: number) => createDispatcher(db, createRateLimiter({ limit, windowMs: 60_000, now: () => 0 }));

  beforeAll(async () => {
    testDb = await createTestDatabase('secsrv');
    sql = postgres(testDb.url, { max: 6, onnotice: () => undefined });
    db = drizzle(sql);
    dispatcher = createDispatcher(db, createRateLimiter({ limit: 100_000, windowMs: 60_000 }));
  });
  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  describe('V-07 — made-up commands', () => {
    it('share one small budget, whatever they are called', async () => {
      const user = randomUUID();
      const target = limited(120);
      const batch = (n: number) => ({ device_id: 'seed', commands: Array.from({ length: n }, () => cmd(`made.up_${randomUUID().slice(0, 8)}`, {})) });
      expect((await target.handleUpload(user, batch(10))).kind).toBe('ok');
      expect(await target.handleUpload(user, batch(11))).toMatchObject({ kind: 'rate_limited', verb: '(unknown)' });
      expect((await target.handleUpload(user, batch(10))).kind).toBe('ok'); // the refusal took nothing
      expect((await target.handleUpload(user, batch(1))).kind).toBe('rate_limited');
      expect(Number((await sql`SELECT count(*) AS n FROM command_log WHERE user_id = ${user}`)[0]!['n'])).toBe(20);
      // and one full batch from a client newer than this server is answered, not refused forever
      expect((await limited(120).handleUpload(randomUUID(), batch(100))).kind).toBe('ok');
    });

    it('a batch refused for one verb takes nothing from another', async () => {
      const user = randomUUID();
      const target = limited(3);
      const upload = (...names: string[]) => target.handleUpload(user, { device_id: 'seed', commands: names.map((name) => cmd(name, { id: randomUUID() })) });
      expect((await upload('tag.delete', 'tag.delete', 'tag.delete')).kind).toBe('ok');
      expect(await upload('node.uncheck', 'node.uncheck', 'node.uncheck', 'tag.delete')).toMatchObject({ kind: 'rate_limited', verb: 'tag.delete' });
      expect((await upload('node.uncheck', 'node.uncheck', 'node.uncheck')).kind).toBe('ok');
    });

    it('all of an account’s commands have a budget together', async () => {
      const user = randomUUID();
      const target = limited(30); // so 150 in all
      const names = ['tag.delete', 'node.uncheck', 'edge.delete', 'habit.uncheck', 'sprint.delete', 'step.remove'];
      const kinds = [];
      for (const name of names) kinds.push(await target.handleUpload(user, { device_id: 'seed', commands: Array.from({ length: 30 }, () => cmd(name, { id: randomUUID() })) }));
      expect(kinds.map((k) => k.kind)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'rate_limited']);
      expect(kinds[5]).toMatchObject({ verb: '(all)' });
    });

    it('leave a note of their size in the log, not themselves', async () => {
      const user = randomUUID();
      const big = cmd('made.up', { text: 'x'.repeat(500_000) });
      const small = cmd('made.up', { text: 'x' });
      const wrong = cmd('node.rename', { id: randomUUID(), title: 'y'.repeat(20_000) });
      await send(user, [big, small, wrong]);
      const kept = Object.fromEntries((await sql`SELECT id, payload FROM command_log WHERE user_id = ${user}`).map((r) => [r['id'], r['payload']]));
      expect(kept[big.id]).toEqual({ _truncated: true, bytes: 500_011 });
      expect(kept[small.id]).toEqual({ text: 'x' });
      expect(kept[wrong.id]).toMatchObject({ _truncated: true });
    });

    it('an applied command is logged as it was read, without what else came along', async () => {
      const user = randomUUID();
      const id = randomUUID();
      const made = cmd('tag.create', { id, label: 'x', user_id: randomUUID(), hlc: 'whatever' });
      expect((await send(user, [made]))[0]).toMatchObject({ result: 'applied' });
      expect((await sql`SELECT payload FROM command_log WHERE id = ${made.id}`)[0]!['payload']).toEqual({ id, label: 'x' });
    });
  });

  it('a character that cannot be stored holds up nothing: the change goes in without it', async () => {
    const user = randomUUID();
    const [title, note, bag] = [randomUUID(), randomUUID(), randomUUID()];
    const half = '\ud83d';
    const results = await send(user, [
      cmd('node.create', { id: title, node_type: 'activity', title: `Party ${half}`, sort_order: 'a0' }),
      cmd('journal.write', { id: note, entry_date: '2026-06-10', content: 'dear\u0000 diary' }),
      cmd('node.create', { id: bag, node_type: 'activity', title: 'x', sort_order: 'a1', attributes: { ['a\u0000']: [half] } }),
      cmd('made.\u0000up', { a: half }),
      cmd('tag.create', { id: randomUUID(), label: 'after' }),
    ]);
    expect(results.map((r) => r.result)).toEqual(['applied', 'applied', 'applied', 'rejected', 'applied']);
    expect((await sql`SELECT title FROM nodes WHERE id = ${title}`)[0]!['title']).toBe('Party \ufffd');
    expect((await sql`SELECT content FROM journal_entries WHERE id = ${note}`)[0]!['content']).toBe('dear diary');
    expect((await sql`SELECT attributes FROM nodes WHERE id = ${bag}`)[0]!['attributes']).toEqual({ a: ['\ufffd'] });
  });

  it('V-16: a name every object has is an unknown command, and the batch goes on', async () => {
    const user = randomUUID();
    const names = ['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty'];
    const results = await send(user, [...names.map((name) => cmd(name, {})), cmd('tag.create', { id: randomUUID(), label: 'after' })]);
    expect(results.slice(0, -1).map((r) => r.reject_code)).toEqual(names.map(() => 'E_UNKNOWN_COMMAND'));
    expect(results.at(-1)).toMatchObject({ result: 'applied' });
  });

  it('V-05: a blocker rule is read before it is stored', async () => {
    const user = randomUUID();
    const id = randomUUID();
    const matching = (value: string) => ({ fact: 'node.title', op: 'matches', value });
    const create = (more: object, rule = randomUUID()) => cmd('blocker.create', { id: rule, scope: { node_types: ['task'] }, predicate: matching('^Deploy'), label: 'x', ...more });
    const codes = (await send(user, [create({}, id), create({ predicate: { bogus: true } }), create({ predicate: matching('(a+)+$') }), create({ predicate: matching('(?<x>a)\\k<x>') }), create({ scope: { kind: 'all' } })])).map((r) => r.reject_code);
    expect(codes).toEqual([undefined, 'E_PARSE', 'E_PATTERN_TOO_LONG', 'E_PATTERN_TOO_LONG', 'E_PARSE']);
    const updates = await send(user, [cmd('blocker.update', { id, predicate: matching('(a|a)*$') }), cmd('blocker.update', { id, scope: [] }), cmd('blocker.update', { id, label: 'renamed' })]);
    expect(updates.map((r) => r.reject_code)).toEqual(['E_PATTERN_TOO_LONG', 'E_PARSE', undefined]);
    expect((await sql`SELECT label, predicate FROM blocker_rules WHERE user_id = ${user}`)).toMatchObject([{ label: 'renamed', predicate: matching('^Deploy') }]);
  });

  it('V-06: an account has a hundred automation rules at most, and a fan-out is stopped and said', async () => {
    const user = randomUUID();
    const rule = (when: string, title: string, copies: number) =>
      cmd('rule.create', {
        id: randomUUID(),
        trigger: 'task_created',
        conditions: { fact: 'node.title', op: 'eq', value: when },
        actions: Array.from({ length: copies }, (_, slot) => ({ action: 'spawn_task', slot, template: { title } })),
      });
    const [v, r, p] = [randomUUID(), randomUUID(), randomUUID()];
    await send(user, [
      cmd('node.create', { id: v, node_type: 'vision', title: 'V', sort_order: 'a0' }),
      cmd('node.create', { id: r, node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: v }),
      cmd('node.create', { id: p, node_type: 'project', title: 'P', sort_order: 'a0', parent_id: r }),
      rule('one', 'two', 20),
      rule('two', 'three', 20),
      rule('three', 'four', 20),
      cmd('node.create', { id: randomUUID(), node_type: 'task', title: 'one', sort_order: 'a0', parent_id: p }),
    ]);
    expect(Number((await sql`SELECT count(*) AS n FROM nodes WHERE user_id = ${user} AND node_type = 'task'`)[0]!['n'])).toBe(101);
    expect((await sql`SELECT detail FROM sync_review_items WHERE user_id = ${user} AND item_type = 'sync_warning'`)[0]!['detail']).toMatchObject({ reason: 'max_spawned' });

    const more = Array.from({ length: MAX_RULES_PER_USER - 3 }, (_, i) => rule(`w${i}`, 'done', 1));
    expect((await send(user, more)).every((x) => x.result === 'applied')).toBe(true);
    expect((await send(user, [rule('one more', 'done', 1)]))[0]).toMatchObject({ reject_code: 'E_RULE_LIMIT' });
  });

  it('V-20: settings.update refuses a zone nobody knows', async () => {
    const user = randomUUID();
    const [bad, good] = await send(user, [cmd('settings.update', { timezone: 'Nowhere/Land' }), cmd('settings.update', { timezone: 'Asia/Tokyo' })]);
    expect(bad).toMatchObject({ reject_code: 'E_INVALID_TIMEZONE' });
    expect(good).toMatchObject({ result: 'applied' });
  });

  it('V-20: an older setting from another device loses quietly, with a note of what it was', async () => {
    const user = randomUUID();
    const older = cmd('settings.update', { day_reset_hour: 3 }, 'phone');
    const newer = cmd('settings.update', { day_reset_hour: 6 }, 'laptop');
    expect((await send(user, [newer]))[0]).toMatchObject({ result: 'applied' });
    expect((await send(user, [older]))[0]).toMatchObject({ result: 'applied' }); // it threw here: user_settings has no id column
    expect((await sql`SELECT day_reset_hour FROM user_settings WHERE user_id = ${user}`)[0]).toMatchObject({ day_reset_hour: 6 });
    expect((await sql`SELECT detail FROM sync_review_items WHERE user_id = ${user} AND item_type = 'hlc_conflict'`)[0]!['detail']).toMatchObject({ field: 'day_reset_hour', winning_value: 6, losing_value: 3 });
  });

  it('V-21: the purge takes old deleted rows of every table, waits for what still points at one, and finishes', async () => {
    const NOW = Date.parse('2026-06-30T16:00:00.000Z');
    const old = new Date(NOW - (RETENTION_DAYS + 5) * 86_400_000).toISOString();
    const user = randomUUID();
    const id = Object.fromEntries(['v', 'task', 'quota', 'h', 'hq', 'b', 'c', 's', 'tag', 'block'].map((k) => [k, randomUUID()])) as Record<string, string>;
    const put = (table: string, row: Record<string, unknown>) => sql`INSERT INTO ${sql(table)} ${sql({ id: randomUUID(), user_id: user, updated_at: old, deleted_at: old, ...row } as unknown as Record<string, never>)}`;
    const at = '2026-01-01T10:00:00Z';
    const later = '2026-01-01T11:00:00Z';
    await put('nodes', { id: id.v, node_type: 'vision', title: 'v', sort_order: 'a0' });
    await put('nodes', { id: id.task, node_type: 'task', title: 't', sort_order: 'a0' });
    await put('nodes', { id: id.quota, node_type: 'vision', title: 'counted by a live habit', sort_order: 'a0' });
    await put('habits', { id: id.h, vision_id: id.v, title: 'h', rrule: 'FREQ=DAILY', streak_mode: 'daily' });
    await put('habits', { id: id.hq, vision_id: id.quota, quota_node_id: id.quota, quota_minutes: 5, title: 'live', rrule: 'FREQ=DAILY', streak_mode: 'daily', deleted_at: null });
    await put('decision_boards', { id: id.b, title: 'b' });
    await put('decision_criteria', { id: id.c, board_id: id.b, label: 'c', weight: 1 });
    await put('sprints', { id: id.s, title: 's', starts_on: '2026-01-01', ends_on: '2026-01-07' });
    await put('tags', { id: id.tag, label: 't' });
    await put('schedule_blocks', { id: id.block, task_id: id.task, starts_at: at, ends_at: later });
    const placement = randomUUID();
    await put('tag_placements', { id: placement, block_id: id.block, tag_id: id.tag });
    await put('tag_answers', { placement_id: placement, value: 'yes', answered_at: at });
    await put('habit_completions', { habit_id: id.h, occurrence_date: '2026-01-01', completed_at: at });
    await put('decision_scores', { criterion_id: id.c, project_id: id.task, score: 1 });
    await put('sprint_memberships', { sprint_id: id.s, node_id: id.task });
    await put('diagram_layouts', { diagram_id: id.v, node_id: id.task, x: 0, y: 0 });
    await put('diagram_groups', { diagram_id: id.v, label: 'g' });
    await put('task_steps', { task_id: id.task, title: 's', sort_order: 'a0' }); // this one ended the run
    await put('time_entries', { task_id: id.task, started_at: at, ended_at: later, device_id: 'd' });
    await put('edges', { predecessor_id: id.task, successor_id: id.v });
    await put('sync_review_items', { item_type: 'sync_warning', severity: 'info', title: 'x' });
    await put('journal_entries', { entry_date: '2026-01-01', month_key: '2026-01', content: 'x' });
    await put('period_notes', { period: 'month', starts_on: '2026-01-01', content: 'x' });
    await put('breaks', { started_at: at, ended_at: later, planned_minutes: 10 });
    await put('timezone_changes', { changed_at: at, from_timezone: 'UTC', to_timezone: 'UTC', cause: 'manual' });
    await put('agenda_plans', { letter: 'B', name: 'x', dates: JSON.stringify(['2026-01-01']), sort_order: 'a0' });
    await put('push_subscriptions', { device_id: 'd', kind: 'expo', endpoint: 'ExponentPushToken[x]' });
    await put('schedule_suggestion_batches', { source: 'past_due', horizon_start: at, horizon_end: later, computed_at: at });
    await put('automation_rules', { trigger: 'task_created', conditions: JSON.stringify({ all: [] }), actions: JSON.stringify([]) });
    await put('blocker_rules', { scope: JSON.stringify({}), predicate: JSON.stringify({ all: [] }), label: 'x' });
    await put('external_facts', { kind: 'k', key: 'k', payload: JSON.stringify({}), computed_at: at });
    await put('computed_aggregates', { subject_kind: 'user', metric: 'm', value: JSON.stringify({}), computed_at: at, computed_by: 'server' });
    await sql`INSERT INTO command_log (id, user_id, name, payload, device_id, hlc, result, applied_at) VALUES (${randomUUID()}, ${user}, 'x', '{}'::jsonb, 'd', '000000000001-0000-x', 'applied', ${old})`;

    const { deleted } = await runRetentionPurge(db, { now: () => NOW });
    for (const table of [...PURGE_ORDER, 'command_log']) expect(deleted[table], table).toBeGreaterThanOrEqual(1);
    const left: string[] = [];
    for (const table of PURGE_ORDER) for (const row of await sql`SELECT id FROM ${sql(table)} WHERE user_id = ${user}`) left.push(`${table} ${row['id']}`);
    expect(left.sort()).toEqual([`habits ${id.hq}`, `nodes ${id.quota}`].sort()); // the live habit, and what it counts
  });
});
