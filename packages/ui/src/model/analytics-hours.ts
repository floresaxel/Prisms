/**
 * Analytics › Hours by vision & project, without a DOM: rolls up cumulative
 * split-focus logged minutes per vision and per project, alongside each
 * project's estimated minutes: the greater of its hours budget (the project
 * node's own estimate_minutes) and the sum of its live non-obsolete task
 * estimates.
 *
 * Pure so every aggregation rule, filter, and chart scale tick can be unit
 * tested without a DOM.
 */
import { ancestorsOf, childrenOf, descendantsOf, formatDayLogDuration, type Node, type TreeIndex } from '@prisms/core';

export interface ProjectHoursRow {
  readonly project: Node;
  readonly vision: Node | null;
  /** Cumulative split-focus logged minutes across all live tasks under this project. */
  readonly loggedMinutes: number;
  /** The greater of the project's hours budget and its tasks' summed estimates. */
  readonly estimatedMinutes: number;
  /** Summed estimates of the live non-obsolete tasks under this project. */
  readonly taskEstimateMinutes: number;
  /** The project's own hours budget (estimate_minutes), 0 when unset. */
  readonly budgetMinutes: number;
  /** Estimated minutes of open (incomplete) live tasks under this project. */
  readonly openEstimatedMinutes: number;
  /** Live (non-obsolete) tasks under this project. */
  readonly taskCount: number;
  /** Live tasks under this project that have no estimate. */
  readonly unestimatedTaskCount: number;
  /** loggedMinutes / estimatedMinutes when estimatedMinutes > 0, else null. */
  readonly ratio: number | null;
}

export interface VisionHoursSummary {
  /** null only for orphan projects with no vision ancestor (not reachable in a well-formed tree). */
  readonly vision: Node | null;
  /** Cumulative logged minutes across all projects under this vision. */
  readonly loggedMinutes: number;
  /** Cumulative estimated minutes across all projects under this vision. */
  readonly estimatedMinutes: number;
  /** Share of total logged minutes across all visions (0..100). */
  readonly sharePercent: number;
  /** All projects under this vision, most logged time first. */
  readonly projects: readonly ProjectHoursRow[];
  /** Number of projects under this vision with logged time > 0. */
  readonly activeProjectCount: number;
}

export interface HoursAnalytics {
  /** One entry per root vision (in the user's own vision order), plus an orphan bucket only if needed. */
  readonly visions: readonly VisionHoursSummary[];
  /** Every project in the tree, sorted by loggedMinutes desc, estimatedMinutes desc, title asc. */
  readonly projects: readonly ProjectHoursRow[];
  /** Cumulative logged minutes across all projects. */
  readonly totalLoggedMinutes: number;
  /** Cumulative estimated minutes across all projects. */
  readonly totalEstimatedMinutes: number;
}

export type VisionFilter = 'all' | 'none' | string;

export interface HourScale {
  readonly ceilingMinutes: number;
  readonly ticks: readonly number[];
}

function compareProjectHours(a: ProjectHoursRow, b: ProjectHoursRow): number {
  if (b.loggedMinutes !== a.loggedMinutes) return b.loggedMinutes - a.loggedMinutes;
  if (b.estimatedMinutes !== a.estimatedMinutes) return b.estimatedMinutes - a.estimatedMinutes;
  return a.project.title.localeCompare(b.project.title);
}

export interface TaskEstimateTotals {
  /** Summed estimates of the live (non-obsolete) tasks under the node, done ones included. */
  readonly estimatedMinutes: number;
  /** …of those still open. */
  readonly openEstimatedMinutes: number;
  readonly taskCount: number;
  readonly unestimatedTaskCount: number;
}

/** What the tasks under a node (a project) are estimated at, done ones included, obsolete ones not. */
export function taskEstimateTotals(tree: TreeIndex, nodeId: string): TaskEstimateTotals {
  let estimatedMinutes = 0;
  let openEstimatedMinutes = 0;
  let taskCount = 0;
  let unestimatedTaskCount = 0;
  for (const node of descendantsOf(tree, nodeId)) {
    if (node.node_type !== 'task') continue;
    if (node.completion_disposition === 'obsolete') continue;
    taskCount += 1;
    if (node.estimate_minutes !== null && node.estimate_minutes > 0) {
      estimatedMinutes += node.estimate_minutes;
      if (node.completed_at === null) openEstimatedMinutes += node.estimate_minutes;
    } else {
      unestimatedTaskCount += 1;
    }
  }
  return { estimatedMinutes, openEstimatedMinutes, taskCount, unestimatedTaskCount };
}

/** Measure one project's logged and estimated minutes from the tree and project-logged map. */
export function projectHoursRow(
  tree: TreeIndex,
  project: Node,
  loggedByProject: ReadonlyMap<string, number>,
): ProjectHoursRow {
  const rawLogged = loggedByProject.get(project.id) ?? 0;
  const loggedMinutes = Number.isFinite(rawLogged) && rawLogged > 0 ? rawLogged : 0;

  const tasks = taskEstimateTotals(tree, project.id);
  const budgetMinutes = project.estimate_minutes !== null && project.estimate_minutes > 0 ? project.estimate_minutes : 0;
  // the budget counts as the project's estimate unless its tasks already add up to more
  const estimatedMinutes = Math.max(tasks.estimatedMinutes, budgetMinutes);
  const vision = ancestorsOf(tree, project.id).find((a) => a.node_type === 'vision') ?? null;

  return {
    project,
    vision,
    loggedMinutes,
    estimatedMinutes,
    taskEstimateMinutes: tasks.estimatedMinutes,
    budgetMinutes,
    openEstimatedMinutes: tasks.openEstimatedMinutes,
    taskCount: tasks.taskCount,
    unestimatedTaskCount: tasks.unestimatedTaskCount,
    ratio: estimatedMinutes > 0 ? loggedMinutes / estimatedMinutes : null,
  };
}

/**
 * Cumulative logged and estimated hours rolled up by vision and by project.
 * Every root vision is included (even with 0 logged hours) in the user's own
 * sidebar/Vision order so the summary strip always accounts for every vision.
 */
export function buildHoursAnalytics(
  tree: TreeIndex,
  loggedByProject: ReadonlyMap<string, number>,
): HoursAnalytics {
  const rootVisions = childrenOf(tree, null).filter((n) => n.node_type === 'vision');
  const projects = [...tree.byId.values()]
    .filter((n) => n.node_type === 'project')
    .map((p) => projectHoursRow(tree, p, loggedByProject))
    .sort(compareProjectHours);

  const byVision = new Map<string | null, ProjectHoursRow[]>();
  for (const v of rootVisions) byVision.set(v.id, []);
  for (const row of projects) {
    const key = row.vision?.id ?? null;
    const list = byVision.get(key);
    if (list) list.push(row);
    else byVision.set(key, [row]);
  }

  let totalLoggedMinutes = 0;
  let totalEstimatedMinutes = 0;
  for (const p of projects) {
    totalLoggedMinutes += p.loggedMinutes;
    totalEstimatedMinutes += p.estimatedMinutes;
  }

  const makeVisionSummary = (vision: Node | null, list: ProjectHoursRow[]): VisionHoursSummary => {
    let loggedMinutes = 0;
    let estimatedMinutes = 0;
    let activeProjectCount = 0;
    for (const p of list) {
      loggedMinutes += p.loggedMinutes;
      estimatedMinutes += p.estimatedMinutes;
      if (p.loggedMinutes > 0) activeProjectCount += 1;
    }
    return {
      vision,
      loggedMinutes,
      estimatedMinutes,
      sharePercent: totalLoggedMinutes > 0 ? (loggedMinutes / totalLoggedMinutes) * 100 : 0,
      projects: list,
      activeProjectCount,
    };
  };

  const visions: VisionHoursSummary[] = rootVisions.map((v) => makeVisionSummary(v, byVision.get(v.id) ?? []));
  // Any vision present in tree.byId that wasn't a direct child of null (defensive)
  for (const [key, list] of byVision) {
    if (key === null || rootVisions.some((v) => v.id === key)) continue;
    const v = list[0]?.vision ?? null;
    if (v) visions.push(makeVisionSummary(v, list));
  }
  const orphans = byVision.get(null);
  if (orphans && orphans.some((p) => p.loggedMinutes > 0 || p.estimatedMinutes > 0)) {
    visions.push(makeVisionSummary(null, orphans));
  }

  return {
    visions,
    projects,
    totalLoggedMinutes,
    totalEstimatedMinutes,
  };
}

/** Projects to draw in the bar chart for a vision filter and overlay mode. */
export function chartProjectsFor(
  analytics: HoursAnalytics,
  opts: { visionFilter: VisionFilter; includeEstimatedOnly: boolean },
): readonly ProjectHoursRow[] {
  return analytics.projects.filter((p) => {
    if (opts.visionFilter === 'none') {
      if (p.vision !== null) return false;
    } else if (opts.visionFilter !== 'all') {
      if (p.vision?.id !== opts.visionFilter) return false;
    }
    return opts.includeEstimatedOnly ? p.loggedMinutes > 0 || p.estimatedMinutes > 0 : p.loggedMinutes > 0;
  });
}

const SMALL_STEPS_MIN = [15, 30, 60, 120, 180, 240, 300, 600, 900, 1200, 1500, 1800, 3000];

/** Pick clean, evenly spaced Y-axis ticks (in minutes) covering `maxMinutes`. */
export function niceHourScale(maxMinutes: number, targetTicks = 4): HourScale {
  const safeMax = Number.isFinite(maxMinutes) && maxMinutes > 0 ? maxMinutes : 60;
  const rawStep = safeMax / Math.max(2, targetTicks);

  let step = SMALL_STEPS_MIN.find((s) => s >= rawStep);
  if (step === undefined) {
    // Scale in clean 1 / 2 / 5 × 10^k hours for large cumulative totals
    const rawHours = rawStep / 60;
    const mag = 10 ** Math.floor(Math.log10(rawHours));
    const norm = rawHours / mag;
    const niceHours = norm <= 1 ? mag : norm <= 2 ? 2 * mag : norm <= 5 ? 5 * mag : 10 * mag;
    step = Math.round(niceHours * 60);
  }

  const steps = Math.max(2, Math.ceil(safeMax / step));
  const ceilingMinutes = steps * step;
  const ticks: number[] = [];
  for (let i = 0; i <= steps; i += 1) ticks.push(i * step);
  return { ceilingMinutes, ticks };
}

/** Y-axis tick label: `0h` (or `0m` on sub-hour scales), `30m`, `1h`, `2h`, `10h`. */
export function formatAxisMinutes(minutes: number, ceilingMinutes: number): string {
  if (minutes <= 0) return ceilingMinutes >= 60 ? '0h' : '0m';
  return formatDayLogDuration(minutes);
}

/** Compact label placed above a project bar (rounds large 100h+ totals to whole hours). */
export function shortBarLabel(minutes: number): string {
  const rounded = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 0;
  if (rounded >= 6000) return `${Math.round(rounded / 60)}h`;
  return formatDayLogDuration(rounded);
}

/** Human summary of logged vs estimated hours for a project tooltip. */
export function estimateVarianceText(loggedMinutes: number, estimatedMinutes: number): string | null {
  if (!(estimatedMinutes > 0)) return null;
  const logged = Math.round(loggedMinutes);
  const est = Math.round(estimatedMinutes);
  const pct = Math.round((loggedMinutes / estimatedMinutes) * 100);
  if (logged > est) {
    return `${formatDayLogDuration(logged - est)} over estimate (${pct}%)`;
  }
  if (logged === est && logged > 0) return '100% of estimate';
  return `${pct}% of estimate`;
}
