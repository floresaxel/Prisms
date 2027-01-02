/**
 * aggregates.recompute (§7.4, §11, cron nightly per-user after their day-reset):
 * recompute the canonical aggregates with the SAME core functions the client
 * runs incrementally, and overwrite `computed_aggregates` with
 * computed_by='server' / source_kind='server_job'. Client drift self-heals
 * (§7.2): server values win on the next sync.
 *
 * Reads and writes run in ONE transaction (consistent snapshot), and each upsert
 * is guarded so it never clobbers a row written AFTER this run's snapshot — i.e.
 * a concurrent command's fresher value survives (§7.4). A value that is already
 * right is left alone: every rewrite is a new row version that every device of
 * the account would sync again, each hour.
 *
 * One logic, two tiers (§2.4): this job is just the canonical entry point of the
 * same module the client calls.
 */
import { randomUUID } from 'node:crypto';
import { setImmediate as breathe } from 'node:timers/promises';

import {
  canonicalCompletion,
  canonicalPractice,
  canonicalStreak,
  countedInFull,
  buildTreeIndex,
  asEpochMillis,
  type Habit,
  type HabitCompletion,
  type Node as CoreNode,
  type ScheduleBlock,
  type StepsByTask,
  type Tag,
  type TagAnswer,
  type TagPlacement,
  type TimeEntry,
} from '@prisms/core';
import { computed_aggregates, habits, habit_completions, nodes, schedule_blocks, tags, tag_placements, tag_answers, task_steps, time_entries, user_settings } from '@prisms/db';
import { and, eq, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import type { JobClock } from './clock';
import { forEachUserIsolated, type BatchOutcome } from './per-user';

const DEFAULT_SETTINGS = { day_reset_hour: 4, timezone: 'America/New_York' };

/** How many values one INSERT carries. */
const WRITE_BATCH = 500;
/** How many projects are counted before the event loop (which also serves the API) gets a turn. */
const PROJECTS_PER_TURN = 50;
export interface RecomputeResult {
  habits: number;
  projects: number;
  aggregates: number;
}

export async function runAggregatesRecompute(
  db: PostgresJsDatabase,
  userId: string,
  clock: JobClock,
): Promise<RecomputeResult> {
  const now = asEpochMillis(clock.now());
  const nowIso = new Date(clock.now()).toISOString();

  // §12: recompute reads ten tables and must see ONE consistent snapshot —
  // REPEATABLE READ pins every statement to the txn-start snapshot, so a command
  // committing mid-flight can't tear the cross-table read (S5-F5). The existing
  // `updated_at <= snapshot` no-clobber guard still protects the writes.
  return db.transaction(async (tx) => {
    const [nodeRows, recordedRows, habitRows, completionRows, blockRows, tagRows, placementRows, answerRows, stepRows, settingsRow] = await Promise.all([
      tx.select().from(nodes).where(and(eq(nodes.user_id, userId), isNull(nodes.deleted_at))),
      tx.select().from(time_entries).where(and(eq(time_entries.user_id, userId), isNull(time_entries.deleted_at))),
      tx.select().from(habits).where(and(eq(habits.user_id, userId), isNull(habits.deleted_at))),
      tx.select().from(habit_completions).where(and(eq(habit_completions.user_id, userId), isNull(habit_completions.deleted_at))),
      tx.select().from(schedule_blocks).where(and(eq(schedule_blocks.user_id, userId), isNull(schedule_blocks.deleted_at))),
      tx.select().from(tags).where(and(eq(tags.user_id, userId), isNull(tags.deleted_at))),
      tx.select().from(tag_placements).where(and(eq(tag_placements.user_id, userId), isNull(tag_placements.deleted_at))),
      tx.select().from(tag_answers).where(and(eq(tag_answers.user_id, userId), isNull(tag_answers.deleted_at))),
      tx.select().from(task_steps).where(and(eq(task_steps.user_id, userId), isNull(task_steps.deleted_at))),
      tx.select().from(user_settings).where(eq(user_settings.user_id, userId)).limit(1),
    ]);

    const settings = settingsRow[0]
      ? { day_reset_hour: settingsRow[0].day_reset_hour, timezone: settingsRow[0].timezone }
      : DEFAULT_SETTINGS;
    const entryRows = settingsRow[0]?.focus_factor_enabled === false ? recordedRows.map(countedInFull) : recordedRows;
    const tree = buildTreeIndex(nodeRows as CoreNode[]);
    // each task's checklist: a task's ticked steps count toward its project
    const steps = new Map<string, { done: boolean }[]>();
    for (const s of stepRows) {
      const list = steps.get(s.task_id);
      if (list) list.push({ done: s.done });
      else steps.set(s.task_id, [{ done: s.done }]);
    }
    const stepsByTask: StepsByTask = steps;

    const values: (typeof computed_aggregates.$inferInsert)[] = [];
    const put = (subjectKind: 'habit' | 'node', subjectId: string, metric: string, value: unknown): void => {
      values.push({
        id: randomUUID(),
        user_id: userId,
        subject_kind: subjectKind,
        subject_id: subjectId,
        metric,
        value: value as never,
        computed_at: nowIso,
        computed_by: 'server',
        updated_at: nowIso,
        source_kind: 'server_job',
      });
    };

    const tagList = tagRows as Tag[];
    const placementList = placementRows as TagPlacement[];
    const answerList = answerRows as TagAnswer[];
    const liveAnswer = new Map(answerList.map((a) => [a.placement_id, a.value]));
    const habitOfTag = new Map(tagList.map((t) => [t.id, t.habit_id]));
    const placementsByHabit = new Map<string, TagPlacement[]>();
    for (const pl of placementList) {
      const habitId = habitOfTag.get(pl.tag_id);
      if (!habitId) continue;
      const list = placementsByHabit.get(habitId);
      if (list) list.push(pl);
      else placementsByHabit.set(habitId, [pl]);
    }

    for (const habit of habitRows as Habit[]) {
      const streak = canonicalStreak(
        {
          habit,
          completions: completionRows as HabitCompletion[],
          nodes: nodeRows as CoreNode[],
          tree,
          schedule_blocks: blockRows as ScheduleBlock[],
          time_entries: entryRows as TimeEntry[],
          tags: tagList,
          tag_placements: placementList,
          tag_answers: answerList,
          settings,
        },
        now,
      );
      put('habit', habit.id, 'streak', streak);
      const practice = canonicalPractice(habit, nodeRows as CoreNode[], entryRows as TimeEntry[]);
      put('habit', habit.id, 'practice_hours', practice);

      // tag_confirmation tally for the dashboard (§ tags / Phase 4b): yes/no/pending
      // across the habit's habit-scoped tag placements.
      let yes = 0;
      let no = 0;
      let pending = 0;
      for (const pl of placementsByHabit.get(habit.id) ?? []) {
        const a = liveAnswer.get(pl.id);
        if (a === 'yes') yes += 1;
        else if (a === 'no') no += 1;
        else pending += 1;
      }
      put('habit', habit.id, 'tag_confirmation', { yes, no, pending });
      await breathe(); // the API answers on this same event loop
    }

    let projects = 0;
    for (const node of nodeRows as CoreNode[]) {
      if (node.node_type !== 'project') continue;
      projects += 1;
      put('node', node.id, 'progress', canonicalCompletion(node.id, tree, stepsByTask));
      if (projects % PROJECTS_PER_TURN === 0) await breathe();
    }

    for (let i = 0; i < values.length; i += WRITE_BATCH) {
      await tx
        .insert(computed_aggregates)
        .values(values.slice(i, i + WRITE_BATCH))
        .onConflictDoUpdate({
          // §7.7: the subject-level partial unique index, with its predicate
          target: [computed_aggregates.user_id, computed_aggregates.subject_kind, computed_aggregates.subject_id, computed_aggregates.metric],
          targetWhere: and(isNotNull(computed_aggregates.subject_id), isNull(computed_aggregates.deleted_at)),
          set: { value: sql`excluded.value`, computed_at: nowIso, computed_by: 'server', updated_at: nowIso, source_kind: 'server_job' },
          // §7.4 guard: only a row not written after this snapshot; and only when there is something to correct
          setWhere: and(
            lte(computed_aggregates.updated_at, nowIso),
            or(sql`${computed_aggregates.value} IS DISTINCT FROM excluded.value`, ne(computed_aggregates.computed_by, 'server')),
          ),
        });
    }
    return { habits: habitRows.length, projects, aggregates: values.length };
  }, { isolationLevel: 'repeatable read' });
}

/**
 * Cron entry point: recompute every user that has settings.
 *
 * SEC-6/F9: per-user isolated — one user's failure (a bad row, a stored habit
 * whose rrule no longer expands) must not silently skip everyone after them.
 */
export async function runAggregatesRecomputeAll(db: PostgresJsDatabase, clock: JobClock): Promise<BatchOutcome> {
  const users = await db.select({ user_id: user_settings.user_id }).from(user_settings);
  return forEachUserIsolated(users, 'aggregates.recompute', (u) => u.user_id, (u) => runAggregatesRecompute(db, u.user_id, clock));
}
