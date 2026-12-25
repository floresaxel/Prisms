/**
 * Day bucketing (ARCHITECTURE.md §7.2): `bucketDate(ts) = date(ts − day_reset_hour)`
 * in the user's timezone. Every "today/daily" computation MUST go through this.
 *
 * Semantics: the user's day flips at exactly `day_reset_hour:00` LOCAL WALL
 * TIME. We read the instant's wall-clock components in the user's zone; if
 * the local hour is `>= day_reset_hour` the bucket is that local date,
 * otherwise the previous calendar date. Interpreting the spec formula in
 * wall time (rather than subtracting absolute hours from the instant) keeps
 * the boundary at 04:00 local even on DST transition days, where an
 * absolute-time subtraction would shift it by the DST delta.
 *
 * Uses Intl (ECMA-402) for IANA timezone data — available on Node ≥ 20,
 * evergreen browsers, and Hermes; deterministic for a given instant/zone.
 */
import type { IsoDate, IsoDateTime } from '../domain/primitives';
import { toEpochMillis, type EpochMillis } from './instant';

const MS_PER_DAY = 86_400_000;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function tzFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;
  // Throws RangeError for unknown zones — a contract violation, not a domain error.
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  formatterCache.set(timeZone, formatter);
  return formatter;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** What the clocks in `timeZone` show at an instant, asked of Intl. */
function readParts(ms: EpochMillis, timeZone: string): LocalParts {
  const parts = tzFormatter(timeZone).formatToParts(new Date(ms));
  let year = -1;
  let month = -1;
  let day = -1;
  let hour = -1;
  let minute = -1;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    switch (p.type) {
      case 'year':
        year = Number(p.value);
        break;
      case 'month':
        month = Number(p.value);
        break;
      case 'day':
        day = Number(p.value);
        break;
      case 'hour':
        hour = Number(p.value);
        break;
      case 'minute':
        minute = Number(p.value);
        break;
    }
  }
  if (year < 0 || month < 0 || day < 0 || hour < 0 || minute < 0) {
    throw new TypeError('bucketDate: missing date/time part');
  }
  return { year, month, day, hour, minute };
}

/** Until January 1972 a zone (Monrovia) still kept its clocks by the second; since then every offset is whole minutes. */
const WHOLE_MINUTES_SINCE = Date.UTC(1973, 0, 1);

/** Per zone: how far its clocks are ahead of UTC at the start of a UTC day, in ms, by the day's number. */
const dayOffsets = new Map<string, Map<number, number>>();

function offsetAtDay(day: number, timeZone: string): number {
  let days = dayOffsets.get(timeZone);
  if (days === undefined) dayOffsets.set(timeZone, (days = new Map<number, number>()));
  let offset = days.get(day);
  if (offset === undefined) {
    const ms = day * MS_PER_DAY;
    const wall = readParts(ms as EpochMillis, timeZone);
    offset = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) - ms;
    days.set(day, offset);
  }
  return offset;
}

/**
 * The instant's wall-clock components in `timeZone`. Exported so day-assignment
 * *display* (Annex L `formatDayLogTime`) reads the same Intl.DateTimeFormat this
 * module already caches — one timezone mechanism, and nothing from the Intl
 * surface Hermes lacks (see the mobile hermes-compat guard).
 *
 * Intl is asked once per day, not once per instant: a UTC day that starts and
 * ends with the same offset has it throughout, and only a day on which the clocks
 * change is read instant by instant. On Android every question to Intl crosses
 * into Java (0.7 ms), and one look at a year of tasks, sessions and check-offs
 * asks thousands.
 */
export function localParts(ms: EpochMillis, timeZone: string): LocalParts {
  if (ms >= WHOLE_MINUTES_SINCE) {
    const day = Math.floor(ms / MS_PER_DAY);
    const offset = offsetAtDay(day, timeZone);
    if (offset === offsetAtDay(day + 1, timeZone)) {
      const wall = new Date(ms + offset);
      return {
        year: wall.getUTCFullYear(),
        month: wall.getUTCMonth() + 1,
        day: wall.getUTCDate(),
        hour: wall.getUTCHours(),
        minute: wall.getUTCMinutes(),
      };
    }
  }
  return readParts(ms, timeZone);
}

function formatDate(year: number, month: number, day: number): IsoDate {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Bounded memoization caches for pure timezone conversions (cleared on cap). */
const CACHE_CAP = 2048;
const localInstantCache = new Map<string, EpochMillis>();
const bucketDateCache = new Map<string, IsoDate>();

/**
 * The instant at which `date` reads `hour:minute` on the wall clock of
 * `timeZone` — the inverse of wall-clock reading, used for "next day-reset"
 * math (§7.2 time-left-in-day) and scheduler window expansion (§10).
 *
 * Two-pass offset estimation handles DST: guess the instant as if the wall
 * time were UTC, measure the zone's wall-clock at that guess, correct, and
 * re-verify. For wall times skipped by spring-forward the result is the
 * consistent post-transition instant. `hour` may be 24 (end-of-day midnight).
 */
export function localInstant(
  date: IsoDate,
  hour: number,
  timeZone: string,
  minute = 0,
): EpochMillis {
  // Fast path: cache exact on-the-hour boundaries (minute === 0), which are
  // queried repeatedly across Agenda columns, day logs, and scheduler windows.
  if (minute === 0) {
    const key = `${date}|${hour}|${timeZone}`;
    const hit = localInstantCache.get(key);
    if (hit !== undefined) return hit;
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    const day = Number(date.slice(8, 10));
    const guess = Date.UTC(year, month - 1, day, hour, 0);
    const correct = (candidate: number): number => {
      const wall = localParts(candidate as EpochMillis, timeZone);
      const wallAsUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
      return candidate - (wallAsUtc - guess);
    };
    const res = correct(correct(guess)) as EpochMillis;
    if (localInstantCache.size >= CACHE_CAP) localInstantCache.clear();
    localInstantCache.set(key, res);
    return res;
  }
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const correct = (candidate: number): number => {
    const wall = localParts(candidate as EpochMillis, timeZone);
    const wallAsUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
    return candidate - (wallAsUtc - guess);
  };
  const first = correct(guess);
  return correct(first) as EpochMillis;
}

export function bucketDate(
  ts: EpochMillis | IsoDateTime,
  dayResetHour: number,
  timeZone: string,
): IsoDate {
  if (!Number.isInteger(dayResetHour) || dayResetHour < 0 || dayResetHour > 23) {
    throw new TypeError(
      `bucketDate: dayResetHour must be an integer in [0, 23], got ${dayResetHour}`,
    );
  }
  const cacheKey = `${ts}|${dayResetHour}|${timeZone}`;
  const hit = bucketDateCache.get(cacheKey);
  if (hit !== undefined) return hit;
  const { year, month, day, hour } = localParts(toEpochMillis(ts), timeZone);
  let out: IsoDate;
  if (hour >= dayResetHour) {
    out = formatDate(year, month, day);
  } else {
    // Before the reset hour: the instant still belongs to the previous local
    // calendar date. Pure date arithmetic via Date.UTC (no zone involved).
    const previous = new Date(Date.UTC(year, month - 1, day) - MS_PER_DAY);
    out = formatDate(
      previous.getUTCFullYear(),
      previous.getUTCMonth() + 1,
      previous.getUTCDate(),
    );
  }
  if (bucketDateCache.size >= CACHE_CAP) bucketDateCache.clear();
  bucketDateCache.set(cacheKey, out);
  return out;
}
