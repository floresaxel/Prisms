/**
 * Task progress bar (§7.2, §9.2): UNION of the task's raw entry minutes
 * (`mergeTimeEntries`, §7.10b) ÷ estimate_minutes — display caps at 100%,
 * overflow shown numerically (the value carries both). Overlapping entries
 * count once, never twice (audit S3-F2) — per-entry summation is forbidden
 * as an aggregation path here.
 */
import type { Node, TimeEntry } from '../domain/entities';
import type { Uuid } from '../domain/primitives';
import { ancestorsOf, type TreeIndex } from '../graph/tree';

import { splitConcurrent } from '../merge/split-focus';
import { mergeTimeEntries } from '../merge/time-entries';

export interface ProgressValue {
  consumedMinutes: number;
  estimateMinutes: number | null;
  /** consumed/estimate, uncapped (1.5 = 150%); null without an estimate. */
  ratio: number | null;
  /** Display percent, capped to [0, 100]; 0 without an estimate. */
  percent: number;
}

function withDerived(consumedMinutes: number, estimateMinutes: number | null): ProgressValue {
  const ratio =
    estimateMinutes !== null && estimateMinutes > 0
      ? consumedMinutes / estimateMinutes
      : null;
  return {
    consumedMinutes,
    estimateMinutes,
    ratio,
    percent: ratio === null ? 0 : Math.min(100, Math.max(0, ratio * 100)),
  };
}

/**
 * Precompute consumed minutes per task in a single `splitConcurrent` pass, so
 * worklist/completed selectors can look up each task in O(1) instead of
 * re-splitting the entire time-entry list once per task. Each total is the
 * same ffectiveMinutes canonicalProgress reports for that task.
 *
 * With 
owMs, running timers count as if they stopped now; without it open
 * entries are omitted.
 */
export function consumedMinutesByTask(entries: readonly TimeEntry[], nowMs?: number): Map<Uuid, number> {
  const byTask = new Map<Uuid, ReturnType<typeof splitConcurrent>>();
  for (const frag of splitConcurrent(entries, nowMs)) {
    const list = byTask.get(frag.task_id);
    if (list) list.push(frag);
    else byTask.set(frag.task_id, [frag]);
  }
  const totals = new Map<Uuid, number>();
  for (const [taskId, own] of byTask) {
    totals.set(taskId, mergeTimeEntries(own).effectiveMinutes);
  }
  return totals;
}

/** Build a `ProgressValue` from precomputed consumed minutes and an estimate. */
export function progressFromConsumed(
  consumedMinutes: number,
  estimateMinutes: number | null,
): ProgressValue {
  return withDerived(consumedMinutes, estimateMinutes);
}

/**
 * `entries` must be the user's FULL list, not just this task's: while timers on
 * several tasks overlap each is credited only its split-focus share
 * (`splitConcurrent`), which depends on what else was running.
 *
 * With `nowMs`, running timers count as if they stopped now — a task you are
 * clocked into shows the session so far as logged (live displays); without it
 * open entries are omitted.
 */
export function canonicalProgress(task: Node, entries: readonly TimeEntry[], nowMs?: number): ProgressValue {
  const own = splitConcurrent(entries, nowMs).filter((e) => e.task_id === task.id);
  return withDerived(mergeTimeEntries(own).effectiveMinutes, task.estimate_minutes);
}

/**
 * The time counted in each PROJECT: for every live task anywhere under it (direct
 * children, tasks inside milestones, finished ones too) the same minutes
 * `canonicalProgress` reports for that task, added up. Projects with nothing
 * logged are absent from the map. Entries whose task is deleted or unknown count
 * nowhere.
 *
 * Built from the split-focus fragments (like `canonicalProgress`), so timers
 * that overlapped share their wall-clock time and no minute is counted twice
 * across the tasks of a project; `entries` must be the user's FULL list.
 *
 * With `nowMs`, running timers count as if they stopped now (matching
 * `loggedTimeByDay`); without it open entries are omitted.
 */
export function loggedMinutesByProject(
  tree: TreeIndex,
  entries: readonly TimeEntry[],
  nowMs?: number,
): Map<Uuid, number> {
  const totals = new Map<Uuid, number>();
  for (const [taskId, minutes] of consumedMinutesByTask(entries, nowMs)) {
    if (!tree.byId.has(taskId) || minutes <= 0) continue;
    for (const above of ancestorsOf(tree, taskId)) {
      if (above.node_type === 'project') totals.set(above.id, (totals.get(above.id) ?? 0) + minutes);
    }
  }
  return totals;
}
