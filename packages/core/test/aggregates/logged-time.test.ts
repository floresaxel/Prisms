/**
 * Logged time per day and per project per day (Dashboard counter): split-focus
 * shares respected, an entry belongs to the day it started on (after the reset
 * hour), running timers only with `nowMs`.
 */
import { describe, expect, it } from 'vitest';

import { loggedTimeByDay } from '../../src/aggregates/logged-time';
import { loggedMinutesByProject } from '../../src/aggregates/progress';
import { buildTreeIndex } from '../../src/graph/tree';
import { idOf, makeEntry, makeNode } from '../helpers/fixtures';

const UTC = { dayResetHour: 4, timezone: 'UTC' };
/** Minutes after 2026-06-13 10:00 UTC. */
const at = (min: number) => new Date(Date.UTC(2026, 5, 13, 10, min)).toISOString();
let n = 100;
const entry = (task: string, from: number, to: number | null) =>
  makeEntry({ id: idOf(n++), task_id: task, started_at: at(from), ended_at: to === null ? null : at(to) });

const ROADMAP = idOf(1);
const P1 = idOf(2);
const P2 = idOf(3);
const A = idOf(5); // under P1
const B = idOf(6); // under P1
const C = idOf(7); // under P2
const LOOSE = idOf(8); // no project
const GONE = idOf(9); // deleted

const tree = buildTreeIndex([
  makeNode({ id: ROADMAP, node_type: 'roadmap' }),
  makeNode({ id: P1, node_type: 'project', parent_id: ROADMAP }),
  makeNode({ id: P2, node_type: 'project', parent_id: ROADMAP }),
  makeNode({ id: A, node_type: 'task', parent_id: P1 }),
  makeNode({ id: B, node_type: 'task', parent_id: P1 }),
  makeNode({ id: C, node_type: 'task', parent_id: P2 }),
  makeNode({ id: LOOSE, node_type: 'task' }),
  makeNode({ id: GONE, node_type: 'task', parent_id: P1, deleted_at: at(0) }),
]);

describe('loggedTimeByDay', () => {
  it('totals a day and breaks it down by project, most time first, no-project last', () => {
    const days = loggedTimeByDay(tree, [entry(A, 0, 30), entry(B, 40, 70), entry(C, 80, 170), entry(LOOSE, 180, 300)], UTC);
    expect(days).toHaveLength(1);
    expect(days[0]!.date).toBe('2026-06-13');
    expect(days[0]!.totalMinutes).toBeCloseTo(30 + 30 + 90 + 120);
    expect(days[0]!.projects).toEqual([
      { projectId: P2, minutes: 90 },
      { projectId: P1, minutes: 60 },
      { projectId: null, minutes: 120 },
    ]);
  });

  it('counts overlapping timers once: the day total is wall-clock time', () => {
    const [day] = loggedTimeByDay(tree, [entry(A, 0, 60), entry(C, 0, 60)], UTC);
    expect(day!.totalMinutes).toBeCloseTo(60);
    expect(day!.projects.map((p) => p.minutes)).toEqual([30, 30]);
  });

  it('puts an entry on the day it started, before the reset hour counting as the day before', () => {
    // 02:00 UTC on the 14th is before the 04:00 reset → still the 13th
    const late = makeEntry({ id: idOf(500), task_id: A, started_at: '2026-06-14T02:00:00.000Z', ended_at: '2026-06-14T03:00:00.000Z' });
    const next = makeEntry({ id: idOf(501), task_id: A, started_at: '2026-06-14T09:00:00.000Z', ended_at: '2026-06-14T09:45:00.000Z' });
    const days = loggedTimeByDay(tree, [entry(A, 0, 30), late, next], UTC);
    expect(days.map((d) => [d.date, Math.round(d.totalMinutes)])).toEqual([
      ['2026-06-14', 45],
      ['2026-06-13', 90],
    ]);
  });

  it('counts a running timer up to now only when given now', () => {
    const entries = [entry(A, 0, 30), entry(B, 40, null)];
    expect(loggedTimeByDay(tree, entries, UTC)[0]!.totalMinutes).toBeCloseTo(30);
    const now = Date.parse(at(55));
    expect(loggedTimeByDay(tree, entries, UTC, now)[0]!.totalMinutes).toBeCloseTo(45);
  });

  it('ignores deleted and unknown tasks; a day with nothing left is absent', () => {
    expect(loggedTimeByDay(tree, [entry(GONE, 0, 30), entry(idOf(99), 0, 30)], UTC)).toEqual([]);
  });

  it('adds up, across days, to the per-project totals', () => {
    const entries = [entry(A, 0, 30), entry(C, 10, 50), entry(B, 2000, 2060), entry(A, 2030, 2090)];
    const sums = new Map<string, number>();
    for (const d of loggedTimeByDay(tree, entries, UTC)) {
      for (const p of d.projects) if (p.projectId) sums.set(p.projectId, (sums.get(p.projectId) ?? 0) + p.minutes);
    }
    const expected = loggedMinutesByProject(tree, entries);
    expect(sums.get(P1)).toBeCloseTo(expected.get(P1)!);
    expect(sums.get(P2)).toBeCloseTo(expected.get(P2)!);
  });

  it('splits staggered multi-clockin sessions across tasks and totals exact wall-clock time regardless of focus_factor', () => {
    // Hour 0–1: A & B (both under P1); Hour 1–2: A alone; Hour 2–3: B (P1) & C (P2)
    // A = 30 + 60 = 90m, B = 30 + 30 = 60m → P1 = 150m; C = 30m → P2 = 30m; total = 180m (3h)
    const entries = [
      makeEntry({ id: idOf(700), task_id: A, started_at: at(0), ended_at: at(120), focus_factor: 0.5 }),
      makeEntry({ id: idOf(701), task_id: B, started_at: at(0), ended_at: at(60), focus_factor: 0.3 }),
      makeEntry({ id: idOf(702), task_id: B, started_at: at(120), ended_at: at(180), focus_factor: 0.8 }),
      makeEntry({ id: idOf(703), task_id: C, started_at: at(120), ended_at: at(180), focus_factor: 0.6 }),
    ];
    const [day] = loggedTimeByDay(tree, entries, UTC);
    expect(day!.totalMinutes).toBeCloseTo(180);
    expect(day!.projects).toEqual([
      { projectId: P1, minutes: 150 },
      { projectId: P2, minutes: 30 },
    ]);
  });
});
