/**
 * Scheduler data model (ARCHITECTURE.md §10). One pure function, two callers:
 * the client runs `mode:'greedy'` for drag hints and single-task reschedule
 * (this session); the server runs `mode:'optimize'` for multi-week
 * re-optimization (TODO s09). All times are `Instant` (epoch ms); the caller
 * converts schedule_blocks ISO ↔ instants at the boundary.
 */
import { blockTaskIds, type BlockKind, type EdgeType } from '../domain/entities';
import type { IsoDate, Uuid } from '../domain/primitives';
import type { Rng } from '../time/rng';
import type { Instant } from '../time/instant';

export type SchedulerMode = 'greedy' | 'optimize';

/** Weights for the optimize-mode soft objectives (§10). All ≥ 0. */
export interface ObjectiveWeights {
  /** Penalty per minute a block ends after its task's due date. */
  dueDate: number;
  /** Penalty per minute a sprint member starts after the horizon start. */
  sprint: number;
  /** Penalty per minute of idle gap between same-day consecutive blocks. */
  fragmentation: number;
  /** Reward per habit daily-target minute scheduled. */
  dailyTarget: number;
  /** Penalty per unplaceable task (dominates: optimize avoids dropping work). */
  unplaceable: number;
}

/** Optimize-mode tuning (§10, §11 schedule.optimize). */
export interface OptimizeOptions {
  weights?: Partial<ObjectiveWeights>;
  /** Injected randomness for local search (§16); defaults to a fixed seed. */
  rng?: Rng;
  /** Local-search iteration budget. */
  iterations?: number;
}

/**
 * A named time-of-day window (morning/day/evening/night, §10) in the user's
 * local wall time. `[startMinute, endMinute)` are minutes from local
 * midnight; endMinute may be 1440. Windows do not wrap midnight — a nightly
 * window spanning midnight is expressed as two windows.
 */
export interface NamedWindow {
  id: string;
  startMinute: number;
  endMinute: number;
}

/** A timing dependency on another task (§7.1 edge semantics, applied to placement). */
export interface SchedulerDependency {
  predecessorId: Uuid;
  edgeType: EdgeType;
  lagMinutes: number;
}

export interface SchedulableTask {
  id: Uuid;
  estimateMinutes: number;
  dueDate?: IsoDate | null;
  /** I8: a done task is never (re)scheduled — reported unplaceable 'done'. */
  done?: boolean;
  /** If non-empty, restrict placement to windows with these ids; else any window. */
  allowedWindowIds?: readonly string[];
  dependencies?: readonly SchedulerDependency[];
  /** Hard floor on the start instant (e.g. "not before now" for past-due reschedule). */
  notBefore?: Instant;
  // --- optimize-mode soft signals (§10), ignored by greedy ---
  /** Member of an active sprint — optimize prefers placing these earlier. */
  sprintMember?: boolean;
  /** Habit daily-target minutes — optimize rewards covering them. */
  dailyTargetMinutes?: number | null;
}

/** An existing schedule_block in the planning context. */
export interface CommittedBlock {
  id: Uuid;
  taskId: Uuid | null;
  startsAt: Instant;
  endsAt: Instant;
  /** anchor_type != 'none' (I7): immovable, preserved when replanning. */
  anchored: boolean;
  /** True when this block marks its window busy/unavailable for other items & scheduling. */
  blocksOthers?: boolean;
}

/**
 * A stored block as the planning context has it. A focus session stands once for
 * each task it holds, so what waits on one of them is planned after the session;
 * it is never moved for the sake of one task, hence anchored.
 */
export function committedBlocksOf(
  span: Omit<CommittedBlock, 'taskId'>,
  row: { task_id: Uuid | null; block_kind?: BlockKind; focus_tasks?: readonly Uuid[] | null },
): CommittedBlock[] {
  const pooled = row.task_id === null ? blockTaskIds(row) : [];
  if (pooled.length === 0) return [{ ...span, taskId: row.task_id }];
  return pooled.map((taskId) => ({ ...span, taskId, anchored: true }));
}

export interface BlockProposal {
  taskId: Uuid;
  startsAt: Instant;
  endsAt: Instant;
}

export type UnplaceableReason =
  | 'done' // I8: task already complete
  | 'no_estimate' // missing/zero estimate — cannot size a block
  | 'no_window_fits' // estimate longer than every allowed window, or none allowed
  | 'horizon_full' // a window type fits but no free occurrence before the horizon end
  | 'dependency_cycle' // task is part of a dependency cycle
  | 'dependency_unplaceable'; // a predecessor could not be placed

export interface Unplaceable {
  taskId: Uuid;
  reason: UnplaceableReason;
}

export interface SchedulerInput {
  tasks: readonly SchedulableTask[];
  committed: readonly CommittedBlock[];
  windows: readonly NamedWindow[];
  timezone: string;
  horizon: { from: Instant; to: Instant };
  mode: SchedulerMode;
  /** Only consulted when mode === 'optimize'. */
  optimize?: OptimizeOptions;
}

export interface SchedulerOutput {
  proposals: BlockProposal[];
  unplaceable: Unplaceable[];
}

/** A concrete time interval (epoch ms). */
export interface Interval {
  start: number;
  end: number;
}
