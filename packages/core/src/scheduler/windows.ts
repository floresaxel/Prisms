/**
 * Window expansion (§10): named time-of-day windows → concrete dated
 * intervals across the horizon, in the user's timezone (DST-correct via
 * localInstant). Also the free-interval math the greedy placer builds on.
 */
import { addDays } from '../time/dates';
import { bucketDate, localInstant } from '../time/bucket';
import type { Instant } from '../time/instant';
import type { ReservedRange } from '../domain/entities';

import type { Interval, NamedWindow } from './types';

export interface ConcreteWindow extends Interval {
  windowId: string;
}

/**
 * Default daytime window (08:00–20:00 local) used until a window-config table
 * exists in §6.0. Shared by the client (drag hints, §10) and the server jobs
 * (optimize, past-due) so both agree on where work may land.
 */
export const DEFAULT_WINDOWS: readonly NamedWindow[] = [{ id: 'day', startMinute: 8 * 60, endMinute: 20 * 60 }];

/**
 * Reserved hours as they stand until the user sets their own: 20:00 → 08:00,
 * the exact complement of DEFAULT_WINDOWS.
 */
export const DEFAULT_RESERVED_HOURS: readonly ReservedRange[] = [{ start: 20 * 60, end: 8 * 60 }];

/** Each reserved range as one or two same-day stretches [start, end) of minutes, merged and sorted. */
export function reservedSpans(reserved: readonly ReservedRange[]): { start: number; end: number }[] {
  const raw: { start: number; end: number }[] = [];
  for (const r of reserved) {
    if (r.start === r.end) continue;
    if (r.end > r.start) raw.push({ start: r.start, end: r.end });
    else {
      // overnight: to midnight, then from midnight
      raw.push({ start: r.start, end: 1440 });
      if (r.end > 0) raw.push({ start: 0, end: r.end });
    }
  }
  raw.sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const s of raw) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/**
 * Reserved hours as they should be stored: overlapping or touching stretches
 * merged into one, zero-length ones dropped, a stretch split at midnight joined
 * back into one overnight stretch, sorted by start. The hours covered are
 * exactly the same, so the Agenda and the scheduler read it the same way; it
 * only keeps Settings from listing two stretches that are really one.
 */
export function normalizeReserved(reserved: readonly ReservedRange[]): ReservedRange[] {
  const spans = reservedSpans(reserved);
  if (spans.length < 2) return spans.map((s) => ({ start: s.start, end: s.end }));
  const first = spans[0]!;
  const last = spans[spans.length - 1]!;
  if (first.start === 0 && last.end === 1440) {
    const mid = spans.slice(1, -1).map((s) => ({ start: s.start, end: s.end }));
    return [...mid, { start: last.start, end: first.end }].sort((a, b) => a.start - b.start);
  }
  return spans.map((s) => ({ start: s.start, end: s.end }));
}

/** How many minutes a reserved range covers (an overnight one counts across midnight; 0 → 1440 is the whole day). */
export function reservedLength(r: ReservedRange): number {
  const len = (r.end - r.start + 1440) % 1440;
  return len === 0 && r.start !== r.end ? 1440 : len;
}

/**
 * The hours work may land in: every minute of the day that is not reserved.
 * Nothing reserved is the whole day; everything reserved is no window at all.
 */
export function windowsFromReserved(reserved: readonly ReservedRange[] | null | undefined): NamedWindow[] {
  const spans = reservedSpans(reserved ?? DEFAULT_RESERVED_HOURS);
  const out: NamedWindow[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.start > at) out.push({ id: `free-${at}`, startMinute: at, endMinute: s.start });
    at = Math.max(at, s.end);
  }
  if (at < 1440) out.push({ id: `free-${at}`, startMinute: at, endMinute: 1440 });
  return out;
}

/** Ascending by start, then windowId — stable for determinism. */
export function expandWindows(
  windows: readonly NamedWindow[],
  timezone: string,
  horizon: { from: Instant; to: Instant },
): ConcreteWindow[] {
  const out: ConcreteWindow[] = [];
  // local calendar dates (day-reset 0 = civil midnight) spanning the horizon,
  // padded a day each side so clipping handles edges.
  const first = addDays(bucketDate(horizon.from, 0, timezone), -1);
  const last = addDays(bucketDate(horizon.to, 0, timezone), 1);

  for (const w of windows) {
    const startH = Math.floor(w.startMinute / 60);
    const startM = w.startMinute % 60;
    const endH = Math.floor(w.endMinute / 60);
    const endM = w.endMinute % 60;
    for (let date = first; date <= last; date = addDays(date, 1)) {
      const start = Math.max(localInstant(date, startH, timezone, startM), horizon.from);
      const end = Math.min(localInstant(date, endH, timezone, endM), horizon.to);
      if (end > start) out.push({ windowId: w.id, start, end });
    }
  }
  out.sort((a, b) => a.start - b.start || (a.windowId < b.windowId ? -1 : a.windowId > b.windowId ? 1 : 0));
  return out;
}

/** Insert an interval into a start-sorted array, keeping it sorted. */
export function insertSorted(sorted: Interval[], interval: Interval): void {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]!.start < interval.start) lo = mid + 1;
    else hi = mid;
  }
  sorted.splice(lo, 0, interval);
}

/**
 * Earliest instant ≥ `earliest` where a block of `durationMs` fits entirely
 * inside one allowed window and avoids every occupied interval. Both arrays
 * must be sorted by start. Returns null when nothing fits.
 */
export function earliestFit(
  windows: readonly Interval[],
  occupied: readonly Interval[],
  earliest: number,
  durationMs: number,
): number | null {
  // windows only ever start later, so what is over before this one starts is over
  // before every one after it: the busy times are read through once, not per window
  let past = 0;
  for (const w of windows) {
    if (w.end <= earliest || w.end - w.start < durationMs) continue;
    let cursor = Math.max(w.start, earliest);
    if (w.end - cursor < durationMs) continue;
    while (past < occupied.length && occupied[past]!.end <= cursor) past += 1;
    for (let i = past; i < occupied.length; i += 1) {
      const occ = occupied[i]!;
      if (occ.end <= cursor) continue;
      if (occ.start >= w.end) break;
      if (occ.start - cursor >= durationMs) return cursor; // fits in the gap before occ
      if (occ.end > cursor) cursor = occ.end;
      if (w.end - cursor < durationMs) break;
    }
    if (w.end - cursor >= durationMs) return cursor;
  }
  return null;
}

/**
 * All free regions (≥ durationMs) within the allowed windows after removing
 * occupied intervals and clamping to `earliest`. Powers drag-to-agenda hints
 * (§10): the UI highlights these, dims the rest.
 */
export function freeRegions(
  windows: readonly Interval[],
  occupied: readonly Interval[],
  earliest: number,
  durationMs: number,
): Interval[] {
  const out: Interval[] = [];
  let past = 0; // as in earliestFit
  for (const w of windows) {
    let cursor = Math.max(w.start, earliest);
    while (past < occupied.length && occupied[past]!.end <= cursor) past += 1;
    for (let i = past; i < occupied.length; i += 1) {
      const occ = occupied[i]!;
      if (occ.end <= cursor) continue;
      if (occ.start >= w.end) break;
      if (occ.start > cursor && occ.start - cursor >= durationMs) {
        out.push({ start: cursor, end: occ.start });
      }
      if (occ.end > cursor) cursor = occ.end;
      if (cursor >= w.end) break;
    }
    if (w.end - cursor >= durationMs) out.push({ start: cursor, end: w.end });
  }
  return out;
}
