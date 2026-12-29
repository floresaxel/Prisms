/**
 * Can any automation rule fire on this trigger? Answered from the trigger's own
 * surroundings, so that the usual case (no rule, or none that matches) never loads
 * the whole account. Used in the command's transaction and by the backstop job.
 */
import {
  buildFactContext,
  evalPredicate,
  isoToEpochMillis,
  type AutomationRule,
  type Edge as CoreEdge,
  type Node as CoreNode,
} from '@prisms/core';
import { automation_rules, edges } from '@prisms/db';
import { and, eq, isNull } from 'drizzle-orm';

import { loadLive, loadUp, type Tx } from './scoped-tree';

/** The user's live, switched-on rules: every one, not only the trigger's, since a spawned task sets off `task_created` rules. */
export async function loadEnabledRules(tx: Tx, userId: string): Promise<AutomationRule[]> {
  return (await tx
    .select()
    .from(automation_rules)
    .where(and(eq(automation_rules.user_id, userId), eq(automation_rules.enabled, true), isNull(automation_rules.deleted_at)))) as AutomationRule[];
}

/**
 * Whether the rules engine would do anything for this trigger: it does nothing when
 * no rule of the trigger's kind evaluates `true` in its first wave.
 */
export async function mayFire(tx: Tx, userId: string, kind: AutomationRule['trigger'], node: CoreNode, rules: readonly AutomationRule[]): Promise<boolean> {
  const matching = rules.filter((r) => r.trigger === kind);
  if (matching.length === 0) return false;
  // a project's phase is read off everything under it: only the full facts can say
  if (matching.some((r) => JSON.stringify(r.conditions).includes('project.phase'))) return true;
  // what the other facts read: the node, what is above it, and what it waits on
  const incoming = (await tx
    .select()
    .from(edges)
    .where(and(eq(edges.user_id, userId), eq(edges.successor_id, node.id), isNull(edges.deleted_at)))) as CoreEdge[];
  const [above, before] = await Promise.all([loadUp(tx, userId, [node.id]), loadLive(tx, userId, incoming.map((e) => e.predecessor_id))]);
  const ctx = buildFactContext({ nodes: [...above, ...before], edges: incoming });
  // the instant the engine reads the trigger at (triggerInstantIso in rules/engine.ts)
  const at = isoToEpochMillis(kind === 'task_completed' && node.completed_at !== null ? node.completed_at : node.created_at);
  return matching.some((r) => evalPredicate(r.conditions, node, ctx, at) === 'true');
}
