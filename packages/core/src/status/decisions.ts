/**
 * Roadmap Decisions (§Roadmap): a fork in a roadmap, as a swimlane diagram's
 * decision diamond has it. A decision has
 *
 *   - an ORIGIN: the projects that lead into it (it comes after them);
 *   - two alternative PATHS, A and B: the projects each one starts with, and so
 *     everything those lead on to;
 *   - projects that POINT BACK to it: work further on that returns to the
 *     question (a loop back), without making it wait on them.
 *
 * While it is open, both paths wait on it. Deciding picks one: every project
 * that is ONLY on the other path — and so its task groups and tasks — is
 * archived (`archived_at` on the project, see graph/archive.ts) and leaves the
 * roadmap and every list; a project both paths lead to stays. Reopening the
 * decision brings back exactly what deciding archived (`archivedIds`).
 *
 * Stored in `roadmap.attributes.decisions`, as milestones are: no migration or
 * extra synced table, and malformed entries are dropped, never thrown.
 */
import type { JsonObject, Uuid } from '../domain/primitives';

export const MAX_ROADMAP_DECISIONS = 32;
const MAX_REFS = 200;
const MAX_ID_LEN = 64;
const MAX_QUESTION_LEN = 160;
const MAX_LABEL_LEN = 60;

export type DecisionBranch = 'a' | 'b';
export const DECISION_BRANCHES: readonly DecisionBranch[] = ['a', 'b'];

export interface DecisionPath {
  /** Short name of the alternative ("Build it in-house"). */
  readonly label: string;
  /** The projects this path starts with. */
  readonly ids: readonly Uuid[];
}

export interface RoadmapDecision {
  readonly id: string;
  /** What is being decided. */
  readonly question: string;
  /** The projects that lead into the decision. */
  readonly fromIds: readonly Uuid[];
  readonly a: DecisionPath;
  readonly b: DecisionPath;
  /** Projects that point back to the decision (a loop back to the question). */
  readonly backIds: readonly Uuid[];
  /** The path taken, or null while it is open. */
  readonly chosen: DecisionBranch | null;
  /** When it was decided (an ISO instant). */
  readonly decidedAt?: string;
  /** What deciding archived: brought back when it is reopened. */
  readonly archivedIds: readonly Uuid[];
  /** Optional Free flow board position. */
  readonly x?: number;
  readonly y?: number;
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const ids = (raw: unknown): Uuid[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Uuid[] = [];
  for (const item of raw.slice(0, MAX_REFS)) {
    if (typeof item !== 'string' || !item || item.length > MAX_ID_LEN || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
};
const path = (raw: unknown): DecisionPath => {
  const o = raw && typeof raw === 'object' ? (raw as Readonly<Record<string, unknown>>) : {};
  return { label: str(o['label'], MAX_LABEL_LEN), ids: ids(o['ids']) };
};

/** A new, open decision. */
export function newDecision(id: string, fromIds: readonly Uuid[] = []): RoadmapDecision {
  return { id, question: '', fromIds: [...fromIds], a: { label: '', ids: [] }, b: { label: '', ids: [] }, backIds: [], chosen: null, archivedIds: [] };
}

/** Parses `attributes.decisions` safely; malformed entries are ignored without throwing. */
export function readRoadmapDecisions(attributes: unknown): RoadmapDecision[] {
  const raw = attributes && typeof attributes === 'object' ? (attributes as Readonly<Record<string, unknown>>)['decisions'] : undefined;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RoadmapDecision[] = [];
  for (const item of raw.slice(0, MAX_ROADMAP_DECISIONS)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Readonly<Record<string, unknown>>;
    const id = str(o['id'], MAX_ID_LEN);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const chosen = o['chosen'] === 'a' || o['chosen'] === 'b' ? o['chosen'] : null;
    const decidedAt = str(o['decidedAt'], 40);
    const x = num(o['x']);
    const y = num(o['y']);
    out.push({
      id,
      question: str(o['question'], MAX_QUESTION_LEN),
      fromIds: ids(o['fromIds']),
      a: path(o['a']),
      b: path(o['b']),
      backIds: ids(o['backIds']),
      chosen,
      ...(chosen && decidedAt ? { decidedAt } : {}),
      archivedIds: chosen ? ids(o['archivedIds']) : [],
      ...(x !== undefined && y !== undefined ? { x, y } : {}),
    });
  }
  return out;
}

/** A shallow copy of `attributes` with `decisions` replaced (the key omitted when there are none). */
export function withRoadmapDecisions(attributes: Readonly<Record<string, unknown>>, decisions: readonly RoadmapDecision[]): JsonObject {
  const next: Record<string, unknown> = { ...attributes };
  if (decisions.length === 0) {
    delete next['decisions'];
    return next as JsonObject;
  }
  next['decisions'] = decisions.slice(0, MAX_ROADMAP_DECISIONS).map((d) => ({
    id: d.id,
    question: d.question.slice(0, MAX_QUESTION_LEN),
    fromIds: [...new Set(d.fromIds)],
    a: { label: d.a.label.slice(0, MAX_LABEL_LEN), ids: [...new Set(d.a.ids)] },
    b: { label: d.b.label.slice(0, MAX_LABEL_LEN), ids: [...new Set(d.b.ids)] },
    backIds: [...new Set(d.backIds)],
    chosen: d.chosen,
    ...(d.chosen && d.decidedAt ? { decidedAt: d.decidedAt } : {}),
    ...(d.chosen && d.archivedIds.length ? { archivedIds: [...new Set(d.archivedIds)] } : {}),
    ...(d.x !== undefined && d.y !== undefined ? { x: Math.round(d.x), y: Math.round(d.y) } : {}),
  }));
  return next as JsonObject;
}

/** The other path. */
export const otherBranch = (b: DecisionBranch): DecisionBranch => (b === 'a' ? 'b' : 'a');

/** The decision with project `id` out of every one of its lists. */
export function withoutDecisionRef(d: RoadmapDecision, id: string): RoadmapDecision {
  const drop = (xs: readonly Uuid[]) => (xs.includes(id) ? xs.filter((x) => x !== id) : xs);
  return { ...d, fromIds: drop(d.fromIds), a: { ...d.a, ids: drop(d.a.ids) }, b: { ...d.b, ids: drop(d.b.ids) }, backIds: drop(d.backIds) };
}

/** One project-to-project "comes before" (the roadmap's rolled-up links). */
export interface ProjectLink {
  readonly from: string;
  readonly to: string;
}

/**
 * Everything on one path of `decision`: the projects it starts with and every
 * project they lead on to along `links` — through any later decision they lead
 * into, down both of ITS paths (or only the one taken, once it is decided). It
 * never runs back into the decision's own origin.
 */
export function decisionPathIds(
  decision: RoadmapDecision,
  branch: DecisionBranch,
  links: readonly ProjectLink[],
  decisions: readonly RoadmapDecision[] = [],
): Set<string> {
  const next = new Map<string, string[]>();
  for (const l of links) (next.get(l.from) ?? next.set(l.from, []).get(l.from)!).push(l.to);
  // a project that leads into another decision leads on to that decision's paths
  for (const d of decisions) {
    if (d.id === decision.id) continue;
    const onward = d.chosen ? d[d.chosen].ids : [...d.a.ids, ...d.b.ids];
    for (const f of d.fromIds) (next.get(f) ?? next.set(f, []).get(f)!).push(...onward);
  }
  const stop = new Set(decision.fromIds);
  const out = new Set<string>();
  const stack = decision[branch].ids.filter((id) => !stop.has(id));
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    for (const n of next.get(id) ?? []) if (!out.has(n) && !stop.has(n)) stack.push(n);
  }
  return out;
}

/**
 * What going with `chosen` leaves behind: the projects only the other path
 * reaches. A project both paths lead to (where they join again), and the
 * decision's own origin, stay.
 */
export function decisionLosers(
  decision: RoadmapDecision,
  chosen: DecisionBranch,
  links: readonly ProjectLink[],
  decisions: readonly RoadmapDecision[] = [],
): string[] {
  const keep = decisionPathIds(decision, chosen, links, decisions);
  const drop = decisionPathIds(decision, otherBranch(chosen), links, decisions);
  return [...drop].filter((id) => !keep.has(id) && !decision.fromIds.includes(id));
}
