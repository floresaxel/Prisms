/**
 * Habit history (Dashboard habit review): per-day minutes / done / progress
 * and the range stats (completion rate per streak period, average time).
 */
import { describe, expect, it } from 'vitest';

import { habitHistory, minutesByDay } from '../../src/aggregates/habit-history';
import { asEpochMillis } from '../../src/time/instant';
import { idOf, makeEntry, makeHabit, makeHabitCompletion, makeNode } from '../helpers/fixtures';

const SETTINGS = { day_reset_hour: 4, timezone: 'UTC' };
const at = (day: number, h: number, m = 0) => new Date(Date.UTC(2026, 5, day, h, m)).toISOString();
const ms = (day: number, h: number, m = 0) => asEpochMillis(Date.UTC(2026, 5, day, h, m));

const V = idOf(1);
const P = idOf(2);
const T = idOf(3);
const nodes = [
  makeNode({ id: V, node_type: 'vision' }),
  makeNode({ id: P, node_type: 'project', parent_id: V }),
  makeNode({ id: T, node_type: 'task', parent_id: P }),
];
let n = 100;
const entry = (task: string, s: string, e: string | null) => makeEntry({ id: idOf(n++), task_id: task, started_at: s, ended_at: e });

describe('habitHistory', () => {
  it('daily quota: done when the day reaches the quota, progress is the share, today is pending', () => {
    // created Jun 1 midday (the fixture's 00:00 UTC buckets to May 31 at a 04:00 reset)
    const habit = makeHabit({ id: idOf(50), vision_id: V, streak_mode: 'daily', quota_node_id: P, quota_minutes: 60, created_at: at(1, 12) });
    const entries = [
      entry(T, at(1, 9), at(1, 10)), // 60 → done
      entry(T, at(2, 9), at(2, 9, 30)), // 30 → half
      entry(T, at(4, 9), at(4, 9, 15)), // today, 15 so far
    ];
    const h = habitHistory(habit, { completions: [], nodes, entries, settings: SETTINGS }, '2026-05-30', '2026-06-10', ms(4, 12));
    expect(h.days.map((d) => d.date)).toEqual(['2026-05-30', '2026-05-31', '2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04']);
    expect(h.days[0]!.active).toBe(false); // before the habit existed
    expect(h.days[1]!.active).toBe(false);
    expect(h.days[2]).toMatchObject({ done: true, progress: 1, minutes: 60 });
    expect(h.days[3]!.progress).toBeCloseTo(0.5);
    expect(h.days[5]!.done).toBe(false);
    // Jun 1 met, Jun 2 + 3 missed, Jun 4 pending → 1 of 3
    expect(h.stats).toMatchObject({ periods: 3, satisfiedPeriods: 1, doneDays: 1, activeDays: 4 });
    expect(h.stats.rate).toBeCloseTo(1 / 3);
    expect(h.stats.totalMinutes).toBeCloseTo(105);
    expect(h.stats.avgMinutesPerDay).toBeCloseTo(105 / 4);
  });

  it('weekly quota: the day the running total crosses is the done day; the week is satisfied', () => {
    const habit = makeHabit({ id: idOf(51), vision_id: V, streak_mode: 'weekly', rrule: 'FREQ=WEEKLY', quota_node_id: V, quota_minutes: 90 });
    const entries = [entry(T, at(1, 9), at(1, 10)), entry(T, at(3, 9), at(3, 10))]; // 60 Mon, 60 Wed → crossed Wed
    const h = habitHistory(habit, { completions: [], nodes, entries, settings: SETTINGS }, '2026-06-01', '2026-06-14', ms(10, 12));
    expect(h.days.filter((d) => d.done).map((d) => d.date)).toEqual(['2026-06-03']);
    // week of Jun 1 satisfied; week of Jun 8 is current and unmet → pending
    expect(h.stats).toMatchObject({ periods: 1, satisfiedPeriods: 1, rate: 1 });
  });

  it('check-off habit: completions and a reached daily target both count as done', () => {
    const habit = makeHabit({ id: idOf(52), vision_id: V, streak_mode: 'daily', daily_target_minutes: 20 });
    const practice = makeNode({ id: idOf(60), node_type: 'task', habit_id: habit.id });
    const entries = [entry(practice.id, at(2, 9), at(2, 9, 25))];
    const completions = [makeHabitCompletion({ id: idOf(70), habit_id: habit.id, occurrence_date: '2026-06-01' })];
    const h = habitHistory(habit, { completions, nodes: [...nodes, practice], entries, settings: SETTINGS }, '2026-06-01', '2026-06-03', ms(3, 12));
    expect(h.days.map((d) => d.done)).toEqual([true, true, false]);
    expect(h.stats.rate).toBe(1); // Jun 3 is today and pending
  });

  it('checkedAt: the earliest live check-off of the day; null for a day met only by the clock', () => {
    const habit = makeHabit({ id: idOf(53), vision_id: V, streak_mode: 'daily', daily_target_minutes: 20 });
    const practice = makeNode({ id: idOf(61), node_type: 'task', habit_id: habit.id });
    const entries = [entry(practice.id, at(2, 9), at(2, 9, 25))];
    const completions = [
      makeHabitCompletion({ id: idOf(71), habit_id: habit.id, occurrence_date: '2026-06-01', completed_at: at(1, 21, 40) }),
      makeHabitCompletion({ id: idOf(72), habit_id: habit.id, occurrence_date: '2026-06-01', completed_at: at(1, 8, 5) }),
      makeHabitCompletion({ id: idOf(73), habit_id: habit.id, occurrence_date: '2026-06-03', completed_at: at(3, 7), deleted_at: at(3, 8) }),
    ];
    const h = habitHistory(habit, { completions, nodes: [...nodes, practice], entries, settings: SETTINGS }, '2026-06-01', '2026-06-03', ms(3, 12));
    expect(h.days.map((d) => d.checkedAt)).toEqual([at(1, 8, 5), null, null]);
  });
});

describe('minutesByDay', () => {
  it('files an entry under the day it started (after the reset hour)', () => {
    const m = minutesByDay(new Set([T]), [entry(T, at(2, 2), at(2, 3))], SETTINGS);
    expect([...m.keys()]).toEqual(['2026-06-01']);
  });
});
