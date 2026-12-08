// @vitest-environment jsdom
/**
 * Week numbering preference & cross-thread contract (`week-format.ts`).
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_WEEK_FORMAT,
  formatWeekNumber,
  isWeekFormat,
  setWeekFormatPref,
  useWeekFormatPref,
  WEEK_FORMAT_KEY,
  WEEK_FORMATS,
  weekNumberOf,
} from '../src/week-format';
import { installMemoryStorage } from './util/memory-storage';

let storage: Storage;

beforeEach(() => {
  storage = installMemoryStorage();
});

afterEach(() => {
  cleanup();
  storage.clear();
});

describe('week-format contract & constants', () => {
  it('exports the exact cross-thread contract values', () => {
    expect(WEEK_FORMAT_KEY).toBe('prisms.week.format');
    expect(DEFAULT_WEEK_FORMAT).toBe('iso');
    expect(WEEK_FORMATS).toEqual([
      { value: 'iso', label: 'ISO (Mon–Sun)', description: 'Weeks start on Monday; week 1 has the year’s first Thursday' },
      { value: 'us', label: 'US (Sun–Sat)', description: 'Weeks start on Sunday; week 1 contains Jan 1' },
    ]);
    expect(isWeekFormat('iso')).toBe(true);
    expect(isWeekFormat('us')).toBe(true);
    expect(isWeekFormat('eu')).toBe(false);
  });
});

describe('weekNumberOf & formatWeekNumber', () => {
  it('computes ISO weeks (Mon–Sun, first Thursday owns week 1)', () => {
    // 2026-01-01 is Thursday -> ISO week 1 of 2026 starts Mon 2025-12-29
    expect(weekNumberOf('2025-12-28', 'iso')).toEqual({ year: 2025, week: 52 });
    expect(weekNumberOf('2025-12-29', 'iso')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-01', 'iso')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-04', 'iso')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-05', 'iso')).toEqual({ year: 2026, week: 2 });

    // 2027-01-01 is Friday -> still ISO week 53 of 2026 until Sun 2027-01-03
    expect(weekNumberOf('2027-01-01', 'iso')).toEqual({ year: 2026, week: 53 });
    expect(weekNumberOf('2027-01-03', 'iso')).toEqual({ year: 2026, week: 53 });
    expect(weekNumberOf('2027-01-04', 'iso')).toEqual({ year: 2027, week: 1 });

    // 2026-12-01 (Tue) -> W49; 2026-12-08 (Tue) -> W50
    expect(weekNumberOf('2026-12-01', 'iso')).toEqual({ year: 2026, week: 49 });
    expect(weekNumberOf('2026-12-08', 'iso')).toEqual({ year: 2026, week: 50 });
  });

  it('computes US weeks (Sun–Sat, week 1 contains Jan 1)', () => {
    // 2026-01-01 is Thursday -> US week 1 of 2026 is Sun 2025-12-28 .. Sat 2026-01-03
    expect(weekNumberOf('2025-12-27', 'us')).toEqual({ year: 2025, week: 52 });
    expect(weekNumberOf('2025-12-28', 'us')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-01', 'us')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-03', 'us')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-04', 'us')).toEqual({ year: 2026, week: 2 });

    // 2027-01-01 is Friday -> US week 1 of 2027 starts Sun 2026-12-27
    expect(weekNumberOf('2026-12-26', 'us')).toEqual({ year: 2026, week: 52 });
    expect(weekNumberOf('2026-12-27', 'us')).toEqual({ year: 2027, week: 1 });
    expect(weekNumberOf('2027-01-01', 'us')).toEqual({ year: 2027, week: 1 });

    // 2022 had 53 Saturdays (Jan 1 Sat .. Dec 31 Sat) -> 53 US weeks, 2023-01-01 Sun starts week 1
    expect(weekNumberOf('2022-12-31', 'us')).toEqual({ year: 2022, week: 53 });
    expect(weekNumberOf('2023-01-01', 'us')).toEqual({ year: 2023, week: 1 });
  });

  it('distinguishes Sunday boundary dates between ISO and US', () => {
    // Sun 2026-08-16 closes ISO W33, but opens US W34
    expect(weekNumberOf('2026-08-16', 'iso')).toEqual({ year: 2026, week: 33 });
    expect(weekNumberOf('2026-08-16', 'us')).toEqual({ year: 2026, week: 34 });
  });

  it('formats week numbers with zero-padded W prefix and handles leap/invalid dates', () => {
    expect(formatWeekNumber('2026-01-01')).toBe('W01');
    expect(formatWeekNumber('2026-12-01')).toBe('W49');
    expect(formatWeekNumber('2027-01-01', 'iso')).toBe('W53');
    expect(formatWeekNumber('2027-01-01', 'us')).toBe('W01');
    expect(formatWeekNumber('2024-02-29', 'iso')).toBe('W09');

    expect(weekNumberOf('not-a-date')).toEqual({ year: 0, week: 0 });
    expect(weekNumberOf('2026-02-30')).toEqual({ year: 0, week: 0 });
    expect(formatWeekNumber('not-a-date')).toBe('');
  });
});

describe('week format preference store', () => {
  it('defaults to iso, updates live hooks, and persists to localStorage', () => {
    const a = renderHook(() => useWeekFormatPref());
    const b = renderHook(() => useWeekFormatPref());
    expect(a.result.current).toBe('iso');

    act(() => setWeekFormatPref('us'));
    expect(a.result.current).toBe('us');
    expect(b.result.current).toBe('us');
    expect(storage.getItem(WEEK_FORMAT_KEY)).toBe('us');

    act(() => setWeekFormatPref('invalid'));
    expect(a.result.current).toBe('us');
  });

  it('syncs across tabs via storage events', () => {
    const { result } = renderHook(() => useWeekFormatPref());
    act(() => {
      storage.setItem(WEEK_FORMAT_KEY, 'us');
      window.dispatchEvent(new StorageEvent('storage', { key: WEEK_FORMAT_KEY }));
    });
    expect(result.current).toBe('us');
  });
});
