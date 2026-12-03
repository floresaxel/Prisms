/**
 * Tasks › All tasks: every task and capture that has not been deleted — open or
 * done, in a project or still Unassigned — newest first (by when it was made).
 *
 * A task can be pinned here: pinned tasks sit above the rest, newest first among
 * themselves. The pin is stored ON THE TASK (`attributes.tasks_pinned`), like the
 * My Day pins, so it syncs to every device and goes away with the task. It is a
 * separate key from `myday_pins`: pinning on All tasks moves nothing on My Day.
 *
 * Pure: it takes the node tree, so what the list holds is unit-tested without a store.
 */
import { ancestorsOf, type Node, type TreeIndex } from '@prisms/core';

import { newestFirst } from './myday-lists';

/** The task attribute that marks a task pinned on Tasks › All tasks. */
export const ALL_TASKS_PIN_ATTR = 'tasks_pinned';

export interface AllTasksRow {
  task: Node;
  projectId: string | null;
  projectTitle: string | null;
  pinned: boolean;
}

export function isPinnedOnAllTasks(task: Node): boolean {
  return task.attributes[ALL_TASKS_PIN_ATTR] === true;
}

/**
 * The task's attribute bag with it pinned (or unpinned) on All tasks — the whole
 * bag, since `node.set_attributes` replaces it. Unpinning drops the key, so the
 * bag is back to what it was.
 */
export function withAllTasksPin(task: Node, pinned: boolean): Record<string, unknown> {
  const next: Record<string, unknown> = { ...task.attributes };
  if (pinned) next[ALL_TASKS_PIN_ATTR] = true;
  else delete next[ALL_TASKS_PIN_ATTR];
  return next;
}

/** Every live task and capture: pinned first, then the rest; newest first in each. */
export function allTasks(tree: TreeIndex): { pinned: AllTasksRow[]; rest: AllTasksRow[] } {
  const pinned: AllTasksRow[] = [];
  const rest: AllTasksRow[] = [];
  const nodes = [...tree.byId.values()].filter((n) => n.node_type === 'task' || n.node_type === 'activity').sort(newestFirst);
  for (const task of nodes) {
    const project = ancestorsOf(tree, task.id).find((a) => a.node_type === 'project') ?? null;
    const row: AllTasksRow = { task, projectId: project?.id ?? null, projectTitle: project?.title ?? null, pinned: isPinnedOnAllTasks(task) };
    (row.pinned ? pinned : rest).push(row);
  }
  return { pinned, rest };
}
