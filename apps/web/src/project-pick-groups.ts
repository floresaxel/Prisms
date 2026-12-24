/**
 * How the "Complete …" dialog's project list is laid out: projects under their
 * visions (visions in their own order, projects without one last), and each
 * milestone right under its project. Pure over the node tree, so it is unit-tested
 * without a store.
 */
import { ancestorsOf, type Node, type TreeIndex } from '@prisms/core';
import type { PromoteTarget } from '@prisms/ui';

import { projectVision } from './tasks-by-project';

export interface ProjectPickRow {
  target: PromoteTarget;
  /** The project a milestone belongs to; null for a project. */
  project: string | null;
}

export interface ProjectPickGroup {
  vision: Node | null;
  rows: ProjectPickRow[];
}

/** `targets` keep the order they come in (A–Z), within their vision and within their project. */
export function projectPickGroups(tree: TreeIndex, targets: readonly PromoteTarget[]): ProjectPickGroup[] {
  const offered = new Set(targets.map((t) => t.id));
  const milestones = new Map<string, ProjectPickRow[]>();
  const tops: ProjectPickRow[] = [];
  for (const target of targets) {
    const owner = target.type === 'milestone' ? ancestorsOf(tree, target.id).find((a) => a.node_type === 'project') : undefined;
    const row: ProjectPickRow = { target, project: owner?.title ?? null };
    if (!owner || !offered.has(owner.id)) tops.push(row);
    else if (milestones.has(owner.id)) milestones.get(owner.id)!.push(row);
    else milestones.set(owner.id, [row]);
  }

  const groups = new Map<string | null, ProjectPickGroup>();
  for (const row of tops) {
    const vision = projectVision(tree, row.target.id);
    const key = vision?.id ?? null;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { vision, rows: [] }));
    group.rows.push(row, ...(milestones.get(row.target.id) ?? []));
  }
  return [...groups.values()].sort((a, b) => {
    if (!a.vision || !b.vision) return a.vision ? -1 : b.vision ? 1 : 0;
    const [x, y] = [a.vision, b.vision];
    return x.sort_order < y.sort_order ? -1 : x.sort_order > y.sort_order ? 1 : x.id < y.id ? -1 : 1;
  });
}

const norm = (s: string) => s.trim().toLowerCase();

/** The groups narrowed to the names that hold every word of `query`; empty groups drop out. */
export function filterPickGroups(groups: readonly ProjectPickGroup[], query: string): ProjectPickGroup[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...groups];
  return groups
    .map((g) => ({ ...g, rows: g.rows.filter((r) => words.every((w) => r.target.title.toLowerCase().includes(w))) }))
    .filter((g) => g.rows.length > 0);
}

/** Which row Enter takes for `query`: the first whose name starts with it, else the first. -1 for none. */
export function bestPick(rows: readonly ProjectPickRow[], query: string): number {
  if (rows.length === 0) return -1;
  return Math.max(0, rows.findIndex((r) => r.target.title.toLowerCase().startsWith(norm(query))));
}

/** Is there already a project (or milestone) called exactly this? */
export function isPickName(groups: readonly ProjectPickGroup[], name: string): boolean {
  return groups.some((g) => g.rows.some((r) => norm(r.target.title) === norm(name)));
}
