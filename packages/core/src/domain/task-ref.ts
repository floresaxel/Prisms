/**
 * The short ID of a task, as people read it.
 *
 *   #143      the account's 143rd task
 *   #T3-144   its 144th, made from template T3: every task made from that
 *             template has the same "T3" in its ID
 *
 * The last number is unique in the account by itself, so an ID stays unique (and
 * the same) whatever happens to the template. The database hands the numbers out
 * (migration 0030); until a new row has synced it has none.
 */
import type { Node } from './entities';

/** A template's own ID, "T3"; null until it has synced. */
export function templateRef(template: Pick<Node, 'ref_number'>): string | null {
  return template.ref_number === null ? null : `T${template.ref_number}`;
}

/** A task's ID, "#143" or "#T3-144"; null until it has synced. */
export function taskRef(task: Pick<Node, 'ref_number' | 'template_number'>): string | null {
  if (task.ref_number === null) return null;
  return task.template_number === null ? `#${task.ref_number}` : `#T${task.template_number}-${task.ref_number}`;
}
