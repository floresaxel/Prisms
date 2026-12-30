/**
 * Copying a roadmap as an alternate (an "OR plan") under the same vision: what to
 * create, with every id and reference mapped. Pure; the caller sends the commands.
 */
import { readRoadmapOrGroupId } from '../aggregates/completion';
import type { Edge, Node } from '../domain/entities';
import { descendantsOf, type TreeIndex } from '../graph/tree';

export interface ClonedNodeSpec {
  readonly sourceId: string;
  readonly id: string;
  readonly parentId: string;
  readonly nodeType: 'roadmap' | 'project' | 'milestone' | 'task';
  readonly title: string;
  readonly description: string;
  readonly sortOrder: string;
  readonly startDate: string | null;
  readonly dueDate: string | null;
  readonly estimateMinutes: number | null;
  readonly attributes: Record<string, unknown>;
}

export interface ClonedEdgeSpec {
  readonly id: string;
  readonly predecessorId: string;
  readonly successorId: string;
  readonly edgeType: Edge['edge_type'];
  readonly lagMinutes: number;
}

export interface RoadmapClonePlan {
  readonly sourceRoadmap: Node;
  readonly visionId: string;
  readonly orGroupId: string;
  readonly needsSourceGroupUpdate: boolean;
  readonly sourceUpdatedAttributes: Record<string, unknown>;
  readonly newRoadmapId: string;
  readonly nodes: readonly ClonedNodeSpec[];
  readonly edges: readonly ClonedEdgeSpec[];
  readonly nodeIdMap: ReadonlyMap<string, string>;
  readonly counts: {
    readonly projects: number;
    readonly milestones: number;
    readonly tasks: number;
    readonly edges: number;
    readonly outcomes: number;
  };
}

/** Suggest a non-colliding "(OR)" title for an alternate roadmap under the same vision. */
export function nextAlternateTitle(sourceTitle: string, siblings: readonly Pick<Node, 'title'>[]): string {
  const base = sourceTitle.replace(/\s*\(OR(?:\s+\d+)?\)\s*$/, '').trim() || sourceTitle.trim();
  const taken = new Set(siblings.map((s) => s.title.trim().toLowerCase()));
  const first = `${base} (OR)`;
  if (!taken.has(first.toLowerCase())) return first;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${base} (OR ${n})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} (OR ${siblings.length + 1})`;
}

function cloneRoadmapAttributes(
  sourceAttrs: Record<string, unknown>,
  sourceRoadmapId: string,
  orGroupId: string,
  mintId: () => string,
): { attributes: Record<string, unknown>; outcomeIdMap: Map<string, string>; outcomesCount: number } {
  const outcomeIdMap = new Map<string, string>();
  const rawOutcomes = sourceAttrs['outcomes'];
  let clonedOutcomes: Record<string, unknown>[] | undefined;
  if (Array.isArray(rawOutcomes)) {
    clonedOutcomes = [];
    for (const item of rawOutcomes) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const oldId = typeof obj['id'] === 'string' ? obj['id'] : '';
      const freshId = mintId();
      if (oldId) outcomeIdMap.set(oldId, freshId);
      clonedOutcomes.push({ ...obj, id: freshId });
    }
  }
  const attributes: Record<string, unknown> = {
    ...sourceAttrs,
    or_group_id: orGroupId,
    alternate_of_id: sourceRoadmapId,
    ...(clonedOutcomes !== undefined ? { outcomes: clonedOutcomes } : {}),
  };
  return { attributes, outcomeIdMap, outcomesCount: clonedOutcomes?.length ?? 0 };
}

/**
 * Plan a complete offline-first duplication of `sourceRoadmapId` as an alternate
 * OR plan under the same vision: roadmap + outcomes/attributes, projects (with
 * remapped `outcome_id`), milestones, non-obsolete tasks (starting open), and
 * internal dependency edges.
 */
export function planRoadmapClone(
  tree: TreeIndex,
  edges: readonly Edge[],
  sourceRoadmapId: string,
  opts: { title: string; sortOrder: string; mintId: () => string },
): RoadmapClonePlan | null {
  const source = tree.byId.get(sourceRoadmapId);
  if (!source || source.node_type !== 'roadmap' || !source.parent_id) return null;

  const existingGroup = readRoadmapOrGroupId(source);
  const orGroupId = existingGroup ?? opts.mintId();
  const needsSourceGroupUpdate = existingGroup === null;
  const sourceUpdatedAttributes: Record<string, unknown> = {
    ...source.attributes,
    or_group_id: orGroupId,
  };

  const newRoadmapId = opts.mintId();
  const { attributes: roadmapAttrs, outcomeIdMap, outcomesCount } = cloneRoadmapAttributes(
    source.attributes,
    source.id,
    orGroupId,
    opts.mintId,
  );

  const nodeIdMap = new Map<string, string>([[source.id, newRoadmapId]]);
  const nodes: ClonedNodeSpec[] = [
    {
      sourceId: source.id,
      id: newRoadmapId,
      parentId: source.parent_id,
      nodeType: 'roadmap',
      title: opts.title,
      description: source.description,
      sortOrder: opts.sortOrder,
      startDate: null,
      dueDate: null,
      estimateMinutes: null,
      attributes: roadmapAttrs,
    },
  ];

  let projects = 0;
  let milestones = 0;
  let tasks = 0;

  // `descendantsOf` visits depth-first pre-order (parents strictly before children).
  for (const n of descendantsOf(tree, source.id)) {
    if (n.node_type === 'task' && n.completion_disposition === 'obsolete') continue;
    if (n.node_type !== 'project' && n.node_type !== 'milestone' && n.node_type !== 'task') continue;
    const mappedParent = n.parent_id ? nodeIdMap.get(n.parent_id) : undefined;
    if (!mappedParent) continue;

    const copyId = opts.mintId();
    nodeIdMap.set(n.id, copyId);

    const attrs: Record<string, unknown> = { ...n.attributes };
    if (n.node_type === 'project' && typeof attrs['outcome_id'] === 'string') {
      const mappedOutcome = outcomeIdMap.get(attrs['outcome_id']);
      if (mappedOutcome) attrs['outcome_id'] = mappedOutcome;
    }

    if (n.node_type === 'project') projects += 1;
    else if (n.node_type === 'milestone') milestones += 1;
    else tasks += 1;

    nodes.push({
      sourceId: n.id,
      id: copyId,
      parentId: mappedParent,
      nodeType: n.node_type,
      title: n.title,
      description: n.description,
      sortOrder: n.sort_order,
      startDate: n.start_date,
      dueDate: n.due_date,
      estimateMinutes: n.estimate_minutes !== null && n.estimate_minutes > 0 ? n.estimate_minutes : null,
      attributes: attrs,
    });
  }

  const clonedEdges: ClonedEdgeSpec[] = [...edges]
    .filter((e) => e.deleted_at === null && nodeIdMap.has(e.predecessor_id) && nodeIdMap.has(e.successor_id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((e) => ({
      id: opts.mintId(),
      predecessorId: nodeIdMap.get(e.predecessor_id)!,
      successorId: nodeIdMap.get(e.successor_id)!,
      edgeType: e.edge_type,
      lagMinutes: e.lag_minutes,
    }));

  return {
    sourceRoadmap: source,
    visionId: source.parent_id,
    orGroupId,
    needsSourceGroupUpdate,
    sourceUpdatedAttributes,
    newRoadmapId,
    nodes,
    edges: clonedEdges,
    nodeIdMap,
    counts: {
      projects,
      milestones,
      tasks,
      edges: clonedEdges.length,
      outcomes: outcomesCount,
    },
  };
}
