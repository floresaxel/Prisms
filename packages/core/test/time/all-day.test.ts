/** The calendar days an all-day item covers, whatever the clocks do inside it. */
import { describe, expect, it } from 'vitest';

import { allDayDates, allDayLength, localInstant } from '../../src/index';

const NY = 'America/New_York';
const span = (first: string, after: string, tz = NY) => [localInstant(first, 0, tz), localInstant(after, 0, tz)] as const;

describe('the days of an all-day item', () => {
  it('one day is its own date; several run to the day before the midnight it ends at', () => {
    expect(allDayDates(...span('2026-05-21', '2026-05-22'), NY)).toEqual(['2026-05-21']);
    expect(allDayDates(...span('2026-05-30', '2026-06-02'), NY)).toEqual(['2026-05-30', '2026-05-31', '2026-06-01']);
  });

  it('counts days, not hours, over a clock change (23 and 25 hour days)', () => {
    expect(allDayDates(...span('2026-03-07', '2026-03-10'), NY)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09']);
    expect(allDayDates(...span('2026-10-31', '2026-11-03'), NY)).toEqual(['2026-10-31', '2026-11-01', '2026-11-02']);
    expect(allDayLength(...span('2026-03-08', '2026-03-09'))).toBe(1);
  });

  it('stays as many days long read in another zone', () => {
    expect(allDayDates(...span('2026-05-21', '2026-05-22'), 'America/Los_Angeles')).toHaveLength(1);
    expect(allDayDates(...span('2026-05-21', '2026-05-24'), 'Europe/Madrid')).toHaveLength(3);
  });
});
