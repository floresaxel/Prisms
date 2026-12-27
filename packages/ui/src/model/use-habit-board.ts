/**
 * Habits & Skills: every habit with its history and periods, and the range's
 * numbers for the metrics band. Reads one window of history long enough for the
 * range and the range before it, the consistency map and each card's last seven
 * periods (a quarterly habit's seven quarters at most).
 */
import { useMemo } from 'react';

import { addDays, periodStart, weekStart, type HabitDay, type HabitHistory, type Instant, type IsoDate } from '@prisms/core';
import { useFactContext, useHabitHistory, type HabitView } from '../index';

import {
  isDailyMode,
  kindOf,
  minutesBetween,
  periodMarks,
  periodsAgo,
  rangeBefore,
  rangeFrom,
  rateBetween,
  ratio,
  trend,
  type BoardRange,
  type HabitKind,
  type PeriodMark,
  type StreakMode,
} from './habit-board';
import { useVisionHex, type VisionHexOf } from './vision-colour';

export interface BoardEntry {
  id: string;
  view: HabitView;
  history: HabitHistory;
  kind: HabitKind;
  mode: StreakMode;
  marks: PeriodMark[];
  /** The vision's colour. */
  hex: string;
  /** The current period is met. */
  met: boolean;
  /** How far along the current period is, 0…1. */
  progress: number;
  /** Minutes a day that check it off by the clock, when set. */
  target: number | null;
  /** Minutes a period, for a time goal. */
  quota: number | null;
}

export interface BoardSummary {
  daily: { done: number; n: number };
  /** Habits on a longer period (a week, a month…) not met yet this period. */
  open: BoardEntry[];
  /** Habits whose current period is not met. */
  todo: number;
  rate: number | null;
  prevRate: number | null;
  met: number;
  due: number;
  series: number[];
  top: BoardEntry | null;
  onStreak: number;
  bestEver: number;
  minutes: number;
  prevMinutes: number;
  byHabit: { entry: BoardEntry; minutes: number }[];
}

/** The map's weeks: half a year, the whole year for the Year range. */
export const mapWeeksFor = (range: BoardRange): number => (range === 'year' ? 52 : 26);

function boardEntry(view: HabitView, history: HabitHistory, today: IsoDate, hexOf: VisionHexOf): BoardEntry {
  const h = view.habit;
  const quota = h.quota_node_id && h.quota_minutes ? h.quota_minutes : null;
  const marks = periodMarks(history, h.streak_mode, today, quota);
  const cur = marks.at(-1);
  const met = view.quota ? view.quota.met : view.checkedThisPeriod || view.doneToday || (cur?.current === true && cur.met);
  const progress = met ? 1 : view.quota ? view.quota.fill : (view.ringFill ?? 0);
  return {
    id: h.id,
    view,
    history,
    kind: kindOf(h),
    mode: h.streak_mode,
    marks,
    hex: hexOf(h.vision_id) ?? 'var(--px-accent)',
    met,
    progress,
    target: quota === null ? h.daily_target_minutes : null,
    quota,
  };
}

export interface DayHabit {
  entry: BoardEntry;
  day: HabitDay;
  /** The period (day, week, month…) the day is in. */
  mark: PeriodMark | null;
  met: boolean;
  /** 0…1 of that period's goal. */
  progress: number;
}

/**
 * The habits as they stood on one day, for the journal's day log: a daily habit by
 * the day itself, a longer one by the period the day is in. Only habits that
 * existed then; none for a day still to come.
 */
export function useDayHabits(now: Instant, date: IsoDate): DayHabit[] {
  const today = useFactContext().today(now);
  const hexOf = useVisionHex();
  // wide enough for the longest period the day can be in, and for a week over New Year
  const from = [periodStart(date, 'yearly'), weekStart(date)].sort()[0]!;
  const to = [today, [`${date.slice(0, 4)}-12-31`, addDays(weekStart(date), 6)].sort()[1]!].sort()[0]!;
  const { histories } = useHabitHistory(now, from, to);
  return useMemo(() => {
    if (date > today) return [];
    const out: DayHabit[] = [];
    for (const { view, history } of histories) {
      const day = history.days.find((d) => d.date === date);
      if (!day?.active) continue;
      const entry = boardEntry(view, history, today, hexOf);
      const mark = entry.marks.find((m) => date >= m.start && date <= m.end) ?? null;
      const daily = isDailyMode(entry.mode);
      // today's own numbers include the running timer
      const live = date === today;
      const met = live ? entry.met : daily ? day.done : (mark?.met ?? false);
      out.push({ entry, day, mark, met, progress: met ? 1 : live ? entry.progress : daily ? day.progress : (mark?.progress ?? 0) });
    }
    return out;
  }, [histories, date, today, hexOf]);
}

export function useHabitBoard(now: Instant, range: BoardRange) {
  const fact = useFactContext();
  const today = fact.today(now);
  const hexOf = useVisionHex();
  const before = rangeBefore(range, today);
  const mapFrom = addDays(weekStart(today), -7 * (mapWeeksFor(range) - 1));
  const earliest = [before.from, periodsAgo(today, 'quarterly', 6), mapFrom].sort()[0]!;
  const { histories, totalMinutesByDay } = useHabitHistory(now, earliest, today);

  const entries = useMemo<BoardEntry[]>(
    () =>
      histories.map(({ view, history }) => boardEntry(view, history, today, hexOf)),
    [histories, today, hexOf],
  );

  const summary = useMemo<BoardSummary>(() => {
    const from = rangeFrom(range, today);
    const daily = entries.filter((e) => isDailyMode(e.mode));
    let met = 0;
    let due = 0;
    let pMet = 0;
    let pDue = 0;
    for (const e of entries) {
      const r = rateBetween(e.marks, from, today);
      met += r.met;
      due += r.due;
      const p = rateBetween(e.marks, before.from, before.to);
      pMet += p.met;
      pDue += p.due;
    }
    let minutes = 0;
    let prevMinutes = 0;
    for (const [d, m] of totalMinutesByDay) {
      if (d >= from && d <= today) minutes += m;
      else if (d >= before.from && d <= before.to) prevMinutes += m;
    }
    const byStreak = [...entries].sort((a, b) => b.view.streak.current - a.view.streak.current);
    return {
      daily: { done: daily.filter((e) => e.met).length, n: daily.length },
      open: entries.filter((e) => !isDailyMode(e.mode) && !e.met),
      todo: entries.filter((e) => !e.met).length,
      rate: ratio({ met, due }),
      prevRate: ratio({ met: pMet, due: pDue }),
      met,
      due,
      series: trend(entries, range, today),
      top: byStreak[0] ?? null,
      onStreak: entries.filter((e) => e.view.streak.current >= 3).length,
      bestEver: entries.reduce((m, e) => Math.max(m, e.view.streak.longest), 0),
      minutes,
      prevMinutes,
      byHabit: entries
        .map((entry) => ({ entry, minutes: minutesBetween(entry.history, from, today) }))
        .filter((x) => x.minutes > 0)
        .sort((a, b) => b.minutes - a.minutes),
    };
  }, [entries, range, today, before.from, before.to, totalMinutesByDay]);

  return { today, entries, summary, totalMinutesByDay };
}

/** A day of one habit, as the map and the strips draw it. */
export function dayOf(entry: BoardEntry, date: IsoDate) {
  return entry.history.days.find((d) => d.date === date);
}
