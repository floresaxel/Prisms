/**
 * What an open note is about: a day, or the week, month or quarter around it. The page
 * stands on a day all the while, so going from one to the other and back loses nothing.
 */
import { addDays, notePeriodStart, periodSpan, quarterOf, stepPeriod, type IsoDate, type NotePeriod } from '@prisms/core';
import { MONTHS, MONTHS_SHORT, weekdayLongOf } from '@prisms/ui/model/agenda-days';
import { periodName, weekFirstDay } from '@prisms/ui/model/journal-periods';
import type { WeekFormat } from '@prisms/ui/model/week-format';

export type NoteScale = 'day' | NotePeriod;

export const NOTE_SCALES: readonly { value: NoteScale; label: string }[] = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' },
];

/** Where the note is stored: its day, or the start of the period that day is in. */
export const noteStart = (scale: NoteScale, date: IsoDate, format: WeekFormat): IsoDate => (scale === 'day' ? date : notePeriodStart(scale, date, weekFirstDay(format)));

/** The day to stand on in the note stored under `start`: today when it is one of its days, else its first. */
export function dayIn(scale: NoteScale, start: IsoDate, today: IsoDate, format: WeekFormat): IsoDate {
  if (scale === 'day') return start;
  const { from, to } = periodSpan(scale, start, weekFirstDay(format));
  return today >= from && today <= to ? today : from;
}

/** The day to stand on `n` notes further on. */
export function stepNote(scale: NoteScale, date: IsoDate, n: number, today: IsoDate, format: WeekFormat): IsoDate {
  if (scale === 'day') return addDays(date, n);
  return dayIn(scale, stepPeriod(scale, noteStart(scale, date, format), n), today, format);
}

/** A page's name in two parts, the second one quieter: "Friday" "1 Jan", "Week 53" "28 Dec – 3 Jan", "Q4" "Oct – Dec 2026". */
export function noteHeading(scale: NoteScale, date: IsoDate, today: IsoDate, format: WeekFormat): { title: string; dim: string } {
  const month = (d: IsoDate) => MONTHS_SHORT[Number(d.slice(5, 7)) - 1]!;
  const day = (d: IsoDate) => `${Number(d.slice(8))} ${month(d)}`;
  if (scale === 'day') {
    const year = date.slice(0, 4) === today.slice(0, 4) ? '' : ` ${date.slice(0, 4)}`;
    return { title: date === today ? 'Today' : weekdayLongOf(date), dim: `${day(date)}${year}` };
  }
  const start = noteStart(scale, date, format);
  const year = start.slice(0, 4);
  if (scale === 'month') return { title: MONTHS[Number(start.slice(5, 7)) - 1]!, dim: year };
  const { from, to } = periodSpan(scale, start, weekFirstDay(format));
  if (scale === 'quarter') return { title: `Q${quarterOf(start)}`, dim: `${month(from)} – ${month(to)} ${year}` };
  // a week over New Year belongs to both years: it says one only when neither is this one
  const far = [from, to].some((d) => d.slice(0, 4) === today.slice(0, 4)) ? '' : ` ${to.slice(0, 4)}`;
  const first = from.slice(0, 7) === to.slice(0, 7) ? String(Number(from.slice(8))) : day(from);
  return { title: periodName('week', start, format), dim: `${first} – ${day(to)}${far}` };
}
