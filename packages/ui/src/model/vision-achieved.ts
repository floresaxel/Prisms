/**
 * How the Vision tab shows visions that wait on one another. The rule itself (when a
 * vision is achieved, what it waits on) lives in @prisms/core (status/vision-achieved.ts).
 */
import { currentRoadmapOf, isPersonalVision, isVisionAchieved, readOutcomes, type OutcomeDriver, type TreeIndex } from '@prisms/core';

import type { PentagonCount } from './vision-mark';

export { isVisionAchieved, visionsWaitedOn, wouldLoop } from '@prisms/core';

const isVision = (tree: TreeIndex, id: string | undefined): id is string => {
  const n = id ? tree.byId.get(id) : undefined;
  return !!n && n.node_type === 'vision' && n.deleted_at === null;
};

/** Every vision, as a vision-driven outcome would wait on it: its title and whether it is achieved. */
export function visionDrivers(tree: TreeIndex): Map<string, OutcomeDriver> {
  const out = new Map<string, OutcomeDriver>();
  for (const n of tree.byId.values())
    if (n.node_type === 'vision' && n.deleted_at === null) out.set(n.id, { visionId: n.id, title: n.title, achieved: isVisionAchieved(tree, n.id) });
  return out;
}

/**
 * How many pentagons each vision's mark nests in the Vision tab, from the CURRENT roadmaps only:
 *   - one vision-driven outcome makes it a triple, two or more a quadruple (the most a small mark can show);
 *   - with none of its own, a vision another one waits on is a single;
 *   - every other vision keeps the double;
 *   - the Personal vision is a single, whatever waits on what.
 * An outcome whose vision is gone is a plain one, and does not count.
 */
export function visionPentagons(tree: TreeIndex): Map<string, PentagonCount> {
  const driven = new Map<string, number>();
  const waitedOn = new Set<string>();
  for (const n of tree.byId.values()) {
    if (!isVision(tree, n.id)) continue;
    const outcomes = readOutcomes(currentRoadmapOf(tree, n.id)?.attributes ?? {}).filter((o) => isVision(tree, o.visionId));
    driven.set(n.id, outcomes.length);
    for (const o of outcomes) waitedOn.add(o.visionId!);
  }
  return new Map(
    [...driven].map(([id, count]) => [id, isPersonalVision(tree.byId.get(id)) ? 1 : count >= 2 ? 4 : count === 1 ? 3 : waitedOn.has(id) ? 1 : 2]),
  );
}
