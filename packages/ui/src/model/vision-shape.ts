/**
 * Vision "Shape": the chart on Plan › Vision, drawn as an icicle (default) or a
 * sunburst.
 *
 * Everything under one vision, one row per level (vision → roadmaps → projects
 * → milestones/tasks), each block as wide as its share of the work, with a bar
 * along its bottom edge for how much of it is done. The sunburst is the same
 * layout bent round a pentagon: rows become rings and widths become shares of
 * the outline. Pure,
 * so the layout is unit tested without a DOM; the screen only paints the cells
 * placed here.
 *
 * Counting follows project completion (aggregates/completion, §7.2) so the chart
 * and the Dashboard can never disagree about a branch:
 * - an OBSOLETE task is descoped. It is counted nowhere, not even as done.
 * - "% done" counts every task as 1, a task with checklist steps split into
 *   steps + 1 parts (its ticked steps, then its own check mark).
 * Habit-spawned tasks are parentless (I3), so they never sit under a vision.
 */
import {
  childrenOf,
  descendantsOf,
  isImplicitDefaultRoadmap,
  readRoadmapOrGroupId,
  taskDoneFraction,
  visionCompletion,
  type Edge,
  type Node,
  type NodeType,
  type StepsByTask,
  type TreeIndex,
} from '@prisms/core';
import { tr } from './terms';

/** What a block's WIDTH stands for. Its progress bar is always "% done". */
export const SHAPE_METRICS = [
  { value: 'open', get label() {
    return tr('Open tasks');
  } },
  { value: 'time', label: 'Time left' },
  { value: 'all', get label() {
    return tr('All tasks');
  } },
] as const;
export type ShapeMetric = (typeof SHAPE_METRICS)[number]['value'];

export interface ShapeOrInfo {
  readonly groupId: string;
  readonly leading: boolean;
  readonly count: number;
}

export type ShapeStage = 0 | 1 | 2 | 3;

export interface ShapeDefinition {
  /**
   * How many child layers beneath this node are populated (0..3):
   * 0 = vision only (no prisms/roadmaps)
   * 1 = prisms present, missing projects and tasks
   * 2 = projects present, missing tasks
   * 3 = tasks populated (crisp full definition)
   */
  readonly stage: ShapeStage;
  /** Normalized definition 0..1 (`stage / 3`). */
  readonly sharpness: number;
  /** SVG Gaussian blur stdDeviation for the sunburst centre pentagon (0 = crisp). */
  readonly sunburstBlur: number;
  /** CSS blur in px for the icicle root shape/bar (0 = crisp). */
  readonly icicleBlur: number;
  readonly roadmaps: number;
  readonly projects: number;
  readonly hasRoadmaps: boolean;
  readonly hasProjects: boolean;
  readonly hasTasks: boolean;
}

const STAGE_BLUR: Record<ShapeStage, { sunburst: number; icicle: number }> = {
  0: { sunburst: 9, icicle: 7 },
  1: { sunburst: 5, icicle: 4 },
  2: { sunburst: 2, icicle: 1.75 },
  3: { sunburst: 0, icicle: 0 },
};

export interface ShapeNode {
  readonly node: Node;
  readonly parent: ShapeNode | null;
  readonly children: readonly ShapeNode[];
  /** Levels below the vision; the vision itself is 0. */
  readonly depth: number;
  /** Counted (live, not obsolete) tasks in this branch; 1 or 0 for a task itself. */
  readonly tasks: number;
  readonly openTasks: number;
  /** Estimated minutes of the open tasks. An open task with no estimate adds nothing here… */
  readonly openMinutes: number;
  /** …so it is counted here instead, and the screen says it is missing from "Time left". */
  readonly openUnestimated: number;
  /** Completion weights, as aggregates/completion defines them. */
  readonly doneWeight: number;
  readonly totalWeight: number;
  /** Present on roadmap nodes belonging to a multi-roadmap OR group. */
  readonly or?: ShapeOrInfo | null;
}

/** Built bottom-up, so the totals are written once while the node is still private. */
type Growing = { -readonly [K in keyof ShapeNode]: ShapeNode[K] } & { children: ShapeNode[] };

/**
 * The vision's whole branch, rolled up. null when the vision is not in the tree.
 * `steps` (each task's checklist) makes a half-done task count as part done.
 */
export function buildShape(tree: TreeIndex, visionId: string, steps?: StepsByTask): ShapeNode | null {
  const root = tree.byId.get(visionId);
  return root ? grow(tree, root, null, 0, steps) : null;
}

function addTotals(target: Growing, child: ShapeNode): void {
  target.tasks += child.tasks;
  target.openTasks += child.openTasks;
  target.openMinutes += child.openMinutes;
  target.openUnestimated += child.openUnestimated;
  target.doneWeight += child.doneWeight;
  target.totalWeight += child.totalWeight;
}

function grow(tree: TreeIndex, node: Node, parent: ShapeNode | null, depth: number, steps: StepsByTask | undefined): ShapeNode {
  const self: Growing = {
    node,
    parent,
    children: [],
    depth,
    tasks: 0,
    openTasks: 0,
    openMinutes: 0,
    openUnestimated: 0,
    doneWeight: 0,
    totalWeight: 0,
  };
  if (node.node_type === 'task') {
    // A task is always a leaf here: its checklist lives in task_steps, not in the tree.
    const done = node.completed_at !== null;
    self.tasks = 1;
    self.totalWeight = 1; // every task counts the same
    self.doneWeight = taskDoneFraction(node, steps?.get(node.id));
    if (!done) {
      self.openTasks = 1;
      if (node.estimate_minutes === null) self.openUnestimated = 1;
      else self.openMinutes = Math.max(0, node.estimate_minutes);
    }
    return self;
  }

  const orById = new Map<string, ShapeOrInfo>();
  if (node.node_type === 'vision') {
    const vc = visionCompletion(node.id, tree, steps);
    for (const g of vc.orGroups) {
      for (const r of g.roadmaps) {
        orById.set(r.id, { groupId: g.groupId, leading: r.id === g.leadingId, count: g.roadmaps.length });
      }
    }
  }

  for (const child of childrenOf(tree, node.id)) {
    if (child.node_type === 'task' && child.completion_disposition === 'obsolete') continue;
    // Collapse auto-created hidden default roadmaps so direct projects sit straight under their vision.
    if (node.node_type === 'vision' && isImplicitDefaultRoadmap(child)) {
      for (const directChild of childrenOf(tree, child.id)) {
        const c = grow(tree, directChild, self, depth + 1, steps);
        self.children.push(c);
        self.tasks += c.tasks;
        self.openTasks += c.openTasks;
        self.openMinutes += c.openMinutes;
        self.openUnestimated += c.openUnestimated;
        self.doneWeight += c.doneWeight;
        self.totalWeight += c.totalWeight;
      }
      continue;
    }
    const c = grow(tree, child, self, depth + 1, steps);
    const orInfo = orById.get(child.id);
    if (orInfo) (c as Growing).or = orInfo;
    self.children.push(c);
    // Vision totals count standalone roadmaps + only the leading path of each OR group.
    if (node.node_type === 'vision' && orInfo && !orInfo.leading) continue;
    addTotals(self, c);
  }
  return self;
}

/** Layer completeness & visual sharpness for `item` (0 = unformed vision only → 3 = full crisp definition). */
export function shapeDefinition(item: ShapeNode): ShapeDefinition {
  const type = item.node.node_type;
  let roadmaps = 0;
  let projects = 0;
  let hasRoadmaps = false;
  let hasProjects = false;
  let hasTasks = item.tasks > 0;
  let stage: ShapeStage = 3;

  if (type === 'vision') {
    const rmNodes = item.children.filter((c) => c.node.node_type === 'roadmap');
    const directProjects = item.children.filter((c) => c.node.node_type === 'project');
    roadmaps = rmNodes.length;
    projects = directProjects.length;
    for (const r of rmNodes) projects += r.children.filter((p) => p.node.node_type === 'project').length;
    hasRoadmaps = roadmaps > 0 || projects > 0;
    hasProjects = projects > 0;
    hasTasks = item.tasks > 0 || item.children.some((c) => c.tasks > 0);
    stage = hasTasks ? 3 : hasProjects ? 2 : hasRoadmaps ? 1 : 0;
  } else if (type === 'roadmap') {
    roadmaps = 1;
    projects = item.children.filter((c) => c.node.node_type === 'project').length;
    hasRoadmaps = true;
    hasProjects = projects > 0;
    stage = !hasProjects ? 1 : !hasTasks ? 2 : 3;
  } else if (type === 'project' || type === 'milestone') {
    roadmaps = 1;
    projects = 1;
    hasRoadmaps = true;
    hasProjects = true;
    stage = !hasTasks ? 2 : 3;
  }

  const blur = STAGE_BLUR[stage];
  return {
    stage,
    sharpness: stage / 3,
    sunburstBlur: blur.sunburst,
    icicleBlur: blur.icicle,
    roadmaps,
    projects,
    hasRoadmaps,
    hasProjects,
    hasTasks,
  };
}

export function shapeValue(item: ShapeNode, metric: ShapeMetric): number {
  switch (metric) {
    case 'open':
      return item.openTasks;
    case 'time':
      return item.openMinutes;
    case 'all':
      return item.tasks;
  }
}

/** 0–100, weighted like project completion. 0 for a branch with no tasks. */
export function donePercent(item: ShapeNode): number {
  return item.totalWeight > 0 ? (item.doneWeight / item.totalWeight) * 100 : 0;
}

/**
 * `donePercent` as a whole number for display, which never reads 100 while
 * something is still open. One open task beside hundreds of finished ones (or a
 * task with most of its steps ticked) is 99.6%, and rounding that to
 * "100% done · 1 open" contradicts itself.
 */
export function donePercentLabel(item: ShapeNode): number {
  const pct = Math.round(donePercent(item));
  return item.openTasks > 0 ? Math.min(99, pct) : pct;
}

/** One painted block: `x` and `w` are fractions of the chart's width. */
export interface ShapeCell {
  readonly item: ShapeNode;
  readonly x: number;
  readonly w: number;
  readonly row: number;
}

/**
 * Places `focus` across the full width on row 0 and every descendant beneath it,
 * each child taking its share of its parent's span. A branch worth nothing under
 * this metric is still placed, at zero width, so switching metric can animate it
 * in and out rather than popping.
 */
export function layoutShape(focus: ShapeNode, metric: ShapeMetric): ShapeCell[] {
  const cells: ShapeCell[] = [];
  // When no tasks exist yet under `focus`, lay out existing structural layers
  // (prisms, projects, milestones) equally so outer layers appear immediately.
  const structural = focus.tasks === 0 && focus.children.every((c) => c.tasks === 0);
  const place = (item: ShapeNode, x: number, w: number, row: number) => {
    cells.push({ item, x, w, row });
    if (structural) {
      const count = item.children.length;
      if (count === 0) return;
      const cw = w / count;
      let cx = x;
      for (const c of item.children) {
        place(c, cx, cw, row + 1);
        cx += cw;
      }
      return;
    }
    let total = 0;
    for (const c of item.children) total += shapeValue(c, metric);
    let cx = x;
    for (const c of item.children) {
      const cw = total > 0 ? (w * shapeValue(c, metric)) / total : 0;
      place(c, cx, cw, row + 1);
      cx += cw;
    }
  };
  place(focus, 0, 1, 0);
  return cells;
}

const PLURAL: Record<NodeType, string> = {
  get vision() {
    return tr('Visions');
  },
  get roadmap() {
    return tr('Roadmaps');
  },
  get project() {
    return tr('Projects');
  },
  get milestone() {
    return tr('Task groups');
  },
  get task() {
    return tr('Tasks');
  },
  activity: 'Activities',
  template: 'Templates',
};
const SINGULAR: Record<NodeType, string> = {
  get vision() {
    return tr('Vision');
  },
  get roadmap() {
    return tr('Roadmap');
  },
  get project() {
    return tr('Project');
  },
  get milestone() {
    return tr('Task group');
  },
  get task() {
    return tr('Task');
  },
  activity: 'Activity',
  template: 'Template',
};
const TYPE_ORDER: readonly NodeType[] = ['vision', 'roadmap', 'project', 'milestone', 'task', 'activity'];

export const typeLabel = (type: NodeType): string => SINGULAR[type];

/**
 * A name for each row that has something visible in it. Row 0 is the one block
 * in focus, so it is singular. A row can hold two types (a project's tasks sit
 * beside its milestones, whose own tasks are a row further down), and then it is
 * named for both.
 */
export function rowLabels(cells: readonly ShapeCell[]): string[] {
  const types: Set<NodeType>[] = [];
  for (const { item, w, row } of cells) {
    if (row > 0 && w <= 0) continue;
    (types[row] ??= new Set()).add(item.node.node_type);
  }
  return types.map((set, row) => {
    const names = TYPE_ORDER.filter((t) => set.has(t)).map((t) => (row === 0 ? SINGULAR[t] : PLURAL[t]));
    return names.join(' · ');
  });
}

export function findInShape(root: ShapeNode, id: string): ShapeNode | null {
  if (root.node.id === id) return root;
  for (const c of root.children) {
    const hit = findInShape(c, id);
    if (hit) return hit;
  }
  return null;
}

/** The path from the vision down to `item`, both ends included. */
export function trailOf(item: ShapeNode): ShapeNode[] {
  const path: ShapeNode[] = [];
  for (let n: ShapeNode | null = item; n; n = n.parent) path.unshift(n);
  return path;
}

/** The roadmap `item` sits under (or is), where the Roadmap screen can open it. */
export function roadmapOf(item: ShapeNode): ShapeNode | null {
  for (let n: ShapeNode | null = item; n; n = n.parent) if (n.node.node_type === 'roadmap') return n;
  return null;
}

// --- views ------------------------------------------------------------------

/** How the same layout is drawn. The icicle is the default; the choice is per-device. */
export const SHAPE_VIEWS = [
  { value: 'icicle', label: 'Icicle' },
  { value: 'sunburst', label: 'Sunburst' },
] as const;
export type ShapeView = (typeof SHAPE_VIEWS)[number]['value'];
export const DEFAULT_SHAPE_VIEW: ShapeView = 'icicle';
export const SHAPE_VIEW_KEY = 'prisms.vision.shapeView';

const isShapeView = (v: unknown): v is ShapeView => SHAPE_VIEWS.some((s) => s.value === v);

export function readShapeView(): ShapeView {
  try {
    const stored = localStorage.getItem(SHAPE_VIEW_KEY);
    return isShapeView(stored) ? stored : DEFAULT_SHAPE_VIEW;
  } catch {
    return DEFAULT_SHAPE_VIEW; // no storage (private mode, or a bare Node global)
  }
}

export function writeShapeView(view: ShapeView): void {
  try {
    localStorage.setItem(SHAPE_VIEW_KEY, view);
  } catch {
    /* best-effort: the session still shows the chosen view */
  }
}

// --- sunburst: a pentagon ---------------------------------------------------
//
// The sunburst is cut from the Prisms pentagon, not a circle. A slice is measured
// ALONG THE OUTLINE (t = fraction of the perimeter, clockwise from the top point),
// not by angle: a regular polygon's area from the centre out to a stretch of its
// edge is that stretch's length × the inradius ÷ 2, so a slice's AREA stays
// exactly proportional to its share, as it was on the circle.

const TAU = Math.PI * 2;
/** Below this share of the outline a slice is not drawn at all. */
const MIN_SHARE = 0.0003;
/** A span this close to the whole outline is drawn as a closed ring. */
const WHOLE = 1 - 1e-6;

/**
 * One sunburst slice: `t0`..`t1` along the outline. Ring 0 is the focus, drawn
 * as the centre pentagon; ring 1 is the innermost band.
 */
export interface ShapeArc {
  readonly item: ShapeNode;
  readonly t0: number;
  readonly t1: number;
  readonly ring: number;
}

/**
 * The icicle layout bent round the pentagon: a cell's share of the width becomes
 * its share of the outline, and its row becomes its ring. Both views therefore
 * always agree on every branch's size.
 */
export function layoutSunburst(focus: ShapeNode, metric: ShapeMetric): ShapeArc[] {
  return layoutShape(focus, metric).map(({ item, x, w, row }) => ({ item, t0: x, t1: x + w, ring: row }));
}

/** A slice that is drawn: outside the centre, and wide enough to see. */
export const isDrawnArc = (a: { t0: number; t1: number; ring: number }): boolean =>
  a.ring > 0 && a.t1 - a.t0 >= MIN_SHARE;

/** Where one node sits for a given focus and measure. */
export interface SunburstSlot {
  readonly t0: number;
  readonly t1: number;
  readonly ring: number;
}

/**
 * Where EVERY node of the vision sits for one focus and measure, drawn or not:
 * the focus's branch as layoutSunburst places it; the focus and everything above
 * it folded into the centre (ring ≤ 0, the whole outline); every other branch
 * squeezed to nothing at the top point, on the side of the focus it lies (start
 * or end of the outline). The chart's motion is a tween between two of these,
 * so a zoom sweeps the branches outside the focus away rather than across it,
 * and the branch zoomed into slides down into the centre.
 */
export function sunburstSlots(focus: ShapeNode, metric: ShapeMetric): Map<string, SunburstSlot> {
  const slots = new Map<string, SunburstSlot>();
  for (const { item, t0, t1, ring } of layoutSunburst(focus, metric)) slots.set(item.node.id, { t0, t1, ring });
  const above = new Set(trailOf(focus));
  let before = true;
  const walk = (n: ShapeNode) => {
    if (n === focus) {
      before = false; // its branch is placed already
      return;
    }
    const ring = n.depth - focus.depth;
    if (above.has(n)) slots.set(n.node.id, { t0: 0, t1: 1, ring });
    else slots.set(n.node.id, before ? { t0: 0, t1: 0, ring } : { t0: 1, t1: 1, ring });
    for (const c of n.children) walk(c);
  };
  walk(trailOf(focus)[0]!);
  return slots;
}

/** Inner and outer radius of rings 1..`rings`, sharing `inner`..`outer` evenly. */
export function ringRadii(
  rings: number,
  { inner, outer, gap, maxBand }: { inner: number; outer: number; gap: number; maxBand: number },
): { r0: number; r1: number }[] {
  if (rings <= 0) return [];
  const band = Math.min(maxBand, (outer - inner - gap * (rings - 1)) / rings);
  return Array.from({ length: rings }, (_, i) => {
    const r0 = inner + i * (band + gap);
    return { r0, r1: r0 + band };
  });
}

const fx = (n: number) => n.toFixed(2);

/** The pentagon's corners at circumradius 1, point up, clockwise from the top. */
const CORNERS: readonly (readonly [number, number])[] = Array.from(
  { length: 5 },
  (_, k) => [Math.sin((k * TAU) / 5), -Math.cos((k * TAU) / 5)] as const,
);

/** Perimeter of the pentagon of circumradius `r`. */
export const pentagonPerimeter = (r: number): number => 10 * r * Math.sin(Math.PI / 5);

/**
 * How far below the box's centre the pentagon's centre sits so that its INK is
 * centred (a point-up pentagon reaches 1 above its centre but only cos 36° below),
 * as a fraction of its circumradius.
 */
export const PENTAGON_DROP = (1 - Math.cos(Math.PI / 5)) / 2;

/** The point at `t` along the unit pentagon's outline (0 = the top point, clockwise). */
export function pentagonPoint(t: number): [number, number] {
  const f = Math.min(5, Math.max(0, t * 5));
  const k = Math.min(4, Math.floor(f));
  const u = f - k;
  const [ax, ay] = CORNERS[k]!;
  const [bx, by] = CORNERS[(k + 1) % 5]!;
  return [ax + (bx - ax) * u, ay + (by - ay) * u];
}

/** The outline from t0 to t1 at radius r: its two ends and every corner between them. */
function outline(cx: number, cy: number, t0: number, t1: number, r: number): string[] {
  const ts = [t0];
  for (let k = 1; k < 5; k++) if (k / 5 > t0 && k / 5 < t1) ts.push(k / 5);
  ts.push(t1);
  return ts.map((t) => {
    const [x, y] = pentagonPoint(t);
    return `${fx(cx + x * r)} ${fx(cy + y * r)}`;
  });
}

/** A whole pentagon at radius r, as a closed loop (reversed: counter-clockwise). */
function loop(cx: number, cy: number, r: number, reversed = false): string {
  const pts = CORNERS.map(([x, y]) => `${fx(cx + x * r)} ${fx(cy + y * r)}`);
  if (reversed) pts.reverse();
  return `M${pts.join('L')}Z`;
}

/**
 * The band of the pentagon between radii r0..r1 over `t0`..`t1` of its outline,
 * as an SVG path; '' when it is too thin to draw. A band that takes the whole
 * outline (an only child) is drawn as two closed pentagons, the inner one
 * reversed, so it has no seam at the top point and its hole is cut under either
 * fill rule. r0 = 0 is a solid wedge (or a solid pentagon).
 */
export function pentagonBandPath(cx: number, cy: number, t0: number, t1: number, r0: number, r1: number): string {
  if (!(r1 > r0)) return '';
  if (t1 - t0 >= WHOLE) return loop(cx, cy, r1) + (r0 > 0 ? loop(cx, cy, r0, true) : '');
  if (!(t1 - t0 >= MIN_SHARE)) return '';
  const outer = outline(cx, cy, t0, t1, r1);
  const inner = r0 > 0 ? outline(cx, cy, t0, t1, r0).reverse() : [`${fx(cx)} ${fx(cy)}`];
  return `M${[...outer, ...inner].join('L')}Z`;
}

/**
 * The straight line a slice's label runs along, at radius `r`, `pad` px in from
 * either end, and its length; null when nothing fits. A label never turns a
 * corner: it takes the slice's longest straight stretch (an only child, the
 * whole outline, takes the bottom side), and always runs left to right, so it
 * is never upside down.
 */
export function pentagonLabelPath(
  cx: number,
  cy: number,
  t0: number,
  t1: number,
  r: number,
  pad: number,
): { d: string; length: number } | null {
  let a = 0.4;
  let b = 0.6;
  if (t1 - t0 < WHOLE) {
    const cuts = [t0];
    for (let k = 1; k < 5; k++) if (k / 5 > t0 && k / 5 < t1) cuts.push(k / 5);
    cuts.push(t1);
    a = cuts[0]!;
    b = cuts[1]!;
    for (let i = 2; i < cuts.length; i++) if (cuts[i]! - cuts[i - 1]! > b - a) [a, b] = [cuts[i - 1]!, cuts[i]!];
  }
  const perimeter = pentagonPerimeter(r);
  const inset = pad / perimeter;
  if (b - a - 2 * inset <= 0) return null;
  let [sx, sy] = pentagonPoint(a + inset);
  let [ex, ey] = pentagonPoint(b - inset);
  if (ex < sx - 1e-9) [sx, sy, ex, ey] = [ex, ey, sx, sy];
  return {
    d: `M${fx(cx + sx * r)} ${fx(cy + sy * r)}L${fx(cx + ex * r)} ${fx(cy + ey * r)}`,
    length: (b - a - 2 * inset) * perimeter,
  };
}

/** `text` cut to fit `room` characters with an ellipsis, or '' when under 4 would show. */
export function fitLabel(text: string, room: number): string {
  if (room >= text.length) return text;
  if (room < 5) return '';
  return text.slice(0, room - 1).trimEnd() + '…';
}

/** Compact minutes for a block too small for `1h 30m`: `45m`, `2.5h`, `34h`. */
export function shortMinutes(min: number): string {
  if (min < 60) return `${Math.round(min)}m`;
  const h = Math.round((min / 60) * 10) / 10;
  return `${h}h`;
}

/** The second line inside a block. */
export function cellStat(item: ShapeNode, metric: ShapeMetric): string {
  const n = item.node;
  if (n.node_type === 'task') {
    if (n.completed_at !== null) return 'done';
    return n.estimate_minutes === null ? 'no estimate' : `${shortMinutes(n.estimate_minutes)} est.`;
  }
  if (item.tasks === 0) {
    const def = shapeDefinition(item);
    if (n.node_type === 'vision') {
      if (!def.hasRoadmaps) return 'No prisms yet';
      if (!def.hasProjects) return `${def.roadmaps} prism${def.roadmaps === 1 ? '' : 's'}${tr(' · no projects yet')}`;
      return `${def.projects}${tr(' project' + (def.projects === 1 ? '' : 's'))}${tr(' · no tasks yet')}`;
    }
    if (n.node_type === 'roadmap') {
      if (!def.hasProjects) return tr('No projects yet');
      return `${def.projects}${tr(' project' + (def.projects === 1 ? '' : 's'))}${tr(' · no tasks yet')}`;
    }
    return tr('No tasks yet');
  }
  const pct = `${donePercentLabel(item)}% done`;
  switch (metric) {
    case 'open':
      return `${pct} · ${item.openTasks} open`;
    case 'time':
      return `${pct} · ${shortMinutes(item.openMinutes)} left`;
    case 'all':
      return `${pct} · ${item.tasks}${tr(' task' + (item.tasks === 1 ? '' : 's'))}`;
  }
}

// --- alternate OR-plan roadmap cloning --------------------------------------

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
