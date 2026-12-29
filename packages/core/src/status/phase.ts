/**
 * Project phase derivation (§7.1): a project's phase aggregates its
 * descendant tasks' execution signals.
 *
 * `completed` — every task done (non-empty) · `executing` — any task ongoing
 * or done · `planned` — any task scheduled · `idle` — otherwise (including
 * projects with no tasks yet).
 *
 * Deliberately rule-free: phase only reads completion facts, open entries and
 * committed blocks — never blocker rules. Blocker rules may reference
 * `project.phase` (§9.2), so deriving phase from rule-dependent statuses
 * would recurse; deriving it from execution facts terminates by construction
 * and matches the product meaning ("has work happened / is work booked").
 */
import type { Uuid } from '../domain/primitives';
import { revisionOf } from '../graph/revision';
import { descendantsOf } from '../graph/tree';
import type { Instant } from '../time/instant';

import type { FactContext } from './context';
import { projectTasksComplete } from './milestones';

export type ProjectPhase = 'completed' | 'executing' | 'planned' | 'idle';

/**
 * The phases already worked out for a set of facts, at the last instant asked
 * about. A rule on `project.phase` asks it for every task of the project, and the
 * answer walks all of them.
 */
interface Phases {
  now: Instant;
  factsAt: number;
  readonly byProject: Map<Uuid, ProjectPhase>;
}
const phasesByContext = new WeakMap<FactContext, Phases>();

export function projectPhase(
  projectId: Uuid,
  ctx: FactContext,
  now: Instant,
): ProjectPhase {
  const factsAt = revisionOf(ctx.tree.byId);
  let kept = phasesByContext.get(ctx);
  if (kept === undefined) {
    kept = { now, factsAt, byProject: new Map() };
    phasesByContext.set(ctx, kept);
  } else if (kept.now !== now || kept.factsAt !== factsAt) {
    kept.now = now;
    kept.factsAt = factsAt;
    kept.byProject.clear();
  }
  let phase = kept.byProject.get(projectId);
  if (phase === undefined) {
    phase = derivePhase(projectId, ctx, now);
    kept.byProject.set(projectId, phase);
  }
  return phase;
}

function derivePhase(projectId: Uuid, ctx: FactContext, now: Instant): ProjectPhase {
  const below = descendantsOf(ctx.tree, projectId);
  let anyTask = false;
  let anyDoneOrOngoing = false;
  let anyScheduled = false;
  for (const task of below) {
    // the project's live, counted tasks (obsolete ones never count)
    if (task.node_type !== 'task' || task.completion_disposition === 'obsolete') continue;
    anyTask = true;
    if (task.completed_at !== null || ctx.openEntryFor(task.id) !== undefined) {
      anyDoneOrOngoing = true;
    } else if (ctx.hasCommittedBlockAtOrAfter(task.id, now)) {
      anyScheduled = true;
    }
  }
  if (!anyTask) return 'idle';

  // all done, unless reopened by hand since (isProjectComplete)
  if (projectTasksComplete(ctx.tree.byId.get(projectId), below)) return 'completed';
  if (anyDoneOrOngoing) return 'executing';
  if (anyScheduled) return 'planned';
  return 'idle';
}
