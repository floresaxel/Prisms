// @vitest-environment jsdom
/**
 * Week, month and quarter notes on the Journal screen: how each opens (the words over the
 * note, the calendar, the list, the names in another note's list), what is written where,
 * and the list of what was completed, with no clocked time in it.
 *
 * `@prisms/ui` data hooks are mocked (no PowerSync runtime); the log computation is REAL.
 */
import { createElement } from 'react';

import { computeDayLogsByDate, type DayLogEntries } from '@prisms/core';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Note {
  id: string;
  title: string;
  content: string;
  tags: string[];
  locked: boolean;
}
type DayNote = Note & { entry_date: string };
type LongNote = Note & { period: 'week' | 'month' | 'quarter'; starts_on: string };

const TODAY = '2026-12-30'; // a Wednesday, in week 53
const state = { days: [] as DayNote[], long: [] as LongNote[], logs: new Map<string, DayLogEntries>(), nodes: [] as object[] };
const commandFns = new Map<string, ReturnType<typeof vi.fn>>();
const command = (name: string) => {
  if (!commandFns.has(name)) commandFns.set(name, vi.fn(async () => undefined));
  return commandFns.get(name)!;
};
const commands = new Proxy({} as Record<string, unknown>, { get: (_t, p: string) => command(p) });
let type: (text: string) => void = () => undefined;

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  return {
    ...actual,
    useNodeTree: () => ({ byId: new Map((state.nodes as { id: string }[]).map((n) => [n.id, n])), childrenByParent: new Map() }),
    useCommands: () => commands,
    useActivityInbox: () => [],
    useBlockedTasks: () => [],
    useTaskLoggedMinutes: () => new Map(),
    usePrismsData: () => ({ mappedTimeEntries: [] }),
    useJournalDay: (date: string) => ({ entry: state.days.find((n) => n.entry_date === date) ?? null, isLoading: false, isSettled: true }),
    useJournalMonths: () => ({ entries: state.days, isLoading: false, isSettled: true }),
    usePeriodNotes: () => ({ notes: state.long, isLoading: false, isSettled: true }),
    usePeriodNote: (period: string, start: string) => ({ entry: state.long.find((n) => n.period === period && n.starts_on === start) ?? null, isLoading: false, isSettled: true }),
    useDayLog: () => null,
    useDayLogsByDate: () => state.logs,
    useFactContext: () => ({ today: () => TODAY, timezone: 'UTC' }),
    useUserSettings: () => ({ hasRow: true, dayResetHour: 0, timezone: 'UTC', weatherLocation: null, journalDayLog: true }),
  };
});
vi.mock('../src/components/RichJournalEditor', async () => {
  const { createElement: h } = await import('react');
  return {
    RichJournalEditor: ({ value, onBlur }: { value: string; onBlur: (t: string) => void }) => {
      type = onBlur;
      return h('div', { 'data-testid': 'journal-rich' }, value);
    },
  };
});
vi.mock('../src/components/DayHabits', () => ({ DayHabits: () => null }));

import { resetJournalFilterForTests } from '../src/journal-filter';
import { Journal } from '../src/screens/Journal';
import { setWeekFormatPref } from '../src/week-format';
import { installMemoryStorage } from './util/memory-storage';

const store = installMemoryStorage();
const CTX = { userId: 'u1', deviceId: 'web-1', now: () => `${TODAY}T00:00:00.000Z` };
const long = (period: LongNote['period'], starts_on: string, extra: Partial<Note> = {}): LongNote => ({ id: `${period}-${starts_on}`, period, starts_on, title: '', content: 'text', tags: [], locked: false, ...extra });
const mount = () => render(createElement(Journal, { ctx: CTX }));
/** The open note's panel (not the one fading out), and its key. */
const sheet = () => document.querySelector<HTMLElement>('.px-note-layer:not([data-note-ghost]) .px-journal')!;
const openNote = () => sheet().dataset['testid']!.replace('journal-', '');
const click = (id: string, within_: HTMLElement = document.body) => fireEvent.click(within(within_).getByTestId(id));
const caption = () => within(sheet()).getByTestId('journal-date').textContent;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const task = (n: number, day: string | null, parent = uuid(2), title = `Task ${n}`) => ({
  id: uuid(n), node_type: 'task', title, parent_id: parent, deleted_at: null, attributes: {}, estimate_minutes: null,
  completed_at: day && `${day}T10:00:00.000Z`, completion_disposition: day && 'completed',
});
function seed(...tasks: ReturnType<typeof task>[]) {
  state.nodes = [
    { ...task(1, null, null as never, 'Health'), node_type: 'vision' },
    { ...task(2, null, uuid(1), 'Marathon'), node_type: 'project' },
    { ...task(3, null, uuid(1), 'Garden'), node_type: 'project' },
    ...tasks,
  ];
  state.logs = computeDayLogsByDate(
    { nodes: state.nodes as never, blocks: [], timeEntries: [{ id: uuid(900), task_id: uuid(10), started_at: '2026-12-29T07:00:00.000Z', ended_at: '2026-12-29T08:00:00.000Z', deleted_at: null }] as never },
    { dayResetHour: 0, timezone: 'UTC' },
  );
}

beforeEach(() => {
  resetJournalFilterForTests();
  vi.useFakeTimers({ now: new Date(`${TODAY}T12:00:00Z`), toFake: ['Date'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.assign(state, { days: [], long: [], logs: new Map(), nodes: [] });
  commandFns.clear();
  store.clear();
  setWeekFormatPref('iso');
});

describe('going between a day and the longer notes around it', () => {
  it('the words over the note keep the day they started from', () => {
    mount();
    click('journal-cal-2026-12-22');
    click('journal-scale-week', sheet());
    expect([openNote(), caption()]).toEqual(['week:2026-12-21', 'Week 52, 21 to 27 December']);
    click('journal-scale-month', sheet());
    expect([openNote(), caption()]).toEqual(['month:2026-12-01', 'December 2026']);
    click('journal-scale-quarter', sheet());
    expect([openNote(), caption()]).toEqual(['quarter:2026-10-01', 'Q4 2026, October to December']);
    click('journal-scale-day', sheet());
    expect(openNote()).toBe('2026-12-22');
  });

  it('arrows and ← → step by what is open, and the way back leads to now', () => {
    mount();
    click('journal-scale-week', sheet());
    expect(within(sheet()).queryByTestId('journal-to-today')).toBeNull();
    click('journal-prev', sheet());
    expect(openNote()).toBe('week:2026-12-21');
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    expect(openNote()).toBe('week:2026-12-14');
    expect(within(sheet()).getByTestId('journal-to-today').textContent).toBe('This week');
    click('journal-to-today', sheet());
    expect(openNote()).toBe('week:2026-12-28');
    click('journal-scale-day', sheet());
    expect(openNote()).toBe(TODAY); // this week's day is today, not its Monday
  });

  it('the calendar opens a week by its number, the month by its name, and the quarter', () => {
    state.long = [long('week', '2026-12-14')];
    mount();
    expect(screen.getByTestId('journal-cal-week-2026-12-14').className).toContain('--has');
    click('journal-cal-week-2026-12-14');
    expect(openNote()).toBe('week:2026-12-14');
    expect(screen.getByTestId('journal-cal-week-2026-12-14').getAttribute('aria-current')).toBe('true');
    expect(screen.getByTestId('journal-cal-2026-12-17').className).toContain('px-jn-cal-d--in');
    expect(document.querySelector('.px-jn-cal-d--on')).toBeNull();
    click('journal-cal-prev');
    click('journal-cal-month');
    expect(openNote()).toBe('month:2026-11-01');
    click('journal-cal-quarter');
    expect(openNote()).toBe('quarter:2026-10-01');
    expect(screen.getByTestId('journal-cal-month').textContent).toBe('November 2026'); // it stays where it was turned to
  });

  it('a Sunday week holds its Sunday, and keeps the note it had as a Monday one', () => {
    setWeekFormatPref('us');
    state.long = [long('week', '2026-12-28', { title: 'Same note' })];
    mount();
    click('journal-cal-2026-12-27');
    click('journal-scale-week', sheet());
    expect([openNote(), caption()]).toEqual(['week:2026-12-28', 'Week 1, 27 December to 2 January']);
    expect((within(sheet()).getByTestId('journal-title') as HTMLInputElement).value).toBe('Same note');
  });
});

describe('writing', () => {
  it('goes to the open period, and its title, lock and delete to its own row', () => {
    mount();
    click('journal-scale-quarter', sheet());
    expect((within(sheet()).getByTestId('journal-title') as HTMLInputElement).placeholder).toBe('How is this quarter going?');
    act(() => type('A strong quarter'));
    expect(command('writePeriodNote')).toHaveBeenCalledWith({ existingId: expect.any(String), period: 'quarter', startsOn: '2026-10-01', content: 'A strong quarter' });
    expect(command('writeJournal')).not.toHaveBeenCalled();
  });

  it('an existing note is renamed and deleted by its id', () => {
    state.long = [long('month', '2026-12-01', { title: 'Old' })];
    mount();
    click('journal-cal-month');
    const title = within(sheet()).getByTestId('journal-title');
    fireEvent.change(title, { target: { value: 'The launch month' } });
    fireEvent.blur(title);
    expect(command('updatePeriodNote')).toHaveBeenCalledWith('month-2026-12-01', { title: 'The launch month' });
    click('journal-menu', sheet());
    click('journal-delete', sheet());
    expect(command('deletePeriodNote')).toHaveBeenCalledWith('month-2026-12-01');
    expect(command('deleteJournal')).not.toHaveBeenCalled();
  });
});

describe('what was completed', () => {
  it('a week lists it by day, with no clocked time; a name opens that day', () => {
    seed(task(10, '2026-12-28'), task(11, '2026-12-29', uuid(3)), task(12, '2026-12-20'));
    mount();
    click('journal-scale-week', sheet());
    const log = within(within(sheet()).getByTestId('periodlog'));
    expect(log.getByTestId('periodlog-count').textContent).toBe('2');
    expect(log.getByTestId('periodlog-day-2026-12-28').textContent).toContain('Monday 28 December10:00Task 10unplannedHealth › Marathon');
    expect(log.queryByText('Task 12')).toBeNull(); // the week before
    expect(sheet().textContent).not.toMatch(/clocked|1h/i);
    fireEvent.click(log.getByTestId(`daylog-reopen-${uuid(11)}`));
    expect(command('uncheck')).toHaveBeenCalledWith(uuid(11));
    fireEvent.click(log.getByTestId('periodlog-open-2026-12-29'));
    expect(openNote()).toBe('2026-12-29');
  });

  it('a quarter lists it by month, folds a long one, and goes down to the month and its weeks', () => {
    seed(...Array.from({ length: 15 }, (_, i) => task(20 + i, `2026-11-${String(i + 1).padStart(2, '0')}`)), task(50, '2026-12-28'));
    mount();
    click('journal-scale-quarter', sheet());
    const rows = () => within(sheet()).getByTestId('periodlog-month-2026-11-01').querySelectorAll('.px-dl-row').length;
    expect(rows()).toBe(12);
    expect(within(sheet()).getByTestId('periodlog-more-2026-11-01').textContent).toBe('3 more');
    click('periodlog-more-2026-11-01', sheet());
    expect(rows()).toBe(15);
    click('periodlog-open-2026-11-01', sheet());
    expect(openNote()).toBe('month:2026-11-01');
    click('periodlog-open-2026-11-09', sheet());
    expect(openNote()).toBe('week:2026-11-09');
  });

  it('follows the Journal’s filter, and says when nothing is left', () => {
    seed(task(10, '2026-12-28'), task(11, '2026-12-29', uuid(3)));
    mount();
    click('journal-scale-week', sheet());
    click('journal-filter');
    click(`journal-filter-project-${uuid(3)}`);
    expect(within(sheet()).getByTestId('periodlog-only').textContent).toBe('Only Garden');
    expect(within(sheet()).queryByText('Task 10')).toBeNull();
    expect(within(sheet()).getByText('Task 11')).toBeTruthy();
    click('journal-prev', sheet());
    expect(within(sheet()).getByTestId('periodlog-empty').textContent).toBe('Nothing completed this week for Garden.');
  });
});

describe('in the list', () => {
  it('each is where its dates are: a week over its days, a month first in its month, a quarter over its months', () => {
    state.long = [long('week', '2026-12-21', { title: 'Before the break' }), long('month', '2026-12-01', { title: 'Wrap up' }), long('quarter', '2026-10-01', { title: 'Q4 goals' }), long('month', '2026-09-01')];
    state.days = [{ id: 'd', entry_date: '2026-12-22', title: 'A day', content: 'x', tags: [], locked: false }];
    mount();
    const list = screen.getByTestId('journal-months');
    const text = list.textContent!;
    expect(['Q4 2026Q4 goals', 'December 2026', 'Month noteWrap up', 'W52Before the break', 'A day', 'November 2026'].map((t) => text.indexOf(t))).toEqual([...['Q4 2026Q4 goals', 'December 2026', 'Month noteWrap up', 'W52Before the break', 'A day', 'November 2026'].map((t) => text.indexOf(t))].sort((a, b) => a - b));
    expect(text).not.toContain('-1');
    click('journal-week-2026-12-2026-W52');
    expect(openNote()).toBe('week:2026-12-21');
    click('journal-day-quarter:2026-10-01');
    expect(openNote()).toBe('quarter:2026-10-01');
  });

  it('a week with a note and no day of its own is listed, an empty row is not', () => {
    state.long = [long('week', '2026-12-07', { title: 'Away' }), long('week', '2026-12-14', { content: '' })];
    mount();
    expect(screen.getByTestId('journal-week-2026-12-2026-W50').textContent).toBe('W50Away');
    expect(screen.queryByTestId('journal-week-2026-12-2026-W51')).toBeNull();
    expect(screen.queryByText('No notes this month.')).toBeNull();
  });

  it('a week over two months is under both, so this week’s note shows in a month just begun', () => {
    state.long = [long('week', '2026-11-30', { title: 'Two months' })];
    mount();
    expect(screen.getByTestId('journal-week-2026-12-2026-W49').textContent).toBe('W49Two months');
    click('journal-month-2026-11');
    expect(screen.getByTestId('journal-week-2026-11-2026-W49').textContent).toBe('W49Two months');
  });

  it('by tag they stand beside the days, and a tag filters them', () => {
    state.long = [long('week', '2026-12-21', { tags: ['work'] }), long('quarter', '2026-10-01', { tags: ['home'] })];
    mount();
    click('journal-view-tag');
    expect(screen.getByTestId('journal-group-work').textContent).toContain('Week 52, 2026');
    expect(screen.getByTestId('journal-group-home').textContent).toContain('Q4 2026');
    click('journal-filter');
    click('journal-filter-tag-work');
    expect(screen.queryByTestId('journal-group-home')).toBeNull();
  });
});
