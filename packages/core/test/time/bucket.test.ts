/**
 * S2 DoD: day-reset golden tests, including DST transitions.
 *
 * America/New_York 2026: spring forward Sun Mar 8 (02:00 EST → 03:00 EDT),
 * fall back Sun Nov 1 (02:00 EDT → 01:00 EST).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { bucketDate, localParts } from '../../src/time/bucket';
import { asEpochMillis } from '../../src/time/instant';

const NY = 'America/New_York';

describe('bucketDate goldens (reset hour 4, America/New_York)', () => {
  const cases: [ts: string, expected: string, why: string][] = [
    // plain days
    ['2026-06-11T03:59:59-04:00', '2026-06-10', 'one second before reset → previous day'],
    ['2026-06-11T04:00:00-04:00', '2026-06-11', 'exactly at reset → new day'],
    ['2026-06-11T23:30:00-04:00', '2026-06-11', 'late evening → same day'],
    // year boundary
    ['2026-01-01T02:00:00-05:00', '2025-12-31', 'new year 2am still belongs to Dec 31'],
    // spring forward (Mar 8 2026): 02:00 EST jumps to 03:00 EDT
    ['2026-03-08T01:59:00-05:00', '2026-03-07', 'before the gap, before reset'],
    ['2026-03-08T03:30:00-04:00', '2026-03-07', '03:30 EDT (right after the gap) is still before the 4am reset'],
    ['2026-03-08T04:30:00-04:00', '2026-03-08', '04:30 EDT crosses the reset on the short day'],
    // fall back (Nov 1 2026): 02:00 EDT returns to 01:00 EST — 01:30 happens twice
    ['2026-11-01T01:30:00-04:00', '2026-10-31', 'first 01:30 (EDT) → previous day'],
    ['2026-11-01T01:30:00-05:00', '2026-10-31', 'second 01:30 (EST) → same bucket, deterministic per instant'],
    ['2026-11-01T04:00:00-05:00', '2026-11-01', 'reset hour on the long day'],
  ];

  it.each(cases)('%s → %s (%s)', (ts, expected) => {
    expect(bucketDate(ts, 4, NY)).toBe(expected);
  });
});

describe('bucketDate goldens (other zones and reset hours)', () => {
  it('reset 0 makes buckets plain local dates', () => {
    expect(bucketDate('2026-06-11T23:59:59-04:00', 0, NY)).toBe('2026-06-11');
    expect(bucketDate('2026-06-12T00:00:00-04:00', 0, NY)).toBe('2026-06-12');
  });

  it('handles non-DST zones (Asia/Tokyo)', () => {
    expect(bucketDate('2026-06-12T03:59:00+09:00', 4, 'Asia/Tokyo')).toBe('2026-06-11');
    expect(bucketDate('2026-06-12T04:00:00+09:00', 4, 'Asia/Tokyo')).toBe('2026-06-12');
  });

  it('handles UTC', () => {
    expect(bucketDate('2026-06-12T03:59:00Z', 4, 'UTC')).toBe('2026-06-11');
    expect(bucketDate('2026-06-12T04:00:00Z', 4, 'UTC')).toBe('2026-06-12');
  });

  it('the same instant buckets differently across zones', () => {
    const ts = '2026-06-12T05:00:00Z'; // 01:00 in New York, 14:00 in Tokyo
    expect(bucketDate(ts, 4, NY)).toBe('2026-06-11');
    expect(bucketDate(ts, 4, 'Asia/Tokyo')).toBe('2026-06-12');
  });

  it('accepts epoch millis input', () => {
    const ms = asEpochMillis(Date.parse('2026-06-11T08:00:00Z')); // 04:00 EDT
    expect(bucketDate(ms, 4, NY)).toBe('2026-06-11');
  });
});

describe('bucketDate contract', () => {
  it('rejects invalid reset hours', () => {
    expect(() => bucketDate('2026-06-11T12:00:00Z', -1, 'UTC')).toThrow(TypeError);
    expect(() => bucketDate('2026-06-11T12:00:00Z', 24, 'UTC')).toThrow(TypeError);
    expect(() => bucketDate('2026-06-11T12:00:00Z', 4.5, 'UTC')).toThrow(TypeError);
  });

  it('rejects unknown timezones', () => {
    expect(() => bucketDate('2026-06-11T12:00:00Z', 4, 'Mars/Olympus_Mons')).toThrow(RangeError);
  });

  it('always returns YYYY-MM-DD and is non-decreasing in time', () => {
    const zones = ['UTC', NY, 'Asia/Tokyo', 'Europe/Paris', 'Australia/Lord_Howe'];
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4_102_444_800_000 }), // 1970..2100
        fc.integer({ min: 0, max: 365 * 86_400_000 }),
        fc.integer({ min: 0, max: 23 }),
        fc.constantFrom(...zones),
        (start, delta, resetHour, zone) => {
          const earlier = bucketDate(asEpochMillis(start), resetHour, zone);
          const later = bucketDate(asEpochMillis(start + delta), resetHour, zone);
          expect(earlier).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          expect(later >= earlier).toBe(true); // ISO dates compare chronologically
        },
      ),
    );
  });
});

describe('localParts reads the clock Intl would show, though it asks Intl once a day', () => {
  /** The clock as Intl shows it, asked anew for every instant. */
  const clocks = new Map<string, Intl.DateTimeFormat>();
  const asked = (ms: number, timeZone: string): string => {
    let clock = clocks.get(timeZone);
    if (!clock) {
      clock = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
      clocks.set(timeZone, clock);
    }
    const part = Object.fromEntries(clock.formatToParts(ms).map((p) => [p.type, Number(p.value)]));
    return [part.year, part.month, part.day, part.hour, part.minute].join(' ');
  };
  const read = (ms: number, timeZone: string): string => {
    const w = localParts(asEpochMillis(ms), timeZone);
    return [w.year, w.month, w.day, w.hour, w.minute].join(' ');
  };

  it('in every zone, at any time of the last fifty years and the next ten', () => {
    const from = Date.UTC(1973, 0, 1);
    const span = Date.UTC(2037, 0, 1) - from;
    // a fixed walk through the years: steps that share no factor with a day land at every hour
    let ms = from;
    const zones = Intl.supportedValuesOf('timeZone').filter((_, i) => i % 4 === 0);
    for (const zone of zones) {
      for (let i = 0; i < 8; i++) {
        ms = from + ((ms - from + 51_234_567_891) % span);
        expect(`${zone} ${read(ms, zone)}`).toBe(`${zone} ${asked(ms, zone)}`);
      }
    }
  });

  it.each([
    ['America/New_York', '2026-03-08', 'an hour forward'],
    ['America/New_York', '2026-11-01', 'an hour back'],
    ['Australia/Lord_Howe', '2026-04-04', 'half an hour back'],
    ['Asia/Kathmandu', '1985-12-31', 'a quarter of an hour forward, for good'],
    ['Pacific/Apia', '2011-12-30', 'over the date line, a day skipped'],
    ['Africa/Casablanca', '2026-02-15', 'for Ramadan'],
  ])('%s around %s: %s', (zone, date) => {
    const day = Date.parse(`${date}T00:00:00Z`);
    for (let ms = day - 86_400_000; ms < day + 2 * 86_400_000; ms += 15 * 60_000 + 1) expect(read(ms, zone)).toBe(asked(ms, zone));
  });

  it('before the clocks kept whole minutes, too', () => {
    const ms = Date.UTC(1971, 5, 1, 12, 0, 40);
    expect(read(ms, 'Africa/Monrovia')).toBe(asked(ms, 'Africa/Monrovia'));
  });
});
