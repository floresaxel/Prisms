/**
 * Every task there is, newest first by when each was made: what the capture bar's
 * search looks through (task-search.ts). `open` leaves out what is done or deleted.
 *
 * And the pin of the Tasks screen: a task pinned there sits on top of its group. The pin
 * is stored ON THE TASK (`attributes.tasks_pinned`), like the My Day pins, so it syncs to
 * every device and goes away with the task. It is a separate key from `myday_pins`:
 * pinning here moves nothing on My Day. A deleted task is never pinned.
 *
 * Pure: it takes the node tree (and the deleted items), so it is unit-tested without a store.
 */
import { ancestorsOf, type Node, type TreeIndex } from '@prisms/core';

import { isUniversallyPinned, newestFirst, UNIVERSAL_PIN_ATTR } from './myday-lists';

/** The task attribute that marks a task pinned on Tasks. */
export const ALL_TASKS_PIN_ATTR = 'tasks_pinned';

export type ByDateMode = 'all' | 'open';
export type ByDateState = 'open' | 'done' | 'deleted';

export interface ByDateRow {
  task: Node;
  projectId: string | null;
  projectTitle: string | null;
  pinned: boolean;
  state: ByDateState;
}

/** A recently deleted task, as Recently deleted reads it (`DeletedTaskItem`). */
export interface DeletedLike {
  task: Node;
  projectId: string | null;
  projectTitle: string | null;
}

export function isPinnedOnAllTasks(task: Node): boolean {
  return isUniversallyPinned(task) || task.attributes[ALL_TASKS_PIN_ATTR] === true;
}

/**
 * The task's attribute bag with it pinned (or unpinned) here — the whole bag,
 * since `node.set_attributes` replaces it. Unpinning drops the key, so the bag is
 * back to what it was (and clears a universal pin too so unpinning from the row works).
 */
export function withAllTasksPin(task: Node, pinned: boolean): Record<string, unknown> {
  const next: Record<string, unknown> = { ...task.attributes };
  if (pinned) next[ALL_TASKS_PIN_ATTR] = true;
  else {
    delete next[ALL_TASKS_PIN_ATTR];
    delete next[UNIVERSAL_PIN_ATTR];
  }
  return next;
}

/** A day heading for an ISO instant, in local time: "Today", "Yesterday", else "Mon 17 Nov". */
export function dayLabel(iso: string, nowMs: number): string {
  const d = new Date(iso);
  const key = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const today = new Date(nowMs);
  const yesterday = new Date(nowMs - 24 * 60 * 60 * 1000);
  if (key(d) === key(today)) return 'Today';
  if (key(d) === key(yesterday)) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
}
/** What `mode` lists, in order: pinned first, then the rest; newest first in each. */
export function byDateRows(tree: TreeIndex, deleted: readonly DeletedLike[], mode: ByDateMode): ByDateRow[] {
  const out: ByDateRow[] = [];
  for (const task of tree.byId.values()) {
    if (task.node_type !== 'task' && task.node_type !== 'activity') continue;
    const done = task.completed_at !== null;
    if (mode === 'open' && done) continue;
    const project = ancestorsOf(tree, task.id).find((a) => a.node_type === 'project') ?? null;
    out.push({ task, projectId: project?.id ?? null, projectTitle: project?.title ?? null, pinned: isPinnedOnAllTasks(task), state: done ? 'done' : 'open' });
  }
  if (mode === 'all') {
    for (const d of deleted) {
      if (tree.byId.has(d.task.id)) continue; // restored meanwhile: it is listed live above
      out.push({ task: d.task, projectId: d.projectId, projectTitle: d.projectTitle, pinned: false, state: 'deleted' });
    }
  }
  return out.sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : newestFirst(a.task, b.task)));
}
