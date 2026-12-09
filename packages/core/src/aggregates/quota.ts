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
 * Streak: every period from the habit's creation through today counts. A past
 * period below quota breaks the run; the current period joins the run as soon
 * as it is met and is pending (never breaks) until it ends.
 */
import type { Habit, Node, TimeEntry } from '../domain/entities';
import type { IsoDate, Uuid } from '../domain/primitives';
import { buildTreeIndex, subtreeOf } from '../graph/tree';
import { splitConcurrent, type SplitEntry } from '../merge/split-focus';
import { mergeTimeEntries } from '../merge/time-entries';
import { bucketDate } from '../time/bucket';
import { addDays } from '../time/dates';
import { isoToEpochMillis, type Instant } from '../time/instant';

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

/** Every live node under (and including) the quota node: their entries count. */
export function quotaTaskIds(nodeId: Uuid, nodes: readonly Node[]): Set<Uuid> {
  return new Set(subtreeOf(buildTreeIndex(nodes), nodeId).map((n) => n.id));
}

/**
 * Minutes clocked under `taskIds`, per period start. With `nowMs`, running
 * timers count as if they stopped now; without it they are left out.
 */
export function quotaMinutesByPeriod(
  taskIds: ReadonlySet<Uuid>,
  entries: readonly TimeEntry[],
  mode: Habit['streak_mode'],
  settings: StreakSettings,
  nowMs?: number,
): Map<IsoDate, number> {
  const periodOfEntry = new Map<Uuid, IsoDate>();
  for (const e of entries) {
    if (e.deleted_at !== null || !taskIds.has(e.task_id)) continue;
    const day = bucketDate(isoToEpochMillis(e.started_at), settings.day_reset_hour, settings.timezone);
    periodOfEntry.set(e.id, periodStart(day, mode));
  }

  // period -> task -> fragments
  const byPeriod = new Map<IsoDate, Map<Uuid, SplitEntry[]>>();
  for (const frag of splitConcurrent(entries, nowMs)) {
    const period = periodOfEntry.get(frag.id);
    if (period === undefined) continue;
    let tasks = byPeriod.get(period);
    if (!tasks) byPeriod.set(period, (tasks = new Map()));
    const list = tasks.get(frag.task_id);
    if (list) list.push(frag);
    else tasks.set(frag.task_id, [frag]);
  }

  const out = new Map<IsoDate, number>();
  for (const [period, tasks] of byPeriod) {
    let total = 0;
    for (const frags of tasks.values()) total += mergeTimeEntries(frags).effectiveMinutes;
    out.set(period, total);
  }
  return out;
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
  // Every period start from the habit's first period through the current one.
  const periods: IsoDate[] = [];
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const p = periodStart(d, mode);
    if (periods[periods.length - 1] !== p) periods.push(p);
  }
  for (const p of periods) {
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
): StreakValue {
  const today = bucketDate(now, settings.day_reset_hour, settings.timezone);
  if (!isQuotaHabit(habit)) return { current: 0, longest: 0, priorRun: 0, computedThrough: today };
  const byPeriod = quotaMinutesByPeriod(quotaTaskIds(habit.quota_node_id, nodes), entries, habit.streak_mode, settings);
  return quotaStreakFrom(byPeriod, habit.quota_minutes, habit.streak_mode, habitStartDate(habit, settings), today);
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
): QuotaValue | null {
  if (!isQuotaHabit(habit)) return null;
  const today = bucketDate(now, settings.day_reset_hour, settings.timezone);
  const byPeriod = quotaMinutesByPeriod(quotaTaskIds(habit.quota_node_id, nodes), entries, habit.streak_mode, settings, now);
  const current = periodStart(today, habit.streak_mode);
  const minutes = byPeriod.get(current) ?? 0;
  const quota = habit.quota_minutes;
  return {
    periodStart: current,
    minutes,
    quotaMinutes: quota,
    fill: Math.min(1, minutes / quota),
    met: minutes >= quota,
    streak: quotaStreakFrom(byPeriod, quota, habit.streak_mode, habitStartDate(habit, settings), today),
  };
}
