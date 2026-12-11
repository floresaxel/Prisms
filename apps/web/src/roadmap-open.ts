/**
 * Plan › Roadmap › Flow › Structured, opened up: a project card opens in place
 * into its task groups and loose tasks, and a task group into its tasks. Pure —
 * no React and no DOM — so the board, its tests and a later mobile port share it.
 *
 *   rows        what an open card lists, unfinished first and capped
 *   anchors     where a dependency attaches: the deepest thing you can see
 *   item links  the roadmap's edges grouped by anchor, so one bundle between two
 *               closed projects splits into item-to-item links as they open
 *   tracing     everything up and down the chain from what the pointer is on
 *
 * A roll-up for DISPLAY only: a project's step, state, "waits on" and "unblocks"
 * stay roadmap-model's and never depend on what is open.
 */
import { ancestorsOf, buildEdgeIndex, descendantsOf, incomingEdges, outgoingEdges, type Edge, type EdgeIndex } from '@prisms/core';

import { itemDone, MAP, projectFinder, type LinkKind, type RoadmapLink, type RoadmapModel, type RoadmapProject } from './roadmap-model';
import type { ShapeNode } from './vision-shape';

export const OPEN = {
  /** One row: the mind map's twig rhythm. */
  ROW_H: MAP.TWIG_H,
  /** Half above the first row, half below the last. */
  PAD: 8,
  /** Rows inside an open task group. */
  INDENT: 12,
  /** The rows' inset from the card's left and right edges. */
  INSET: 6,
  /** Rows per parent before "+N more". */
  CAP: 4,
  /** Open / close. */
  MS: 300,
  /** A link that has just appeared fades in. */
  FADE_MS: 120,
  /** Tracing's dim and lit changes. */
  DIM_MS: 150,
  /** Hover grace while the pointer crosses empty board. */
  LEAVE_MS: 80,
} as const;

// --- look ------------------------------------------------------------------------

/** How thick a link is drawn, from the number of dependencies behind it. */
export const weightOf = (n: number): number => Math.min(1.5 + 0.75 * (n - 1), 4);

// cubic-bezier(0.4, 0, 0.2, 1), the house easing: solve x(s) = x by Newton, return y(s).
const P1X = 0.4;
const P2X = 0.2;
const bx = (s: number): number => 3 * P1X * s * (1 - s) ** 2 + 3 * P2X * s * s * (1 - s) + s ** 3;
const dbx = (s: number): number => 3 * P1X * (1 - s) ** 2 + 6 * (P2X - P1X) * s * (1 - s) + 3 * (1 - P2X) * s * s;
const by = (s: number): number => 3 * s * s * (1 - s) + s ** 3; // P1Y = 0, P2Y = 1

export function ease(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let s = x;
  for (let i = 0; i < 8; i++) {
    const err = bx(s) - x;
    if (Math.abs(err) < 1e-6) break;
    s -= err / dbx(s);
  }
  return by(Math.min(1, Math.max(0, s)));
}

// --- what an open card lists ---------------------------------------------------------

/** `vis` is how open the row's parents are (0–1); `y` its top, from the card's top. Both are set per frame by buildFlow. */
export type FlowRow =
  | {
      readonly kind: 'item';
      readonly id: string;
      readonly item: ShapeNode;
      readonly depth: 0 | 1;
      readonly done: boolean;
      readonly canOpen: boolean;
      readonly vis: number;
      readonly y: number;
    }
  | {
      readonly kind: 'more';
      readonly id: string; // `more:${parentId}`
      readonly parentId: string;
      readonly hidden: readonly string[];
      readonly depth: 0 | 1;
      readonly vis: number;
      readonly y: number;
    };

export const moreId = (parentId: string): string => `more:${parentId}`;

/** The parent a row opens out of: its project, or (one level in) its task group. */
export const rowParent = (row: FlowRow): string => (row.kind === 'more' ? row.parentId : row.item.parent!.node.id);

/** Unfinished first; everything up to one past the cap, else the cap and a count of the rest. */
function listOf(parent: ShapeNode, showAll: ReadonlySet<string>): { items: readonly ShapeNode[]; hidden: readonly string[] } {
  const sorted = [...parent.children].sort((a, b) => Number(itemDone(a)) - Number(itemDone(b)));
  if (showAll.has(parent.node.id) || sorted.length <= OPEN.CAP + 1) return { items: sorted, hidden: [] };
  return { items: sorted.slice(0, OPEN.CAP), hidden: sorted.slice(OPEN.CAP).map((x) => x.node.id) };
}

function rowsOf(project: RoadmapProject, open: ReadonlySet<string>, showAll: ReadonlySet<string>): FlowRow[] {
  const rows: FlowRow[] = [];
  const list = (parent: ShapeNode, depth: 0 | 1) => {
    const { items, hidden } = listOf(parent, showAll);
    for (const item of items) {
      const id = item.node.id;
      const canOpen = item.node.node_type !== 'task' && item.children.length > 0;
      rows.push({ kind: 'item', id, item, depth, done: itemDone(item), canOpen, vis: 1, y: 0 });
      if (canOpen && depth === 0 && open.has(id)) list(item, 1);
    }
    if (hidden.length > 0) rows.push({ kind: 'more', id: moreId(parent.node.id), parentId: parent.node.id, hidden, depth, vis: 1, y: 0 });
  };
  if (open.has(project.node.id)) list(project.shape, 0);
  return rows;
}

/** Everything that can be opened: the projects, and the task groups in them, that hold something. */
export function openableIds(model: RoadmapModel): string[] {
  return model.projects.flatMap((p) =>
    [p.shape, ...p.shape.children].filter((x) => x.node.node_type !== 'task' && x.children.length > 0).map((x) => x.node.id),
  );
}

// --- links between what is showing ------------------------------------------------------

export interface ItemLink {
  /** `${from}>${to}`: the project link's own key while both ends are card headers. */
  readonly key: string;
  /** Anchors: a project id (its header), a row id, or `more:<id>`. */
  readonly from: string;
  readonly to: string;
  readonly fromProject: string;
  readonly toProject: string;
  /** The project-level link it is part of; null inside one project. */
  readonly project: RoadmapLink | null;
  /** SS only when every edge behind it is a project-to-project SS edge. */
  readonly kind: LinkKind;
  /** The dependencies behind it: its weight. */
  readonly edges: readonly Edge[];
}

export interface OpenModel {
  /** By project id, from `displayOpen`: what is showing, closing rows included. */
  readonly rows: ReadonlyMap<string, readonly FlowRow[]>;
  /** From `open`: what was asked for, so bundles split and merge at the click. */
  readonly itemLinks: readonly ItemLink[];
  readonly resolveAnchor: (nodeId: string) => string | null;
}

/**
 * @param open what is open
 * @param displayOpen that, plus whatever is still closing (so its rows can leave)
 * @param showAll parents whose cap has been lifted
 */
export function buildOpen(
  model: RoadmapModel,
  open: ReadonlySet<string>,
  displayOpen: ReadonlySet<string>,
  showAll: ReadonlySet<string>,
): OpenModel {
  const rows = new Map<string, readonly FlowRow[]>();
  /** Where an item with a row of its own (or behind "+N more") attaches, and in what order down its card. */
  const anchors = new Map<string, string>();
  const order = new Map<string, number>();
  for (const p of model.projects) {
    const shown = rowsOf(p, displayOpen, showAll);
    if (shown.length > 0) rows.set(p.node.id, shown);
    rowsOf(p, open, showAll).forEach((r, i) => {
      order.set(r.id, i);
      if (r.kind === 'item') anchors.set(r.id, r.id);
      else for (const id of r.hidden) anchors.set(id, r.id);
    });
  }

  const find = (nodeId: string): { anchor: string; project: string } | null => {
    let anchor: string | null = null;
    for (let n = model.tree.byId.get(nodeId); n; n = n.parent_id ? model.tree.byId.get(n.parent_id) : undefined) {
      if (model.byId.has(n.id)) return { anchor: anchor ?? n.id, project: n.id };
      if (n.node_type === 'project' || n.node_type === 'roadmap') return null;
      anchor ??= anchors.get(n.id) ?? null;
    }
    return null;
  };

  const linkAt = new Map(model.links.map((l, i) => [`${l.from}>${l.to}`, i]));
  type Draft = Omit<ItemLink, 'edges' | 'kind'> & { edges: Edge[]; allSS: boolean; at: number };
  const drafts = new Map<string, Draft>();
  for (const e of model.edges) {
    const a = find(e.predecessor_id);
    const b = find(e.successor_id);
    if (!a || !b || a.anchor === b.anchor) continue;
    const key = `${a.anchor}>${b.anchor}`;
    let draft = drafts.get(key);
    if (!draft) {
      const at = a.project === b.project ? undefined : linkAt.get(`${a.project}>${b.project}`);
      draft = {
        key,
        from: a.anchor,
        to: b.anchor,
        fromProject: a.project,
        toProject: b.project,
        project: at === undefined ? null : model.links[at]!,
        edges: [],
        allSS: true,
        at: at ?? model.links.length,
      };
      drafts.set(key, draft);
    }
    draft.edges.push(e);
    if (e.edge_type !== 'SS' || e.predecessor_id !== a.project || e.successor_id !== b.project) draft.allSS = false;
  }
  const rowAt = (id: string) => order.get(id) ?? -1;
  const itemLinks = [...drafts.values()]
    .sort((a, b) => a.at - b.at || rowAt(a.from) - rowAt(b.from) || rowAt(a.to) - rowAt(b.to))
    .map((d): ItemLink => ({
      key: d.key,
      from: d.from,
      to: d.to,
      fromProject: d.fromProject,
      toProject: d.toProject,
      project: d.project,
      kind: d.allSS ? 'SS' : 'FS',
      edges: d.edges,
    }));

  return { rows, itemLinks, resolveAnchor: (id) => find(id)?.anchor ?? null };
}

/** Links inside one project are never drawn; they only take part in tracing. */
export const isInternal = (l: ItemLink): boolean => l.fromProject === l.toProject;

// --- tracing ------------------------------------------------------------------------------

export interface Trace {
  /** Everything on the chain, up and down, and whatever was asked about. */
  readonly nodes: ReadonlySet<string>;
  /** The dependencies that make it one. */
  readonly edges: ReadonlySet<string>;
}

const edgeIndexes = new WeakMap<RoadmapModel, EdgeIndex>();
function edgeIndexOf(model: RoadmapModel): EdgeIndex {
  let idx = edgeIndexes.get(model);
  if (!idx) edgeIndexes.set(model, (idx = buildEdgeIndex(model.edges)));
  return idx;
}

/** `ids` and everything inside them. */
const withInside = (model: RoadmapModel, ids: readonly string[]): Set<string> =>
  new Set(ids.flatMap((id) => [id, ...descendantsOf(model.tree, id).map((n) => n.id)]));

/**
 * The full chain through `ids`: all they wait on, all the way back, and all that
 * waits on them. A dependency on a project or a task group covers everything
 * inside it; one that leaves this roadmap is not followed.
 */
export function traceFrom(model: RoadmapModel, ids: readonly string[]): Trace {
  const idx = edgeIndexOf(model);
  const projectOf = projectFinder(model.tree, model.byId);
  const seeds = withInside(model, ids);
  const nodes = new Set(seeds);
  const edges = new Set<string>();
  for (const dir of ['up', 'down'] as const) {
    // Its own set per direction: on a rolled-up loop the same thing can be both before and after.
    const reached = new Set(seeds);
    const followed = new Set<string>();
    const queue = [...seeds];
    while (queue.length > 0) {
      const x = queue.pop()!;
      for (const a of [x, ...ancestorsOf(model.tree, x).map((n) => n.id)]) {
        if (followed.has(a)) continue;
        followed.add(a);
        if (projectOf(a) === null) continue; // above the project
        for (const e of dir === 'up' ? incomingEdges(idx, a) : outgoingEdges(idx, a)) {
          const other = dir === 'up' ? e.predecessor_id : e.successor_id;
          if (projectOf(other) === null) continue;
          edges.add(e.id);
          for (const y of withInside(model, [other])) {
            if (reached.has(y)) continue;
            reached.add(y);
            nodes.add(y);
            queue.push(y);
          }
        }
      }
    }
  }
  return { nodes, edges };
}

/** What lights up: everything on the chain, and the task groups and projects that hold any of it. */
export function litIds(model: RoadmapModel, trace: Trace): ReadonlySet<string> {
  const lit = new Set(trace.nodes);
  for (const id of trace.nodes) for (const a of ancestorsOf(model.tree, id)) lit.add(a.id);
  return lit;
}

/** "Draft · waits on 2 from Research · unblocks 1 in Release": the dependencies straight in and out of `ids`. */
export function traceReadout(model: RoadmapModel, ids: readonly string[], title: string): string {
  const projectOf = projectFinder(model.tree, model.byId);
  const seeds = withInside(model, ids);
  const side = (near: 'predecessor_id' | 'successor_id', far: 'predecessor_id' | 'successor_id') => {
    const projects = model.edges.filter((e) => seeds.has(e[near]) && !seeds.has(e[far])).flatMap((e) => projectOf(e[far]) ?? []);
    const names = model.projects.filter((p) => projects.includes(p.node.id)).map((p) => p.node.title);
    return { n: projects.length, names: names.join(', ') };
  };
  const before = side('successor_id', 'predecessor_id');
  const after = side('predecessor_id', 'successor_id');
  return [title, before.n > 0 && `waits on ${before.n} from ${before.names}`, after.n > 0 && `unblocks ${after.n} in ${after.names}`].filter(Boolean).join(' · ');
}
