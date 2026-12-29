/**
 * Habit "today" minutes for the daily-target ring (§7.2 display, §9.2):
 * entries in today's bucket union PER TASK via `mergeTimeEntries` (§7.10b —
 * two overlapping offline sessions count once, audit S3-F2). A still-running
 * entry counts up to `nowMs` (display-only; open entries are not aggregate
 * facts). Under split focus each span is credited its share of whatever else
 * was running (`splitConcurrent`), running timers included. PURE (§16):
 * `nowMs` is a parameter, never a wall-clock read.
 */
import type { TimeEntry } from '../domain/entities';
import type { IsoDate, Uuid } from '../domain/primitives';
import { effectiveSpanMinutes, spansByTask, splitEntrySpans } from '../merge/split-focus';
import { bucketDate } from '../time/bucket';
import type { EpochMillis } from '../time/instant';

export function habitTodayMinutes(
  entries: readonly TimeEntry[],
  taskIds: ReadonlySet<Uuid>,
  today: IsoDate,
  dayResetHour: number,
  timeZone: string,
  nowMs: number,
): number {
  if (taskIds.size === 0) return 0;
  // by the day each PIECE starts on: a session split around the reset hour counts from there
  const own = splitEntrySpans(entries, nowMs).filter(
    (s) => taskIds.has(s.entry.task_id) && bucketDate(s.startMs as EpochMillis, dayResetHour, timeZone) === today,
  );
  let minutes = 0;
  for (const spans of spansByTask(own).values()) minutes += effectiveSpanMinutes(spans);
  return minutes;
}
