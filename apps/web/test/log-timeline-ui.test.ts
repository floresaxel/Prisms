// @vitest-environment jsdom
/**
 * Review › Timeline on screen: a day's sessions on their tasks' tracks, moved and
 * trimmed by hand, edited in the row under them, taken back, and the days around it.
 */
import { createElement, useState } from 'react';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const T = '2026-01-01T00:00:00Z';
const NOW = Date.parse('2026-11-17T18:00:00.000Z');
const day = (hh: number, mm = 0, date = '2026-11-17') => `${date}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00.000Z`;
const node = (id: string, title: string, node_type = 'task', parent_id: string | null = null): Row => ({
  id, user_id: 'u1', node_type, parent_id, title, sort_order: id, attributes: '{}', deleted_at: null, created_at: T, updated_at: T,
});
const entry = (id: string, task_id: string, started_at: string, ended_at: string | null, extra: Row = {}): Row => ({
  id, user_id: 'u1', task_id, started_at, ended_at, original_started_at: null, original_ended_at: null, edited: 0, focus_factor: 1,
  completed_session: null, planned: 0, device_id: 'd1', deleted_at: null, created_at: started_at, updated_at: ended_at ?? started_at, ...extra,
});

const NODES: Row[] = [node('v', 'Work', 'vision'), node('p', 'Launch', 'project', 'v'), node('tA', 'Write the brief', 'task', 'p'), node('tB', 'Call the printer', 'task', 'p')];
const SETTINGS: Row[] = [{ user_id: 'u1', id: 's1', day_reset_hour: 4, timezone: 'UTC', deleted_at: null, created_at: T, updated_at: T }];
const EMPTY: Row[] = [];
const state = { entries: [] as Row[] };

const commandFns = new Map<string, ReturnType<typeof vi.fn>>();
const command = (name: string) => {
  if (!commandFns.has(name)) commandFns.set(name, vi.fn(async () => undefined));
  return commandFns.get(name)!;
};
const commands = new Proxy({} as Record<string, unknown>, { get: (_t, p: string) => command(p) });

vi.mock('@powersync/react', () => ({
  useQuery: (sql: string) => {
    const data = /from\s+nodes\b/i.test(sql) ? NODES : /from\s+time_entries\b/i.test(sql) ? state.entries : /from\s+user_settings\b/i.test(sql) ? SETTINGS : EMPTY;
    return { data, isLoading: false, isFetching: false };
  },
  useStatus: () => ({ hasSynced: true }),
  usePowerSync: () => ({}),
}));
vi.mock('@prisms/ui', async (importOriginal) => ({ ...(await importOriginal<typeof import('@prisms/ui')>()), useCommands: () => commands }));

const { __resetReadCacheForTests, PrismsDataProvider } = await import('@prisms/ui');
const { LogTimeline } = await import('../src/components/LogTimeline');

const CTX = { userId: 'u1', deviceId: 'web-1' };
function Host() {
  const [d, setD] = useState<string | null>(null);
  return createElement(PrismsDataProvider, null, createElement(LogTimeline, { ctx: CTX, day: d, onDay: setD }));
}

/** jsdom lays nothing out: the tracks get 960 px beside the 236 px of names. */
let width: PropertyDescriptor | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  localStorage.setItem('prisms.clock.format', '24h');
  width = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
  Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get: () => 1196 });
  state.entries = [
    entry('e1', 'tA', day(9), day(10)),
    entry('e2', 'tB', day(11), day(12, 30)),
    entry('e3', 'tA', day(14), day(15)),
    entry('old', 'tB', day(9, 0, '2026-11-12'), day(11, 0, '2026-11-12')),
  ];
  commandFns.clear();
});
afterEach(() => {
  cleanup();
  __resetReadCacheForTests();
  if (width) Object.defineProperty(Element.prototype, 'clientWidth', width);
  vi.useRealTimers();
  localStorage.clear();
});

const clip = (id: string) => screen.getByTestId(`timeline-clip-${id}`);
/** Pixels an hour takes: the tracks are a whole day long. */
const hour = () => parseFloat(screen.getAllByTestId(/^timeline-clip-[^-]+$/)[0]!.parentElement!.style.width) / 24;
const settle = () => act(async () => { await Promise.resolve(); });
function press(el: HTMLElement, x = 500) {
  fireEvent.pointerDown(el, { button: 0, clientX: x, clientY: 50, pointerType: 'mouse' });
}
const moveTo = (x: number, more: object = {}) => fireEvent.pointerMove(window, { clientX: x, clientY: 50, ...more });
async function drag(el: HTMLElement, hours: number, more: object = {}) {
  press(el);
  moveTo(500 + hours * hour(), more);
  fireEvent.pointerUp(window, { clientX: 500 + hours * hour() });
  fireEvent.click(el);
  await settle();
}

describe('the tracks', () => {
  it('has a track for each task, its sessions along it and what they come to', () => {
    render(createElement(Host));
    const a = screen.getByTestId('timeline-track-tA');
    expect(within(a).getAllByRole('button').map((b) => b.dataset['testid'])).toEqual(['timeline-clip-e1', 'timeline-clip-e3']);
    expect(a.textContent).toContain('Write the brief');
    expect(a.textContent).toContain('Launch');
    expect(screen.getByTestId('timeline-track-total-tA').textContent).toBe('2h');
    expect(screen.getByTestId('timeline-total').textContent).toBe('3h 30m logged · 2 tasks');
    // laid out by time: e2 starts two hours after e1, and is half as long again
    expect(parseFloat(clip('e2').style.left) - parseFloat(clip('e1').style.left)).toBeCloseTo(2 * hour(), 3);
    expect(parseFloat(clip('e2').style.width)).toBeCloseTo(1.5 * hour(), 3);
  });
});

describe('what is left off', () => {
  it('draws neither a deleted session nor one of a task that is gone', () => {
    state.entries = [...state.entries, entry('gone', 'tA', day(16), day(17), { deleted_at: day(17) }), entry('orphan', 'tX', day(16), day(17))];
    render(createElement(Host));
    expect(screen.queryByTestId('timeline-clip-gone')).toBeNull();
    expect(screen.queryByTestId('timeline-clip-orphan')).toBeNull();
    expect(screen.getByTestId('timeline-total').textContent).toBe('3h 30m logged · 2 tasks');
  });
});

describe('by hand', () => {
  it('moves a session, both ends, and takes it back', async () => {
    render(createElement(Host));
    await drag(clip('e1'), -1);
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e1', { startedAt: day(8), endedAt: day(9) });
    expect(screen.getByTestId('timeline-toast').textContent).toContain('08:00 – 09:00');
    // the click that ends a drag does not open the row
    expect(clip('e1').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByTestId('timeline-undo'));
    await settle();
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e1', { startedAt: day(9), endedAt: day(10) });
    expect((screen.getByTestId('timeline-undo') as HTMLButtonElement).disabled).toBe(true);
  });

  it('trims an end, sending only that end; Ctrl+Z takes it back', async () => {
    render(createElement(Host));
    await drag(screen.getByTestId('timeline-clip-end-e1'), 0.5);
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e1', { endedAt: day(10, 30) });
    await drag(screen.getByTestId('timeline-clip-start-e3'), -0.5);
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e3', { startedAt: day(13, 30) });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    await settle();
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e3', { startedAt: day(14), endedAt: day(15) });
  });

  it('shows the times while it is held, and Escape puts it back', () => {
    render(createElement(Host));
    const left = clip('e1').style.left;
    press(clip('e1'));
    moveTo(500 + hour());
    expect(screen.getByTestId('timeline-tip').textContent).toBe('10:00 – 11:00 1h');
    expect(clip('e1').style.left).not.toBe(left);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('timeline-tip')).toBeNull();
    expect(clip('e1').style.left).toBe(left);
    fireEvent.pointerUp(window);
    expect(command('adjustEntry')).not.toHaveBeenCalled();
  });

  it('goes by the minute with Snap off, or with Alt held', async () => {
    render(createElement(Host));
    await drag(screen.getByTestId('timeline-clip-end-e3'), 17 / 60);
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e3', { endedAt: day(15, 15) });
    await drag(screen.getByTestId('timeline-clip-end-e2'), 17 / 60, { altKey: true });
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e2', { endedAt: day(12, 47) });
    fireEvent.click(screen.getByTestId('timeline-snap'));
    await drag(screen.getByTestId('timeline-clip-start-e2'), -17 / 60);
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e2', { startedAt: day(10, 43) });
  });

  it('stays where it was dropped until the store has it, and goes back when refused', async () => {
    let refuse: (e: Error) => void = () => undefined;
    commandFns.set('adjustEntry', vi.fn(() => new Promise<void>((_ok, no) => (refuse = no))));
    render(createElement(Host));
    const left = clip('e1').style.left;
    await drag(clip('e1'), -1);
    expect(parseFloat(clip('e1').style.left)).toBeCloseTo(parseFloat(left) - hour(), 3);
    await act(async () => refuse(new Error('a session cannot end in the future')));
    expect(clip('e1').style.left).toBe(left);
    expect(screen.getByTestId('timeline-toast').textContent).toBe('a session cannot end in the future');
    expect((screen.getByTestId('timeline-undo') as HTMLButtonElement).disabled).toBe(true);
  });

  it('dragged twice before the store has the first, each Undo goes back one step', async () => {
    render(createElement(Host));
    await drag(clip('e1'), -1);
    await drag(clip('e1'), -1);
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e1', { startedAt: day(7), endedAt: day(8) });
    fireEvent.click(screen.getByTestId('timeline-undo'));
    await settle();
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e1', { startedAt: day(8), endedAt: day(9) });
    fireEvent.click(screen.getByTestId('timeline-undo'));
    await settle();
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e1', { startedAt: day(9), endedAt: day(10) });
  });

  it('a running session is not carried: only its start moves', async () => {
    state.entries = [entry('e1', 'tA', day(9), day(10)), entry('run', 'tB', day(17), null)];
    render(createElement(Host));
    expect(screen.queryByTestId('timeline-clip-end-run')).toBeNull();
    await drag(clip('run'), -1);
    expect(command('adjustEntry')).not.toHaveBeenCalled();
    await drag(screen.getByTestId('timeline-clip-start-run'), -0.5);
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('run', { startedAt: day(16, 30) });
  });

  it('draws a session that came over from the day before up to the edge, with only its end to drag', async () => {
    state.entries = [entry('late', 'tA', day(2), day(5))];
    render(createElement(Host));
    expect(parseFloat(clip('late').style.left)).toBe(0);
    expect(screen.queryByTestId('timeline-clip-start-late')).toBeNull();
    expect(screen.getByTestId('timeline-clip-end-late')).toBeTruthy();
    expect(screen.getByTestId('timeline-track-total-tA').textContent).toBe('–');
  });
});

describe('the row under a track', () => {
  it('opens on a click with the times to type, and shuts on a second one or Escape', async () => {
    render(createElement(Host));
    const row = screen.getByTestId('timeline-edit-tA');
    fireEvent.click(clip('e1'));
    expect(row.className).toContain('px-unfold--open');
    const start = screen.getByTestId('td-log-start-e1') as HTMLInputElement;
    expect(start.value).toBe('09:00');
    fireEvent.change(start, { target: { value: '8:42' } });
    fireEvent.blur(start);
    await settle();
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e1', { startedAt: day(8, 42) });
    fireEvent.click(clip('e1'));
    expect(row.className).not.toContain('px-unfold--open');
    fireEvent.click(clip('e3'));
    expect(row.className).toContain('px-unfold--open');
    expect(screen.getByTestId('td-log-start-e3')).toBeTruthy();
    fireEvent.keyDown(clip('e3'), { key: 'Escape' });
    expect(row.className).not.toContain('px-unfold--open');
  });

  it('deletes after a confirm', async () => {
    render(createElement(Host));
    fireEvent.click(clip('e2'));
    fireEvent.click(screen.getByTestId('td-log-del-e2'));
    expect(command('deleteEntry')).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('td-log-del-confirm-e2'));
    await settle();
    expect(command('deleteEntry')).toHaveBeenCalledWith('e2');
  });
});

describe('from day to day', () => {
  it('goes by the week strip, with what each day came to', () => {
    render(createElement(Host));
    expect(screen.getByTestId('timeline-date').textContent).toBe('Tuesday, November 17');
    expect(screen.getByTestId('timeline-day-2026-11-17').getAttribute('aria-current')).toBe('date');
    expect((screen.getByTestId('timeline-day-2026-11-18') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('timeline-week-next') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('timeline-week-prev'));
    expect(screen.getByTestId('timeline-date').textContent).toBe('Tuesday, November 10');
    expect(screen.getByTestId('timeline-day-2026-11-12').textContent).toContain('2h');
    fireEvent.click(screen.getByTestId('timeline-day-2026-11-12'));
    expect(clip('old')).toBeTruthy();
    fireEvent.click(screen.getByTestId('timeline-today'));
    expect(clip('e1')).toBeTruthy();
  });

  it('an empty day says so and leads to the nearest one with something on it', () => {
    render(createElement(Host));
    fireEvent.click(screen.getByTestId('timeline-day-2026-11-16'));
    expect(screen.getByTestId('timeline-empty').textContent).toContain('Nothing logged on this day.');
    fireEvent.click(screen.getByTestId('timeline-nearest'));
    expect(screen.getByTestId('timeline-date').textContent).toBe('Thursday, November 12');
  });

  it('undoing goes back to the day it happened on', async () => {
    render(createElement(Host));
    await drag(clip('e1'), -1);
    fireEvent.click(screen.getByTestId('timeline-day-2026-11-16'));
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    await settle();
    expect(screen.getByTestId('timeline-date').textContent).toBe('Tuesday, November 17');
    expect(command('adjustEntry')).toHaveBeenLastCalledWith('e1', { startedAt: day(9), endedAt: day(10) });
  });
});

describe('the zoom', () => {
  it('fits the day, zooms in, and fits again', () => {
    render(createElement(Host));
    const fitted = hour();
    fireEvent.click(screen.getByTestId('timeline-zoom-in'));
    expect(hour()).toBeCloseTo(fitted * 1.5, 3);
    fireEvent.change(screen.getByTestId('timeline-zoom'), { target: { value: '0' } });
    expect(hour()).toBeCloseTo(40, 3); // the whole day in 960 px
    fireEvent.click(screen.getByTestId('timeline-fit'));
    expect(hour()).toBeCloseTo(fitted, 3);
  });
});
