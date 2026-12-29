/**
 * Clocked time is cut and added up from what was kept of the finished entries. The
 * totals must be those of the plain sweeps in helpers/reference.ts to the last bit
 * (`toEqual` on numbers is exact), in the same order, however the list was asked.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { minutesByDay } from '../../src/aggregates/habit-history';
import { loggedTimeByDay } from '../../src/aggregates/logged-time';
import { consumedMinutesByTask } from '../../src/aggregates/progress';
import { quotaMinutesByPeriod } from '../../src/aggregates/quota';
import { periodStart } from '../../src/aggregates/streaks';
import type { TimeEntry } from '../../src/domain/entities';
import { buildTreeIndex } from '../../src/graph/tree';
import { splitConcurrent, splitEntrySummaries, splitSpans, summarizeSplitSpans } from '../../src/merge/split-focus';
import { mergeTimeEntries } from '../../src/merge/time-entries';
import { bucketDate } from '../../src/time/bucket';
import { asEpochMillis, epochMillisToIso, isoToEpochMillis } from '../../src/time/instant';
import { idOf, makeEntry, makeNode } from '../helpers/fixtures';
import { plainCovered, plainMinutesByBucket, plainMinutesByTask, plainSplit } from '../helpers/reference';

const T0 = Date.UTC(2026, 9, 30, 2); // two days before New York's clocks go back
const MIN = 60_000;
const iso = (ms: number) => epochMillisToIso(asEpochMillis(ms));
const RUNS = { numRuns: 300 };

/** A list of entries as a person (or two offline devices) could leave it, dirty rows included. */
const entriesArb = fc
  .array(
    fc.record({
      id: fc.integer({ min: 1, max: 60 }), // now and then two rows share one
      nudge: fc.constantFrom(0, 0, 0, 1, -1), // ms: touching, overlapping by a hair, or just apart
      task: fc.integer({ min: 1, max: 4 }),
      start: fc.oneof(fc.integer({ min: 0, max: 40 }).map((k) => k * 30 * MIN), fc.integer({ min: 0, max: 3 * 86_400_000 })),
      length: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 12 }).map((k) => k * 30 * MIN), fc.integer({ min: 1, max: 7 * 3_600_000 })),
      open: fc.integer({ min: 0, max: 9 }).map((n) => n === 0),
      deleted: fc.integer({ min: 0, max: 14 }).map((n) => n === 0),
      focus: fc.constantFrom(null, null, 1, 0.7, 0.3, 0),
    }),
    { maxLength: 14 },
  )
  .map((rows): TimeEntry[] =>
    rows.map((r) =>
      makeEntry({
        id: idOf(r.id),
        task_id: idOf(100 + r.task),
        started_at: iso(T0 + r.start + r.nudge),
        ended_at: r.open ? null : iso(T0 + r.start + r.length),
        deleted_at: r.deleted ? iso(T0) : null,
        focus_factor: r.focus,
      }),
    ),
  );
/** The instants a live display asks about, one after the other, over the same list. */
const ticksArb = fc.array(fc.option(fc.integer({ min: -3_600_000, max: 5 * 86_400_000 }), { nil: undefined }), { minLength: 1, maxLength: 5 });

describe('split focus from the parts kept of a list', () => {
  it('gives the pieces of one sweep over everything, whatever was asked before', () => {
    fc.assert(
      fc.property(entriesArb, ticksArb, (entries, ticks) => {
        for (const tick of ticks) {
          const nowMs = tick === undefined ? undefined : T0 + tick;
          const plain = plainSplit(entries, nowMs);
          expect(splitConcurrent(entries, nowMs)).toEqual(
            plain.map((p) => ({ ...p.entry, started_at: iso(p.start), ended_at: iso(p.end), share: p.share })),
          );
          expect([...consumedMinutesByTask(entries, nowMs)]).toEqual([...plainMinutesByTask(entries, nowMs)]);
          for (const [id, summary] of splitEntrySummaries(entries, nowMs)) {
            const own = plain.filter((p) => p.entry.id === id);
            expect(summary.minutes).toBe(own.reduce((ms, p) => ms + (p.end - p.start) * p.share, 0) / MIN);
            expect(summary.split).toBe(own.some((p) => p.share < 1));
          }
        }
      }),
      RUNS,
    );
  });

  it('a running timer shares the one millisecond it overlaps the last finished one, tick after tick', () => {
    const entries = [
      makeEntry({ id: idOf(1), task_id: idOf(101), started_at: iso(T0), ended_at: iso(T0 + 60 * MIN) }),
      makeEntry({ id: idOf(2), task_id: idOf(102), started_at: iso(T0 + 60 * MIN - 1) }),
    ];
    for (const nowMs of [T0 + 61 * MIN, T0 + 62 * MIN, T0 + 60 * MIN - 1]) {
      expect(splitConcurrent(entries, nowMs).map((p) => [p.id, p.started_at, p.ended_at, p.share])).toEqual(
        plainSplit(entries, nowMs).map((p) => [p.entry.id, iso(p.start), iso(p.end), p.share]),
      );
    }
    expect(splitConcurrent(entries, T0 + 61 * MIN)).toHaveLength(4);
  });

  it('spans given in ms are cut the same, and a part of them keeps its pieces and their order', () => {
    fc.assert(
      fc.property(entriesArb, fc.integer({ min: 0, max: 5 }), (entries, first) => {
        const closed = entries.filter((e) => e.ended_at !== null && e.deleted_at === null).map((e, i) => ({ ...e, id: idOf(i) }));
        const spans = closed.map((e) => ({ id: e.id, task_id: e.task_id, startMs: isoToEpochMillis(e.started_at), endMs: isoToEpochMillis(e.ended_at!), focus_factor: e.focus_factor }));
        const plain = plainSplit(closed).map((p) => ({ id: p.entry.id, task_id: p.entry.task_id, startMs: p.start, endMs: p.end, share: p.share, focus: p.entry.focus_factor ?? 1 }));
        expect(splitSpans(spans)).toEqual(plain);

        const mine = spans.filter((s) => s.endMs > s.startMs).slice(first, first + 3);
        if (mine.length === 0) return;
        const from = Math.min(...mine.map((s) => s.startMs));
        const to = Math.max(...mine.map((s) => s.endMs));
        const ids = new Set(mine.map((s) => s.id));
        const near = spans.filter((s) => s.startMs < to && s.endMs > from);
        const part = summarizeSplitSpans(near, spans.some((s) => s.endMs > to && s.endMs > s.startMs));
        expect(part.fragments.filter((f) => ids.has(f.id))).toEqual(plain.filter((f) => ids.has(f.id)));
        const whole = summarizeSplitSpans(spans);
        for (const id of ids) expect(part.byEntry.get(id)).toEqual(whole.byEntry.get(id));
      }),
      RUNS,
    );
  });
});

describe('overlapping time counted once', () => {
  it('mergeTimeEntries adds up as a sweep over every start and end', () => {
    fc.assert(
      fc.property(entriesArb, fc.constantFrom(undefined, 0.5, 1 / 3), (entries, share) => {
        const closed = entries.filter((e) => e.ended_at !== null && e.ended_at > e.started_at);
        const pieces = closed.map((e) => ({ start: isoToEpochMillis(e.started_at), end: isoToEpochMillis(e.ended_at!), focus: e.focus_factor ?? 1 }));
        const union = mergeTimeEntries(entries.map((e) => ({ ...e, ...(share === undefined ? {} : { share }) })));
        expect(union.rawMinutes).toBe(plainCovered(pieces.map((p) => ({ ...p, weight: share ?? 1 }))));
        expect(union.effectiveMinutes).toBe(plainCovered(pieces.map((p) => ({ ...p, weight: p.focus * (share ?? 1) }))));
        for (let i = 1; i < union.segments.length; i += 1) expect(union.segments[i]!.start > union.segments[i - 1]!.end).toBe(true);
      }),
      RUNS,
    );
  });
});

describe('minutes per day and per period', () => {
  const settings = fc.record({
    day_reset_hour: fc.constantFrom(0, 4, 23),
    timezone: fc.constantFrom('America/New_York', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'UTC'),
  });
  const TASKS = new Set([idOf(101), idOf(103)]);

  it('an entry counts whole on the day it starts, shares and overlaps taken into account', () => {
    fc.assert(
      fc.property(entriesArb, settings, fc.option(fc.integer({ min: 0, max: 4 * 86_400_000 }), { nil: undefined }), (entries, s, tick) => {
        const nowMs = tick === undefined ? undefined : T0 + tick;
        const dayOf = (ms: number) => bucketDate(asEpochMillis(ms), s.day_reset_hour, s.timezone);
        const perDay = [...plainMinutesByBucket(entries, TASKS, dayOf, nowMs)];
        expect([...minutesByDay(TASKS, entries, s, nowMs)]).toEqual(perDay.filter(([, minutes]) => minutes > 0));
        for (const mode of ['daily', 'weekly', 'monthly'] as const) {
          expect([...quotaMinutesByPeriod(TASKS, entries, mode, s, nowMs)]).toEqual([...plainMinutesByBucket(entries, TASKS, (ms) => periodStart(dayOf(ms), mode), nowMs)]);
        }

        // the Dashboard's counter: the same days, over every task the tree knows
        const tree = buildTreeIndex([
          makeNode({ id: idOf(100), node_type: 'project' }),
          makeNode({ id: idOf(101), node_type: 'task', parent_id: idOf(100) }),
          makeNode({ id: idOf(103), node_type: 'task' }),
        ]);
        const days = loggedTimeByDay(tree, entries, { dayResetHour: s.day_reset_hour, timezone: s.timezone }, nowMs);
        expect(days.map((d) => [d.date, d.totalMinutes])).toEqual(perDay.filter(([, m]) => m > 0).sort((a, b) => (a[0] < b[0] ? 1 : -1)));
      }),
      RUNS,
    );
  });
});
