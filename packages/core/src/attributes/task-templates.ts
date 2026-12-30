/**
 * Task templates (Plan › Projects): a task's name, duration, details, location and
 * checklist, kept to make the same task again in any project.
 *
 * A template is a node of its own type with no parent, so it syncs, merges and
 * exports like everything else and is in no list of tasks. Its name, details and
 * duration are the node's own columns; location and checklist ride in the same
 * `task_defaults` bag a project keeps its task defaults in.
 *
 * Pure: `createCommands()` writes them, the Projects screen shows them.
 */
import type { Node } from '../domain/entities';
import { templateRef } from '../domain/task-ref';
import type { TreeIndex } from '../graph/tree';
import { readTaskDefaults } from './project-defaults';

export interface TaskTemplate {
  readonly id: string;
  readonly node: Node;
  readonly title: string;
  /** "T3": the part of the ID every task made from it shares; null until it has synced. */
  readonly ref: string | null;
  readonly estimateMinutes: number | null;
  readonly description: string;
  readonly location: string;
  readonly steps: readonly string[];
}

export function readTaskTemplate(node: Node): TaskTemplate {
  const { location, steps } = readTaskDefaults(node.attributes);
  return {
    id: node.id,
    node,
    title: node.title,
    ref: templateRef(node),
    estimateMinutes: node.estimate_minutes,
    description: node.description,
    location,
    steps,
  };
}

/** Every live template, in the order they were made. */
export function taskTemplatesOf(tree: TreeIndex): TaskTemplate[] {
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...tree.byId.values()]
    .filter((n) => n.node_type === 'template' && n.deleted_at === null)
    .sort((a, b) => cmp(a.sort_order, b.sort_order) || cmp(a.id, b.id))
    .map(readTaskTemplate);
}
