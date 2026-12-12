/**
 * Pure helpers behind the long-session review card: the two ways to fix a
 * session (how long you really worked, or exactly when you stopped) both
 * resolve to one end instant, read and written in the user's own timezone.
 */
import { asEpochMillis, localInstant, localParts } from '@prisms/core';

const pad = (n: number): string => String(n).padStart(2, '0');

/** An instant as a `<input type="datetime-local">` value in `tz`. */
export function toLocalInput(ms: number, tz: string): string {
  const p = localParts(asEpochMillis(Math.floor(ms)), tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** A `datetime-local` value read as wall time in `tz`; null when unparseable. */
export function fromLocalInput(value: string, tz: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  return localInstant(m[1]!, Number(m[2]), tz, Number(m[3]));
}

/** Whole hours + leftover minutes of a duration (rounded to the minute). */
export function splitDuration(ms: number): { hours: number; minutes: number } {
  const total = Math.max(0, Math.round(ms / 60_000));
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}

export function formatDuration(ms: number): string {
  const { hours, minutes } = splitDuration(ms);
  return `${hours}h ${pad(minutes)}m`;
}

/** "How long did you work" fields → the session's end instant; null if not a number. */
export function endFromDuration(startMs: number, hours: string, minutes: string): number | null {
  const h = hours.trim() === '' ? 0 : Number(hours);
  const m = minutes.trim() === '' ? 0 : Number(minutes);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || m < 0) return null;
  return startMs + Math.round((h * 60 + m) * 60_000);
}

/**
 * A clock-out wall time ("HH:MM", as `<input type="time">` gives it) → the first
 * such instant after `startMs` in `tz`: the start's own day, or the next day when
 * the session ran past midnight. null when unparseable.
 */
export function endFromClockTime(startMs: number, hhmm: string, tz: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  const sameDay = localInstant(toLocalInput(startMs, tz).slice(0, 10), h, tz, min);
  if (sameDay > startMs) return sameDay;
  return localInstant(toLocalInput(startMs + 86_400_000, tz).slice(0, 10), h, tz, min);
}

export const END_BEFORE_START = "The session can't end before it started.";

/** Why an end can't be saved, or null when it can (mirrors core checkAdjustEntry). */
export function endError(endMs: number | null, startMs: number, nowMs: number): string | null {
  if (endMs === null) return 'Enter a valid time.';
  if (endMs <= startMs) return END_BEFORE_START;
  if (endMs > nowMs + 60_000) return "A session can't end in the future.";
  return null;
}

/**
 * `endError` for a clock-out typed as a wall time (`endFromClockTime`): a time at or
 * before the clock-in rolls over to the next day, and when that next-day instant
 * hasn't happened yet the time was meant as an end before the start — say so,
 * rather than "in the future".
 */
export function clockEndError(endMs: number | null, startMs: number, nowMs: number, tz: string): string | null {
  if (endMs !== null && endMs > nowMs + 60_000 && toLocalInput(endMs, tz).slice(0, 10) !== toLocalInput(startMs, tz).slice(0, 10)) {
    return END_BEFORE_START;
  }
  return endError(endMs, startMs, nowMs);
}

/** The step the clock-out arrows move by: 5% of the session, in whole minutes (at least one). */
export function endStepMinutes(sessionMs: number): number {
  return Math.max(1, Math.round((sessionMs * 0.05) / 60_000));
}

/**
 * The clock-out moved one step (`endStepMinutes`) from `endMs`, kept between a
 * minute after the start and now. null when it can't move that way.
 */
export function stepEnd(endMs: number, startMs: number, nowMs: number, stepMin: number, dir: 1 | -1): number | null {
  const min = startMs + 60_000;
  const max = Math.floor(nowMs / 60_000) * 60_000;
  const next = Math.min(max, Math.max(min, endMs + dir * stepMin * 60_000));
  return (dir < 0 ? next < endMs : next > endMs) ? next : null;
}
