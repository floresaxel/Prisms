/**
 * When a vision is achieved — what a vision-driven outcome (attributes/outcomes.ts:
 * `FlowOutcome.visionId`) waits on.
 *
 * A vision is achieved when its CURRENT roadmap has at least one outcome and every
 * one of them is true: the "done when every outcome is true" the roadmap shows.
 *   - a plain outcome is true once at least one project delivers it and all of those are complete;
 *   - a vision-driven one once its vision is achieved, and any project delivering it is complete.
 *
 * Derived, never stored, like project completion (`isProjectComplete`): it follows the
 * tasks as they are checked off, and goes back if one is reopened. Visions that wait on
 * each other in a loop are never achieved.
 */
import { readExtras, readOutcomes } from '../attributes/outcomes';
import type { Node } from '../domain/entities';
import { currentRoadmapOf, isArchivedProject } from '../graph/archive';
import { childrenOf, type TreeIndex } from '../graph/tree';
import { isProjectComplete } from './milestones';

/** The vision a vision-driven outcome waits on, as the board shows it. */
export interface OutcomeDriver {
  readonly visionId: string;
  readonly title: string;
  readonly achieved: boolean;
}

/** Is an outcome true: its vision (if it waits on one) achieved, and every project delivering it done — at least one, without a vision. */
export const outcomeMet = (count: number, done: number, driver: OutcomeDriver | null): boolean =>
  driver ? driver.achieved && done === count : count > 0 && done === count;

const isVision = (tree: TreeIndex, id: string | undefined): id is string => {
  const n = id ? tree.byId.get(id) : undefined;
  return !!n && n.node_type === 'vision' && n.deleted_at === null;
};

/** The live projects of a roadmap (a path a decision did not take is archived, and gone). */
const liveProjects = (tree: TreeIndex, roadmapId: string): Node[] =>
  childrenOf(tree, roadmapId).filter((p) => p.node_type === 'project' && p.deleted_at === null && !isArchivedProject(p));

/** Is `visionId` achieved? `path`: the visions already being asked about, so a loop answers no. */
export function isVisionAchieved(tree: TreeIndex, visionId: string, path: ReadonlySet<string> = new Set()): boolean {
  if (path.has(visionId) || !isVision(tree, visionId)) return false;
  const roadmap = currentRoadmapOf(tree, visionId);
  if (!roadmap) return false;
  const outcomes = readOutcomes(roadmap.attributes);
  if (outcomes.length === 0) return false;
  const projects = liveProjects(tree, roadmap.id);
  const next = new Set(path).add(visionId);
  return outcomes.every((o) => {
    const delivering = projects.filter((p) => readExtras(p.attributes).outcomeId === o.id);
    const done = delivering.filter((p) => isProjectComplete(tree, p.id)).length;
    const driver: OutcomeDriver | null = isVision(tree, o.visionId) ? { visionId: o.visionId, title: '', achieved: isVisionAchieved(tree, o.visionId, next) } : null;
    return outcomeMet(delivering.length, done, driver);
  });
}

/** Every vision `visionId` waits on through its current roadmap's outcomes, and what those wait on, and so on. */
export function visionsWaitedOn(tree: TreeIndex, visionId: string): Set<string> {
  const seen = new Set<string>();
  const stack = [visionId];
  while (stack.length) {
    const roadmap = currentRoadmapOf(tree, stack.pop()!);
    if (!roadmap) continue;
    for (const o of readOutcomes(roadmap.attributes)) {
      if (!isVision(tree, o.visionId) || seen.has(o.visionId)) continue;
      seen.add(o.visionId);
      stack.push(o.visionId);
    }
  }
  return seen;
}

/**
 * Would an outcome of `visionId`'s roadmap waiting on `candidateId` close a loop? It would if
 * that is the vision itself, or the candidate already waits (however far along) on it.
 */
export const wouldLoop = (tree: TreeIndex, visionId: string | null, candidateId: string): boolean =>
  !!visionId && (candidateId === visionId || visionsWaitedOn(tree, candidateId).has(visionId));
