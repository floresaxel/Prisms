/**
 * What Projects › Decisions works out: a score per project from the board's
 * criteria (some given by the user, some read off the plan), the order that makes,
 * when each project would end at so many hours a week, and what is worth a look.
 *
 * Pure: it takes facts and a board's plan, and returns figures. Nothing here is
 * stored but the plan itself (`decision_boards.plan`), which only holds what the
 * user chose. Every number on the screen follows from it, offline.
 *
 * A score that is missing is LEFT OUT of a project's average, not read as zero: a
 * project nobody has scored yet is not a bad project.
 */
import { z } from 'zod';

import type { Edge, Node } from '../domain/entities';
import { isoDateSchema, isoDateTimeSchema, uuidSchema, type IsoDate, type Uuid } from '../domain/primitives';
import { isAsideProject } from '../graph/archive';
import type { TreeIndex } from '../graph/tree';
import { isProjectComplete } from '../status/milestones';
import { addDays, daysBetween } from '../time/dates';
import { canonicalCompletion } from './completion';
import type { StepsByTask } from './completion';

// --- criteria Prisms scores by itself ----------------------------------------

/** What a criterion can be read off instead of being scored by hand. */
export const CRITERION_SOURCES = ['deadline', 'unblocks', 'quick', 'nearly_done', 'gone_quiet'] as const;
export type CriterionSource = (typeof CRITERION_SOURCES)[number];
export const isCriterionSource = (v: unknown): v is CriterionSource => typeof v === 'string' && (CRITERION_SOURCES as readonly string[]).includes(v);

/** What a new board starts with. */
export const DEFAULT_CRITERIA: readonly { label: string; weight: number; source: CriterionSource | null }[] = [
  { label: 'Impact', weight: 3, source: null },
  { label: 'Deadline', weight: 2, source: 'deadline' },
  { label: 'Unblocks', weight: 2, source: 'unblocks' },
  { label: 'Quick', weight: 1, source: 'quick' },
];

// --- the board's plan ---------------------------------------------------------

export const MAX_PLAN_HOURS = 80;
/** Hours a week assumed until some have been logged or chosen. */
export const DEFAULT_PLAN_HOURS = 10;
/** How far ahead the line looks unless a day is picked. */
export const DEFAULT_PLAN_DAYS = 28;
const MAX_LOG = 12;
const MAX_IDS = 500;

const idsSchema = z.array(uuidSchema).max(MAX_IDS);
const usedSchema = z.strictObject({ at: isoDateTimeSchema, ids: idsSchema });

/** `decision_boards.plan`: only what the user chose. An absent key is the default. */
export const decisionPlanSchema = z.strictObject({
  /** Hours a week; absent = about what is usually logged. */
  hours: z.number().int().min(1).max(MAX_PLAN_HOURS).optional(),
  /** The day the line is drawn at; absent (or past) = four weeks ahead. */
  until: isoDateSchema.optional(),
  by: z.enum(['score', 'date']).optional(),
  /** Kept on top, first one first. */
  pins: idsSchema.optional(),
  /** [a, b]: a goes before b, whatever their scores. */
  before: z.array(z.tuple([uuidSchema, uuidSchema])).max(MAX_IDS).optional(),
  /** Suggestions waved away ("Leave it"). */
  hushed: z.array(z.string().max(120)).max(200).optional(),
  /** The order in use: what the priority lists follow. */
  used: usedSchema.optional(),
  /** The orders used before that, newest first. */
  log: z.array(usedSchema).max(MAX_LOG).optional(),
});
export type StoredDecisionPlan = z.infer<typeof decisionPlanSchema>;

export interface UsedOrder {
  readonly at: string;
  readonly ids: readonly Uuid[];
}
export interface DecisionPlan {
  readonly hours: number | null;
  readonly until: IsoDate | null;
  readonly by: 'score' | 'date';
  readonly pins: readonly Uuid[];
  readonly before: readonly (readonly [Uuid, Uuid])[];
  readonly hushed: readonly string[];
  readonly used: UsedOrder | null;
  readonly log: readonly UsedOrder[];
}

/** A stored plan read back; a damaged or absent one reads as untouched. */
export function readDecisionPlan(raw: unknown): DecisionPlan {
  const p: StoredDecisionPlan = decisionPlanSchema.safeParse(raw ?? {}).data ?? {};
  return {
    hours: p.hours ?? null,
    until: p.until ?? null,
    by: p.by ?? 'score',
    pins: p.pins ?? [],
    before: p.before ?? [],
    hushed: p.hushed ?? [],
    used: p.used ?? null,
    log: p.log ?? [],
  };
}

/** The plan as it is stored: defaults are left out, lists are kept short. */
export function storeDecisionPlan(p: DecisionPlan): StoredDecisionPlan {
  return {
    ...(p.hours !== null ? { hours: p.hours } : {}),
    ...(p.until !== null ? { until: p.until } : {}),
    ...(p.by !== 'score' ? { by: p.by } : {}),
    ...(p.pins.length ? { pins: p.pins.slice(0, MAX_IDS) } : {}),
    ...(p.before.length ? { before: p.before.slice(-MAX_IDS).map(([a, b]): [string, string] => [a, b]) } : {}),
    ...(p.hushed.length ? { hushed: p.hushed.slice(-200) } : {}),
    ...(p.used ? { used: { at: p.used.at, ids: p.used.ids.slice(0, MAX_IDS) } } : {}),
    ...(p.log.length ? { log: p.log.slice(0, MAX_LOG).map((l) => ({ at: l.at, ids: l.ids.slice(0, MAX_IDS) })) } : {}),
  };
}

/** `plan` with `ids` as the order in use from `at` on; the one it replaces joins the log. */
export function withUsedOrder(plan: DecisionPlan, ids: readonly Uuid[], at: string): DecisionPlan {
  return { ...plan, used: { at, ids }, log: plan.used ? [plan.used, ...plan.log].slice(0, MAX_LOG) : plan.log };
}

/** The day the line is drawn at: the one picked, while it is still ahead. */
export const planUntil = (plan: Pick<DecisionPlan, 'until'>, today: IsoDate): IsoDate =>
  plan.until !== null && plan.until > today ? plan.until : addDays(today, DEFAULT_PLAN_DAYS);

// --- facts --------------------------------------------------------------------

/** What an open project's scores and dates are worked out from. */
export interface ProjectFacts {
  readonly id: Uuid;
  readonly title: string;
  /** Work left, in minutes; null when neither its tasks nor a budget says. */
  readonly leftMinutes: number | null;
  readonly openTasks: number;
  /** Open tasks with no estimate: the time left is at least this many tasks short. */
  readonly unestimated: number;
  readonly due: IsoDate | null;
  /** Unfinished projects that come first, and the open ones that wait on this. */
  readonly waitsOn: readonly Uuid[];
  readonly unblocks: readonly Uuid[];
  readonly percent: number;
  /** The last day it was clocked into or a task of it was finished; null = not started. */
  readonly lastWorkedOn: IsoDate | null;
}

/**
 * The facts of every open project, in one pass over the tree. Finished projects
 * and those set aside are left out (nothing is decided about them), as is
 * everything the caller's tree already hides.
 */
export function decisionFacts(input: {
  tree: TreeIndex;
  edges: readonly Edge[];
  /** Minutes logged per task. */
  loggedByTask: ReadonlyMap<Uuid, number>;
  /** The last day each task was clocked into. */
  lastDayByTask?: ReadonlyMap<Uuid, IsoDate>;
  steps?: StepsByTask;
  /** The user's day an instant falls on. */
  dayOf: (iso: string) => IsoDate;
}): Map<Uuid, ProjectFacts> {
  const { tree, edges, loggedByTask, lastDayByTask, steps, dayOf } = input;
  const projects = [...tree.byId.values()].filter((n) => n.node_type === 'project');
  const open = new Map(projects.filter((p) => !isAsideProject(p) && !isProjectComplete(tree, p.id)).map((p) => [p.id, p]));
  if (open.size === 0) return new Map();

  const owner = new Map<Uuid, Uuid | null>();
  const projectOf = (id: Uuid): Uuid | null => {
    const hit = owner.get(id);
    if (hit !== undefined) return hit;
    const n = tree.byId.get(id);
    const out = !n ? null : n.node_type === 'project' ? n.id : n.parent_id ? projectOf(n.parent_id) : null;
    owner.set(id, out);
    return out;
  };

  const sums = new Map<Uuid, { left: number; open: number; blank: number; logged: number; done: number; last: IsoDate | null }>();
  for (const id of open.keys()) sums.set(id, { left: 0, open: 0, blank: 0, logged: 0, done: 0, last: null });
  for (const n of tree.byId.values()) {
    if (n.node_type !== 'task' || n.completion_disposition === 'obsolete') continue;
    const s = sums.get(projectOf(n.id) ?? '');
    if (!s) continue;
    const logged = loggedByTask.get(n.id) ?? 0;
    s.logged += logged;
    const days = [lastDayByTask?.get(n.id), n.completed_at !== null ? dayOf(n.completed_at) : undefined];
    for (const d of days) if (d !== undefined && (s.last === null || d > s.last)) s.last = d;
    if (n.completed_at !== null) {
      s.done += 1;
      continue;
    }
    s.open += 1;
    if (n.estimate_minutes === null) s.blank += 1;
    else s.left += Math.max(0, n.estimate_minutes - logged);
  }

  // "project waits on project": an edge between their tasks counts like one between them
  const started = (id: Uuid): boolean => {
    const s = sums.get(id);
    return !s || s.done > 0 || s.logged > 0;
  };
  const waits = new Map<Uuid, Set<Uuid>>();
  for (const e of edges) {
    const from = projectOf(e.predecessor_id);
    const to = projectOf(e.successor_id);
    if (!from || !to || from === to || !open.has(to)) continue;
    const before = tree.byId.get(from)!;
    // one set aside is not finished, so what waits on it goes on waiting; the order leaves it out
    if (!open.has(from) && !isAsideProject(before)) continue;
    const together = e.edge_type === 'SS' && e.predecessor_id === from && e.successor_id === to;
    if (together && started(from)) continue;
    (waits.get(to) ?? waits.set(to, new Set()).get(to)!).add(from);
  }
  const unblocks = new Map<Uuid, Uuid[]>();
  for (const [to, froms] of waits) for (const from of froms) (unblocks.get(from) ?? unblocks.set(from, []).get(from)!).push(to);

  const out = new Map<Uuid, ProjectFacts>();
  for (const [id, p] of open) {
    const s = sums.get(id)!;
    out.set(id, {
      id,
      title: p.title,
      leftMinutes: leftOf(p, s),
      openTasks: s.open,
      unestimated: s.blank,
      due: p.due_date,
      waitsOn: [...(waits.get(id) ?? [])],
      unblocks: unblocks.get(id) ?? [],
      percent: canonicalCompletion(id, tree, steps).percent,
      lastWorkedOn: s.last,
    });
  }
  return out;
}

/** What is left to do: the open tasks' estimates, or what the hours budget still holds when that is more. */
function leftOf(p: Pick<Node, 'estimate_minutes'>, s: { left: number; open: number; blank: number; logged: number }): number | null {
  const budget = p.estimate_minutes !== null && p.estimate_minutes > 0 ? Math.max(0, p.estimate_minutes - s.logged) : 0;
  const left = Math.max(s.left, budget);
  return left > 0 ? left : s.open > s.blank ? 0 : null;
}

// --- scores -------------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * What Prisms gives `source` for a project, 0 to 10, or undefined when it cannot
 * say. `usualHours` is a usual week's work, which turns hours left into days: the
 * hours chosen on the board are NOT used, so dragging the line never reshuffles
 * the projects it is dragged past.
 */
export function autoScore(source: CriterionSource, f: ProjectFacts, today: IsoDate, usualHours: number): number | undefined {
  switch (source) {
    case 'deadline': {
      if (f.due === null) return 0;
      const work = (((f.leftMinutes ?? 0) / 60) * 7) / Math.max(1, usualHours);
      return clamp(Math.round(10 - (daysBetween(today, f.due) - work) / 5), 0, 10);
    }
    case 'unblocks':
      return Math.min(10, f.unblocks.length * 5);
    case 'quick':
      return f.leftMinutes === null ? undefined : clamp(Math.round(10 - f.leftMinutes / 60 / 3.3), 1, 10);
    case 'nearly_done':
      return clamp(Math.round(f.percent / 10), 0, 10);
    case 'gone_quiet':
      return f.lastWorkedOn === null ? 0 : clamp(Math.round(daysBetween(f.lastWorkedOn, today) / 5), 0, 10);
  }
}

export interface ScoringCriterion {
  readonly id: Uuid;
  readonly weight: number;
  readonly source: CriterionSource | null;
}
/** `${criterionId}:${projectId}` → the score the user gave. */
export type GivenScores = ReadonlyMap<string, number>;
export const scoreKey = (criterionId: Uuid, projectId: Uuid): string => `${criterionId}:${projectId}`;

export interface ScoringInput {
  readonly criteria: readonly ScoringCriterion[];
  readonly given: GivenScores;
  readonly facts: ReadonlyMap<Uuid, ProjectFacts>;
  readonly today: IsoDate;
  readonly usualHours: number;
}

/** A project's score on one criterion: the user's own, or the one Prisms reads. */
export function criterionScore(c: ScoringCriterion, id: Uuid, s: ScoringInput): number | undefined {
  if (c.source === null) return s.given.get(scoreKey(c.id, id));
  const f = s.facts.get(id);
  return f ? autoScore(c.source, f, s.today, s.usualHours) : undefined;
}

/** The weighted average of what is known, 0 to 10; null when nothing is. */
export function projectScore(id: Uuid, s: ScoringInput): number | null {
  let sum = 0;
  let weight = 0;
  for (const c of s.criteria) {
    const v = criterionScore(c, id, s);
    if (v === undefined) continue;
    sum += c.weight * v;
    weight += c.weight;
  }
  return weight > 0 ? sum / weight : null;
}

/** Every open project's score. */
export const projectScores = (s: ScoringInput): Map<Uuid, number | null> => new Map([...s.facts.keys()].map((id) => [id, projectScore(id, s)]));

// --- the order ----------------------------------------------------------------

export interface DecisionOrder {
  readonly ids: readonly Uuid[];
  /** A project moved up because the one it maps to waits on it. */
  readonly lifted: ReadonlyMap<Uuid, Uuid>;
}

type OrderPlan = Pick<DecisionPlan, 'by' | 'pins' | 'before'>;

/**
 * What comes first: the projects kept on top, then by score (or by date), then
 * where the user put one before another. Whatever a project waits on always goes
 * before it, wherever its own score would have it.
 */
export function orderProjects(facts: ReadonlyMap<Uuid, ProjectFacts>, scores: ReadonlyMap<Uuid, number | null>, plan: OrderPlan): DecisionOrder {
  const pin = new Map(plan.pins.map((id, i) => [id, i]));
  const byDue = (a: ProjectFacts, b: ProjectFacts) => (a.due === b.due ? 0 : a.due === null ? 1 : b.due === null ? -1 : a.due < b.due ? -1 : 1);
  const list = [...facts.values()]
    .sort(
      (a, b) =>
        (pin.get(a.id) ?? Infinity) - (pin.get(b.id) ?? Infinity) ||
        (plan.by === 'date' ? byDue(a, b) : 0) ||
        (scores.get(b.id) ?? -1) - (scores.get(a.id) ?? -1) ||
        byDue(a, b) ||
        (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1),
    )
    .map((f) => f.id);
  for (const [a, b] of plan.before) {
    const i = list.indexOf(a);
    const j = list.indexOf(b);
    if (j < 0 || i <= j) continue;
    list.splice(i, 1);
    list.splice(j, 0, a);
  }
  const ids: Uuid[] = [];
  const placed = new Set<Uuid>();
  const lifted = new Map<Uuid, Uuid>();
  const place = (id: Uuid, trail: ReadonlySet<Uuid>) => {
    if (placed.has(id)) return;
    for (const w of facts.get(id)!.waitsOn) {
      // a project outside the running (set aside) holds nothing here; a loop is cut where it closes
      if (placed.has(w) || !facts.has(w) || trail.has(w)) continue;
      lifted.set(w, id);
      place(w, new Set([...trail, id]));
    }
    if (placed.has(id)) return;
    placed.add(id);
    ids.push(id);
  };
  for (const id of list) place(id, new Set([id]));
  return { ids, lifted };
}

// --- the dates ----------------------------------------------------------------

export interface ScheduledProject {
  readonly id: Uuid;
  /** Days from today it would be worked on, as fractions: from 0. */
  readonly from: number;
  readonly to: number;
  /** The day it would end; null when its hours are not known. */
  readonly endsOn: IsoDate | null;
  /** Days past its due date; 0 when in time, or undated. */
  readonly late: number;
}

/** One project at a time, in order, `hours` a week. */
export function scheduleProjects(ids: readonly Uuid[], facts: ReadonlyMap<Uuid, ProjectFacts>, hours: number, today: IsoDate): ScheduledProject[] {
  let day = 0;
  return ids.map((id) => {
    const f = facts.get(id)!;
    const from = day;
    if (f.leftMinutes === null) return { id, from, to: from, endsOn: null, late: 0 };
    day += ((f.leftMinutes / 60) * 7) / Math.max(1, hours);
    const endsOn = addDays(today, Math.max(0, Math.ceil(day - 1e-6) - 1));
    return { id, from, to: day, endsOn, late: f.due !== null && endsOn > f.due ? daysBetween(f.due, endsOn) : 0 };
  });
}

/** How many of `run` are done by `until`: where the line goes. */
export function doneBy(run: readonly ScheduledProject[], until: IsoDate): number {
  const i = run.findIndex((x) => x.endsOn !== null && x.endsOn > until);
  return i < 0 ? run.length : i;
}

/** The hours a week it takes to finish the first `count` of `ids` by `until`. */
export function hoursToReach(ids: readonly Uuid[], count: number, facts: ReadonlyMap<Uuid, ProjectFacts>, today: IsoDate, until: IsoDate): number {
  const minutes = ids.slice(0, count).reduce((a, id) => a + (facts.get(id)?.leftMinutes ?? 0), 0);
  return clamp(Math.ceil(((minutes / 60) * 7) / (daysBetween(today, until) + 1) - 1e-6), 1, MAX_PLAN_HOURS);
}

// --- a board, worked out --------------------------------------------------------

export interface DecisionOutcome extends DecisionOrder {
  readonly run: readonly ScheduledProject[];
  readonly byId: ReadonlyMap<Uuid, ScheduledProject>;
  readonly hours: number;
  readonly until: IsoDate;
  /** How many of `ids` end by `until`. */
  readonly fit: number;
}

/** The board as `plan` has it: its order, its dates, and where the line falls. */
export function workOut(s: ScoringInput, plan: DecisionPlan, scores: ReadonlyMap<Uuid, number | null> = projectScores(s)): DecisionOutcome {
  const order = orderProjects(s.facts, scores, plan);
  const hours = plan.hours ?? s.usualHours;
  const until = planUntil(plan, s.today);
  const run = scheduleProjects(order.ids, s.facts, hours, s.today);
  return { ...order, run, byId: new Map(run.map((x) => [x.id, x])), hours, until, fit: doneBy(run, until) };
}

/** `plan` with `id` kept on top (first of those), or let go. */
export const withPinned = (plan: DecisionPlan, id: Uuid, on: boolean): DecisionPlan => ({ ...plan, pins: on ? [id, ...plan.pins.filter((x) => x !== id)] : plan.pins.filter((x) => x !== id) });

/** `plan` with `a` put before `b` by hand; neither stays pinned, which would overrule it. */
export const withBefore = (plan: DecisionPlan, a: Uuid, b: Uuid): DecisionPlan => ({
  ...plan,
  pins: plan.pins.filter((x) => x !== a && x !== b),
  before: [...plan.before.filter(([x, y]) => !(x === a && y === b) && !(x === b && y === a)), [a, b] as const],
});

// --- worth a look -----------------------------------------------------------------

/** Something the figures say, each with its way out (the screen words it). */
export type DecisionLook =
  | { readonly kind: 'dates'; readonly key: string; readonly late: number; readonly hours: number; readonly more: boolean }
  | { readonly kind: 'late'; readonly key: string; readonly id: Uuid; readonly days: number; readonly endsOn: IsoDate; readonly alsoLate: readonly Uuid[] }
  | { readonly kind: 'overdue'; readonly key: string; readonly id: Uuid; readonly days: number }
  | { readonly kind: 'blank'; readonly key: string; readonly ids: readonly Uuid[]; readonly criterionId: Uuid }
  | { readonly kind: 'hours'; readonly key: string; readonly ids: readonly Uuid[] }
  | { readonly kind: 'quiet'; readonly key: string; readonly id: Uuid; readonly days: number }
  | { readonly kind: 'near'; readonly key: string; readonly a: Uuid; readonly b: Uuid; readonly gap: number };

const QUIET_AFTER = 21;
const NEAR = 0.15;
const MAX_LOOKS = 7;

/**
 * What is worth a look on this board, most pressing first: dates that would be
 * missed (and what would hold them), projects past their date, scores and hours
 * nobody gave, projects gone quiet, and two so close that the order is a toss-up.
 */
export function decisionLooks(s: ScoringInput, plan: DecisionPlan, now: DecisionOutcome, scores: ReadonlyMap<Uuid, number | null>): DecisionLook[] {
  const { facts, today } = s;
  const out: DecisionLook[] = [];
  const hushed = new Set(plan.hushed);
  const add = (l: DecisionLook) => {
    if (!hushed.has(l.key)) out.push(l);
  };
  const due = (id: Uuid) => facts.get(id)!.due;
  // a date already past cannot be held by any order
  const late = now.run.filter((x) => x.late > 0 && due(x.id)! >= today);
  const lateIn = (o: DecisionOutcome) => o.run.filter((x) => x.late > 0 && due(x.id)! >= today).map((x) => x.id);

  if (late.length > 0) {
    const dated = orderProjects(facts, scores, { by: 'date', pins: [], before: [] }).ids;
    for (let hours = now.hours; hours <= MAX_PLAN_HOURS; hours++) {
      if (scheduleProjects(dated, facts, hours, today).some((x) => x.late > 0 && due(x.id)! >= today)) continue;
      add({ kind: 'dates', key: `dates-${hours}`, late: late.length, hours, more: hours > now.hours });
      break;
    }
    let shown = 0;
    for (const x of [...late].sort((a, b) => (due(a.id)! < due(b.id)! ? -1 : 1))) {
      if (shown === 2) break;
      if (plan.pins.includes(x.id)) continue;
      const then = workOut(s, withPinned(plan, x.id, true), scores);
      const at = then.byId.get(x.id)!;
      if (at.late > 0 || at.endsOn === null) continue;
      const before = new Set(late.map((l) => l.id));
      add({ kind: 'late', key: `late-${x.id}`, id: x.id, days: x.late, endsOn: at.endsOn, alsoLate: lateIn(then).filter((id) => !before.has(id)) });
      shown += 1;
    }
  }
  const past = now.ids.filter((id) => due(id) !== null && due(id)! < today).sort((a, b) => (due(a)! < due(b)! ? -1 : 1));
  for (const id of past.slice(0, 2)) add({ kind: 'overdue', key: `overdue-${id}-${due(id)}`, id, days: daysBetween(due(id)!, today) });

  for (const c of s.criteria) {
    if (c.source !== null) continue;
    const ids = now.ids.filter((id) => criterionScore(c, id, s) === undefined);
    if (ids.length > 0) {
      add({ kind: 'blank', key: `blank-${c.id}-${ids.length}`, ids, criterionId: c.id });
      break;
    }
  }
  const unknown = now.ids.filter((id) => facts.get(id)!.leftMinutes === null);
  if (unknown.length > 0) add({ kind: 'hours', key: `hours-${unknown.length}`, ids: unknown });

  const quiet = now.ids
    .map((id) => ({ id, last: facts.get(id)!.lastWorkedOn }))
    .filter((x): x is { id: Uuid; last: IsoDate } => x.last !== null && daysBetween(x.last, today) > QUIET_AFTER)
    .sort((a, b) => (a.last < b.last ? 1 : -1));
  for (const x of quiet.slice(0, 2)) add({ kind: 'quiet', key: `quiet-${x.id}-${x.last}`, id: x.id, days: daysBetween(x.last, today) });

  if (plan.by === 'score') {
    for (let i = 0; i + 1 < now.ids.length; i++) {
      const [a, b] = [now.ids[i]!, now.ids[i + 1]!];
      const [sa, sb] = [scores.get(a) ?? null, scores.get(b) ?? null];
      if (sa === null || sb === null || now.lifted.has(a) || plan.pins.includes(a) || facts.get(b)!.waitsOn.includes(a)) continue;
      if (plan.before.some(([x, y]) => x === a && y === b)) continue; // chosen by hand: settled
      const key = `near-${a}-${b}`;
      if (Math.abs(sa - sb) > NEAR || hushed.has(key)) continue;
      add({ kind: 'near', key, a, b, gap: Math.abs(sa - sb) });
      break;
    }
  }
  return out.slice(0, MAX_LOOKS);
}
