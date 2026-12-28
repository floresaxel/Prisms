/**
 * The calendar days an all-day item covers. It is stored as a span of instants,
 * the local midnight its first day starts at to the one its last day ends at, so
 * one that runs over several days is simply a longer span.
 */
import type { IsoDate } from '../domain/primitives';

import { bucketDate } from './bucket';
import { addDays } from './dates';
import type { EpochMillis } from './instant';

const MS_PER_DAY = 86_400_000;

/**
 * How many days it runs over, at least one. Rounded: a span over a clock change
 * is an hour short or long, and one read in another zone than it was made in no
 * longer starts at midnight, but it still lasts as many days.
 */
export function allDayLength(startsAt: number, endsAt: number): number {
  return Math.max(1, Math.round((endsAt - startsAt) / MS_PER_DAY));
}

/** Every calendar date it covers, first to last (no day-reset hour: it belongs to its calendar dates). */
export function allDayDates(startsAt: EpochMillis, endsAt: EpochMillis, timeZone: string): IsoDate[] {
  const first = bucketDate(startsAt, 0, timeZone);
  return Array.from({ length: allDayLength(startsAt, endsAt) }, (_, i) => addDays(first, i));
}
