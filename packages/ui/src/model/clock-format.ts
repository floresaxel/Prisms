/**
 * 12-hour ("9:10 PM") or 24-hour ("21:10") clock times.
 *
 * Until it is picked in Settings it follows the browser's language (an en-US
 * browser reads 12-hour, en-GB 24-hour). Once picked it is per-device
 * (localStorage), like the other display formats: it applies the moment it is
 * picked, with nothing to sync. The store is module-level so Settings (which
 * writes it) and the rows (which read it) stay in step.
 *
 * Also the text a time field reads back: `parseClockText` takes either style,
 * so "21:10", "2110", "9:10 pm" and "9:10p" all work whatever the setting.
 */
import { useSyncExternalStore } from 'react';

export const CLOCK_FORMAT_KEY = 'prisms.clock.format';

export type ClockFormat = '12h' | '24h';

export const CLOCK_FORMATS: readonly { value: ClockFormat; label: string }[] = [
  { value: '12h', label: '12-hour' },
  { value: '24h', label: '24-hour' },
];

export const isClockFormat = (v: string): v is ClockFormat => v === '12h' || v === '24h';

/** The answer, and the maker it came from: every row asks, and building a formatter is dear. */
let asked: { intl: typeof Intl.DateTimeFormat; format: ClockFormat } | null = null;

/** What the browser's language writes: 12-hour unless it says otherwise. */
export function localeClockFormat(): ClockFormat {
  if (asked?.intl === Intl.DateTimeFormat) return asked.format;
  try {
    const cycle = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle;
    asked = { intl: Intl.DateTimeFormat, format: cycle === 'h23' || cycle === 'h24' ? '24h' : '12h' };
    return asked.format;
  } catch {
    return '12h';
  }
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** "HH:MM" (24 h, as stored) → how it is shown: "21:10" or "9:10 PM". Junk comes back as it came. */
export function formatClock(hhmm: string, format: ClockFormat): string {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  const h = Number(m[1]);
  if (format === '24h') return hhmm;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * What was typed in a time field → "HH:MM" (24 h), or null when it is not a time.
 * An hour of 1–12 with no AM/PM is read in 24-hour terms, unless `pmIfBare` is
 * given (a 12-hour field): then a bare hour keeps that half of the day.
 */
export function parseClockText(text: string, pmIfBare?: boolean): string | null {
  const t = text.trim().toLowerCase().replace(/[\s.]/g, '');
  const m = /^(\d{1,2})(?::(\d{2})|(\d{2}))?(am|pm|a|p)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? m[3] ?? '0');
  if (min > 59) return null;
  const mer = m[4]?.[0] as 'a' | 'p' | undefined;
  if (mer) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (mer === 'p' ? 12 : 0);
  } else {
    if (h > 23) return null;
    if (pmIfBare !== undefined && h >= 1 && h <= 12) h = (h % 12) + (pmIfBare ? 12 : 0);
  }
  return `${pad(h)}:${pad(min)}`;
}

/** "HH:MM" moved by `minutes`, wrapping round the day. */
export function shiftClock(hhmm: string, minutes: number): string {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  const total = (((Number(m[1]) * 60 + Number(m[2]) + minutes) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/** `Intl.DateTimeFormat` options that write hours the chosen way. */
export const hourOptions = (format: ClockFormat): Intl.DateTimeFormatOptions => ({ hour: 'numeric', minute: '2-digit', hourCycle: format === '24h' ? 'h23' : 'h12' });

// --- the stored preference ------------------------------------------------

const listeners = new Set<() => void>();

function readFormat(): ClockFormat {
  try {
    const stored = localStorage.getItem(CLOCK_FORMAT_KEY) ?? '';
    return isClockFormat(stored) ? stored : localeClockFormat();
  } catch {
    return localeClockFormat();
  }
}

function onStorage(e: StorageEvent): void {
  if (e.key !== null && e.key !== CLOCK_FORMAT_KEY) return;
  for (const l of [...listeners]) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (listeners.size === 1) window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

export function setClockFormatPref(format: string): void {
  if (!isClockFormat(format)) return;
  try {
    localStorage.setItem(CLOCK_FORMAT_KEY, format);
  } catch {
    /* best-effort */
  }
  for (const l of [...listeners]) l();
}

/** The live clock format. Re-renders its caller when Settings changes it. */
export function useClockFormatPref(): ClockFormat {
  return useSyncExternalStore(subscribe, readFormat, localeClockFormat);
}
