/**
 * Optimize scheduler (§10 soft objectives, §11 schedule.optimize). Runs a
 * deterministic stochastic local search over the greedy seed, exploring task
 * priorities (which the shared placer turns into feasible dependency orders),
 * keeping the best-scoring plan. Hard constraints are inherited from
 * placement.ts and never violated. Output is diffed against the current
 * committed plan — only changed blocks are emitted as suggestions (§2.6).
 *
 * Deterministic by construction: the only randomness is the injected Rng
 * (default: a fixed seed), so identical inputs ⇒ identical output, and the
 * server's nightly run matches what a client would compute (§10).
 */
import type { Uuid } from '../domain/primitives';
import { bucketDate, localInstant } from '../time/bucket';
import { addDays, daysBetween } from '../time/dates';
import { MS_PER_MINUTE } from '../time/duration';
import { createSeededRng, type Rng } from '../time/rng';

import { buildPlacementContext, placeInOrder, placementOrder, placeWithPriority, type PlacementResult } from './placement';
import type {
  BlockProposal,
  ObjectiveWeights,
  SchedulableTask,
  SchedulerInput,
  SchedulerOutput,
} from './types';

export const DEFAULT_WEIGHTS: ObjectiveWeights = {
  dueDate: 2,
  sprint: 0.5,
  fragmentation: 0.2,
  dailyTarget: 1,
  unplaceable: 1_000_000,
};

const DEFAULT_SEED = 0x5c4ed;
const DEFAULT_ITERATIONS = 150;

/** A task and, when it has a due date, the instant that date is over (the next local midnight). */
interface ScoredTask {
  readonly task: SchedulableTask;
  readonly dueEnd: number | null;
}

function scoredTasks(tasks: readonly SchedulableTask[], timezone: string): Map<Uuid, ScoredTask> {
  return new Map(
    tasks.map((task) => [task.id, { task, dueEnd: task.dueDate ? localInstant(addDays(task.dueDate, 1), 0, timezone) : null }]),
  );
}

/** Higher is better. Pure function of the placement + task metadata. `byStart`: the same proposals, by start. */
function scoreProposals(
  proposals: readonly BlockProposal[],
  byStart: readonly BlockProposal[],
  unplaceableCount: number,
  taskById: ReadonlyMap<Uuid, ScoredTask>,
  weights: ObjectiveWeights,
  timezone: string,
  horizonFrom: number,
): number {
  let score = -weights.unplaceable * unplaceableCount;

  for (const p of proposals) {
    const scored = taskById.get(p.taskId);
    if (!scored) continue;
    const { task, dueEnd } = scored;
    const durationMin = (p.endsAt - p.startsAt) / MS_PER_MINUTE;

    if (dueEnd !== null) {
      // a block should end by the close of its due date
      const lateMin = Math.max(0, (p.endsAt - dueEnd) / MS_PER_MINUTE);
      score -= weights.dueDate * lateMin;
    }
    if (task.sprintMember) {
      score -= weights.sprint * ((p.startsAt - horizonFrom) / MS_PER_MINUTE);
    }
    if (task.dailyTargetMinutes && task.dailyTargetMinutes > 0) {
      score += weights.dailyTarget * Math.min(durationMin, task.dailyTargetMinutes);
    }
  }

  // fragmentation: idle gaps between consecutive same-day blocks
  for (let i = 1; i < byStart.length; i += 1) {
    const prev = byStart[i - 1]!;
    const cur = byStart[i]!;
    if (
      cur.startsAt > prev.endsAt &&
      bucketDate(prev.endsAt, 0, timezone) === bucketDate(cur.startsAt, 0, timezone)
    ) {
      score -= weights.fragmentation * ((cur.startsAt - prev.endsAt) / MS_PER_MINUTE);
    }
  }
  return score;
}

/** Public scorer over a SchedulerOutput — used by callers and the regression suite. */
export function scorePlan(
  output: SchedulerOutput,
  input: SchedulerInput,
  weights: ObjectiveWeights = DEFAULT_WEIGHTS,
): number {
  const placed = new Set(output.proposals.map((p) => p.taskId));
  return scoreProposals(
    output.proposals,
    [...output.proposals].sort((a, b) => a.startsAt - b.startsAt),
    output.unplaceable.length,
    scoredTasks(input.tasks.filter((t) => placed.has(t.id)), input.timezone),
    weights,
    input.timezone,
    input.horizon.from,
  );
}

const sameOrder = (a: readonly number[], b: readonly number[]): boolean => {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return a.length === b.length;
};

/** Uniform int in [0, bound) from the injected Rng. */
function rngInt(rng: Rng, bound: number): number {
  if (bound <= 1) return 0;
  const b = rng.randomBytes(4);
  const v = ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0;
  return v % bound;
}

export function scheduleOptimize(input: SchedulerInput): SchedulerOutput {
  const weights = { ...DEFAULT_WEIGHTS, ...input.optimize?.weights };
  const rng = input.optimize?.rng ?? createSeededRng(DEFAULT_SEED);
  const iterations = input.optimize?.iterations ?? DEFAULT_ITERATIONS;
  const ctx = buildPlacementContext(input);
  const taskById = scoredTasks(ctx.schedulable, input.timezone);
  const tz = input.timezone;
  const horizonFrom = input.horizon.from;
  const score = (result: PlacementResult): number =>
    scoreProposals(result.proposals, result.proposals, result.unplaceable.length, taskById, weights, tz, horizonFrom);

  // seed 1: the greedy plan (all priorities equal → id order).
  const greedyPrio = ctx.schedulable.map(() => 0);
  let best = placeWithPriority(ctx, greedyPrio);
  let bestPrio = greedyPrio;
  let bestScore = score(best);

  // seed 2: a due-date/sprint heuristic ordering.
  const horizonDate = bucketDate(horizonFrom, 0, tz);
  const heuristicPrio = ctx.schedulable.map((t) => {
    const dueRank = t.dueDate ? daysBetween(horizonDate, t.dueDate) : 100_000;
    return dueRank - (t.sprintMember ? 1_000_000 : 0);
  });
  const heuristic = placeWithPriority(ctx, heuristicPrio);
  const heuristicScore = score(heuristic);
  if (heuristicScore > bestScore) {
    best = heuristic;
    bestPrio = heuristicPrio;
    bestScore = heuristicScore;
  }

  // stochastic hill-climb: nudge one task's priority, accept non-worsening
  // moves as the new current, track the global best.
  const curPrio = [...bestPrio];
  let curScore = bestScore;
  let curOrder = placementOrder(ctx.planned, curPrio);
  for (let i = 0; i < iterations && curPrio.length > 0; i += 1) {
    const pick = rngInt(rng, curPrio.length);
    const delta = rngInt(rng, 2_001) - 1_000;
    const before = curPrio[pick]!;
    curPrio[pick] = before + delta;
    const trialOrder = placementOrder(ctx.planned, curPrio);
    // the same order is the same plan with the same score: the nudge is kept, nothing else changes
    if (sameOrder(trialOrder, curOrder)) continue;
    const trial = placeInOrder(ctx, trialOrder);
    const trialScore = score(trial);
    if (trialScore >= curScore) {
      curOrder = trialOrder;
      curScore = trialScore;
      if (trialScore > bestScore) {
        best = trial;
        bestScore = trialScore;
      }
    } else {
      curPrio[pick] = before;
    }
  }

  // diff vs the current committed plan: only changed blocks become suggestions.
  const unchanged = new Set(
    input.committed
      .filter((b) => !b.anchored)
      .map((b) => `${b.taskId}|${b.startsAt}|${b.endsAt}`),
  );
  const proposals = best.proposals.filter(
    (p) => !unchanged.has(`${p.taskId}|${p.startsAt}|${p.endsAt}`),
  );
  return { proposals, unplaceable: best.unplaceable };
}
