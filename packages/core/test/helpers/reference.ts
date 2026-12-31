/**
 * The plain way to work out what core works out quickly: one straight loop per
 * question, nothing kept, nothing skipped. The fast versions must give the same
 * answer to the last bit and in the same order (`*.equivalence.test.ts`).
 */
import type { Node, TimeEntry } from '../../src/domain/entities';
import type { IsoDate, Uuid } from '../../src/domain/primitives';
import type { EdgeIndex } from '../../src/graph/dag';
import type { TreeIndex } from '../../src/graph/tree';
import type { Interval } from '../../src/scheduler/types';
import { readRoadmapMilestones, type RoadmapMilestone } from '../../src/status/milestones';

const MS_PER_MIN = 60_000;
const DAY_MS = 86_400_000;
const at = (iso: string): number => new Date(iso).getTime();

// --- trees ---------------------------------------------------------------------

export function plainAncestors(index: TreeIndex, id: Uuid): Node[] {
  const out: Node[] = [];
  const seen = new Set<Uuid>([id]);
  let current = index.byId.get(id);
  while (current && current.parent_id !== null && !seen.has(current.parent_id)) {
    const parent = index.byId.get(current.parent_id);
    if (!parent) break;
    out.push(parent);
    seen.add(parent.id);
    current = parent;
  }
  return out;
}

export function plainSubtree(index: TreeIndex, rootId: Uuid): Node[] {
  const root = index.byId.get(rootId);
  if (!root) return [];
  const out: Node[] = [];
  const seen = new Set<Uuid>();
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    out.push(node);
    const children = index.childrenByParent.get(node.id) ?? [];
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]!);
  }
  return out;
}

const plainProjectDone = (index: TreeIndex, projectId: Uuid): boolean => {
  const tasks = plainSubtree(index, projectId).slice(1).filter((n) => n.node_type === 'task' && n.completion_disposition !== 'obsolete');
  if (tasks.length === 0 || tasks.some((t) => t.completed_at === null)) return false;
  const reopened = index.byId.get(projectId)?.attributes['reopened_at'];
  return typeof reopened !== 'string' || Math.max(...tasks.map((t) => at(t.completed_at!))) > at(reopened);
};

/** The blocking milestones of the roadmap `roadmap`, per project they hold back. */
export function plainGates(index: TreeIndex, edges: EdgeIndex, roadmap: Node): Map<Uuid, RoadmapMilestone[]> {
  const milestones = readRoadmapMilestones(roadmap.attributes);
  const projects = (index.childrenByParent.get(roadmap.id) ?? []).filter((n) => n.node_type === 'project').map((n) => n.id);
  const projectOf = new Map<Uuid, Uuid>();
  for (const p of projects) for (const n of plainSubtree(index, p)) projectOf.set(n.id, p);
  const next = new Map<Uuid, Set<Uuid>>(projects.map((p) => [p, new Set()]));
  for (const [id, from] of projectOf) {
    for (const e of edges.outgoing.get(id) ?? []) {
      const to = projectOf.get(e.successor_id);
      if ((e.edge_type === 'FS' || e.edge_type === 'SS') && to && to !== from) next.get(from)!.add(to);
    }
  }
  const members = new Map(milestones.map((m) => [m.id, m.projectIds.filter((p) => projects.includes(p))]));
  const out = new Map<Uuid, RoadmapMilestone[]>();
  for (const m of milestones) {
    const own = members.get(m.id)!;
    if (!m.blocking || own.every((p) => plainProjectDone(index, p))) continue;
    const reached = new Set<string>();
    const passed = new Set<string>([m.id]);
    const visit = (id: string): void => {
      if (projects.includes(id)) {
        if (own.includes(id) || reached.has(id)) return;
        reached.add(id);
        next.get(id)!.forEach(visit);
      } else if (members.has(id) && !passed.has(id)) {
        passed.add(id);
        [...members.get(id)!, ...milestones.find((x) => x.id === id)!.afterIds].forEach(visit);
      }
    };
    m.afterIds.forEach(visit);
    for (const p of projects) if (reached.has(p)) out.set(p, [...(out.get(p) ?? []), m]);
  }
  return out;
}

// --- time ----------------------------------------------------------------------

/** What the clocks in `timeZone` show, asked of Intl for this very instant. */
const plainFormatters = new Map<string, Intl.DateTimeFormat>();
export function plainParts(ms: number, timeZone: string) {
  let fmt = plainFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    plainFormatters.set(timeZone, fmt);
  }
  const parts = fmt.formatToParts(new Date(ms));
  const read = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { year: read('year'), month: read('month'), day: read('day'), hour: read('hour'), minute: read('minute') };
}

export function plainBucket(ms: number, resetHour: number, timeZone: string): IsoDate {
  const { year, month, day, hour } = plainParts(ms, timeZone);
  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, hour >= resetHour ? day : day - 1);
  return local.toISOString().slice(0, 10);
}

export function plainLocalInstant(date: IsoDate, hour: number, timeZone: string, minute: number): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const wanted = Date.UTC(y, m - 1, d, hour, minute);
  const correct = (ms: number) => {
    const w = plainParts(ms, timeZone);
    return ms - (Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - wanted);
  };
  return correct(correct(wanted));
}

// --- clocked time --------------------------------------------------------------

export interface PlainPiece {
  entry: TimeEntry;
  start: number;
  end: number;
  share: number;
}

/** Split focus: one sweep over every start and end there is. */
export function plainSplit(entries: readonly TimeEntry[], nowMs?: number): PlainPiece[] {
  const spans: { entry: TimeEntry; s: number; t: number }[] = [];
  for (const entry of entries) {
    if (entry.deleted_at !== null) continue;
    const s = at(entry.started_at);
    const t = entry.ended_at === null ? nowMs : at(entry.ended_at);
    if (t !== undefined && t > s) spans.push({ entry, s, t });
  }
  const bounds = [...new Set(spans.flatMap((x) => [x.s, x.t]))].sort((a, b) => a - b);
  const byStart = [...spans].sort((a, b) => a.s - b.s);
  const out: PlainPiece[] = [];
  const growing = new Map<(typeof spans)[number], PlainPiece>();
  const running: typeof spans = [];
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const lo = bounds[i]!;
    for (const x of byStart) if (x.s === lo) running.push(x);
    for (let j = running.length - 1; j >= 0; j -= 1) {
      if (running[j]!.t > lo) continue;
      out.push(growing.get(running[j]!)!);
      growing.delete(running[j]!);
      running.splice(j, 1);
    }
    const share = 1 / new Set(running.map((x) => x.entry.task_id)).size;
    for (const x of running) {
      const piece = growing.get(x);
      if (piece?.share === share) piece.end = bounds[i + 1]!;
      else {
        if (piece) out.push(piece);
        growing.set(x, { entry: x.entry, start: lo, end: bounds[i + 1]!, share });
      }
    }
  }
  return [...out, ...growing.values()];
}

/** Every stretch between two neighbouring starts or ends, times the largest weight over it. */
export function plainCovered(pieces: readonly { start: number; end: number; weight: number }[]): number {
  const bounds = [...new Set(pieces.flatMap((p) => [p.start, p.end]))].sort((a, b) => a - b);
  let ms = 0;
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const over = pieces.filter((p) => p.start <= bounds[i]! && p.end >= bounds[i + 1]!);
    const largest = Math.max(0, ...over.map((p) => p.weight));
    if (largest > 0) ms += (bounds[i + 1]! - bounds[i]!) * largest;
  }
  return ms / MS_PER_MIN;
}

const plainEffective = (pieces: readonly PlainPiece[]): number =>
  plainCovered(pieces.map((p) => ({ start: p.start, end: p.end, weight: (p.entry.focus_factor ?? 1) * p.share })));

const group = <K, T>(xs: readonly T[], key: (x: T) => K): Map<K, T[]> => {
  const out = new Map<K, T[]>();
  for (const x of xs) out.set(key(x), [...(out.get(key(x)) ?? []), x]);
  return out;
};

export function plainMinutesByTask(entries: readonly TimeEntry[], nowMs?: number): Map<Uuid, number> {
  const out = new Map<Uuid, number>();
  for (const [task, pieces] of group(plainSplit(entries, nowMs), (p) => p.entry.task_id)) out.set(task, plainEffective(pieces));
  return out;
}

/** Minutes of `tasks` per bucket, a piece going where its entry starts (rows sharing an id: where the last does). */
export function plainMinutesByBucket(
  entries: readonly TimeEntry[],
  tasks: ReadonlySet<Uuid>,
  bucketOf: (startMs: number) => IsoDate,
  nowMs?: number,
): Map<IsoDate, number> {
  const bucketOfId = new Map<Uuid, IsoDate>();
  for (const e of entries) if (e.deleted_at === null && tasks.has(e.task_id)) bucketOfId.set(e.id, bucketOf(at(e.started_at)));
  const pieces = plainSplit(entries, nowMs).filter((p) => bucketOfId.has(p.entry.id));
  const out = new Map<IsoDate, number>();
  for (const [bucket, own] of group(pieces, (p) => bucketOfId.get(p.entry.id)!)) {
    let total = 0;
    for (const xs of group(own, (p) => p.entry.task_id).values()) total += plainEffective(xs);
    out.set(bucket, total);
  }
  return out;
}

// --- the scheduler -------------------------------------------------------------

export function plainEarliestFit(windows: readonly Interval[], occupied: readonly Interval[], earliest: number, duration: number): number | null {
  for (const w of windows) {
    let cursor = Math.max(w.start, earliest);
    for (const o of occupied) if (o.start < cursor + duration && o.end > cursor) cursor = o.end;
    if (cursor + duration <= w.end) return cursor;
  }
  return null;
}

/** Take the first ready task (lowest priority, then id) until none is ready. */
export function plainOrder(tasks: readonly { id: Uuid; waitsOn: readonly Uuid[] }[], priority: readonly number[]): Uuid[] {
  const left = tasks.map((t, i) => ({ ...t, priority: priority[i]! })).sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1));
  const order: Uuid[] = [];
  for (;;) {
    const i = left.findIndex((t) => t.waitsOn.every((w) => w === t.id || order.includes(w) || !tasks.some((x) => x.id === w)));
    if (i < 0) return order;
    order.push(left.splice(i, 1)[0]!.id);
  }
}

export const plainDate = (day: number): IsoDate => new Date(day * DAY_MS).toISOString().slice(0, 10);
