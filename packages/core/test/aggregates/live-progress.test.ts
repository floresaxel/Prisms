/**
 * `canonicalProgress` with `nowMs`: the session running on a task counts as
 * logged up to now, so a task you are clocked into reads as started; without
 * it the open session is left out, as every aggregate does.
 */
import { describe, expect, it } from 'vitest';

import { canonicalProgress } from '../../src/aggregates/progress';
import { idOf, makeEntry, makeNode } from '../helpers/fixtures';

const atMs = (min: number) => Date.UTC(2026, 5, 13, 10, min);
const at = (min: number) => new Date(atMs(min)).toISOString();
let n = 100;
const entry = (task: string, from: number, to: number | null) =>
  makeEntry({ id: idOf(n++), task_id: task, started_at: at(from), ended_at: to === null ? null : at(to) });

const A = idOf(1);
const B = idOf(2);
const taskA = makeNode({ id: A, node_type: 'task', estimate_minutes: 60 });

describe('canonicalProgress with a running session', () => {
  it('counts the running session up to now', () => {
    const entries = [entry(A, 0, 15), entry(A, 20, null)];
    const live = canonicalProgress(taskA, entries, atMs(50));
    expect(live.consumedMinutes).toBe(15 + 30);
    expect(live.percent).toBe(75);
  });

  it('leaves it out without now', () => {
    expect(canonicalProgress(taskA, [entry(A, 20, null)]).consumedMinutes).toBe(0);
  });

  it('shares the running time with another running task (split focus)', () => {
    const entries = [entry(A, 0, null), entry(B, 0, null)];
    expect(canonicalProgress(taskA, entries, atMs(40)).consumedMinutes).toBe(20);
  });

  it('follows the clock on the same entry list (the live sweep is not stale-cached)', () => {
    const entries = [entry(A, 0, null)];
    expect(canonicalProgress(taskA, entries, atMs(10)).consumedMinutes).toBe(10);
    expect(canonicalProgress(taskA, entries, atMs(25)).consumedMinutes).toBe(25);
    expect(canonicalProgress(taskA, entries).consumedMinutes).toBe(0);
  });
});
