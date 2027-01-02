import { describe, expect, it } from 'vitest';

import { dayIn, noteHeading, noteStart, stepNote } from '../src/journal/scale';
import { refusedWhat } from '../src/lib/refused';

const TODAY = '2027-01-01'; // a Friday, in the week of Monday 28 December

describe('a note of a day, a week, a month or a quarter', () => {
  it('is stored under the day, or under the start of what the day is in', () => {
    expect((['day', 'week', 'month', 'quarter'] as const).map((s) => noteStart(s, TODAY, 'iso'))).toEqual([TODAY, '2026-12-28', '2027-01-01', '2027-01-01']);
    // Sunday 3 January ends a Monday week and begins a Sunday one
    expect([noteStart('week', '2027-01-03', 'iso'), noteStart('week', '2027-01-03', 'us')]).toEqual(['2026-12-28', '2027-01-04']);
  });

  it('stands on today when that is one of its days, else on its first', () => {
    expect(dayIn('week', '2026-12-28', TODAY, 'iso')).toBe(TODAY);
    expect(dayIn('week', '2026-12-21', TODAY, 'iso')).toBe('2026-12-21');
    expect(dayIn('week', '2026-12-21', TODAY, 'us')).toBe('2026-12-20');
    expect(dayIn('day', '2026-12-21', TODAY, 'iso')).toBe('2026-12-21');
  });

  it('steps by what is open, and comes back to today', () => {
    expect(stepNote('day', TODAY, -1, TODAY, 'iso')).toBe('2026-12-31');
    expect(stepNote('week', TODAY, -1, TODAY, 'iso')).toBe('2026-12-21');
    expect(stepNote('week', '2026-12-21', 1, TODAY, 'iso')).toBe(TODAY);
    expect(stepNote('month', TODAY, -1, TODAY, 'iso')).toBe('2026-12-01');
    expect(stepNote('quarter', TODAY, -1, TODAY, 'iso')).toBe('2026-10-01');
    expect(stepNote('quarter', '2026-10-01', 1, TODAY, 'iso')).toBe(TODAY);
  });

  it('is named the way you would say it, with a year only where it is needed', () => {
    const name = (...[scale, date, today = TODAY]: [Parameters<typeof noteHeading>[0], string, string?]) => Object.values(noteHeading(scale, date, today, 'iso')).join(' | ');
    expect(name('day', TODAY)).toBe('Today | 1 Jan');
    expect(name('day', '2026-12-30')).toBe('Wednesday | 30 Dec 2026');
    expect(name('week', TODAY)).toBe('Week 53 | 28 Dec – 3 Jan');
    expect(name('week', '2027-01-13')).toBe('Week 2 | 11 – 17 Jan');
    expect(name('week', '2026-06-10')).toBe('Week 24 | 8 – 14 Jun 2026');
    expect(name('month', '2026-12-05')).toBe('December | 2026');
    expect(name('quarter', '2026-12-05')).toBe('Q4 | Oct – Dec 2026');
  });

  it('is called a note when the computer turns a change to it down', () => {
    expect(refusedWhat('period_note.write rejected (E_DUPLICATE)')).toBe('A change to a note was not accepted');
  });
});
