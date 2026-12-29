import { describe, expect, it } from 'vitest';

import { dateText } from '../src/date-text';

const SHAPES: Intl.DateTimeFormatOptions[] = [
  { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' },
  { day: 'numeric', month: 'short', timeZone: 'UTC' },
  { month: 'long', year: 'numeric', timeZone: 'UTC' },
  { month: 'short', timeZone: 'UTC' },
  { weekday: 'narrow', timeZone: 'UTC' },
  { weekday: 'short', day: 'numeric', month: 'short' },
  { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' },
];

describe('dateText', () => {
  it('says what toLocaleDateString says, for every shape the app uses, all year round', () => {
    for (const locale of [undefined, 'en-GB', 'de-DE']) {
      for (const options of SHAPES) {
        for (let i = 0; i < 400; i += 7) {
          const d = new Date(Date.UTC(2026, 0, 1 + i, (i * 5) % 24, 30));
          expect(dateText(d, locale, options)).toBe(d.toLocaleDateString(locale, options));
        }
      }
    }
    expect(dateText(new Date('nonsense'), undefined, SHAPES[0]!)).toBe(new Date('nonsense').toLocaleDateString(undefined, SHAPES[0]));
  });
});