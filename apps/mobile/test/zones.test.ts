import { afterEach, describe, expect, it, vi } from 'vitest';

import { localParts } from '@prisms/core';
import { isValidTimezone } from '@prisms/ui/model/timezones';

import { anyZone, type OffsetOf } from '../src/boot/zones';

const Real = Intl.DateTimeFormat;

/** An iPhone's: some real names are turned down, and its own zone too until it has been asked for it. */
function iPhone(refuses: RegExp, own: string | null = null): { Fmt: typeof Intl.DateTimeFormat; made: string[] } {
  const made: string[] = [];
  let ownKnown = false;
  const Fmt = function (locales?: string, options?: Intl.DateTimeFormatOptions) {
    const zone = options?.timeZone;
    if (zone === undefined) ownKnown = true;
    else if (refuses.test(zone) && !(ownKnown && zone === own)) throw new RangeError('Incorrect timeZone information provided');
    if (zone !== undefined) made.push(zone);
    return new Real(locales, options);
  } as unknown as typeof Intl.DateTimeFormat;
  Object.defineProperty(Fmt, 'prototype', { value: Real.prototype });
  Fmt.supportedLocalesOf = Real.supportedLocalesOf;
  return { Fmt, made };
}
const NOT_THERE = /^(US|Canada|Etc)\/|^Asia\/(Kolkata|Saigon|Istanbul)$|^America\/(Buenos_Aires|Indianapolis)$/;
const install = (Fmt: typeof Intl.DateTimeFormat) => vi.stubGlobal('Intl', Object.assign(Object.create(Intl) as typeof Intl, { DateTimeFormat: anyZone(Fmt) }));
afterEach(() => vi.unstubAllGlobals());

const at = Date.parse('2026-07-01T20:00:00Z');
const hourIn = (F: typeof Intl.DateTimeFormat, timeZone: string) => new F('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

describe('a time zone by any of its names', () => {
  it('is the same place', () => {
    const F = anyZone(iPhone(NOT_THERE).Fmt);
    expect(hourIn(F, 'Asia/Kolkata')).toBe('01:30');
    expect(hourIn(F, 'Asia/Calcutta')).toBe('01:30');
    expect(hourIn(F, 'US/Pacific')).toBe('13:00');
    expect(hourIn(F, 'America/Buenos_Aires')).toBe('17:00');
    expect(hourIn(F, 'Etc/UTC')).toBe('20:00');
  });

  it('is looked for once', () => {
    const { Fmt, made } = iPhone(NOT_THERE);
    const F = anyZone(Fmt);
    for (let i = 0; i < 3; i++) hourIn(F, 'US/Pacific');
    expect(made).toEqual(['America/Los_Angeles', 'America/Los_Angeles', 'America/Los_Angeles']);
  });

  it('is fine when it is the one the phone is in', () => {
    const { Fmt, made } = iPhone(/^Etc\/GMT/, 'Etc/GMT-3');
    expect(hourIn(anyZone(Fmt), 'Etc/GMT-3')).toBe('23:00');
    expect(made).toEqual(['Etc/GMT-3']);
  });

  it('still has to exist', () => {
    const F = anyZone(Real);
    expect(() => hourIn(F, 'Nowhere/Land')).toThrow(RangeError);
    install(iPhone(NOT_THERE).Fmt);
    expect(isValidTimezone('Asia/Kolkata')).toBe(true);
    expect(isValidTimezone('Nowhere/Land')).toBe(false);
  });

  it("holds for the platform's own dates", () => {
    install(iPhone(NOT_THERE).Fmt);
    expect(localParts(at as never, 'Asia/Kolkata')).toMatchObject({ year: 2026, month: 7, day: 2, hour: 1, minute: 30 });
  });

  it('is otherwise the real thing', () => {
    const F = anyZone(Real);
    expect(new F('en-US')).toBeInstanceOf(F);
    expect(F('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(at)).toBe(new Real('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(at));
    expect(F.supportedLocalesOf(['en-US'])).toEqual(['en-US']);
    expect(new F().resolvedOptions().timeZone).toBe(new Real().resolvedOptions().timeZone);
  });
});

/** One per zone: making one takes far longer than asking it, and they are asked tens of thousands of times. */
const wallClocks = new Map<string, Intl.DateTimeFormat>();
const wallClock = (timeZone: string): Intl.DateTimeFormat => {
  const made = wallClocks.get(timeZone) ?? new Real('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  wallClocks.set(timeZone, made);
  return made;
};

/** What iOS says of a zone, here worked out from Node's own data. */
const offsetOf: OffsetOf = (zone, at) => {
  try {
    const p = Object.fromEntries(wallClock(zone).formatToParts(at).map((x) => [x.type, Number(x.value)]));
    return (Date.UTC(p['year']!, p['month']! - 1, p['day'], p['hour'], p['minute'], p['second']) - Math.floor(at / 1000) * 1000) / 1000;
  } catch {
    return null;
  }
};

/** An iPhone set to 12 hours, whose formatter goes by that and not by what it is asked. */
const Twelve = function (locales?: string, options?: Intl.DateTimeFormatOptions) {
  if (options?.hour === undefined) return new Real(locales, options);
  return new Real(locales, { ...options, hourCycle: undefined, hour12: true });
} as unknown as typeof Intl.DateTimeFormat;
Object.defineProperty(Twelve, 'prototype', { value: Real.prototype });
Twelve.supportedLocalesOf = Real.supportedLocalesOf;

describe('a 24-hour clock', () => {
  const zones = ['UTC', 'America/New_York', 'Asia/Kolkata', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/London', 'America/St_Johns'];
  // ~120 evenly-spaced instants across 2026 plus dense windows around every DST transition
  const times = [
    ...Array.from({ length: 120 }, (_, i) => Date.UTC(2026, 0, 1) + i * 4399 * 60_000),
    ...['2026-03-08T07:00:00Z', '2026-04-04T15:30:00Z', '2026-04-05T14:45:00Z', '2026-10-03T16:00:00Z', '2026-11-01T06:00:00Z'].flatMap((iso) => {
      const center = Date.parse(iso);
      return Array.from({ length: 9 }, (_, j) => center + (j - 4) * 30 * 60_000);
    }),
  ];
  const dated = { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' } as const;
  const clock = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;

  it('is written just as elsewhere, in every zone and through every change of the clocks', () => {
    const F = anyZone(Twelve, offsetOf);
    for (const timeZone of zones) {
      for (const [locale, wish] of [['en-US', dated], ['en-GB', clock]] as const) {
        const [ours, real] = [new F(locale, { ...wish, timeZone }), new Real(locale, { ...wish, timeZone })];
        expect(times.map((t) => ours.format(t)), `${locale} ${timeZone}`).toEqual(times.map((t) => real.format(t)));
        expect(times.map((t) => ours.formatToParts(t)), `${locale} ${timeZone}`).toEqual(times.map((t) => real.formatToParts(t)));
      }
    }
  }, 30_000); // 44,000 dates written out: 0.4 s here, but 3.5 s and more on CI's runner

  it('keeps the afternoon in the afternoon where the phone would not', () => {
    const wish = { ...dated, timeZone: 'America/New_York' };
    const one = Date.parse('2026-03-10T17:05:00Z');
    const hour = (f: Intl.DateTimeFormat) => f.formatToParts(one).find((p) => p.type === 'hour')?.value;
    expect(hour(new Twelve('en-US', wish))).toBe('01');
    expect(hour(new (anyZone(Twelve, offsetOf))('en-US', wish))).toBe('13');
    // the other way it is asked for (packages/ui/src/today-itinerary.ts)
    expect(hour(new (anyZone(Twelve, offsetOf))('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }))).toBe('13');
  });

  it('leaves every other way of writing to the phone', () => {
    const F = anyZone(Real, offsetOf);
    for (const wish of [{ hour: 'numeric', minute: '2-digit', hourCycle: 'h12' }, { month: 'short', day: 'numeric' }, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }] as const) {
      expect(new F('en-US', { ...wish, timeZone: 'Asia/Tokyo' }).format(at)).toBe(new Real('en-US', { ...wish, timeZone: 'Asia/Tokyo' }).format(at));
    }
    expect(() => new F('en-US', { ...dated, timeZone: 'Nowhere/Land' })).toThrow(RangeError);
  });
});
