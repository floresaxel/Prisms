/**
 * Plan › Roadmap, without a DOM: one roadmap's projects rolled up, how they
 * depend on each other, and where the mind map puts them.
 *
 * Counting is the Shape card's (vision-shape → buildShape), so a project's
 * "% done" and open counts here agree with Plan › Vision and the Dashboard:
 * obsolete tasks are descoped, % done counts each task 1 (split by its steps).
 *
 * "Waits on" is ROLLED UP from the dependency graph: an edge between any two
 * things inside two different projects of this roadmap (a task, a milestone,
 * the projects themselves) makes the successor's project wait on the
 * predecessor's. A project is BLOCKED while anything it waits on is unfinished,
 * and finished when it has tasks and none of them is open.
 *
 * One exception, for links drawn on the Flow view: an SS ("start together")
 * edge straight from one project to another lets the successor start once the
 * predecessor has STARTED, and the two share a step. A rolled-up link counts as
 * SS only when every edge behind it is such a project-to-project SS edge.
 */
import {
  buildEdgeIndex,
  buildTreeIndex,
  childrenOf,
  DECISION_BRANCHES,
  descendantsOf,
  evaluateRoadmapMilestones,
  isArchivedProject,
  projectReopenedAt,
  readRoadmapDecisions,
  type DecisionBranch,
  type Edge,
  type Node,
  type RoadmapDecision,
  type RoadmapMilestone,
  type StepsByTask,
  type TreeIndex,
} from '@prisms/core';

import { buildShape, donePercentLabel, type ShapeNode } from './vision-shape';

export type ProjectState = 'done' | 'blocked' | 'progress' | 'todo';

/** How one project waits on another. */
export type LinkKind = 'FS' | 'SS';

/** One rolled-up "waits on" between two projects of the roadmap. */
export interface RoadmapLink {
  readonly from: string;
  readonly to: string;
  readonly kind: LinkKind;
  /** The edge drawn straight from project to project, when there is one (editable on Flow). */
  readonly edge: Edge | null;
  /** True when edges between things INSIDE the two projects also make this link. */
  readonly inner: boolean;
}

/** One Roadmap Milestone (element/project group) evaluated against live projects. */
export interface RoadmapMilestoneModel {
  readonly id: string;
  readonly name: string;
  readonly blocking: boolean;
  /** Valid live member projects of this milestone. */
  readonly projectIds: readonly string[];
  /** Downstream IDs (projects or milestones) explicitly placed after this milestone. */
  readonly afterIds: readonly string[];
  readonly completedCount: number;
  readonly totalCount: number;
  readonly satisfied: boolean;
  readonly currentlyBlocking: boolean;
  readonly downstreamProjectIds: readonly string[];
  readonly milestone: RoadmapMilestone;
}

/** One Roadmap Decision (status/decisions in core) as it stands on the live roadmap. */
export interface RoadmapDecisionModel {
  readonly id: string;
  readonly decision: RoadmapDecision;
  readonly question: string;
  /** Live projects leading into it, in roadmap order. */
  readonly fromIds: readonly string[];
  /** Each path's label and the live projects it starts with. */
  readonly a: { readonly label: string; readonly ids: readonly string[] };
  readonly b: { readonly label: string; readonly ids: readonly string[] };
  /** Live projects that point back to it. */
  readonly backIds: readonly string[];
  readonly chosen: DecisionBranch | null;
  /** 0-based step it stands in: one after its origin. */
  readonly step: number;
}

export interface RoadmapProject {
  readonly node: Node;
  /** The project's own roll-up, and its task groups and tasks as children. */
  readonly shape: ShapeNode;
  /** Whole-number % done that never reads 100 while a task is open. */
  readonly pct: number;
  /** Projects this one waits on, in roadmap order. */
  readonly waitsOn: readonly string[];
  /** The ones of those still unfinished. */
  readonly blockedBy: readonly string[];
  /** Roadmap milestones currently blocking this project (blocking=true and unsatisfied). */
  readonly blockedByMilestones: readonly RoadmapMilestoneModel[];
  /** Open decisions whose path this project starts (it waits on them until they are decided). */
  readonly blockedByDecisions: readonly string[];
  /** Projects waiting on this one. */
  readonly unblocks: readonly string[];
  readonly state: ProjectState;
  /** 0-based step in the order of work; null when nothing links it either way. */
  readonly step: number | null;
}

export interface RoadmapModel {
  readonly roadmap: Node;
  /** What it was built from: an open card (roadmap-open) reads below the project level. */
  readonly tree: TreeIndex;
  readonly edges: readonly Edge[];
  readonly projects: readonly RoadmapProject[];
  readonly byId: ReadonlyMap<string, RoadmapProject>;
  /** Roadmap milestones defined on this roadmap, in order. */
  readonly milestones: readonly RoadmapMilestoneModel[];
  readonly milestoneById: ReadonlyMap<string, RoadmapMilestoneModel>;
  /** Roadmap decisions, in order. */
  readonly decisions: readonly RoadmapDecisionModel[];
  readonly decisionById: ReadonlyMap<string, RoadmapDecisionModel>;
  /** Linked projects by step: what has to finish before what. */
  readonly steps: readonly (readonly RoadmapProject[])[];
  /** Projects no dependency touches: they can happen any time. */
  readonly free: readonly RoadmapProject[];
  /** Every rolled-up link, in roadmap order of the waiting project. */
  readonly links: readonly RoadmapLink[];
  readonly tasks: number;
  readonly openTasks: number;
  readonly openMinutes: number;
  readonly pct: number;
}

/**
 * A project is finished when it has tasks and none of them is open — unless it was
 * reopened by hand after its last task was done (see isProjectComplete in core).
 */
export const isFinished = (shape: ShapeNode): boolean => {
  if (shape.tasks === 0 || shape.openTasks > 0) return false;
  const reopened = shape.node.node_type === 'project' ? projectReopenedAt(shape.node) : null;
  return reopened === null || lastTaskDoneAt(shape) > reopened;
};

function lastTaskDoneAt(shape: ShapeNode): number {
  if (shape.node.node_type === 'task') return shape.node.completed_at ? Date.parse(shape.node.completed_at) : -Infinity;
  return shape.children.reduce((m, c) => Math.max(m, lastTaskDoneAt(c)), -Infinity);
}

/** Finds the project, of the ones in `projectIds`, that a node sits in (or is), if any. */
export function projectFinder(tree: TreeIndex, projectIds: { has(id: string): boolean }): (id: string) => string | null {
  return (id) => {
    for (let n = tree.byId.get(id); n; n = n.parent_id ? tree.byId.get(n.parent_id) : undefined) {
      if (projectIds.has(n.id)) return n.id;
      if (n.node_type === 'project' || n.node_type === 'roadmap') return null;
    }
    return null;
  };
}

/**
 * The tree without the projects a decision archived (and all under them): the roadmap
 * screen reads the FULL tree, so an archived roadmap can still be looked at, but a path
 * not taken is gone from its roadmap. The same index when there are none.
 */
function withoutArchivedProjects(tree: TreeIndex, roadmapId: string): TreeIndex {
  const gone = childrenOf(tree, roadmapId).filter((c) => c.node_type === 'project' && isArchivedProject(c));
  if (gone.length === 0) return tree;
  const out = new Set<string>();
  for (const p of gone) {
    out.add(p.id);
    for (const d of descendantsOf(tree, p.id)) out.add(d.id);
  }
  return buildTreeIndex([...tree.byId.values()].filter((n) => !out.has(n.id)));
}

export function buildRoadmapModel(
  fullTree: TreeIndex,
  edges: readonly Edge[],
  roadmapId: string,
  taskSteps?: StepsByTask,
): RoadmapModel | null {
  const roadmap = fullTree.byId.get(roadmapId);
  if (!roadmap) return null;
  const tree = withoutArchivedProjects(fullTree, roadmapId);
  const root = buildShape(tree, roadmapId, taskSteps)!;
  const shapes = root.children.filter((c) => c.node.node_type === 'project');
  const projectIds = new Set(shapes.map((s) => s.node.id));
  const order = new Map(shapes.map((s, i) => [s.node.id, i]));

  /** The project of this roadmap that a node sits in (or is), if any. */
  const projectOf = projectFinder(tree, projectIds);

  const waits = new Map<string, Set<string>>();
  const unblocks = new Map<string, Set<string>>();
  /** Per `from>to` pair: the direct project edge, whether all of it is SS, and whether inner edges add to it. */
  const pairs = new Map<string, { edge: Edge | null; allSS: boolean; inner: boolean }>();
  for (const e of edges) {
    const from = projectOf(e.predecessor_id);
    const to = projectOf(e.successor_id);
    if (!from || !to || from === to) continue;
    (waits.get(to) ?? waits.set(to, new Set()).get(to)!).add(from);
    (unblocks.get(from) ?? unblocks.set(from, new Set()).get(from)!).add(to);
    const direct = e.predecessor_id === from && e.successor_id === to;
    const key = `${from}>${to}`;
    const pair = pairs.get(key) ?? { edge: null, allSS: true, inner: false };
    if (direct) pair.edge = e;
    else pair.inner = true;
    if (!direct || e.edge_type !== 'SS') pair.allSS = false;
    pairs.set(key, pair);
  }
  const kindOf = (from: string, to: string): LinkKind => (pairs.get(`${from}>${to}`)?.allSS ? 'SS' : 'FS');
  const inOrder = (ids: Set<string> | undefined) => [...(ids ?? [])].sort((a, b) => order.get(a)! - order.get(b)!);

  // Evaluate Roadmap Milestones via the shared core evaluator so Roadmap and
  // task-level status derivation always agree.
  const msEval = evaluateRoadmapMilestones(tree, buildEdgeIndex(edges), roadmap);
  const milestones: RoadmapMilestoneModel[] = msEval.milestones.map((ev) => ({
    id: ev.milestone.id,
    name: ev.milestone.name,
    blocking: ev.milestone.blocking,
    projectIds: ev.memberProjectIds,
    afterIds: ev.milestone.afterIds,
    completedCount: ev.completedMemberIds.length,
    totalCount: ev.memberProjectIds.length,
    satisfied: ev.satisfied,
    currentlyBlocking: ev.currentlyBlocking,
    downstreamProjectIds: ev.downstreamProjectIds,
    milestone: ev.milestone,
  }));
  const milestoneById = new Map(milestones.map((m) => [m.id, m]));

  // Structural precedence from milestones (member projects -> downstream projects)
  // so Structured Flow and Order place downstream projects after the milestone's members.
  const msPrev = new Map<string, Set<string>>();
  const msTouched = new Set<string>();
  for (const m of milestones) {
    if (m.projectIds.length === 0 || m.downstreamProjectIds.length === 0) continue;
    for (const pid of m.projectIds) msTouched.add(pid);
    for (const dpid of m.downstreamProjectIds) {
      msTouched.add(dpid);
      const set = msPrev.get(dpid) ?? msPrev.set(dpid, new Set()).get(dpid)!;
      for (const pid of m.projectIds) if (pid !== dpid) set.add(pid);
    }
  }

  // Decisions: each stands in a step of its own after its origin, and its paths start
  // after it. Only live projects of this roadmap count (a path not taken is archived).
  const decisionDefs = readRoadmapDecisions(roadmap.attributes);
  const live = (xs: readonly string[]) => xs.filter((id) => projectIds.has(id));
  /** Per project: the decisions whose path it starts (the taken one only, once decided). */
  const startsOf = new Map<string, string[]>();
  for (const d of decisionDefs)
    for (const b of DECISION_BRANCHES) {
      if (d.chosen && d.chosen !== b) continue;
      for (const id of live(d[b].ids)) (startsOf.get(id) ?? startsOf.set(id, []).get(id)!).push(d.id);
    }
  const decisionById = new Map(decisionDefs.map((d) => [d.id, d]));
  const decTouched = new Set<string>();
  for (const d of decisionDefs) for (const id of [...live(d.fromIds), ...live(d.a.ids), ...live(d.b.ids), ...live(d.backIds)]) decTouched.add(id);

  // Step = the longest chain of prerequisites in front of a project; an SS link
  // shares its predecessor's step. A rolled-up cycle (A's task waits on B's,
  // B's on A's) is cut where it closes.
  const depth = new Map<string, number>();
  const onPath = new Set<string>();
  const decDepth = new Map<string, number>();
  /** A decision's step: one after the last of its origin (0 with none). */
  const decStepOf = (id: string): number => {
    const known = decDepth.get(id);
    if (known !== undefined) return known;
    const d = decisionById.get(id)!;
    let s = 0;
    for (const f of live(d.fromIds)) if (!onPath.has(f)) s = Math.max(s, stepOf(f) + 1);
    decDepth.set(id, s);
    return s;
  };
  const stepOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    onPath.add(id);
    let d = 0;
    for (const p of waits.get(id) ?? []) if (!onPath.has(p)) d = Math.max(d, stepOf(p) + (kindOf(p, id) === 'SS' ? 0 : 1));
    for (const p of msPrev.get(id) ?? []) if (!onPath.has(p)) d = Math.max(d, stepOf(p) + 1);
    for (const dec of startsOf.get(id) ?? []) d = Math.max(d, decStepOf(dec) + 1);
    onPath.delete(id);
    depth.set(id, d);
    return d;
  };

  const finished = new Map(shapes.map((s) => [s.node.id, isFinished(s)]));
  const started = new Map(shapes.map((s) => [s.node.id, isFinished(s) || s.tasks - s.openTasks > 0]));
  const projects: RoadmapProject[] = shapes.map((shape) => {
    const id = shape.node.id;
    const waitsOn = inOrder(waits.get(id));
    // FS waits for the predecessor to finish; SS only for it to start.
    const blockedBy = waitsOn.filter((p) => (kindOf(p, id) === 'SS' ? !started.get(p) : !finished.get(p)));
    const blockedByMilestones = (msEval.blockingByProjectId.get(id) ?? [])
      .map((m) => milestoneById.get(m.id))
      .filter((m): m is RoadmapMilestoneModel => m !== undefined);
    const linked = waitsOn.length > 0 || (unblocks.get(id)?.size ?? 0) > 0 || msTouched.has(id) || decTouched.has(id);
    // a path waits on its decision until it is decided
    const blockedByDecisions = (startsOf.get(id) ?? []).filter((dec) => !decisionById.get(dec)!.chosen);
    const state: ProjectState = finished.get(id)
      ? 'done'
      : blockedBy.length > 0 || blockedByMilestones.length > 0 || blockedByDecisions.length > 0
        ? 'blocked'
        : shape.tasks - shape.openTasks > 0
          ? 'progress'
          : 'todo';
    return {
      node: shape.node,
      shape,
      pct: donePercentLabel(shape),
      waitsOn,
      blockedBy,
      blockedByMilestones,
      blockedByDecisions,
      unblocks: inOrder(unblocks.get(id)),
      state,
      step: linked ? stepOf(id) : null,
    };
  });

  const steps: RoadmapProject[][] = [];
  for (const p of projects) if (p.step !== null) (steps[p.step] ??= []).push(p);

  const decisions: RoadmapDecisionModel[] = decisionDefs.map((d) => ({
    id: d.id,
    decision: d,
    question: d.question,
    fromIds: inOrder(new Set(live(d.fromIds))),
    a: { label: d.a.label, ids: inOrder(new Set(live(d.a.ids))) },
    b: { label: d.b.label, ids: inOrder(new Set(live(d.b.ids))) },
    backIds: inOrder(new Set(live(d.backIds))),
    chosen: d.chosen,
    step: decStepOf(d.id),
  }));

  const links: RoadmapLink[] = projects.flatMap((p) =>
    p.waitsOn.map((from) => {
      const pair = pairs.get(`${from}>${p.node.id}`)!;
      return { from, to: p.node.id, kind: kindOf(from, p.node.id), edge: pair.edge, inner: pair.inner };
    }),
  );

  return {
    roadmap,
    tree,
    edges,
    projects,
    byId: new Map(projects.map((p) => [p.node.id, p])),
    milestones,
    milestoneById,
    decisions,
    decisionById: new Map(decisions.map((d) => [d.id, d])),
    steps: steps.filter(Boolean),
    free: projects.filter((p) => p.step === null),
    links,
    tasks: root.tasks,
    openTasks: root.openTasks,
    openMinutes: root.openMinutes,
    pct: donePercentLabel(root),
  };
}

/** Everything a project's chain touches: what it waits on, all the way back, and what waits on it. */
export function chainOf(model: RoadmapModel, id: string): Set<string> {
  const walk = (from: string, next: (p: RoadmapProject) => readonly string[], seen: Set<string>) => {
    for (const q of next(model.byId.get(from)!)) {
      if (seen.has(q) || !model.byId.has(q)) continue;
      seen.add(q);
      walk(q, next, seen);
    }
  };
  if (!model.byId.has(id)) return new Set();
  const before = new Set<string>();
  const after = new Set<string>();
  walk(id, (p) => p.waitsOn, before);
  walk(id, (p) => p.unblocks, after);
  return new Set([id, ...before, ...after]);
}

// --- mind map ----------------------------------------------------------------

/** A milestone or task is done when everything in it is. */
export const itemDone = (item: ShapeNode): boolean =>
  item.node.node_type === 'task' ? item.node.completed_at !== null : isFinished(item);

/**
 * The twigs drawn off a project: its milestones and loose tasks, open ones first,
 * cut to `limit` with a count of the rest unless `showAll`. None when folded.
 */
export function twigsOf(
  project: RoadmapProject,
  { folded, showAll, limit = 4 }: { folded: boolean; showAll: boolean; limit?: number },
): { items: ShapeNode[]; more: number } {
  if (folded) return { items: [], more: 0 };
  const sorted = [...project.shape.children].sort((a, b) => Number(itemDone(a)) - Number(itemDone(b)));
  if (showAll || sorted.length <= limit + 1) return { items: sorted, more: 0 };
  return { items: sorted.slice(0, limit), more: sorted.length - limit };
}

export const MAP = {
  ROOT_W: 190,
  PROJ_W: 212,
  PROJ_H: 52,
  TWIG_H: 26,
  GAP: 14,
  /** Root edge → project, and project edge → its twigs. */
  REACH: 70,
  TWIG_REACH: 48,
  /** Below these widths the map goes one-sided, then top-down. */
  BALANCED_MIN: 1000,
  COLUMN_MAX: 640,
} as const;

export interface MapPlace {
  readonly id: string;
  readonly side: 'left' | 'right';
  /** Left edge and vertical centre, in px from the map's top-left. */
  readonly x: number;
  readonly y: number;
}

export interface MapTwig {
  readonly projectId: string;
  readonly side: 'left' | 'right';
  readonly item: ShapeNode | null; // null = the "+N more" twig
  readonly more: number;
  /** The twig's inner edge (left edge on the right, right edge on the left) and centre. */
  readonly x: number;
  readonly y: number;
}

export interface MindMapLayout {
  readonly mode: 'balanced' | 'one-sided' | 'column';
  readonly width: number;
  readonly height: number;
  /** Root centre. */
  readonly root: { readonly x: number; readonly y: number };
  readonly projects: readonly MapPlace[];
  readonly twigs: readonly MapTwig[];
}

/**
 * Places the roadmap and its projects. Wide: the roadmap in the middle, projects
 * alternating right and left, each with its twigs further out. Medium: all on
 * the right. Narrow: top-down, the roadmap first and each project with its twigs
 * under it. The map is at least `minHeight` tall and centred in it.
 */
export function layoutMindMap(
  projects: readonly RoadmapProject[],
  twigs: (p: RoadmapProject) => { items: ShapeNode[]; more: number },
  width: number,
  minHeight = 0,
): MindMapLayout {
  const T = MAP;
  const rows = (p: RoadmapProject) => {
    const t = twigs(p);
    return t.items.length + (t.more > 0 ? 1 : 0);
  };

  if (width < T.COLUMN_MAX) {
    const placed: MapPlace[] = [];
    const out: MapTwig[] = [];
    let y = 54 + 16;
    for (const p of projects) {
      const py = y + T.PROJ_H / 2;
      placed.push({ id: p.node.id, side: 'right', x: 30, y: py });
      y += T.PROJ_H + 6;
      const t = twigs(p);
      for (const item of t.items) {
        out.push({ projectId: p.node.id, side: 'right', item, more: 0, x: 48, y: y + T.TWIG_H / 2 });
        y += T.TWIG_H;
      }
      if (t.more > 0) {
        out.push({ projectId: p.node.id, side: 'right', item: null, more: t.more, x: 48, y: y + T.TWIG_H / 2 });
        y += T.TWIG_H;
      }
      y += 12;
    }
    return { mode: 'column', width, height: Math.max(y, minHeight), root: { x: 0, y: 27 }, projects: placed, twigs: out };
  }

  const balanced = width >= T.BALANCED_MIN;
  const sides: Record<'left' | 'right', RoadmapProject[]> = { left: [], right: [] };
  projects.forEach((p, i) => (balanced && i % 2 === 1 ? sides.left : sides.right).push(p));
  const blockH = (p: RoadmapProject) => Math.max(T.PROJ_H, rows(p) * T.TWIG_H);
  const sideH = (ps: RoadmapProject[]) => ps.reduce((s, p) => s + blockH(p), 0) + T.GAP * Math.max(ps.length - 1, 0);
  const height = Math.max(sideH(sides.left), sideH(sides.right), 120, minHeight) + 20;
  const cx = balanced ? width / 2 : T.ROOT_W / 2 + 4;
  const cy = height / 2;

  const placed: MapPlace[] = [];
  const out: MapTwig[] = [];
  for (const side of ['right', 'left'] as const) {
    const ps = sides[side];
    const dir = side === 'right' ? 1 : -1;
    const inner = cx + dir * (T.ROOT_W / 2 + T.REACH); // the project's edge nearest the root
    const twigX = inner + dir * (T.PROJ_W + T.TWIG_REACH);
    let y = (height - sideH(ps)) / 2;
    for (const p of ps) {
      const h = blockH(p);
      const py = y + h / 2;
      placed.push({ id: p.node.id, side, x: side === 'right' ? inner : inner - T.PROJ_W, y: py });
      const t = twigs(p);
      const n = rows(p);
      let ty = py - (n * T.TWIG_H) / 2 + T.TWIG_H / 2;
      for (const item of t.items) {
        out.push({ projectId: p.node.id, side, item, more: 0, x: twigX, y: ty });
        ty += T.TWIG_H;
      }
      if (t.more > 0) out.push({ projectId: p.node.id, side, item: null, more: t.more, x: twigX, y: ty });
      y += h + T.GAP;
    }
  }
  return { mode: balanced ? 'balanced' : 'one-sided', width, height, root: { x: cx, y: cy }, projects: placed, twigs: out };
}

// --- the remembered view -------------------------------------------------------

export const ROADMAP_VIEWS = [
  { value: 'order', label: 'Order', icon: 'order' },
  { value: 'map', label: 'Mind map', icon: 'mindmap' },
] as const;
// Outline and List moved to Plan › Projects (they show every project there); a device that
// remembered either falls back to the default.
/** The builder (components/RoadmapFlow): first, and the default, wherever the screen offers it. */
export const FLOW_VIEW = { value: 'flow', label: 'Flow', icon: 'flow' } as const;
export type RoadmapView = (typeof ROADMAP_VIEWS)[number]['value'] | typeof FLOW_VIEW.value;
export const DEFAULT_ROADMAP_VIEW: RoadmapView = 'order';
export const ROADMAP_VIEW_KEY = 'prisms.roadmap.view';

/** The remembered view; `withFlow` when Flow is on offer (it is then the default). */
export function readRoadmapView(withFlow = false): RoadmapView {
  const fallback: RoadmapView = withFlow ? FLOW_VIEW.value : DEFAULT_ROADMAP_VIEW;
  try {
    const v = localStorage.getItem(ROADMAP_VIEW_KEY);
    if (v === FLOW_VIEW.value) return fallback;
    return ROADMAP_VIEWS.some((x) => x.value === v) ? (v as RoadmapView) : fallback;
  } catch {
    return fallback;
  }
}

export function writeRoadmapView(view: RoadmapView): void {
  try {
    localStorage.setItem(ROADMAP_VIEW_KEY, view);
  } catch {
    /* best-effort */
  }
}
