/**
 * Reserved hours (Settings › Reserved hours): the hours left for work are every
 * minute of the day not reserved, and the default leaves exactly the old
 * 08:00–20:00 window.
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_RESERVED_HOURS, DEFAULT_WINDOWS, reservedHoursSchema, reservedSpans, windowsFromReserved } from '../../src';

const span = (w: { startMinute: number; endMinute: number }) => [w.startMinute, w.endMinute];

describe('windowsFromReserved', () => {
  it('leaves the old 08:00–20:00 day by default (null, or the default list)', () => {
    expect(windowsFromReserved(null).map(span)).toEqual(DEFAULT_WINDOWS.map(span));
    expect(windowsFromReserved(DEFAULT_RESERVED_HOURS).map(span)).toEqual([[480, 1200]]);
  });

  it('nothing reserved is the whole day', () => {
    expect(windowsFromReserved([]).map(span)).toEqual([[0, 1440]]);
  });

  it('cuts a midday stretch out of the day', () => {
    expect(windowsFromReserved([{ start: 1200, end: 480 }, { start: 720, end: 780 }]).map(span)).toEqual([
      [480, 720],
      [780, 1200],
    ]);
  });

  it('merges overlapping stretches, and an overnight one ending at midnight', () => {
    expect(reservedSpans([{ start: 1320, end: 0 }, { start: 1260, end: 1380 }, { start: 0, end: 360 }])).toEqual([
      { start: 0, end: 360 },
      { start: 1260, end: 1440 },
    ]);
    expect(windowsFromReserved([{ start: 1320, end: 0 }, { start: 0, end: 360 }]).map(span)).toEqual([[360, 1320]]);
  });

  it('everything reserved leaves no window', () => {
    expect(windowsFromReserved([{ start: 0, end: 1440 }])).toEqual([]);
  });
});

describe('reservedHoursSchema', () => {
  it('takes overnight stretches and refuses one whose ends meet', () => {
    expect(reservedHoursSchema.safeParse([{ start: 1200, end: 480 }]).success).toBe(true);
    expect(reservedHoursSchema.safeParse([{ start: 600, end: 600 }]).success).toBe(false);
    expect(reservedHoursSchema.safeParse([{ start: -5, end: 60 }]).success).toBe(false);
    expect(reservedHoursSchema.safeParse(Array.from({ length: 13 }, () => ({ start: 0, end: 60 }))).success).toBe(false);
  });
});
