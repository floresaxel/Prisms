import { describe, expect, it } from 'vitest';

import { parseQuickAdd, type QuickPart } from '../src/tasks/quick-add';

// a Thursday
const TODAY = '2026-12-24';
const read = (text: string, ...ignore: QuickPart[]) => parseQuickAdd(text, TODAY, new Set(ignore));

describe('reading a task the way it is said', () => {
  it('takes the day, time, length and project out of the title', () => {
    expect(read('Call the plumber tomorrow 2pm 30m #kitchen')).toEqual({ title: 'Call the plumber', due: '2026-12-25', time: '14:00', minutes: 30, project: 'kitchen' });
  });

  it('leaves a plain title alone', () => {
    for (const t of ['Write the report', 'Buy sun cream', 'Read chapter 4', 'Fix issue 12', 'Order 3 chairs', 'Mondays are hard', 'March to the office', 'Sat nav update']) {
      expect(read(t)).toEqual({ title: t, due: null, time: null, minutes: null, project: null });
    }
  });

  it.each([
    ['Pay rent today', '2026-12-24'],
    ['Pay rent tmrw', '2026-12-25'],
    ['Pay rent on friday', '2026-12-25'],
    ['Pay rent monday', '2026-12-28'],
    ['Pay rent sat', '2026-12-26'],
    ['Pay rent by sun', '2026-12-27'],
    ['Pay rent next week', '2026-12-28'],
    ['Pay rent in 3 days', '2026-12-27'],
    ['Pay rent in a week', '2026-12-31'],
    ['Pay rent 5 jan', '2027-01-05'],
    ['Pay rent January 5th', '2027-01-05'],
    ['Pay rent 2027-02-01', '2027-02-01'],
  ])('%s', (text, due) => {
    expect(read(text)).toMatchObject({ title: 'Pay rent', due });
  });

  it('"next friday" is the one after this week', () => {
    expect(read('Lunch next friday').due).toBe('2027-01-01');
    // but next monday is simply the coming one
    expect(read('Lunch next monday').due).toBe('2026-12-28');
  });

  it.each([
    ['Gym 7am', '07:00'],
    ['Gym at 7:30 pm', '19:30'],
    ['Gym 12am', '00:00'],
    ['Gym 12pm', '12:00'],
    ['Gym 18:15', '18:15'],
    ['Gym at 3', '15:00'],
    ['Gym at 9', '09:00'],
  ])('%s', (text, time) => {
    expect(read(text)).toMatchObject({ title: 'Gym', time });
  });

  it.each([
    ['Study 45m', 45],
    ['Study 45 min', 45],
    ['Study for 2 hours', 120],
    ['Study 1.5h', 90],
    ['Study 1h30', 90],
    ['Study 1h 30m', 90],
    ['Study for half an hour', 30],
    ['Study for an hour', 60],
  ])('%s', (text, minutes) => {
    expect(read(text)).toMatchObject({ title: 'Study', minutes });
  });

  it('reads a project of several words', () => {
    expect(read('Pick tiles #kitchen-refresh').project).toBe('kitchen refresh');
    expect(read('Pick tiles #"Kitchen refresh" today')).toMatchObject({ title: 'Pick tiles', project: 'Kitchen refresh', due: TODAY });
    // the quotes an iPhone's keyboard makes of them
    expect(read('Pick tiles #“Kitchen refresh” today')).toMatchObject({ title: 'Pick tiles', project: 'Kitchen refresh', due: TODAY });
  });

  it('puts the words back when a part is taken off', () => {
    expect(read('Watch Friday night', 'due')).toMatchObject({ title: 'Watch Friday night', due: null });
    expect(read('Plan 30m walk tomorrow', 'minutes')).toMatchObject({ title: 'Plan 30m walk', due: '2026-12-25', minutes: null });
  });

  it('keeps the words when there is nothing else', () => {
    expect(read('Tomorrow')).toEqual({ title: 'Tomorrow', due: null, time: null, minutes: null, project: null });
    expect(read('')).toEqual({ title: '', due: null, time: null, minutes: null, project: null });
  });
});
