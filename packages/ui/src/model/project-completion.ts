/**
 * Dashboard › Project completion, without a DOM: every project rolled up the way
 * the Vision Shape chart rolls it up (so "% done" agrees with core's
 * `canonicalCompletion` — each task 1, split by its steps, obsolete tasks descoped), grouped
 * under the vision it belongs to, in the vision's own order.
 *
 * Inside a vision the projects closest to finishing come first — that is the
 * question the card answers ("what can I close out next?") — then the ones not
 * started, then the ones with no tasks yet. Finished projects leave the groups
 * and are listed once, at the bottom.
 */
import { ancestorsOf, childrenOf, isAsideProject, isProjectComplete, type Node, type StepsByTask, type TreeIndex } from '@prisms/core';

import { buildShape, donePercent, donePercentLabel } from './vision-shape';

/** `active` = some done, some open · `todo` = tasks, none done · `empty` = no tasks · `done` = all done. */
export type ProgressState = 'active' | 'todo' | 'empty' | 'done';

export interface ProjectProgress {
  readonly project: Node;
  readonly vision: Node | null;
  readonly state: ProgressState;
  /** Live (not obsolete) tasks under the project, milestones included. */
  readonly tasks: number;
  readonly doneTasks: number;
  readonly openTasks: number;
  /** Estimated minutes still open; open tasks without an estimate are counted in `openUnestimated`. */
  readonly openMinutes: number;
  readonly openUnestimated: number;
  /** Exact weighted "% done", 0–100 (what the bar is drawn at). */
  readonly percent: number;
  /** Whole-number label that never reads 100 while a task is open. */
  readonly label: number;
  /** Completion weights, as aggregates/completion defines them. */
  readonly doneWeight: number;
  readonly totalWeight: number;
}

export interface VisionGroup {
  /** null for projects with no vision above them (not reachable in a well-formed tree). */
  readonly vision: Node | null;
  readonly projects: readonly ProjectProgress[];
}

export interface CompletionOverview {
  /** Unfinished projects, grouped by vision; groups with nothing left are dropped. */
  readonly groups: readonly VisionGroup[];
  /** Finished projects, by title. */
  readonly done: readonly ProjectProgress[];
  readonly totals: {
    readonly projects: number;
    readonly doneProjects: number;
    readonly openTasks: number;
    readonly openMinutes: number;
    readonly openUnestimated: number;
    /** Weighted "% done" across every project's tasks, 0–100. */
    readonly percent: number;
    /** Whole-number label that never reads 100 while a task is open. */
    readonly label: number;
  };
}

const STATE_ORDER: Record<ProgressState, number> = { active: 0, todo: 1, empty: 2, done: 3 };

const byTitle = (a: ProjectProgress, b: ProjectProgress) => a.project.title.localeCompare(b.project.title);

/** Closest to done first; ties (and the not-started / empty rows) by title. */
export function compareProgress(a: ProjectProgress, b: ProjectProgress): number {
  return STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.percent - a.percent || byTitle(a, b);
}

export function projectProgress(tree: TreeIndex, project: Node, steps?: StepsByTask): ProjectProgress {
  const shape = buildShape(tree, project.id, steps);
  const tasks = shape?.tasks ?? 0;
  const openTasks = shape?.openTasks ?? 0;
  // done only when every task is (and it wasn't reopened since) — never by hand
  const state: ProgressState = isProjectComplete(tree, project.id)
    ? 'done'
    : tasks === 0
      ? 'empty'
      : tasks === openTasks
        ? 'todo'
        : 'active';
  return {
    project,
    vision: ancestorsOf(tree, project.id).find((a) => a.node_type === 'vision') ?? null,
    state,
    tasks,
    doneTasks: tasks - openTasks,
    openTasks,
    openMinutes: shape?.openMinutes ?? 0,
    openUnestimated: shape?.openUnestimated ?? 0,
    percent: shape ? donePercent(shape) : 0,
    label: shape ? donePercentLabel(shape) : 0,
    doneWeight: shape?.doneWeight ?? 0,
    totalWeight: shape?.totalWeight ?? 0,
  };
}

export function completionOverview(tree: TreeIndex, steps?: StepsByTask): CompletionOverview {
  const all = [...tree.byId.values()].filter((n) => n.node_type === 'project' && !isAsideProject(n)).map((p) => projectProgress(tree, p, steps));

  const open = all.filter((p) => p.state !== 'done');
  const done = all.filter((p) => p.state === 'done').sort(byTitle);

  // the visions in their own (sidebar / Vision screen) order, then the orphans
  const visionOrder = new Map(childrenOf(tree, null).filter((n) => n.node_type === 'vision').map((v, i) => [v.id, i]));
  const byVision = new Map<string | null, ProjectProgress[]>();
  for (const p of open) {
    const key = p.vision?.id ?? null;
    const list = byVision.get(key) ?? [];
    list.push(p);
    byVision.set(key, list);
  }
  const rank = (id: string | null) => (id === null ? Number.MAX_SAFE_INTEGER : visionOrder.get(id) ?? Number.MAX_SAFE_INTEGER - 1);
  const groups: VisionGroup[] = [...byVision.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([, projects]) => ({ vision: projects[0]!.vision, projects: projects.sort(compareProgress) }));

  let doneWeight = 0;
  let totalWeight = 0;
  let openTasks = 0;
  let openMinutes = 0;
  let openUnestimated = 0;
  for (const p of all) {
    doneWeight += p.doneWeight;
    totalWeight += p.totalWeight;
    if (p.state === 'done') continue; // a project closed with a task left open has nothing left to do
    openTasks += p.openTasks;
    openMinutes += p.openMinutes;
    openUnestimated += p.openUnestimated;
  }
  const percent = totalWeight > 0 ? (doneWeight / totalWeight) * 100 : 0;
  const rounded = Math.round(percent);

  return {
    groups,
    done,
    totals: {
      projects: all.length,
      doneProjects: done.length,
      openTasks,
      openMinutes,
      openUnestimated,
      percent,
      label: openTasks > 0 ? Math.min(99, rounded) : rounded,
    },
  };
}

/** "6h 30m left" style, compact: 45m · 3h · 3.5h · 12h. */
export function hoursLeft(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const h = minutes / 60;
  return h >= 10 ? `${Math.round(h)}h` : `${Math.round(h * 2) / 2}h`;
}
