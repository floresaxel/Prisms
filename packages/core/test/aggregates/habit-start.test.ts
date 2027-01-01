/**
 * A habit's first day (`starts_on`): given one, everything counts from it instead of
 * from the day the habit was made; given none, nothing changes. And "every week"
 * (month…) names no day, so a start on another weekday never moves which day counts.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { habitHistory } from '../../src/aggregates/habit-history';
import { MAX_OCCURRENCES } from '../../src/aggregates/occurrences';
import { canonicalQuota, quotaStreak } from '../../src/aggregates/quota';
import { canonicalStreak, habitCreatedOn, habitStartDate, incrementalStreak, periodStart } from '../../src/aggregates/streaks';
import { HABIT_STARTS_MIN, habitCreateSchema, habitUpdateSchema } from '../../src/commands/payloads';
import type { Habit } from '../../src/domain/entities';
import { addDays } from '../../src/time/dates';
import { asEpochMillis } from '../../src/time/instant';
import { idOf, makeEntry, makeHabit, makeHabitCompletion, makeNode } from '../helpers/fixtures';

const SETTINGS = { day_reset_hour: 4, timezone: 'UTC' };
const noon = (day: string) => asEpochMillis(Date.parse(`${day}T12:00:00.000Z`));
let n = 1000;
const checks = (habit: Habit, days: readonly string[]) => days.map((d) => makeHabitCompletion({ id: idOf(n++), habit_id: habit.id, occurrence_date: d }));
/** Made on Monday 2026-06-15. */
const habitOf = (over: Partial<Habit> = {}) => makeHabit({ id: idOf(1), vision_id: idOf(2), created_at: '2026-06-15T12:00:00.000Z', ...over });
const streak = (habit: Habit, days: readonly string[], on: string) => canonicalStreak({ habit, completions: checks(habit, days), settings: SETTINGS }, noon(on));

describe('the first day of a habit', () => {
  it('is the day it was made, unless it was given one', () => {
    expect(habitStartDate(habitOf(), SETTINGS)).toBe('2026-06-15');
    expect(habitStartDate(habitOf({ starts_on: '2026-06-10' }), SETTINGS)).toBe('2026-06-10');
    expect(habitStartDate(habitOf({ starts_on: '2026-06-20' }), SETTINGS)).toBe('2026-06-20');
    expect(habitCreatedOn(habitOf({ starts_on: '2026-06-10' }), SETTINGS)).toBe('2026-06-15');
  });

  it('days kept before it was made count once it starts there', () => {
    const kept = ['2026-06-12', '2026-06-13', '2026-06-14', '2026-06-15', '2026-06-16'];
    expect(streak(habitOf(), kept, '2026-06-16')).toMatchObject({ current: 2, longest: 2 });
    expect(streak(habitOf({ starts_on: '2026-06-12' }), kept, '2026-06-16')).toMatchObject({ current: 5, longest: 5 });
    // and so do the days that were missed: it was a habit then
    expect(streak(habitOf({ starts_on: '2026-06-10' }), ['2026-06-10', ...kept], '2026-06-16')).toMatchObject({ current: 5, longest: 5 });
  });

  it('a later first day leaves the check-offs before it out, and moving it back brings them in again', () => {
    const kept = ['2026-06-15', '2026-06-16', '2026-06-17', '2026-06-18'];
    expect(streak(habitOf({ starts_on: '2026-06-17' }), kept, '2026-06-18').longest).toBe(2);
    expect(streak(habitOf({ starts_on: null }), kept, '2026-06-18').longest).toBe(4);
  });

  it('the history opens those days: active, done, and in the completion rate', () => {
    const habit = habitOf({ starts_on: '2026-06-12' });
    const inputs = { completions: checks(habit, ['2026-06-12', '2026-06-14']), nodes: [], entries: [], settings: SETTINGS };
    const { days, stats } = habitHistory(habit, inputs, '2026-06-10', '2026-06-15', noon('2026-06-15'));
    expect(days.map((d) => [d.date.slice(8), d.active, d.done])).toEqual([['10', false, false], ['11', false, false], ['12', true, true], ['13', true, false], ['14', true, true], ['15', true, false]]);
    expect(stats).toMatchObject({ periods: 3, satisfiedPeriods: 2, activeDays: 4 }); // today is pending
  });

  it('a time goal counts what was clocked since, too', () => {
    const [vision, task] = [makeNode({ id: idOf(2), node_type: 'vision' }), makeNode({ id: idOf(3), node_type: 'task', parent_id: idOf(2) })];
    const entries = ['2026-06-01', '2026-06-08', '2026-06-15'].map((d, i) => makeEntry({ id: idOf(20 + i), task_id: task.id, started_at: `${d}T10:00:00.000Z`, ended_at: `${d}T11:00:00.000Z` }));
    const goal = (starts_on: string | null) => canonicalQuota(habitOf({ streak_mode: 'weekly', rrule: 'FREQ=WEEKLY', quota_node_id: vision.id, quota_minutes: 60, starts_on }), [vision, task], entries, SETTINGS, noon('2026-06-16'))!.streak;
    expect(goal(null)).toMatchObject({ current: 1, longest: 1 });
    expect(goal('2026-06-01')).toMatchObject({ current: 3, longest: 3 });
  });

  it('a start long ago still reads the last days, not the first ones', () => {
    const start = addDays('2026-06-16', -(MAX_OCCURRENCES + 500));
    expect(streak(habitOf({ starts_on: start }), ['2026-06-14', '2026-06-15', '2026-06-16'], '2026-06-16').current).toBe(3);
    expect(streak(habitOf({ starts_on: HABIT_STARTS_MIN }), ['2026-06-15', '2026-06-16'], '2026-06-16').current).toBe(2);
  });
});

describe('once a week, a month, a quarter, a year: on whatever day', () => {
  it('a week is kept by a check-off on any day of it', () => {
    const weekly = habitOf({ streak_mode: 'weekly', rrule: 'FREQ=WEEKLY' }); // made on a Monday
    expect(streak(weekly, ['2026-06-19', '2026-06-24', '2026-07-05'], '2026-07-05')).toMatchObject({ current: 3, longest: 3 });
    // this week is pending until it is over; a week with none breaks it
    expect(streak(weekly, ['2026-06-19', '2026-06-24'], '2026-07-01').current).toBe(2);
    expect(streak(weekly, ['2026-06-19', '2026-07-01'], '2026-07-01')).toMatchObject({ current: 1, longest: 1 });
  });

  it('moving the start to another weekday keeps the streak there is, and adds to it', () => {
    const kept = ['2026-06-15', '2026-06-22', '2026-06-29']; // Mondays, as it was made
    const weekly = (starts_on: string | null) => habitOf({ streak_mode: 'weekly', rrule: 'FREQ=WEEKLY', starts_on });
    expect(streak(weekly(null), kept, '2026-06-30').current).toBe(3);
    expect(streak(weekly('2026-06-04'), ['2026-06-05', '2026-06-11', ...kept], '2026-06-30').current).toBe(5);
  });

  it('months of every length, and longer periods', () => {
    const from31st = habitOf({ streak_mode: 'monthly', rrule: 'FREQ=MONTHLY', starts_on: '2026-01-31' });
    expect(streak(from31st, ['2026-01-31', '2026-02-10', '2026-03-03', '2026-04-30', '2026-05-01', '2026-06-02'], '2026-06-16').current).toBe(6);
    expect(streak(habitOf({ streak_mode: 'quarterly', rrule: 'FREQ=MONTHLY;INTERVAL=3', starts_on: '2025-11-30' }), ['2025-12-31', '2026-02-01', '2026-06-16'], '2026-06-16').current).toBe(3);
    expect(streak(habitOf({ streak_mode: 'yearly', rrule: 'FREQ=YEARLY', starts_on: '2024-02-29' }), ['2024-03-01', '2025-12-31', '2026-01-01'], '2026-06-16').current).toBe(3);
  });

  it('a rule that names its days still asks for every one of them', () => {
    const tueThu = habitOf({ streak_mode: 'weekly', rrule: 'FREQ=WEEKLY;BYDAY=TU,TH' });
    expect(streak(tueThu, ['2026-06-16', '2026-06-18'], '2026-06-19').current).toBe(1);
    expect(streak(tueThu, ['2026-06-16', '2026-06-19'], '2026-06-22').current).toBe(0);
  });

  it('a check-off before the first day does not keep its period', () => {
    const weekly = habitOf({ streak_mode: 'weekly', rrule: 'FREQ=WEEKLY', starts_on: '2026-06-17' });
    expect(streak(weekly, ['2026-06-16'], '2026-06-18').current).toBe(0);
  });

  it('folding in one check-off gives what counting everything does', () => {
    const mode = fc.constantFrom<[Habit['streak_mode'], string]>(['daily', 'FREQ=DAILY'], ['weekly', 'FREQ=WEEKLY'], ['monthly', 'FREQ=MONTHLY'], ['quarterly', 'FREQ=MONTHLY;INTERVAL=3'], ['yearly', 'FREQ=YEARLY']);
    fc.assert(
      fc.property(mode, fc.option(fc.integer({ min: 0, max: 200 }), { nil: null }), fc.uniqueArray(fc.integer({ min: 0, max: 210 }), { maxLength: 25 }), fc.integer({ min: 0, max: 6 }), ([streak_mode, rrule], startBack, back, addBack) => {
        const today = '2026-07-20';
        const habit = habitOf({ streak_mode, rrule, starts_on: startBack === null ? null : addDays(today, -startBack) });
        const before = checks(habit, back.map((b) => addDays(today, -b)));
        const added = checks(habit, [addDays(today, -addBack)])[0]!;
        const all = [...before, added];
        const prev = canonicalStreak({ habit, completions: before, settings: SETTINGS }, noon(today));
        const inputs = { habit, completions: all, settings: SETTINGS };
        expect(incrementalStreak(prev, added, inputs, noon(today))).toEqual(canonicalStreak(inputs, noon(today)));
      }),
    );
  });

  it('counts the periods the way the cards do', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 120 }), { maxLength: 30 }), fc.integer({ min: 0, max: 120 }), (back, startBack) => {
        const today = '2026-07-20';
        const start = addDays(today, -startBack);
        const habit = habitOf({ streak_mode: 'weekly', rrule: 'FREQ=WEEKLY', starts_on: start });
        const days = back.map((b) => addDays(today, -b));
        const kept = new Set(days.filter((d) => d >= start).map((d) => periodStart(d, 'weekly')));
        let run = 0;
        for (let w = periodStart(today, 'weekly'); w >= periodStart(start, 'weekly'); w = addDays(w, -7)) {
          if (kept.has(w)) run += 1;
          else if (w !== periodStart(today, 'weekly')) break;
        }
        expect(streak(habit, days, today).current).toBe(run);
      }),
    );
  });
});

describe('the commands', () => {
  const create = { id: idOf(1), vision_id: idOf(2), title: 'Stretch', rrule: 'FREQ=DAILY', streak_mode: 'daily' };
  it('take a real day from 1970 on, none, or null', () => {
    expect(habitCreateSchema.safeParse(create).success).toBe(true);
    expect(habitCreateSchema.safeParse({ ...create, starts_on: '2026-06-01' }).success).toBe(true);
    expect(habitUpdateSchema.safeParse({ id: idOf(1), starts_on: null }).success).toBe(true);
    for (const starts_on of ['1969-12-31', '0202-01-01', '2026-02-30', 'yesterday', '']) expect(habitUpdateSchema.safeParse({ id: idOf(1), starts_on }).success, starts_on).toBe(false);
  });
});

describe('quota habits with mid-period starts_on', () => {
  it('ignore time clocked before starts_on in quota, streak, and history', () => {
    const project = makeNode({ id: idOf(10), node_type: 'project', title: 'P', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' });
    const task = makeNode({ id: idOf(11), node_type: 'task', parent_id: project.id, title: 'T', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' });
    const habit = habitOf({
      streak_mode: 'weekly',
      rrule: 'FREQ=WEEKLY',
      quota_node_id: project.id,
      quota_minutes: 60,
      starts_on: '2026-07-15',
      created_at: '2026-07-15T10:00:00.000Z',
    });
    const beforeStart = makeEntry({
      id: idOf(20),
      task_id: task.id,
      started_at: '2026-07-14T12:00:00.000Z',
      ended_at: '2026-07-14T13:30:00.000Z',
    });
    const now = noon('2026-07-16');
    const q = canonicalQuota(habit, [project, task], [beforeStart], SETTINGS, now)!;
    expect(q.minutes).toBe(0);
    expect(q.met).toBe(false);
    expect(q.streak.current).toBe(0);
    expect(quotaStreak(habit, [project, task], [beforeStart], SETTINGS, now).current).toBe(0);
    const hist = habitHistory(habit, { completions: [], nodes: [project, task], entries: [beforeStart], settings: SETTINGS }, '2026-07-13', '2026-07-16', now);
    expect(hist.stats.satisfiedPeriods).toBe(0);
    expect(hist.days.some((d) => d.done)).toBe(false);
  });
});
