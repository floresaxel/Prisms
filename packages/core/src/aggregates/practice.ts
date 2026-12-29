/**
 * Practice hours + levels for a skill (§7.2, §9.2): entries of tasks with
 * `habit_id = skill` are unioned PER TASK via `mergeTimeEntries` (§7.10b),
 * then summed across tasks; level = count of level_thresholds_hours passed.
 * Overlapping entries on the same task (two devices clocked in AND out
 * offline) count once, never twice (audit S3-F2/S5-F4) — per-entry summation
 * is forbidden as an aggregation path here.
 */
import type { Habit, Node, TimeEntry } from '../domain/entities';
import type { Uuid } from '../domain/primitives';

import { effectiveSpanMinutes, spansByTask, splitEntrySpans } from '../merge/split-focus';

export interface PracticeValue {
  minutes: number;
  hours: number;
  level: number;
  /** Next level mark in hours, or null at max level. */
  nextThresholdHours: number | null;
}

function withDerived(minutes: number, habit: Habit): PracticeValue {
  const hours = minutes / 60;
  const thresholds = habit.level_thresholds_hours;
  const level = thresholds.filter((t) => hours >= t).length;
  return {
    minutes,
    hours,
    level,
    nextThresholdHours: level < thresholds.length ? thresholds[level]! : null,
  };
}

/** Task ids justified by this habit (the entries that count as practice). */
export function habitTaskIds(habit: Habit, nodes: readonly Node[]): Set<Uuid> {
  const ids = new Set<Uuid>();
  for (const node of nodes) {
    if (node.deleted_at === null && node.habit_id === habit.id) ids.add(node.id);
  }
  return ids;
}

export function canonicalPractice(
  habit: Habit,
  nodes: readonly Node[],
  entries: readonly TimeEntry[],
): PracticeValue {
  const tasks = habitTaskIds(habit, nodes);
  // split focus: a practice task shares the time it overlapped other timers
  const own = tasks.size === 0 ? [] : splitEntrySpans(entries).filter((s) => tasks.has(s.entry.task_id));
  let minutes = 0;
  for (const spans of spansByTask(own).values()) minutes += effectiveSpanMinutes(spans);
  return withDerived(minutes, habit);
}
