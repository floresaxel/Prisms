/**
 * Tasks › Archived: every task of an archived roadmap (graph/archive.ts), grouped
 * by its roadmap, most recently archived first. Read from the FULL tree — the live
 * one leaves these out, which is the point of archiving them.
 */
import {
  ancestorsOf,
  descendantsOf,
  isArchivedRoadmap,
  isAsideProject,
  otherBranch,
  projectArchivedAt,
  projectArchivedBy,
  projectAsideUntil,
  readRoadmapDecisions,
  roadmapArchivedAt,
  type Node,
  type TreeIndex,
} from '@prisms/core';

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

/** The projects one roadmap decision archived (the path not taken), on a roadmap still live. */
export interface DecisionArchiveGroup {
  roadmap: Node;
  decisionId: string;
  /** The decision's question, and the path it set aside. */
  question: string;
  path: string;
  archivedAt: string;
  projects: Node[];
  tasks: ArchivedTask[];
}

/**
 * Every set of projects a roadmap decision archived (status/decisions.ts), grouped by the
 * decision, newest first. Only those on a live roadmap: an archived roadmap's own group
 * (archivedTaskGroups) already holds everything under it.
 */
export function decisionArchiveGroups(full: TreeIndex): DecisionArchiveGroup[] {
  const groups = new Map<string, DecisionArchiveGroup>();
  for (const p of full.byId.values()) {
    const by = projectArchivedBy(p);
    if (!by?.startsWith('decision:') || !p.parent_id) continue;
    const roadmap = full.byId.get(p.parent_id);
    if (!roadmap || roadmap.node_type !== 'roadmap' || isArchivedRoadmap(roadmap)) continue;
    const decisionId = by.slice('decision:'.length);
    const key = `${roadmap.id}:${decisionId}`;
    let g = groups.get(key);
    if (!g) {
      const d = readRoadmapDecisions(roadmap.attributes).find((x) => x.id === decisionId);
      const lost = d?.chosen ? otherBranch(d.chosen) : null;
      g = {
        roadmap,
        decisionId,
        question: d?.question || 'Untitled decision',
        path: d && lost ? d[lost].label || `Path ${lost.toUpperCase()}` : 'The path not taken',
        archivedAt: projectArchivedAt(p)!,
        projects: [],
        tasks: [],
      };
      groups.set(key, g);
    }
    g.projects.push(p);
    for (const task of descendantsOf(full, p.id)) if (task.node_type === 'task') g.tasks.push({ task, project: p });
  }
  const out = [...groups.values()];
  for (const g of out) g.tasks.sort((a, b) => Number(a.task.completed_at !== null) - Number(b.task.completed_at !== null));
  return out.sort((a, b) => (a.archivedAt < b.archivedAt ? 1 : a.archivedAt > b.archivedAt ? -1 : 0));
}

/** A project set aside (Projects › Decisions), with the tasks that left the lists with it. */
export interface AsideGroup {
  project: Node;
  /** The day it is back; null when it waits to be brought back. */
  until: string | null;
  tasks: Node[];
}

/** Every project set aside that holds tasks, the one back soonest first. */
export function asideGroups(full: TreeIndex): AsideGroup[] {
  return [...full.byId.values()]
    .filter((p) => isAsideProject(p) && !ancestorsOf(full, p.id).some((a) => isArchivedRoadmap(a)))
    .map((project) => ({
      project,
      until: projectAsideUntil(project),
      tasks: descendantsOf(full, project.id)
        .filter((n) => n.node_type === 'task')
        .sort((a, b) => Number(a.completed_at !== null) - Number(b.completed_at !== null)),
    }))
    .filter((g) => g.tasks.length > 0)
    .sort((a, b) => ((a.until ?? '~') < (b.until ?? '~') ? -1 : (a.until ?? '~') > (b.until ?? '~') ? 1 : a.project.title < b.project.title ? -1 : 1));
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
