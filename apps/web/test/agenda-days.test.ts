/**
 * The day facts beside and under the Agenda's calendar: how full a day is, its
 * free gaps, where a task dropped on a month day lands, and the weeks a month
 * lays out.
 */
import { describe, expect, it } from 'vitest';

import { asEpochMillis, localInstant, type NamedWindow } from '@prisms/core';
import type { AgendaBlock } from '@prisms/ui';

import { addMonths, allDayRows, allDayRun, dayLoad, daySpanText, freeAllDayRow, firstFreeStart, fmtDuration, freeGaps, monthWeeks, weekdayLabels, weekStartOf } from '../src/agenda-days';

const TZ = 'UTC';
const DAY = '2026-12-17'; // a Thursday
const HOURS: NamedWindow[] = [{ id: 'day', startMinute: 9 * 60, endMinute: 17 * 60 }]; // 8h

const at = (h: number, m = 0) => asEpochMillis(localInstant(DAY, h, TZ, m));

function block(id: string, from: [number, number], to: [number, number], extra: Partial<AgendaBlock> = {}): AgendaBlock {
  return {
    id,
    taskId: `t-${id}`,
    blockKind: 'task',
    title: id,
    note: '',
    blocksOthers: false,
    plannedMinutes: null,
    allDay: false,
    startsAt: at(...from),
    endsAt: at(...to),
    status: 'committed',
    anchored: false,
    justified: true,
    suggestionReason: null,
    superseded: false,
    provenance: { source_kind: 'user', source_id: null, source_detail: {}, created_by_command_id: null, last_modified_by_command_id: null },
    ...extra,
  } as AgendaBlock;
}

describe('how full a day is', () => {
  it('counts committed work against the day’s hours, overlaps once, breaks not at all', () => {
    const timed = [
      block('a', [9, 0], [11, 0]),
      block('b', [10, 0], [12, 0]), // overlaps a: 9–12 is 3h
      block('br', [12, 0], [12, 30], { blockKind: 'break', taskId: null }),
      block('s', [14, 0], [15, 0], { status: 'suggested' }),
    ];
    const l = dayLoad(DAY, timed, [], HOURS, TZ);
    expect(l).toMatchObject({ planned: 180, cap: 480, over: false, off: false });
    expect(l.ratio).toBeCloseTo(180 / 480);
  });

  it('leaves blocked time out of planned and the fill; a plain timeblock still counts', () => {
    const timed = [
      block('a', [9, 0], [10, 0]),
      block('commute', [10, 0], [12, 0], { blockKind: 'timeblock', blocksOthers: true, taskId: null }),
      block('focus', [13, 0], [14, 0], { blockKind: 'timeblock', taskId: null }),
    ];
    const l = dayLoad(DAY, timed, [], HOURS, TZ);
    expect(l).toMatchObject({ planned: 120, cap: 480, over: false });
    expect(l.ratio).toBeCloseTo(120 / 480);
    expect(dayLoad(DAY, [timed[1]!], [], HOURS, TZ)).toMatchObject({ planned: 0, ratio: 0 });
  });

  it('runs over when more is planned than the day has hours', () => {
    const l = dayLoad(DAY, [block('long', [7, 0], [17, 0])], [], HOURS, TZ);
    expect(l.planned).toBe(600);
    expect(l.over).toBe(true);
  });

  it('is a day off under a blocking all-day timeblock', () => {
    const off = block('hol', [0, 0], [24, 0], { allDay: true, blockKind: 'timeblock', blocksOthers: true, taskId: null });
    const l = dayLoad(DAY, [], [off], HOURS, TZ);
    expect(l).toMatchObject({ off: true, ratio: 0, over: false });
  });

  it('reads work on a day with no hours as full, never over', () => {
    const l = dayLoad(DAY, [block('a', [9, 0], [10, 0])], [], [], TZ);
    expect(l).toMatchObject({ cap: 0, ratio: 1, over: false });
  });
});

describe('the free gaps of a day', () => {
  const timed = [block('a', [10, 0], [11, 0]), block('b', [11, 30], [13, 0])];

  it('are the hours with nothing placed in them, at least half an hour long', () => {
    const gaps = freeGaps(DAY, timed, HOURS, TZ);
    expect(gaps.map((g) => [(g.start - at(0)) / 60_000, (g.end - at(0)) / 60_000])).toEqual([
      [9 * 60, 10 * 60],
      [11 * 60, 11 * 60 + 30],
      [13 * 60, 17 * 60],
    ]);
  });

  it('start no earlier than now, on the next snap line', () => {
    const gaps = freeGaps(DAY, timed, HOURS, TZ, { from: at(14, 7), snapMin: 15 });
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.start).toBe(at(14, 15));
  });

  it('give a dropped task the first one that holds it', () => {
    expect(firstFreeStart(DAY, 45, timed, HOURS, TZ)).toBe(at(9));
    expect(firstFreeStart(DAY, 90, timed, HOURS, TZ)).toBe(at(13));
    expect(firstFreeStart(DAY, 5 * 60, timed, HOURS, TZ)).toBeNull();
  });
});

describe('weeks and months', () => {
  it('start a week on Monday (ISO) or Sunday (US)', () => {
    expect(weekStartOf(DAY, 'iso')).toBe('2026-12-14');
    expect(weekStartOf(DAY, 'us')).toBe('2026-12-13');
    expect(weekStartOf('2026-12-14', 'iso')).toBe('2026-12-14');
    expect(weekdayLabels('iso')[0]).toBe('Mon');
    expect(weekdayLabels('us')[0]).toBe('Sun');
  });

  it('lay a month out in whole weeks, from the 1st’s week to the last day’s', () => {
    const weeks = monthWeeks(DAY, 'iso');
    expect(weeks).toHaveLength(5);
    expect(weeks[0]![0]).toBe('2026-11-30');
    expect(weeks.at(-1)!.at(-1)).toBe('2027-01-03');
    for (const w of weeks) expect(w).toHaveLength(7);
  });

  it('page by whole months, across years', () => {
    expect(addMonths(DAY, 1)).toBe('2027-01-01');
    expect(addMonths(DAY, -12)).toBe('2025-12-01');
    expect(addMonths('2026-01-31', -1)).toBe('2025-12-01');
  });

  it('say lengths the way the rail does', () => {
    expect(fmtDuration(45)).toBe('45m');
    expect(fmtDuration(90)).toBe('1h 30m');
    expect(fmtDuration(120)).toBe('2h');
  });
});

describe('all-day items over several days', () => {
  /** An all-day item from `first` through `last`. */
  const allDay = (id: string, first: string, last: string) =>
    block(id, [0, 0], [24, 0], { allDay: true, startsAt: localInstant(first, 0, TZ), endsAt: localInstant(last, 24, TZ) });
  const names = (rows: ReturnType<typeof allDayRows>, date: string) => (rows.get(date) ?? []).map((s) => s?.block.id ?? null);

  it('keep one row on every day they run over; the days between hold their place', () => {
    const rows = allDayRows([allDay('solo', '2026-12-15', '2026-12-15'), allDay('trip', '2026-12-14', '2026-12-16'), allDay('visit', '2026-12-15', '2026-12-17'), allDay('late', '2026-12-17', '2026-12-17')], TZ);
    expect(names(rows, '2026-12-13')).toEqual([]);
    expect(names(rows, '2026-12-14')).toEqual(['trip']);
    expect(names(rows, '2026-12-15')).toEqual(['trip', 'visit', 'solo']); // the longer of two starting together is on top
    expect(names(rows, '2026-12-16')).toEqual(['trip', 'visit']);
    expect(names(rows, '2026-12-17')).toEqual(['late', 'visit']); // trip's row is free again
    expect(names(allDayRows([allDay('b', '2026-12-14', '2026-12-14'), allDay('a', '2026-12-14', '2026-12-15'), allDay('c', '2026-12-15', '2026-12-16'), allDay('d', '2026-12-14', '2026-12-14')], TZ), '2026-12-16')).toEqual([null, 'c']);
  });

  it('are packed for the days shown: one carrying on from before starts at the top', () => {
    const items = [allDay('trip', '2026-12-14', '2026-12-18'), allDay('visit', '2026-12-16', '2026-12-22')];
    expect(names(allDayRows(items, TZ), '2026-12-21')).toEqual([null, 'visit']);
    const next = allDayRows(items, TZ, ['2026-12-21', '2026-12-22', '2026-12-23']);
    expect([...next.keys()]).toEqual(['2026-12-21', '2026-12-22']);
    expect(names(next, '2026-12-21')).toEqual(['visit']);
  });

  it('a new one takes the first row free on all its days', () => {
    const rows = allDayRows([allDay('trip', '2026-12-15', '2026-12-16')], TZ);
    expect(freeAllDayRow(rows, ['2026-12-14'])).toBe(0);
    expect(freeAllDayRow(rows, ['2026-12-14', '2026-12-15'])).toBe(1);
  });

  it('draw as a stretch of the days shown, saying whether they go on past either end', () => {
    const week = Array.from({ length: 7 }, (_, i) => `2026-12-${14 + i}`);
    expect(allDayRun({ first: '2026-12-15', last: '2026-12-17' }, '2026-12-16', week)).toEqual({ at: 1, of: 3, before: false, after: false });
    expect(allDayRun({ first: '2026-12-12', last: '2026-12-15' }, '2026-12-14', week)).toEqual({ at: 0, of: 2, before: true, after: false });
    expect(allDayRun({ first: '2026-12-19', last: '2026-12-23' }, '2026-12-20', week)).toEqual({ at: 1, of: 2, before: false, after: true });
    expect([daySpanText('2026-12-17', '2026-12-17'), daySpanText('2026-12-17', '2026-12-19')]).toEqual(['Thu 17', 'Thu 17 – Sat 19']);
  });
});
