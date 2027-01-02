/**
 * S3 DoD integration: against a real postgres (the compose stack), prove that
 * (1) migrations apply cleanly to a FRESH database, (2) the seed runs, and
 * (3) the DB-level invariant backstops (§6.7 I1 trigger, I5 partial unique
 * index, I6 checks) actually reject bad rows.
 *
 * Requires PRISMS_DB_TEST_URL (a superuser-ish connection to any database on
 * the server, used to CREATE/DROP a throwaway database). Skipped when unset
 * so the repo gate stays green without the stack; CI sets it against the
 * compose postgres.
 */
import { randomUUID } from 'node:crypto';

import { PERSONAL_VISION_KEY, PERSONAL_VISION_SORT_ORDER, PERSONAL_VISION_TITLE } from '@prisms/core';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runMigrations } from '../src/migrate';
import { DEMO_USER_ID, seedDemoUser } from '../src/seed';

const adminUrl = process.env.PRISMS_DB_TEST_URL;

describe.skipIf(!adminUrl)('migrations + seed against fresh postgres', () => {
  const dbName = `prisms_s3_test_${Date.now().toString(36)}`;
  let url: string;
  let sql: postgres.Sql;

  beforeAll(async () => {
    const admin = postgres(adminUrl!, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`CREATE DATABASE ${dbName}`);
    await admin.end();
    url = new URL(`/${dbName}`, adminUrl!).toString();
    await runMigrations(url);
    sql = postgres(url, { max: 1, onnotice: () => undefined });
  });

  afterAll(async () => {
    await sql?.end();
    const admin = postgres(adminUrl!, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  it('applies migrations cleanly to a fresh database', async () => {
    const rows = await sql<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name`;
    // the §6.0 tables + 4 better-auth + 2 server-internal (command_field_versions
    // s12, push_subscriptions s14) + 3 tag tables + the 2 M3 1.3 tables
    // (schedule_suggestion_batches §7.5, sync_review_items §7.13) + journal_entries
    // (J1 §6.0) + task_steps (checklist steps, W3 migration 0011) + breaks (0018) + timezone_changes (0021)
    // + ref_counters (the last number given per account, 0030, server-internal)
    // + agenda_plans (saved plans for the Agenda, 0033)
    // + period_notes (the Journal's week, month and quarter notes, 0043)
    // + mcp_tokens (what AI assistants sign in with, 0039, server-internal)
    // + two_factor (better-auth's, 0041); drizzle
    // bookkeeping lives in its own schema
    const expected = [
      'account', 'agenda_plans', 'automation_rules', 'blocker_rules', 'breaks', 'command_field_versions',
      'command_log', 'computed_aggregates', 'decision_boards',
      'decision_criteria', 'decision_scores', 'diagram_groups',
      'diagram_layouts', 'edges', 'external_facts', 'habit_completions',
      'habits', 'journal_entries', 'mcp_tokens', 'nodes', 'period_notes', 'push_subscriptions', 'ref_counters', 'schedule_blocks',
      'schedule_suggestion_batches', 'session', 'sprint_memberships', 'sprints',
      'sync_review_items', 'tag_answers', 'tag_placements', 'tags',
      'task_steps', 'time_entries', 'timezone_changes', 'two_factor', 'user', 'user_settings', 'verification',
    ];
    expect(rows.map((t) => t.table_name)).toEqual(expected);
    // Annex L is DERIVED: migration 0012 adds a settings COLUMN and no table, so
    // this list must not grow. Asserted in the same commit as the migration
    // because this test only runs against a fresh DB in CI — a drift here is
    // invisible locally and fails the branch's first CI run.
    expect(expected).toHaveLength(39);
    expect(expected).not.toContain('journal_day_logs');
  });

  it('migrations are idempotent (re-run is a no-op)', async () => {
    await runMigrations(url);
  });

  it('seed runs and is deterministic across re-runs', async () => {
    const first = await seedDemoUser(url);
    expect(first).toEqual({
      nodes: 23,
      habits: 3,
      habit_completions: 8,
      edges: 6,
      schedule_blocks: 1,
      time_entries: 8,
      journal_entries: 2,
    });
    const idsBefore = (await sql`SELECT id FROM nodes ORDER BY id`).map((r) => r['id']);
    await seedDemoUser(url);
    const idsAfter = (await sql`SELECT id FROM nodes ORDER BY id`).map((r) => r['id']);
    expect(idsAfter).toEqual(idsBefore);

    const visions = await sql`
      SELECT title FROM nodes
      WHERE user_id = ${DEMO_USER_ID} AND node_type = 'vision' AND deleted_at IS NULL
      ORDER BY sort_order`;
    expect(visions.map((v) => v['title'])).toEqual([
      'Wellness',
      'Work',
      'Knowledge',
      'Expression',
    ]);
  });

  it('journal_day_log defaults ON for a settings row that never names it (Annex L)', async () => {
    const [row] = await sql<{ journal_day_log: boolean }[]>`
      SELECT journal_day_log FROM user_settings WHERE user_id = ${DEMO_USER_ID}`;
    // The seed inserts no journal_day_log — migration 0012's DEFAULT true is what
    // makes the feature opt-OUT for every pre-existing user.
    expect(row!.journal_day_log).toBe(true);
  });

  it('seeds a LOG-ONLY past-month day: facts on 2026-05-08, no note (Annex L)', async () => {
    const notes = await sql`
      SELECT 1 FROM journal_entries
      WHERE user_id = ${DEMO_USER_ID} AND entry_date = '2026-05-08'`;
    expect(notes).toHaveLength(0);
    const blocks = await sql<{ task_id: string; status: string }[]>`
      SELECT task_id, status FROM schedule_blocks
      WHERE user_id = ${DEMO_USER_ID} AND deleted_at IS NULL`;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.status).toBe('committed');
    const [task] = await sql<{ title: string; completed_at: Date }[]>`
      SELECT title, completed_at FROM nodes WHERE id = ${blocks[0]!.task_id}`;
    expect(task!.title).toBe('Write the April retro 📝');
    expect(task!.completed_at).not.toBeNull();
  });

  it('I1 trigger rejects a task under a vision', async () => {
    const [vision] = await sql`
      SELECT id FROM nodes WHERE user_id = ${DEMO_USER_ID} AND node_type = 'vision' LIMIT 1`;
    await expect(
      sql`INSERT INTO nodes (id, user_id, parent_id, node_type, title, sort_order, updated_at)
          VALUES (gen_random_uuid(), ${DEMO_USER_ID}, ${vision!['id']}, 'task', 'bad', 'a0', now())`,
    ).rejects.toThrow(/E_HIERARCHY: a task cannot be a child of a vision/);
  });

  it('I1 trigger rejects a parentless roadmap', async () => {
    await expect(
      sql`INSERT INTO nodes (id, user_id, node_type, title, sort_order, updated_at)
          VALUES (gen_random_uuid(), ${DEMO_USER_ID}, 'roadmap', 'bad', 'a0', now())`,
    ).rejects.toThrow(/E_HIERARCHY: a roadmap requires a parent/);
  });

  it('I5 partial unique index allows one open entry, rejects a second', async () => {
    const [task] = await sql`
      SELECT id FROM nodes WHERE user_id = ${DEMO_USER_ID} AND node_type = 'task' LIMIT 1`;
    const open = () =>
      sql`INSERT INTO time_entries (id, user_id, task_id, started_at, device_id, updated_at)
          VALUES (gen_random_uuid(), ${DEMO_USER_ID}, ${task!['id']}, now(), 'test-device', now())`;
    await open();
    await expect(open()).rejects.toThrow(/entries_open/);
    await sql`DELETE FROM time_entries WHERE ended_at IS NULL AND user_id = ${DEMO_USER_ID}`;
  });

  it('I6 check rejects a block that ends before it starts', async () => {
    const [task] = await sql`
      SELECT id FROM nodes WHERE user_id = ${DEMO_USER_ID} AND node_type = 'task' LIMIT 1`;
    await expect(
      sql`INSERT INTO schedule_blocks (id, user_id, task_id, starts_at, ends_at, updated_at)
          VALUES (gen_random_uuid(), ${DEMO_USER_ID}, ${task!['id']},
                  '2026-06-12T10:00:00Z', '2026-06-12T09:00:00Z', now())`,
    ).rejects.toThrow(/blocks_interval_check/);
  });

  it('I6 check on sessions: an end may equal the start (0028), never precede it', async () => {
    const [task] = await sql`
      SELECT id FROM nodes WHERE user_id = ${DEMO_USER_ID} AND node_type = 'task' LIMIT 1`;
    const session = (endedAt: string) =>
      sql`INSERT INTO time_entries (id, user_id, task_id, started_at, ended_at, device_id, updated_at)
          VALUES (gen_random_uuid(), ${DEMO_USER_ID}, ${task!['id']}, '2026-06-14T08:00:00Z', ${endedAt}, 'test-device', now())`;
    await session('2026-06-14T08:00:00Z');
    await expect(session('2026-06-14T07:59:59Z')).rejects.toThrow(/entries_interval_check/);
  });

  it('focus_factor check: 0 up to 1.0 are allowed (0.1 steps included); below 0 and above 1 are refused', async () => {
    const [task] = await sql`
      SELECT id FROM nodes WHERE user_id = ${DEMO_USER_ID} AND node_type = 'task' LIMIT 1`;
    for (const bad of [-0.1, 1.1]) {
      await expect(
        sql`INSERT INTO time_entries (id, user_id, task_id, started_at, ended_at, focus_factor, device_id, updated_at)
            VALUES (gen_random_uuid(), ${DEMO_USER_ID}, ${task!['id']},
                    '2026-06-12T08:00:00Z', '2026-06-12T09:00:00Z', ${bad}, 'test-device', now())`,
      ).rejects.toThrow(/entries_focus_factor_check/);
    }
    for (const ok of [0, 0.1, 0.2, 0.3, 1]) {
      await sql`INSERT INTO time_entries (id, user_id, task_id, started_at, ended_at, focus_factor, device_id, updated_at)
          VALUES (gen_random_uuid(), ${DEMO_USER_ID}, ${task!['id']},
                  '2026-06-13T08:00:00Z', '2026-06-13T09:00:00Z', ${ok}, 'test-device', now())`;
    }
  });

  it('every account gets one Personal vision, made with it (0029)', async () => {
    const id = randomUUID();
    const signUp = (userId: string) =>
      sql`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
          VALUES (${userId}, 'New', ${`${userId}@prisms.test`}, false, now(), now())`;
    await signUp(id);
    const mine = () => sql`SELECT node_type, title, sort_order, attributes, source_kind FROM nodes WHERE user_id = ${id}`;
    expect([...(await mine())]).toEqual([
      {
        node_type: 'vision',
        title: PERSONAL_VISION_TITLE,
        sort_order: PERSONAL_VISION_SORT_ORDER,
        attributes: { [PERSONAL_VISION_KEY]: true },
        source_kind: 'system',
      },
    ]);

    // what the migration runs for the accounts already there: never a second one
    await sql`SELECT create_personal_vision(${id})`;
    expect(await mine()).toHaveLength(1);
    await sql`DELETE FROM nodes WHERE user_id = ${id}`;
    await sql`SELECT create_personal_vision(id) FROM "user"`;
    expect(await mine()).toHaveLength(1);
    await expect(
      sql`INSERT INTO nodes (id, user_id, node_type, title, sort_order, attributes, updated_at)
          VALUES (gen_random_uuid(), ${id}, 'vision', 'Another', 'a0', '{"personal": true}', now())`,
    ).rejects.toThrow(/nodes_one_personal_vision/);

    // an id that is not a uuid can own no nodes, and must not break the sign-up
    await signUp('not-a-uuid');
  });
});
