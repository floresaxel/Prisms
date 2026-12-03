/**
 * Tasks › By date: tasks and captures newest first (by when each was made), in
 * one long list, under a mode picked at the top of the tab:
 *   • All — every one: open, done, and the ones deleted recently (those come
 *     from Recently deleted's read and carry Restore instead of pin / delete).
 *   • Open — only what is still to do: nothing done, nothing deleted; each row
 *     can be checked off.
 *
 * A task can be pinned here: pinned tasks sit above the rest, newest first among
 * themselves. The pin is stored ON THE TASK (`attributes.tasks_pinned`), like the
 * My Day pins, so it syncs to every device and goes away with the task. It is a
 * separate key from `myday_pins`: pinning here moves nothing on My Day. A deleted
 * task is never pinned.
 *
 * Pure: it takes the node tree (and the deleted items), so what each mode holds
 * is unit-tested without a store.
 */
import { ancestorsOf, type Node, type TreeIndex } from '@prisms/core';

import { newestFirst } from './myday-lists';

/** The task attribute that marks a task pinned on Tasks › By date. */
export const ALL_TASKS_PIN_ATTR = 'tasks_pinned';

export type ByDateMode = 'all' | 'open';
export const BY_DATE_MODES: readonly ByDateMode[] = ['all', 'open'];
export const BY_DATE_MODE_LABEL: Record<ByDateMode, string> = { all: 'All', open: 'Open' };

export function isByDateMode(v: unknown): v is ByDateMode {
  return typeof v === 'string' && (BY_DATE_MODES as readonly string[]).includes(v);
}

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
  return task.attributes[ALL_TASKS_PIN_ATTR] === true;
}

/**
 * The task's attribute bag with it pinned (or unpinned) here — the whole bag,
 * since `node.set_attributes` replaces it. Unpinning drops the key, so the bag is
 * back to what it was.
 */
export function withAllTasksPin(task: Node, pinned: boolean): Record<string, unknown> {
  const next: Record<string, unknown> = { ...task.attributes };
  if (pinned) next[ALL_TASKS_PIN_ATTR] = true;
  else delete next[ALL_TASKS_PIN_ATTR];
  return next;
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
  return out.sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : madeNewestFirst(a.task, b.task)));
}

/** When the task was made, as an instant (NaN if unreadable). */
function madeAt(task: Node): number {
  return new Date(task.created_at).getTime();
}

/**
 * Newest first by the INSTANT each task was made. Not by the string: a row
 * written on this device carries `…T…Z` until the server's copy syncs down as
 * `… …+00` with microseconds, and the two forms don't sort as text (a reload
 * swapped two captures made a fraction of a second apart). Ties by id.
 */
export function madeNewestFirst(a: Node, b: Node): number {
  const ta = madeAt(a);
  const tb = madeAt(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return newestFirst(a, b);
  if (ta !== tb) return tb - ta;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
