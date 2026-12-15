/** What the project card's date fields accept, and how they say a date back. */
import { describe, expect, it } from 'vitest';

import { dayText, monthCells, parseDay, shiftMonth } from '../src/components/project-detail-dates';

const TODAY = '2026-12-15'; // a Tuesday

describe('parseDay', () => {
  it('reads ISO days, words and offsets', () => {
    expect(parseDay('2027-01-22', TODAY)).toBe('2027-01-22');
    expect(parseDay('today', TODAY)).toBe(TODAY);
    expect(parseDay('Tomorrow', TODAY)).toBe('2026-12-16');
    expect(parseDay('+2w', TODAY)).toBe('2026-12-29');
    expect(parseDay('3d', TODAY)).toBe('2026-12-18');
    expect(parseDay('10 days', TODAY)).toBe('2026-12-25');
    expect(parseDay('3 weeks', TODAY)).toBe('2027-01-05');
    expect(parseDay('+1m', TODAY)).toBe('2027-01-15');
    expect(parseDay('fri', TODAY)).toBe('2026-12-18');
    expect(parseDay('tue', TODAY)).toBe('2026-12-22'); // the next one, never today
  });

  it('reads a day and month either way round, with or without a year', () => {
    expect(parseDay('22 jan', TODAY)).toBe('2027-01-22'); // January has passed: the next one
    expect(parseDay('Jan 22', TODAY)).toBe('2027-01-22');
    expect(parseDay('20 December', TODAY)).toBe('2026-12-20');
    expect(parseDay('1 oct', TODAY)).toBe('2026-10-01'); // a few months back stays this year
    expect(parseDay('22 jan 2028', TODAY)).toBe('2028-01-22');
  });

  it('turns down what is not a date', () => {
    expect(parseDay('', TODAY)).toBeNull();
    expect(parseDay('someday', TODAY)).toBeNull();
    expect(parseDay('31 feb', TODAY)).toBeNull();
    expect(parseDay('2026-02-30', TODAY)).toBeNull();
  });
});

describe('dates in words', () => {
  it('names the day, with the year once it is far off', () => {
    expect(dayText('2027-01-22', TODAY)).toBe('22 January');
    expect(dayText('2027-01-22', TODAY, true)).toBe('22 Jan');
    expect(dayText('2028-03-01', TODAY)).toBe('1 March 2028');
  });

  it('lays a month out in whole weeks from Monday', () => {
    const cells = monthCells('2026-12');
    expect(cells[0]).toEqual({ iso: '2026-11-30', inMonth: false });
    expect(cells.length % 7).toBe(0);
    expect(cells.filter((c) => c.inMonth)).toHaveLength(31);
    expect(shiftMonth('2026-12')).toBe('2027-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
  });
});
