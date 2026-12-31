/**
 * The capture bars' project list (Tasks and My Day), in the order you last
 * clocked into each project: the one whose task you clocked into most recently
 * comes first. A clock-in counts for every project and milestone above the task,
 * so a task under a milestone moves both up. Projects never clocked into follow,
 * in the usual A–Z order (`usePromoteTargets`).
 *
 * The web's project pickers go by what happened in a project last, a clock-in or a
 * task added (`byLastActivity`), within each vision (project-pick-groups.ts).
 *
 * Pure over the node tree and the time-entry rows, so the order is unit-tested
 * without a store; `useCaptureTargets` wires it to the live data.
 */
import { useMemo } from 'react';

import { ancestorsOf, type TreeIndex } from '@prisms/core';
import { useCoreData, useNodeTree, usePromoteTargets, type PromoteTarget } from '../index';
import { sharedMemo } from '../shared-memo';
import { stampMs } from './myday-lists';

/** What a time-entry row needs to carry here (a synced row has more). */
export interface ClockInLike {
  task_id: unknown;
  started_at: unknown;
  deleted_at?: unknown;
}

/**
 * When each task was last clocked into, as epoch ms (the latest start of its
 * time entries). Deleted or unreadable entries don't count. Timestamps are read
 * as instants, so the local `…T…Z` and synced `… …+00` forms both work.
 */
export function lastClockInByTask(entries: readonly ClockInLike[]): Map<string, number> {
  const last = new Map<string, number>();
  for (const e of entries) {
    if (e.deleted_at != null || typeof e.task_id !== 'string' || typeof e.started_at !== 'string') continue;
    const at = new Date(e.started_at).getTime();
    if (Number.isNaN(at)) continue;
    if (at > (last.get(e.task_id) ?? -Infinity)) last.set(e.task_id, at);
  }
  return last;
}

/** One pass over the sessions, however many cards and lists ask (each habit card does). */
const lastClockInsOf = sharedMemo(lastClockInByTask);

/** When each project / milestone was last clocked into, as epoch ms. */
export function lastClockInByTarget(tree: TreeIndex, entries: readonly ClockInLike[]): Map<string, number> {
  const last = new Map<string, number>();
  for (const [taskId, at] of lastClockInsOf(entries)) {
    for (const a of ancestorsOf(tree, taskId)) {
      if (a.node_type !== 'project' && a.node_type !== 'milestone') continue;
      if (at > (last.get(a.id) ?? -Infinity)) last.set(a.id, at);
    }
  }
  return last;
}

/** When something last happened in each project / milestone, as epoch ms: a clock-in, or a task added. */
export function lastActivityByTarget(tree: TreeIndex, entries: readonly ClockInLike[]): Map<string, number> {
  const last = lastClockInByTarget(tree, entries);
  for (const n of tree.byId.values()) {
    if (n.node_type !== 'task' || n.parent_id === null) continue;
    const at = stampMs(n.created_at);
    if (Number.isNaN(at)) continue;
    for (const a of ancestorsOf(tree, n.id)) {
      if (a.node_type !== 'project' && a.node_type !== 'milestone') break; // a project holds milestones hold tasks
      if (at > (last.get(a.id) ?? -Infinity)) last.set(a.id, at);
    }
  }
  return last;
}

/** Each task's last clock-in, live (for My Day › Started). */
export function useLastClockInByTask(): Map<string, number> {
  const entries = useCoreData().rows.time_entries as unknown as readonly ClockInLike[];
  return useMemo(() => lastClockInsOf(entries), [entries]);
}

/** `targets`, the latest in `last` first; the ones not in it keep the order they came in. */
function latestFirst(targets: readonly PromoteTarget[], last: ReadonlyMap<string, number>): PromoteTarget[] {
  return targets
    .map((t, i) => ({ t, i, at: last.get(t.id) }))
    .sort((a, b) => {
      if (a.at !== undefined && b.at !== undefined && a.at !== b.at) return b.at - a.at;
      if ((a.at === undefined) !== (b.at === undefined)) return a.at === undefined ? 1 : -1;
      return a.i - b.i;
    })
    .map((x) => x.t);
}

/**
 * `targets` most recently clocked into first; the never-clocked keep the order
 * they came in (A–Z). Never drops or adds a target.
 */
export function byLastClockIn(targets: readonly PromoteTarget[], tree: TreeIndex, entries: readonly ClockInLike[]): PromoteTarget[] {
  return latestFirst(targets, lastClockInByTarget(tree, entries));
}

/** `targets` by what happened in them last, a clock-in or a task added; the untouched keep the order they came in (A–Z). */
export function byLastActivity(targets: readonly PromoteTarget[], tree: TreeIndex, entries: readonly ClockInLike[]): PromoteTarget[] {
  return latestFirst(targets, lastActivityByTarget(tree, entries));
}

/** The phone's capture bar: its project list, last clocked into first. */
export function useCaptureTargets(): PromoteTarget[] {
  const targets = usePromoteTargets();
  const tree = useNodeTree();
  const entries = useCoreData().rows.time_entries as unknown as readonly ClockInLike[];
  return useMemo(() => captureTargetsOf(targets, tree, entries), [targets, tree, entries]);
}
const captureTargetsOf = sharedMemo(byLastClockIn);
