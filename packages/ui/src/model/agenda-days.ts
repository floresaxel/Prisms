/**
 * The day-level facts the Agenda shows beside and under its calendar: how full
 * a day is (its planned work against its working hours), where its free gaps
 * are, the first free slot a task dropped on a month day takes, and the weeks a
 * month lays out. Pure, so it is tested without a browser — the screen hands it
 * a day's blocks and the Settings hours and renders what comes back.
 */
import { addDays, allDayDates, daysBetween, expandWindows, localInstant, type Instant, type Interval, type NamedWindow } from '@prisms/core';
import type { AgendaBlock } from '../index';

import { mergeIntervals } from './agenda-fit';
import type { WeekFormat } from './week-format';

const MIN = 60_000;

/** How full a day is. */
export interface DayLoad {
  /** Minutes of committed work on the day (tasks and timeblocks, overlaps counted once; not breaks, not blocked time). */
  planned: number;
  /** Minutes of the day's working hours (the Settings windows). */
  cap: number;
  /** planned ÷ cap; 1 when there is work on a day with no hours; 0 on a day off. */
  ratio: number;
  /** More planned than the day has hours. */
  over: boolean;
  /** A blocking all-day timeblock: the day is off. */
  off: boolean;
}

/** The day's own stretch, its local midnight to the next. */
export function dayBounds(date: string, tz: string): Interval {
  return { start: localInstant(date, 0, tz), end: localInstant(addDays(date, 1), 0, tz) };
}

/** The day's working hours (Settings windows), merged, inside the day. */
export function dayHours(date: string, windows: readonly NamedWindow[], tz: string): Interval[] {
  const { start, end } = dayBounds(date, tz);
  return mergeIntervals(expandWindows(windows, tz, { from: start as Instant, to: end as Instant }));
}

/** A placed block that takes up time: committed, current, on the hours (not all day). */
const takesTime = (b: AgendaBlock): boolean => b.status === 'committed' && !b.superseded && !b.allDay;

/** `a` with every stretch of `b` cut out. Both sorted and merged. */
function subtract(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  let j = 0;
  for (const span of a) {
    let s = span.start;
    while (j < b.length && b[j]!.end <= s) j++;
    let k = j;
    while (k < b.length && b[k]!.start < span.end) {
      if (b[k]!.start > s) out.push({ start: s, end: b[k]!.start });
      s = Math.max(s, b[k]!.end);
      k++;
    }
    if (s < span.end) out.push({ start: s, end: span.end });
  }
  return out;
}

const minutesOf = (spans: readonly Interval[]): number => spans.reduce((sum, s) => sum + (s.end - s.start), 0) / MIN;

/** A blocking non-focus timeblock (commute, appointment, day off) — never work time. Focus Time is work even when blocking. */
export const isBlockedOff = (b: Pick<AgendaBlock, 'blockKind' | 'blocksOthers' | 'focusTasks'>): boolean =>
  b.blockKind === 'timeblock' && b.blocksOthers && b.focusTasks == null;

/**
 * How full `date` is: `timed` are its timed blocks, `allDay` its all-day items
 * (both as the screen buckets them), `windows` the Settings hours.
 */
export function dayLoad(date: string, timed: readonly AgendaBlock[], allDay: readonly AgendaBlock[], windows: readonly NamedWindow[], tz: string): DayLoad {
  const day = dayBounds(date, tz);
  const off = allDay.some((b) => b.status === 'committed' && !b.superseded && isBlockedOff(b));
  const work = mergeIntervals(
    timed
      // blocked time (a commute, a doctor's visit) is not work: it neither counts as planned nor fills the pentagon
      .filter((b) => takesTime(b) && b.blockKind !== 'break' && !isBlockedOff(b))
      .map((b) => ({ start: Math.max(b.startsAt, day.start), end: Math.min(b.endsAt, day.end) }))
      .filter((s) => s.end > s.start),
  );
  const planned = Math.round(minutesOf(work));
  const cap = Math.round(minutesOf(dayHours(date, windows, tz)));
  const ratio = off ? 0 : cap > 0 ? planned / cap : planned > 0 ? 1 : 0;
  return { planned, cap, ratio, over: !off && cap > 0 && planned > cap, off };
}

export interface FreeGapOptions {
  /** Nothing before this (now, on today): the gap starts at the next snap line after it. */
  from?: number;
  /** The snap grid, in minutes: a gap cut short by `from` starts on it. */
  snapMin?: number;
  /** Shorter gaps are not worth showing. */
  minMin?: number;
}

/**
 * The stretches of `date`'s working hours with nothing placed in them (breaks
 * and blocked-off time count as placed), at least `minMin` long.
 */
export function freeGaps(date: string, timed: readonly AgendaBlock[], windows: readonly NamedWindow[], tz: string, opts: FreeGapOptions = {}): Interval[] {
  const { from, snapMin = 15, minMin = 30 } = opts;
  const day = dayBounds(date, tz);
  const busy = mergeIntervals(timed.filter(takesTime).map((b) => ({ start: b.startsAt, end: b.endsAt })));
  let gaps = subtract(dayHours(date, windows, tz), busy);
  if (from !== undefined && from > day.start) {
    const step = snapMin * MIN;
    const floor = day.start + Math.ceil((from - day.start) / step) * step;
    gaps = gaps.map((g) => ({ start: Math.max(g.start, floor), end: g.end }));
  }
  return gaps.filter((g) => g.end - g.start >= minMin * MIN);
}

/** Where a task `durationMin` long dropped on `date` goes: the start of the first gap it fits, or null. */
export function firstFreeStart(date: string, durationMin: number, timed: readonly AgendaBlock[], windows: readonly NamedWindow[], tz: string, opts: Omit<FreeGapOptions, 'minMin'> = {}): number | null {
  const gap = freeGaps(date, timed, windows, tz, { ...opts, minMin: durationMin }).at(0);
  return gap ? gap.start : null;
}

// --- all-day items over several days ---------------------------------------

/** An all-day item and the calendar days it runs over. */
export interface AllDaySlot {
  block: AgendaBlock;
  /** Its first and last date (the same for one day). */
  first: string;
  last: string;
  /** How many days that is. */
  days: number;
}

export function allDaySlot(block: AgendaBlock, tz: string): AllDaySlot {
  const dates = allDayDates(block.startsAt, block.endsAt, tz);
  return { block, first: dates[0]!, last: dates.at(-1)!, days: dates.length };
}

/**
 * Each date's all-day items by row, one bar a row: an item keeps its row on
 * every day it runs over, so its bar goes straight across, and a day with
 * nothing in a row holds a null there. Items take the first row free from their
 * first day on; of those starting together the longest is on top, then by title.
 * `shown`: only these days (in order, side by side), packed for themselves, so a
 * bar carrying on from the week before leaves no gap over it for one that ended there.
 */
export function allDayRows(blocks: readonly AgendaBlock[], tz: string, shown?: readonly string[]): Map<string, (AllDaySlot | null)[]> {
  const start = shown?.[0];
  const end = shown?.at(-1);
  const inView = (date: string) => (start === undefined || date >= start) && (end === undefined || date <= end);
  const slots = blocks
    .map((b) => allDaySlot(b, tz))
    .filter((s) => (start === undefined || s.last >= start) && (end === undefined || s.first <= end))
    .sort((a, b) => a.first.localeCompare(b.first) || b.days - a.days || a.block.title.localeCompare(b.block.title));
  const rows = new Map<string, (AllDaySlot | null)[]>();
  /** The last date each row is taken through. */
  const until: string[] = [];
  for (const s of slots) {
    let row = until.findIndex((d) => d < s.first);
    if (row < 0) row = until.length;
    until[row] = s.last;
    for (let i = 0; i < s.days; i++) {
      const date = addDays(s.first, i);
      if (!inView(date)) continue;
      const day = rows.get(date) ?? [];
      while (day.length <= row) day.push(null);
      day[row] = s;
      rows.set(date, day);
    }
  }
  return rows;
}

/** The first row free on every one of `dates`. */
export function freeAllDayRow(rows: ReadonlyMap<string, readonly (AllDaySlot | null)[]>, dates: readonly string[]): number {
  let row = 0;
  while (dates.some((d) => rows.get(d)?.[row])) row++;
  return row;
}

/** The stretch of a bar drawn across a row of days: which day of it this is, of how many, and whether it goes on past either end. */
export interface AllDayRun {
  at: number;
  of: number;
  before: boolean;
  after: boolean;
}

/** `shown`: the days side by side, in order, `date` among them. */
export function allDayRun(slot: Pick<AllDaySlot, 'first' | 'last'>, date: string, shown: readonly string[]): AllDayRun {
  const start = shown[0] ?? date;
  const end = shown.at(-1) ?? date;
  const from = slot.first < start ? start : slot.first;
  const to = slot.last > end ? end : slot.last;
  return { at: daysBetween(from, date), of: daysBetween(from, to) + 1, before: slot.first < from, after: slot.last > to };
}

// --- weeks and months -----------------------------------------------------

/** The first day of `date`'s week: Monday (ISO) or Sunday (US). */
export function weekStartOf(date: string, format: WeekFormat): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // Sun 0 … Sat 6
  return addDays(date, -(format === 'us' ? dow : (dow + 6) % 7));
}

/** The first of the month `n` months after `date`'s. */
export function addMonths(date: string, n: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${yy}-${String(mm + 1).padStart(2, '0')}-01`;
}

/** The weeks a month view of `date`'s month lays out: whole weeks, from the one holding the 1st to the one holding the last day. */
export function monthWeeks(date: string, format: WeekFormat): string[][] {
  const first = `${date.slice(0, 7)}-01`;
  const next = addMonths(first, 1);
  const weeks: string[][] = [];
  for (let d = weekStartOf(first, format); d < next; d = addDays(d, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(d, i)));
  }
  return weeks;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3));

/** The weekday names a week's columns carry, in order. */
export const weekdayLabels = (format: WeekFormat): string[] => (format === 'us' ? WEEKDAYS : [...WEEKDAYS.slice(1), WEEKDAYS[0]!]);

export const weekdayOf = (date: string): string => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
export const weekdayLongOf = (date: string): string => WEEKDAYS_LONG[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
export const isWeekend = (date: string): boolean => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 || d === 6;
};

/** "Thu 21", or "Thu 21 – Sat 23" for several days. */
export const daySpanText = (first: string, last: string): string => {
  const day = (d: string) => `${weekdayOf(d)} ${Number(d.slice(8))}`;
  return first === last ? day(first) : `${day(first)} – ${day(last)}`;
};

/** 45 → "45m", 90 → "1h 30m", 120 → "2h". */
export function fmtDuration(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r === 0 ? `${h}h` : `${h}h ${r}m`;
}
