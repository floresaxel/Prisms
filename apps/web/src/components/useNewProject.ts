/**
 * Lets a project picker mint a project on the spot. A project's DB parent is a
 * roadmap (I1), so this offers explicit roadmaps when a vision has them, and
 * falls back to auto-creating (or reusing) a hidden `implicit_default` roadmap
 * under a vision when no roadmap exists yet.
 */
import { useMemo } from 'react';

import {
  findImplicitDefaultRoadmap,
  implicitRoadmapTitleFor,
  initialSortOrder,
  isImplicitDefaultRoadmap,
  sortOrderBetween,
  withImplicitDefault,
  type Node,
  type TreeIndex,
} from '@prisms/core';
import { useNodeTree, type PrismsCommands } from '@prisms/ui';

export interface NewProjectDestination {
  id: string;
  title: string;
  /** `'vision'` when placing directly under a vision via an implicit default roadmap. */
  kind?: 'roadmap' | 'vision';
  /** The vision it is under, or is. */
  vision?: Node;
}

export interface NewProjectApi {
  /** The roadmaps or visions a new project can go under, in their own order. */
  roadmaps: NewProjectDestination[];
  /** Creates the project (at the end of the target roadmap, creating a hidden default roadmap if needed) and returns its id. */
  create: (title: string, targetId: string) => Promise<string>;
}

const VISION_PREFIX = 'vision:';

const byOrder = (a: { sort_order: string; id: string }, b: { sort_order: string; id: string }) =>
  a.sort_order < b.sort_order ? -1 : a.sort_order > b.sort_order ? 1 : a.id < b.id ? -1 : 1;

/** Returns the vision's existing implicit default roadmap id, or creates one silently. */
export async function ensureDirectRoadmap(
  tree: TreeIndex,
  commands: Pick<PrismsCommands, 'createRoadmap'>,
  visionId: string,
): Promise<string> {
  const existing = findImplicitDefaultRoadmap(tree, visionId);
  if (existing) return existing.id;
  const last = tree.childrenByParent.get(visionId)?.at(-1)?.sort_order ?? null;
  const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
  return commands.createRoadmap({
    visionId,
    title: implicitRoadmapTitleFor(tree.byId.get(visionId)),
    sortOrder,
    attributes: withImplicitDefault(),
  });
}

/** The same thing from a tree already in hand (the task card has its own). */
export function newProjectFor(tree: TreeIndex, commands: PrismsCommands): NewProjectApi | undefined {
  const visions = [...tree.byId.values()].filter((n) => n.node_type === 'vision').sort(byOrder);
  const destinations: NewProjectDestination[] = [];
  const seenRoadmapIds = new Set<string>();

  for (const vision of visions) {
    const children = (tree.childrenByParent.get(vision.id) ?? []).filter((n) => n.node_type === 'roadmap').sort(byOrder);
    const explicit = children.filter((r) => !isImplicitDefaultRoadmap(r));
    const implicit = children.find((r) => isImplicitDefaultRoadmap(r));
    if (explicit.length > 0) {
      for (const rm of explicit) {
        seenRoadmapIds.add(rm.id);
        destinations.push({ id: rm.id, title: rm.title, kind: 'roadmap', vision });
      }
      if (implicit) {
        seenRoadmapIds.add(implicit.id);
        destinations.push({ id: implicit.id, title: `${vision.title} (direct)`, kind: 'vision', vision });
      }
    } else if (implicit) {
      seenRoadmapIds.add(implicit.id);
      destinations.push({ id: implicit.id, title: vision.title, kind: 'vision', vision });
    } else {
      destinations.push({ id: `${VISION_PREFIX}${vision.id}`, title: vision.title, kind: 'vision', vision });
    }
  }

  // Fallback for any orphan roadmaps in synthetic test fixtures where vision node wasn't included
  const extraRoadmaps = [...tree.byId.values()]
    .filter((n) => n.node_type === 'roadmap' && !seenRoadmapIds.has(n.id))
    .sort(byOrder);
  for (const rm of extraRoadmaps) {
    destinations.push({
      id: rm.id,
      title: rm.title,
      kind: isImplicitDefaultRoadmap(rm) ? 'vision' : 'roadmap',
    });
  }

  if (destinations.length === 0) return undefined;
  return {
    roadmaps: destinations,
    create: async (title, targetId) => {
      const roadmapId = targetId.startsWith(VISION_PREFIX)
        ? await ensureDirectRoadmap(tree, commands, targetId.slice(VISION_PREFIX.length))
        : targetId;
      const last = tree.childrenByParent.get(roadmapId)?.at(-1)?.sort_order ?? null;
      const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
      return commands.createProject({ roadmapId, title, sortOrder });
    },
  };
}

export function useNewProject(commands: PrismsCommands): NewProjectApi | undefined {
  const tree = useNodeTree();
  return useMemo(() => newProjectFor(tree, commands), [tree, commands]);
}
