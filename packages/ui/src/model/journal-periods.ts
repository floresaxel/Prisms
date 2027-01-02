/**
 * How week, month and quarter notes are named, and which days a week has: that
 * follows the week-number setting (week-format.ts), as the calendars do.
 */
import { periodSpan, quarterOf, type IsoDate, type NotePeriod, type PeriodGroup, type WeekFirstDay } from '@prisms/core';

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
