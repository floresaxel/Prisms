/**
 * The numbers behind Habits & Skills (the scoreboard layout): which periods were
 * met, completion over a range and the range before it, the trend line, time put
 * in, perfect days, and the few habits most worth a look — each with one thing
 * to do about it. PURE: everything comes from the habit histories (core's
 * `habitHistory`, through `useHabitHistory`) and `today`.
 */
import { addDays, ancestorsOf, daysBetween, periodStart, weekStart, type Habit, type HabitHistory, type IsoDate, type TreeIndex } from '@prisms/core';

export type StreakMode = Habit['streak_mode'];
export type HabitKind = 'habit' | 'time' | 'skill';

export const isDailyMode = (mode: StreakMode): boolean => mode === 'daily' || mode === 'perfect_planned';

/** How often, as the composer and the sheet ask it. */
export type Cadence = 'day' | 'week' | 'month' | 'quarter' | 'year';
export const CADENCES: readonly Cadence[] = ['day', 'week', 'month', 'quarter', 'year'];
export const CADENCE_SHORT: Record<Cadence, string> = { day: 'Day', week: 'Week', month: 'Month', quarter: 'Quarter', year: 'Year' };
const MODE_OF: Record<Cadence, StreakMode> = { day: 'daily', week: 'weekly', month: 'monthly', quarter: 'quarterly', year: 'yearly' };
export const cadenceOf = (mode: StreakMode): Cadence =>
  isDailyMode(mode) ? 'day' : mode === 'weekly' ? 'week' : mode === 'monthly' ? 'month' : mode === 'quarterly' ? 'quarter' : 'year';
/** A day's strict form only counts days whose planned sessions happened (`perfect_planned`). */
export const modeOf = (cadence: Cadence, strict = false): StreakMode => (cadence === 'day' && strict ? 'perfect_planned' : MODE_OF[cadence]);

/** The occurrence rule that goes with a streak period. */
export function rruleFor(mode: StreakMode): string {
  switch (mode) {
    case 'weekly': return 'FREQ=WEEKLY';
    case 'monthly': return 'FREQ=MONTHLY';
    case 'quarterly': return 'FREQ=MONTHLY;INTERVAL=3';
    case 'yearly': return 'FREQ=YEARLY';
    default: return 'FREQ=DAILY';
  }
}

/** Where a time goal's clock can count: the vision itself, then each project inside it. */
export function quotaTargetsOf(tree: TreeIndex, visionId: string): { id: string; title: string; whole: boolean }[] {
  const vision = tree.byId.get(visionId);
  if (!vision) return [];
  const projects = [...tree.byId.values()]
    .filter((n) => n.node_type === 'project' && n.deleted_at === null && ancestorsOf(tree, n.id).some((a) => a.id === visionId))
    .sort((a, b) => a.title.localeCompare(b.title));
  return [{ id: vision.id, title: vision.title, whole: true }, ...projects.map((p) => ({ id: p.id, title: p.title, whole: false }))];
}

/** 90 → "1h 30m", 120 → "2h", 45 → "45m". */
export function hm(min: number): string {
  const total = Math.round(min);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

/** What a habit is: a time goal (clocked on a vision or project), a skill (levels / mastery), or a plain habit. */
export function kindOf(habit: Pick<Habit, 'quota_node_id' | 'mastery_target_hours' | 'level_thresholds_hours'>): HabitKind {
  if (habit.quota_node_id) return 'time';
  if (habit.mastery_target_hours != null || habit.level_thresholds_hours.length > 0) return 'skill';
  return 'habit';
}

export const PERIOD_NOUN: Record<StreakMode, string> = {
  daily: 'day', perfect_planned: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year',
};
export const PERIOD_THIS: Record<StreakMode, string> = {
  daily: 'today', perfect_planned: 'today', weekly: 'this week', monthly: 'this month', quarterly: 'this quarter', yearly: 'this year',
};

export type BoardRange = 'week' | '4w' | '3m' | 'year';
export const BOARD_RANGES: readonly { key: BoardRange; label: string; weeks: number }[] = [
  { key: 'week', label: 'This week', weeks: 1 },
  { key: '4w', label: '4 weeks', weeks: 4 },
  { key: '3m', label: '3 months', weeks: 13 },
  { key: 'year', label: 'Year', weeks: 52 },
];
export const rangeWeeks = (range: BoardRange): number => BOARD_RANGES.find((r) => r.key === range)?.weeks ?? 4;
/** A range starts on a Monday and runs to today. */
export const rangeFrom = (range: BoardRange, today: IsoDate): IsoDate => addDays(weekStart(today), -7 * (rangeWeeks(range) - 1));
/** The same number of days just before the range: what "vs before" compares with. */
export function rangeBefore(range: BoardRange, today: IsoDate): { from: IsoDate; to: IsoDate } {
  const from = rangeFrom(range, today);
  const span = daysBetween(from, today) + 1;
  return { from: addDays(from, -span), to: addDays(from, -1) };
}

/** One period of a habit (a day, a week, …): met or not, and how far along. */
export interface PeriodMark {
  start: IsoDate;
  end: IsoDate;
  met: boolean;
  /** The period today falls in (it never counts against the rate until it is over). */
  current: boolean;
  /** The last day it was done on, when it was. */
  doneOn: IsoDate | null;
  /** 0…1 — the best day's progress (a daily target or a daily quota partly clocked). */
  progress: number;
  minutes: number;
}

/**
 * The habit's periods over its history, oldest first — only the days it existed
 * count. A time goal over a week or longer (`quota`, minutes a period) fills by
 * the period's clocked total, not by its best day.
 */
export function periodMarks(history: HabitHistory, mode: StreakMode, today: IsoDate, quota: number | null = null): PeriodMark[] {
  const out: PeriodMark[] = [];
  const now = periodStart(today, mode);
  let cur: PeriodMark | null = null;
  for (const day of history.days) {
    if (!day.active) continue;
    const start = periodStart(day.date, mode);
    if (!cur || cur.start !== start) {
      cur = { start, end: day.date, met: false, current: start === now, doneOn: null, progress: 0, minutes: 0 };
      out.push(cur);
    }
    cur.end = day.date;
    cur.minutes += day.minutes;
    cur.progress = Math.max(cur.progress, day.progress);
    if (day.done) {
      cur.met = true;
      cur.doneOn = day.date;
    }
  }
  if (quota !== null && quota > 0 && !isDailyMode(mode)) {
    for (const m of out) m.progress = m.met ? 1 : Math.min(1, m.minutes / quota);
  }
  return out;
}

/** The first day of the period `n` periods before the one `today` is in. */
export function periodsAgo(today: IsoDate, mode: StreakMode, n: number): IsoDate {
  if (isDailyMode(mode)) return addDays(today, -n);
  if (mode === 'weekly') return addDays(weekStart(today), -7 * n);
  const months = mode === 'monthly' ? n : mode === 'quarterly' ? 3 * n : 12 * n;
  const start = periodStart(today, mode);
  const y = Number(start.slice(0, 4));
  const m = Number(start.slice(5, 7)) - 1 - months;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${yy}-${String(mm + 1).padStart(2, '0')}-01`;
}

/** Periods met / due among those touching [from, to]; an unfinished current period is left out. */
export function rateBetween(marks: readonly PeriodMark[], from: IsoDate, to: IsoDate): { met: number; due: number } {
  let met = 0;
  let due = 0;
  for (const m of marks) {
    if (m.end < from || m.start > to) continue;
    if (m.current && !m.met) continue;
    due += 1;
    if (m.met) met += 1;
  }
  return { met, due };
}

export const ratio = (r: { met: number; due: number }): number | null => (r.due > 0 ? r.met / r.due : null);

export interface BoardHabit {
  mode: StreakMode;
  history: HabitHistory;
  marks: PeriodMark[];
}

/** One point per day of this week, or per week of a longer range: the share of goals met. */
export function trend(habits: readonly BoardHabit[], range: BoardRange, today: IsoDate): number[] {
  const from = rangeFrom(range, today);
  const buckets: [IsoDate, IsoDate][] = [];
  if (range === 'week') for (let d = from; d <= today; d = addDays(d, 1)) buckets.push([d, d]);
  else for (let w = 0; w < rangeWeeks(range); w++) {
    const a = addDays(from, w * 7);
    const b = addDays(a, 6);
    buckets.push([a, b < today ? b : today]);
  }
  const out: number[] = [];
  for (const [a, b] of buckets) {
    let met = 0;
    let due = 0;
    for (const h of habits) {
      const r = rateBetween(h.marks, a, b);
      met += r.met;
      due += r.due;
    }
    out.push(due > 0 ? met / due : (out.at(-1) ?? 0));
  }
  return out;
}

/** Days in [from, to] where every daily habit that existed was done (days with none don't count). */
export function perfectDays(habits: readonly BoardHabit[], from: IsoDate, to: IsoDate): number {
  const daily = habits.filter((h) => isDailyMode(h.mode));
  if (daily.length === 0) return 0;
  const byDay = new Map<IsoDate, { n: number; done: number }>();
  for (const h of daily) {
    for (const d of h.history.days) {
      if (!d.active || d.date < from || d.date > to) continue;
      const c = byDay.get(d.date) ?? { n: 0, done: 0 };
      c.n += 1;
      if (d.done) c.done += 1;
      byDay.set(d.date, c);
    }
  }
  let n = 0;
  for (const c of byDay.values()) if (c.n > 0 && c.done === c.n) n += 1;
  return n;
}

export const minutesBetween = (history: HabitHistory, from: IsoDate, to: IsoDate): number =>
  history.days.reduce((s, d) => s + (d.active && d.date >= from && d.date <= to ? d.minutes : 0), 0);

/** The heatmap's all-habits shade for a day: the average progress of the daily habits that existed. */
export function dayShade(habits: readonly BoardHabit[], date: IsoDate): { progress: number | null; done: number; active: number } {
  let sum = 0;
  let done = 0;
  let active = 0;
  for (const h of habits) {
    if (!isDailyMode(h.mode)) continue;
    const d = h.history.days.find((x) => x.date === date);
    if (!d || !d.active) continue;
    active += 1;
    sum += d.progress;
    if (d.done) done += 1;
  }
  return { progress: active > 0 ? sum / active : null, done, active };
}

/** The last `n` periods, oldest first (for a daily habit: the last `n` days, today last). */
export function lastPeriods(marks: readonly PeriodMark[], n: number): PeriodMark[] {
  return marks.slice(-n);
}

/** Which day a click on a period's mark means: the day it was done, today for the current one, else its last day. */
export function periodTargetDay(m: PeriodMark, today: IsoDate): IsoDate {
  if (m.met && m.doneOn) return m.doneOn;
  return m.current ? today : m.end;
}

/**
 * The check-offs that moving a habit's first day from `from` to a later `to` leaves
 * behind: they are kept, but count nowhere until the day is moved back.
 */
export const leftBehind = (checkedDays: readonly IsoDate[], from: IsoDate, to: IsoDate): IsoDate[] => checkedDays.filter((d) => d >= from && d < to);

export type AttentionFix =
  | { kind: 'quota'; minutes: number }
  | { kind: 'target'; minutes: number }
  | { kind: 'plan' };

export interface Attention {
  habitId: string;
  rate: number;
  why: string;
  fix: AttentionFix;
}

export interface AttentionHabit {
  habitId: string;
  mode: StreakMode;
  marks: PeriodMark[];
  history: HabitHistory;
  /** Minutes a day (daily target), when set. */
  target: number | null;
  /** Minutes per period, for a time goal. */
  quota: number | null;
}

const roundTo = (m: number, step: number) => Math.round(m / step) * step;

/**
 * The habits most worth a look over the last 4 weeks (lowest rate first, 3 at
 * most), each with one fix you can press: a time goal set to what you actually
 * average, a daily target lowered a step, or a session to plan.
 */
export function attention(habits: readonly AttentionHabit[], today: IsoDate): Attention[] {
  const from = addDays(today, -27);
  const out: Attention[] = [];
  for (const h of habits) {
    const r = rateBetween(h.marks, from, today);
    const rate = ratio(r);
    if (rate === null) continue;
    const cur = h.marks.at(-1);
    const noun = PERIOD_NOUN[h.mode];
    if (h.quota !== null && rate < 0.6) {
      const periods = Math.max(1, h.marks.filter((m) => m.end >= from).length);
      const avg = roundTo(minutesBetween(h.history, from, today) / periods, 15);
      if (avg > 0 && avg < h.quota) {
        out.push({ habitId: h.habitId, rate, why: `Met in ${r.met} of ${r.due} ${noun}s. You average ${hm(avg)} a ${noun}.`, fix: { kind: 'quota', minutes: Math.max(15, avg) } });
      } else {
        out.push({ habitId: h.habitId, rate, why: `Met in ${r.met} of ${r.due} ${noun}s.`, fix: { kind: 'plan' } });
      }
    } else if (!isDailyMode(h.mode) && cur && !cur.met) {
      out.push({ habitId: h.habitId, rate, why: `Not yet ${PERIOD_THIS[h.mode]}. Met in ${r.met} of the last ${r.due} ${noun}s.`, fix: { kind: 'plan' } });
    } else if (rate < 0.7) {
      const why = `Done on ${Math.round(rate * 100)}% of days lately.`;
      if (h.target !== null && h.target > 5) out.push({ habitId: h.habitId, rate, why, fix: { kind: 'target', minutes: Math.max(5, h.target - 5) } });
      else out.push({ habitId: h.habitId, rate, why, fix: { kind: 'plan' } });
    }
  }
  return out.sort((a, b) => a.rate - b.rate).slice(0, 3);
}

/** At the last 4 weeks' pace, how many weeks until `nextHours` (null when there is no pace or no next level). */
export function weeksToNext(hours: number, nextHours: number | null, minutesLast4Weeks: number): { pace: number; weeks: number | null } {
  const pace = minutesLast4Weeks / 60 / 4;
  if (nextHours === null || pace <= 0) return { pace, weeks: null };
  return { pace, weeks: Math.max(1, Math.ceil((nextHours - hours) / pace)) };
}

/** An even ladder of levels toward a mastery target: 5%, 25%, 50%, 100% (rounded to 5h, never 0). */
export function evenLadder(mastery: number): number[] {
  const out = [0.05, 0.25, 0.5, 1].map((f) => {
    const v = mastery * f;
    return v >= 10 ? Math.round(v / 5) * 5 : Math.max(1, Math.round(v));
  });
  return [...new Set(out)].sort((a, b) => a - b);
}
