/** Clock times and spans, in the account's time zone and the chosen clock style. */
import { bucketDate, localInstant, type Instant } from '@prisms/core';
import { formatClock, type ClockFormat } from '@prisms/ui/model/clock-format';
import { clockTimeOf } from '@prisms/ui/model/time-log-edit';

export const clockOf = (ms: number, tz: string, format: ClockFormat): string => formatClock(clockTimeOf(ms, tz), format);

/** "9:00", or "9am" / "9:30pm": for places with little room. */
export const shortClock = (ms: number, tz: string, format: ClockFormat): string => shortTime(clockTimeOf(ms, tz), format);

/** The same, for a time of day that is no moment: `HH:MM` → "8pm". */
export function shortTime(hhmm: string, format: ClockFormat): string {
  if (format === '24h') return hhmm.replace(/^0/, '');
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return `${h % 12 === 0 ? 12 : h % 12}${m === 0 ? '' : `:${String(m).padStart(2, '0')}`}${h < 12 ? 'am' : 'pm'}`;
}

/** "9 – 10:30am": the half of the day is said once when both ends share it. */
export function spanText(start: number, end: number, tz: string, format: ClockFormat): string {
  const [a, b] = [shortClock(start, tz, format), shortClock(end, tz, format)];
  if (format === '12h' && a.slice(-2) === b.slice(-2)) return `${a.slice(0, -2)} – ${b}`;
  return `${a} – ${b}`;
}

/** The calendar day (midnight to midnight) an instant falls on. */
export const dateOf = (ms: number, tz: string): string => bucketDate(ms as Instant, 0, tz);

/** `YYYY-MM-DD` + `HH:MM` → the instant. */
export function instantAt(date: string, hhmm: string, tz: string): Instant {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return localInstant(date, h, tz, m);
}
