/**
 * The optimizer places the same tasks a hundred and fifty times, so what does not
 * change between two placements is worked out once. The order tasks are placed in,
 * and where each one lands, must be what a plain search gives.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { EdgeType } from '../../src/domain/entities';
import { scheduleOptimize, scorePlan } from '../../src/scheduler/optimize';
import { scheduleGreedy } from '../../src/scheduler/greedy';
import { buildPlacementContext, placeWithPriority, placementOrder } from '../../src/scheduler/placement';
import type { Interval, SchedulableTask, SchedulerInput } from '../../src/scheduler/types';
import { earliestFit, freeRegions } from '../../src/scheduler/windows';
import { asEpochMillis } from '../../src/time/instant';
import { createSeededRng } from '../../src/time/rng';
import { idOf } from '../helpers/fixtures';
import { plainEarliestFit, plainOrder } from '../helpers/reference';

const HOUR = 3_600_000;
const FROM = Date.UTC(2026, 9, 30, 12); // over the night New York's clocks go back

const stretchesArb = (max: number): fc.Arbitrary<Interval[]> =>
  fc
    .array(fc.tuple(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 1, max: 12 })), { maxLength: max })
    .map((xs) => xs.map(([start, length]) => ({ start, end: start + length })).sort((a, b) => a.start - b.start));

describe('fitting a block between the busy times', () => {
  it('finds the first place there is, windows and busy times overlapping or not', () => {
    fc.assert(
      fc.property(stretchesArb(5), stretchesArb(12), fc.integer({ min: 0, max: 60 }), fc.integer({ min: 1, max: 8 }), (windows, busy, earliest, duration) => {
        const start = earliestFit(windows, busy, earliest, duration);
        expect(start).toBe(plainEarliestFit(windows, busy, earliest, duration));
        const regions = freeRegions(windows, busy, earliest, duration);
        expect(start === null).toBe(regions.length === 0);
        // a minute is in a region exactly when it is inside that window and nothing is on it
        for (const w of windows) {
          for (let t = Math.max(w.start, earliest); t < w.end; t += 1) {
            const free = !busy.some((o) => o.start <= t && t < o.end);
            const roomy = regions.some((r) => r.start <= t && t < r.end && r.start >= Math.max(w.start, earliest) && r.end <= w.end);
            if (roomy) expect(free).toBe(true);
          }
        }
      }),
      { numRuns: 500 },
    );
  });
});

const tasksArb: fc.Arbitrary<SchedulableTask[]> = fc
  .array(
    fc.record({
      minutes: fc.constantFrom(0, 15, 45, 90, 600, 1_500),
      due: fc.option(fc.integer({ min: 25, max: 31 }).map((d) => `2026-10-${d}`), { nil: null }),
      sprint: fc.boolean(),
      after: fc.array(fc.tuple(fc.integer({ min: 0, max: 9 }), fc.constantFrom<EdgeType>('FS', 'SS', 'FF', 'SF')), { maxLength: 2 }),
      windows: fc.constantFrom(undefined, ['day'], ['none']),
    }),
    { minLength: 1, maxLength: 9 },
  )
  .chain((rows) => fc.shuffledSubarray(rows.map((_, i) => i), { minLength: rows.length }).map((ids) => rows.map((r, i) => ({ r, id: idOf(ids[i]!) }))))
  .map((rows) =>
    rows.map(({ r, id }) => ({
      id,
      estimateMinutes: r.minutes,
      dueDate: r.due,
      sprintMember: r.sprint,
      allowedWindowIds: r.windows,
      dependencies: r.after.map(([on, edgeType]) => ({ predecessorId: idOf(on), edgeType, lagMinutes: 0 })),
    })),
  );

const inputOf = (tasks: SchedulableTask[]): SchedulerInput => ({
  tasks,
  committed: Array.from({ length: 5 }, (_, i) => ({
    id: idOf(900 + i), taskId: null, startsAt: asEpochMillis(FROM + i * 13 * HOUR), endsAt: asEpochMillis(FROM + (i * 13 + 2) * HOUR), anchored: true, blocksOthers: true,
  })),
  windows: [{ id: 'day', startMinute: 480, endMinute: 1_200 }, { id: 'dawn', startMinute: 270, endMinute: 540 }],
  timezone: 'America/New_York',
  horizon: { from: asEpochMillis(FROM), to: asEpochMillis(FROM + 6 * 24 * HOUR) },
  mode: 'optimize',
});

describe('the order tasks are placed in', () => {
  it('lowest priority first among those that wait for nothing, ties by id; a circle is left out', () => {
    fc.assert(
      fc.property(tasksArb, fc.array(fc.integer({ min: -2, max: 2 }), { minLength: 9, maxLength: 9 }), (tasks, priorities) => {
        const ctx = buildPlacementContext(inputOf(tasks));
        const priority = priorities.slice(0, ctx.planned.length);
        const waits = ctx.schedulable.map((t) => ({ id: t.id, waitsOn: (t.dependencies ?? []).map((d) => d.predecessorId) }));
        const plain = plainOrder(waits, priority);
        expect(placementOrder(ctx.planned, priority).map((i) => ctx.schedulable[i]!.id)).toEqual(plain);

        const placed = placeWithPriority(ctx, priority);
        const circular = placed.unplaceable.filter((u) => u.reason === 'dependency_cycle').map((u) => u.taskId);
        expect(circular).toEqual(ctx.schedulable.map((t) => t.id).filter((id) => !plain.includes(id)).sort());
        // placing them again starts from the same place
        expect(placeWithPriority(ctx, priority)).toEqual(placed);
      }),
      { numRuns: 300 },
    );
  });

  it('the plan returned is never worse than greedy, scores the same outside, and repeats itself', () => {
    fc.assert(
      fc.property(tasksArb, fc.integer({ min: 1, max: 1_000 }), (tasks, seed) => {
        const input = { ...inputOf(tasks), committed: [] };
        const run = () => scheduleOptimize({ ...input, optimize: { iterations: 40, rng: createSeededRng(seed) } });
        const plan = run();
        expect(run()).toEqual(plan);
        expect(scorePlan(plan, input)).toBeGreaterThanOrEqual(scorePlan(scheduleGreedy(input), input));
        expect(scorePlan({ ...plan, proposals: [...plan.proposals].reverse() }, input)).toBeCloseTo(scorePlan(plan, input), 6);
      }),
      { numRuns: 60 },
    );
  });
});
