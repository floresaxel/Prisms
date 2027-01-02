/**
 * M13 DoD — portable export/import (§13.1, R20) vs real Postgres:
 *   - export includes facts/settings/command-history, excludes secrets;
 *   - dry-run reports conflicts and writes NO data rows;
 *   - restore-after-loss brings the rows back as data (FK order intact), stamped
 *     source_kind='import', WITHOUT replaying commands;
 *   - a newer local row is kept over an older imported one (LWW → deterministic);
 *   - a re-import is idempotent (no duplicate rows);
 *   - a cross-account import cannot steal another user's globally-keyed rows;
 *   - an unsupported version / malformed manifest yields an import_warning.
 *
 * Gated on PRISMS_DB_TEST_URL.
 */
import { randomUUID } from 'node:crypto';

import { exportManifestSchema } from '@prisms/core';
import { loadRootEnv } from '@prisms/db';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDispatcher, type Dispatcher } from '../src/dispatcher';
import { runBackupSnapshot } from '../src/jobs/backup-snapshot';
import { runImportRestore } from '../src/jobs/import-restore';
import { runImportValidate } from '../src/jobs/import-validate';
import { createRateLimiter } from '../src/rate-limit';
import { createTestDatabase, type TestDatabase } from './support/test-db';

loadRootEnv();
const adminUrl = process.env.PRISMS_DB_TEST_URL;

const NOW_MS = Date.parse('2026-06-30T16:00:00.000Z');
const clock = { now: () => NOW_MS };

let seq = 0;
const cmd = (name: string, payload: unknown, id = randomUUID()) => ({
  id,
  name,
  hlc: `${(++seq).toString(16).padStart(12, '0')}-0000-seed`,
  payload,
  schema_version: 1, // R6: clients emit the §7.11 version (absent = below-floor)
});

/** Child-before-parent order so a raw wipe never trips a foreign key. */
const WIPE_ORDER = [
  'tag_answers', 'decision_scores', 'tag_placements', 'habit_completions', 'task_steps',
  'edges', 'schedule_blocks', 'time_entries', 'sprint_memberships', 'diagram_layouts', 'diagram_groups', 'decision_criteria',
  'habits',
  'nodes', 'tags', 'decision_boards', 'sprints', 'automation_rules', 'blocker_rules', 'external_facts', 'computed_aggregates', 'schedule_suggestion_batches', 'sync_review_items',
  'breaks', 'timezone_changes', 'agenda_plans', 'period_notes',
  'command_log', 'user_settings',
];

describe.skipIf(!adminUrl)('M13 portability — export / import round-trip', () => {
  let testDb: TestDatabase | undefined;
  let url: string;
  let sql: postgres.Sql;
  let db: PostgresJsDatabase;
  let dispatcher: Dispatcher;

  const apply = async (userId: string, commands: ReturnType<typeof cmd>[]) => {
    const res = await dispatcher.handleUpload(userId, { device_id: 'seed', commands });
    if (res.kind !== 'ok') throw new Error(`dispatch failed: ${res.kind}`);
    return res.results;
  };

  /** A justified vision→roadmap→project→task chain + a habit + a decision board + settings. */
  async function seedUser() {
    const user = randomUUID();
    const ids = { user, v: randomUUID(), r: randomUUID(), p: randomUUID(), t: randomUUID(), h: randomUUID(), b: randomUUID() };
    await apply(user, [
      cmd('node.create', { id: ids.v, node_type: 'vision', title: 'Vision', sort_order: 'a0' }),
      cmd('node.create', { id: ids.r, node_type: 'roadmap', title: 'Roadmap', sort_order: 'a0', parent_id: ids.v }),
      cmd('node.create', { id: ids.p, node_type: 'project', title: 'Project', sort_order: 'a0', parent_id: ids.r }),
      cmd('node.create', { id: ids.t, node_type: 'task', title: 'Task One', sort_order: 'a0', parent_id: ids.p, estimate_minutes: 60 }),
      cmd('habit.create', { id: ids.h, vision_id: ids.v, title: 'Morning Run', rrule: 'FREQ=DAILY', streak_mode: 'daily' }),
      cmd('board.create', { id: ids.b, title: 'Priorities' }),
      cmd('settings.update', { day_reset_hour: 5, timezone: 'America/Chicago' }),
    ]);
    return ids;
  }

  async function wipe(userId: string) {
    for (const t of WIPE_ORDER) await sql.unsafe(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
  }
  const nodeCount = async (userId: string) =>
    Number((await sql`SELECT count(*)::int AS n FROM nodes WHERE user_id = ${userId} AND deleted_at IS NULL`)[0]!['n']);

  beforeAll(async () => {
    testDb = await createTestDatabase('m13');
    url = testDb.url;
    sql = postgres(url, { max: 6, onnotice: () => undefined });
    db = drizzle(sql);
    dispatcher = createDispatcher(db, createRateLimiter({ limit: 100_000, windowMs: 60_000 }));
  });

  afterAll(async () => {
    await sql?.end();
    await testDb?.drop();
  });

  it('export is a valid manifest with facts + settings + command history, and no secrets', async () => {
    const ids = await seedUser();
    const manifest = await runBackupSnapshot(db, ids.user, clock);
    expect(exportManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.tables['nodes']).toHaveLength(4);
    expect(manifest.tables['habits']).toHaveLength(1);
    expect(manifest.tables['decision_boards']).toHaveLength(1);
    expect(manifest.tables['user_settings']).toHaveLength(1);
    expect((manifest.command_history ?? []).length).toBeGreaterThan(0);
    // secrets are never exported (auth/push tables are not in the registry)
    for (const secret of ['user', 'session', 'account', 'verification', 'two_factor', 'mcp_tokens', 'push_subscriptions']) {
      expect(manifest.tables[secret]).toBeUndefined();
    }
  });

  it('dry-run reports row counts + conflicts and writes NO data rows', async () => {
    const ids = await seedUser();
    const manifest = await runBackupSnapshot(db, ids.user, clock);
    await wipe(ids.user);
    expect(await nodeCount(ids.user)).toBe(0);

    const report = await runImportValidate(db, ids.user, manifest, clock);
    expect(report.format_ok).toBe(true);
    expect(report.row_counts['nodes']).toBe(4);
    expect(report.conflicts).toHaveLength(0); // wiped → no id collisions
    // the dry-run wrote no data rows (only informational review items, and none here)
    expect(await nodeCount(ids.user)).toBe(0);
  });

  it('restore-after-loss brings rows back as data (FK order), stamped import, no replay', async () => {
    const ids = await seedUser();
    const manifest = await runBackupSnapshot(db, ids.user, clock);
    const cmdCountBefore = Number((await sql`SELECT count(*)::int AS n FROM command_log WHERE user_id = ${ids.user}`)[0]!['n']);
    await wipe(ids.user);
    expect(await nodeCount(ids.user)).toBe(0);

    const result = await runImportRestore(db, ids.user, manifest, clock);
    expect(result.ok).toBe(true);
    expect(result.restored['nodes']).toBe(4);

    // rows are back, FK chain intact (task's parent restored) and import-stamped
    expect(await nodeCount(ids.user)).toBe(4);
    const task = (await sql`SELECT parent_id, source_kind FROM nodes WHERE id = ${ids.t}`)[0]!;
    expect(task['parent_id']).toBe(ids.p);
    expect(task['source_kind']).toBe('import');
    // habit + board came back too
    expect(Number((await sql`SELECT count(*)::int AS n FROM habits WHERE user_id = ${ids.user} AND deleted_at IS NULL`)[0]!['n'])).toBe(1);
    // command history restored as data (non-replayable): same count, NOT re-dispatched
    const cmdCountAfter = Number((await sql`SELECT count(*)::int AS n FROM command_log WHERE user_id = ${ids.user}`)[0]!['n']);
    expect(cmdCountAfter).toBe(cmdCountBefore);

    // re-import is idempotent (equal hlc → kept; no duplicates)
    const again = await runImportRestore(db, ids.user, manifest, clock);
    expect(again.conflicts.length).toBeGreaterThan(0);
    expect(await nodeCount(ids.user)).toBe(4);
  });

  it('task IDs come back as they were, and a number taken meanwhile never stops an import', async () => {
    const ids = await seedUser(); // its one task is #1
    const [template, made] = [randomUUID(), randomUUID()];
    await apply(ids.user, [
      cmd('node.create', { id: template, node_type: 'template', title: 'Weekly', sort_order: 'a0' }),
      cmd('node.create', { id: made, node_type: 'task', title: 'Weekly', sort_order: 'a1', parent_id: ids.p, template_id: template }),
    ]);
    const manifest = await runBackupSnapshot(db, ids.user, clock);
    // the task is listed before its template: the template still has to land first
    manifest.tables['nodes'] = [...manifest.tables['nodes']!].sort((a, b) => Number(a['node_type'] === 'template') - Number(b['node_type'] === 'template'));
    const refs = async () =>
      Object.fromEntries((await sql<{ id: string; ref_number: number | null; template_number: number | null }[]>`SELECT id, ref_number, template_number FROM nodes WHERE user_id = ${ids.user}`).map((r) => [r.id, [r.ref_number, r.template_number]]));
    const before = await refs();
    expect(before[made]).toEqual([2, 1]);
    await wipe(ids.user);
    expect((await runImportRestore(db, ids.user, manifest, clock)).ok).toBe(true);
    expect(await refs()).toEqual(before);

    // brought into an account that already has a T1 and a #1: both are numbered anew, together
    await wipe(ids.user);
    await sql`DELETE FROM ref_counters WHERE user_id = ${ids.user}`;
    const other = randomUUID();
    await apply(ids.user, [
      cmd('node.create', { id: other, node_type: 'template', title: 'Mine', sort_order: 'a0' }),
      cmd('node.create', { id: randomUUID(), node_type: 'activity', title: 'Mine', sort_order: 'a0' }),
      cmd('node.create', { id: randomUUID(), node_type: 'activity', title: 'Mine too', sort_order: 'a0' }),
    ]);
    expect((await runImportRestore(db, ids.user, manifest, clock)).ok).toBe(true);
    const after = await refs();
    expect(after[template]).toEqual([2, null]);
    expect(after[made]![1]).toBe(2); // its template's new number, not the old one
    expect(new Set([after[ids.t]![0], after[made]![0]])).toEqual(new Set([3, 4]));

    // the same rows again, newer: they overwrite the rows here but not the numbers, which would clash
    const newer = { ...manifest, tables: { ...manifest.tables, nodes: manifest.tables['nodes']!.map((r) => ({ ...r, hlc: 'ffffffffffff-0000-later' })) } };
    expect((await runImportRestore(db, ids.user, newer, clock)).ok).toBe(true);
    expect(await refs()).toEqual(after);
  });

  it('checklists, breaks, timezone changes and saved plans come back as they were, here and in another account', async () => {
    const ids = await seedUser();
    const [open, ticked, removed, moved, plan, block, weekNote] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const results = await apply(ids.user, [
      cmd('step.add', { id: open, task_id: ids.t, title: 'Sand it', sort_order: 'a0' }),
      cmd('step.add', { id: ticked, task_id: ids.t, title: 'Prime it', sort_order: 'a1' }),
      cmd('step.toggle', { id: ticked, done: true }),
      cmd('step.add', { id: removed, task_id: ids.t, title: 'Not this', sort_order: 'a2' }),
      cmd('step.remove', { id: removed }),
      cmd('timezone.change', { id: moved, changed_at: '2026-06-20T10:00:00.000Z', from_timezone: 'America/Chicago', to_timezone: 'Europe/Lisbon', cause: 'device' }),
      cmd('period_note.write', { id: weekNote, period: 'week', starts_on: '2026-06-29', content: 'Shipped it.' }),
      cmd('period_note.update', { id: weekNote, title: 'Launch week', tags: ['work'], locked: true }),
      cmd('period_note.write', { id: randomUUID(), period: 'quarter', starts_on: '2026-04-01', content: 'Slow start.' }),
      cmd('plan.create', {
        id: plan, letter: 'B', name: 'Rainy week', dates: ['2026-06-29', '2026-06-30'], active_on: ['2026-06-30'], sort_order: 'a0',
        slots: [
          { task_id: ids.t, block_id: block, starts_at: '2026-06-29T14:00:00.000Z', minutes: 45, put_at: '2026-06-29T15:00:00.000Z' },
          { task_id: ids.t, block_id: null, starts_at: '2026-06-30T14:00:00.000Z', minutes: 30, put_at: null },
        ],
      }),
    ]);
    expect(results.map((r) => r.result)).toEqual(results.map(() => 'applied'));
    // breaks are blocks on the calendar now; an account that took some before that still has these rows
    await sql`INSERT INTO breaks (id, user_id, started_at, ended_at, planned_minutes, updated_at, hlc)
      VALUES (${randomUUID()}, ${ids.user}, '2026-05-02T10:26:00Z', '2026-05-02T10:40:00Z', 10, '2026-05-02T10:40:00Z', '000000000001-0000-seed')`;

    const TABLES = ['task_steps', 'breaks', 'timezone_changes', 'agenda_plans', 'period_notes'];
    // everything but what an import sets itself: whose row it is, and where it came from
    const SET_BY_IMPORT = ['user_id', 'source_kind', 'source_id', 'source_detail'];
    const saved = async (userId: string) => {
      const out: Record<string, unknown[]> = {};
      for (const t of TABLES) out[t] = (await sql.unsafe(`SELECT * FROM ${t} WHERE user_id = $1 ORDER BY id`, [userId])).map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => !SET_BY_IMPORT.includes(k))));
      return out;
    };
    const before = await saved(ids.user);
    expect(TABLES.map((t) => before[t]!.length)).toEqual([3, 1, 1, 1, 2]);
    const manifest = JSON.parse(JSON.stringify(await runBackupSnapshot(db, ids.user, clock))) as unknown; // as the file holds it

    for (const user of [ids.user, randomUUID()]) {
      await wipe(ids.user);
      const report = await runImportValidate(db, user, manifest, clock);
      expect(report).toMatchObject({ row_counts: { task_steps: 3, breaks: 1, timezone_changes: 1, agenda_plans: 1, period_notes: 2 }, conflicts: [], warnings: [] });
      const result = await runImportRestore(db, user, manifest, clock);
      expect(result).toMatchObject({ ok: true, restored: { task_steps: 3, breaks: 1, timezone_changes: 1, agenda_plans: 1, period_notes: 2 }, conflicts: [], warnings: [] });
      expect(await saved(user)).toEqual(before);
      expect((await sql`SELECT source_kind FROM task_steps WHERE id = ${open}`)[0]!['source_kind']).toBe('import');

      // an account restored before these tables were: the same file brings in what it still lacks
      for (const t of TABLES) await sql.unsafe(`DELETE FROM ${t} WHERE user_id = $1`, [user]);
      await runImportRestore(db, user, manifest, clock);
      expect(await saved(user)).toEqual(before);

      // the same file again changes nothing, and a step ticked since then stays ticked
      await apply(user, [cmd('step.toggle', { id: open, done: true })]);
      const again = await runImportRestore(db, user, manifest, clock);
      expect(again.restored).toMatchObject({ task_steps: 0, breaks: 0, timezone_changes: 0, agenda_plans: 0, period_notes: 0 });
      expect((await sql`SELECT done FROM task_steps WHERE id = ${open}`)[0]!['done']).toBe(true);
      await wipe(user);
    }
  });

  it('a newer local row is kept over an older imported one (LWW, deterministic)', async () => {
    const ids = await seedUser();
    const manifest = await runBackupSnapshot(db, ids.user, clock);
    // a newer local edit (higher hlc than the export)
    await apply(ids.user, [cmd('node.rename', { id: ids.t, title: 'Renamed Locally' })]);

    const result = await runImportRestore(db, ids.user, manifest, clock);
    expect(result.conflicts.some((c) => c.id === ids.t && /newer local/.test(c.reason))).toBe(true);
    const title = (await sql`SELECT title FROM nodes WHERE id = ${ids.t}`)[0]!['title'];
    expect(title).toBe('Renamed Locally'); // import did NOT clobber the newer row
  });

  it('a cross-account import cannot steal another account’s globally-keyed rows', async () => {
    const a = await seedUser();
    const manifest = await runBackupSnapshot(db, a.user, clock);
    const b = randomUUID();

    const result = await runImportRestore(db, b, manifest, clock);
    // every node id collides with account A → all skipped, without saying whose they are
    expect(result.restored['nodes'] ?? 0).toBe(0);
    expect(result.conflicts.some((c) => /id conflict/.test(c.reason))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/another account/);
    // A still owns its rows; B stole nothing
    expect((await sql`SELECT user_id FROM nodes WHERE id = ${a.t}`)[0]!['user_id']).toBe(a.user);
    expect(await nodeCount(b)).toBe(0);
  });

  it('an export from another account brings its Personal vision into this account’s own', async () => {
    const a = randomUUID();
    await sql`SELECT create_personal_vision(${a})`;
    const aPersonal = (await sql`SELECT id FROM nodes WHERE user_id = ${a}`)[0]!['id'] as string;
    const r = randomUUID();
    const h = randomUUID();
    await apply(a, [
      cmd('node.create', { id: r, node_type: 'roadmap', title: 'Trip', sort_order: 'a0', parent_id: aPersonal }),
      cmd('habit.create', { id: h, vision_id: aPersonal, title: 'Read', rrule: 'FREQ=DAILY', streak_mode: 'daily' }),
    ]);
    const manifest = await runBackupSnapshot(db, a, clock);
    await wipe(a); // the export comes from another server: none of its ids are here

    const b = randomUUID();
    await sql`SELECT create_personal_vision(${b})`;
    const bPersonal = (await sql`SELECT id FROM nodes WHERE user_id = ${b}`)[0]!['id'] as string;
    const result = await runImportRestore(db, b, manifest, clock);
    expect(result.ok).toBe(true);

    const visions = await sql`SELECT id FROM nodes WHERE user_id = ${b} AND node_type = 'vision'`;
    expect(visions.map((v) => v['id'])).toEqual([bPersonal]);
    expect((await sql`SELECT parent_id FROM nodes WHERE id = ${r}`)[0]!['parent_id']).toBe(bPersonal);
    expect((await sql`SELECT vision_id FROM habits WHERE id = ${h}`)[0]!['vision_id']).toBe(bPersonal);
  });

  it('an unsupported version and a malformed manifest each yield an import_warning', async () => {
    const u = randomUUID();
    const bad = await runImportRestore(db, u, { format: 'prisms-export', format_version: 99, schema_version: 1, exported_at: '2026-06-30T00:00:00.000Z', device_id: 'x', hlc_high_water: '000000000000-0000-x', tables: {} }, clock);
    expect(bad.ok).toBe(false);
    const garbage = await runImportRestore(db, u, { nope: true }, clock);
    expect(garbage.ok).toBe(false);
    const items = await sql`SELECT count(*)::int AS n FROM sync_review_items WHERE user_id = ${u} AND item_type = 'import_warning'`;
    expect(Number(items[0]!['n'])).toBe(2);
  });
});
