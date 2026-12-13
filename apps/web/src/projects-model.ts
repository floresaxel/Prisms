/**
 * Plan › Projects, without a DOM: every project rolled up as a first-class
 * entity (never a task list), powering the Gallery, 2D Pentagon Landscape,
 * Horizon Timeline, and Project Inspector.
 *
 * Completion counts come straight from `vision-shape` (`buildShape` /
 * `donePercent` / `donePercentLabel`), so every % done agrees with Vision,
 * Roadmap, and Dashboard. Extra project identity (done-when, rough size,
 * outcome delivered, status note, tags, key links) rides inside
 * `node.attributes`, preserving compatibility with Plan › Roadmap › Flow.
 */
import {
  ancestorsOf,
  childrenOf,
  isProjectComplete,
  projectPhase,
  type Edge,
  type FactContext,
  type Instant,
  type Node,
  type ProjectPhase,
  type TreeIndex,
} from '@prisms/core';
import {
  durationEndDate,
  readBudgetStrict,
  readDurationEstimate,
  readTaskDefaults,
  visionColorOf,
  visionHex,
  type DurationEstimate,
  type TaskDefaults,
  type VisionColor,
} from '@prisms/ui';

import {
  readExtras,
  readOutcomes,
  withExtras,
  type FlowOutcome,
  type ProjectExtras,
  type ProjectSize,
} from './roadmap-flow';
import { taskEstimateTotals } from './analytics-hours';
import { buildShape, donePercent, donePercentLabel, shortMinutes, type ShapeNode } from './vision-shape';

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// --- project attributes (compatible with Roadmap Flow) -----------------------

export interface ProjectLink {
  readonly id: string;
  readonly label: string;
  readonly url: string;
}

export interface ProjectDetails extends ProjectExtras {
  /** Short live pulse / current focus note ("API locked, building v1"). */
  readonly statusNote: string;
  /** Short normalized tags for visual categorization & filtering. */
  readonly tags: readonly string[];
  /** Key external links (Figma, repo, spec, live URL). */
  readonly links: readonly ProjectLink[];
}

type Attrs = Readonly<Record<string, unknown>>;
const MAX_NOTE = 240;
const MAX_TAGS = 12;
const MAX_TAG_LEN = 32;
const MAX_LINKS = 12;
const MAX_LINK_LABEL = 64;
const MAX_LINK_URL = 500;

/** Normalize a list of project tags: trimmed, lowercase, deduplicated, bounded. */
export function normalizeProjectTags(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = item.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, MAX_TAG_LEN);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Validate & normalize an external URL (http/https only; returns null if unsafe/empty). */
export function sanitizeProjectUrl(raw: string): string | null {
  const trimmed = raw.trim().slice(0, MAX_LINK_URL);
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : trimmed.includes('.') && !trimmed.includes(' ') && !trimmed.includes(':') ? `https://${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function readProjectDetails(attributes: unknown): ProjectDetails {
  const base = readExtras(attributes);
  const a = attributes && typeof attributes === 'object' ? (attributes as Attrs) : {};
  const statusNote = typeof a['status_note'] === 'string' ? a['status_note'].slice(0, MAX_NOTE) : '';
  const rawTags = Array.isArray(a['tags']) ? a['tags'].filter((t): t is string => typeof t === 'string') : [];
  const tags = normalizeProjectTags(rawTags);
  const rawLinks = Array.isArray(a['links']) ? a['links'] : [];
  const links: ProjectLink[] = [];
  const seenLinkIds = new Set<string>();
  for (let i = 0; i < rawLinks.length && links.length < MAX_LINKS; i++) {
    const item = rawLinks[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Attrs;
    const url = typeof rec['url'] === 'string' ? sanitizeProjectUrl(rec['url']) : null;
    if (!url) continue;
    const rawId = typeof rec['id'] === 'string' && rec['id'].trim() ? rec['id'].trim().slice(0, 64) : `lnk-${i}`;
    const id = seenLinkIds.has(rawId) ? `${rawId}-${i}` : rawId;
    seenLinkIds.add(id);
    const labelRaw = typeof rec['label'] === 'string' ? rec['label'].trim().slice(0, MAX_LINK_LABEL) : '';
    const fallbackLabel = (() => {
      try {
        return new URL(url).hostname.replace(/^www\./, '');
      } catch {
        return 'Link';
      }
    })();
    links.push({ id, label: labelRaw || fallbackLabel, url });
  }
  return { ...base, statusNote, tags, links };
}

/** Patch project details onto `attributes` while preserving every other key. */
export function withProjectDetails(attributes: Attrs, patch: Partial<ProjectDetails>): Record<string, unknown> {
  const next = withExtras(attributes, patch);
  if ('statusNote' in patch) {
    const v = (patch.statusNote ?? '').trim().slice(0, MAX_NOTE);
    if (v) next['status_note'] = v;
    else delete next['status_note'];
  }
  if ('tags' in patch) {
    const tags = normalizeProjectTags(patch.tags ?? []);
    if (tags.length > 0) next['tags'] = tags;
    else delete next['tags'];
  }
  if ('links' in patch) {
    const links: { id: string; label: string; url: string }[] = [];
    for (const l of (patch.links ?? []).slice(0, MAX_LINKS)) {
      const url = sanitizeProjectUrl(l.url);
      if (!url) continue;
      links.push({
        id: l.id.slice(0, 64),
        label: l.label.trim().slice(0, MAX_LINK_LABEL) || new URL(url).hostname.replace(/^www\./, ''),
        url,
      });
    }
    if (links.length > 0) next['links'] = links;
    else delete next['links'];
  }
  return next;
}

// --- portfolio rollup --------------------------------------------------------

/** High-level standing of a project: drives cards, filters, badges, and colours. */
export type ProjectStanding = 'active' | 'blocked' | 'ready' | 'empty' | 'done';

export type ScheduleHealth = 'done' | 'overdue' | 'due_soon' | 'behind' | 'on_track' | 'undated';

export interface ProjectMilestone {
  readonly id: string;
  readonly node: Node;
  readonly title: string;
  readonly dueDate: string | null;
  readonly tasks: number;
  readonly openTasks: number;
  readonly doneTasks: number;
  readonly pct: number;
  readonly done: boolean;
}

export interface ProjectSpan {
  readonly start: string | null;
  readonly end: string | null;
  /** True when dates were inferred from milestones/tasks instead of set on the project itself. */
  readonly inferred: boolean;
}

export interface ProjectOverview {
  readonly id: string;
  readonly node: Node;
  readonly roadmap: Node | null;
  readonly vision: Node | null;
  readonly visionColor: VisionColor;
  readonly visionHex: string;
  readonly outcome: FlowOutcome | null;
  readonly details: ProjectDetails;
  readonly standing: ProjectStanding;
  readonly phase: ProjectPhase;
  readonly pct: number;
  readonly exactPct: number;
  readonly tasks: number;
  readonly doneTasks: number;
  readonly openTasks: number;
  readonly openMinutes: number;
  readonly openUnestimated: number;
  readonly loggedMinutes: number;
  readonly budgetMinutes: number | null;
  /** Summed estimates of the project's live tasks, done ones included (obsolete ones not). */
  readonly taskEstimateMinutes: number;
  /** The hours budget is strict: a ceiling the task estimates should stay under. */
  readonly budgetStrict: boolean;
  /** How far the task estimates run past a strict budget; 0 when within it, or the budget is not strict. */
  readonly overBudgetMinutes: number;
  /** How long it is expected to take on the calendar ("6 weeks"); null = not estimated. */
  readonly durationEstimate: DurationEstimate | null;
  /** What a new task in this project starts with; blank fields are set per task. */
  readonly taskDefaults: TaskDefaults;
  readonly milestones: readonly ProjectMilestone[];
  readonly waitsOn: readonly string[];
  readonly blockedBy: readonly string[];
  readonly unblocks: readonly string[];
  readonly directInEdges: readonly Edge[];
  readonly directOutEdges: readonly Edge[];
  readonly priorityScore: number | null;
  readonly isRunning: boolean;
  readonly span: ProjectSpan;
  readonly scheduleHealth: ScheduleHealth;
}

export interface ProjectLinkSummary {
  readonly from: string;
  readonly to: string;
  readonly kind: 'FS' | 'SS';
  readonly edge: Edge | null;
  readonly inner: boolean;
  readonly blocking: boolean;
}

export interface ProjectsPortfolio {
  readonly projects: readonly ProjectOverview[];
  readonly byId: ReadonlyMap<string, ProjectOverview>;
  readonly visions: readonly Node[];
  readonly roadmaps: readonly Node[];
  readonly links: readonly ProjectLinkSummary[];
  readonly allTags: readonly string[];
  readonly totals: {
    readonly total: number;
    readonly active: number;
    readonly blocked: number;
    readonly ready: number;
    readonly empty: number;
    readonly done: number;
    readonly loggedMinutes: number;
    readonly openMinutes: number;
    readonly pct: number;
  };
}

const MS_PER_DAY = 86_400_000;

/**
 * Minutes the tasks' estimates run past the hours budget — only when the budget
 * is strict and set; 0 otherwise (a loose budget is a guide, never a warning).
 */
export function estimateOverBudget(budgetMinutes: number | null, taskEstimateMinutes: number, strict: boolean): number {
  if (!strict || budgetMinutes === null || budgetMinutes <= 0) return 0;
  return Math.max(0, Math.round(taskEstimateMinutes) - budgetMinutes);
}

/** The task estimates as a share of the hours budget (rounded %); null without a budget. */
export function estimateBudgetPercent(budgetMinutes: number | null, taskEstimateMinutes: number): number | null {
  if (budgetMinutes === null || budgetMinutes <= 0) return null;
  return Math.round((taskEstimateMinutes / budgetMinutes) * 100);
}

export function parseIsoDateMs(iso: string | null | undefined): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

export function daysBetweenIso(fromIso: string, toIso: string): number | null {
  const a = parseIsoDateMs(fromIso);
  const b = parseIsoDateMs(toIso);
  if (a === null || b === null) return null;
  return Math.round((b - a) / MS_PER_DAY);
}

function inferSpan(project: Node, shape: ShapeNode, duration: DurationEstimate | null): ProjectSpan {
  // a start date and an estimated duration, but no target date: it is expected to end start + duration
  if (project.start_date && !project.due_date && duration) {
    const end = durationEndDate(project.start_date, duration);
    if (end) return { start: project.start_date, end, inferred: true };
  }
  if (project.start_date || project.due_date) {
    return { start: project.start_date, end: project.due_date, inferred: false };
  }
  let minDate: string | null = null;
  let maxDate: string | null = null;
  const visit = (s: ShapeNode) => {
    for (const c of s.children) {
      for (const d of [c.node.start_date, c.node.due_date]) {
        if (!d) continue;
        if (minDate === null || d < minDate) minDate = d;
        if (maxDate === null || d > maxDate) maxDate = d;
      }
      visit(c);
    }
  };
  visit(shape);
  if (minDate || maxDate) return { start: minDate, end: maxDate, inferred: true };
  return { start: null, end: null, inferred: false };
}

function computeScheduleHealth(
  done: boolean,
  span: ProjectSpan,
  pct: number,
  todayDate: string,
): ScheduleHealth {
  if (done) return 'done';
  if (!span.end && !span.start) return 'undated';
  if (span.end) {
    const daysLeft = daysBetweenIso(todayDate, span.end);
    if (daysLeft !== null && daysLeft < 0) return 'overdue';
    if (span.start) {
      const totalDays = daysBetweenIso(span.start, span.end);
      const elapsed = daysBetweenIso(span.start, todayDate);
      if (totalDays !== null && totalDays > 0 && elapsed !== null && elapsed > 0) {
        const expectedPct = Math.min(100, (elapsed / totalDays) * 100);
        if (expectedPct - pct >= 22) return 'behind';
      }
    }
    if (daysLeft !== null && daysLeft <= 7) return 'due_soon';
  }
  return 'on_track';
}

export function buildProjectsPortfolio(input: {
  tree: TreeIndex;
  edges: readonly Edge[];
  loggedMinutes?: ReadonlyMap<string, number>;
  runningTaskIds?: ReadonlySet<string>;
  priorityScores?: ReadonlyMap<string, number>;
  todayDate: string;
  factContext?: FactContext;
  now?: Instant;
}): ProjectsPortfolio {
  const { tree, edges, loggedMinutes, runningTaskIds, priorityScores, todayDate, factContext, now } = input;

  const visions = [...tree.byId.values()]
    .filter((n) => n.node_type === 'vision')
    .sort((a, b) => cmp(a.sort_order, b.sort_order) || cmp(a.id, b.id));
  const roadmaps = [...tree.byId.values()]
    .filter((n) => n.node_type === 'roadmap')
    .sort((a, b) => cmp(a.sort_order, b.sort_order) || cmp(a.id, b.id));

  const visionRank = new Map(visions.map((v, i) => [v.id, i]));
  const roadmapRank = new Map(roadmaps.map((r, i) => [r.id, i]));

  const rawProjects = [...tree.byId.values()].filter((n) => n.node_type === 'project');
  const projectIds = new Set(rawProjects.map((p) => p.id));

  // Map every descendant back to its owning project for dependency rollup & running-timer detection.
  const projectOf = (id: string): string | null => {
    for (let n = tree.byId.get(id); n; n = n.parent_id ? tree.byId.get(n.parent_id) : undefined) {
      if (projectIds.has(n.id)) return n.id;
      if (n.node_type === 'roadmap' || n.node_type === 'vision') return null;
    }
    return null;
  };

  const runningProjects = new Set<string>();
  if (runningTaskIds) {
    for (const taskId of runningTaskIds) {
      const pid = projectOf(taskId);
      if (pid) runningProjects.add(pid);
    }
  }

  // Outcomes map per roadmap
  const outcomesByRoadmap = new Map<string, Map<string, FlowOutcome>>();
  for (const r of roadmaps) {
    outcomesByRoadmap.set(r.id, new Map(readOutcomes(r.attributes).map((o) => [o.id, o])));
  }

  // Build ShapeNode for every project once
  const shapeById = new Map<string, ShapeNode>();
  const finished = new Map<string, boolean>();
  const started = new Map<string, boolean>();
  for (const p of rawProjects) {
    const shape = buildShape(tree, p.id)!;
    shapeById.set(p.id, shape);
    // Never completed by hand: done once every task is, unless reopened since.
    const isDone = isProjectComplete(tree, p.id);
    const logged = loggedMinutes?.get(p.id) ?? 0;
    const hasActivity = isDone || shape.tasks - shape.openTasks > 0 || logged > 0 || runningProjects.has(p.id);
    finished.set(p.id, isDone);
    started.set(p.id, hasActivity);
  }

  // Roll up project-to-project dependency edges (same semantics as roadmap-model, across all projects)
  const waits = new Map<string, Set<string>>();
  const unblocks = new Map<string, Set<string>>();
  const directIn = new Map<string, Edge[]>();
  const directOut = new Map<string, Edge[]>();
  const pairs = new Map<string, { edge: Edge | null; allSS: boolean; inner: boolean }>();

  for (const e of edges) {
    const from = projectOf(e.predecessor_id);
    const to = projectOf(e.successor_id);
    if (!from || !to || from === to) continue;
    (waits.get(to) ?? waits.set(to, new Set()).get(to)!).add(from);
    (unblocks.get(from) ?? unblocks.set(from, new Set()).get(from)!).add(to);
    const direct = e.predecessor_id === from && e.successor_id === to;
    if (direct) {
      (directIn.get(to) ?? directIn.set(to, []).get(to)!).push(e);
      (directOut.get(from) ?? directOut.set(from, []).get(from)!).push(e);
    }
    const key = `${from}>${to}`;
    const pair = pairs.get(key) ?? { edge: null, allSS: true, inner: false };
    if (direct) pair.edge = e;
    else pair.inner = true;
    if (!direct || e.edge_type !== 'SS') pair.allSS = false;
    pairs.set(key, pair);
  }

  const kindOf = (from: string, to: string): 'FS' | 'SS' => (pairs.get(`${from}>${to}`)?.allSS ? 'SS' : 'FS');

  // Sort projects in natural plan order: vision → roadmap → project sort_order
  const sortedRaw = [...rawProjects].sort((a, b) => {
    const va = ancestorsOf(tree, a.id).find((x) => x.node_type === 'vision')?.id;
    const vb = ancestorsOf(tree, b.id).find((x) => x.node_type === 'vision')?.id;
    const vra = va ? (visionRank.get(va) ?? 999) : 999;
    const vrb = vb ? (visionRank.get(vb) ?? 999) : 999;
    if (vra !== vrb) return vra - vrb;
    const rra = a.parent_id ? (roadmapRank.get(a.parent_id) ?? 999) : 999;
    const rrb = b.parent_id ? (roadmapRank.get(b.parent_id) ?? 999) : 999;
    if (rra !== rrb) return rra - rrb;
    return cmp(a.sort_order, b.sort_order) || cmp(a.id, b.id);
  });

  const orderIndex = new Map(sortedRaw.map((p, i) => [p.id, i]));
  const inOrder = (ids: Set<string> | undefined) => [...(ids ?? [])].sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));

  const tagCounts = new Map<string, number>();
  let totalDoneWeight = 0;
  let totalWeight = 0;
  let totalLogged = 0;
  let totalOpenMin = 0;

  const projects: ProjectOverview[] = sortedRaw.map((node) => {
    const shape = shapeById.get(node.id)!;
    const roadmap = node.parent_id ? (tree.byId.get(node.parent_id) ?? null) : null;
    const vision = ancestorsOf(tree, node.id).find((a) => a.node_type === 'vision') ?? null;
    const vColor = visionColorOf(vision);
    const vHex = visionHex(vColor);
    const details = readProjectDetails(node.attributes);
    const outcome = roadmap && details.outcomeId ? (outcomesByRoadmap.get(roadmap.id)?.get(details.outcomeId) ?? null) : null;

    for (const tag of details.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);

    const waitsOn = inOrder(waits.get(node.id));
    const blockedBy = waitsOn.filter((p) => (kindOf(p, node.id) === 'SS' ? !started.get(p) : !finished.get(p)));
    const unblocksList = inOrder(unblocks.get(node.id));

    const isDone = finished.get(node.id) ?? false;
    const logged = loggedMinutes?.get(node.id) ?? 0;
    const isRunning = runningProjects.has(node.id);
    const phase: ProjectPhase =
      factContext && now !== undefined
        ? projectPhase(node.id, factContext, now)
        : isDone
          ? 'completed'
          : shape.tasks > shape.openTasks || isRunning
            ? 'executing'
            : 'idle';

    const standing: ProjectStanding = isDone
      ? 'done'
      : blockedBy.length > 0
        ? 'blocked'
        : shape.tasks - shape.openTasks > 0 || logged > 0 || isRunning || phase === 'executing'
          ? 'active'
          : shape.tasks > 0 || phase === 'planned'
            ? 'ready'
            : 'empty';

    const pct = isDone ? 100 : donePercentLabel(shape);
    const exactPct = isDone ? 100 : donePercent(shape);
    const durationEstimate = readDurationEstimate(node.attributes);
    const span = inferSpan(node, shape, durationEstimate);
    const scheduleHealth = computeScheduleHealth(isDone, span, pct, todayDate);
    const taskEstimateMinutes = taskEstimateTotals(tree, node.id).estimatedMinutes;
    const budgetStrict = readBudgetStrict(node.attributes);

    // Direct milestone children (structural checkpoints, not tasks)
    const milestones: ProjectMilestone[] = childrenOf(tree, node.id)
      .filter((c) => c.node_type === 'milestone')
      .map((mNode) => {
        const mShape = shape.children.find((s) => s.node.id === mNode.id) ?? buildShape(tree, mNode.id)!;
        const mDone = mNode.completed_at !== null || (mShape.tasks > 0 && mShape.openTasks === 0);
        return {
          id: mNode.id,
          node: mNode,
          title: mNode.title,
          dueDate: mNode.due_date,
          tasks: mShape.tasks,
          openTasks: mShape.openTasks,
          doneTasks: mShape.tasks - mShape.openTasks,
          pct: mDone ? 100 : donePercentLabel(mShape),
          done: mDone,
        };
      });

    totalDoneWeight += shape.doneWeight;
    totalWeight += shape.totalWeight;
    totalLogged += logged;
    if (!isDone) totalOpenMin += shape.openMinutes;

    return {
      id: node.id,
      node,
      roadmap,
      vision,
      visionColor: vColor,
      visionHex: vHex,
      outcome,
      details,
      standing,
      phase,
      pct,
      exactPct,
      tasks: shape.tasks,
      doneTasks: shape.tasks - shape.openTasks,
      openTasks: shape.openTasks,
      openMinutes: shape.openMinutes,
      openUnestimated: shape.openUnestimated,
      loggedMinutes: logged,
      budgetMinutes: node.estimate_minutes,
      taskEstimateMinutes,
      budgetStrict,
      overBudgetMinutes: estimateOverBudget(node.estimate_minutes, taskEstimateMinutes, budgetStrict),
      durationEstimate,
      taskDefaults: readTaskDefaults(node.attributes),
      milestones,
      waitsOn,
      blockedBy,
      unblocks: unblocksList,
      directInEdges: directIn.get(node.id) ?? [],
      directOutEdges: directOut.get(node.id) ?? [],
      priorityScore: priorityScores?.get(node.id) ?? null,
      isRunning,
      span,
      scheduleHealth,
    };
  });

  const byId = new Map(projects.map((p) => [p.id, p]));
  const links: ProjectLinkSummary[] = projects.flatMap((p) =>
    p.waitsOn.map((from) => {
      const pair = pairs.get(`${from}>${p.id}`)!;
      const kind = kindOf(from, p.id);
      const blocking = p.blockedBy.includes(from);
      return { from, to: p.id, kind, edge: pair.edge, inner: pair.inner, blocking };
    }),
  );

  const allTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))
    .map(([t]) => t);

  const openCount = projects.reduce((acc, p) => acc + (p.standing === 'done' ? 0 : p.openTasks), 0);
  const rawPct = totalWeight > 0 ? Math.round((totalDoneWeight / totalWeight) * 100) : 0;

  return {
    projects,
    byId,
    visions,
    roadmaps,
    links,
    allTags,
    totals: {
      total: projects.length,
      active: projects.filter((p) => p.standing === 'active').length,
      blocked: projects.filter((p) => p.standing === 'blocked').length,
      ready: projects.filter((p) => p.standing === 'ready').length,
      empty: projects.filter((p) => p.standing === 'empty').length,
      done: projects.filter((p) => p.standing === 'done').length,
      loggedMinutes: totalLogged,
      openMinutes: totalOpenMin,
      pct: openCount > 0 ? Math.min(99, rawPct) : rawPct,
    },
  };
}

// --- filtering & grouping ----------------------------------------------------

export interface ProjectFilter {
  readonly visionId?: string | null;
  readonly standing?: ProjectStanding | 'all' | 'open';
  readonly tag?: string | null;
  readonly query?: string;
}

export function filterProjects(projects: readonly ProjectOverview[], filter: ProjectFilter): ProjectOverview[] {
  const q = (filter.query ?? '').trim().toLowerCase();
  return projects.filter((p) => {
    if (filter.visionId && p.vision?.id !== filter.visionId) return false;
    if (filter.standing && filter.standing !== 'all') {
      if (filter.standing === 'open') {
        if (p.standing === 'done') return false;
      } else if (p.standing !== filter.standing) {
        return false;
      }
    }
    if (filter.tag && !p.details.tags.includes(filter.tag)) return false;
    if (q) {
      const hay = [
        p.node.title,
        p.node.description,
        p.details.doneWhen,
        p.details.statusNote,
        p.roadmap?.title ?? '',
        p.vision?.title ?? '',
        p.outcome?.name ?? '',
        ...p.details.tags,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export interface ProjectGroup {
  readonly key: string;
  readonly label: string;
  readonly color?: string;
  readonly vision?: Node | null;
  readonly subtitle?: string;
  readonly projects: readonly ProjectOverview[];
}

// The words Roadmap and My Day already use for a project's state.
const STANDING_META: Record<ProjectStanding, { label: string; subtitle: string; order: number }> = {
  active: { label: 'In progress', subtitle: 'Work has started or time is logged', order: 0 },
  blocked: { label: 'Blocked', subtitle: 'Waiting for another project to finish', order: 1 },
  ready: { label: 'Ready to start', subtitle: 'Nothing has to come first', order: 2 },
  empty: { label: 'No tasks yet', subtitle: 'Defined, not broken down yet', order: 3 },
  done: { label: 'Finished', subtitle: 'Completed projects', order: 4 },
};

export const STANDING_LABEL: Record<ProjectStanding, string> = {
  active: 'In progress',
  blocked: 'Blocked',
  ready: 'Ready to start',
  empty: 'No tasks yet',
  done: 'Finished',
};

export function groupProjectsByVision(
  projects: readonly ProjectOverview[],
  visions: readonly Node[],
): ProjectGroup[] {
  const byVision = new Map<string, ProjectOverview[]>();
  for (const p of projects) {
    const key = p.vision?.id ?? '__none';
    (byVision.get(key) ?? byVision.set(key, []).get(key)!).push(p);
  }
  const groups: ProjectGroup[] = [];
  for (const v of visions) {
    const items = byVision.get(v.id);
    if (!items || items.length === 0) continue;
    groups.push({
      key: v.id,
      label: v.title,
      color: visionHex(visionColorOf(v)),
      vision: v,
      subtitle: `${items.length} project${items.length === 1 ? '' : 's'}`,
      projects: items,
    });
  }
  const orphan = byVision.get('__none');
  if (orphan && orphan.length > 0) {
    groups.push({
      key: '__none',
      label: 'No vision',
      vision: null,
      subtitle: `${orphan.length} project${orphan.length === 1 ? '' : 's'}`,
      projects: orphan,
    });
  }
  return groups;
}

export function groupProjectsByStanding(projects: readonly ProjectOverview[]): ProjectGroup[] {
  const order: ProjectStanding[] = ['active', 'blocked', 'ready', 'empty', 'done'];
  const groups: ProjectGroup[] = [];
  for (const s of order) {
    const items = projects.filter((p) => p.standing === s);
    if (items.length === 0) continue;
    groups.push({
      key: s,
      label: STANDING_META[s].label,
      subtitle: STANDING_META[s].subtitle,
      projects: items,
    });
  }
  return groups;
}

// --- 2D Pentagon Landscape layout -------------------------------------------

export type LandscapeYAxis = 'effort' | 'logged' | 'leverage';

export const LANDSCAPE_AXES: readonly {
  value: LandscapeYAxis;
  label: string;
  yTitle: string;
  quadrants: { tl: string; tr: string; bl: string; br: string };
}[] = [
  {
    value: 'effort',
    label: 'Remaining effort',
    yTitle: 'Estimated effort left',
    quadrants: { tl: 'Heavy lift', tr: 'Final push', bl: 'Starting out', br: 'Nearly home' },
  },
  {
    value: 'logged',
    label: 'Time invested',
    yTitle: 'Hours logged',
    quadrants: { tl: 'Deep exploration', tr: 'High investment', bl: 'Fresh start', br: 'Light & swift' },
  },
  {
    value: 'leverage',
    label: 'Leverage & priority',
    yTitle: 'Impact & unlocks',
    quadrants: { tl: 'High-leverage start', tr: 'Keystone finish', bl: 'Supporting work', br: 'Quick close-out' },
  },
];

export interface LandscapePoint {
  readonly project: ProjectOverview;
  /** 0..100 normalized plot X (0 = 0%, 100 = 100% complete). */
  readonly x: number;
  /** 0..100 normalized plot Y (0 = bottom, 100 = top). */
  readonly y: number;
  /** Outer pentagon radius in SVG px (scales with project size / scope). */
  readonly radius: number;
  readonly rawY: number;
  readonly yFormatted: string;
}

export interface LandscapeLayout {
  readonly axis: (typeof LANDSCAPE_AXES)[number];
  readonly points: readonly LandscapePoint[];
  readonly maxY: number;
  readonly yTicks: readonly { value: number; pct: number; label: string }[];
}

function sizeRadius(p: ProjectOverview): number {
  if (p.details.size === 'L') return 26;
  if (p.details.size === 'M') return 21;
  if (p.details.size === 'S') return 16;
  const scopeMin = Math.max(p.budgetMinutes ?? 0, p.openMinutes + p.loggedMinutes);
  if (scopeMin >= 600) return 25;
  if (scopeMin >= 180) return 20;
  return 17;
}

function rawYFor(p: ProjectOverview, axis: LandscapeYAxis): number {
  switch (axis) {
    case 'effort':
      return p.standing === 'done' ? 0 : p.openMinutes > 0 ? p.openMinutes : (p.budgetMinutes ?? 0);
    case 'logged':
      return Math.round(p.loggedMinutes);
    case 'leverage': {
      const scorePart = p.priorityScore ?? 0;
      const unlockPart = p.unblocks.length * 2.5;
      return Math.round((scorePart + unlockPart) * 10) / 10;
    }
  }
}

function formatYVal(v: number, axis: LandscapeYAxis): string {
  if (axis === 'leverage') return v <= 0 ? '0' : v.toFixed(1).replace(/\.0$/, '');
  return v <= 0 ? '0m' : shortMinutes(v);
}

/**
 * Places every project on a 0..100 × 0..100 field with deterministic overlap
 * nudging so coincident projects (e.g., two 0%-done projects with no estimate)
 * spread neatly apart instead of hiding under each other.
 */
export function buildLandscapeLayout(projects: readonly ProjectOverview[], yAxis: LandscapeYAxis): LandscapeLayout {
  const axis = LANDSCAPE_AXES.find((a) => a.value === yAxis) ?? LANDSCAPE_AXES[0]!;
  const rawValues = projects.map((p) => rawYFor(p, yAxis));
  const rawMax = rawValues.reduce((m, v) => Math.max(m, v), 0);
  const maxY = yAxis === 'leverage' ? Math.max(5, Math.ceil(rawMax / 5) * 5) : Math.max(60, Math.ceil(rawMax / 60) * 60);

  const placed = projects.map((project, i) => {
    const rawY = rawValues[i]!;
    return {
      project,
      x: Math.min(100, Math.max(0, project.pct)),
      y: Math.min(100, Math.max(0, (rawY / maxY) * 100)),
      radius: sizeRadius(project),
      rawY,
      yFormatted: formatYVal(rawY, yAxis),
    };
  });

  // Gentle deterministic relaxation so overlapping pentagons separate while staying near true values.
  const pts = placed.map((p) => ({ ...p }));
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i]!;
        const b = pts[j]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minSep = 7.5;
        if (dist < minSep) {
          const angle = dist > 0.01 ? Math.atan2(dy, dx) : ((i * 1.7 + j * 2.3) % (Math.PI * 2));
          const push = (minSep - dist) * 0.52;
          const ox = Math.cos(angle) * push;
          const oy = Math.sin(angle) * push;
          a.x = Math.min(99, Math.max(1, a.x - ox));
          a.y = Math.min(98, Math.max(2, a.y - oy));
          b.x = Math.min(99, Math.max(1, b.x + ox));
          b.y = Math.min(98, Math.max(2, b.y + oy));
        }
      }
    }
  }

  const tickSteps = [0, 0.25, 0.5, 0.75, 1];
  const yTicks = tickSteps.map((f) => {
    const val = Math.round(maxY * f);
    return { value: val, pct: f * 100, label: formatYVal(val, yAxis) };
  });

  return { axis, points: pts, maxY, yTicks };
}

// --- Horizon Timeline runway layout -----------------------------------------

export type TimelineScale = 'quarter' | 'half' | 'year' | 'fit';

export const TIMELINE_SCALES: readonly { value: TimelineScale; label: string }[] = [
  { value: 'quarter', label: '3 months' },
  { value: 'half', label: '6 months' },
  { value: 'year', label: '1 year' },
  { value: 'fit', label: 'Fit all' },
];

export interface TimelineMonthTick {
  readonly key: string;
  readonly label: string;
  readonly x0: number;
  readonly x1: number;
  readonly even: boolean;
}

export interface TimelineBarMilestone {
  readonly id: string;
  readonly title: string;
  readonly x: number;
  readonly done: boolean;
  readonly pct: number;
  readonly dueDate: string;
}

export interface TimelineBar {
  readonly project: ProjectOverview;
  readonly startIso: string;
  readonly endIso: string;
  readonly x0: number;
  readonly x1: number;
  readonly clampedLeft: boolean;
  readonly clampedRight: boolean;
  /** Fraction (0..100) along THIS bar where Today lands; null if outside bar. */
  readonly todayBarPct: number | null;
  readonly milestones: readonly TimelineBarMilestone[];
}

export interface TimelineRunway {
  readonly startMs: number;
  readonly endMs: number;
  readonly todayX: number | null;
  readonly months: readonly TimelineMonthTick[];
  readonly bars: readonly TimelineBar[];
  readonly undated: readonly ProjectOverview[];
}

function startOfMonthUtc(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function addMonthsUtc(ms: number, delta: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + delta, 1);
}

export function buildTimelineRunway(
  projects: readonly ProjectOverview[],
  todayDate: string,
  scale: TimelineScale,
): TimelineRunway {
  const todayMs = parseIsoDateMs(todayDate) ?? startOfMonthUtc(Date.now());
  const dated: { project: ProjectOverview; startMs: number; endMs: number; startIso: string; endIso: string }[] = [];
  const undated: ProjectOverview[] = [];

  for (const p of projects) {
    const sMs = parseIsoDateMs(p.span.start);
    const eMs = parseIsoDateMs(p.span.end);
    if (sMs === null && eMs === null) {
      undated.push(p);
      continue;
    }
    // Single-sided date: give a 14-day sensible visual capsule so the project is clearly legible on the runway.
    const startMs = sMs ?? (eMs! - 14 * MS_PER_DAY);
    const endMs = Math.max(startMs + 3 * MS_PER_DAY, eMs ?? (sMs! + 14 * MS_PER_DAY));
    const startIso = p.span.start ?? new Date(startMs).toISOString().slice(0, 10);
    const endIso = p.span.end ?? new Date(endMs).toISOString().slice(0, 10);
    dated.push({ project: p, startMs, endMs, startIso, endIso });
  }

  let startMs: number;
  let endMs: number;
  if (scale === 'fit' && dated.length > 0) {
    const minP = dated.reduce((m, d) => Math.min(m, d.startMs), todayMs);
    const maxP = dated.reduce((m, d) => Math.max(m, d.endMs), todayMs);
    startMs = startOfMonthUtc(minP);
    endMs = addMonthsUtc(startOfMonthUtc(maxP), 1);
    if (endMs - startMs < 60 * MS_PER_DAY) endMs = addMonthsUtc(startMs, 3);
  } else {
    const baseMonth = startOfMonthUtc(todayMs);
    if (scale === 'quarter') {
      startMs = addMonthsUtc(baseMonth, -1);
      endMs = addMonthsUtc(baseMonth, 3);
    } else if (scale === 'half') {
      startMs = addMonthsUtc(baseMonth, -1);
      endMs = addMonthsUtc(baseMonth, 6);
    } else {
      startMs = addMonthsUtc(baseMonth, -2);
      endMs = addMonthsUtc(baseMonth, 11);
    }
  }

  const totalSpan = Math.max(MS_PER_DAY, endMs - startMs);
  const toPct = (ms: number) => ((ms - startMs) / totalSpan) * 100;

  const months: TimelineMonthTick[] = [];
  let cursor = startMs;
  let idx = 0;
  while (cursor < endMs && idx < 60) {
    const next = addMonthsUtc(cursor, 1);
    const d = new Date(cursor);
    // the year in full where it starts ("Jan 2027"): "Nov 26" reads as a day
    const showYear = idx === 0 || d.getUTCMonth() === 0;
    const month = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
    const label = showYear ? `${month} ${d.getUTCFullYear()}` : month;
    months.push({
      key: `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`,
      label,
      x0: Math.max(0, toPct(cursor)),
      x1: Math.min(100, toPct(next)),
      even: idx % 2 === 0,
    });
    cursor = next;
    idx += 1;
  }

  const todayRaw = toPct(todayMs);
  const todayX = todayRaw >= 0 && todayRaw <= 100 ? todayRaw : null;

  const bars: TimelineBar[] = dated
    .sort((a, b) => a.startMs - b.startMs || cmp(a.project.node.title, b.project.node.title))
    .map(({ project, startMs: sMs, endMs: eMs, startIso, endIso }) => {
      const raw0 = toPct(sMs);
      const raw1 = toPct(eMs);
      const clampedLeft = raw0 < 0;
      const clampedRight = raw1 > 100;
      const x0 = Math.max(0, Math.min(99, raw0));
      const x1 = Math.max(x0 + 1.5, Math.min(100, raw1));
      const todayBarPct =
        todayMs >= sMs && todayMs <= eMs && eMs > sMs
          ? Math.max(0, Math.min(100, ((todayMs - sMs) / (eMs - sMs)) * 100))
          : null;
      const milestones: TimelineBarMilestone[] = project.milestones
        .map((m) => {
          const ms = parseIsoDateMs(m.dueDate);
          if (ms === null || !m.dueDate) return null;
          const mx = toPct(ms);
          if (mx < 0 || mx > 100) return null;
          return { id: m.id, title: m.title, x: mx, done: m.done, pct: m.pct, dueDate: m.dueDate };
        })
        .filter((x): x is TimelineBarMilestone => x !== null);

      return { project, startIso, endIso, x0, x1, clampedLeft, clampedRight, todayBarPct, milestones };
    });

  return { startMs, endMs, todayX, months, bars, undated };
}

// --- small display helpers ---------------------------------------------------

export function formatShortDate(iso: string | null): string {
  if (!iso) return '';
  const ms = parseIsoDateMs(iso);
  if (ms === null) return iso;
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export function formatDateRange(start: string | null, end: string | null): string {
  if (start && end) return `${formatShortDate(start)} → ${formatShortDate(end)}`;
  if (end) return `Due ${formatShortDate(end)}`;
  if (start) return `Starts ${formatShortDate(start)}`;
  return '';
}

export function relativeDueText(end: string | null, todayDate: string, done: boolean): string | null {
  if (!end || done) return null;
  const days = daysBetweenIso(todayDate, end);
  if (days === null) return null;
  if (days < 0) return `${Math.abs(days)}d overdue`;
  if (days === 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  if (days <= 14) return `${days}d left`;
  return null;
}

export function sizeLabel(size: ProjectSize | null): string {
  if (size === 'S') return 'Small';
  if (size === 'M') return 'Medium';
  if (size === 'L') return 'Large';
  return '';
}
