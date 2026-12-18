import { ancestorsOf, isProjectComplete, type Node, type TaskStatus, type TreeIndex } from '@prisms/core';
import { visionColorOf, visionHex } from '@prisms/ui';
import { isUniversallyPinned, newestFirst, pinnedFirst } from './myday-lists';
import { tr } from './terms';

export interface ProjectTaskItem {
  task: Node;
  status: TaskStatus;
  blockedBy: string[];
}

export interface ProjectGroup {
  project: Node;
  tasks: ProjectTaskItem[];
}

export type ByProjectLayout = 'vertical' | 'horizontal';

export const BY_PROJECT_LAYOUT_KEY = 'prisms.tasks.byproject-layout';
export const UNASSIGNED_PINNED_KEY = 'prisms.tasks.unassigned-pinned';

export type ProjectFilter =
  | { kind: 'all' }
  | { kind: 'vision'; visionId: string }
  | { kind: 'projects'; projectIds: string[] };

export interface VisionOption {
  id: string;
  title: string;
  hex: string;
  projectCount: number;
}

export interface LegendSection {
  visionId: string | null;
  visionTitle: string | null;
  hex: string | null;
  groups: ProjectGroup[];
}

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readByProjectLayout(storage: Storage | null = defaultStorage()): ByProjectLayout {
  try {
    return storage?.getItem(BY_PROJECT_LAYOUT_KEY) === 'horizontal' ? 'horizontal' : 'vertical';
  } catch {
    return 'vertical';
  }
}

export function saveByProjectLayout(layout: ByProjectLayout, storage: Storage | null = defaultStorage()): void {
  try {
    storage?.setItem(BY_PROJECT_LAYOUT_KEY, layout);
  } catch {
    // private browsing / quota
  }
}

export function readUnassignedPinned(storage: Storage | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(UNASSIGNED_PINNED_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveUnassignedPinned(pinned: boolean, storage: Storage | null = defaultStorage()): void {
  try {
    storage?.setItem(UNASSIGNED_PINNED_KEY, pinned ? '1' : '0');
  } catch {
    // private browsing / quota
  }
}

function bySortOrder(a: Node, b: Node): number {
  if (a.sort_order !== b.sort_order) return a.sort_order < b.sort_order ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** All live (non-deleted, not complete — see isProjectComplete) project nodes in the tree, in sort_order. */
export function allLiveProjects(tree: TreeIndex): Node[] {
  const out: Node[] = [];
  for (const n of tree.byId.values()) {
    if (n.node_type === 'project' && n.deleted_at === null && !isProjectComplete(tree, n.id)) out.push(n);
  }
  out.sort(bySortOrder);
  return out;
}

/** The ancestor Vision node for a project (if any). */
export function projectVision(tree: TreeIndex, projectId: string): Node | null {
  for (const anc of ancestorsOf(tree, projectId)) {
    if (anc.node_type === 'vision' && anc.deleted_at === null) return anc;
  }
  return null;
}

/** Distinct live Visions that own at least one project in `projects`, sorted by sort_order. */
export function visionOptionsForProjects(tree: TreeIndex, projects: readonly Node[]): VisionOption[] {
  const counts = new Map<string, { vision: Node; count: number }>();
  for (const p of projects) {
    const v = projectVision(tree, p.id);
    if (!v) continue;
    const entry = counts.get(v.id);
    if (entry) entry.count += 1;
    else counts.set(v.id, { vision: v, count: 1 });
  }
  return [...counts.values()]
    .sort((a, b) => bySortOrder(a.vision, b.vision))
    .map(({ vision, count }) => ({
      id: vision.id,
      title: vision.title,
      hex: visionHex(visionColorOf(vision)),
      projectCount: count,
    }));
}

/** Filter a list of ProjectGroups according to the top project selector. */
export function filterProjectGroups(
  groups: readonly ProjectGroup[],
  tree: TreeIndex,
  filter: ProjectFilter,
): ProjectGroup[] {
  if (filter.kind === 'all') return [...groups];
  if (filter.kind === 'vision') {
    return groups.filter((g) => projectVision(tree, g.project.id)?.id === filter.visionId);
  }
  if (filter.projectIds.length === 0) return [...groups];
  const allow = new Set(filter.projectIds);
  return groups.filter((g) => allow.has(g.project.id));
}

/**
 * Build the displayed ProjectGroups for Tasks > By project.
 * - Sorts universally pinned tasks to the top of each group.
 * - When `includeEmpty` is true (horizontal columns), includes all live projects so
 *   every project is immediately available as a drop target.
 * - When `filter.kind === 'projects'`, also includes explicitly selected live projects
 *   even if they currently have 0 open tasks.
 */
export function buildProjectGroups(
  tree: TreeIndex,
  activeGroups: readonly ProjectGroup[],
  options: { includeEmpty: boolean; filter: ProjectFilter },
): ProjectGroup[] {
  const byId = new Map<string, ProjectGroup>();
  for (const g of activeGroups) {
    byId.set(g.project.id, {
      project: g.project,
      // newest first (latest added on top), pinned rows lifted above them; the
      // hook hands them over in sort_order, which captures append to: oldest first
      tasks: pinnedFirst([...g.tasks].sort((a, b) => newestFirst(a.task, b.task)), isUniversallyPinned),
    });
  }

  let combined: ProjectGroup[];
  if (options.includeEmpty) {
    combined = allLiveProjects(tree).map((project) => byId.get(project.id) ?? { project, tasks: [] });
  } else {
    combined = [...byId.values()];
    if (options.filter.kind === 'projects' && options.filter.projectIds.length > 0) {
      const selected = new Set(options.filter.projectIds);
      for (const project of allLiveProjects(tree)) {
        if (selected.has(project.id) && !byId.has(project.id)) {
          combined.push({ project, tasks: [] });
        }
      }
      combined.sort((a, b) => bySortOrder(a.project, b.project));
    }
  }

  // the list reads in the Projects card's order: vision by vision, then project order
  return legendSectionsForGroups(tree, filterProjectGroups(combined, tree, options.filter)).flatMap((s) => s.groups);
}

/**
 * Where to scroll a list so a block lands in the middle of what can be seen,
 * whenever it can: a block taller than the view is put at its top (plus
 * `margin`) instead, so its heading shows. Clamped to the scroll range.
 * All spans are in the scroller's viewport px (getBoundingClientRect).
 */
export function centredScrollTop(
  block: { top: number; bottom: number },
  view: { top: number; bottom: number },
  scrollTop: number,
  maxScroll: number,
  margin = 24,
): number {
  const viewH = view.bottom - view.top;
  const blockH = block.bottom - block.top;
  const delta = blockH + 2 * margin <= viewH
    ? (block.top + block.bottom) / 2 - (view.top + view.bottom) / 2
    : block.top - (view.top + margin);
  return Math.max(0, Math.min(Math.max(0, maxScroll), scrollTop + delta));
}

/**
 * Group visible project groups by Vision for the Project Legend.
 * When fewer than 2 distinct visions are present, returns a single flat section
 * so the legend stays uncluttered.
 */
export function legendSectionsForGroups(tree: TreeIndex, groups: readonly ProjectGroup[]): LegendSection[] {
  if (groups.length === 0) return [];
  const byVision = new Map<string | null, { vision: Node | null; groups: ProjectGroup[] }>();
  for (const g of groups) {
    const v = projectVision(tree, g.project.id);
    const key = v?.id ?? null;
    const bucket = byVision.get(key);
    if (bucket) bucket.groups.push(g);
    else byVision.set(key, { vision: v, groups: [g] });
  }
  const visionCount = [...byVision.keys()].filter((k) => k !== null).length;
  if (visionCount <= 1) {
    return [{ visionId: null, visionTitle: null, hex: null, groups: [...groups] }];
  }
  const entries = [...byVision.values()].sort((a, b) => {
    if (a.vision && b.vision) return bySortOrder(a.vision, b.vision);
    return a.vision ? -1 : 1;
  });
  return entries.map(({ vision, groups: list }) => ({
    visionId: vision?.id ?? null,
    visionTitle: vision?.title ?? tr('Other projects'),
    hex: vision ? visionHex(visionColorOf(vision)) : null,
    groups: list,
  }));
}

/** Human-readable summary label for the top project filter button. */
export function projectFilterLabel(
  filter: ProjectFilter,
  tree: TreeIndex,
  allProjects: readonly Node[],
): string {
  if (filter.kind === 'all') return tr('All projects');
  if (filter.kind === 'vision') {
    const v = tree.byId.get(filter.visionId);
    return v ? `${tr('Vision: ')}${v.title}` : tr('Vision');
  }
  if (filter.projectIds.length === 0) return tr('All projects');
  if (filter.projectIds.length === 1) {
    const firstId = filter.projectIds[0]!;
    const p = allProjects.find((n) => n.id === firstId) ?? tree.byId.get(firstId);
    return p ? p.title : tr('1 project');
  }
  return `${filter.projectIds.length}${tr(' projects')}`;
}
