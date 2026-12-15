/** The long-session card's time math: duration ⇄ exact end, in the user's timezone. */
import { describe, expect, it } from 'vitest';

import { endError, endFromClockTime, endStepMinutes, reviewEnd, stepEnd, endFromDuration, formatDuration, fromLocalInput, splitDuration, toLocalInput } from '../src/long-session-edit';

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
  it('holds a typed clock-out between the exact clock-in and the exact recorded clock-out', () => {
    const start = START + 12_345; // 09:05:12
    const max = START + H + 37_890; // 10:05:37
    expect(reviewEnd('09:05', start, max, TZ)).toEqual({ endMs: start }); // its own minute: exactly the clock-in
    expect(reviewEnd('10:05', start, max, TZ)).toEqual({ endMs: max });
    expect(reviewEnd('09:30', start, max, TZ)).toEqual({ endMs: START + 25 * 60_000 });
    expect(reviewEnd('09:04', start, max, TZ)).toEqual({ error: "The session can't end before it started." });
    expect(reviewEnd('10:06', start, max, TZ)).toEqual({ error: "The session can't end after you clocked out." });
    // ran past midnight: 23:05 → 01:05
    const late = START + 14 * H;
    expect(reviewEnd('00:30', late, late + 2 * H, TZ)).toEqual({ endMs: late + 85 * 60_000 });
    expect(reviewEnd('22:50', late, late + 2 * H, TZ)).toEqual({ error: "The session can't end before it started." });
    expect(reviewEnd('01:30', late, late + 2 * H, TZ)).toEqual({ error: "The session can't end after you clocked out." });
  });
  it('steps the clock-out by about 5%, landing exactly on both ends and never past them', () => {
    expect(endStepMinutes(H)).toBe(3);
    expect(endStepMinutes(10 * 60_000)).toBe(1); // at least a minute
    for (const [offset, length] of [[12_345, H + 25_545], [0, 59 * 60_000], [50_000, 20_000], [10_000, 20_000], [0, 7 * H + 1]] as const) {
      const start = START + offset;
      const max = start + length;
      const step = endStepMinutes(length);
      for (const dir of [-1, 1] as const) {
        let at: number = dir < 0 ? max : start;
        let presses = 0;
        for (let next = stepEnd(at, start, max, step, dir); next !== null; next = stepEnd(at, start, max, step, dir)) {
          expect(next).toBeGreaterThanOrEqual(start);
          expect(next).toBeLessThanOrEqual(max);
          expect(Math.sign(next - at)).toBe(dir);
          at = next;
          presses += 1;
        }
        expect(at).toBe(dir < 0 ? start : max);
        expect(presses).toBeLessThanOrEqual(22);
      }
    }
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