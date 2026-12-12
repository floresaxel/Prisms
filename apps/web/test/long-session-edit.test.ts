/** The long-session card's time math: duration ⇄ exact end, in the user's timezone. */
import { describe, expect, it } from 'vitest';

import { clockEndError, endError, endFromClockTime, endStepMinutes, stepEnd, endFromDuration, formatDuration, fromLocalInput, splitDuration, toLocalInput } from '../src/long-session-edit';

const H = 3_600_000;
const START = Date.parse('2026-11-16T14:05:00.000Z'); // 09:05 in New York (EST)
const TZ = 'America/New_York';

describe('long-session edit helpers', () => {
  it('round-trips a datetime-local value through the user timezone, not the browser one', () => {
    expect(toLocalInput(START, TZ)).toBe('2026-11-16T09:05');
    expect(fromLocalInput('2026-11-16T09:05', TZ)).toBe(START);
    expect(toLocalInput(START, 'Asia/Tokyo')).toBe('2026-11-16T23:05');
    expect(fromLocalInput('', TZ)).toBeNull();
    expect(fromLocalInput('garbage', TZ)).toBeNull();
  });

  it('turns "time actually spent" into an end instant', () => {
    expect(endFromDuration(START, '2', '30')).toBe(START + 2.5 * H);
    expect(endFromDuration(START, '', '45')).toBe(START + 45 * 60_000);
    expect(endFromDuration(START, '1.5', '')).toBe(START + 1.5 * H);
    expect(endFromDuration(START, '-1', '0')).toBeNull();
    expect(endFromDuration(START, 'x', '0')).toBeNull();
  });

  it('splits and formats durations to the minute', () => {
    expect(splitDuration(7 * H + 14 * 60_000 + 29_000)).toEqual({ hours: 7, minutes: 14 });
    expect(formatDuration(24 * H)).toBe('24h 00m');
    expect(formatDuration(-5)).toBe('0h 00m');
  });

  it('refuses an end before the start, in the future, or unparseable', () => {
    const now = START + 30 * H;
    expect(endError(START + H, START, now)).toBeNull();
    expect(endError(START, START, now)).toBe("The session can't end before it started.");
    expect(endError(now + 10 * 60_000, START, now)).toMatch(/future/);
    expect(endError(null, START, now)).toMatch(/valid/);
  });
  it('reads a clock-out before the clock-in as an end before the start while its next-day turn is still to come', () => {
    const now = START + 2 * H; // 11:05 the same day
    // 08:50 → tomorrow, which hasn't happened: it was meant before the start
    expect(clockEndError(endFromClockTime(START, '08:50', TZ), START, now, TZ)).toBe("The session can't end before it started.");
    // a later time today that hasn't come yet is still "in the future"
    expect(clockEndError(endFromClockTime(START, '13:00', TZ), START, now, TZ)).toMatch(/future/);
    // a day later, past midnight is a real end
    expect(clockEndError(endFromClockTime(START, '01:00', TZ), START, START + 30 * H, TZ)).toBeNull();
  });
  it('steps the clock-out by 5% of the session, between a minute after the start and now', () => {
    expect(endStepMinutes(H)).toBe(3);
    expect(endStepMinutes(59 * 60_000)).toBe(3);
    expect(endStepMinutes(10 * 60_000)).toBe(1); // at least a minute
    const end = START + H;
    const now = START + H + 2 * 60_000;
    expect(stepEnd(end, START, now, 3, -1)).toBe(end - 3 * 60_000);
    expect(stepEnd(end, START, now, 3, 1)).toBe(now); // held at now
    expect(stepEnd(now, START, now, 3, 1)).toBeNull();
    expect(stepEnd(START + 2 * 60_000, START, now, 3, -1)).toBe(START + 60_000); // held a minute after the start
    expect(stepEnd(START + 60_000, START, now, 3, -1)).toBeNull();
  });
  it('turns a clock-out wall time into the first such instant after the start', () => {
    // same day, in the user's zone
    expect(endFromClockTime(START, '10:35', TZ)).toBe(START + 1.5 * H);
    expect(endFromClockTime(START, '09:06', TZ)).toBe(START + 60_000);
    // at or before the start: the session ran past midnight → the next day
    expect(endFromClockTime(START, '09:05', TZ)).toBe(START + 24 * H);
    expect(endFromClockTime(START, '01:00', TZ)).toBe(Date.parse('2026-11-17T06:00:00.000Z'));
    // read in the user's zone, not the browser's
    expect(endFromClockTime(START, '23:30', 'Asia/Tokyo')).toBe(START + 25 * 60_000);
    expect(endFromClockTime(START, '', TZ)).toBeNull();
    expect(endFromClockTime(START, '25:00', TZ)).toBeNull();
  });
});