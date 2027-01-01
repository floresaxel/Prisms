/**
 * The security audit of 2026-12-29, import side, vs real Postgres. An import file is
 * written by whoever sends it, so nothing in one may:
 *   - take over a row of another account (V-01), or attach to one (V-02);
 *   - read another account's rows out, or say which ids they have (V-02);
 *   - blow up on one short id (V-04);
 *   - put in place what a command would have refused, or what the server works out (V-11).
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomUUID as uuidV4 } from 'node:crypto';

import { EXPORT_FORMAT, EXPORT_FORMAT_VERSION, type ExportManifest } from '@prisms/core';
import { loadRootEnv } from '@prisms/db';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { runBackupSnapshot } from '../src/jobs/backup-snapshot';
import { runImportRestore } from '../src/jobs/import-restore';
import { runImportValidate } from '../src/jobs/import-validate';
import { runJournalExport } from '../src/jobs/journal-export';
import { runLongSessionScan, type LongSessionNotification } from '../src/jobs/long-session-scan';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

const NOW_MS = Date.parse('2026-06-30T16:00:00.000Z');
const AT = new Date(NOW_MS).toISOString();
const clock = { now: () => NOW_MS };
type Row = Record<string, unknown>;
const randomUUID = (): string => uuidV4();

let seq = 0;
const cmd = (name: string, payload: unknown) => ({ id: randomUUID(), name, hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-seed`, payload, schema_version: 1 });
/** Newer than anything a command here wrote, so nothing is settled by age. */
const NEWER = 'ffffffffffff-0000-file';
const row = (id: string, more: Row): Row => ({ id, created_at: AT, updated_at: AT, deleted_at: null, hlc: NEWER, ...more });
const file = (tables: Record<string, Row[]>): ExportManifest => ({
  format: EXPORT_FORMAT,
  format_version: EXPORT_FORMAT_VERSION,
  schema_version: 1,
  exported_at: AT,
  device_id: 'elsewhere',
  hlc_high_water: NEWER,
  tables: tables as ExportManifest['tables'],
});

describe.skipIf(!adminUrl)('an import file cannot reach past its own account', () => {
  let testDb: TestDatabase | undefined;
  let sql: postgres.Sql;
  let db: PostgresJsDatabase;
  let dispatcher: Dispatcher;

  const apply = async (userId: string, commands: ReturnType<typeof cmd>[]) => {
    const res = await dispatcher.handleUpload(userId, { device_id: 'seed', commands });
    if (res.kind !== 'ok') throw new Error(res.kind);
    expect(res.results.map((r) => r.reject_reason ?? 'applied')).toEqual(commands.map(() => 'applied'));
  };
  const rowsOf = async (table: string, userId: string) => [...(await sql.unsafe(`SELECT * FROM ${table} WHERE user_id = $1 ORDER BY id`, [userId]))].map((r) => ({ ...r }));

  /** An account with a row in every table that others point at. */
  async function account() {
    const id = Object.fromEntries(['v', 'r', 'p', 'p2', 't', 't2', 'tpl', 'h', 'b', 'c', 's', 'tag', 'block', 'place', 'group', 'note'].map((k) => [k, randomUUID()])) as Record<
      'v' | 'r' | 'p' | 'p2' | 't' | 't2' | 'tpl' | 'h' | 'b' | 'c' | 's' | 'tag' | 'block' | 'place' | 'group' | 'note',
      string
    >;
    const user = randomUUID();
    await apply(user, [
      cmd('node.create', { id: id.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
      cmd('node.create', { id: id.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: id.v }),
      cmd('node.create', { id: id.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: id.r }),
      cmd('node.create', { id: id.p2, node_type: 'project', title: 'Project two', sort_order: 'a1', parent_id: id.r }),
      cmd('node.create', { id: id.t, node_type: 'task', title: 'PRIVATE TITLE', description: 'PRIVATE TEXT', sort_order: 'a0', parent_id: id.p }),
      cmd('node.create', { id: id.t2, node_type: 'task', title: 'Second', sort_order: 'a1', parent_id: id.p }),
      cmd('node.create', { id: id.tpl, node_type: 'template', title: 'Template', sort_order: 'a0' }),
      cmd('habit.create', { id: id.h, vision_id: id.v, title: 'Run', rrule: 'FREQ=DAILY', streak_mode: 'daily' }),
      cmd('board.create', { id: id.b, title: 'Board' }),
      cmd('criterion.create', { id: id.c, board_id: id.b, label: 'Impact', weight: 1 }),
      cmd('sprint.create', { id: id.s, title: 'Sprint', starts_on: '2026-06-29', ends_on: '2026-07-05' }),
      cmd('tag.create', { id: id.tag, label: 'on time?' }),
      cmd('block.create', { id: id.block, task_id: id.t, starts_at: AT, ends_at: '2026-06-30T17:00:00.000Z', note: 'PRIVATE BLOCK' }),
      cmd('tag.place', { id: id.place, block_id: id.block, tag_id: id.tag }),
      cmd('group.create', { id: id.group, diagram_id: id.v, label: 'Group' }),
      cmd('journal.write', { id: id.note, entry_date: '2026-06-30', content: 'PRIVATE NOTE' }),
    ]);
    return { user, id };
  }

  beforeAll(async () => {
    testDb = await createTestDatabase('impsec');
    sql = postgres(testDb.url, { max: 6, onnotice: () => undefined });
    db = drizzle(sql);
    dispatcher = createDispatcher(db, createRateLimiter({ limit: 100_000, windowMs: 60_000 }));
  });
  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  it.each([
    ['as they are', (id: string) => id],
    ['in capitals', (id: string) => id.toUpperCase()],
    ['in mixed case', (id: string) => id.replace(/[a-f]/, (c) => c.toUpperCase())],
  ])('V-01: ids of another account, %s, take nothing over', async (_, spell) => {
    const victim = await account();
    const TABLES = ['nodes', 'journal_entries', 'schedule_blocks', 'decision_boards', 'sync_review_items'];
    const before = Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, await rowsOf(t, victim.user)])));

    const thief = randomUUID();
    // the private columns are left out, so an update would keep them and hand them over
    const stolen = file({
      nodes: [row(spell(victim.id.t), { node_type: 'task', title: 'mine now', sort_order: 'a0' })],
      journal_entries: [row(spell(victim.id.note), { entry_date: '2026-06-30' })],
      schedule_blocks: [row(spell(victim.id.block), { block_kind: 'timeblock', starts_at: AT, ends_at: '2026-06-30T17:00:00.000Z' })],
      decision_boards: [row(spell(victim.id.b), { title: 'mine now' })],
    });
    const dry = await runImportValidate(db, thief, stolen, clock);
    expect(dry).toMatchObject({ format_ok: true, conflicts: [], warnings: [] }); // and not a word about whose they are
    const result = await runImportRestore(db, thief, stolen, clock);
    expect(result.ok).toBe(true);
    expect(result.restored).toEqual({ nodes: 0, journal_entries: 0, schedule_blocks: 0, decision_boards: 0 });
    expect(result.conflicts.map((c) => c.reason)).toEqual(Array.from({ length: 4 }, () => 'id conflict; import skipped'));

    for (const t of TABLES) expect(await rowsOf(t, victim.user), t).toEqual(before[t]);
    const got = JSON.stringify([await runBackupSnapshot(db, thief, clock), await runJournalExport(db, thief)]);
    expect(got).not.toContain('PRIVATE');
  });

  it('V-01: a file listing a row twice, or in capitals, settles on the newest', async () => {
    const user = randomUUID();
    const id = randomUUID();
    const note = (title: string, hlc: string, spelled = id) => ({ ...row(spelled, { entry_date: '2026-06-01', title }), hlc });
    const result = await runImportRestore(
      db,
      user,
      file({ journal_entries: [note('second', '000000000002-0000-a'), note('third', '000000000003-0000-a', id.toUpperCase()), note('first', '000000000001-0000-a'), note('third again', '000000000003-0000-a')] }),
      clock,
    );
    expect((await rowsOf('journal_entries', user)).map((r) => [r['id'], r['title']])).toEqual([[id, 'third']]);
    expect(result.conflicts.map((c) => c.reason)).toEqual(Array.from({ length: 2 }, () => 'listed more than once in the file; the newest was kept'));

    // the account's own row, spelled in capitals in an older file, is still seen as its own
    const older = await runImportRestore(db, user, file({ journal_entries: [note('older', '000000000001-0000-a', id.toUpperCase())] }), clock);
    expect(older.conflicts).toMatchObject([{ id, reason: expect.stringMatching(/newer local row was kept/) }]);
    expect((await runImportValidate(db, user, file({ journal_entries: [note('older', '000000000001-0000-a', id.toUpperCase())] }), clock)).conflicts).toHaveLength(1);
  });

  it('V-02: a row pointing at another account’s is left out, just like one pointing at nothing', async () => {
    const victim = await account();
    /** One row for each link that must be in place, all pointing at `to`. */
    const pointing = (to: typeof victim.id, own: { v: string; r: string; p: string; t: string; tag: string; s: string; c: string }) => ({
      nodes: [
        row(own.v, { node_type: 'vision', title: 'V', sort_order: 'a0', attributes: {} }),
        row(own.r, { node_type: 'roadmap', title: 'R', sort_order: 'a0', parent_id: own.v, attributes: {} }),
        row(own.p, { node_type: 'project', title: 'P', sort_order: 'a0', parent_id: own.r, attributes: {} }),
        row(own.t, { node_type: 'task', title: 'T', sort_order: 'a0', parent_id: own.p, attributes: {} }),
        row(randomUUID(), { node_type: 'roadmap', title: 'x', sort_order: 'a0', parent_id: to.v, attributes: {} }),
        row(randomUUID(), { node_type: 'task', title: 'x', sort_order: 'a0', parent_id: to.p.toUpperCase(), attributes: {} }),
      ],
      tags: [row(own.tag, { label: 'mine' })],
      sprints: [row(own.s, { title: 'S', starts_on: '2026-06-29', ends_on: '2026-07-05' })],
      decision_criteria: [row(randomUUID(), { board_id: to.b, label: 'x', weight: 1 })],
      habits: [row(randomUUID(), { vision_id: to.v, title: 'x', rrule: 'FREQ=DAILY', streak_mode: 'daily' })],
      edges: [row(randomUUID(), { predecessor_id: to.t, successor_id: own.t }), row(randomUUID(), { predecessor_id: own.t, successor_id: to.t2 })],
      schedule_blocks: [row(randomUUID(), { task_id: to.t, starts_at: AT, ends_at: '2026-06-30T17:00:00.000Z' })],
      time_entries: [row(randomUUID(), { task_id: to.t, started_at: '2026-06-30T01:00:00.000Z', device_id: 'd' })],
      task_steps: [row(randomUUID(), { task_id: to.t, title: 'x', sort_order: 'a0' })],
      sprint_memberships: [row(randomUUID(), { sprint_id: to.s, node_id: own.t }), row(randomUUID(), { sprint_id: own.s, node_id: to.t })],
      diagram_layouts: [row(randomUUID(), { diagram_id: to.v, node_id: own.t, x: 0, y: 0 }), row(randomUUID(), { diagram_id: own.v, node_id: to.t, x: 0, y: 0 })],
      diagram_groups: [row(randomUUID(), { diagram_id: to.v, label: 'x' })],
      habit_completions: [row(randomUUID(), { habit_id: to.h, occurrence_date: '2026-06-30', completed_at: AT })],
      tag_placements: [row(randomUUID(), { block_id: to.block, tag_id: own.tag })],
      decision_scores: [row(randomUUID(), { criterion_id: to.c, project_id: own.p, score: 5 })],
      tag_answers: [row(randomUUID(), { placement_id: to.place, value: 'yes', answered_at: AT })],
    });
    const mine = (): Record<'v' | 'r' | 'p' | 't' | 'tag' | 's' | 'c', string> => ({ v: randomUUID(), r: randomUUID(), p: randomUUID(), t: randomUUID(), tag: randomUUID(), s: randomUUID(), c: randomUUID() });
    const nowhere = Object.fromEntries(Object.keys(victim.id).map((k) => [k, randomUUID()])) as typeof victim.id;

    const [atVictim, atNothing] = [await runImportRestore(db, randomUUID(), file(pointing(victim.id, mine())), clock), await runImportRestore(db, randomUUID(), file(pointing(nowhere, mine())), clock)];
    expect(atVictim.restored).toMatchObject({ nodes: 4, tags: 1, sprints: 1 });
    const { nodes: _n, tags: _t, sprints: _s, ...rest } = atVictim.restored;
    void [_n, _t, _s];
    expect(Object.values(rest).every((n) => n === 0)).toBe(true);
    expect(atVictim.conflicts).toHaveLength(18);
    // an answer that told the two apart would say which ids are in use
    const said = (r: typeof atVictim) => ({ restored: r.restored, reasons: r.conflicts.map((c) => `${c.table} ${c.reason}`), warnings: r.warnings });
    expect(said(atVictim)).toEqual(said(atNothing));
  });

  it('V-02: a link that may outlive its target is dropped, and the row kept', async () => {
    const victim = await account();
    const user = randomUUID();
    const [task, tag, habit, vision, block, layout] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const result = await runImportRestore(
      db,
      user,
      file({
        nodes: [
          row(vision, { node_type: 'vision', title: 'V', sort_order: 'a0', attributes: {} }),
          row(task, { node_type: 'task', title: 'T', sort_order: 'a0', attributes: {}, habit_id: victim.id.h, completed_in_block_id: victim.id.block, template_id: victim.id.tpl }),
        ],
        tags: [row(tag, { label: 'x', habit_id: victim.id.h })],
        habits: [row(habit, { vision_id: vision, title: 'H', rrule: 'FREQ=DAILY', streak_mode: 'daily', quota_node_id: victim.id.p, quota_minutes: 60 })],
        schedule_blocks: [row(block, { task_id: task, starts_at: AT, ends_at: '2026-06-30T17:00:00.000Z', replaces_block_id: victim.id.block, suggestion_batch_id: randomUUID() })],
        diagram_layouts: [row(layout, { diagram_id: vision, node_id: task, x: 1, y: 1, group_id: victim.id.group })],
      }),
      clock,
    );
    expect(result.conflicts).toEqual([]);
    expect(result.warnings).toHaveLength(8);
    expect((await rowsOf('nodes', user)).find((n) => n['id'] === task)).toMatchObject({ habit_id: null, completed_in_block_id: null, template_id: null });
    expect(await rowsOf('tags', user)).toMatchObject([{ habit_id: null }]);
    expect(await rowsOf('habits', user)).toMatchObject([{ quota_node_id: null, quota_minutes: null }]);
    expect(await rowsOf('schedule_blocks', user)).toMatchObject([{ replaces_block_id: null, suggestion_batch_id: null }]);
    expect(await rowsOf('diagram_layouts', user)).toMatchObject([{ group_id: null }]);
  });

  it('V-02: links to rows further down the same file, and to rows already here, hold', async () => {
    const own = await account();
    const [task, habit] = [randomUUID(), randomUUID()];
    const result = await runImportRestore(
      db,
      own.user,
      file({
        nodes: [row(task, { node_type: 'task', title: 'T', sort_order: 'a5', parent_id: own.id.p.toUpperCase(), habit_id: habit, completed_in_block_id: own.id.block, attributes: {} })],
        habits: [row(habit, { vision_id: own.id.v, title: 'H', rrule: 'FREQ=WEEKLY', streak_mode: 'weekly' })],
      }),
      clock,
    );
    expect(result).toMatchObject({ restored: { nodes: 1, habits: 1 }, conflicts: [], warnings: [] });
    expect((await rowsOf('nodes', own.user)).find((n) => n['id'] === task)).toMatchObject({ parent_id: own.id.p, habit_id: habit, completed_in_block_id: own.id.block });
  });

  it('V-02: the database itself refuses a parent of another account', async () => {
    const victim = await account();
    const put = (userId: string) =>
      sql`INSERT INTO nodes (id, user_id, node_type, title, sort_order, parent_id, updated_at) VALUES (${randomUUID()}, ${userId}, 'task', 'x', 'a0', ${victim.id.p}, now())`;
    await expect(put(randomUUID())).rejects.toThrow(/E_HIERARCHY: parent .* not found/);
    await expect(put(victim.user)).resolves.toBeDefined();
  });

  it('V-02: the long-session scan never reads out another account’s task', async () => {
    const victim = await account();
    const user = randomUUID();
    // a row as an import could once leave it
    await sql`INSERT INTO time_entries (id, user_id, task_id, started_at, device_id, updated_at) VALUES (${randomUUID()}, ${user}, ${victim.id.t}, ${new Date(NOW_MS - 7 * 3_600_000).toISOString()}, 'd', now())`;
    const told: LongSessionNotification[] = [];
    expect((await runLongSessionScan(db, user, clock, (n) => told.push(n))).flagged).toBe(1);
    expect(JSON.stringify([told, await rowsOf('sync_review_items', user)])).not.toContain('PRIVATE');
    expect(told).toMatchObject([{ title: 'a task' }]);
  });

  it.each([[''], ['a'], ['0']])('V-04: a Personal vision with the id %j is left out, and no other text changes', async (short) => {
    const user = randomUUID();
    await sql`SELECT create_personal_vision(${user})`;
    const task = randomUUID();
    const text = 'a banana, 0 apples';
    const result = await runImportRestore(
      db,
      user,
      file({
        nodes: [
          row(short, { node_type: 'vision', title: 'Personal', sort_order: 'e0', attributes: { personal: true } }),
          row(task, { node_type: 'activity', title: text, description: text, sort_order: 'a0', attributes: { a: 'a', 0: '0' } }),
        ],
      }),
      clock,
    );
    expect(result).toMatchObject({ restored: { nodes: 1 }, conflicts: [{ table: 'nodes', id: short, reason: expect.stringMatching(/not a UUID/) }] });
    expect((await rowsOf('nodes', user)).find((n) => n['id'] === task)).toMatchObject({ title: text, description: text, attributes: { a: 'a', 0: '0' } });
  });

  it('V-04: a file nested past the limit is refused as a whole, without falling over', async () => {
    let deep: unknown = 1;
    for (let i = 0; i < 5_000; i += 1) deep = [deep];
    const nested = file({ nodes: [row(randomUUID(), { node_type: 'activity', title: 'x', sort_order: 'a0', attributes: { deep } })] });
    expect(await runImportRestore(db, randomUUID(), nested, clock)).toMatchObject({ ok: false });
    expect(await runImportValidate(db, randomUUID(), nested, clock)).toMatchObject({ format_ok: false });
  });

  it('V-11: what the server works out is not taken from a file, and is no cause for alarm', async () => {
    const user = randomUUID();
    const made = file({
      computed_aggregates: [row(randomUUID(), { subject_kind: 'user', metric: 'streak', value: { days: 9_999 }, computed_at: AT, computed_by: 'server' })],
      external_facts: [row(randomUUID(), { kind: 'weather_forecast', key: 'x/2026-06-30', payload: { precip_prob: 1 }, computed_at: AT })],
    });
    expect(await runImportRestore(db, user, made, clock)).toMatchObject({ ok: true, restored: {}, conflicts: [], warnings: [] });
    expect(await runImportValidate(db, user, made, clock)).toMatchObject({ conflicts: [], warnings: [] });
    expect([...(await rowsOf('computed_aggregates', user)), ...(await rowsOf('external_facts', user))]).toEqual([]);
  });

  it('V-11: a row a command would have refused is left out, and the rest comes in', async () => {
    const user = randomUUID();
    await sql`SELECT create_personal_vision(${user})`;
    const personal = (await rowsOf('nodes', user))[0]!['id'] as string;
    const [vision, good, second] = [randomUUID(), randomUUID(), randomUUID()];
    const rule = (id: string, title: string, spawns: string): Row =>
      row(id, { trigger: 'task_created', conditions: { fact: 'node.title', op: 'eq', value: title }, actions: [{ action: 'spawn_task', slot: 0, template: { title: spawns } }] });
    const matching = (value: string) => ({ scope: { node_types: ['task'] }, predicate: { fact: 'node.title', op: 'matches', value }, label: 'x' });
    const made = file({
      nodes: [
        row(vision, { node_type: 'vision', title: 'V', sort_order: 'a0', attributes: {} }),
        row(randomUUID(), { node_type: 'task', title: 'under a vision', sort_order: 'a0', parent_id: vision, attributes: {} }),
        row(randomUUID(), { node_type: 'project', title: 'under nothing', sort_order: 'a0', attributes: {} }),
      ],
      automation_rules: [rule(good, 'one', 'two'), rule(second, 'two', 'one'), rule(randomUUID(), 'three', 'three')],
      blocker_rules: [row(randomUUID(), matching('^Deploy')), row(randomUUID(), matching('(a+)+$')), row(randomUUID(), { ...matching('x'), scope: { kind: 'all' } })],
      habits: [
        row(randomUUID(), { vision_id: vision, title: 'daily', rrule: 'FREQ=DAILY', streak_mode: 'daily' }),
        row(randomUUID(), { vision_id: vision, title: 'by the second', rrule: 'FREQ=SECONDLY', streak_mode: 'daily' }),
      ],
      user_settings: [{ user_id: randomUUID(), day_reset_hour: 6, timezone: 'Nowhere/Land', weather_location: { lat: '1&x=1', lon: 0, label: 'x' }, updated_at: AT }],
    });
    // the Personal vision can be neither unmade nor made twice
    made.tables['nodes']!.push(row(personal, { node_type: 'vision', title: 'Renamed', sort_order: 'e0', attributes: { horizon: 'x' } }) as never);
    const dry = await runImportValidate(db, user, made, clock);
    expect(dry.warnings).toHaveLength(2); // two tables with rows that are wrong on their own
    const result = await runImportRestore(db, user, made, clock);
    expect(result.ok).toBe(true);
    expect(result.restored).toMatchObject({ nodes: 2, automation_rules: 1, blocker_rules: 1, habits: 1, user_settings: 1 });
    expect(result.conflicts.filter((c) => c.reason.startsWith('invalid row skipped'))).toHaveLength(7);
    expect(result.warnings).toHaveLength(2); // the two settings
    expect((await sql`SELECT day_reset_hour, timezone, weather_location FROM user_settings WHERE user_id = ${user}`)[0]).toMatchObject({ day_reset_hour: 6, timezone: 'America/New_York', weather_location: null });
    expect((await rowsOf('automation_rules', user)).map((r) => r['id'])).toEqual([good]);
    const visions = (await rowsOf('nodes', user)).filter((n) => (n['attributes'] as Row)['personal'] === true);
    expect(visions).toMatchObject([{ id: personal, title: 'Renamed', attributes: { horizon: 'x', personal: true } }]);

    const item = (await rowsOf('sync_review_items', user)).at(-1)!;
    expect(item).toMatchObject({ item_type: 'import_warning', status: 'open' });
  });

  it('V-11: a vision that says it is Personal is an ordinary one', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const user = randomUUID();
    // no Personal vision here: the file's first becomes it, and only that one
    const result = await runImportRestore(
      db,
      user,
      file({ nodes: [a, b].map((id, i) => row(id, { node_type: 'vision', title: `V${i}`, sort_order: `a${i}`, attributes: { personal: true, hue: 'red' } })) }),
      clock,
    );
    expect(result).toMatchObject({ restored: { nodes: 2 }, conflicts: [] });
    const marks = Object.fromEntries((await rowsOf('nodes', user)).map((n) => [n['id'], n['attributes']]));
    expect(marks).toEqual({ [a]: { personal: true, hue: 'red' }, [b]: { hue: 'red' } });
  });

  it('strips foreign/non-task ids from focus_tasks and skips future habits.starts_on', async () => {
    const [ownerA, ownerB] = [randomUUID(), randomUUID()];
    const [visionA, roadmapA, projectA, taskA, visionB, taskB, blockId, futureHabitId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await runImportRestore(db, ownerB, file({ nodes: [row(visionB, { node_type: 'vision', title: 'VB', sort_order: 'a0' }), row(taskB, { node_type: 'task', title: 'TB', sort_order: 'a1' })] }), clock);
    const result = await runImportRestore(
      db,
      ownerA,
      file({
        nodes: [
          row(visionA, { node_type: 'vision', title: 'VA', sort_order: 'a0' }),
          row(roadmapA, { node_type: 'roadmap', parent_id: visionA, title: 'RA', sort_order: 'a0' }),
          row(projectA, { node_type: 'project', parent_id: roadmapA, title: 'PA', sort_order: 'a0' }),
          row(taskA, { node_type: 'task', parent_id: projectA, title: 'TA', sort_order: 'a0' }),
        ],
        schedule_blocks: [
          row(blockId, {
            task_id: null,
            block_kind: 'timeblock',
            title: 'Focus time',
            starts_at: '2026-06-30T10:00:00.000Z',
            ends_at: '2026-06-30T11:00:00.000Z',
            anchor_type: 'none',
            status: 'committed',
            focus_tasks: [taskA.toUpperCase(), taskB, visionA],
          }),
        ],
        habits: [
          row(futureHabitId, { vision_id: visionA, title: 'Future', rrule: 'FREQ=DAILY', streak_mode: 'daily', starts_on: '2099-01-01' }),
        ],
      }),
      clock,
    );
    expect(result.ok).toBe(true);
    const block = (await rowsOf('schedule_blocks', ownerA))[0]!;
    expect(block['focus_tasks']).toEqual([taskA]);
    expect(await rowsOf('habits', ownerA)).toHaveLength(0);
    expect(result.conflicts.some((c) => c.id === futureHabitId && c.reason.includes('starts_on'))).toBe(true);
  });
});
