/**
 * Pure helpers behind task details › time log: a session's start and end are
 * edited as wall times ("HH:MM") in the user's timezone, and land back on the
 * instants `timer.adjust` takes. The same rules the server checks
 * (`checkAdjustEntry`) are said here in words, so a bad time is caught in the row
 * instead of being sent and refused.
 */
import { localInstant } from '@prisms/core';

import { endFromClockTime, toLocalInput } from './long-session-edit';

/** "HH:MM" (24 h) of an instant in `tz`. */
export const clockTimeOf = (ms: number, tz: string): string => toLocalInput(ms, tz).slice(11, 16);

/** The session's start moved to `hhmm` on the SAME local day it started; null when unparseable. */
export function startFromClockTime(startMs: number, hhmm: string, tz: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return localInstant(toLocalInput(startMs, tz).slice(0, 10), h, tz, min);
}

/** The session's end at `hhmm`: the first such instant after `startMs` (past midnight → the next day). */
export const endAfterStart = endFromClockTime;

/** Why a session with these instants can't be saved, or null when it can (`endMs` null = still running). */
export function logEditError(startMs: number, endMs: number | null, nowMs: number): string | null {
  if (startMs > nowMs + 60_000) return "A session can't start in the future.";
  if (endMs === null) return null;
  if (endMs <= startMs) return 'A session has to end after it starts.';
  if (endMs > nowMs + 60_000) return "A session can't end in the future.";
  return null;
}

/** True when the session's end falls on a later local day than its start. */
export function crossesMidnight(startMs: number, endMs: number, tz: string): boolean {
  return toLocalInput(endMs, tz).slice(0, 10) !== toLocalInput(startMs, tz).slice(0, 10);
}
