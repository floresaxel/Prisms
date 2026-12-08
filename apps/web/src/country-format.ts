/**
 * Regional preset bundles for Settings › Region & date/week formats.
 *
 * Picking a country applies all six per-device formatting preferences together
 * (task due date, note date display, default note title, agenda date range,
 * week numbering, and 12h/24h time format). Changing any single preference away
 * from a bundle makes `detectCountryPreset` report `'custom'`, and matching a
 * bundle automatically shows that country again.
 */
import { setRangeFormatPref, type RangeFormat } from './agenda-range';
import { setDueDateFormatPref, type DueDateFormat } from './due-date-format';
import { setNoteDateFormatPref, setNoteTitleFormatPref, type NoteDateFormat } from './note-date-format';
import { setTimeFormatPref, type TimeFormat } from './time-format';
import { setWeekFormatPref, type WeekFormat } from './week-format';

export interface FormatBundle {
  dueDate: DueDateFormat;
  noteDate: NoteDateFormat;
  noteTitle: NoteDateFormat;
  agendaRange: RangeFormat;
  weekFormat: WeekFormat;
  timeFormat: TimeFormat;
}

export type CountryPresetId = 'us' | 'gb' | 'ca' | 'mx' | 'de' | 'fr' | 'es' | 'jp' | 'au' | 'iso';

export interface CountryPreset {
  id: CountryPresetId;
  label: string;
  formats: FormatBundle;
}

export const COUNTRY_PRESETS: readonly CountryPreset[] = [
  {
    id: 'us',
    label: 'United States',
    formats: {
      dueDate: 'mm-dd',
      noteDate: 'mmm-dd-yyyy',
      noteTitle: 'mmm-dd-yyyy',
      agendaRange: 'month-days',
      weekFormat: 'us',
      timeFormat: '12h',
    },
  },
  {
    id: 'gb',
    label: 'United Kingdom',
    formats: {
      dueDate: 'dd-mmm',
      noteDate: 'long',
      noteTitle: 'long',
      agendaRange: 'month-days',
      weekFormat: 'iso',
      timeFormat: '24h',
    },
  },
  {
    id: 'ca',
    label: 'Canada',
    formats: {
      dueDate: 'mmm-dd',
      noteDate: 'iso',
      noteTitle: 'iso',
      agendaRange: 'month-days',
      weekFormat: 'us',
      timeFormat: '12h',
    },
  },
  {
    id: 'mx',
    label: 'Mexico',
    formats: {
      dueDate: 'dd-mm',
      noteDate: 'dd-mm-yyyy',
      noteTitle: 'dd-mm-yyyy',
      agendaRange: 'month-days',
      weekFormat: 'us',
      timeFormat: '12h',
    },
  },
  {
    id: 'de',
    label: 'Germany',
    formats: {
      dueDate: 'dd-mm',
      noteDate: 'dd-mm-yyyy',
      noteTitle: 'dd-mm-yyyy',
      agendaRange: 'week',
      weekFormat: 'iso',
      timeFormat: '24h',
    },
  },
  {
    id: 'fr',
    label: 'France',
    formats: {
      dueDate: 'dd-mm',
      noteDate: 'dd-mm-yyyy',
      noteTitle: 'long',
      agendaRange: 'month-days',
      weekFormat: 'iso',
      timeFormat: '24h',
    },
  },
  {
    id: 'es',
    label: 'Spain',
    formats: {
      dueDate: 'dd-mm',
      noteDate: 'dd-mm-yyyy',
      noteTitle: 'dd-mm-yyyy',
      agendaRange: 'month-days',
      weekFormat: 'iso',
      timeFormat: '24h',
    },
  },
  {
    id: 'jp',
    label: 'Japan',
    formats: {
      dueDate: 'iso',
      noteDate: 'iso',
      noteTitle: 'iso',
      agendaRange: 'dates',
      weekFormat: 'us',
      timeFormat: '24h',
    },
  },
  {
    id: 'au',
    label: 'Australia',
    formats: {
      dueDate: 'dd-mmm',
      noteDate: 'dd-mmm-yyyy',
      noteTitle: 'long',
      agendaRange: 'month-days',
      weekFormat: 'iso',
      timeFormat: '12h',
    },
  },
  {
    id: 'iso',
    label: 'International / ISO',
    formats: {
      dueDate: 'iso',
      noteDate: 'iso',
      noteTitle: 'iso',
      agendaRange: 'dates',
      weekFormat: 'iso',
      timeFormat: '24h',
    },
  },
];

export const isCountryPresetId = (v: string): v is CountryPresetId => COUNTRY_PRESETS.some((p) => p.id === v);

function matchesBundle(a: FormatBundle, b: FormatBundle): boolean {
  return (
    a.dueDate === b.dueDate &&
    a.noteDate === b.noteDate &&
    a.noteTitle === b.noteTitle &&
    a.agendaRange === b.agendaRange &&
    a.weekFormat === b.weekFormat &&
    a.timeFormat === b.timeFormat
  );
}

/** Return the matching regional preset, or `'custom'` when the user customized any option. */
export function detectCountryPreset(current: FormatBundle): CountryPresetId | 'custom' {
  return COUNTRY_PRESETS.find((p) => matchesBundle(p.formats, current))?.id ?? 'custom';
}

/** Apply all six preferences for a regional preset at once. Returns `false` if unknown/`'custom'`. */
export function applyCountryPreset(id: string): boolean {
  const preset = COUNTRY_PRESETS.find((p) => p.id === id);
  if (!preset) return false;
  const { dueDate, noteDate, noteTitle, agendaRange, weekFormat, timeFormat } = preset.formats;
  setDueDateFormatPref(dueDate);
  setNoteDateFormatPref(noteDate);
  setNoteTitleFormatPref(noteTitle);
  setRangeFormatPref(agendaRange);
  setWeekFormatPref(weekFormat);
  setTimeFormatPref(timeFormat);
  return true;
}
