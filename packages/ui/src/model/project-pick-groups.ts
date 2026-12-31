/**
 * How a project picker's list is laid out: projects under their visions (visions in
 * their own order, projects without one last), and each milestone right under its
 * project. Pure over the node tree, so it is unit-tested without a store;
 * `useProjectPickGroups` wires it to the live data, the project something happened in
 * last at the top of its vision.
 */
import { useMemo, useRef } from 'react';

import { ancestorsOf, type Node, type TreeIndex } from '@prisms/core';
import { useCoreData, useNodeTree, type PromoteTarget } from '../index';
import { sharedMemo } from '../shared-memo';

import { byLastActivity, type ClockInLike } from './recent-projects';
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

/** `targets` keep the order they come in, within their vision and within their project. */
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

const liveGroups = sharedMemo((tree: TreeIndex, targets: readonly PromoteTarget[], entries: readonly ClockInLike[]) =>
  projectPickGroups(tree, byLastActivity(targets, tree, entries)),
);

const sameGroups = (a: readonly ProjectPickGroup[], b: readonly ProjectPickGroup[]): boolean =>
  a.length === b.length &&
  a.every((g, i) => {
    const h = b[i]!;
    return (
      g.vision === h.vision &&
      g.rows.length === h.rows.length &&
      g.rows.every((r, j) => {
        const s = h.rows[j]!;
        return r.target.id === s.target.id && r.target.title === s.target.title && r.project === s.project;
      })
    );
  });

/**
 * `targets` under their visions, live: within a vision, the project you last clocked into
 * or added a task to comes first. Every task's row is handed this, so it stays the same
 * array until the list itself changes: a clock-in that moves nothing redraws no rows.
 */
export function useProjectPickGroups(targets: readonly PromoteTarget[]): ProjectPickGroup[] {
  const tree = useNodeTree();
  const entries = useCoreData().rows.time_entries as unknown as readonly ClockInLike[];
  const groups = useMemo(() => liveGroups(tree, targets, entries), [tree, targets, entries]);
  const shown = useRef(groups);
  if (shown.current !== groups && !sameGroups(shown.current, groups)) shown.current = groups;
  return shown.current;
}

/** Where `id` is in the list; null when it is not offered (or is ''). */
export function findPick(groups: readonly ProjectPickGroup[], id: string): { row: ProjectPickRow; vision: Node | null } | null {
  for (const g of groups) {
    const row = g.rows.find((r) => r.target.id === id);
    if (row) return { row, vision: g.vision };
  }
  return null;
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
