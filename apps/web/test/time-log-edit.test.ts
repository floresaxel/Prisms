/** Task details › time log: wall-time edits ⇄ session instants, in the user's timezone. */
import { describe, expect, it } from 'vitest';

import { clockTimeOf, crossesMidnight, endAfterStart, logEditError, startFromClockTime } from '../src/time-log-edit';

const H = 3_600_000;
const TZ = 'America/New_York';
const START = Date.parse('2026-11-16T14:05:00.000Z'); // 09:05 in New York (EST)

describe('time log edit helpers', () => {
  it('reads an instant as the wall time in the user timezone', () => {
    expect(clockTimeOf(START, TZ)).toBe('09:05');
    expect(clockTimeOf(START, 'Asia/Tokyo')).toBe('23:05');
  });

  it('moves a start within the day it started', () => {
    expect(startFromClockTime(START, '08:30', TZ)).toBe(START - 35 * 60_000);
    expect(startFromClockTime(START, '13:05', TZ)).toBe(START + 4 * H);
    expect(startFromClockTime(START, '9:05', TZ)).toBeNull(); // not HH:MM
    expect(startFromClockTime(START, '24:00', TZ)).toBeNull();
  });

  it('puts an end at or before the start on the next day', () => {
    expect(endAfterStart(START, '10:05', TZ)).toBe(START + H);
    expect(endAfterStart(START, '08:05', TZ)).toBe(START + 23 * H);
    expect(crossesMidnight(START, START + 23 * H, TZ)).toBe(true);
    expect(crossesMidnight(START, START + H, TZ)).toBe(false);
  });

  it('says why a session cannot be saved, like the server would', () => {
    const now = START + 5 * H;
    expect(logEditError(START, START + H, now)).toBeNull();
    expect(logEditError(START, null, now)).toBeNull(); // running: any past start
    expect(logEditError(START, START, now)).toMatch(/end after it starts/);
    expect(logEditError(START, START + 6 * H, now)).toMatch(/end in the future/);
    expect(logEditError(now + H, null, now)).toMatch(/start in the future/);
  });
});
