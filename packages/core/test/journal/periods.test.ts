/**
 * Week, month and quarter notes: where each is stored, which days it covers, and what
 * was completed in it (read from the day logs, completions alone).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { NOTE_PERIODS, type Node } from '../../src/domain/entities';
import { computeDayLogsByDate } from '../../src/journal/day-log';
import { composePeriodMarkdown, computePeriodLog, isPeriodStart, notePeriodStart, periodSpan, quarterOf, stepPeriod, type WeekFirstDay } from '../../src/journal/periods';
import { addDays } from '../../src/time/dates';
import { idOf, makeBlock, makeEntry, makeNode } from '../helpers/fixtures';

const aDate = fc.integer({ min: 0, max: 20_000 }).map((n) => addDays('1990-01-01', n));
const aFirstDay = fc.constantFrom<WeekFirstDay>('monday', 'sunday');

describe('where a note is stored, and the days it covers', () => {
  it('a week: its Monday, whichever day weeks begin on', () => {
    expect(notePeriodStart('week', '2026-12-30')).toBe('2026-12-28');
    expect(periodSpan('week', '2026-12-28')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
    // Sunday 3 January ends the Monday week, and begins the next Sunday one
    expect(notePeriodStart('week', '2027-01-03', 'monday')).toBe('2026-12-28');
    expect(notePeriodStart('week', '2027-01-03', 'sunday')).toBe('2027-01-04');
    expect(periodSpan('week', '2027-01-04', 'sunday')).toEqual({ from: '2027-01-03', to: '2027-01-09' });
  });

  it('a month and a quarter: their 1st, to their last day', () => {
    expect(notePeriodStart('month', '2028-02-29')).toBe('2028-02-01');
    expect(periodSpan('month', '2028-02-01')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(periodSpan('month', '2026-12-01').to).toBe('2026-12-31');
    expect(notePeriodStart('quarter', '2026-12-31')).toBe('2026-10-01');
    expect(periodSpan('quarter', '2026-10-01')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(['2026-01-31', '2026-04-01', '2026-09-30', '2026-10-01'].map(quarterOf)).toEqual([1, 2, 3, 4]);
  });

  it('steps over the year both ways', () => {
    expect(stepPeriod('week', '2026-12-28', 1)).toBe('2027-01-04');
    expect(stepPeriod('month', '2026-12-01', 1)).toBe('2027-01-01');
    expect(stepPeriod('month', '2026-01-01', -1)).toBe('2025-12-01');
    expect(stepPeriod('quarter', '2026-10-01', 1)).toBe('2027-01-01');
    expect(stepPeriod('quarter', '2026-01-01', -1)).toBe('2025-10-01');
  });

  it('every day is in exactly the period it is stored under, and a week keeps its start when the first day changes', () => {
    fc.assert(
      fc.property(aDate, aFirstDay, fc.constantFrom(...NOTE_PERIODS), (date, firstDay, period) => {
        const start = notePeriodStart(period, date, firstDay);
        const { from, to } = periodSpan(period, start, firstDay);
        expect(from <= date && date <= to).toBe(true);
        expect(notePeriodStart(period, from, firstDay)).toBe(start);
        expect(notePeriodStart(period, to, firstDay)).toBe(start);
        expect(notePeriodStart(period, addDays(to, 1), firstDay)).toBe(stepPeriod(period, start, 1));
        expect(isPeriodStart(period, start)).toBe(true);
      }),
    );
  });
});

describe('what was completed', () => {
  const SETTINGS = { dayResetHour: 0, timezone: 'UTC' };
  const done = (n: number, day: string, over: Partial<Node> = {}) => makeNode({ id: idOf(n), node_type: 'task', title: `task ${n}`, completed_at: `${day}T10:0${n % 10}:00.000Z`, completion_disposition: 'completed', ...over });
  const logsOf = (nodes: Node[], extra: object = {}) => computeDayLogsByDate({ nodes, blocks: [], ...extra }, SETTINGS);

  const nodes = [done(1, '2026-12-28'), done(2, '2026-12-30'), done(3, '2026-12-30'), done(4, '2027-01-02'), done(5, '2026-11-09'), done(6, '2026-12-27')];

  it('a week lists its days, oldest first, and no day of another week', () => {
    const log = computePeriodLog(logsOf(nodes), 'week', '2026-12-28')!;
    expect(log.count).toBe(4);
    expect(log.groups.map((g) => [g.period, g.start, g.completed.map((c) => c.title)])).toEqual([
      ['day', '2026-12-28', ['task 1']],
      ['day', '2026-12-30', ['task 2', 'task 3']],
      ['day', '2027-01-02', ['task 4']],
    ]);
  });

  it('a month lists its weeks, each cut to the month but opening the whole week’s note', () => {
    const log = computePeriodLog(logsOf(nodes), 'month', '2026-12-01')!;
    expect(log.groups.map((g) => [g.period, g.start, g.from, g.to, g.completed.length])).toEqual([
      ['week', '2026-12-21', '2026-12-21', '2026-12-27', 1],
      ['week', '2026-12-28', '2026-12-28', '2026-12-31', 3],
    ]);
  });

  it('a quarter lists its months, and a week that begins on Sunday takes that day', () => {
    expect(computePeriodLog(logsOf(nodes), 'quarter', '2026-10-01')!.groups.map((g) => [g.start, g.completed.length])).toEqual([['2026-11-01', 1], ['2026-12-01', 4]]);
    expect(computePeriodLog(logsOf(nodes), 'week', '2026-12-28', 'sunday')!.groups[0]!.start).toBe('2026-12-27');
  });

  it('holds completions alone: time clocked and work scheduled are not in it', () => {
    const open = makeNode({ id: idOf(20), node_type: 'task', title: 'still open' });
    const logs = logsOf([open], {
      timeEntries: [makeEntry({ id: idOf(21), task_id: open.id, started_at: '2026-12-29T09:00:00.000Z', ended_at: '2026-12-29T10:00:00.000Z' })],
      blocks: [makeBlock({ id: idOf(22), task_id: open.id, starts_at: '2026-12-29T09:00:00.000Z', ends_at: '2026-12-29T10:00:00.000Z' })],
    });
    expect(logs.get('2026-12-29')!.clocked).toHaveLength(1);
    expect(computePeriodLog(logs, 'week', '2026-12-28')).toBeNull();
  });

  it('lists what was dropped without counting it, and counts what a full day left out', () => {
    expect(computePeriodLog(logsOf([done(1, '2026-12-28'), done(2, '2026-12-28', { completion_disposition: 'obsolete' })]), 'week', '2026-12-28')).toMatchObject({ count: 1, groups: [{ completed: [{}, {}], more: 0 }] });
    const many = Array.from({ length: 103 }, (_, i) => done(100 + i, '2026-12-28'));
    expect(computePeriodLog(logsOf(many), 'week', '2026-12-28')).toMatchObject({ count: 103, groups: [{ more: 3 }] });
  });

  it('exports the text as it is, then the list under its parts', () => {
    const log = computePeriodLog(logsOf([done(1, '2026-12-28'), done(2, '2026-12-30')]), 'month', '2026-12-01');
    expect(composePeriodMarkdown('My *month*', log, (g) => g.start, { timezone: 'UTC' })).toBe(
      'My *month*\n\n---\n\n### Completed\n\n**2026-12-28**\n\n- 2026-12-28 10:01 task 1 (unplanned)\n- 2026-12-30 10:02 task 2 (unplanned)\n',
    );
    expect(composePeriodMarkdown('alone', null, (g) => g.start)).toBe('alone');
  });
});
