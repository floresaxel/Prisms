/**
 * Pure civil-date helpers over 'YYYY-MM-DD' strings.
 *
 * All arithmetic happens on UTC components of synthetic Date objects — no
 * timezone is involved (zone-aware math lives in bucket.ts). ISO date strings
 * compare chronologically with plain `<`/`>`.
 */
import type { IsoDate } from '../domain/primitives';

const MS_PER_DAY = 86_400_000;

/** The names of the days asked about, by their number since 1970-01-01. */
const dayNames = new Map<number, IsoDate>();
/** Fifty years of days; past it the names are forgotten and made again. */
const DAY_NAMES_CAP = 20_000;

/** 'YYYY-MM-DD' of the `day`th UTC day since 1970-01-01. Made once per day: screens ask by the thousand. */
export function isoDateOfDay(day: number): IsoDate {
  let name = dayNames.get(day);
  if (name === undefined) {
    const date = new Date(day * MS_PER_DAY);
    const y = String(date.getUTCFullYear()).padStart(4, '0');
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = String(date.getUTCDate()).padStart(2, '0');
    name = `${y}-${m}-${d}`;
    if (dayNames.size >= DAY_NAMES_CAP) dayNames.clear();
    dayNames.set(day, name);
  }
  return name;
}

/** The dates read, the other way round. */
const dayStarts = new Map<IsoDate, number>();

export function isoDateToUtcMs(date: IsoDate): number {
  const known = dayStarts.get(date);
  if (known !== undefined) return known;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new TypeError(`isoDateToUtcMs: malformed date "${date}"`);
  }
  const ms = Date.UTC(year, month - 1, day);
  if (dayStarts.size >= DAY_NAMES_CAP) dayStarts.clear();
  dayStarts.set(date, ms);
  return ms;
}

/** 0000-01-01 … 9999-12-31: the days `toISOString` names with ten characters. */
const FIRST_NAMED_MS = -62_167_219_200_000;
const AFTER_NAMED_MS = 253_402_300_800_000;

export function utcMsToIsoDate(ms: number): IsoDate {
  if (ms >= FIRST_NAMED_MS && ms < AFTER_NAMED_MS) return isoDateOfDay(Math.floor(Math.trunc(ms) / MS_PER_DAY));
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return utcMsToIsoDate(isoDateToUtcMs(date) + days * MS_PER_DAY);
}

/** Whole days from `a` to `b` (positive when b is later). */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round((isoDateToUtcMs(b) - isoDateToUtcMs(a)) / MS_PER_DAY);
}

/** 0 = Monday … 6 = Sunday. */
export function dayOfWeekMonday0(date: IsoDate): number {
  return weekdayOf(isoDateToUtcMs(date) / MS_PER_DAY);
}

/** 0 = Monday … 6 = Sunday, of a day by its number (day 0, 1970-01-01, was a Thursday). */
const weekdayOf = (day: number): number => (((day + 3) % 7) + 7) % 7;

/** Monday of the week containing `date`. */
export function weekStart(date: IsoDate): IsoDate {
  const ms = isoDateToUtcMs(date);
  return utcMsToIsoDate(ms - weekdayOf(ms / MS_PER_DAY) * MS_PER_DAY);
}

export function monthStart(date: IsoDate): IsoDate {
  return `${date.slice(0, 7)}-01`;
}

export function quarterStart(date: IsoDate): IsoDate {
  const month = Number(date.slice(5, 7));
  const quarterMonth = month - ((month - 1) % 3);
  return `${date.slice(0, 4)}-${String(quarterMonth).padStart(2, '0')}-01`;
}

export function yearStart(date: IsoDate): IsoDate {
  return `${date.slice(0, 4)}-01-01`;
}
