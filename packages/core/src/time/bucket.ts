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
import { isoDateOfDay } from './dates';
import { toEpochMillis, type EpochMillis } from './instant';

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** What is known about one zone's clocks. */
interface Zone {
  readonly timeZone: string;
  readonly formatter: Intl.DateTimeFormat;
  /** How far the clocks are ahead of UTC at the start of a UTC day, in ms, by the day's number. */
  readonly dayStarts: Map<number, number>;
  /** The offset that holds all through a UTC day, or NaN for a day on which the clocks change. */
  readonly dayOffsets: Map<number, number>;
  /** Instants on the days without one offset, as Intl read them. */
  readonly read: Map<number, LocalParts>;
  /** `localInstant` answers, by the wall time asked for (its reading as if it were UTC). */
  readonly instants: Map<number, EpochMillis>;
}

/** Zones kept at once: one or two on a device; on the server, those of the accounts it is busy with. */
const ZONES_CAP = 64;
/** Fifty years of days, per zone. */
const DAYS_CAP = 20_000;
/** Instants kept per zone in `read` and in `instants` (forgotten together when full). */
const INSTANTS_CAP = 4096;
const zones = new Map<string, Zone>();
/** Every caller asks about one zone thousands of times in a row. */
let lastZone: Zone | null = null;

function zoneOf(timeZone: string): Zone {
  if (lastZone !== null && lastZone.timeZone === timeZone) return lastZone;
  let zone = zones.get(timeZone);
  if (zone === undefined) {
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
    zone = { timeZone, formatter, dayStarts: new Map(), dayOffsets: new Map(), read: new Map(), instants: new Map() };
    if (zones.size >= ZONES_CAP) zones.delete(zones.keys().next().value!);
    zones.set(timeZone, zone);
  }
  lastZone = zone;
  return zone;
}

function keep<T>(answers: Map<number, T>, key: number, answer: T, cap = INSTANTS_CAP): T {
  if (answers.size >= cap) answers.clear();
  answers.set(key, answer);
  return answer;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** What the clocks of `zone` show at an instant, asked of Intl. */
function askParts(ms: number, zone: Zone): LocalParts {
  const parts = zone.formatter.formatToParts(new Date(ms));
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

/** `askParts`, once per instant (a few dozen: those on the two days a year the clocks change). */
function readParts(ms: number, zone: Zone): LocalParts {
  return zone.read.get(ms) ?? keep(zone.read, ms, askParts(ms, zone));
}

/** Until January 1972 a zone (Monrovia) still kept its clocks by the second; since then every offset is whole minutes. */
const WHOLE_MINUTES_SINCE = Date.UTC(1973, 0, 1);

function offsetAtDayStart(day: number, zone: Zone): number {
  let offset = zone.dayStarts.get(day);
  if (offset === undefined) {
    const ms = day * MS_PER_DAY;
    const wall = askParts(ms, zone);
    offset = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) - ms;
    keep(zone.dayStarts, day, offset, DAYS_CAP);
  }
  return offset;
}

/**
 * How far the clocks of `zone` are ahead of UTC at `ms`, or NaN when that takes
 * asking Intl about the very instant.
 *
 * Intl is asked once per day, not once per instant: a UTC day that starts and
 * ends with the same offset has it throughout, and only a day on which the clocks
 * change is read instant by instant. On Android every question to Intl crosses
 * into Java (0.7 ms), and one look at a year of tasks, sessions and check-offs
 * asks thousands.
 */
function offsetAt(ms: number, zone: Zone): number {
  if (!(ms >= WHOLE_MINUTES_SINCE)) return NaN;
  const day = Math.floor(ms / MS_PER_DAY);
  let offset = zone.dayOffsets.get(day);
  if (offset === undefined) {
    const start = offsetAtDayStart(day, zone);
    offset = start === offsetAtDayStart(day + 1, zone) ? start : NaN;
    keep(zone.dayOffsets, day, offset, DAYS_CAP);
  }
  return offset;
}

/**
 * The instant's wall-clock components in `timeZone`. Exported so day-assignment
 * *display* (Annex L `formatDayLogTime`) reads the same Intl.DateTimeFormat this
 * module already caches — one timezone mechanism, and nothing from the Intl
 * surface Hermes lacks (see the mobile hermes-compat guard).
 */
export function localParts(ms: EpochMillis, timeZone: string): LocalParts {
  const zone = zoneOf(timeZone);
  const offset = offsetAt(ms, zone);
  if (Number.isNaN(offset)) return { ...readParts(ms, zone) };
  const wall = new Date(ms + offset);
  return {
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth() + 1,
    day: wall.getUTCDate(),
    hour: wall.getUTCHours(),
    minute: wall.getUTCMinutes(),
  };
}

/** The wall clock at `ms` read as if it were UTC, to the minute. */
function wallAsUtc(ms: number, zone: Zone): number {
  const offset = offsetAt(ms, zone);
  if (!Number.isNaN(offset)) return Math.floor((ms + offset) / 60_000) * 60_000;
  const wall = readParts(ms, zone);
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
}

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
  const zone = zoneOf(timeZone);
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  // the answer depends on nothing but this and the zone: the Agenda, the day logs
  // and the scheduler's windows ask for the same few over and over
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const hit = zone.instants.get(guess);
  if (hit !== undefined) return hit;
  const correct = (candidate: number): number => candidate - (wallAsUtc(candidate, zone) - guess);
  return keep(zone.instants, guess, correct(correct(guess)) as EpochMillis);
}

function formatDate(year: number, month: number, day: number): IsoDate {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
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
  const ms = toEpochMillis(ts);
  const zone = zoneOf(timeZone);
  const offset = offsetAt(ms, zone);
  // the local clock set back by the reset hour reads the bucket's own date
  if (!Number.isNaN(offset)) return isoDateOfDay(Math.floor((ms + offset - dayResetHour * MS_PER_HOUR) / MS_PER_DAY));
  const { year, month, day, hour } = readParts(ms, zone);
  if (hour >= dayResetHour) return formatDate(year, month, day);
  // Before the reset hour: the instant still belongs to the previous local
  // calendar date. Pure date arithmetic via Date.UTC (no zone involved).
  const previous = new Date(Date.UTC(year, month - 1, day) - MS_PER_DAY);
  return formatDate(previous.getUTCFullYear(), previous.getUTCMonth() + 1, previous.getUTCDate());
}
