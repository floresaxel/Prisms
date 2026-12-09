/**
 * Split focus: while timers on N tasks overlap, each task is credited 1/N of
 * that time — derived from the entries' start/stop times, so the numbers flow
 * through every aggregate (progress, practice, today) without stored weights.
 */
import { describe, expect, it } from 'vitest';

import { canonicalProgress } from '../../src/aggregates/progress';
import { canonicalPractice } from '../../src/aggregates/practice';
import { habitTodayMinutes } from '../../src/aggregates/today';
import { splitConcurrent, splitEntrySummaries } from '../../src/merge/split-focus';
import { mergeTimeEntries } from '../../src/merge/time-entries';
import { isoToEpochMillis } from '../../src/time/instant';
import { idOf, makeEntry, makeNode } from '../helpers/fixtures';

const A = idOf(1);
const B = idOf(2);
const C = idOf(3);
const at = (min: number) => new Date(Date.UTC(2026, 5, 13, 10, min)).toISOString();
const entry = (n: number, task: string, from: number, to: number | null, extra: object = {}) =>
  makeEntry({ id: idOf(100 + n), task_id: task, started_at: at(from), ended_at: to === null ? null : at(to), ...extra });
const task = (id: string) => makeNode({ id, node_type: 'task', estimate_minutes: 60 });
const minutesFor = (id: string, entries: ReturnType<typeof entry>[]) => canonicalProgress(task(id), entries).consumedMinutes;

describe('splitConcurrent + aggregates', () => {
  it('a lone timer is untouched (share 1, same timestamps)', () => {
    const e = entry(1, A, 0, 30);
    const [frag] = splitConcurrent([e]);
    expect(frag).toMatchObject({ id: e.id, started_at: e.started_at, ended_at: e.ended_at, share: 1 });
    expect(minutesFor(A, [e])).toBe(30);
  });

  it('two tasks fully overlapping split 50/50', () => {
    const entries = [entry(1, A, 0, 30), entry(2, B, 0, 30)];
    expect(minutesFor(A, entries)).toBe(15);
    expect(minutesFor(B, entries)).toBe(15);
  });

  it('partial overlap: alone at full rate, together at half', () => {
    // A 0–30, B 10–40 → A: 10 + 20/2 = 20; B: 20/2 + 10 = 20
    const entries = [entry(1, A, 0, 30), entry(2, B, 10, 40)];
    expect(minutesFor(A, entries)).toBe(20);
    expect(minutesFor(B, entries)).toBe(20);
  });

  it('three tasks: thirds while all run, halves while two do', () => {
    // A 0–60; B 0–30; C 0–30 → A: 30/3 + 30 = 40; B and C: 10 each
    const entries = [entry(1, A, 0, 60), entry(2, B, 0, 30), entry(3, C, 0, 30)];
    expect(minutesFor(A, entries)).toBeCloseTo(40);
    expect(minutesFor(B, entries)).toBeCloseTo(10);
    expect(minutesFor(C, entries)).toBeCloseTo(10);
  });

  it('the credited minutes always add up to the wall-clock time worked', () => {
    const entries = [entry(1, A, 0, 45), entry(2, B, 5, 20), entry(3, C, 15, 50)];
    const total = [A, B, C].reduce((s, id) => s + minutesFor(id, entries), 0);
    const wall = mergeTimeEntries(entries).rawMinutes; // union of all spans, unsplit
    expect(total).toBeCloseTo(wall);
    expect(wall).toBe(50);
  });

  it('two entries on the SAME task (offline double clock-in) are one task, not a split', () => {
    const entries = [entry(1, A, 0, 30), entry(2, A, 0, 30)];
    expect(minutesFor(A, entries)).toBe(30);
  });

  it('deleted entries and running timers are left out of the facts', () => {
    const entries = [entry(1, A, 0, 30), entry(2, B, 0, 30, { deleted_at: at(31) }), entry(3, C, 0, null)];
    expect(minutesFor(A, entries)).toBe(30);
  });

  it('with nowMs, running timers count up to now and split with each other', () => {
    const entries = [entry(1, A, 0, null), entry(2, B, 0, null)];
    const now = isoToEpochMillis(at(20));
    const frags = splitConcurrent(entries, now);
    expect(frags.every((f) => f.share === 0.5)).toBe(true);
    expect(habitTodayMinutes(entries, new Set([A]), '2026-06-13', 0, 'UTC', now)).toBeCloseTo(10);
  });

  it('practice hours use the split share', () => {
    const habit = { id: idOf(50), level_thresholds_hours: [1] } as Parameters<typeof canonicalPractice>[0];
    const practiceTask = makeNode({ id: A, node_type: 'task', habit_id: habit.id });
    const entries = [entry(1, A, 0, 60), entry(2, B, 0, 60)];
    expect(canonicalPractice(habit, [practiceTask], entries).minutes).toBeCloseTo(30);
  });

  it('staggered multi-clockin: A&B 1h, A alone 1h, then B&C 1h (A off) totals 3h with only overlapping portions split', () => {
    const eA = entry(1, A, 0, 120); // 0–60 with B (30m) + 60–120 alone (60m) = 90m
    const eB1 = entry(2, B, 0, 60); // 0–60 with A = 30m
    const eB2 = entry(3, B, 120, 180); // 120–180 with C = 30m
    const eC = entry(4, C, 120, 180); // 120–180 with B = 30m
    const entries = [eA, eB1, eB2, eC];

    expect(minutesFor(A, entries)).toBeCloseTo(90);
    expect(minutesFor(B, entries)).toBeCloseTo(60);
    expect(minutesFor(C, entries)).toBeCloseTo(30);
    expect(minutesFor(A, entries) + minutesFor(B, entries) + minutesFor(C, entries)).toBeCloseTo(180);

    const summaries = splitEntrySummaries(entries);
    expect(summaries.get(eA.id)).toEqual({ minutes: 90, effectiveMinutes: 90, wallMinutes: 120, split: true });
    expect(summaries.get(eB1.id)).toEqual({ minutes: 30, effectiveMinutes: 30, wallMinutes: 60, split: true });
    expect(summaries.get(eB2.id)).toEqual({ minutes: 30, effectiveMinutes: 30, wallMinutes: 60, split: true });
    expect(summaries.get(eC.id)).toEqual({ minutes: 30, effectiveMinutes: 30, wallMinutes: 60, split: true });
  });

  it('split calculation ignores focus_factor, then focus_factor multiplies counted time separately', () => {
    const solo = entry(1, A, 0, 60, { focus_factor: 0.5 });
    const overlapA = entry(2, A, 120, 240, { focus_factor: 0.4 });
    const overlapB = entry(3, B, 120, 180, { focus_factor: 0.8 });
    const entries = [solo, overlapA, overlapB];

    const summaries = splitEntrySummaries(entries);
    expect(summaries.get(solo.id)).toEqual({ minutes: 60, effectiveMinutes: 30, wallMinutes: 60, split: false });
    expect(summaries.get(overlapA.id)).toEqual({ minutes: 90, effectiveMinutes: 36, wallMinutes: 120, split: true });
    expect(summaries.get(overlapB.id)).toEqual({ minutes: 30, effectiveMinutes: 24, wallMinutes: 60, split: true });
    // counted totals apply focus_factor on top of the split-calculated session time
    expect(minutesFor(A, entries)).toBeCloseTo(66); // 60*0.5 + 90*0.4
    expect(minutesFor(B, entries)).toBeCloseTo(24); // 30*0.8

    const habit = { id: idOf(51), level_thresholds_hours: [1] } as Parameters<typeof canonicalPractice>[0];
    const practiceTask = makeNode({ id: A, node_type: 'task', habit_id: habit.id });
    expect(canonicalPractice(habit, [practiceTask], entries).minutes).toBeCloseTo(66);

    // Same-task offline double clock-in is not a cross-task split
    const dup1 = entry(4, A, 0, 30);
    const dup2 = entry(5, A, 0, 30);
    expect(splitEntrySummaries([dup1, dup2]).get(dup1.id)?.split).toBe(false);
  });
});
