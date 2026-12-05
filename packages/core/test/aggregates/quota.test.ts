/**
 * Time-quota habits: minutes clocked under a vision / project per streak
 * period; the streak follows the clock, the current period is pending.
 */
import { describe, expect, it } from 'vitest';

import { canonicalQuota, quotaStreak } from '../../src/aggregates/quota';
import { canonicalStreak } from '../../src/aggregates/streaks';
import { checkHabitQuotaNode } from '../../src/commands/invariants';
import { habitCreateSchema, habitUpdateSchema } from '../../src/commands/payloads';
import { buildTreeIndex } from '../../src/graph/tree';
import { asEpochMillis } from '../../src/time/instant';
import { idOf, makeEntry, makeHabit, makeNode } from '../helpers/fixtures';

const SETTINGS = { day_reset_hour: 4, timezone: 'UTC' };
/** 2026-06-DD hh:mm UTC (2026-06-01 is a Monday; the habit is created then). */
const at = (day: number, h: number, m = 0) => new Date(Date.UTC(2026, 5, day, h, m)).toISOString();
const ms = (day: number, h: number, m = 0) => asEpochMillis(Date.UTC(2026, 5, day, h, m));

const V = idOf(1);
const R = idOf(2);
const P1 = idOf(3);
const P2 = idOf(4);
const T1 = idOf(5); // under P1
const T2 = idOf(6); // under P2
const OTHER_V = idOf(7);
const P3 = idOf(8);
const T3 = idOf(9); // under the other vision
const nodes = [
  makeNode({ id: V, node_type: 'vision' }),
  makeNode({ id: R, node_type: 'roadmap', parent_id: V }),
  makeNode({ id: P1, node_type: 'project', parent_id: R }),
  makeNode({ id: P2, node_type: 'project', parent_id: R }),
  makeNode({ id: T1, node_type: 'task', parent_id: P1 }),
  makeNode({ id: T2, node_type: 'task', parent_id: P2 }),
  makeNode({ id: OTHER_V, node_type: 'vision' }),
  makeNode({ id: P3, node_type: 'project', parent_id: OTHER_V }),
  makeNode({ id: T3, node_type: 'task', parent_id: P3 }),
];

let n = 100;
const entry = (task: string, startIso: string, endIso: string | null) =>
  makeEntry({ id: idOf(n++), task_id: task, started_at: startIso, ended_at: endIso });

const daily = (nodeId: string, minutes: number) =>
  makeHabit({ id: idOf(50), vision_id: V, streak_mode: 'daily', rrule: 'FREQ=DAILY', quota_node_id: nodeId, quota_minutes: minutes });

describe('quota habits', () => {
  it('counts the whole vision subtree, meets the quota per day, and keeps today pending', () => {
    const habit = daily(V, 30);
    const entries = [
      entry(T1, at(1, 9), at(1, 9, 40)), // Jun 1: 40 m → met
      entry(T2, at(2, 9), at(2, 9, 20)), // Jun 2: 20 m → missed
      entry(T3, at(2, 10), at(2, 11)), //   other vision: never counts
      entry(T1, at(3, 9), at(3, 9, 20)), // Jun 3: 20 + 15 across two projects → met
      entry(T2, at(3, 10), at(3, 10, 15)),
      entry(T1, at(4, 11, 50), null), //   Jun 4: running since 11:50
    ];
    const now = ms(4, 12);
    const streak = quotaStreak(habit, nodes, entries, SETTINGS, now);
    expect(streak).toEqual({ current: 1, longest: 1, priorRun: 1, computedThrough: '2026-06-04' });

    const live = canonicalQuota(habit, nodes, entries, SETTINGS, now)!;
    expect(live.periodStart).toBe('2026-06-04');
    expect(live.minutes).toBeCloseTo(10);
    expect(live.fill).toBeCloseTo(1 / 3);
    expect(live.met).toBe(false);
    expect(live.streak.current).toBe(1);

    // 25 more minutes of the running timer meets today → the flame moves live
    const later = canonicalQuota(habit, nodes, entries, SETTINGS, ms(4, 12, 25))!;
    expect(later.met).toBe(true);
    expect(later.fill).toBe(1);
    expect(later.streak.current).toBe(2);
  });

  it('a project quota ignores sibling projects', () => {
    const habit = daily(P1, 30);
    const entries = [entry(T2, at(1, 9), at(1, 10))];
    expect(canonicalQuota(habit, nodes, entries, SETTINGS, ms(1, 12))!.minutes).toBe(0);
  });

  it('weekly quota sums the Monday-start week; a missed week breaks the run', () => {
    const habit = makeHabit({ id: idOf(51), vision_id: V, streak_mode: 'weekly', rrule: 'FREQ=WEEKLY', quota_node_id: V, quota_minutes: 60 });
    const entries = [
      entry(T1, at(1, 9), at(1, 9, 30)), // week of Jun 1: 30 + 30 → met
      entry(T2, at(5, 9), at(5, 9, 30)),
      entry(T1, at(9, 9), at(9, 9, 10)), // week of Jun 8: 10 → missed
      entry(T1, at(15, 9), at(15, 10)), // week of Jun 15: 60 → met
    ];
    const streak = quotaStreak(habit, nodes, entries, SETTINGS, ms(17, 12));
    expect(streak.current).toBe(1);
    expect(streak.longest).toBe(1);
    expect(streak.priorRun).toBe(0);
  });

  it('canonicalStreak routes quota habits to the clock (check-offs do not count)', () => {
    const habit = daily(V, 30);
    const entries = [entry(T1, at(1, 9), at(1, 10))];
    const s = canonicalStreak({ habit, completions: [], nodes, time_entries: entries, settings: SETTINGS }, ms(2, 12));
    expect(s.current).toBe(1);
  });

  it('a habit without a quota has no quota view', () => {
    const habit = makeHabit({ id: idOf(52), vision_id: V });
    expect(canonicalQuota(habit, nodes, [], SETTINGS, ms(1, 12))).toBeNull();
  });
});

describe('quota node invariant', () => {
  const tree = buildTreeIndex(nodes);
  it('accepts the vision itself or a project inside it', () => {
    expect(checkHabitQuotaNode(tree, V, V).ok).toBe(true);
    expect(checkHabitQuotaNode(tree, V, P1).ok).toBe(true);
  });
  it('rejects another vision, a project outside it, a task, or an unknown node', () => {
    expect(checkHabitQuotaNode(tree, V, OTHER_V).ok).toBe(false);
    expect(checkHabitQuotaNode(tree, V, P3).ok).toBe(false);
    expect(checkHabitQuotaNode(tree, V, T1).ok).toBe(false);
    expect(checkHabitQuotaNode(tree, V, idOf(999)).ok).toBe(false);
  });
});

describe('quota payloads', () => {
  const base = { id: idOf(60), vision_id: V, title: 'Deep work', rrule: 'FREQ=DAILY', streak_mode: 'daily' as const };
  it('needs the node and the minutes together', () => {
    expect(habitCreateSchema.safeParse({ ...base, quota_node_id: P1, quota_minutes: 90 }).success).toBe(true);
    expect(habitCreateSchema.safeParse({ ...base, quota_node_id: P1 }).success).toBe(false);
    expect(habitCreateSchema.safeParse({ ...base, quota_minutes: 90 }).success).toBe(false);
    expect(habitCreateSchema.safeParse({ ...base, quota_node_id: P1, quota_minutes: 0 }).success).toBe(false);
  });
  it('clears both at once', () => {
    expect(habitUpdateSchema.safeParse({ id: idOf(60), quota_node_id: null, quota_minutes: null }).success).toBe(true);
    expect(habitUpdateSchema.safeParse({ id: idOf(60), quota_node_id: null, quota_minutes: 30 }).success).toBe(false);
  });
});
