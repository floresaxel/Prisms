/**
 * Habit history for the Dashboard's habit review: per day, how much was
 * clocked toward a habit and whether it was done; per range, the completion
 * rate, average time and totals. PURE (§16) — `nowMs` is a parameter.
 *
 * Minutes: a quota habit counts its quota node's whole subtree; any other
 * habit counts the tasks justified by it (`habit_id`). Counted like the
 * Dashboard's logged time: split-focus fragments, unioned per task per day,
 * an entry belongs WHOLE to the day it started on.
 *
 * Done on a day = a completion row for that date, OR the clock proves it:
 * a daily target reached, a daily quota reached, or (longer quota periods)
 * the day the period's running total crossed the quota.
 *
 * Progress (0…1, the heatmap's intensity) = 1 when done, else the share of
 * the day's target/daily quota clocked; 0 for a plain check-off habit.
 *
 * Completion rate = satisfied periods / elapsed periods over the range, in
 * the habit's streak period (day, week, …). A period is satisfied by its
 * quota (quota habits) or by any done day inside it. The current period
 * counts only once satisfied — an unfinished today never lowers the rate.
 */
import type { Habit, HabitCompletion, Node, TimeEntry } from '../domain/entities';
import type { IsoDate, Uuid } from '../domain/primitives';
import { splitConcurrent, type SplitEntry } from '../merge/split-focus';
import { mergeTimeEntries } from '../merge/time-entries';
import { bucketDate } from '../time/bucket';
import { addDays } from '../time/dates';
import { isoToEpochMillis, type Instant } from '../time/instant';

import { habitTaskIds } from './practice';
import { isQuotaHabit, quotaMinutesByPeriod, quotaTaskIds } from './quota';
import { habitStartDate, periodStart, type StreakSettings } from './streaks';

export interface HabitHistoryInputs {
  completions: readonly HabitCompletion[];
  nodes: readonly Node[];
  entries: readonly TimeEntry[];
  settings: StreakSettings;
}

export interface HabitDay {
  date: IsoDate;
  /** The habit existed that day (created on or before it). */
  active: boolean;
  minutes: number;
  done: boolean;
  /** When it was checked off for this day (`completed_at` of its earliest live completion); null when not checked off. */
  checkedAt: string | null;
  /** 0…1: 1 when done, else the share of the day's target clocked. */
  progress: number;
}

export interface HabitRangeStats {
  /** Periods (in the habit's streak period) elapsed in the range. */
  periods: number;
  satisfiedPeriods: number;
  /** satisfied / periods, null when no period has elapsed yet. */
  rate: number | null;
  doneDays: number;
  totalMinutes: number;
  /** totalMinutes over the active days elapsed in the range. */
  avgMinutesPerDay: number;
  activeDays: number;
}

export interface HabitHistory {
  habitId: Uuid;
  /** Every date in [from, min(to, today)], ascending. */
  days: HabitDay[];
  stats: HabitRangeStats;
}

/** The task ids whose clocked time counts for this habit. */
export function habitCountedTaskIds(habit: Habit, nodes: readonly Node[]): Set<Uuid> {
  return isQuotaHabit(habit) ? quotaTaskIds(habit.quota_node_id, nodes) : habitTaskIds(habit, nodes);
}

/** Minutes clocked on `taskIds`, per start day. Running timers count to `nowMs` when given. */
export function minutesByDay(
  taskIds: ReadonlySet<Uuid>,
  entries: readonly TimeEntry[],
  settings: StreakSettings,
  nowMs?: number,
): Map<IsoDate, number> {
  const dayOfEntry = new Map<Uuid, IsoDate>();
  for (const e of entries) {
    if (e.deleted_at !== null || !taskIds.has(e.task_id)) continue;
    dayOfEntry.set(e.id, bucketDate(isoToEpochMillis(e.started_at), settings.day_reset_hour, settings.timezone));
  }
  const byDay = new Map<IsoDate, Map<Uuid, SplitEntry[]>>();
  for (const frag of splitConcurrent(entries, nowMs)) {
    const day = dayOfEntry.get(frag.id);
    if (day === undefined) continue;
    let tasks = byDay.get(day);
    if (!tasks) byDay.set(day, (tasks = new Map()));
    const list = tasks.get(frag.task_id);
    if (list) list.push(frag);
    else tasks.set(frag.task_id, [frag]);
  }
  const out = new Map<IsoDate, number>();
  for (const [day, tasks] of byDay) {
    let total = 0;
    for (const frags of tasks.values()) total += mergeTimeEntries(frags).effectiveMinutes;
    if (total > 0) out.set(day, total);
  }
  return out;
}

/** Dates from `from` to `to` inclusive, ascending (empty when to < from). */
export function dateRange(from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function habitHistory(
  habit: Habit,
  inputs: HabitHistoryInputs,
  from: IsoDate,
  to: IsoDate,
  nowMs: Instant,
): HabitHistory {
  const { settings } = inputs;
  const today = bucketDate(nowMs, settings.day_reset_hour, settings.timezone);
  const last = to < today ? to : today;
  const start = habitStartDate(habit, settings);
  const mode = habit.streak_mode;
  const daily = mode === 'daily' || mode === 'perfect_planned';

  const taskIds = habitCountedTaskIds(habit, inputs.nodes);
  const perDay = minutesByDay(taskIds, inputs.entries, settings, nowMs);
  const completed = new Map<IsoDate, string>();
  for (const c of inputs.completions) {
    if (c.deleted_at !== null || c.habit_id !== habit.id) continue;
    const prev = completed.get(c.occurrence_date);
    if (prev === undefined || isoToEpochMillis(c.completed_at) < isoToEpochMillis(prev)) completed.set(c.occurrence_date, c.completed_at);
  }

  // Quota habits over longer periods: the day each period's running total crossed the quota.
  const quota = isQuotaHabit(habit) ? habit.quota_minutes : null;
  const crossedOn = new Set<IsoDate>();
  if (quota !== null && !daily) {
    const firstPeriod = periodStart(from < start ? start : from, mode);
    let running = 0;
    let period: IsoDate | null = null;
    for (const d of dateRange(firstPeriod, last)) {
      const p = periodStart(d, mode);
      if (p !== period) {
        period = p;
        running = 0;
      }
      const before = running;
      running += perDay.get(d) ?? 0;
      if (before < quota && running >= quota) crossedOn.add(d);
    }
  }
  const dailyTarget = quota !== null ? (daily ? quota : null) : habit.daily_target_minutes;

  const days: HabitDay[] = [];
  for (const date of dateRange(from, last)) {
    const active = date >= start;
    const minutes = perDay.get(date) ?? 0;
    const done =
      active &&
      (completed.has(date) || crossedOn.has(date) || (dailyTarget !== null && dailyTarget > 0 && minutes >= dailyTarget));
    const progress = done ? 1 : active && dailyTarget ? Math.min(1, minutes / dailyTarget) : 0;
    days.push({ date, active, minutes, done, checkedAt: active ? (completed.get(date) ?? null) : null, progress });
  }

  // Completion rate, per streak period.
  const periodMinutes = quota !== null ? quotaMinutesByPeriod(taskIds, inputs.entries, mode, settings, nowMs) : null;
  const doneByPeriod = new Map<IsoDate, boolean>();
  const periodOrder: IsoDate[] = [];
  for (const day of days) {
    if (!day.active) continue;
    const p = periodStart(day.date, mode);
    if (!doneByPeriod.has(p)) {
      doneByPeriod.set(p, false);
      periodOrder.push(p);
    }
    if (day.done) doneByPeriod.set(p, true);
  }
  const currentPeriod = periodStart(today, mode);
  let periods = 0;
  let satisfiedPeriods = 0;
  for (const p of periodOrder) {
    const satisfied = periodMinutes ? (periodMinutes.get(p) ?? 0) >= (quota ?? Infinity) : doneByPeriod.get(p) === true;
    if (p === currentPeriod && !satisfied) continue; // pending
    periods += 1;
    if (satisfied) satisfiedPeriods += 1;
  }

  const activeDays = days.filter((d) => d.active).length;
  const totalMinutes = days.reduce((sum, d) => sum + (d.active ? d.minutes : 0), 0);
  return {
    habitId: habit.id,
    days,
    stats: {
      periods,
      satisfiedPeriods,
      rate: periods > 0 ? satisfiedPeriods / periods : null,
      doneDays: days.filter((d) => d.done).length,
      totalMinutes,
      avgMinutesPerDay: activeDays > 0 ? totalMinutes / activeDays : 0,
      activeDays,
    },
  };
}
