// @vitest-environment jsdom
/**
 * Week-number formatting and preference contract (`week-format.ts`):
 *  - ISO-8601 (Mon–Sun; week 1 contains the year's first Thursday) vs US
 *    (Sun–Sat; week 1 contains Jan 1);
 *  - year-boundary dates (week 53 / week 1) in UTC so local zone never shifts;
 *  - live `useSyncExternalStore` + `localStorage` preference shared with Settings,
 *    Journal, and Agenda.
 */
import { createElement } from 'react';

import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_WEEK_FORMAT,
  formatWeekNumber,
  formatWeekRange,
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
    expect(isWeekFormat('')).toBe(false);
  });
});

describe('weekNumberOf & formatWeekNumber', () => {
  it('computes ISO weeks (Mon–Sun, first Thursday owns week 1)', () => {
    expect(weekNumberOf('2025-12-28', 'iso')).toEqual({ year: 2025, week: 52 });
    expect(weekNumberOf('2025-12-29', 'iso')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-01', 'iso')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-04', 'iso')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-05', 'iso')).toEqual({ year: 2026, week: 2 });

    expect(weekNumberOf('2027-01-01', 'iso')).toEqual({ year: 2026, week: 53 });
    expect(weekNumberOf('2027-01-03', 'iso')).toEqual({ year: 2026, week: 53 });
    expect(weekNumberOf('2027-01-04', 'iso')).toEqual({ year: 2027, week: 1 });

    expect(weekNumberOf('2026-12-01', 'iso')).toEqual({ year: 2026, week: 49 });
    expect(weekNumberOf('2026-12-06', 'iso')).toEqual({ year: 2026, week: 49 });
    expect(weekNumberOf('2026-12-07', 'iso')).toEqual({ year: 2026, week: 50 });
    expect(weekNumberOf('2026-12-08', 'iso')).toEqual({ year: 2026, week: 50 });
  });

  it('computes US weeks (Sun–Sat, week 1 contains Jan 1)', () => {
    expect(weekNumberOf('2025-12-27', 'us')).toEqual({ year: 2025, week: 52 });
    expect(weekNumberOf('2025-12-28', 'us')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-01', 'us')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-03', 'us')).toEqual({ year: 2026, week: 1 });
    expect(weekNumberOf('2026-01-04', 'us')).toEqual({ year: 2026, week: 2 });

    expect(weekNumberOf('2026-12-05', 'us')).toEqual({ year: 2026, week: 49 });
    expect(weekNumberOf('2026-12-06', 'us')).toEqual({ year: 2026, week: 50 });
    expect(weekNumberOf('2026-12-26', 'us')).toEqual({ year: 2026, week: 52 });
    expect(weekNumberOf('2026-12-27', 'us')).toEqual({ year: 2027, week: 1 });
    expect(weekNumberOf('2027-01-01', 'us')).toEqual({ year: 2027, week: 1 });

    expect(weekNumberOf('2022-12-31', 'us')).toEqual({ year: 2022, week: 53 });
    expect(weekNumberOf('2023-01-01', 'us')).toEqual({ year: 2023, week: 1 });
  });

  it('distinguishes Sunday boundary dates between ISO and US', () => {
    expect(weekNumberOf('2026-08-16', 'iso')).toEqual({ year: 2026, week: 33 });
    expect(weekNumberOf('2026-08-16', 'us')).toEqual({ year: 2026, week: 34 });
  });

  it('formats week numbers with W prefix and handles leap/invalid dates', () => {
    expect(formatWeekNumber('2026-01-01')).toBe('W1');
    expect(formatWeekNumber('2026-12-01')).toBe('W49');
    expect(formatWeekNumber('2026-12-06', 'iso')).toBe('W49');
    expect(formatWeekNumber('2026-12-06', 'us')).toBe('W50');
    expect(formatWeekNumber('2027-01-01', 'iso')).toBe('W53');
    expect(formatWeekNumber('2027-01-01', 'us')).toBe('W1');
    expect(formatWeekNumber('2024-02-29', 'iso')).toBe('W9');

    expect(weekNumberOf('not-a-date')).toEqual({ year: 0, week: 0 });
    expect(weekNumberOf('2026-02-30')).toEqual({ year: 0, week: 0 });
    expect(weekNumberOf('2026-13-01')).toEqual({ year: 0, week: 0 });
    expect(formatWeekNumber('not-a-date')).toBe('');
  });

  it('formats single-week and multi-week ranges cleanly', () => {
    expect(formatWeekRange('2026-12-08', '2026-12-08', 'iso')).toBe('W50');
    expect(formatWeekRange('2026-12-07', '2026-12-13', 'iso')).toBe('W50');
    expect(formatWeekRange('2026-12-06', '2026-12-12', 'iso')).toBe('W49–W50');
    expect(formatWeekRange('2026-12-06', '2026-12-12', 'us')).toBe('W50');
    expect(formatWeekRange('2026-12-07', '2026-12-20', 'iso')).toBe('W50–W51');
    expect(formatWeekRange('2026-12-28', '2027-01-10', 'iso')).toBe('W53–W1');
    expect(formatWeekRange('bad', '2026-12-08')).toBe('');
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

  function Reader() {
    const fmt = useWeekFormatPref();
    return createElement('span', { 'data-testid': 'wk-pref' }, fmt);
  }

  it('notifies React components and syncs across tabs via storage events', () => {
    render(createElement(Reader));
    expect(screen.getByTestId('wk-pref').textContent).toBe('iso');

    act(() => setWeekFormatPref('us'));
    expect(screen.getByTestId('wk-pref').textContent).toBe('us');

    act(() => {
      storage.setItem(WEEK_FORMAT_KEY, 'iso');
      window.dispatchEvent(new StorageEvent('storage', { key: WEEK_FORMAT_KEY }));
    });
    expect(screen.getByTestId('wk-pref').textContent).toBe('iso');
  });
});
