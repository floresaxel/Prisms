/**
 * Logged time per day, and per project within each day (Dashboard counter). PURE.
 *
 * Same counting as `canonicalProgress` / `loggedMinutesByProject`: the user's
 * FULL entry list is cut into split-focus fragments (`splitConcurrent`), so
 * timers that overlapped share their wall-clock time, and each task's fragments
 * are unioned (`mergeTimeEntries`), so an offline double clock-in counts once.
 * A day's total is therefore the wall-clock time worked that day, never more.
 *
 * Day assignment matches the journal's day log: an entry belongs WHOLE to the
 * day it STARTED on (in the user's timezone, after the day-reset hour), even if
 * it runs past midnight. Entries on a deleted or unknown task count nowhere; a
 * task with no project above it counts under `projectId: null`.
 *
 * With `nowMs`, running timers count as if they stopped now (a live counter);
 * without it they are left out, like every other aggregate.
 */
import type { TimeEntry } from '../domain/entities';
import type { IsoDate, Uuid } from '../domain/primitives';
import { findAncestor, type TreeIndex } from '../graph/tree';
import { effectiveSpanMinutes, spansByDayAndTask } from '../merge/split-focus';
import { bucketDate } from '../time/bucket';

export interface LoggedProjectMinutes {
  /** null = tasks with no project above them. */
  projectId: Uuid | null;
  minutes: number;
}

export interface LoggedDay {
  date: IsoDate;
  /** Unrounded minutes; the display rounds. */
  totalMinutes: number;
  /** Most time first; ties by id, the no-project bucket last. */
  projects: LoggedProjectMinutes[];
}

export interface LoggedTimeSettings {
  dayResetHour: number;
  timezone: string;
}

/** Every day with time logged, newest first. */
export function loggedTimeByDay(
  tree: TreeIndex,
  entries: readonly TimeEntry[],
  settings: LoggedTimeSettings,
  nowMs?: number,
): LoggedDay[] {
  // By the day the ENTRY starts on; all its pieces follow it there. (A piece of a
  // running entry was closed at `nowMs` by the split.)
  const byDay = spansByDayAndTask(
    entries,
    nowMs,
    (taskId) => tree.byId.has(taskId),
    (startMs) => bucketDate(startMs, settings.dayResetHour, settings.timezone),
  );

  const projectOf = new Map<Uuid, Uuid | null>();
  const projectFor = (taskId: Uuid): Uuid | null => {
    let hit = projectOf.get(taskId);
    if (hit === undefined) {
      hit = findAncestor(tree, taskId, (a) => a.node_type === 'project')?.id ?? null;
      projectOf.set(taskId, hit);
    }
    return hit;
  };

  const days: LoggedDay[] = [];
  for (const [date, tasks] of byDay) {
    const perProject = new Map<Uuid | null, number>();
    let total = 0;
    for (const [taskId, spans] of tasks) {
      const minutes = effectiveSpanMinutes(spans);
      if (minutes <= 0) continue;
      total += minutes;
      const p = projectFor(taskId);
      perProject.set(p, (perProject.get(p) ?? 0) + minutes);
    }
    if (total <= 0) continue;
    const projects = [...perProject].map(([projectId, minutes]) => ({ projectId, minutes }));
    projects.sort((a, b) => {
      if ((a.projectId === null) !== (b.projectId === null)) return a.projectId === null ? 1 : -1;
      if (b.minutes !== a.minutes) return b.minutes - a.minutes;
      return (a.projectId ?? '') < (b.projectId ?? '') ? -1 : 1;
    });
    days.push({ date, totalMinutes: total, projects });
  }
  days.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return days;
}
