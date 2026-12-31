/**
 * Shared loader: turn a user's DB rows into a core SchedulerInput (§10), used
 * by both schedule.optimize and pastdue.scan. Loads non-done sized tasks with
 * their dependency edges, committed blocks as obstacles, active-sprint
 * membership (an optimize soft signal), and the user's timezone.
 *
 * Work windows are the hours the user has not reserved (user_settings.reserved_hours,
 * default 20:00 → 08:00, i.e. an 08:00–20:00 day).
 */
import {
  archivedSubtreeIds,
  asEpochMillis,
  blockTaskIds,
  bucketDate,
  type CommittedBlock,
  committedBlocksOf,
  type EdgeType,
  type SchedulableTask,
  type SchedulerDependency,
  type SchedulerInput,
  type SchedulerMode,
  reservedHoursSchema,
  windowsFromReserved,
} from '@prisms/core';
import { edges, nodes, schedule_blocks, sprint_memberships, sprints, user_settings } from '@prisms/db';
import { and, eq, isNull, ne, or } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { anyId } from '../scoped-tree';

// DEFAULT_WINDOWS now lives in @prisms/core (shared with the client agenda).
export { DEFAULT_WINDOWS } from '@prisms/core';

const DEFAULT_SETTINGS = { day_reset_hour: 4, timezone: 'America/New_York', reserved_hours: null };

export interface SchedulerContextOptions {
  now: number;
  horizonDays?: number;
  mode: SchedulerMode;
  /**
   * Only these tasks (and what they wait on). Every committed block still counts, as an obstacle and as a
   * dependency's place in time; so does what the tasks belong to, which says whether they are archived or set aside.
   */
  onlyTaskIds?: readonly string[];
}

export async function loadSchedulerInput(
  db: PostgresJsDatabase,
  userId: string,
  options: SchedulerContextOptions,
): Promise<SchedulerInput> {
  const horizonDays = options.horizonDays ?? 14;
  const only = options.onlyTaskIds;
  const [nodeRows, edgeRows, blockRows, sprintRows, membershipRows, settingsRow] = await Promise.all([
    db
      .select({
        id: nodes.id,
        parent_id: nodes.parent_id,
        node_type: nodes.node_type,
        attributes: nodes.attributes,
        deleted_at: nodes.deleted_at,
        completed_at: nodes.completed_at,
        estimate_minutes: nodes.estimate_minutes,
        due_date: nodes.due_date,
      })
      .from(nodes)
      .where(and(eq(nodes.user_id, userId), isNull(nodes.deleted_at), only && or(ne(nodes.node_type, 'task'), anyId(nodes.id, only)))),
    db
      .select({ predecessor_id: edges.predecessor_id, successor_id: edges.successor_id, edge_type: edges.edge_type, lag_minutes: edges.lag_minutes })
      .from(edges)
      .where(and(eq(edges.user_id, userId), isNull(edges.deleted_at), only && anyId(edges.successor_id, only))),
    db
      .select({
        id: schedule_blocks.id,
        task_id: schedule_blocks.task_id,
        block_kind: schedule_blocks.block_kind,
        focus_tasks: schedule_blocks.focus_tasks,
        status: schedule_blocks.status,
        all_day: schedule_blocks.all_day,
        starts_at: schedule_blocks.starts_at,
        ends_at: schedule_blocks.ends_at,
        anchor_type: schedule_blocks.anchor_type,
        blocks_others: schedule_blocks.blocks_others,
      })
      .from(schedule_blocks)
      .where(and(eq(schedule_blocks.user_id, userId), isNull(schedule_blocks.deleted_at))),
    db.select().from(sprints).where(and(eq(sprints.user_id, userId), isNull(sprints.deleted_at))),
    db.select().from(sprint_memberships).where(and(eq(sprint_memberships.user_id, userId), isNull(sprint_memberships.deleted_at))),
    db.select().from(user_settings).where(eq(user_settings.user_id, userId)).limit(1),
  ]);

  const settings = settingsRow[0] ?? DEFAULT_SETTINGS;
  const today = bucketDate(asEpochMillis(options.now), settings.day_reset_hour, settings.timezone);

  // active-sprint members (an optimize preference)
  const activeSprintIds = new Set<string>();
  for (const sprint of sprintRows) {
    if (sprint.starts_on <= today && today <= sprint.ends_on) activeSprintIds.add(sprint.id);
  }
  const sprintMemberNodeIds = new Set<string>();
  for (const m of membershipRows) {
    if (activeSprintIds.has(m.sprint_id)) sprintMemberNodeIds.add(m.node_id);
  }

  // dependencies grouped by successor task
  const depsBySuccessor = new Map<string, SchedulerDependency[]>();
  for (const edge of edgeRows) {
    const list = depsBySuccessor.get(edge.successor_id) ?? [];
    list.push({ predecessorId: edge.predecessor_id, edgeType: edge.edge_type as EdgeType, lagMinutes: edge.lag_minutes });
    depsBySuccessor.set(edge.successor_id, list);
  }

  // work that is archived, or set aside for now, is off every list: nothing suggests a time for it
  const hidden = archivedSubtreeIds(nodeRows);
  // …nor for a task held by focus time still to come: that is its time
  const pooled = new Set<string>();
  for (const b of blockRows) {
    if (b.task_id === null && b.status === 'committed' && new Date(b.ends_at).getTime() > options.now) for (const id of blockTaskIds(b)) pooled.add(id);
  }
  const tasks: SchedulableTask[] = [];
  for (const node of nodeRows) {
    if (hidden.has(node.id) || pooled.has(node.id)) continue;
    if (node.node_type !== 'task' || node.completed_at !== null) continue;
    if (node.estimate_minutes === null || node.estimate_minutes <= 0) continue;
    tasks.push({
      id: node.id,
      estimateMinutes: node.estimate_minutes,
      dueDate: node.due_date,
      dependencies: depsBySuccessor.get(node.id),
      sprintMember: sprintMemberNodeIds.has(node.id),
    });
  }

  const committed: CommittedBlock[] = blockRows
    // an all-day item is a day's marker, not busy time
    .filter((b) => b.status === 'committed' && !b.all_day)
    .flatMap((b) =>
      committedBlocksOf(
        {
          id: b.id,
          startsAt: asEpochMillis(new Date(b.starts_at).getTime()),
          endsAt: asEpochMillis(new Date(b.ends_at).getTime()),
          anchored: b.anchor_type !== 'none',
          blocksOthers: b.blocks_others,
        },
        b,
      ),
    );

  return {
    tasks,
    committed,
    // where work may land: every hour the user has not reserved (Settings › Reserved hours)
    // read the jsonb the way the client does (rows.ts): anything that is not a
    // valid list (a hand edit, an old restore) is the default, never a crash or
    // a window the Agenda would not stripe
    windows: windowsFromReserved(reservedHoursSchema.safeParse(settings.reserved_hours).data ?? null),
    timezone: settings.timezone,
    horizon: { from: asEpochMillis(options.now), to: asEpochMillis(options.now + horizonDays * 86_400_000) },
    mode: options.mode,
  };
}
