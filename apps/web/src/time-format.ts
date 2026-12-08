/**
 * Per-device 12h / 24h time display preference (`prisms.time.format`).
 *
 * Controls whether times display as 24-hour (`00:00`–`23:00`) or 12-hour
 * (`12:00 am`–`11:00 pm`), including the day-reset hour dropdown in Settings and
 * the topbar clock. Stored per device in localStorage so changes apply
 * immediately without syncing a `user_settings` column.
 */
import { createLocalPref } from './local-pref';
import { clockInZone } from './timezones';

export const TIME_FORMAT_KEY = 'prisms.time.format';

export type TimeFormat = '24h' | '12h';

export const DEFAULT_TIME_FORMAT: TimeFormat = '24h';

export const TIME_FORMATS: readonly { value: TimeFormat; label: string }[] = [
  { value: '24h', label: '24-hour (HH:MM)' },
  { value: '12h', label: '12-hour (H:MM am/pm)' },
];

export const isTimeFormat = (v: string): v is TimeFormat => TIME_FORMATS.some((o) => o.value === v);

/** Format a whole hour + minute pair in 24h (`HH:MM`) or 12h (`H:MM am/pm`). */
export function formatClockTime(hour: number, minute: number, format: TimeFormat = DEFAULT_TIME_FORMAT): string {
  const h = Number.isFinite(hour) ? ((Math.trunc(hour) % 24) + 24) % 24 : 0;
  const m = Number.isFinite(minute) ? ((Math.trunc(minute) % 60) + 60) % 60 : 0;
  const mm = String(m).padStart(2, '0');
  if (format === '12h') {
    const period = h < 12 ? 'am' : 'pm';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${mm} ${period}`;
  }
  return `${String(h).padStart(2, '0')}:${mm}`;
}

/** Format a whole hour 0–23 as `00:00`–`23:00` (24h) or `12:00 am`–`11:00 pm` (12h). */
export function formatHour(hour: number, format: TimeFormat = DEFAULT_TIME_FORMAT): string {
  return formatClockTime(hour, 0, format);
}

/** Split an `HH:MM` wall-clock string into display parts for the given time format. */
export function formatClockParts(
  hhmm: string,
  format: TimeFormat = DEFAULT_TIME_FORMAT,
): { hour: string; minute: string; suffix: string } {
  const [hStr = '0', mStr = '0'] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  const normH = Number.isFinite(h) ? ((Math.trunc(h) % 24) + 24) % 24 : 0;
  const normM = Number.isFinite(m) ? ((Math.trunc(m) % 60) + 60) % 60 : 0;
  const minute = String(normM).padStart(2, '0');
  if (format === '12h') {
    const h12 = normH % 12 === 0 ? 12 : normH % 12;
    return { hour: String(h12), minute, suffix: normH < 12 ? ' am' : ' pm' };
  }
  return { hour: String(normH).padStart(2, '0'), minute, suffix: '' };
}

/** Current wall clock in `tz`, formatted according to `format`. */
export function formatTimeInZone(tz: string, format: TimeFormat = DEFAULT_TIME_FORMAT, at: Date = new Date()): string {
  const { hour, minute, suffix } = formatClockParts(clockInZone(tz, at), format);
  return `${hour}:${minute}${suffix}`;
}

const store = createLocalPref(TIME_FORMAT_KEY, DEFAULT_TIME_FORMAT, isTimeFormat);

export const setTimeFormatPref = store.set;
export const useTimeFormatPref = store.use;
