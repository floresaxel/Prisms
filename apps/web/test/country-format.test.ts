// @vitest-environment jsdom
/**
 * Country / region preset bundles (`country-format.ts`).
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isRangeFormat, RANGE_KEY, setRangeFormatPref, useRangeFormatPref } from '../src/agenda-range';
import {
  applyCountryPreset,
  COUNTRY_PRESETS,
  detectCountryPreset,
  isCountryPresetId,
} from '../src/country-format';
import { DUE_FORMAT_KEY, isDueDateFormat, setDueDateFormatPref, useDueDateFormatPref } from '../src/due-date-format';
import {
  isNoteDateFormat,
  NOTE_DATE_FORMAT_KEY,
  NOTE_TITLE_FORMAT_KEY,
  setNoteDateFormatPref,
  setNoteTitleFormatPref,
  useNoteDateFormatPref,
  useNoteTitleFormatPref,
} from '../src/note-date-format';
import { isTimeFormat, setTimeFormatPref, TIME_FORMAT_KEY, useTimeFormatPref } from '../src/time-format';
import { isWeekFormat, setWeekFormatPref, useWeekFormatPref, WEEK_FORMAT_KEY } from '../src/week-format';
import { installMemoryStorage } from './util/memory-storage';

let storage: Storage;

beforeEach(() => {
  storage = installMemoryStorage();
});

afterEach(() => {
  cleanup();
  storage.clear();
});

describe('COUNTRY_PRESETS integrity', () => {
  it('includes the expected common regions with valid, unique bundles', () => {
    const ids = COUNTRY_PRESETS.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['us', 'gb', 'ca', 'mx', 'de', 'fr', 'es', 'jp', 'au', 'iso']));

    const signatures = new Set<string>();
    for (const p of COUNTRY_PRESETS) {
      expect(isCountryPresetId(p.id)).toBe(true);
      expect(isDueDateFormat(p.formats.dueDate)).toBe(true);
      expect(isNoteDateFormat(p.formats.noteDate)).toBe(true);
      expect(isNoteDateFormat(p.formats.noteTitle)).toBe(true);
      expect(isRangeFormat(p.formats.agendaRange)).toBe(true);
      expect(isWeekFormat(p.formats.weekFormat)).toBe(true);
      expect(isTimeFormat(p.formats.timeFormat)).toBe(true);
      signatures.add(JSON.stringify(p.formats));
    }
    expect(signatures.size).toBe(COUNTRY_PRESETS.length);
  });
});

describe('applyCountryPreset & detectCountryPreset', () => {
  it('applies all six format preferences together and detects the active preset', () => {
    const { result } = renderHook(() => ({
      dueDate: useDueDateFormatPref(),
      noteDate: useNoteDateFormatPref(),
      noteTitle: useNoteTitleFormatPref(),
      agendaRange: useRangeFormatPref(),
      weekFormat: useWeekFormatPref(),
      timeFormat: useTimeFormatPref(),
    }));

    let applied = false;
    act(() => {
      applied = applyCountryPreset('us');
    });
    expect(applied).toBe(true);
    expect(result.current).toEqual({
      dueDate: 'mm-dd',
      noteDate: 'mmm-dd-yyyy',
      noteTitle: 'mmm-dd-yyyy',
      agendaRange: 'month-days',
      weekFormat: 'us',
      timeFormat: '12h',
    });
    expect(detectCountryPreset(result.current)).toBe('us');
    expect(storage.getItem(DUE_FORMAT_KEY)).toBe('mm-dd');
    expect(storage.getItem(NOTE_DATE_FORMAT_KEY)).toBe('mmm-dd-yyyy');
    expect(storage.getItem(NOTE_TITLE_FORMAT_KEY)).toBe('mmm-dd-yyyy');
    expect(storage.getItem(RANGE_KEY)).toBe('month-days');
    expect(storage.getItem(WEEK_FORMAT_KEY)).toBe('us');
    expect(storage.getItem(TIME_FORMAT_KEY)).toBe('12h');
  });

  it('switches to custom when any single field diverges, and snaps back when matched', () => {
    const { result } = renderHook(() => ({
      dueDate: useDueDateFormatPref(),
      noteDate: useNoteDateFormatPref(),
      noteTitle: useNoteTitleFormatPref(),
      agendaRange: useRangeFormatPref(),
      weekFormat: useWeekFormatPref(),
      timeFormat: useTimeFormatPref(),
    }));

    act(() => {
      applyCountryPreset('iso');
    });
    expect(detectCountryPreset(result.current)).toBe('iso');

    // Diverge each individual field one at a time and verify 'custom'
    act(() => setTimeFormatPref('12h'));
    expect(detectCountryPreset(result.current)).toBe('custom');
    act(() => setTimeFormatPref('24h'));
    expect(detectCountryPreset(result.current)).toBe('iso');

    act(() => setWeekFormatPref('us'));
    expect(detectCountryPreset(result.current)).toBe('jp'); // matches Japan bundle!
    act(() => setDueDateFormatPref('dd-mm'));
    expect(detectCountryPreset(result.current)).toBe('custom');

    act(() => {
      applyCountryPreset('de');
    });
    expect(detectCountryPreset(result.current)).toBe('de');

    act(() => setRangeFormatPref('month'));
    expect(detectCountryPreset(result.current)).toBe('custom');
    act(() => setRangeFormatPref('week'));
    expect(detectCountryPreset(result.current)).toBe('de');

    act(() => setNoteDateFormatPref('iso'));
    expect(detectCountryPreset(result.current)).toBe('custom');
    act(() => setNoteDateFormatPref('dd-mm-yyyy'));
    expect(detectCountryPreset(result.current)).toBe('de');

    act(() => setNoteTitleFormatPref('long'));
    expect(detectCountryPreset(result.current)).toBe('custom');
    act(() => setNoteTitleFormatPref('dd-mm-yyyy'));
    expect(detectCountryPreset(result.current)).toBe('de');
  });

  it('ignores custom or unknown preset ids without altering preferences', () => {
    const { result } = renderHook(() => useTimeFormatPref());
    act(() => {
      applyCountryPreset('us');
    });
    expect(result.current).toBe('12h');
    expect(applyCountryPreset('custom')).toBe(false);
    expect(applyCountryPreset('atlantis')).toBe(false);
    expect(result.current).toBe('12h');
  });
});
