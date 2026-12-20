/**
 * Reserved hours (Settings › Reserved hours): the hours left for work are every
 * minute of the day not reserved, and the default leaves exactly the old
 * 08:00–20:00 window.
 */
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_RESERVED_HOURS,
  DEFAULT_WINDOWS,
  normalizeReserved,
  reservedHoursSchema,
  reservedLength,
  reservedSpans,
  windowsFromReserved,
} from '../../src';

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

describe('normalizeReserved', () => {
  it('keeps a clean list as it is (the default stays the default)', () => {
    expect(normalizeReserved(DEFAULT_RESERVED_HOURS)).toEqual([{ start: 1200, end: 480 }]);
    expect(normalizeReserved([])).toEqual([]);
  });

  it('merges overlapping and touching stretches and sorts them', () => {
    expect(normalizeReserved([{ start: 780, end: 840 }, { start: 720, end: 800 }, { start: 840, end: 900 }])).toEqual([{ start: 720, end: 900 }]);
    expect(normalizeReserved([{ start: 1200, end: 480 }, { start: 720, end: 780 }])).toEqual([
      { start: 720, end: 780 },
      { start: 1200, end: 480 },
    ]);
  });

  it('joins a stretch split at midnight back into one overnight stretch', () => {
    expect(normalizeReserved([{ start: 0, end: 360 }, { start: 1320, end: 1440 }])).toEqual([{ start: 1320, end: 360 }]);
    expect(normalizeReserved([{ start: 1320, end: 0 }, { start: 1380, end: 120 }])).toEqual([{ start: 1320, end: 120 }]);
  });

  it('drops zero-length stretches and keeps a whole day whole', () => {
    expect(normalizeReserved([{ start: 600, end: 600 }, { start: 60, end: 120 }])).toEqual([{ start: 60, end: 120 }]);
    expect(normalizeReserved([{ start: 0, end: 1440 }])).toEqual([{ start: 0, end: 1440 }]);
    expect(normalizeReserved([{ start: 600, end: 300 }, { start: 200, end: 700 }])).toEqual([{ start: 0, end: 1440 }]);
  });

  it('covers exactly the hours it was given', () => {
    const list = [{ start: 1260, end: 60 }, { start: 30, end: 90 }, { start: 700, end: 720 }, { start: 710, end: 760 }];
    expect(windowsFromReserved(normalizeReserved(list))).toEqual(windowsFromReserved(list));
  });
});

describe('reservedLength', () => {
  it('counts across midnight', () => {
    expect(reservedLength({ start: 1200, end: 480 })).toBe(720);
    expect(reservedLength({ start: 720, end: 780 })).toBe(60);
    expect(reservedLength({ start: 1380, end: 0 })).toBe(60);
    expect(reservedLength({ start: 0, end: 1440 })).toBe(1440);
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
