/**
 * The day math keeps what it learned about a zone and about a date. Whatever it
 * keeps, every answer must be the one Intl (or Date) gives for that very instant.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { bucketDate, localInstant, localParts } from '../../src/time/bucket';
import { addDays, dayOfWeekMonday0, isoDateOfDay, isoDateToUtcMs, utcMsToIsoDate, weekStart } from '../../src/time/dates';
import { asEpochMillis, epochMillisToIso, isoToEpochMillis } from '../../src/time/instant';
import { plainBucket, plainDate, plainLocalInstant, plainParts } from '../helpers/reference';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Offsets of whole, half and quarter hours, a half-hour DST step, both hemispheres, both ends of the date line. */
const ZONES = [
  'UTC', 'America/New_York', 'Europe/London', 'Asia/Kolkata', 'Asia/Kathmandu', 'Australia/Lord_Howe',
  'Pacific/Chatham', 'America/St_Johns', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Africa/Casablanca', 'Antarctica/Troll',
];

/** Days on which some zone's clocks did something: DST both ways, a skipped day, an offset changed by law. */
const ODD_DAYS: [zone: string, day: string][] = [
  ['America/New_York', '2026-03-08'],
  ['America/New_York', '2026-11-01'],
  ['Australia/Lord_Howe', '2026-04-05'],
  ['Australia/Lord_Howe', '2026-10-04'],
  ['Pacific/Chatham', '2026-04-05'],
  ['Pacific/Apia', '2011-12-30'],
  ['Asia/Kathmandu', '1986-01-01'],
  ['Asia/Pyongyang', '2018-05-05'],
  ['America/St_Johns', '2006-10-29'],
  ['Africa/Monrovia', '1972-01-07'],
];

describe('bucketDate, localParts and localInstant answer as Intl does', () => {
  it('at any instant from 1900 to 2100, in any of these zones, for any reset hour', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ZONES),
        fc.integer({ min: Date.UTC(1900, 0, 1), max: Date.UTC(2100, 0, 1) }),
        fc.integer({ min: 0, max: 23 }),
        (zone, ms, reset) => {
          const instant = asEpochMillis(ms);
          expect(localParts(instant, zone)).toEqual(plainParts(ms, zone));
          expect(bucketDate(instant, reset, zone)).toBe(plainBucket(ms, reset, zone));
          // asked again, and as a string
          expect(bucketDate(epochMillisToIso(instant), reset, zone)).toBe(plainBucket(ms, reset, zone));
        },
      ),
      { numRuns: 1_500 },
    );
  });

  it.each(ODD_DAYS)('every quarter hour around %s on %s', (zone, day) => {
    const from = isoDateToUtcMs(day) - 1.5 * DAY;
    for (let ms = from; ms < from + 3.5 * DAY; ms += 15 * 60_000) {
      const instant = asEpochMillis(ms);
      expect(localParts(instant, zone)).toEqual(plainParts(ms, zone));
      for (const reset of [0, 2, 4, 23]) expect(bucketDate(instant, reset, zone)).toBe(plainBucket(ms, reset, zone));
    }
    for (let k = -1; k <= 1; k += 1) {
      for (let minute = 0; minute <= 1440; minute += 15) {
        const date = addDays(day, k);
        const hour = Math.floor(minute / 60);
        expect(localInstant(date, hour, zone, minute % 60)).toBe(plainLocalInstant(date, hour, zone, minute % 60));
      }
    }
  });

  it('gives its own copy of what it kept', () => {
    const ms = isoToEpochMillis('2026-11-01T05:30:00.000Z'); // a day on which the clocks change
    localParts(ms, 'America/New_York').hour = 99;
    expect(localParts(ms, 'America/New_York').hour).toBe(1);
  });

  it('an unknown zone throws every time, also right after a known one', () => {
    for (let i = 0; i < 2; i += 1) {
      expect(bucketDate('2026-06-15T12:00:00Z', 4, 'UTC')).toBe('2026-06-15');
      expect(() => bucketDate('2026-06-15T12:00:00Z', 4, 'Mars/Olympus')).toThrow(RangeError);
      expect(() => localInstant('2026-06-15', 4, 'Mars/Olympus')).toThrow(RangeError);
    }
  });

  it('keeps answering right when it has been asked about more zones and instants than it keeps', () => {
    const zones = (Intl as unknown as { supportedValuesOf(key: string): string[] }).supportedValuesOf('timeZone').slice(0, 90);
    const ms = Date.UTC(2026, 5, 15, 3);
    for (const zone of [...zones, ...zones]) expect(bucketDate(asEpochMillis(ms), 4, zone)).toBe(plainBucket(ms, 4, zone));
    for (let i = 0; i < 5_000; i += 1) localInstant(isoDateOfDay(i), 4, 'America/New_York');
    expect(localInstant('1970-01-02', 4, 'America/New_York')).toBe(plainLocalInstant('1970-01-02', 4, 'America/New_York', 0));
  });
});

describe('civil dates answer as Date does', () => {
  const day = fc.integer({ min: -683_003, max: 2_932_896 }); // 0100-01-01 … 9999-12-31 (Date.UTC reads years below 100 as 19xx)

  it('naming a day, reading it, moving it, and its week', () => {
    fc.assert(
      fc.property(day, fc.integer({ min: -4_000, max: 4_000 }), (d, by) => {
        fc.pre(d + by <= 2_932_896);
        const date = plainDate(d);
        expect(isoDateOfDay(d)).toBe(date);
        expect(isoDateToUtcMs(date)).toBe(Date.parse(`${date}T00:00:00Z`));
        const moved = new Date((d + by) * DAY).toISOString().slice(0, 10);
        expect(addDays(date, by)).toBe(moved);
        const weekday = (new Date(d * DAY).getUTCDay() + 6) % 7;
        expect(dayOfWeekMonday0(date)).toBe(weekday);
        expect(weekStart(date)).toBe(new Date((d - weekday) * DAY).toISOString().slice(0, 10));
      }),
      { numRuns: 1_000 },
    );
  });

  it('utcMsToIsoDate at the edges of a day, of the named years and beyond them', () => {
    for (const ms of [0, -1, 1, -0.5, 12.7, DAY - 1, DAY, -DAY, -DAY - 1, -62_167_219_200_000, 253_402_300_799_999, 253_402_300_800_000, -62_167_219_200_001]) {
      expect(utcMsToIsoDate(ms)).toBe(new Date(ms).toISOString().slice(0, 10));
    }
    expect(() => utcMsToIsoDate(Number.NaN)).toThrow(RangeError);
  });

  it('a date that is not one is refused each time', () => {
    for (let i = 0; i < 2; i += 1) expect(() => isoDateToUtcMs('soon')).toThrow(TypeError);
  });
});
