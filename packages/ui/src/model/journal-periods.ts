/**
 * How week, month and quarter notes are named and where they stand in the Journal's
 * list, in both apps. Which days a week has follows the week-number setting
 * (week-format.ts), as the calendars do.
 */
import { filterDayLog, notePeriodStart, periodSpan, quarterOf, type DayLogEntries, type DayLogFilter, type IsoDate, type NotePeriod, type PeriodGroup, type PeriodNote, type WeekFirstDay } from '@prisms/core';

import { daySpanText, MONTHS, weekdayLongOf } from './agenda-days';
import { weekNumberOf, type WeekFormat } from './week-format';

export const weekFirstDay = (format: WeekFormat): WeekFirstDay => (format === 'us' ? 'sunday' : 'monday');

const monthOf = (date: IsoDate): string => MONTHS[Number(date.slice(5, 7)) - 1]!;
const dayMonth = (date: IsoDate): string => `${Number(date.slice(8))} ${monthOf(date)}`;

/** 'Week 53', 'December 2026', 'Q4 2026'. `start` is what the note is stored under. */
export function periodName(period: NotePeriod, start: IsoDate, format: WeekFormat): string {
  if (period === 'week') return `Week ${weekNumberOf(start, format).week}`;
  const year = start.slice(0, 4);
  return period === 'month' ? `${monthOf(start)} ${year}` : `Q${quarterOf(start)} ${year}`;
}

/**
 * The line over an open note: 'Week 53, 28 December to 3 January', 'December 2026',
 * 'Q4 2026, October to December'. A week says its year only when it is not `today`'s.
 */
export function periodCaption(period: NotePeriod, start: IsoDate, format: WeekFormat, today: IsoDate): string {
  const name = periodName(period, start, format);
  if (period === 'month') return name;
  const { from, to } = periodSpan(period, start, weekFirstDay(format));
  if (period === 'quarter') return `${name}, ${monthOf(from)} to ${monthOf(to)}`;
  const first = from.slice(0, 7) === to.slice(0, 7) ? String(Number(from.slice(8))) : dayMonth(from);
  const year = to.slice(0, 4) === today.slice(0, 4) || from.slice(0, 4) === today.slice(0, 4) ? '' : ` ${to.slice(0, 4)}`;
  return `${name}, ${first} to ${dayMonth(to)}${year}`;
}

/** What one part of a period is called in its list of completed work. */
export function periodGroupLabel(group: Pick<PeriodGroup, 'period' | 'start' | 'from' | 'to'>, format: WeekFormat): string {
  if (group.period === 'day') return `${weekdayLongOf(group.start)} ${dayMonth(group.start)}`;
  if (group.period === 'month') return monthOf(group.start);
  return `${periodName('week', group.start, format)}, ${daySpanText(group.from, group.to)}`;
}

/** The notes the Journal's filter keeps. A longer note fits a project or vision when one of its days does. */
export function periodNotesFitting(notes: readonly PeriodNote[], filter: DayLogFilter & { tag: string | null }, logs: ReadonlyMap<IsoDate, DayLogEntries>, format: WeekFormat): PeriodNote[] {
  const { tag, project_id, vision_id } = filter;
  return notes.filter((n) => {
    if (tag !== null && !n.tags.includes(tag)) return false;
    if (project_id === null && vision_id === null) return true;
    const { from, to } = periodSpan(n.period, n.starts_on, weekFirstDay(format));
    for (const [date, log] of logs) if (date >= from && date <= to && filterDayLog(log, { project_id, vision_id }) !== null) return true;
    return false;
  });
}

/**
 * The weeks of `month` ('YYYY-MM') to list, newest first, by their start and each with
 * those of `days` that are in it. A week with a note is there with no day of its own
 * too, and one that runs over two months is in both, as on the calendar.
 */
export function weeksToList<T extends { date: IsoDate }>(month: string, days: readonly T[], noted: Iterable<IsoDate>, format: WeekFormat): [start: IsoDate, days: T[]][] {
  const firstDay = weekFirstDay(format);
  const weeks = new Map<IsoDate, T[]>();
  for (const d of days) {
    const start = notePeriodStart('week', d.date, firstDay);
    const list = weeks.get(start);
    if (list) list.push(d);
    else weeks.set(start, [d]);
  }
  for (const start of noted) {
    const { from, to } = periodSpan('week', start, firstDay);
    if ((from.slice(0, 7) === month || to.slice(0, 7) === month) && !weeks.has(start)) weeks.set(start, []);
  }
  return [...weeks].sort(([a], [b]) => (a < b ? 1 : -1));
}
