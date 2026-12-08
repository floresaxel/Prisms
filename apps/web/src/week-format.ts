/**
 * How week numbers are calculated and written: ISO (Mon–Sun) by default, with US
 * (Sun–Sat) as the alternative selected in Settings.
 *
 * Arithmetic runs strictly in UTC over `YYYY-MM-DD` parts so the viewer's local
 * timezone never shifts a day across a week boundary.
 *
 * The preference is per-device (localStorage), matching `due-date-format` and
 * `agenda-range`: it applies the moment it is picked, with nothing to sync and
 * no `user_settings` column behind it. The store is module-level so Settings
 * (which writes it) and Journal / Agenda (which read it) stay in step.
 */
import { useSyncExternalStore } from 'react';

export const WEEK_FORMAT_KEY = 'prisms.week.format';

export type WeekFormat = 'iso' | 'us'; // 'iso' = Mon–Sun ISO week, 'us' = Sun–Sat US week

export const DEFAULT_WEEK_FORMAT: WeekFormat = 'iso';

export const WEEK_FORMATS: readonly { value: WeekFormat; label: string; description: string }[] = [
  { value: 'iso', label: 'ISO (Mon–Sun)', description: 'Weeks start on Monday; week 1 has the year’s first Thursday' },
  { value: 'us', label: 'US (Sun–Sat)', description: 'Weeks start on Sunday; week 1 contains Jan 1' },
];

export const isWeekFormat = (v: string): v is WeekFormat => WEEK_FORMATS.some((o) => o.value === v);

const MS_PER_DAY = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseUtcDate(isoDate: string): Date | null {
  const m = ISO_DATE.exec(isoDate);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d;
}

/**
 * The week-year and 1-based week number containing `isoDate` (`YYYY-MM-DD`).
 *
 * - `'iso'`: Monday–Sunday; the week's Thursday decides which year owns it (ISO-8601).
 * - `'us'`: Sunday–Saturday; week 1 contains Jan 1, so the week's Saturday decides
 *   which year owns it and every Sun–Sat week carries a single week number.
 *
 * Returns `{ year: 0, week: 0 }` for malformed or non-existent dates.
 */
export function weekNumberOf(isoDate: string, format: WeekFormat = DEFAULT_WEEK_FORMAT): { year: number; week: number } {
  const d = parseUtcDate(isoDate);
  if (!d) return { year: 0, week: 0 };

  if (format === 'us') {
    const weekday = d.getUTCDay(); // Sun 0 … Sat 6
    d.setUTCDate(d.getUTCDate() + (6 - weekday)); // Saturday decides the US week-year
  } else {
    const weekday = d.getUTCDay() || 7; // Mon 1 … Sun 7
    d.setUTCDate(d.getUTCDate() + (4 - weekday)); // Thursday decides the ISO week-year
  }

  const year = d.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((d.getTime() - jan1) / MS_PER_DAY / 7) + 1;
  return { year, week };
}

/** Compact week identifier for `isoDate`, e.g. `'W49'`. Returns `''` if unparseable. */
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

// --- the stored preference ------------------------------------------------

const listeners = new Set<() => void>();

/** Read straight through — a primitive snapshot is stable enough for React. */
function readFormat(): WeekFormat {
  try {
    const stored = localStorage.getItem(WEEK_FORMAT_KEY) ?? '';
    return isWeekFormat(stored) ? stored : DEFAULT_WEEK_FORMAT;
  } catch {
    return DEFAULT_WEEK_FORMAT; // no storage (private mode, or a bare Node global)
  }
}

function onStorage(e: StorageEvent): void {
  // key === null is a whole-storage clear, which counts as a change.
  if (e.key !== null && e.key !== WEEK_FORMAT_KEY) return;
  for (const l of [...listeners]) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (listeners.size === 1) window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

export function setWeekFormatPref(format: string): void {
  if (!isWeekFormat(format)) return;
  try {
    localStorage.setItem(WEEK_FORMAT_KEY, format);
  } catch {
    /* best-effort — nothing to fall back to but the default */
  }
  for (const l of [...listeners]) l();
}

/** The live week format. Re-renders its caller when Settings changes it. */
export function useWeekFormatPref(): WeekFormat {
  return useSyncExternalStore(subscribe, readFormat, () => DEFAULT_WEEK_FORMAT);
}
