// @vitest-environment jsdom
/**
 * 12h / 24h time display preference (`time-format.ts`).
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_TIME_FORMAT,
  formatClockParts,
  formatClockTime,
  formatHour,
  formatTimeInZone,
  isTimeFormat,
  localeClockFormat,
  setTimeFormatPref,
  TIME_FORMAT_KEY,
  TIME_FORMATS,
  useTimeFormatPref,
} from '../src/time-format';
import { installMemoryStorage } from './util/memory-storage';

let storage: Storage;

beforeEach(() => {
  storage = installMemoryStorage();
});

afterEach(() => {
  cleanup();
  storage.clear();
});

describe('formatHour & formatClockTime', () => {
  it('defaults to 24h mode for pure formatters and shares clock-format storage key', () => {
    expect(DEFAULT_TIME_FORMAT).toBe('24h');
    expect(TIME_FORMAT_KEY).toBe('prisms.clock.format');
    expect(formatHour(0)).toBe('00:00');
    expect(formatHour(4)).toBe('04:00');
    expect(formatHour(15)).toBe('15:00');
    expect(formatHour(23)).toBe('23:00');
  });

  it('formats all 24 hours cleanly in 24h mode (00:00–23:00)', () => {
    const out = Array.from({ length: 24 }, (_, h) => formatHour(h, '24h'));
    expect(out[0]).toBe('00:00');
    expect(out[9]).toBe('09:00');
    expect(out[12]).toBe('12:00');
    expect(out[23]).toBe('23:00');
    expect(out).toHaveLength(24);
    for (const item of out) expect(item).toMatch(/^\d{2}:00$/);
  });

  it('formats all 24 hours cleanly in 12h mode (12:00 am–11:00 pm)', () => {
    const out = Array.from({ length: 24 }, (_, h) => formatHour(h, '12h'));
    expect(out[0]).toBe('12:00 am');
    expect(out[1]).toBe('1:00 am');
    expect(out[4]).toBe('4:00 am');
    expect(out[11]).toBe('11:00 am');
    expect(out[12]).toBe('12:00 pm');
    expect(out[13]).toBe('1:00 pm');
    expect(out[23]).toBe('11:00 pm');
    for (const item of out) expect(item).toMatch(/^\d{1,2}:00 (am|pm)$/);
  });

  it('formats arbitrary hour/minute pairs and wall-clock parts', () => {
    expect(formatClockTime(9, 5, '24h')).toBe('09:05');
    expect(formatClockTime(9, 5, '12h')).toBe('9:05 am');
    expect(formatClockTime(0, 30, '12h')).toBe('12:30 am');
    expect(formatClockTime(12, 45, '12h')).toBe('12:45 pm');
    expect(formatClockTime(19, 7, '12h')).toBe('7:07 pm');

    expect(formatClockParts('07:05', '24h')).toEqual({ hour: '07', minute: '05', suffix: '' });
    expect(formatClockParts('07:05', '12h')).toEqual({ hour: '7', minute: '05', suffix: ' am' });
    expect(formatClockParts('00:00', '12h')).toEqual({ hour: '12', minute: '00', suffix: ' am' });
    expect(formatClockParts('21:00', '12h')).toEqual({ hour: '9', minute: '00', suffix: ' pm' });
  });

  it('formats current zone wall clock in both modes', () => {
    const at = new Date('2026-01-15T18:05:00Z');
    expect(formatTimeInZone('America/New_York', '24h', at)).toBe('13:05');
    expect(formatTimeInZone('America/New_York', '12h', at)).toBe('1:05 pm');
  });
});

describe('time format preference store', () => {
  it('validates offered formats', () => {
    for (const o of TIME_FORMATS) expect(isTimeFormat(o.value)).toBe(true);
    expect(isTimeFormat('military')).toBe(false);
    expect(isTimeFormat('')).toBe(false);
  });

  it('updates live hooks and ignores invalid values', () => {
    const a = renderHook(() => useTimeFormatPref());
    const b = renderHook(() => useTimeFormatPref());
    expect(a.result.current).toBe(localeClockFormat());

    act(() => setTimeFormatPref('12h'));
    expect(a.result.current).toBe('12h');
    expect(b.result.current).toBe('12h');
    expect(storage.getItem(TIME_FORMAT_KEY)).toBe('12h');

    act(() => setTimeFormatPref('bogus'));
    expect(a.result.current).toBe('12h');
    expect(storage.getItem(TIME_FORMAT_KEY)).toBe('12h');

    act(() => setTimeFormatPref('24h'));
    expect(a.result.current).toBe('24h');
    expect(b.result.current).toBe('24h');
  });

  it('syncs across tabs via storage events and tolerates unavailable storage', () => {
    const { result } = renderHook(() => useTimeFormatPref());
    act(() => {
      storage.setItem(TIME_FORMAT_KEY, '12h');
      window.dispatchEvent(new StorageEvent('storage', { key: TIME_FORMAT_KEY }));
    });
    expect(result.current).toBe('12h');

    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new Error('denied');
      },
      configurable: true,
    });
    const fallback = renderHook(() => useTimeFormatPref());
    expect(fallback.result.current).toBe(localeClockFormat());
    expect(() => setTimeFormatPref('12h')).not.toThrow();
  });
});
