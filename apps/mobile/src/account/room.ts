/** Where a new stretch of reserved hours fits (pure; unit-tested). */
import { reservedSpans, type ReservedRange } from '@prisms/core';

const DAY = 24 * 60;

/** The longest open stretch of the day, for the next one to start in. */
export function roomFor(reserved: readonly ReservedRange[]): ReservedRange | null {
  const spans = reservedSpans(reserved);
  let best: { start: number; end: number } | null = null;
  let at = 0;
  for (const s of [...spans, { start: DAY, end: DAY }]) {
    if (s.start - at > (best ? best.end - best.start : 0)) best = { start: at, end: s.start };
    at = Math.max(at, s.end);
  }
  if (best === null || best.end - best.start < 60) return null;
  // an hour in the middle of it, on the hour: lunch, more often than not
  const start = Math.floor((best.start + best.end) / 2 / 60) * 60;
  return { start: Math.max(best.start, start - 60), end: Math.max(best.start, start - 60) + 60 };
}
