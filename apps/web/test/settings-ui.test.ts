// @vitest-environment jsdom
/**
 * Settings screen & TimezoneClock UI tests:
 *  - No Save button; auto-save on day-reset hour, timezone, and device prefs
 *  - Day-reset hour rendered as formatted select (00:00–23:00 / 12:00 am–11:00 pm), never bare 0–23
 *  - Time & schedule vs Region & date/week formats sections
 *  - Week format live preview + Country preset bundle / Custom round-trip
 *  - TimezoneClock respects 24h vs 12h preference
 */
import { createElement } from 'react';

import { asEpochMillis, bucketDate } from '@prisms/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const settingsState = {
  hasRow: true,
  dayResetHour: 4,
  timezone: 'America/New_York',
  weatherLocation: null,
  journalDayLog: true,
  timezoneFollowDevice: false,
  reservedHours: [{ start: 1200, end: 480 }] as { start: number; end: number }[],
  reservedHoursSet: false,
  focusFactorEnabled: true,
};

let hydrated = true;

const commandFns = new Map<string, ReturnType<typeof vi.fn>>();
const command = (name: string) => {
  if (!commandFns.has(name)) commandFns.set(name, vi.fn(async () => undefined));
  return commandFns.get(name)!;
};
const commands = new Proxy({} as Record<string, unknown>, { get: (_t, p: string) => command(p) });

vi.mock('@powersync/react', () => ({
  usePowerSync: () => ({}),
}));

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  return {
    ...actual,
    useCommands: () => commands,
    useUserSettings: () => ({ ...settingsState }),
    useIsHydrated: () => hydrated,
  };
});

import { parseTime } from '../src/components/ReservedHoursField';
import { TimezoneClock } from '../src/components/TimezoneClock';
import { Settings } from '../src/screens/Settings';
import { setTimeFormatPref, TIME_FORMAT_KEY } from '../src/time-format';
import { formatWeekNumber, WEEK_FORMAT_KEY } from '../src/week-format';
import { installMemoryStorage } from './util/memory-storage';

const CTX = { userId: 'u1', deviceId: 'web-1', now: () => '2026-12-08T18:00:00.000Z' };

let storage: Storage;

beforeEach(() => {
  storage = installMemoryStorage();
  hydrated = true;
  settingsState.hasRow = true;
  settingsState.dayResetHour = 4;
  settingsState.timezone = 'America/New_York';
  settingsState.timezoneFollowDevice = false;
  settingsState.reservedHours = [{ start: 1200, end: 480 }];
  settingsState.reservedHoursSet = false;
  settingsState.focusFactorEnabled = true;
  commandFns.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  storage.clear();
});

describe('Settings screen — grouping & formatting', () => {
  it('removes the Save button and groups settings into Time & schedule and Region & date/week formats', () => {
    render(createElement(Settings, { ctx: CTX }));

    expect(screen.queryByTestId('settings-save')).toBeNull();

    const timeSec = screen.getByTestId('settings-section-time');
    const formatSec = screen.getByTestId('settings-section-formats');

    expect(timeSec.contains(screen.getByTestId('settings-hour'))).toBe(true);
    expect(timeSec.contains(screen.getByTestId('settings-tz-follow'))).toBe(true);
    expect(timeSec.contains(screen.getByTestId('settings-tz'))).toBe(true);
    expect(timeSec.contains(screen.getByTestId('settings-snap'))).toBe(true);
    expect(timeSec.contains(screen.getByTestId('settings-clock'))).toBe(true);
    expect(timeSec.contains(screen.getByTestId('clock-12h'))).toBe(true);
    expect(timeSec.contains(screen.getByTestId('clock-24h'))).toBe(true);

    expect(formatSec.contains(screen.getByTestId('settings-country-preset'))).toBe(true);
    expect(formatSec.contains(screen.getByTestId('settings-week-format'))).toBe(true);
    expect(formatSec.contains(screen.getByTestId('settings-range'))).toBe(true);
    expect(formatSec.contains(screen.getByTestId('settings-due-format'))).toBe(true);
    expect(formatSec.contains(screen.getByTestId('settings-note-date-format'))).toBe(true);
    expect(screen.queryByTestId('settings-note-title-format')).toBeNull(); // an untitled note is just "Untitled"
  });

  it('displays day-reset hour as formatted HH:MM or H:MM am/pm options (never bare 0–23)', () => {
    setTimeFormatPref('24h');
    render(createElement(Settings, { ctx: CTX }));
    const hourSelect = screen.getByTestId('settings-hour') as HTMLSelectElement;
    expect(hourSelect.tagName).toBe('SELECT');
    const labels24 = Array.from(hourSelect.options).map((o) => o.textContent);
    expect(labels24).toHaveLength(24);
    expect(labels24[0]).toBe('00:00');
    expect(labels24[4]).toBe('04:00');
    expect(labels24[23]).toBe('23:00');
    for (const label of labels24) expect(label).toMatch(/^\d{2}:00$/);

    // Switch clock format to 12h -> day-reset hour options update live
    fireEvent.click(screen.getByTestId('clock-12h'));
    const labels12 = Array.from(hourSelect.options).map((o) => o.textContent);
    expect(labels12[0]).toBe('12:00 am');
    expect(labels12[4]).toBe('4:00 am');
    expect(labels12[12]).toBe('12:00 pm');
    expect(labels12[23]).toBe('11:00 pm');
    for (const label of labels12) expect(label).toMatch(/^\d{1,2}:00 (am|pm)$/);
  });
});

describe('Settings screen — auto-save behavior', () => {
  it('auto-saves day_reset_hour immediately via updateSettings when hasRow is true', async () => {
    vi.useFakeTimers();
    render(createElement(Settings, { ctx: CTX }));

    await act(async () => {
      fireEvent.change(screen.getByTestId('settings-hour'), { target: { value: '6' } });
    });

    expect(command('updateSettings')).toHaveBeenCalledWith({ day_reset_hour: 6 });
    expect(command('insertSettings')).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-saved')).toBeTruthy();

    act(() => void vi.advanceTimersByTime(2100));
    expect(screen.queryByTestId('settings-saved')).toBeNull();
  });

  it('auto-saves day_reset_hour immediately via insertSettings when hasRow is false', async () => {
    settingsState.hasRow = false;
    render(createElement(Settings, { ctx: CTX }));

    await act(async () => {
      fireEvent.change(screen.getByTestId('settings-hour'), { target: { value: '7' } });
    });

    expect(command('insertSettings')).toHaveBeenCalledWith({
      day_reset_hour: 7,
      timezone: 'America/New_York',
    });
    expect(command('updateSettings')).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-saved')).toBeTruthy();
  });

  it('auto-saves a picked valid timezone via changeTimezone without duplicating on blur, and validates junk', async () => {
    render(createElement(Settings, { ctx: CTX }));
    const tzInput = screen.getByTestId('settings-tz') as HTMLInputElement;

    // Invalid timezone shows inline error on Enter and does not write a command
    fireEvent.change(tzInput, { target: { value: 'Mars/Olympus' } });
    expect(command('changeTimezone')).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(tzInput, { key: 'Enter' });
    });
    expect(screen.getByTestId('settings-tz-error')).toBeTruthy();
    expect(command('changeTimezone')).not.toHaveBeenCalled();

    // Picking a canonical valid IANA timezone auto-saves immediately via changeTimezone
    await act(async () => {
      fireEvent.change(tzInput, { target: { value: 'Europe/Paris' } });
    });
    expect(screen.queryByTestId('settings-tz-error')).toBeNull();
    expect(command('changeTimezone')).toHaveBeenCalledTimes(1);
    expect(command('changeTimezone')).toHaveBeenCalledWith({
      from: 'America/New_York',
      to: 'Europe/Paris',
      cause: 'manual',
    });
    expect(screen.getByTestId('settings-saved')).toBeTruthy();

    // Subsequent blur must not re-fire changeTimezone for the already-committed zone
    await act(async () => {
      fireEvent.blur(tzInput);
    });
    expect(command('changeTimezone')).toHaveBeenCalledTimes(1);

    // Invalid timezone on blur also reports inline error without sending a command
    fireEvent.change(tzInput, { target: { value: 'Not/Real' } });
    await act(async () => {
      fireEvent.blur(tzInput);
    });
    expect(screen.getByTestId('settings-tz-error')).toBeTruthy();
    expect(command('changeTimezone')).toHaveBeenCalledTimes(1);

    // Changing back to the original zone after committing another zone still commits
    await act(async () => {
      fireEvent.change(tzInput, { target: { value: 'America/New_York' } });
    });
    expect(screen.queryByTestId('settings-tz-error')).toBeNull();
    expect(command('changeTimezone')).toHaveBeenCalledTimes(2);
    expect(command('changeTimezone')).toHaveBeenLastCalledWith({
      from: 'Europe/Paris',
      to: 'America/New_York',
      cause: 'manual',
    });
  });

  it('disables timezone input when following device and toggles via updateSettings', async () => {
    settingsState.timezoneFollowDevice = true;
    render(createElement(Settings, { ctx: CTX }));

    const tzInput = screen.getByTestId('settings-tz') as HTMLInputElement;
    expect(tzInput.disabled).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-tz-follow'));
    });
    expect(command('updateSettings')).toHaveBeenCalledWith({ timezone_follow_device: false });
  });
});

describe('Settings screen — Focus factor', () => {
  it('is a switch that saves as soon as it is pressed, both ways', async () => {
    const { rerender } = render(createElement(Settings, { ctx: CTX }));
    const control = () => screen.getByRole('switch', { name: 'Use the focus factor' });
    expect(control().getAttribute('aria-checked')).toBe('true');
    await act(async () => fireEvent.click(control()));
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ focus_factor_enabled: false });
    expect(screen.getByTestId('settings-saved')).toBeTruthy();

    settingsState.focusFactorEnabled = false;
    rerender(createElement(Settings, { ctx: CTX }));
    expect(control().getAttribute('aria-checked')).toBe('false');
    await act(async () => fireEvent.click(control()));
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ focus_factor_enabled: true });
  });
});

describe('Settings screen — Week format & Country preset bundle', () => {
  it('shows live week-number examples and switches to Custom when diverging from a preset', () => {
    render(createElement(Settings, { ctx: CTX }));

    const weekSelect = screen.getByTestId('settings-week-format') as HTMLSelectElement;
    const todaySample = /^W\d{1,2}$/;
    const optionTexts = Array.from(weekSelect.options).map((o) => o.textContent ?? '');
    expect(optionTexts[0]).toContain('ISO (Mon–Sun)');
    expect(optionTexts[1]).toContain('US (Sun–Sat)');
    // Live week code for today (in the account zone) appears in each option
    const today = bucketDate(asEpochMillis(Date.now()), 0, settingsState.timezone);
    expect(optionTexts[0]!.split('—')[1]?.trim()).toMatch(todaySample);
    expect(optionTexts[0]!.split('—')[1]?.trim()).toBe(formatWeekNumber(today, 'iso'));
    expect(optionTexts[1]!.split('—')[1]?.trim()).toBe(formatWeekNumber(today, 'us'));

    const countrySelect = screen.getByTestId('settings-country-preset') as HTMLSelectElement;
    // Pick United Kingdom explicitly first, then verify United States bundle + Custom divergence
    fireEvent.change(countrySelect, { target: { value: 'gb' } });
    expect(countrySelect.value).toBe('gb');

    // Pick United States -> updates week, clock, due, note, agenda range all at once
    fireEvent.change(countrySelect, { target: { value: 'us' } });
    expect(countrySelect.value).toBe('us');
    expect(weekSelect.value).toBe('us');
    expect(screen.getByTestId('clock-12h').getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByTestId('settings-due-format') as HTMLSelectElement).value).toBe('mm-dd');
    expect((screen.getByTestId('settings-note-date-format') as HTMLSelectElement).value).toBe('mmm-dd-yyyy');
    expect(storage.getItem(WEEK_FORMAT_KEY)).toBe('us');
    expect(storage.getItem(TIME_FORMAT_KEY)).toBe('12h');
    expect(screen.getByTestId('settings-week-desc').textContent).toContain('Sunday');

    // Change one setting away -> Country preset flips to Custom
    fireEvent.change(weekSelect, { target: { value: 'iso' } });
    expect(countrySelect.value).toBe('custom');

    // Change it back -> snaps back to United States
    fireEvent.change(weekSelect, { target: { value: 'us' } });
    expect(countrySelect.value).toBe('us');
  });
});

describe('Settings — reserved hours', () => {
  const input = (id: string) => screen.getByTestId(id) as HTMLInputElement;
  /** Type into a time field and press Enter, as a person would. */
  const typeTime = async (id: string, text: string) => {
    await act(async () => {
      fireEvent.focus(input(id));
      fireEvent.change(input(id), { target: { value: text } });
      fireEvent.keyDown(input(id), { key: 'Enter' });
      fireEvent.blur(input(id));
    });
  };

  it('shows the default 8 PM – 8 AM, saves an added stretch, refuses one whose ends meet, and removes', async () => {
    setTimeFormatPref('24h');
    settingsState.reservedHours = [{ start: 1200, end: 480 }];
    render(createElement(Settings, { ctx: CTX }));

    expect(input('reserved-0-start').value).toBe('20:00');
    expect(input('reserved-0-end').value).toBe('08:00');
    expect(screen.getByTestId('reserved-0').textContent).toContain('12h');
    expect(screen.getByTestId('reserved-0').textContent).toContain('overnight');
    // the overnight stretch is two pieces on the bar, one each side of midnight
    const segs = screen.getAllByTestId('reserved-seg-0').map((s) => [parseFloat(s.style.left), parseFloat(s.style.width)].map((n) => Math.round(n * 100) / 100));
    expect(segs).toEqual([
      [83.33, 16.67],
      [0, 33.33],
    ]);
    expect(screen.getByTestId('settings-reserved-open').textContent).toBe('Work is scheduled 08:00 – 20:00.');
    // the default is showing: nothing to reset to
    expect(screen.queryByTestId('reserved-reset')).toBeNull();

    // Add offers a lunch hour (noon is open), saved as the whole list, sorted
    await act(async () => fireEvent.click(screen.getByTestId('reserved-add')));
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ reserved_hours: [{ start: 720, end: 780 }, { start: 1200, end: 480 }] });
    expect(screen.getByTestId('settings-reserved-open').textContent).toBe('Work is scheduled 08:00 – 12:00, 13:00 – 20:00.');

    // a stretch whose ends meet is not saved
    command('updateSettings').mockClear();
    await typeTime('reserved-0-end', '12:00');
    expect(command('updateSettings')).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-reserved-error')).toBeTruthy();

    // removing a stretch saves what is left
    await act(async () => fireEvent.click(screen.getByTestId('reserved-0-remove')));
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ reserved_hours: [{ start: 1200, end: 480 }] });
  });

  it('takes typed times in any common shape and ignores what is not a time', async () => {
    setTimeFormatPref('24h');
    render(createElement(Settings, { ctx: CTX }));

    await typeTime('reserved-0-start', '9pm');
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ reserved_hours: [{ start: 1260, end: 480 }] });
    expect(input('reserved-0-start').value).toBe('21:00');

    command('updateSettings').mockClear();
    await typeTime('reserved-0-end', 'soon');
    expect(command('updateSettings')).not.toHaveBeenCalled();
    expect(input('reserved-0-end').value).toBe('08:00');
  });

  it('merges a stretch typed over another into one', async () => {
    setTimeFormatPref('24h');
    settingsState.reservedHours = [{ start: 720, end: 780 }, { start: 1200, end: 480 }];
    settingsState.reservedHoursSet = true;
    render(createElement(Settings, { ctx: CTX }));

    // lunch now runs on into the evening: one stretch, 12:00 → 08:00
    await typeTime('reserved-0-end', '20:30');
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ reserved_hours: [{ start: 720, end: 480 }] });
    expect(screen.queryByTestId('reserved-1')).toBeNull();
  });

  it('steps 15 minutes with the arrow keys and saves once the steps stop', async () => {
    vi.useFakeTimers();
    setTimeFormatPref('24h');
    render(createElement(Settings, { ctx: CTX }));

    const handle = screen.getByTestId('reserved-0-handle-end');
    act(() => {
      handle.focus();
      fireEvent.keyDown(handle, { key: 'ArrowRight' });
      fireEvent.keyDown(handle, { key: 'ArrowRight' });
    });
    expect(input('reserved-0-end').value).toBe('08:30');
    expect(command('updateSettings')).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(command('updateSettings')).toHaveBeenCalledTimes(1);
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ reserved_hours: [{ start: 1200, end: 510 }] });

    // Shift steps an hour, the time field steps too
    act(() => {
      fireEvent.keyDown(input('reserved-0-start'), { key: 'ArrowDown', shiftKey: true });
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ reserved_hours: [{ start: 1140, end: 510 }] });
  });

  it('reserves the open hour clicked on the bar', async () => {
    setTimeFormatPref('24h');
    render(createElement(Settings, { ctx: CTX }));
    const bar = screen.getByTestId('reserved-bar');
    // jsdom lays nothing out: a 1440px bar puts one minute under each pixel
    bar.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1440, bottom: 34, width: 1440, height: 34, x: 0, y: 0, toJSON: () => ({}) });

    // 03:00 is already reserved (the overnight default): nothing happens
    await act(async () => fireEvent.click(bar, { clientX: 180 }));
    expect(command('updateSettings')).not.toHaveBeenCalled();

    // 10:20 is open: the hour from 10:00 is reserved
    await act(async () => fireEvent.click(bar, { clientX: 620 }));
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ reserved_hours: [{ start: 600, end: 660 }, { start: 1200, end: 480 }] });
  });

  it('offers Reset once the user has set their own, which saves null', async () => {
    settingsState.reservedHours = [{ start: 1320, end: 420 }];
    settingsState.reservedHoursSet = true;
    render(createElement(Settings, { ctx: CTX }));
    await act(async () => fireEvent.click(screen.getByTestId('reserved-reset')));
    expect(command('updateSettings')).toHaveBeenLastCalledWith({ reserved_hours: null });
  });
});

describe('Reserved hours — parseTime', () => {
  it('reads 24h, 12h, bare digits and words', () => {
    expect(parseTime('20:30')).toBe(1230);
    expect(parseTime('8:30 pm')).toBe(1230);
    expect(parseTime('8.30p')).toBe(1230);
    expect(parseTime('2030')).toBe(1230);
    expect(parseTime('830')).toBe(510);
    expect(parseTime('8pm')).toBe(1200);
    expect(parseTime('12am')).toBe(0);
    expect(parseTime('12 PM')).toBe(720);
    expect(parseTime('7')).toBe(420);
    expect(parseTime('noon')).toBe(720);
    expect(parseTime('24:00')).toBe(0);
  });

  it('refuses what is not a time', () => {
    for (const bad of ['', 'soon', '25:00', '8:75', '13pm', '0am', '12:3']) expect(parseTime(bad)).toBeNull();
  });
});

describe('TimezoneClock — 12h / 24h preference', () => {
  it('renders 24h HH:MM and switches live to H:MM am/pm in 12h mode', () => {
    setTimeFormatPref('24h');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-15T18:05:00Z')); // 13:05 in America/New_York
    render(createElement(TimezoneClock, { ctx: CTX }));

    const clock = screen.getByTestId('now-clock');
    expect(clock.textContent).toBe('13:05');

    act(() => setTimeFormatPref('12h'));
    expect(clock.textContent).toBe('1:05 pm');

    act(() => setTimeFormatPref('24h'));
    expect(clock.textContent).toBe('13:05');
  });

  it('keeps its place without a time until the settings, and the zone in them, are read', () => {
    setTimeFormatPref('24h');
    hydrated = false;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-15T18:05:00Z'));
    const { rerender } = render(createElement(TimezoneClock, { ctx: CTX }));
    const clock = screen.getByTestId('now-clock') as HTMLButtonElement;
    expect(clock.disabled).toBe(true);
    expect(clock.title).toBe('');
    expect((clock.firstElementChild as HTMLElement).style.visibility).toBe('hidden');

    hydrated = true;
    settingsState.timezone = 'Europe/Madrid';
    rerender(createElement(TimezoneClock, { ctx: { ...CTX } }));
    expect(clock.disabled).toBe(false);
    expect(clock.textContent).toBe('19:05');
  });
});
