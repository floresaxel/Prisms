/**
 * Shared placement core for both scheduler modes (§10). Greedy and optimize
 * differ only in the task *priority* they feed the topological placer; the
 * earliest-fit machinery, obstacle handling, and hard-constraint guarantees
 * (anchored never moved/overlapped I7/I9, dependency order+lag, windows, done
 * exclusion I8) live here and are identical for both.
 */
import type { Uuid } from '../domain/primitives';
import { MS_PER_MINUTE } from '../time/duration';
import type { EpochMillis } from '../time/instant';

import type {
  BlockProposal,
  Interval,
  SchedulableTask,
  SchedulerInput,
  Unplaceable,
} from './types';
import { earliestFit, expandWindows, insertSorted, type ConcreteWindow } from './windows';

export const cmpId = (a: Uuid, b: Uuid): number => (a < b ? -1 : a > b ? 1 : 0);

export function allowedWindows(
  task: SchedulableTask,
  all: readonly ConcreteWindow[],
): ConcreteWindow[] {
  const ids = task.allowedWindowIds;
  if (!ids || ids.length === 0) return [...all];
  const set = new Set(ids);
  return all.filter((w) => set.has(w.windowId));
}

/** A task with everything about it that does not change from one placement to the next. */
export interface PlannedTask {
  readonly task: SchedulableTask;
  readonly durationMs: number;
  /** Its place among the tasks in id order: what breaks a tie. */
  readonly rank: number;
  /** The windows it may land in. */
  readonly windows: readonly ConcreteWindow[];
  /** Whether any of them is long enough for it. */
  readonly fitsAWindow: boolean;
  /** How many in-batch tasks it depends on… */
  readonly waitsFor: number;
  /** …and the ones that depend on it (places in `PlacementContext.planned`). */
  readonly dependents: readonly number[];
}

function planTasks(tasks: readonly SchedulableTask[], allWindows: readonly ConcreteWindow[]): PlannedTask[] {
  const at = new Map(tasks.map((t, i) => [t.id, i]));
  const byId = tasks.map((_, i) => i).sort((a, b) => cmpId(tasks[a]!.id, tasks[b]!.id));
  const rank: number[] = [];
  byId.forEach((i, place) => (rank[i] = place));
  const dependents: number[][] = tasks.map(() => []);
  const waitsFor = tasks.map((task, i) => {
    const before = new Set<number>();
    for (const dep of task.dependencies ?? []) {
      const p = at.get(dep.predecessorId);
      if (p !== undefined && p !== i) before.add(p);
    }
    for (const p of before) dependents[p]!.push(i);
    return before.size;
  });
  return tasks.map((task, i) => {
    const durationMs = task.estimateMinutes * MS_PER_MINUTE;
    const windows = allowedWindows(task, allWindows);
    return {
      task,
      durationMs,
      rank: rank[i]!,
      windows,
      fitsAWindow: windows.some((w) => w.end - w.start >= durationMs),
      waitsFor: waitsFor[i]!,
      dependents: dependents[i]!,
    };
  });
}

/**
 * Kahn topological sort over in-batch dependencies, as places in `planned`: of the
 * tasks that are ready the lowest `priority` goes first, ties broken by id — so
 * every result is a valid dependency order, and equal priorities reproduce the
 * deterministic greedy id-order. Optimize searches over priorities; the produced
 * order is always feasible by construction. Shorter than `planned` when tasks
 * depend on one another in a circle: those are left out.
 */
export function placementOrder(planned: readonly PlannedTask[], priority: readonly number[]): number[] {
  const before = (a: number, b: number): boolean => {
    const by = priority[a]! - priority[b]! || planned[a]!.rank - planned[b]!.rank;
    return by < 0;
  };
  const waiting = planned.map((p) => p.waitsFor);
  // the order so far, followed by the tasks that are ready, first to go first
  const order: number[] = [];
  for (let i = 0; i < planned.length; i += 1) if (waiting[i] === 0) order.push(i);
  order.sort((a, b) => (before(a, b) ? -1 : 1));
  for (let head = 0; head < order.length; head += 1) {
    for (const next of planned[order[head]!]!.dependents) {
      waiting[next]! -= 1;
      if (waiting[next] !== 0) continue;
      let lo = head + 1;
      let hi = order.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (before(order[mid]!, next)) lo = mid + 1;
        else hi = mid;
      }
      order.splice(lo, 0, next);
    }
  }
  return order;
}

/** min start / max end across a task's committed blocks — the dependency anchor. */
export function committedSpans(input: SchedulerInput): Map<Uuid, Interval> {
  const spans = new Map<Uuid, Interval>();
  for (const block of input.committed) {
    if (!block.taskId) continue;
    const existing = spans.get(block.taskId);
    if (!existing) {
      spans.set(block.taskId, { start: block.startsAt, end: block.endsAt });
    } else {
      existing.start = Math.min(existing.start, block.startsAt);
      existing.end = Math.max(existing.end, block.endsAt);
    }
  }
  return spans;
}

export function earliestFromDeps(
  task: SchedulableTask,
  durationMs: number,
  placement: ReadonlyMap<Uuid, Interval>,
  committed: ReadonlyMap<Uuid, Interval>,
  inBatch: ReadonlySet<Uuid>,
  unplaceable: ReadonlySet<Uuid>,
  floor: number,
): { earliest: number; blocked: boolean } {
  let earliest = floor;
  if (task.notBefore !== undefined) earliest = Math.max(earliest, task.notBefore);
  for (const dep of task.dependencies ?? []) {
    const span = placement.get(dep.predecessorId) ?? committed.get(dep.predecessorId);
    if (!span) {
      if (inBatch.has(dep.predecessorId) && unplaceable.has(dep.predecessorId)) {
        return { earliest, blocked: true };
      }
      continue;
    }
    const lag = dep.lagMinutes * MS_PER_MINUTE;
    let bound: number;
    switch (dep.edgeType) {
      case 'FS':
        bound = span.end + lag;
        break;
      case 'SS':
        bound = span.start + lag;
        break;
      case 'FF':
        bound = span.end + lag - durationMs;
        break;
      case 'SF':
        bound = span.start + lag - durationMs;
        break;
    }
    if (bound > earliest) earliest = bound;
  }
  return { earliest, blocked: false };
}

/** Static inputs to a local-search run: computed once, reused across placements. */
export interface PlacementContext {
  input: SchedulerInput;
  schedulable: SchedulableTask[];
  occupiedSeed: Interval[];
  allWindows: ConcreteWindow[];
  committed: Map<Uuid, Interval>;
  scheduledIds: Set<Uuid>;
  triage: Unplaceable[];
  /** `schedulable`, in the same order, ready to be placed again and again. */
  planned: PlannedTask[];
}

export function buildPlacementContext(input: SchedulerInput): PlacementContext {
  const triage: Unplaceable[] = [];
  const schedulable: SchedulableTask[] = [];
  for (const task of input.tasks) {
    if (task.done) triage.push({ taskId: task.id, reason: 'done' });
    else if (!(task.estimateMinutes > 0)) triage.push({ taskId: task.id, reason: 'no_estimate' });
    else schedulable.push(task);
  }
  const scheduledIds = new Set(schedulable.map((t) => t.id));
  const occupiedSeed: Interval[] = input.committed
    .filter((b) => Boolean(b.blocksOthers) && (b.anchored || !b.taskId || !scheduledIds.has(b.taskId)))
    .map((b) => ({ start: b.startsAt, end: b.endsAt }))
    .sort((a, b) => a.start - b.start);
  const allWindows = expandWindows(input.windows, input.timezone, input.horizon);
  return {
    input,
    schedulable,
    occupiedSeed,
    allWindows,
    committed: committedSpans(input),
    scheduledIds,
    triage,
    planned: planTasks(schedulable, allWindows),
  };
}

export interface PlacementResult {
  proposals: BlockProposal[];
  unplaceable: Unplaceable[];
  placement: Map<Uuid, Interval>;
}

/** Place the context's schedulable tasks earliest-fit, lowest `priority` first (one per `schedulable`). */
export function placeWithPriority(ctx: PlacementContext, priority: readonly number[]): PlacementResult {
  return placeInOrder(ctx, placementOrder(ctx.planned, priority));
}

/** Place the tasks earliest-fit, one after the other in `order` (`placementOrder`). */
export function placeInOrder(ctx: PlacementContext, order: readonly number[]): PlacementResult {
  const proposals: BlockProposal[] = [];
  const unplaceable: Unplaceable[] = [...ctx.triage];
  const unplaceableIds = new Set<Uuid>(unplaceable.map((u) => u.taskId));
  const reject = (taskId: Uuid, reason: Unplaceable['reason']) => {
    unplaceable.push({ taskId, reason });
    unplaceableIds.add(taskId);
  };

  if (order.length < ctx.planned.length) {
    const ordered = new Set(order);
    const cyclic = ctx.schedulable.filter((_, i) => !ordered.has(i)).map((t) => t.id);
    for (const id of cyclic.sort(cmpId)) reject(id, 'dependency_cycle');
  }

  const occupied = ctx.occupiedSeed.slice();
  const placement = new Map<Uuid, Interval>();
  for (const i of order) {
    const { task, durationMs, windows, fitsAWindow } = ctx.planned[i]!;
    const { earliest, blocked } = earliestFromDeps(
      task,
      durationMs,
      placement,
      ctx.committed,
      ctx.scheduledIds,
      unplaceableIds,
      ctx.input.horizon.from,
    );
    if (blocked) {
      reject(task.id, 'dependency_unplaceable');
      continue;
    }
    if (!fitsAWindow) {
      reject(task.id, 'no_window_fits');
      continue;
    }
    const start = earliestFit(windows, occupied, earliest, durationMs);
    if (start === null) {
      reject(task.id, 'horizon_full');
      continue;
    }
    const interval = { start, end: start + durationMs };
    placement.set(task.id, interval);
    insertSorted(occupied, interval);
    proposals.push({
      taskId: task.id,
      startsAt: start as EpochMillis,
      endsAt: interval.end as EpochMillis,
    });
  }

  proposals.sort((a, b) => a.startsAt - b.startsAt || cmpId(a.taskId, b.taskId));
  return { proposals, unplaceable, placement };
}
