/**
 * Projects › Web — pure radial model, topological sub-ring layout engine,
 * and curved SVG connector geometry.
 *
 * Concepts mirrored faithfully from existing modules:
 * - Outcomes live on the project node (`project.attributes.outcomes`), reading/
 *   writing via `readOutcomes` / `withOutcomes` from `./roadmap-flow` so the
 *   shape stays identical across the app.
 * - Task-to-outcome links live on each task (`task.attributes.outcome_id`),
 *   keeping every unrelated attribute key intact.
 * - Task-to-task blockers come from `@prisms/core` dependency edges (`Edge`),
 *   driving automatic topological reorganization: blocked tasks step outward
 *   into outer concentric sub-rings ahead of nothing they block, while angular
 *   dependency-tree + barycenter ordering clusters chains and fan-outs cleanly
 *   with zero card collisions.
 */
import {
  asEpochMillis,
  buildEdgeIndex,
  canonicalCompletion,
  descendantsOf,
  incomingEdges,
  outgoingEdges,
  taskStatus,
  topologicalOrder,
  type Edge,
  type EdgeIndex,
  type FactContext,
  type Instant,
  type Node,
  type TaskStatus,
  type TreeIndex,
} from '@prisms/core';

import { readOutcomes, withOutcomes, type FlowOutcome } from './roadmap-flow';

export { readOutcomes, withOutcomes, type FlowOutcome };

// --- Card & Ring Geometry Constants -----------------------------------------

export interface BoxSize {
  readonly w: number;
  readonly h: number;
}

export const WEB_CENTER_SIZE: BoxSize = { w: 152, h: 104 };
export const WEB_OUTCOME_SIZE: BoxSize = { w: 148, h: 74 };
export const WEB_TASK_SIZE: BoxSize = { w: 152, h: 66 };
export const WEB_CLEARANCE = 16;

// Minimum radial step exceeds diagonal of (box + clearance) so two boxes on
// adjacent rings never collide even at the worst diagonal angle.
const GAP_CENTER_TO_INNER = 200;
const GAP_INNER_TO_OUTER = 192;
const GAP_BETWEEN_SUBRINGS = 188;
const MIN_INNER_RADIUS = 204;
const MIN_OUTER_RADIUS = 396;
const CANVAS_PADDING = 76;

const MAX_TEXT_LEN = 64;
const MAX_TASKS_PER_SECTOR_LANE_MULTI = 5;
const MAX_TASKS_PER_SECTOR_LANE_SINGLE = 9;

// --- Task Outcome Attributes ------------------------------------------------

/** Read a task's linked outcome id, optionally filtering against valid outcome ids. */
export function readTaskOutcomeId(
  attributes: unknown,
  validOutcomeIds?: ReadonlySet<string>,
): string | null {
  if (!attributes || typeof attributes !== 'object') return null;
  const raw = (attributes as Record<string, unknown>)['outcome_id'];
  if (typeof raw !== 'string') return null;
  const id = raw.trim().slice(0, MAX_TEXT_LEN);
  if (!id) return null;
  if (validOutcomeIds && !validOutcomeIds.has(id)) return null;
  return id;
}

/** Return a shallow-copied task `attributes` record with `outcome_id` set or removed. */
export function withTaskOutcome(
  attributes: Readonly<Record<string, unknown>>,
  outcomeId: string | null,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attributes };
  const clean = outcomeId ? outcomeId.trim().slice(0, MAX_TEXT_LEN) : '';
  if (clean) next['outcome_id'] = clean;
  else delete next['outcome_id'];
  return next;
}

// --- Web Model --------------------------------------------------------------

export interface WebTaskNode {
  readonly id: string;
  readonly node: Node;
  readonly title: string;
  readonly milestoneTitle: string | null;
  readonly outcomeId: string | null;
  readonly status: TaskStatus;
  readonly isDone: boolean;
  readonly estimateMinutes: number | null;
  readonly dueDate: string | null;
  readonly sortOrder: string;
  /** Ids of visible project tasks that block this task (predecessors). */
  readonly blockedByIds: readonly string[];
  /** Ids of visible project tasks blocked by this task (successors). */
  readonly blocksIds: readonly string[];
  /** Blockers coming from outside this project's visible task set. */
  readonly externalBlockerCount: number;
}

export interface WebEdge {
  readonly id: string;
  readonly edge: Edge;
  readonly predecessorId: string;
  readonly successorId: string;
  readonly edgeType: Edge['edge_type'];
  readonly crossOutcome: boolean;
}

export interface WebModel {
  readonly project: Node;
  readonly outcomes: readonly FlowOutcome[];
  readonly tasks: readonly WebTaskNode[];
  readonly byId: ReadonlyMap<string, WebTaskNode>;
  readonly edges: readonly WebEdge[];
  readonly unlinkedCount: number;
  readonly completionPercent: number;
  readonly completedCount: number;
  readonly totalCount: number;
}

export interface WebModelOptions {
  readonly includeCompleted?: boolean;
}

function compareTasks(a: Node, b: Node): number {
  if (a.sort_order !== b.sort_order) return a.sort_order < b.sort_order ? -1 : 1;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function nearestMilestoneTitle(tree: TreeIndex, projectId: string, node: Node): string | null {
  let cursor = node.parent_id;
  while (cursor && cursor !== projectId) {
    const ancestor = tree.byId.get(cursor);
    if (!ancestor) break;
    if (ancestor.node_type === 'milestone') return ancestor.title;
    cursor = ancestor.parent_id;
  }
  return null;
}

/** Build the reactive domain model for one project's Radial Web view. */
export function buildProjectWebModel(
  tree: TreeIndex,
  edgeIndex: EdgeIndex,
  factContext: FactContext,
  projectId: string,
  now: Instant = asEpochMillis(Date.now()),
  options: WebModelOptions = {},
): WebModel | null {
  const project = tree.byId.get(projectId);
  if (!project || project.node_type !== 'project' || project.deleted_at !== null) return null;

  const includeCompleted = options.includeCompleted ?? true;
  const outcomes = readOutcomes(project.attributes);
  const validOutcomes = new Set(outcomes.map((o) => o.id));

  const allLiveTasks = descendantsOf(tree, project.id)
    .filter((n) => n.node_type === 'task' && n.completion_disposition !== 'obsolete')
    .sort(compareTasks);

  let completedCount = 0;
  for (const t of allLiveTasks) {
    if (t.completed_at !== null) completedCount += 1;
  }

  const visibleNodes = includeCompleted
    ? allLiveTasks
    : allLiveTasks.filter((t) => t.completed_at === null);
  const visibleIds = new Set(visibleNodes.map((n) => n.id));

  const tasks: WebTaskNode[] = [];
  const byId = new Map<string, WebTaskNode>();
  const outcomeByTask = new Map<string, string | null>();
  let unlinkedCount = 0;

  for (const node of visibleNodes) {
    const outcomeId = readTaskOutcomeId(node.attributes, validOutcomes);
    outcomeByTask.set(node.id, outcomeId);
    if (!outcomeId) unlinkedCount += 1;
  }

  const edges: WebEdge[] = [];
  const seenEdges = new Set<string>();

  for (const node of visibleNodes) {
    const blockedByIds: string[] = [];
    const blocksIds: string[] = [];
    let externalBlockerCount = 0;

    for (const edge of incomingEdges(edgeIndex, node.id)) {
      if (visibleIds.has(edge.predecessor_id)) {
        blockedByIds.push(edge.predecessor_id);
        if (!seenEdges.has(edge.id)) {
          seenEdges.add(edge.id);
          edges.push({
            id: edge.id,
            edge,
            predecessorId: edge.predecessor_id,
            successorId: edge.successor_id,
            edgeType: edge.edge_type,
            crossOutcome: outcomeByTask.get(edge.predecessor_id) !== outcomeByTask.get(edge.successor_id),
          });
        }
      } else if (edge.predecessor_id !== node.id) {
        externalBlockerCount += 1;
      }
    }

    for (const edge of outgoingEdges(edgeIndex, node.id)) {
      if (visibleIds.has(edge.successor_id)) blocksIds.push(edge.successor_id);
    }

    const item: WebTaskNode = {
      id: node.id,
      node,
      title: node.title,
      milestoneTitle: nearestMilestoneTitle(tree, project.id, node),
      outcomeId: outcomeByTask.get(node.id) ?? null,
      status: taskStatus(node, factContext, now),
      isDone: node.completed_at !== null,
      estimateMinutes: node.estimate_minutes ?? null,
      dueDate: node.due_date ?? null,
      sortOrder: node.sort_order,
      blockedByIds,
      blocksIds,
      externalBlockerCount,
    };
    tasks.push(item);
    byId.set(item.id, item);
  }

  const completion = canonicalCompletion(project.id, tree);
  return {
    project,
    outcomes,
    tasks,
    byId,
    edges,
    unlinkedCount,
    completionPercent: completion.percent,
    completedCount,
    totalCount: allLiveTasks.length,
  };
}

// --- Radial Layout & Topological Reorganization Engine ------------------------

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface WebOutcomePlacement {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly radius: number;
  readonly sectorStart: number;
  readonly sectorEnd: number;
  readonly taskCount: number;
}

export interface WebTaskPlacement {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly radius: number;
  readonly topoDepth: number;
  readonly ringIndex: number;
}

export interface WebLayout {
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
  readonly innerRadius: number;
  readonly ringRadii: readonly number[];
  readonly outcomes: ReadonlyMap<string, WebOutcomePlacement>;
  readonly tasks: ReadonlyMap<string, WebTaskPlacement>;
  readonly sectorAngles: readonly number[];
}

/**
 * Compute cycle-safe topological order and longest dependency chain depth (`0` = no internal blockers).
 * Falls back cleanly to Kahn peeling when synced data transiently carries a cycle.
 */
export function computeTopologicalDepths(model: WebModel): {
  readonly order: readonly string[];
  readonly depths: ReadonlyMap<string, number>;
} {
  const ids = model.tasks.map((t) => t.id);
  const index = buildEdgeIndex(model.edges.map((e) => e.edge));

  const topo = topologicalOrder(index, ids);
  const depths = new Map<string, number>();

  if (topo.ok) {
    for (const id of topo.value) {
      let d = 0;
      const task = model.byId.get(id);
      if (task) {
        for (const predId of task.blockedByIds) {
          const pd = depths.get(predId);
          if (pd !== undefined && pd + 1 > d) d = pd + 1;
        }
      }
      depths.set(id, d);
    }
    return { order: topo.value, depths };
  }

  // Transient cycle fallback: iterative greedy peel keeping acyclic depth progression.
  const remaining = new Set(ids);
  const inDeg = new Map<string, number>();
  for (const t of model.tasks) inDeg.set(t.id, t.blockedByIds.length);
  const order: string[] = [];

  while (remaining.size > 0) {
    let pick: string | null = null;
    for (const id of remaining) {
      if ((inDeg.get(id) ?? 0) === 0) {
        pick = id;
        break;
      }
    }
    if (!pick) {
      // Break cycle deterministically by picking lowest current in-degree.
      let bestDeg = Infinity;
      for (const id of remaining) {
        const d = inDeg.get(id) ?? 0;
        if (d < bestDeg) {
          bestDeg = d;
          pick = id;
        }
      }
    }
    if (!pick) break;
    remaining.delete(pick);
    order.push(pick);

    const node = model.byId.get(pick);
    let myDepth = 0;
    if (node) {
      for (const predId of node.blockedByIds) {
        const pd = depths.get(predId);
        if (pd !== undefined && pd + 1 > myDepth) myDepth = pd + 1;
      }
      depths.set(pick, myDepth);
      for (const succId of node.blocksIds) {
        if (remaining.has(succId)) inDeg.set(succId, Math.max(0, (inDeg.get(succId) ?? 1) - 1));
      }
    }
  }

  return { order, depths };
}

interface SectorPlan {
  readonly key: string;
  readonly outcomeId: string | null;
  readonly taskIds: readonly string[];
  readonly maxPerLane: number;
  readonly laneCountByDepth: ReadonlyMap<number, number>;
  readonly laneByTask: ReadonlyMap<string, number>;
  readonly normalizedAngleByTask: ReadonlyMap<string, number>;
}

/**
 * Order tasks within one sector along a dependency spanning forest + barycenter pass,
 * assigning normalized positions `u ∈ (0, 1)` so upstream blockers sit centered ahead of
 * the tasks they block with minimal wire crossings.
 */
function buildSectorPlan(
  key: string,
  outcomeId: string | null,
  sectorTasks: readonly WebTaskNode[],
  depths: ReadonlyMap<string, number>,
  maxTasksPerLane: number,
  maxDepth: number,
): SectorPlan {
  const sectorSet = new Set(sectorTasks.map((t) => t.id));
  const byId = new Map(sectorTasks.map((t) => [t.id, t]));

  // Spanning forest inside the sector: choose deepest internal-sector blocker as parent.
  const primaryParent = new Map<string, string | null>();
  const childrenMap = new Map<string, string[]>();
  const roots: string[] = [];

  for (const task of sectorTasks) {
    let bestPred: string | null = null;
    let bestDepth = -1;
    for (const predId of task.blockedByIds) {
      if (!sectorSet.has(predId)) continue;
      const pd = depths.get(predId) ?? 0;
      if (pd > bestDepth) {
        bestDepth = pd;
        bestPred = predId;
      }
    }
    primaryParent.set(task.id, bestPred);
    if (bestPred) {
      const list = childrenMap.get(bestPred) ?? [];
      list.push(task.id);
      childrenMap.set(bestPred, list);
    } else {
      roots.push(task.id);
    }
  }

  // Subtree breadth drives balanced angular intervals.
  const weightCache = new Map<string, number>();
  const visiting = new Set<string>();
  const subtreeWeight = (id: string): number => {
    const cached = weightCache.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 1;
    visiting.add(id);
    const kids = childrenMap.get(id) ?? [];
    const total = kids.length === 0 ? 1 : kids.reduce((acc, k) => acc + subtreeWeight(k), 0);
    visiting.delete(id);
    weightCache.set(id, total);
    return total;
  };

  for (const r of roots) subtreeWeight(r);

  // Place roots + children proportionally across [0, 1].
  const uPos = new Map<string, number>();
  const assignInterval = (id: string, a0: number, a1: number): void => {
    uPos.set(id, 0.5 * (a0 + a1));
    const kids = (childrenMap.get(id) ?? []).slice().sort((a, b) => {
      const wa = subtreeWeight(a);
      const wb = subtreeWeight(b);
      if (wa !== wb) return wb - wa;
      const ta = byId.get(a)!;
      const tb = byId.get(b)!;
      return compareTasks(ta.node, tb.node);
    });
    if (kids.length === 0) return;
    const totalW = kids.reduce((acc, k) => acc + subtreeWeight(k), 0);
    let cursor = a0;
    for (const k of kids) {
      const share = ((a1 - a0) * subtreeWeight(k)) / Math.max(1, totalW);
      assignInterval(k, cursor, cursor + share);
      cursor += share;
    }
  };

  // Place roots (subtrees first, then independent tasks cleanly).
  const orderedRoots = roots.slice().sort((a, b) => {
    const wa = subtreeWeight(a);
    const wb = subtreeWeight(b);
    if ((wa > 1) !== (wb > 1)) return wa > 1 ? -1 : 1;
    return compareTasks(byId.get(a)!.node, byId.get(b)!.node);
  });
  const totalRootW = orderedRoots.reduce((acc, r) => acc + subtreeWeight(r), 0);
  let cursor = 0;
  for (const r of orderedRoots) {
    const share = subtreeWeight(r) / Math.max(1, totalRootW);
    assignInterval(r, cursor, cursor + share);
    cursor += share;
  }

  // Group into depth buckets and refine merge-node barycenters across depths >= 1.
  const byDepth = new Map<number, WebTaskNode[]>();
  for (const t of sectorTasks) {
    const d = depths.get(t.id) ?? 0;
    const list = byDepth.get(d) ?? [];
    list.push(t);
    byDepth.set(d, list);
  }

  for (let pass = 0; pass < 2; pass++) {
    for (let d = 1; d <= maxDepth; d++) {
      const group = byDepth.get(d);
      if (!group || group.length === 0) continue;
      for (const task of group) {
        const internalPreds = task.blockedByIds.filter((pid) => sectorSet.has(pid));
        if (internalPreds.length >= 2) {
          const avg =
            internalPreds.reduce((sum, pid) => sum + (uPos.get(pid) ?? 0.5), 0) / internalPreds.length;
          uPos.set(task.id, avg);
        }
      }
      group.sort((a, b) => {
        const ua = uPos.get(a.id) ?? 0.5;
        const ub = uPos.get(b.id) ?? 0.5;
        if (Math.abs(ua - ub) > 1e-6) return ua - ub;
        return compareTasks(a.node, b.node);
      });
      // Re-spread evenly inside [0.06, 0.94] if two siblings merged onto identical barycenter.
      if (group.length > 1) {
        for (let i = 0; i < group.length; i++) {
          const prev = i > 0 ? uPos.get(group[i - 1]!.id)! : 0;
          const cur = uPos.get(group[i]!.id)!;
          if (i > 0 && cur - prev < 0.04) {
            for (let j = 0; j < group.length; j++) {
              uPos.set(group[j]!.id, (j + 0.5) / group.length);
            }
            break;
          }
        }
      }
    }
  }

  // Assign sub-lanes within each depth if a single depth exceeds maxTasksPerLane,
  // interleaving evenly across lanes so angular order stays balanced.
  const laneCountByDepth = new Map<number, number>();
  const laneByTask = new Map<string, number>();
  const normalizedAngleByTask = new Map<string, number>();
  let maxPerLane = 0;

  for (let d = 0; d <= maxDepth; d++) {
    const group = (byDepth.get(d) ?? []).slice().sort((a, b) => {
      const ua = uPos.get(a.id) ?? 0.5;
      const ub = uPos.get(b.id) ?? 0.5;
      if (Math.abs(ua - ub) > 1e-6) return ua - ub;
      return compareTasks(a.node, b.node);
    });
    if (group.length === 0) continue;

    const lanes = Math.max(1, Math.ceil(group.length / maxTasksPerLane));
    laneCountByDepth.set(d, lanes);
    maxPerLane = Math.max(maxPerLane, Math.min(group.length, maxTasksPerLane));

    // Bucket into concentric lanes cleanly in slices along uPos, keeping each lane
    // well-spaced within (0, 1).
    const perLaneBuckets: WebTaskNode[][] = Array.from({ length: lanes }, () => []);
    for (let idx = 0; idx < group.length; idx++) {
      const lane = Math.floor((idx * lanes) / group.length);
      laneByTask.set(group[idx]!.id, lane);
      perLaneBuckets[lane]!.push(group[idx]!);
    }

    for (let lane = 0; lane < lanes; lane++) {
      const bucket = perLaneBuckets[lane]!;
      const n = bucket.length;
      for (let i = 0; i < n; i++) {
        const task = bucket[i]!;
        const desired = uPos.get(task.id) ?? (i + 0.5) / n;
        // Blend dependency-tree center alignment with even slot distribution so
        // parents stay directly aligned with single/small subtrees while dense
        // rows distribute cleanly without bunching at sector walls.
        const slot = (i + 0.5) / n;
        const blended = lanes === 1 && n <= 3 ? desired * 0.72 + slot * 0.28 : slot * 0.85 + desired * 0.15;
        normalizedAngleByTask.set(task.id, Math.max(0.04, Math.min(0.96, blended)));
      }
      // Enforce strictly monotonic spacing inside each bucket.
      for (let i = 1; i < n; i++) {
        const prevT = bucket[i - 1]!;
        const curT = bucket[i]!;
        const minGap = 0.7 / Math.max(2, n);
        const prevU = normalizedAngleByTask.get(prevT.id)!;
        const curU = normalizedAngleByTask.get(curT.id)!;
        if (curU < prevU + minGap) {
          for (let j = 0; j < n; j++) {
            normalizedAngleByTask.set(bucket[j]!.id, (j + 0.5) / n);
          }
          break;
        }
      }
    }
  }

  return {
    key,
    outcomeId,
    taskIds: sectorTasks.map((t) => t.id),
    maxPerLane,
    laneCountByDepth,
    laneByTask,
    normalizedAngleByTask,
  };
}

/**
 * Exact tightest radius `R >= baseR` at which every pair of axis-aligned cards of
 * size `cardSize` placed at `angles` around the ring maintains `>= clearance` gap.
 */
function minNonOverlapRingRadius(
  angles: readonly number[],
  baseR: number,
  cardSize: BoxSize,
  clearance: number,
): number {
  if (angles.length <= 1) return baseR;
  const needX = cardSize.w + clearance;
  const needY = cardSize.h + clearance;
  let r = baseR;

  for (let i = 0; i < angles.length; i++) {
    const a1 = angles[i]!;
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    for (let j = i + 1; j < angles.length; j++) {
      const a2 = angles[j]!;
      const dc = Math.abs(c1 - Math.cos(a2));
      const ds = Math.abs(s1 - Math.sin(a2));
      if (dc < 1e-6 && ds < 1e-6) continue;
      const rx = dc > 1e-6 ? needX / dc : Infinity;
      const ry = ds > 1e-6 ? needY / ds : Infinity;
      const pairMin = Math.min(rx, ry);
      if (pairMin > r) r = pairMin;
    }
  }
  return Math.ceil(r);
}

/** Compute the collision-free radial web layout for `model`. */
export function layoutProjectWeb(model: WebModel): WebLayout {
  const { depths } = computeTopologicalDepths(model);
  let maxDepth = 0;
  for (const d of depths.values()) if (d > maxDepth) maxDepth = d;

  const grouped = new Map<string, WebTaskNode[]>();
  for (const o of model.outcomes) grouped.set(o.id, []);
  const unlinked: WebTaskNode[] = [];

  for (const task of model.tasks) {
    if (task.outcomeId && grouped.has(task.outcomeId)) {
      grouped.get(task.outcomeId)!.push(task);
    } else {
      unlinked.push(task);
    }
  }

  const sectorSpecs: Array<{ key: string; outcomeId: string | null; tasks: WebTaskNode[] }> = [];
  for (const o of model.outcomes) {
    sectorSpecs.push({ key: o.id, outcomeId: o.id, tasks: grouped.get(o.id) ?? [] });
  }
  if (unlinked.length > 0 || sectorSpecs.length === 0) {
    sectorSpecs.push({ key: '__unlinked__', outcomeId: null, tasks: unlinked });
  }

  const sectorCount = sectorSpecs.length;
  const maxPerLane =
    sectorCount === 1 ? MAX_TASKS_PER_SECTOR_LANE_SINGLE : MAX_TASKS_PER_SECTOR_LANE_MULTI;

  const plans = sectorSpecs.map((spec) =>
    buildSectorPlan(spec.key, spec.outcomeId, spec.tasks, depths, maxPerLane, maxDepth),
  );

  // Global ring offset for each topological depth ensures `ring(succ) > ring(pred)`
  // holds even across different sectors!
  const lanesAtDepth: number[] = [];
  let cursorRing = 0;
  const ringOffsetForDepth: number[] = [];
  for (let d = 0; d <= maxDepth; d++) {
    let lanes = 1;
    for (const p of plans) lanes = Math.max(lanes, p.laneCountByDepth.get(d) ?? 1);
    ringOffsetForDepth.push(cursorRing);
    lanesAtDepth.push(lanes);
    cursorRing += lanes;
  }
  const totalRings = model.tasks.length > 0 ? Math.max(1, cursorRing) : 0;

  // Compute proportional angular spans starting with Sector 0 centered at 12 o'clock (-π/2).
  const sectorGap = sectorCount > 1 ? Math.min(0.16, 0.72 / sectorCount) : 0;
  const usableCircle = Math.PI * 2 - sectorGap * sectorCount;
  const weights = plans.map((p) => {
    if (p.outcomeId === null) return Math.max(0.95, p.maxPerLane);
    if (p.taskIds.length === 0) return 0.85;
    return Math.max(1.15, p.maxPerLane);
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  const sectorBounds: Array<{ start: number; end: number; mid: number }> = [];
  const firstSpan = (usableCircle * weights[0]!) / totalWeight;
  let angleCursor = -Math.PI / 2 - firstSpan / 2;
  const sectorAngles: number[] = [];

  for (let i = 0; i < sectorCount; i++) {
    const span = (usableCircle * weights[i]!) / totalWeight;
    const start = angleCursor;
    const end = start + span;
    const mid = 0.5 * (start + end);
    sectorBounds.push({ start, end, mid });
    if (sectorCount > 1) sectorAngles.push(start - sectorGap / 2);
    angleCursor = end + sectorGap;
  }

  // Compute Outcome positions (inner ring).
  const outcomeAngles: number[] = [];
  const outcomePlans: Array<{ plan: SectorPlan; bounds: { start: number; end: number; mid: number } }> = [];
  for (let i = 0; i < plans.length; i++) {
    if (plans[i]!.outcomeId !== null) {
      outcomeAngles.push(sectorBounds[i]!.mid);
      outcomePlans.push({ plan: plans[i]!, bounds: sectorBounds[i]! });
    }
  }

  const innerRadius = Math.max(
    MIN_INNER_RADIUS,
    GAP_CENTER_TO_INNER,
    minNonOverlapRingRadius(outcomeAngles, MIN_INNER_RADIUS, WEB_OUTCOME_SIZE, WEB_CLEARANCE),
  );

  // Assign angle & ringIndex to every task.
  const taskRingAngle = new Map<string, { ringIndex: number; angle: number; topoDepth: number }>();
  const ringAngleLists: number[][] = Array.from({ length: totalRings }, () => []);

  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i]!;
    const bounds = sectorBounds[i]!;
    const span = bounds.end - bounds.start;
    // Slight inward padding so adjacent sector dividers keep visual breathing room.
    const usableStart = sectorCount > 1 ? bounds.start + Math.min(0.06, span * 0.06) : bounds.start;
    const usableEnd = sectorCount > 1 ? bounds.end - Math.min(0.06, span * 0.06) : bounds.end;

    for (const taskId of plan.taskIds) {
      const td = depths.get(taskId) ?? 0;
      const lane = plan.laneByTask.get(taskId) ?? 0;
      const ringIndex = ringOffsetForDepth[td]! + lane;
      const u = plan.normalizedAngleByTask.get(taskId) ?? 0.5;
      const angle = usableStart + u * (usableEnd - usableStart);
      taskRingAngle.set(taskId, { ringIndex, angle, topoDepth: td });
      ringAngleLists[ringIndex]!.push(angle);
    }
  }

  // Compute collision-free radius for every sub-ring.
  const ringRadii: number[] = [];
  for (let rIdx = 0; rIdx < totalRings; rIdx++) {
    const baseR =
      rIdx === 0
        ? Math.max(MIN_OUTER_RADIUS, innerRadius + GAP_INNER_TO_OUTER)
        : ringRadii[rIdx - 1]! + GAP_BETWEEN_SUBRINGS;
    const r = minNonOverlapRingRadius(
      ringAngleLists[rIdx] ?? [],
      baseR,
      WEB_TASK_SIZE,
      WEB_CLEARANCE,
    );
    ringRadii.push(r);
  }

  // Place nodes around local origin (0, 0), compute world bounds, then translate to canvas.
  const rawOutcomes = new Map<
    string,
    { x: number; y: number; angle: number; radius: number; start: number; end: number; count: number }
  >();
  let minX = -WEB_CENTER_SIZE.w / 2;
  let maxX = WEB_CENTER_SIZE.w / 2;
  let minY = -WEB_CENTER_SIZE.h / 2;
  let maxY = WEB_CENTER_SIZE.h / 2;

  const includeCircle = (radius: number, halfW: number, halfH: number) => {
    minX = Math.min(minX, -radius - halfW);
    maxX = Math.max(maxX, radius + halfW);
    minY = Math.min(minY, -radius - halfH);
    maxY = Math.max(maxY, radius + halfH);
  };

  includeCircle(innerRadius, WEB_OUTCOME_SIZE.w / 2, WEB_OUTCOME_SIZE.h / 2);

  for (const { plan, bounds } of outcomePlans) {
    const angle = bounds.mid;
    const x = Math.cos(angle) * innerRadius;
    const y = Math.sin(angle) * innerRadius;
    rawOutcomes.set(plan.outcomeId!, {
      x,
      y,
      angle,
      radius: innerRadius,
      start: bounds.start,
      end: bounds.end,
      count: plan.taskIds.length,
    });
    minX = Math.min(minX, x - WEB_OUTCOME_SIZE.w / 2);
    maxX = Math.max(maxX, x + WEB_OUTCOME_SIZE.w / 2);
    minY = Math.min(minY, y - WEB_OUTCOME_SIZE.h / 2);
    maxY = Math.max(maxY, y + WEB_OUTCOME_SIZE.h / 2);
  }

  const rawTasks = new Map<
    string,
    { x: number; y: number; angle: number; radius: number; topoDepth: number; ringIndex: number }
  >();
  for (const [taskId, info] of taskRingAngle) {
    const radius = ringRadii[info.ringIndex] ?? MIN_OUTER_RADIUS;
    const x = Math.cos(info.angle) * radius;
    const y = Math.sin(info.angle) * radius;
    rawTasks.set(taskId, {
      x,
      y,
      angle: info.angle,
      radius,
      topoDepth: info.topoDepth,
      ringIndex: info.ringIndex,
    });
    minX = Math.min(minX, x - WEB_TASK_SIZE.w / 2);
    maxX = Math.max(maxX, x + WEB_TASK_SIZE.w / 2);
    minY = Math.min(minY, y - WEB_TASK_SIZE.h / 2);
    maxY = Math.max(maxY, y + WEB_TASK_SIZE.h / 2);
  }

  const shiftX = -minX + CANVAS_PADDING;
  const shiftY = -minY + CANVAS_PADDING;
  const width = Math.ceil(maxX - minX + CANVAS_PADDING * 2);
  const height = Math.ceil(maxY - minY + CANVAS_PADDING * 2);

  const outcomes = new Map<string, WebOutcomePlacement>();
  for (const [id, o] of rawOutcomes) {
    outcomes.set(id, {
      id,
      x: Math.round(o.x + shiftX),
      y: Math.round(o.y + shiftY),
      angle: o.angle,
      radius: o.radius,
      sectorStart: o.start,
      sectorEnd: o.end,
      taskCount: o.count,
    });
  }

  const tasks = new Map<string, WebTaskPlacement>();
  for (const [id, t] of rawTasks) {
    tasks.set(id, {
      id,
      x: Math.round(t.x + shiftX),
      y: Math.round(t.y + shiftY),
      angle: t.angle,
      radius: t.radius,
      topoDepth: t.topoDepth,
      ringIndex: t.ringIndex,
    });
  }

  return {
    width,
    height,
    cx: Math.round(shiftX),
    cy: Math.round(shiftY),
    innerRadius,
    ringRadii,
    outcomes,
    tasks,
    sectorAngles,
  };
}

// --- Curved Radial & Blocker SVG Geometry -----------------------------------

/** Intersection of ray `(center -> target)` with a box border `[±(w/2 + pad), ±(h/2 + pad)]`. */
export function cardEdgePoint(
  center: Point,
  size: BoxSize,
  target: Point,
  pad = 2,
): Point {
  const dx = target.x - center.x;
  const dy = target.y - center.y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return center;
  const hw = size.w / 2 + pad;
  const hh = size.h / 2 + pad;
  const sx = Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Infinity;
  const sy = Math.abs(dy) > 1e-6 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(1, Math.min(sx, sy));
  return {
    x: center.x + dx * t,
    y: center.y + dy * t,
  };
}

function unitDir(from: Point, to: Point): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy);
  return d > 1e-6 ? { x: dx / d, y: dy / d } : { x: 1, y: 0 };
}

/** Graceful curved radial spoke leaving `fromCenter` and arriving at `toCenter`. */
export function curvedRadialPath(
  fromCenter: Point,
  fromSize: BoxSize,
  toCenter: Point,
  toSize: BoxSize,
  origin: Point,
): string {
  const start = cardEdgePoint(fromCenter, fromSize, toCenter, 2);
  const end = cardEdgePoint(toCenter, toSize, fromCenter, 3);
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  if (dist < 4) return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;

  const radialA = Math.hypot(fromCenter.x - origin.x, fromCenter.y - origin.y) > 4
    ? unitDir(origin, fromCenter)
    : unitDir(fromCenter, toCenter);
  const radialB = unitDir(origin, toCenter);

  const tension = Math.min(72, dist * 0.34);
  const c1x = start.x + radialA.x * tension;
  const c1y = start.y + radialA.y * tension;
  const c2x = end.x - radialB.x * tension;
  const c2y = end.y - radialB.y * tension;

  return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
}

export interface BlockerCurve {
  readonly d: string;
  readonly end: Point;
  readonly angleRad: number;
  readonly mid: Point;
}

/**
 * Curved directional blocker arc `pred -> succ`, bowing smoothly outward away from
 * the hub so directional flow reads distinctly from structural radial spokes.
 */
export function curvedBlockerPath(
  fromCenter: Point,
  toCenter: Point,
  origin: Point,
  cardSize: BoxSize = WEB_TASK_SIZE,
): BlockerCurve {
  const mx = (fromCenter.x + toCenter.x) / 2;
  const my = (fromCenter.y + toCenter.y) / 2;
  const dx = toCenter.x - fromCenter.x;
  const dy = toCenter.y - fromCenter.y;
  const dist = Math.hypot(dx, dy);

  let nx = dist > 1e-6 ? -dy / dist : 0;
  let ny = dist > 1e-6 ? dx / dist : -1;
  // Flip normal outward away from hub center.
  if (nx * (mx - origin.x) + ny * (my - origin.y) < 0) {
    nx = -nx;
    ny = -ny;
  }

  const bow = Math.min(62, Math.max(20, dist * 0.17));
  const ctrl: Point = { x: mx + nx * bow, y: my + ny * bow };

  const start = cardEdgePoint(fromCenter, cardSize, ctrl, 2);
  const end = cardEdgePoint(toCenter, cardSize, ctrl, 3);
  const angleRad = Math.atan2(end.y - ctrl.y, end.x - ctrl.x);

  // Midpoint on quadratic Bezier at t = 0.5: 0.25*P0 + 0.5*C + 0.25*P1.
  const mid: Point = {
    x: 0.25 * start.x + 0.5 * ctrl.x + 0.25 * end.x,
    y: 0.25 * start.y + 0.5 * ctrl.y + 0.25 * end.y,
  };

  const d = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
  return { d, end, angleRad, mid };
}

/** SVG triangle points for an arrowhead at `tip` pointing along `angleRad`. */
export function arrowTrianglePoints(tip: Point, angleRad: number, size = 8): string {
  const backAngle = Math.PI * 0.82;
  const p1x = tip.x + Math.cos(angleRad + backAngle) * size;
  const p1y = tip.y + Math.sin(angleRad + backAngle) * size;
  const p2x = tip.x + Math.cos(angleRad - backAngle) * size;
  const p2y = tip.y + Math.sin(angleRad - backAngle) * size;
  return `${tip.x.toFixed(1)},${tip.y.toFixed(1)} ${p1x.toFixed(1)},${p1y.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)}`;
}
