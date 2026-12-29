/**
 * Roadmap Milestones (§Roadmap): element/project groups within a roadmap that
 * collectively gate downstream projects and tasks when `blocking` is true.
 *
 * Stored in `roadmap.attributes.milestones` so no schema migration or extra
 * PowerSync table is needed; client and server derive task blocking identically
 * from synced `nodes` + `edges` rows.
 *
 * Note on terminology: project-level `node_type = 'milestone'` nodes remain
 * task groups within a single project. User-facing "Milestone" refers strictly
 * to these Roadmap Milestones.
 */
import type { Node } from '../domain/entities';
import type { JsonObject, Uuid } from '../domain/primitives';
import type { EdgeIndex } from '../graph/dag';
import { revisionOf } from '../graph/revision';
import { ancestorsOf, childrenOf, descendantsOf, getNode, type TreeIndex } from '../graph/tree';

export const MAX_ROADMAP_MILESTONES = 32;
const MAX_MILESTONE_REFS = 200;
const MAX_ID_LEN = 64;
const MAX_NAME_LEN = 80;

export interface RoadmapMilestone {
  readonly id: string;
  readonly name: string;
  /** When true, downstream projects/milestones/tasks are blocked until all member projects finish. When false, non-blocking checkpoint. */
  readonly blocking: boolean;
  /** Project IDs belonging to / feeding into this milestone. */
  readonly projectIds: readonly Uuid[];
  /** Downstream item IDs (project IDs or milestone IDs) that come after this milestone. */
  readonly afterIds: readonly string[];
  /** Optional Free flow board position. */
  readonly x?: number;
  readonly y?: number;
  /** Decisions (roadmap decision ids) drawn inside this milestone's glass in Free flow. Grouping only: they never gate anything. */
  readonly decisionIds?: readonly string[];
  /** Free flow: extra room (board px) its glass reaches past its members on each side, set by dragging an edge. */
  readonly grow?: MilestoneGrow;
}

/** How far a milestone's glass is stretched past its members, per side (board px, never negative). */
export interface MilestoneGrow {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
}
/** No side of a milestone's glass may be stretched past this. */
export const MAX_MILESTONE_GROW = 4000;

const readGrow = (raw: unknown): MilestoneGrow | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Readonly<Record<string, unknown>>;
  const side = (k: string) => Math.min(MAX_MILESTONE_GROW, Math.max(0, Math.round(num(o[k]) ?? 0)));
  const g = { l: side('l'), t: side('t'), r: side('r'), b: side('b') };
  return g.l || g.t || g.r || g.b ? g : undefined;
};

export interface RoadmapMilestoneEval {
  readonly milestone: RoadmapMilestone;
  /** Valid live member project IDs belonging to the roadmap. */
  readonly memberProjectIds: readonly Uuid[];
  readonly completedMemberIds: readonly Uuid[];
  readonly incompleteMemberIds: readonly Uuid[];
  /** True when there are no member projects or every live member project is complete. */
  readonly satisfied: boolean;
  /** True when blocking === true and !satisfied. */
  readonly currentlyBlocking: boolean;
  /** Live project IDs downstream of this milestone (ordered in roadmap project order). */
  readonly downstreamProjectIds: readonly Uuid[];
}

export interface RoadmapMilestoneGraphEval {
  readonly milestones: readonly RoadmapMilestoneEval[];
  readonly byMilestoneId: ReadonlyMap<string, RoadmapMilestoneEval>;
  readonly blockingByProjectId: ReadonlyMap<Uuid, readonly RoadmapMilestone[]>;
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

const uniqueStrings = (raw: unknown, maxLen: number): string[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw.slice(0, MAX_MILESTONE_REFS)) {
    if (typeof item !== 'string' || !item || item.length > maxLen || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
};

/** Parses `attributes.milestones` safely; malformed entries are ignored without throwing. */
export function readRoadmapMilestones(attributes: unknown): RoadmapMilestone[] {
  const raw =
    attributes && typeof attributes === 'object'
      ? (attributes as Readonly<Record<string, unknown>>)['milestones']
      : undefined;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RoadmapMilestone[] = [];
  for (const item of raw.slice(0, MAX_ROADMAP_MILESTONES)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Readonly<Record<string, unknown>>;
    const id = str(obj['id'], MAX_ID_LEN);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const x = num(obj['x']);
    const y = num(obj['y']);
    const decisionIds = uniqueStrings(obj['decisionIds'], MAX_ID_LEN);
    const grow = readGrow(obj['grow']);
    out.push({
      id,
      name: str(obj['name'], MAX_NAME_LEN),
      blocking: obj['blocking'] !== false,
      projectIds: uniqueStrings(obj['projectIds'], MAX_ID_LEN),
      afterIds: uniqueStrings(obj['afterIds'], MAX_ID_LEN).filter((a) => a !== id),
      ...(x !== undefined && y !== undefined ? { x, y } : {}),
      ...(decisionIds.length ? { decisionIds } : {}),
      ...(grow ? { grow } : {}),
    });
  }
  return out;
}

/** Returns a shallow copy of `attributes` with `milestones` updated (omitting the key when empty). */
export function withRoadmapMilestones(
  attributes: Readonly<Record<string, unknown>>,
  milestones: readonly RoadmapMilestone[],
): JsonObject {
  const next: Record<string, unknown> = { ...attributes };
  if (milestones.length === 0) {
    delete next['milestones'];
    return next as JsonObject;
  }
  next['milestones'] = milestones.slice(0, MAX_ROADMAP_MILESTONES).map((m) => ({
    id: m.id,
    name: m.name,
    blocking: m.blocking,
    projectIds: [...new Set(m.projectIds)],
    afterIds: [...new Set(m.afterIds)].filter((a) => a !== m.id),
    ...(m.x !== undefined && m.y !== undefined ? { x: Math.round(m.x), y: Math.round(m.y) } : {}),
    ...(m.decisionIds?.length ? { decisionIds: [...new Set(m.decisionIds)] } : {}),
    ...(m.grow && readGrow(m.grow) ? { grow: readGrow(m.grow) } : {}),
  }));
  return next as JsonObject;
}

/**
 * A project is complete iff it has at least one live non-obsolete task
 * descendant and every such task has `completed_at !== null` — never by hand.
 * Reopened by hand (`attributes.reopened_at`, see phase.ts), it stays open even
 * at 100% until a task is completed after the reopen.
 */
export function isProjectComplete(tree: TreeIndex, projectId: Uuid): boolean {
  return projectTasksComplete(tree.byId.get(projectId), descendantsOf(tree, projectId));
}

/** `isProjectComplete` over the project's descendants (non-tasks and obsolete tasks are skipped). */
export function projectTasksComplete(project: Node | undefined, descendants: readonly Node[]): boolean {
  // when each task was done matters only to a project that was reopened by hand
  const reopened = project ? projectReopenedAt(project) : null;
  let taskCount = 0;
  let lastDone = -Infinity;
  for (const node of descendants) {
    if (node.node_type !== 'task') continue;
    if (node.completion_disposition === 'obsolete') continue;
    taskCount += 1;
    if (node.completed_at === null) return false;
    if (reopened !== null) lastDone = Math.max(lastDone, Date.parse(node.completed_at));
  }
  if (taskCount === 0) return false;
  return reopened === null || lastDone > reopened;
}

/**
 * Reopening a complete project by hand stamps this attribute (an ISO instant);
 * the project then stays open until a task is completed after that moment.
 */
export const PROJECT_REOPENED_AT = 'reopened_at';

/** When the project was last reopened by hand (epoch ms), or null. */
export function projectReopenedAt(project: Pick<Node, 'attributes'>): number | null {
  const raw = (project.attributes as Record<string, unknown> | null | undefined)?.[PROJECT_REOPENED_AT];
  if (typeof raw !== 'string') return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

/** Evaluates all Roadmap Milestones for one roadmap against the live tree and dependency edges. */
export function evaluateRoadmapMilestones(
  tree: TreeIndex,
  edgeIndex: EdgeIndex,
  roadmapNode: Node,
): RoadmapMilestoneGraphEval {
  const milestones = readRoadmapMilestones(roadmapNode.attributes);
  if (milestones.length === 0) {
    return {
      milestones: [],
      byMilestoneId: new Map(),
      blockingByProjectId: new Map(),
    };
  }

  const liveProjects = childrenOf(tree, roadmapNode.id).filter((n) => n.node_type === 'project');
  const liveProjectIds = new Set<Uuid>(liveProjects.map((p) => p.id));
  const projectOrder = new Map<Uuid, number>(liveProjects.map((p, i) => [p.id, i]));
  const milestoneById = new Map<string, RoadmapMilestone>(milestones.map((m) => [m.id, m]));

  // The project of this roadmap a live node is inside of (or is), so project-to-project
  // and inner FS/SS edges roll up identically to roadmap-model. Asked only of the ends
  // of dependencies: there are far fewer of those than nodes. (In a corrupt parent loop
  // a node is inside several: the last in roadmap order.)
  const projectAt = (id: Uuid): Uuid | undefined => {
    const node = tree.byId.get(id);
    if (node === undefined) return undefined;
    let found = projectOrder.has(id) ? id : undefined;
    for (const { id: above } of ancestorsOf(tree, id)) {
      const order = projectOrder.get(above);
      if (order !== undefined && (found === undefined || order > projectOrder.get(found)!)) found = above;
    }
    return found;
  };

  const projectOutgoing = new Map<Uuid, Set<Uuid>>();
  for (const [nid, edges] of edgeIndex.outgoing) {
    const from = edges.length > 0 ? projectAt(nid) : undefined;
    if (from === undefined) continue;
    for (const edge of edges) {
      if (edge.edge_type !== 'FS' && edge.edge_type !== 'SS') continue;
      const to = projectAt(edge.successor_id);
      if (to === undefined || to === from) continue;
      let set = projectOutgoing.get(from);
      if (!set) {
        set = new Set<Uuid>();
        projectOutgoing.set(from, set);
      }
      set.add(to);
    }
  }

  const completedCache = new Map<Uuid, boolean>();
  const projectDone = (pid: Uuid): boolean => {
    let done = completedCache.get(pid);
    if (done === undefined) {
      done = isProjectComplete(tree, pid);
      completedCache.set(pid, done);
    }
    return done;
  };

  const memberIdsByMilestone = new Map<string, readonly Uuid[]>();
  for (const m of milestones) {
    const members: Uuid[] = [];
    for (const pid of m.projectIds) {
      if (liveProjectIds.has(pid)) members.push(pid);
    }
    memberIdsByMilestone.set(m.id, members);
  }

  const computeDownstreamProjects = (m: RoadmapMilestone, memberSet: ReadonlySet<Uuid>): Uuid[] => {
    const visitedProjects = new Set<Uuid>();
    const visitedMilestones = new Set<string>([m.id]);
    const queue: ({ kind: 'project'; id: Uuid } | { kind: 'milestone'; id: string })[] = [];

    const enqueueTarget = (targetId: string) => {
      if (liveProjectIds.has(targetId)) {
        if (!memberSet.has(targetId)) queue.push({ kind: 'project', id: targetId });
      } else if (milestoneById.has(targetId) && !visitedMilestones.has(targetId)) {
        queue.push({ kind: 'milestone', id: targetId });
      }
    };

    for (const targetId of m.afterIds) enqueueTarget(targetId);

    // breadth first: the queue grows while it is read through
    for (const item of queue) {
      if (item.kind === 'project') {
        if (visitedProjects.has(item.id) || memberSet.has(item.id)) continue;
        visitedProjects.add(item.id);
        for (const nextPid of projectOutgoing.get(item.id) ?? []) {
          if (!visitedProjects.has(nextPid) && !memberSet.has(nextPid)) {
            queue.push({ kind: 'project', id: nextPid });
          }
        }
      } else {
        if (visitedMilestones.has(item.id)) continue;
        visitedMilestones.add(item.id);
        const childMilestone = milestoneById.get(item.id);
        if (!childMilestone) continue;
        for (const pid of memberIdsByMilestone.get(childMilestone.id) ?? []) {
          enqueueTarget(pid);
        }
        for (const aid of childMilestone.afterIds) {
          enqueueTarget(aid);
        }
      }
    }

    return [...visitedProjects].sort((a, b) => (projectOrder.get(a) ?? 0) - (projectOrder.get(b) ?? 0));
  };

  const evals: RoadmapMilestoneEval[] = [];
  const byMilestoneId = new Map<string, RoadmapMilestoneEval>();
  const blockingByProjectId = new Map<Uuid, RoadmapMilestone[]>();

  for (const m of milestones) {
    const memberProjectIds = memberIdsByMilestone.get(m.id) ?? [];
    const memberSet = new Set(memberProjectIds);
    const completedMemberIds: Uuid[] = [];
    const incompleteMemberIds: Uuid[] = [];
    for (const pid of memberProjectIds) {
      if (projectDone(pid)) completedMemberIds.push(pid);
      else incompleteMemberIds.push(pid);
    }
    const satisfied = memberProjectIds.length === 0 || incompleteMemberIds.length === 0;
    const currentlyBlocking = m.blocking && !satisfied;
    const downstreamProjectIds = computeDownstreamProjects(m, memberSet);

    const entry: RoadmapMilestoneEval = {
      milestone: m,
      memberProjectIds,
      completedMemberIds,
      incompleteMemberIds,
      satisfied,
      currentlyBlocking,
      downstreamProjectIds,
    };
    evals.push(entry);
    byMilestoneId.set(m.id, entry);

    if (currentlyBlocking) {
      for (const pid of downstreamProjectIds) {
        let list = blockingByProjectId.get(pid);
        if (!list) {
          list = [];
          blockingByProjectId.set(pid, list);
        }
        list.push(m);
      }
    }
  }

  return {
    milestones: evals,
    byMilestoneId,
    blockingByProjectId,
  };
}

/**
 * What is held back in each roadmap, kept until the tree or its edges change. Every
 * task of a roadmap asks the same question, and the answer reads its dependencies and
 * every task of its milestones' projects: asked anew each time, a status pass took
 * time with the SQUARE of the tasks.
 */
interface RoadmapGates {
  readonly outgoing: EdgeIndex['outgoing'];
  readonly children: TreeIndex['childrenByParent'];
  readonly nodesAt: number;
  readonly edgesAt: number;
  /** By roadmap id: its blocking milestones per project. */
  readonly byRoadmap: Map<Uuid, ReadonlyMap<Uuid, readonly RoadmapMilestone[]>>;
}
const gatesByTree = new WeakMap<TreeIndex['byId'], RoadmapGates>();

const NO_MILESTONES: readonly RoadmapMilestone[] = Object.freeze([]) as readonly RoadmapMilestone[];

function gatesOf(
  tree: TreeIndex,
  edgeIndex: EdgeIndex,
  roadmap: Node,
): ReadonlyMap<Uuid, readonly RoadmapMilestone[]> {
  let kept = gatesByTree.get(tree.byId);
  const nodesAt = revisionOf(tree.byId);
  const edgesAt = revisionOf(edgeIndex.outgoing);
  if (
    kept === undefined ||
    kept.outgoing !== edgeIndex.outgoing ||
    kept.children !== tree.childrenByParent ||
    kept.nodesAt !== nodesAt ||
    kept.edgesAt !== edgesAt
  ) {
    kept = { outgoing: edgeIndex.outgoing, children: tree.childrenByParent, nodesAt, edgesAt, byRoadmap: new Map() };
    gatesByTree.set(tree.byId, kept);
  }
  let gates = kept.byRoadmap.get(roadmap.id);
  if (gates === undefined) {
    gates = evaluateRoadmapMilestones(tree, edgeIndex, roadmap).blockingByProjectId;
    kept.byRoadmap.set(roadmap.id, gates);
  }
  return gates;
}

/** Returns all currently-blocking Roadmap Milestones blocking `projectId` (empty when unblocked). */
export function blockingMilestonesForProject(
  tree: TreeIndex,
  edgeIndex: EdgeIndex,
  projectId: Uuid,
): readonly RoadmapMilestone[] {
  const project = getNode(tree, projectId);
  if (!project || project.node_type !== 'project' || project.parent_id === null) return NO_MILESTONES;
  const roadmap = getNode(tree, project.parent_id);
  if (!roadmap || roadmap.node_type !== 'roadmap') return NO_MILESTONES;
  return gatesOf(tree, edgeIndex, roadmap).get(project.id) ?? NO_MILESTONES;
}

/** Returns all currently-blocking Roadmap Milestones blocking `task` (empty when unblocked). */
export function blockingMilestonesForTask(
  task: Node,
  tree: TreeIndex,
  edgeIndex: EdgeIndex,
): readonly RoadmapMilestone[] {
  if (task.node_type !== 'task') return NO_MILESTONES;
  // up to the nearest project, and on to the nearest roadmap above that
  let project: Node | null = null;
  let current: Node = task;
  const above: Node[] = [];
  while (current.parent_id !== null) {
    const parent = tree.byId.get(current.parent_id);
    // (a corrupt parent loop: back where the walk has been, so there is nothing further up)
    if (parent === undefined || parent.id === task.id || above.includes(parent)) return NO_MILESTONES;
    if (project === null) {
      if (parent.node_type === 'project') project = parent;
    } else if (parent.node_type === 'roadmap') {
      return gatesOf(tree, edgeIndex, parent).get(project.id) ?? NO_MILESTONES;
    }
    above.push(parent);
    current = parent;
  }
  return NO_MILESTONES;
}

/** Fast boolean check: whether `task` is blocked by an active unsatisfied blocking Roadmap Milestone. */
export function taskBlockedByRoadmapMilestone(
  task: Node,
  tree: TreeIndex,
  edgeIndex: EdgeIndex,
): boolean {
  return blockingMilestonesForTask(task, tree, edgeIndex).length > 0;
}
