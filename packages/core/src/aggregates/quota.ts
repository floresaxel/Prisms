/**
 * Time-quota habits: "clock N minutes on <vision or project> every period".
 * PURE (§16) — `nowMs` is a parameter, never a wall-clock read.
 *
 * A habit with `quota_node_id` + `quota_minutes` is met for a period when the
 * time clocked on ANY task under that node (the whole live subtree, so a
 * vision's quota counts every project, milestone and task inside it) reaches
 * `quota_minutes`. The period is the habit's streak period (daily /
 * perfect_planned → day, weekly → Mon-start week, monthly, quarterly, yearly).
 * No check-off is involved: the clock is the evidence.
 *
 * Counting matches the Dashboard's logged time (`loggedTimeByDay`): the full
 * entry list is cut into split-focus fragments (`splitConcurrent`) so timers
 * that overlapped share their wall-clock time, each task's fragments are
 * unioned per period (`mergeTimeEntries`) so an offline double clock-in counts
 * once, and an entry belongs WHOLE to the day it started on (after the
 * day-reset hour, in the user's timezone).
 *
 * Streak: every period from the habit's first day through today counts. A past
 * period below quota breaks the run; the current period joins the run as soon
 * as it is met and is pending (never breaks) until it ends.
 */
import type { Habit, Node, TimeEntry } from '../domain/entities';
import type { IsoDate, Uuid } from '../domain/primitives';
import { subtreeOf, type TreeIndex } from '../graph/tree';
import { effectiveSpanMinutes, spansByDayAndTask } from '../merge/split-focus';
import { bucketDate } from '../time/bucket';
import { addDays } from '../time/dates';
import type { Instant } from '../time/instant';

import type { StreakSettings, StreakValue } from './streaks';
import { habitStartDate, periodStart } from './streaks';

export interface QuotaValue {
  /** First day of the current period. */
  periodStart: IsoDate;
  /** Minutes clocked under the quota node this period (live when `nowMs` is given). */
  minutes: number;
  quotaMinutes: number;
  /** minutes / quota, capped at 1. */
  fill: number;
  met: boolean;
  streak: StreakValue;
}

/** True when the habit carries a usable time quota. */
export function isQuotaHabit(habit: Habit): habit is Habit & { quota_node_id: Uuid; quota_minutes: number } {
  return habit.quota_node_id !== null && habit.quota_minutes !== null && habit.quota_minutes > 0;
}

/**
 * Every live node under (and including) the quota node: their entries count.
 * `tree`, when the caller has it, is the index of the same `nodes`: it saves
 * reading through all of them for every habit.
 */
export function quotaTaskIds(nodeId: Uuid, nodes: readonly Node[], tree?: TreeIndex): Set<Uuid> {
  if (tree) return new Set(subtreeOf(tree, nodeId).map((n) => n.id));
  // (the last of two rows with one id is the node, as buildTreeIndex has it)
  const parentOf = new Map<Uuid, Uuid | null>();
  for (const n of nodes) if (n.deleted_at === null) parentOf.set(n.id, n.parent_id);
  const under = new Set<Uuid>();
  if (!parentOf.has(nodeId)) return under;
  const childrenOf = new Map<Uuid, Uuid[]>();
  for (const [id, parentId] of parentOf) {
    if (parentId === null) continue;
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(id);
    else childrenOf.set(parentId, [id]);
  }
  under.add(nodeId);
  for (const id of under) for (const child of childrenOf.get(id) ?? []) under.add(child);
  return under;
}

/**
 * Minutes clocked under `taskIds`, per period start. With `nowMs`, running
 * timers count as if they stopped now; without it they are left out.
 * With `fromDate`, entries starting before that day are ignored.
 */
export function quotaMinutesByPeriod(
  taskIds: ReadonlySet<Uuid>,
  entries: readonly TimeEntry[],
  mode: Habit['streak_mode'],
  settings: StreakSettings,
  nowMs?: number,
  fromDate?: IsoDate,
): Map<IsoDate, number> {
  // Per period, NOT the days' minutes added up: two entries of one task that overlap
  // across a day boundary are counted once in the period, but in each of the two days.
  const byPeriod = spansByDayAndTask(
    entries,
    nowMs,
    (taskId) => taskIds.has(taskId),
    (startMs) => {
      const day = bucketDate(startMs, settings.day_reset_hour, settings.timezone);
      return fromDate !== undefined && day < fromDate ? null : periodStart(day, mode);
    },
  );

  const out = new Map<IsoDate, number>();
  for (const [period, tasks] of byPeriod) {
    let total = 0;
    for (const spans of tasks.values()) total += effectiveSpanMinutes(spans);
    out.set(period, total);
  }
  return out;
}

/** The first day of the period after the one starting on `start`. */
export function nextPeriodStart(start: IsoDate, mode: Habit['streak_mode']): IsoDate {
  switch (mode) {
    case 'perfect_planned':
    case 'daily':
      return addDays(start, 1);
    case 'weekly':
      return addDays(start, 7);
    case 'monthly':
      return periodStart(addDays(start, 31), mode);
    case 'quarterly':
      return periodStart(addDays(start, 92), mode);
    case 'yearly':
      return periodStart(addDays(start, 366), mode);
  }
}

function quotaStreakFrom(
  minutesByPeriod: ReadonlyMap<IsoDate, number>,
  quota: number,
  mode: Habit['streak_mode'],
  start: IsoDate,
  today: IsoDate,
): StreakValue {
  if (today < start) return { current: 0, longest: 0, priorRun: 0, computedThrough: today };
  const current = periodStart(today, mode);
  let run = 0;
  let longest = 0;
  let priorRun = 0;
  // Every period from the habit's first through the current one.
  for (let p = periodStart(start, mode); p <= current; p = nextPeriodStart(p, mode)) {
    const met = (minutesByPeriod.get(p) ?? 0) >= quota;
    if (p === current) {
      priorRun = run;
      if (met) run += 1; // the current period is pending: it never breaks
    } else {
      run = met ? run + 1 : 0;
    }
    if (run > longest) longest = run;
  }
  return { current: run, longest, priorRun, computedThrough: today };
}

/**
 * Streak of a quota habit over CLOSED entries (the aggregate view — open
 * entries are not facts). `canonicalStreak` routes quota habits here.
 */
export function quotaStreak(
  habit: Habit,
  nodes: readonly Node[],
  entries: readonly TimeEntry[],
  settings: StreakSettings,
  now: Instant,
  tree?: TreeIndex,
): StreakValue {
  const today = bucketDate(now, settings.day_reset_hour, settings.timezone);
  if (!isQuotaHabit(habit)) return { current: 0, longest: 0, priorRun: 0, computedThrough: today };
  const start = habitStartDate(habit, settings);
  const byPeriod = quotaMinutesByPeriod(quotaTaskIds(habit.quota_node_id, nodes, tree), entries, habit.streak_mode, settings, undefined, start);
  return quotaStreakFrom(byPeriod, habit.quota_minutes, habit.streak_mode, start, today);
}

/**
 * Live view for the Habits screen: this period's minutes (the running timer
 * included), fill, met, and the streak with the live period folded in — so
 * the ring and the flame move together while a clock-in runs.
 */
export function canonicalQuota(
  habit: Habit,
  nodes: readonly Node[],
  entries: readonly TimeEntry[],
  settings: StreakSettings,
  now: Instant,
  tree?: TreeIndex,
): QuotaValue | null {
  if (!isQuotaHabit(habit)) return null;
  const today = bucketDate(now, settings.day_reset_hour, settings.timezone);
  const start = habitStartDate(habit, settings);
  const byPeriod = quotaMinutesByPeriod(quotaTaskIds(habit.quota_node_id, nodes, tree), entries, habit.streak_mode, settings, now, start);
  const current = periodStart(today, habit.streak_mode);
  const minutes = byPeriod.get(current) ?? 0;
  const quota = habit.quota_minutes;
  return {
    periodStart: current,
    minutes,
    quotaMinutes: quota,
    fill: Math.min(1, minutes / quota),
    met: minutes >= quota,
    streak: quotaStreakFrom(byPeriod, quota, habit.streak_mode, start, today),
  };
}
