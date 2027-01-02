/**
 * Per-device week numbering format preference (`prisms.week.format`).
 *
 * Supports ISO-8601 weeks (Mon–Sun; week 1 contains the year's first Thursday)
 * and US weeks (Sun–Sat; week 1 contains Jan 1). All calendar arithmetic runs in
 * UTC so the viewer's local timezone never shifts a civil date across a day
 * boundary.
 */
import { createLocalPref } from './local-pref';

export const WEEK_FORMAT_KEY = 'prisms.week.format';

export type WeekFormat = 'iso' | 'us'; // 'iso' = Mon–Sun ISO week, 'us' = Sun–Sat US week

export const DEFAULT_WEEK_FORMAT: WeekFormat = 'iso';

export const WEEK_FORMATS: readonly { value: WeekFormat; label: string; description: string }[] = [
  { value: 'iso', label: 'ISO (Mon–Sun)', description: 'Weeks start on Monday; week 1 has the year’s first Thursday' },
  { value: 'us', label: 'US (Sun–Sat)', description: 'Weeks start on Sunday; week 1 contains Jan 1' },
];

export const isWeekFormat = (v: string): v is WeekFormat => WEEK_FORMATS.some((o) => o.value === v);

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

function parseIsoDate(isoDate: string): Date | null {
  const m = ISO_DATE.exec(isoDate);
  if (!m) return null;
  const y = Number(m[1]);
  const month = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, month - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

/**
 * Week-numbering `{ year, week }` for a `YYYY-MM-DD` date.
 *
 * In ISO mode, a week's Thursday determines its year (Mon–Sun).
 * In US mode, a week's Saturday determines its year (Sun–Sat, so week 1 always contains Jan 1).
 * Returns `{ year: 0, week: 0 }` for malformed or impossible calendar dates.
 */
export function weekNumberOf(isoDate: string, format: WeekFormat = DEFAULT_WEEK_FORMAT): { year: number; week: number } {
  const anchor = parseIsoDate(isoDate);
  if (!anchor) return { year: 0, week: 0 };

  if (format === 'us') {
    const weekday = anchor.getUTCDay(); // Sun 0 .. Sat 6
    anchor.setUTCDate(anchor.getUTCDate() + (6 - weekday)); // Saturday of this week
  } else {
    const weekday = anchor.getUTCDay() || 7; // Mon 1 .. Sun 7
    anchor.setUTCDate(anchor.getUTCDate() + (4 - weekday)); // Thursday of this week
  }

  const year = anchor.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const daysSinceJan1 = Math.round((anchor.getTime() - jan1) / MS_PER_DAY);
  return { year, week: Math.floor(daysSinceJan1 / 7) + 1 };
}

/** Compact week badge for a `YYYY-MM-DD` date, e.g. `'W49'`. Returns `''` for invalid dates. */
export function formatWeekNumber(isoDate: string, format: WeekFormat = DEFAULT_WEEK_FORMAT): string {
  const { week } = weekNumberOf(isoDate, format);
  return week > 0 ? `W${week}` : '';
}

/**
 * Compact week range identifier for an inclusive `from`–`to` span (`'W49'` when
 * both ends fall in the same week, `'W49–W50'` when they span multiple weeks).
 */
export function formatWeekRange(from: string, to: string, format: WeekFormat = DEFAULT_WEEK_FORMAT): string {
  const a = weekNumberOf(from, format);
  const b = weekNumberOf(to, format);
  if (a.week <= 0 || b.week <= 0) return '';
  if (a.year === b.year && a.week === b.week) return `W${a.week}`;
  return `W${a.week}–W${b.week}`;
}

const store = createLocalPref(WEEK_FORMAT_KEY, DEFAULT_WEEK_FORMAT, isWeekFormat);

export const readWeekFormatPref = store.read;
export const setWeekFormatPref = store.set;
export const useWeekFormatPref = store.use;
