/**
 * Week, month and quarter notes: which stretch of days a note is about, and what was
 * completed in it.
 *
 * A note is stored under the period's START: the 1st of a month or of a quarter, and
 * for a week its MONDAY. Weeks begin on Monday or on Sunday depending on a setting of
 * the device, but both of them hold the same Monday, so a week's note stays the
 * week's note when that setting changes: only the days listed under it move by one.
 *
 * What was completed is DERIVED from the day logs (day-log.ts) and never stored, like
 * the day log itself. It holds completions alone: no clocked time, no schedule, no breaks.
 * PURE: no clock, no IO.
 */
import type { NotePeriod } from '../domain/entities';
import type { IsoDate } from '../domain/primitives';
import { addDays, monthStart, quarterStart, weekStart } from '../time/dates';
import { DAY_LOG_SEPARATOR, renderCompletedLine, type DayLogCompletedEntry, type DayLogEntries } from './day-log';

/** The day weeks begin on. */
export type WeekFirstDay = 'monday' | 'sunday';

/** The 1st of the month `months` after the month `date` is in. */
function firstOfMonth(date: IsoDate, months: number): IsoDate {
  const m = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 + months;
  return `${String(Math.floor(m / 12)).padStart(4, '0')}-${String((m % 12) + 1).padStart(2, '0')}-01`;
}

/** 1 to 4. */
export const quarterOf = (date: IsoDate): number => Math.ceil(Number(date.slice(5, 7)) / 3);

/** The start a note about the period `date` is in is stored under. */
export function notePeriodStart(period: NotePeriod, date: IsoDate, firstDay: WeekFirstDay = 'monday'): IsoDate {
  if (period === 'month') return monthStart(date);
  if (period === 'quarter') return quarterStart(date);
  // a Sunday that begins its week is the day before that week's Monday
  return weekStart(firstDay === 'sunday' ? addDays(date, 1) : date);
}

/** True when a note of this kind can be stored under `date`. */
export const isPeriodStart = (period: NotePeriod, date: IsoDate): boolean => notePeriodStart(period, date) === date;

/** The first and the last day of the period stored under `start`. */
export function periodSpan(period: NotePeriod, start: IsoDate, firstDay: WeekFirstDay = 'monday'): { from: IsoDate; to: IsoDate } {
  if (period === 'week') {
    const from = firstDay === 'sunday' ? addDays(start, -1) : start;
    return { from, to: addDays(from, 6) };
  }
  return { from: start, to: addDays(firstOfMonth(start, period === 'month' ? 1 : 3), -1) };
}

/** The start of the period `n` periods after the one stored under `start`. */
export function stepPeriod(period: NotePeriod, start: IsoDate, n: number): IsoDate {
  return period === 'week' ? addDays(start, 7 * n) : firstOfMonth(start, (period === 'month' ? 1 : 3) * n);
}

// --- what was completed ----------------------------------------------------------

/** Something completed, with the day it is filed under (its day-log day). */
export interface PeriodCompletion extends DayLogCompletedEntry {
  date: IsoDate;
}

/** One part of a period: a day of a week, a week of a month, a month of a quarter. */
export interface PeriodGroup {
  period: 'day' | 'week' | 'month';
  /** The day itself, or the start the part's own note is stored under. */
  start: IsoDate;
  /** Its days, cut to the period they are listed in. */
  from: IsoDate;
  to: IsoDate;
  completed: PeriodCompletion[];
  /** Completions the day logs left out (more than a day's log holds). */
  more: number;
}

export interface PeriodLog {
  from: IsoDate;
  to: IsoDate;
  /** The parts something was completed in, oldest first. */
  groups: PeriodGroup[];
  /** How many were completed: what was dropped as no longer needed is listed, not counted. */
  count: number;
}

const PART = { week: 'day', month: 'week', quarter: 'month' } as const;

/**
 * What was completed in the period stored under `start`, read from the day logs, or
 * null when nothing was. A week lists its days, a month its weeks, a quarter its months.
 */
export function computePeriodLog(
  logs: ReadonlyMap<IsoDate, DayLogEntries>,
  period: NotePeriod,
  start: IsoDate,
  firstDay: WeekFirstDay = 'monday',
): PeriodLog | null {
  const { from, to } = periodSpan(period, start, firstDay);
  const part = PART[period];
  const groups: PeriodGroup[] = [];
  let count = 0;
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const log = logs.get(date);
    const more = log?.truncated?.completed ?? 0;
    if (!log || (log.completed.length === 0 && more === 0)) continue;
    const partStart = part === 'day' ? date : notePeriodStart(part, date, firstDay);
    let group = groups.at(-1);
    if (group?.start !== partStart) {
      const span = part === 'day' ? { from: date, to: date } : periodSpan(part, partStart, firstDay);
      group = { period: part, start: partStart, from: span.from < from ? from : span.from, to: span.to > to ? to : span.to, completed: [], more: 0 };
      groups.push(group);
    }
    for (const entry of log.completed) {
      group.completed.push({ ...entry, date });
      if (entry.disposition !== 'obsolete') count += 1;
    }
    group.more += more;
    count += more;
  }
  return groups.length === 0 ? null : { from, to, groups, count };
}

// --- as markdown -------------------------------------------------------------------

/**
 * A period note's export: its text VERBATIM, then what was completed, under the days
 * (or weeks, or months) `label` names. The `composeDayMarkdown` of these notes.
 */
export function composePeriodMarkdown(
  content: string,
  log: PeriodLog | null | undefined,
  label: (group: PeriodGroup) => string,
  options: { timezone?: string | null } = {},
): string {
  if (!log) return content;
  const lines = ['### Completed'];
  for (const group of log.groups) {
    lines.push('', `**${label(group)}**`, '');
    for (const c of group.completed) {
      const line = renderCompletedLine(c, options.timezone);
      lines.push(group.period === 'day' ? `- ${line}` : `- ${c.date} ${line}`);
    }
    if (group.more > 0) lines.push(`- +${group.more} more`);
  }
  const section = `${lines.join('\n')}\n`;
  return content.length === 0 ? section : `${content}${DAY_LOG_SEPARATOR}${section}`;
}
