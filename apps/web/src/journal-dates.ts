/** How the Journal writes its days and months. Parsed as UTC, so a label never drifts a day. */
import { formatNoteDate, type NoteDateFormat } from './note-date-format';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

const dow = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();

/** 'YYYY-MM' → 'July 2026'. */
export function monthLabel(month: string): string {
  return `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

/** The month `step` months from `month` ('YYYY-MM'). */
export function stepMonth(month: string, step: number): string {
  const m = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + step;
  return `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`;
}

/** '2026-12-21' → 'Monday 21 December'. */
export function longDate(date: string): string {
  return `${DAYS[dow(date)]} ${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
}

/** '2026-12-21' → 'Mon 21', with its month when the list around it does not say it: 'Mon 21 Dec'. */
export function dayLabel(date: string, withMonth = false): string {
  const day = `${DAYS[dow(date)]!.slice(0, 3)} ${Number(date.slice(8))}`;
  return withMonth ? `${day} ${MONTHS[Number(date.slice(5, 7)) - 1]!.slice(0, 3)}` : day;
}

/**
 * The line over an open note. The default format is written out in full here, with
 * the year only when it is not this one; a format picked in Settings is used as it is.
 */
export function sheetDate(date: string, format: NoteDateFormat, today: string): string {
  const text = format !== 'long' ? formatNoteDate(date, format) : date.slice(0, 4) === today.slice(0, 4) ? longDate(date) : `${longDate(date)} ${date.slice(0, 4)}`;
  return date === today ? `${text}, today` : text;
}
