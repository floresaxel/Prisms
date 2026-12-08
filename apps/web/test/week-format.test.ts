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

import { act, cleanup, render, screen } from '@testing-library/react';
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

describe('weekNumberOf — ISO (Mon–Sun)', () => {
  it('defaults to ISO Mon–Sun', () => {
    expect(DEFAULT_WEEK_FORMAT).toBe('iso');
    expect(weekNumberOf('2026-12-08')).toEqual({ year: 2026, week: 50 });
    expect(weekNumberOf('2026-12-06')).toEqual({ year: 2026, week: 49 }); // Sunday closes W49
    expect(weekNumberOf('2026-12-07')).toEqual({ year: 2026, week: 50 }); // Monday opens W50
  });

  it('handles year boundaries by Thursday ownership', () => {
    expect(weekNumberOf('2026-01-01', 'iso')).toEqual({ year: 2026, week: 1 }); // Thu
    expect(weekNumberOf('2025-12-29', 'iso')).toEqual({ year: 2026, week: 1 }); // Mon in W1 2026
    expect(weekNumberOf('2027-01-01', 'iso')).toEqual({ year: 2026, week: 53 }); // Fri -> Thu is 2026-12-31
    expect(weekNumberOf('2027-01-03', 'iso')).toEqual({ year: 2026, week: 53 }); // Sun
    expect(weekNumberOf('2027-01-04', 'iso')).toEqual({ year: 2027, week: 1 }); // Mon
  });
});

describe('weekNumberOf — US (Sun–Sat)', () => {
  it('starts weeks on Sunday and puts Jan 1 in week 1', () => {
    expect(weekNumberOf('2026-12-05', 'us')).toEqual({ year: 2026, week: 49 }); // Saturday closes W49
    expect(weekNumberOf('2026-12-06', 'us')).toEqual({ year: 2026, week: 50 }); // Sunday opens W50
    expect(weekNumberOf('2026-12-08', 'us')).toEqual({ year: 2026, week: 50 });
  });

  it('keeps every Sun–Sat week consistent across year boundaries', () => {
    expect(weekNumberOf('2023-01-01', 'us')).toEqual({ year: 2023, week: 1 }); // Sun Jan 1
    expect(weekNumberOf('2022-12-31', 'us')).toEqual({ year: 2022, week: 53 }); // Sat Dec 31
    expect(weekNumberOf('2022-01-01', 'us')).toEqual({ year: 2022, week: 1 }); // Sat Jan 1
    expect(weekNumberOf('2021-12-26', 'us')).toEqual({ year: 2022, week: 1 }); // Sun of week with Jan 1 2022
    expect(weekNumberOf('2021-12-25', 'us')).toEqual({ year: 2021, week: 52 });
    expect(weekNumberOf('2026-12-27', 'us')).toEqual({ year: 2027, week: 1 }); // Sun of week with Jan 1 2027
    expect(weekNumberOf('2027-01-01', 'us')).toEqual({ year: 2027, week: 1 });
  });

  it('returns { year: 0, week: 0 } for invalid or non-existent dates', () => {
    expect(weekNumberOf('not-a-date')).toEqual({ year: 0, week: 0 });
    expect(weekNumberOf('2026-02-30')).toEqual({ year: 0, week: 0 });
    expect(weekNumberOf('2026-13-01')).toEqual({ year: 0, week: 0 });
  });
});

describe('formatWeekNumber & formatWeekRange', () => {
  it('formats a single day as W<n> and empty string for invalid input', () => {
    expect(formatWeekNumber('2026-12-04', 'iso')).toBe('W49');
    expect(formatWeekNumber('2026-12-06', 'iso')).toBe('W49');
    expect(formatWeekNumber('2026-12-06', 'us')).toBe('W50');
    expect(formatWeekNumber('2026-01-01', 'iso')).toBe('W1');
    expect(formatWeekNumber('bad-date')).toBe('');
  });

  it('formats single-week and multi-week ranges cleanly', () => {
    expect(formatWeekRange('2026-12-08', '2026-12-08', 'iso')).toBe('W50'); // 1-day
    expect(formatWeekRange('2026-12-07', '2026-12-13', 'iso')).toBe('W50'); // 1 ISO week
    expect(formatWeekRange('2026-12-06', '2026-12-12', 'iso')).toBe('W49–W50'); // spans Sun->Mon in ISO
    expect(formatWeekRange('2026-12-06', '2026-12-12', 'us')).toBe('W50'); // 1 US week
    expect(formatWeekRange('2026-12-07', '2026-12-20', 'iso')).toBe('W50–W51'); // 2 weeks
    expect(formatWeekRange('2026-12-28', '2027-01-10', 'iso')).toBe('W53–W1'); // year boundary
    expect(formatWeekRange('bad', '2026-12-08')).toBe('');
  });
});

describe('week format contract & live preference store', () => {
  it('matches the exact public option list and validator', () => {
    expect(WEEK_FORMAT_KEY).toBe('prisms.week.format');
    expect(WEEK_FORMATS).toEqual([
      {
        value: 'iso',
        label: 'ISO (Mon–Sun)',
        description: 'Weeks start on Monday; week 1 has the year’s first Thursday',
      },
      {
        value: 'us',
        label: 'US (Sun–Sat)',
        description: 'Weeks start on Sunday; week 1 contains Jan 1',
      },
    ]);
    expect(isWeekFormat('iso')).toBe(true);
    expect(isWeekFormat('us')).toBe(true);
    expect(isWeekFormat('uk')).toBe(false);
    expect(isWeekFormat('')).toBe(false);
  });

  function Reader() {
    const fmt = useWeekFormatPref();
    return createElement('span', { 'data-testid': 'wk-pref' }, fmt);
  }

  it('persists, ignores invalid values, and notifies React subscribers live', () => {
    render(createElement(Reader));
    expect(screen.getByTestId('wk-pref').textContent).toBe('iso');

    act(() => setWeekFormatPref('us'));
    expect(screen.getByTestId('wk-pref').textContent).toBe('us');
    expect(storage.getItem(WEEK_FORMAT_KEY)).toBe('us');

    act(() => setWeekFormatPref('bogus'));
    expect(screen.getByTestId('wk-pref').textContent).toBe('us');
    expect(storage.getItem(WEEK_FORMAT_KEY)).toBe('us');

    // Cross-tab storage event also updates live
    storage.setItem(WEEK_FORMAT_KEY, 'iso');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: WEEK_FORMAT_KEY, newValue: 'iso' }));
    });
    expect(screen.getByTestId('wk-pref').textContent).toBe('iso');
  });
});
