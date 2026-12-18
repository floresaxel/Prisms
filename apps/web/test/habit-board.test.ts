/**
 * The numbers behind Habits & Skills (apps/web/src/habit-board.ts): periods met,
 * rates that leave an unfinished period out, the trend, period arithmetic, the
 * habits worth a look with their one-click fixes, and the composer's helpers.
 */
import { describe, expect, it } from 'vitest';

import { addDays, type HabitHistory, type IsoDate } from '@prisms/core';

import {
  attention,
  cadenceOf,
  evenLadder,
  hm,
  kindOf,
  modeOf,
  periodMarks,
  periodsAgo,
  rangeBefore,
  rangeFrom,
  rateBetween,
  trend,
  weeksToNext,
} from '../src/habit-board';

const TODAY = '2026-12-13'; // a Sunday

/** Every day from `from` to `to`; `done` and `minutes` by date; days before `start` did not exist. */
function hist(from: IsoDate, to: IsoDate, opts: { done?: IsoDate[]; minutes?: Record<IsoDate, number>; start?: IsoDate; target?: number } = {}): HabitHistory {
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const active = d >= (opts.start ?? from);
    const minutes = opts.minutes?.[d] ?? 0;
    const done = active && ((opts.done ?? []).includes(d) || (opts.target !== undefined && minutes >= opts.target));
    const progress = done ? 1 : active && opts.target ? Math.min(1, minutes / opts.target) : 0;
    days.push({ date: d, active, minutes, done, checkedAt: null, progress });
  }
  return { habitId: 'h', days, stats: { periods: 0, satisfiedPeriods: 0, rate: null, doneDays: 0, totalMinutes: 0, avgMinutesPerDay: 0, activeDays: 0 } };
}

describe('periods', () => {
  it('a daily habit: one period a day, today the current one', () => {
    const h = hist('2026-12-07', TODAY, { done: ['2026-12-08', '2026-12-12'] });
    const marks = periodMarks(h, 'daily', TODAY);
    expect(marks).toHaveLength(7);
    expect(marks.filter((m) => m.met).map((m) => m.start)).toEqual(['2026-12-08', '2026-12-12']);
    expect(marks.at(-1)).toMatchObject({ start: TODAY, current: true, met: false });
  });

  it('a weekly habit is met by any day in its week, and remembers which', () => {
    const h = hist('2026-11-23', TODAY, { done: ['2026-12-02'] });
    const marks = periodMarks(h, 'weekly', TODAY);
    expect(marks.map((m) => m.start)).toEqual(['2026-11-23', '2026-11-30', '2026-12-07']);
    expect(marks.map((m) => m.met)).toEqual([false, true, false]);
    expect(marks[1]!.doneOn).toBe('2026-12-02');
  });

  it('a weekly time goal fills by the week’s total, not its best day', () => {
    const h = hist('2026-11-30', TODAY, { minutes: { '2026-12-01': 30, '2026-12-03': 30 } });
    const marks = periodMarks(h, 'weekly', TODAY, 120);
    expect(marks[0]!.minutes).toBe(60);
    expect(marks[0]!.progress).toBe(0.5);
  });

  it('days before the habit existed are not periods', () => {
    const h = hist('2026-12-01', TODAY, { start: '2026-12-10' });
    expect(periodMarks(h, 'daily', TODAY).map((m) => m.start)).toEqual(['2026-12-10', '2026-12-11', '2026-12-12', TODAY]);
  });

  it('the rate leaves the current period out until it is met', () => {
    const h = hist('2026-12-07', TODAY, { done: ['2026-12-07', '2026-12-08'] });
    const marks = periodMarks(h, 'daily', TODAY);
    expect(rateBetween(marks, '2026-12-07', TODAY)).toEqual({ met: 2, due: 6 });
    const doneToday = periodMarks(hist('2026-12-07', TODAY, { done: ['2026-12-07', TODAY] }), 'daily', TODAY);
    expect(rateBetween(doneToday, '2026-12-07', TODAY)).toEqual({ met: 2, due: 7 });
  });

  it('counts back whole periods, across a year end', () => {
    expect(periodsAgo(TODAY, 'daily', 6)).toBe('2026-12-07');
    expect(periodsAgo(TODAY, 'weekly', 2)).toBe('2026-11-23');
    expect(periodsAgo('2026-02-15', 'monthly', 3)).toBe('2025-11-01');
    expect(periodsAgo(TODAY, 'quarterly', 6)).toBe('2025-04-01');
    expect(periodsAgo(TODAY, 'yearly', 2)).toBe('2024-01-01');
  });
});

describe('ranges and the trend', () => {
  it('a range starts on a Monday, and is compared with as many days just before it', () => {
    expect(rangeFrom('week', TODAY)).toBe('2026-12-07');
    expect(rangeFrom('4w', TODAY)).toBe('2026-11-16');
    expect(rangeBefore('week', TODAY)).toEqual({ from: '2026-11-30', to: '2026-12-06' });
  });

  it('this week: one point a day up to today; longer ranges: one a week', () => {
    const marks = periodMarks(hist('2026-11-16', TODAY, { done: ['2026-12-07', '2026-12-09'] }), 'daily', TODAY);
    const habits = [{ mode: 'daily' as const, marks, history: hist('2026-11-16', TODAY) }];
    const week = trend(habits, 'week', TODAY);
    expect(week).toHaveLength(7);
    expect(week.slice(0, 3)).toEqual([1, 0, 1]);
    expect(trend(habits, '4w', TODAY)).toHaveLength(4);
  });
});

describe('worth a look', () => {
  const from = addDays(TODAY, -40);

  it('a time goal met rarely: set it to what you average, to the quarter hour', () => {
    const minutes: Record<IsoDate, number> = {};
    for (let i = 1; i <= 27; i++) minutes[addDays(TODAY, -i)] = 20;
    const history = hist(from, TODAY, { minutes, target: 60 });
    const [a] = attention([{ habitId: 'deep', mode: 'daily', marks: periodMarks(history, 'daily', TODAY, 60), history, target: null, quota: 60 }], TODAY);
    expect(a?.fix).toEqual({ kind: 'quota', minutes: 15 });
    expect(a?.why).toContain('You average');
  });

  it('a daily target missed often: lower it a step', () => {
    const done = [1, 3, 5, 7, 9].map((i) => addDays(TODAY, -i));
    const history = hist(from, TODAY, { done });
    const [a] = attention([{ habitId: 'stretch', mode: 'daily', marks: periodMarks(history, 'daily', TODAY), history, target: 20, quota: null }], TODAY);
    expect(a?.fix).toEqual({ kind: 'target', minutes: 15 });
  });

  it('a weekly habit not done yet this week: plan a session', () => {
    const history = hist(from, TODAY, { done: ['2026-11-25', '2026-12-02'] });
    const [a] = attention([{ habitId: 'run', mode: 'weekly', marks: periodMarks(history, 'weekly', TODAY), history, target: null, quota: null }], TODAY);
    expect(a?.fix).toEqual({ kind: 'plan' });
    expect(a?.why).toMatch(/^Not yet this week/);
  });

  it('a habit on track is left alone, and the list is the three lowest', () => {
    const good = hist(from, TODAY, { done: Array.from({ length: 40 }, (_, i) => addDays(TODAY, -i - 1)) });
    const bad = hist(from, TODAY);
    const one = (id: string, h: HabitHistory) => ({ habitId: id, mode: 'daily' as const, marks: periodMarks(h, 'daily', TODAY), history: h, target: null, quota: null });
    expect(attention([one('good', good)], TODAY)).toEqual([]);
    expect(attention(['a', 'b', 'c', 'd'].map((id) => one(id, bad)), TODAY)).toHaveLength(3);
  });
});

describe('composer helpers', () => {
  it('names the kind: a time goal by its quota, a skill by levels or mastery', () => {
    expect(kindOf({ quota_node_id: 'n', mastery_target_hours: null, level_thresholds_hours: [] })).toBe('time');
    expect(kindOf({ quota_node_id: null, mastery_target_hours: 100, level_thresholds_hours: [] })).toBe('skill');
    expect(kindOf({ quota_node_id: null, mastery_target_hours: null, level_thresholds_hours: [5] })).toBe('skill');
    expect(kindOf({ quota_node_id: null, mastery_target_hours: null, level_thresholds_hours: [] })).toBe('habit');
  });

  it('maps how often to a streak mode and back; strict only for a day', () => {
    expect(modeOf('day', true)).toBe('perfect_planned');
    expect(modeOf('week', true)).toBe('weekly');
    expect(cadenceOf('perfect_planned')).toBe('day');
    expect(cadenceOf('quarterly')).toBe('quarter');
  });

  it('lays an even ladder to mastery, and projects the next level at the recent pace', () => {
    expect(evenLadder(200)).toEqual([10, 50, 100, 200]);
    expect(evenLadder(30)).toEqual([2, 8, 15, 30]);
    // 8h in the last 4 weeks = 2h a week; 6h left to 10h = 3 weeks
    expect(weeksToNext(4, 10, 8 * 60)).toEqual({ pace: 2, weeks: 3 });
    expect(weeksToNext(4, null, 8 * 60).weeks).toBeNull();
    expect(weeksToNext(4, 10, 0).weeks).toBeNull();
  });

  it('writes durations short', () => {
    expect(hm(45)).toBe('45m');
    expect(hm(120)).toBe('2h');
    expect(hm(90)).toBe('1h 30m');
  });
});
