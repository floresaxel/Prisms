/**
 * Tasks › Archived: every task of an archived roadmap (graph/archive.ts), grouped
 * by its roadmap, most recently archived first. Read from the FULL tree — the live
 * one leaves these out, which is the point of archiving them.
 */
import { ancestorsOf, descendantsOf, isArchivedRoadmap, roadmapArchivedAt, type Node, type TreeIndex } from '@prisms/core';

export interface ArchivedTask {
  task: Node;
  project: Node | null;
}

export interface ArchivedRoadmapGroup {
  roadmap: Node;
  vision: Node | null;
  archivedAt: string;
  projects: number;
  tasks: ArchivedTask[];
}

export function archivedTaskGroups(full: TreeIndex): ArchivedRoadmapGroup[] {
  const roadmaps = [...full.byId.values()].filter((n) => isArchivedRoadmap(n));
  return roadmaps
    .map((roadmap) => {
      const below = descendantsOf(full, roadmap.id);
      const tasks = below
        .filter((n) => n.node_type === 'task')
        .map((task) => ({ task, project: ancestorsOf(full, task.id).find((a) => a.node_type === 'project') ?? null }));
      // what was still to do first, then what was done
      tasks.sort((a, b) => Number(a.task.completed_at !== null) - Number(b.task.completed_at !== null));
      return {
        roadmap,
        vision: roadmap.parent_id ? (full.byId.get(roadmap.parent_id) ?? null) : null,
        archivedAt: roadmapArchivedAt(roadmap)!,
        projects: below.filter((n) => n.node_type === 'project').length,
        tasks,
      };
    })
    .sort((a, b) => (a.archivedAt < b.archivedAt ? 1 : a.archivedAt > b.archivedAt ? -1 : 0));
}
