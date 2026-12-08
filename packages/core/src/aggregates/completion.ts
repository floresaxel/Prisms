/**
 * Project & vision completion % (§7.2): weighted by estimate_minutes (fallback
 * weight 1) over descendant tasks' completed_at.
 *
 * Obsolete tasks (completed_at set, completion_disposition='obsolete') are
 * descoped: they leave the denominator entirely (neither completed nor total),
 * so an obsoleted task doesn't drag a branch toward looking incomplete.
 *
 * Vision OR-groups: roadmaps directly under a vision that share
 * `attributes.or_group_id` are mutually exclusive alternate paths. A vision's
 * completion takes the furthest (highest-completion) OR path in each OR group
 * rather than diluting across alternatives, while standalone roadmaps combine
 * normally.
 */
import type { Node } from '../domain/entities';
import type { Uuid } from '../domain/primitives';
import { childrenOf, descendantsOf, getNode, type TreeIndex } from '../graph/tree';

export interface CompletionValue {
  completedWeight: number;
  totalWeight: number;
  /** 0 when the branch has no live tasks. */
  percent: number;
}

export interface VisionOrGroupSummary {
  readonly groupId: string;
  /** Live roadmaps in this OR group (always ≥ 2), in tree sibling order. */
  readonly roadmaps: readonly Node[];
  /** Roadmap currently furthest along in this OR group. */
  readonly leadingId: Uuid;
  readonly completionByRoadmapId: ReadonlyMap<Uuid, CompletionValue>;
}

export interface VisionCompletionDetail {
  readonly completion: CompletionValue;
  /** Multi-roadmap OR groups under the vision (size ≥ 2). */
  readonly orGroups: readonly VisionOrGroupSummary[];
  /** Roadmaps currently leading their multi-roadmap OR group. */
  readonly leadingRoadmapIds: ReadonlySet<Uuid>;
  /** All roadmaps participating in a multi-roadmap OR group. */
  readonly orRoadmapIds: ReadonlySet<Uuid>;
}

export function taskWeight(task: Node): number {
  return task.estimate_minutes ?? 1;
}

export function readRoadmapOrGroupId(node: Pick<Node, 'attributes'>): string | null {
  const raw = node.attributes?.['or_group_id'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function readRoadmapAlternateOfId(node: Pick<Node, 'attributes'>): string | null {
  const raw = node.attributes?.['alternate_of_id'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function withDerived(completedWeight: number, totalWeight: number): CompletionValue {
  return {
    completedWeight,
    totalWeight,
    percent: totalWeight > 0 ? (completedWeight / totalWeight) * 100 : 0,
  };
}

interface SubtreeStats {
  completedWeight: number;
  totalWeight: number;
  tasks: number;
  openTasks: number;
}

function sumSubtreeStats(rootId: Uuid, tree: TreeIndex): SubtreeStats {
  let totalWeight = 0;
  let completedWeight = 0;
  let tasks = 0;
  let openTasks = 0;
  for (const node of descendantsOf(tree, rootId)) {
    if (node.node_type !== 'task') continue;
    if (node.completion_disposition === 'obsolete') continue; // descoped: out of the denominator
    const weight = taskWeight(node);
    tasks += 1;
    totalWeight += weight;
    if (node.completed_at !== null) completedWeight += weight;
    else openTasks += 1;
  }
  return { completedWeight, totalWeight, tasks, openTasks };
}

function effectiveRatio(s: SubtreeStats): number {
  if (s.totalWeight <= 0) return 0;
  const raw = s.completedWeight / s.totalWeight;
  return s.openTasks > 0 ? Math.min(raw, 1 - 1e-9) : raw;
}

/** True when `candidate` is further along than `best` (tiebreak: populated > empty, more done weight, earlier sibling). */
function isFurtherOrPath(candidate: SubtreeStats, best: SubtreeStats): boolean {
  const cr = effectiveRatio(candidate);
  const br = effectiveRatio(best);
  if (Math.abs(cr - br) > 1e-12) return cr > br;
  const cPop = candidate.tasks > 0;
  const bPop = best.tasks > 0;
  if (cPop !== bPop) return cPop;
  if (candidate.completedWeight !== best.completedWeight) {
    return candidate.completedWeight > best.completedWeight;
  }
  return false;
}

/**
 * Vision completion accounting for OR-group roadmaps: each multi-roadmap OR
 * group contributes only its furthest (highest-completion) roadmap, while
 * standalone roadmaps sum normally.
 */
export function visionCompletion(visionId: Uuid, tree: TreeIndex): VisionCompletionDetail {
  const children = childrenOf(tree, visionId);
  const roadmaps: Node[] = [];
  let total = 0;
  let completed = 0;

  for (const child of children) {
    if (child.node_type === 'roadmap') {
      roadmaps.push(child);
    } else {
      const s = sumSubtreeStats(child.id, tree);
      total += s.totalWeight;
      completed += s.completedWeight;
    }
  }

  const grouped = new Map<string, Node[]>();
  for (const r of roadmaps) {
    const gid = readRoadmapOrGroupId(r);
    if (!gid) {
      const s = sumSubtreeStats(r.id, tree);
      total += s.totalWeight;
      completed += s.completedWeight;
    } else {
      const list = grouped.get(gid);
      if (list) list.push(r);
      else grouped.set(gid, [r]);
    }
  }

  const orGroups: VisionOrGroupSummary[] = [];
  const leadingRoadmapIds = new Set<Uuid>();
  const orRoadmapIds = new Set<Uuid>();

  for (const [groupId, members] of grouped) {
    if (members.length === 1) {
      const only = members[0]!;
      const s = sumSubtreeStats(only.id, tree);
      total += s.totalWeight;
      completed += s.completedWeight;
      continue;
    }
    const completionByRoadmapId = new Map<Uuid, CompletionValue>();
    let bestNode = members[0]!;
    let bestStats = sumSubtreeStats(bestNode.id, tree);
    completionByRoadmapId.set(bestNode.id, withDerived(bestStats.completedWeight, bestStats.totalWeight));
    orRoadmapIds.add(bestNode.id);

    for (let i = 1; i < members.length; i += 1) {
      const r = members[i]!;
      const s = sumSubtreeStats(r.id, tree);
      completionByRoadmapId.set(r.id, withDerived(s.completedWeight, s.totalWeight));
      orRoadmapIds.add(r.id);
      if (isFurtherOrPath(s, bestStats)) {
        bestNode = r;
        bestStats = s;
      }
    }

    total += bestStats.totalWeight;
    completed += bestStats.completedWeight;
    leadingRoadmapIds.add(bestNode.id);
    orGroups.push({
      groupId,
      roadmaps: members,
      leadingId: bestNode.id,
      completionByRoadmapId,
    });
  }

  return {
    completion: withDerived(completed, total),
    orGroups,
    leadingRoadmapIds,
    orRoadmapIds,
  };
}

export function canonicalCompletion(nodeId: Uuid, tree: TreeIndex): CompletionValue {
  const node = getNode(tree, nodeId);
  if (node?.node_type === 'vision') {
    return visionCompletion(nodeId, tree).completion;
  }
  const s = sumSubtreeStats(nodeId, tree);
  return withDerived(s.completedWeight, s.totalWeight);
}

/** A completion-state transition for a task already counted in totalWeight. */
export interface CompletionToggle {
  weight: number;
  completed: boolean;
}

export function incrementalCompletion(
  prev: CompletionValue,
  toggle: CompletionToggle,
): CompletionValue {
  const delta = toggle.completed ? toggle.weight : -toggle.weight;
  return withDerived(prev.completedWeight + delta, prev.totalWeight);
}
