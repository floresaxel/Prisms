// @vitest-environment jsdom
/**
 * The Journal's column and sheet, at the component level:
 *  - the month calendar (weeks, written days, hours, filter) and how days open;
 *  - the open note's date line, its way back after a delete, "Make a task";
 *  - the tag picker, and a locked note's tags;
 *  - the day log on the sheet: ticking, reopening, sessions in place, their focus.
 *
 * `@prisms/ui` data hooks are mocked (no PowerSync runtime); the day-log computation
 * stays REAL.
 */
import { createElement } from 'react';

import { computeDayLog, type DayLogEntries } from '@prisms/core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Entry {
  id: string;
  entry_date: string;
  title: string;
  content: string;
  tags: string[];
  locked: boolean;
  deleted_at: null;
}
const TODAY = '2026-06-20';
const node = (id: string, node_type: string, title: string, parent_id: string | null, extra: object = {}) => ({
  id, node_type, title, parent_id, deleted_at: null, completed_at: null, completion_disposition: null, estimate_minutes: null, attributes: {}, ...extra,
});
const state = {
  today: TODAY,
  focusFactorEnabled: true,
  notes: [] as Entry[],
  log: null as DayLogEntries | null,
  logs: new Map<string, DayLogEntries>(),
  nodes: [] as ReturnType<typeof node>[],
  children: new Map<string, ReturnType<typeof node>[]>(),
  blocked: [] as string[],
  held: [] as string[],
};
const commandFns = new Map<string, ReturnType<typeof vi.fn>>();
const command = (name: string) => {
  if (!commandFns.has(name)) commandFns.set(name, vi.fn(async () => ({ createProject: 'todo', createRoadmap: 'direct' } as Record<string, string>)[name]));
  return commandFns.get(name)!;
};
const commands = new Proxy({} as Record<string, unknown>, { get: (_t, p: string) => command(p) });
type Unlink = (taskId: string) => void;
let made: (text: string, unlink: Unlink) => string | null = () => null;
let opened: (taskId: string) => boolean = () => false;

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  return {
    ...actual,
    useNodeTree: () => ({ byId: new Map(state.nodes.map((n) => [n.id, n])), childrenByParent: state.children }),
    useCommands: () => commands,
    useActivityInbox: () => [],
    useBlockedTasks: () => state.blocked.map((id) => ({ task: { id } })),
    useTaskLoggedMinutes: () => new Map([['t1', 30]]),
    usePrismsData: () => ({ mappedTimeEntries: [] }),
    useJournalDay: (date: string) => ({ entry: state.notes.find((n) => n.entry_date === date) ?? null, isLoading: false, isSettled: true }),
    useJournalMonths: (months: string[]) => {
      state.held = months;
      return { entries: state.notes, isLoading: false, isSettled: true };
    },
    usePeriodNote: () => ({ entry: null, isLoading: false, isSettled: true }),
    useDayLog: () => state.log,
    useDayLogsByDate: () => state.logs,
    usePeriodNotes: () => ({ notes: [], isLoading: false, isSettled: true }),
    useFactContext: () => ({ today: () => state.today, timezone: 'UTC' }),
    useUserSettings: () => ({ hasRow: true, dayResetHour: 0, timezone: 'UTC', weatherLocation: null, journalDayLog: true, focusFactorEnabled: state.focusFactorEnabled }),
  };
});
vi.mock('../src/components/RichJournalEditor', async () => {
  const { createElement: h } = await import('react');
  return {
    RichJournalEditor: ({ value, locked, onMakeTask, onOpenTask }: { value: string; locked?: boolean; onMakeTask?: typeof made; onOpenTask?: typeof opened }) => {
      made = onMakeTask ?? (() => null);
      opened = onOpenTask ?? (() => false);
      return h('div', { 'data-testid': 'journal-rich', 'data-locked': String(!!locked) }, value);
    },
  };
});
vi.mock('../src/components/DayHabits', () => ({ DayHabits: () => null }));

import { monthWeeks } from '../src/components/JournalMonth';
import { NoteTags } from '../src/components/NoteTags';
import { dayLabel, longDate, sheetDate, stepMonth } from '../src/journal-dates';
import { resetJournalFilterForTests } from '../src/journal-filter';
import { Journal } from '../src/screens/Journal';
import { installMemoryStorage } from './util/memory-storage';

const store = installMemoryStorage();
const CTX = { userId: 'u1', deviceId: 'web-1', now: () => `${TODAY}T00:00:00.000Z` };
const note = (entry_date: string, extra: Partial<Entry> = {}): Entry => ({ id: `id-${entry_date}`, entry_date, title: '', content: `note ${entry_date}`, tags: [], locked: false, deleted_at: null, ...extra });
const mount = () => render(createElement(Journal, { ctx: CTX }));
const cal = (d: string) => screen.getByTestId(`journal-cal-${d}`);
/** The live day's panel (not the one fading out). */
const openDay = () => [...document.querySelectorAll('.px-note-layer:not([data-note-ghost]) [data-testid^="journal-20"]')].map((n) => n.getAttribute('data-testid')!.replace('journal-', ''))[0];

beforeEach(() => {
  resetJournalFilterForTests();
  vi.useFakeTimers({ now: new Date(`${TODAY}T12:00:00Z`), toFake: ['Date'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.assign(state, { today: TODAY, notes: [], log: null, logs: new Map(), nodes: [], children: new Map(), blocked: [], held: [], focusFactorEnabled: true });
  commandFns.clear();
  store.clear();
});

describe('dates', () => {
  it('lays a month out in whole weeks, starting where the week format says', () => {
    const iso = monthWeeks('2026-06', 'iso'); // 1 June 2026 is a Monday
    expect(iso[0]![0]).toBe('2026-06-01');
    expect(iso.at(-1)!.at(-1)).toBe('2026-07-05');
    expect(monthWeeks('2026-06', 'us')[0]![0]).toBe('2026-05-31');
    expect(monthWeeks('2027-02', 'iso')).toHaveLength(4); // starts on a Monday, 28 days
  });

  it('steps months over the year, and writes days in full', () => {
    expect(stepMonth('2026-12', 1)).toBe('2027-01');
    expect(stepMonth('2026-01', -1)).toBe('2025-12');
    expect(longDate('2026-12-21')).toBe('Monday 21 December');
    expect(dayLabel('2026-12-21', true)).toBe('Mon 21 Dec');
    expect(sheetDate('2026-12-21', 'long', '2026-12-21')).toBe('Monday 21 December, today');
    expect(sheetDate('2025-12-21', 'long', '2026-12-21')).toBe('Sunday 21 December 2025');
    expect(sheetDate('2026-12-21', 'iso', '2026-12-22')).toBe('2026-12-21'); // a format picked in Settings wins
  });
});

describe('the column', () => {
  it('opens any day from the calendar, written or not, and marks the written ones', () => {
    state.notes = [note('2026-06-18')];
    mount();
    expect(cal('2026-06-18').className).toContain('px-jn-cal-d--has');
    expect(cal('2026-06-09').className).not.toContain('px-jn-cal-d--has');
    fireEvent.click(cal('2026-06-09'));
    expect(openDay()).toBe('2026-06-09');
    expect(cal('2026-06-09').getAttribute('aria-current')).toBe('date');
  });

  it('draws a bar under a day by the time clocked on it', () => {
    const day = (clocked_minutes: number) => ({ v: 2, scheduled: [], clocked: [], completed: [], clocked_minutes }) as DayLogEntries;
    state.logs = new Map([['2026-06-10', day(150)], ['2026-06-11', day(900)], ['2026-06-12', day(0)]]);
    mount();
    expect(cal('2026-06-10').querySelector('u')!.style.width).toBe('9px');
    expect(cal('2026-06-11').querySelector('u')!.style.width).toBe('18px');
    expect(cal('2026-06-12').querySelector('u')).toBeNull();
  });

  it('turning the calendar subscribes that month without opening it in the list', () => {
    mount();
    expect(state.held).toEqual(['2026-06']);
    fireEvent.click(screen.getByTestId('journal-cal-prev'));
    expect(screen.getByTestId('journal-cal-month').textContent).toBe('May 2026');
    expect(state.held).toEqual(['2026-06', '2026-05']);
    expect(screen.getByTestId('journal-month-2026-05').getAttribute('aria-expanded')).toBe('false');
    expect(openDay()).toBe(TODAY); // looking around does not leave the open day
  });

  it('lists today once: in its own row, not again under its month', () => {
    state.notes = [note(TODAY, { title: 'Today’s note' }), note('2026-06-19')];
    mount();
    expect(screen.getByTestId('journal-today').textContent).toContain('Today’s note');
    expect(screen.queryByTestId(`journal-day-${TODAY}`)).toBeNull();
    expect(screen.getByTestId('journal-month-2026-06').textContent).toContain('2 notes'); // still counted
  });

  it('a filter fades the days it leaves out; the same choice again turns it off', () => {
    state.notes = [note('2026-06-18', { tags: ['work'] }), note('2026-06-17')];
    mount();
    const pick = () => {
      fireEvent.click(screen.getByTestId('journal-filter'));
      fireEvent.click(screen.getByTestId('journal-filter-tag-work'));
    };
    pick();
    expect(screen.getByTestId('journal-filter').textContent).toBe('#work');
    expect(cal('2026-06-17').className).toContain('px-jn-cal-d--dim');
    expect(cal('2026-06-18').className).not.toContain('px-jn-cal-d--dim');
    pick();
    expect(screen.getByTestId('journal-filter').textContent).toBe('Filter');
    expect(cal('2026-06-17').className).not.toContain('px-jn-cal-d--dim');
  });
});

describe('by tag, filtered to one tag', () => {
  it('shows that tag\u2019s group alone, not the other tags of its notes', () => {
    state.notes = [note('2026-06-18', { tags: ['work', 'home'] })];
    mount();
    fireEvent.click(screen.getByTestId('journal-view-tag'));
    expect(screen.getByTestId('journal-group-home')).toBeTruthy();
    fireEvent.click(screen.getByTestId('journal-filter'));
    fireEvent.click(screen.getByTestId('journal-filter-tag-work'));
    expect(screen.getByTestId('journal-group-work')).toBeTruthy();
    expect(screen.queryByTestId('journal-group-home')).toBeNull();
  });
});

describe('the day it opens on', () => {
  const settle = (today: string, view: ReturnType<typeof mount>) => {
    state.today = today; // the account's timezone and the hour its days begin, read a moment after the screen is up
    view.rerender(createElement(Journal, { ctx: CTX }));
  };

  it('is today, also when the settings that say so come in late', () => {
    state.today = '2026-07-01';
    const view = mount();
    expect(openDay()).toBe('2026-07-01');
    settle('2026-06-30', view);
    expect(openDay()).toBe('2026-06-30');
    expect(screen.getByTestId('journal-today').getAttribute('aria-current')).toBe('true');
    expect(screen.getByTestId('journal-cal-month').textContent).toBe('June 2026');
    expect(screen.getByTestId('journal-month-2026-06').getAttribute('aria-expanded')).toBe('true');
    // the week around it goes along too
    fireEvent.click(document.querySelector('.px-note-layer:not([data-note-ghost]) [data-testid="journal-scale-week"]')!);
    settle('2026-07-06', view);
    expect(document.querySelector('.px-note-layer:not([data-note-ghost]) .px-journal')!.getAttribute('data-testid')).toBe('journal-week:2026-07-06');
  });

  it('stays where you are once you opened another day, or began to write', () => {
    state.notes = [note('2026-06-21')];
    const view = mount();
    fireEvent.click(cal('2026-06-09'));
    settle('2026-06-21', view);
    expect(openDay()).toBe('2026-06-09');
    fireEvent.click(screen.getByTestId('journal-today'));
    expect(openDay()).toBe('2026-06-21');
    document.querySelector<HTMLInputElement>('.px-note-layer:not([data-note-ghost]) [data-testid="journal-title"]')!.focus();
    settle('2026-06-22', view);
    expect(openDay()).toBe('2026-06-21');
  });
});

describe('the sheet', () => {
  it('steps by its arrows and by ← →, but not while a field has the focus', () => {
    mount();
    expect(screen.queryByTestId('journal-to-today')).toBeNull();
    fireEvent.click(screen.getByTestId('journal-prev'));
    expect(openDay()).toBe('2026-06-19');
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    expect(openDay()).toBe('2026-06-18');
    fireEvent.keyDown(document.querySelector('.px-note-layer:not([data-note-ghost]) [data-testid="journal-title"]')!, { key: 'ArrowLeft' });
    expect(openDay()).toBe('2026-06-18');
    fireEvent.keyDown(document.body, { key: 'ArrowRight', altKey: true }); // the browser's own Back / Forward
    expect(openDay()).toBe('2026-06-18');
    fireEvent.click(document.querySelector('.px-note-layer:not([data-note-ghost]) [data-testid="journal-to-today"]')!);
    expect(openDay()).toBe(TODAY);
  });

  it('a deleted note can be put back as it was', async () => {
    state.notes = [note(TODAY, { title: 'Plans', content: 'write', tags: ['work'], locked: true })];
    mount();
    fireEvent.click(screen.getByTestId('journal-menu'));
    fireEvent.click(screen.getByTestId('journal-delete'));
    expect(command('deleteJournal')).toHaveBeenCalledWith(`id-${TODAY}`);
    fireEvent.click(screen.getByTestId('journal-toast-undo'));
    await waitFor(() => expect(command('setJournalLocked')).toHaveBeenCalled());
    const id = (command('writeJournal').mock.calls[0]![0] as { existingId: string }).existingId;
    expect(id).not.toBe(`id-${TODAY}`);
    expect(command('writeJournal')).toHaveBeenCalledWith({ existingId: id, entryDate: TODAY, content: 'write' });
    expect(command('setJournalTitle')).toHaveBeenCalledWith(id, 'Plans');
    expect(command('setJournalTags')).toHaveBeenCalledWith(id, ['work']);
    expect(command('setJournalLocked')).toHaveBeenCalledWith(id, true);
  });

  it('deleting a note asks about the tasks it names, and its undo brings back both', async () => {
    const id = '0190c0de-0000-7000-8000-000000000001';
    state.nodes = [node('p', 'project', 'To-do', null), node(id, 'task', 'Call Ana', 'p')];
    state.notes = [note(TODAY, { content: `[Call Ana](prisms://task/${id}) and [gone](prisms://task/0190c0de-0000-7000-8000-00000000dead)` })];
    mount();
    fireEvent.click(screen.getByTestId('journal-menu'));
    fireEvent.click(screen.getByTestId('journal-delete'));
    expect(command('deleteJournal')).toHaveBeenCalled();
    expect([...screen.getByTestId('note-task-ask').querySelectorAll('li')].map((n) => n.textContent)).toEqual(['Call AnaTo-do']);
    expect(document.activeElement).toBe(screen.getByTestId('note-task-keep'));
    fireEvent.click(screen.getByTestId('note-task-delete'));
    expect(command('softDelete').mock.calls).toEqual([[id]]);
    expect(screen.getByTestId('journal-toast').textContent).toContain('Note and task deleted');
    fireEvent.click(screen.getByTestId('journal-toast-undo'));
    expect(command('restore').mock.calls).toEqual([[id]]);
    await waitFor(() => expect(command('writeJournal')).toHaveBeenCalled());
  });

  it('a locked note says so where the tools were, and opens again from there', () => {
    state.notes = [note(TODAY, { locked: true })];
    mount();
    expect(screen.getByTestId('journal-rich').dataset['locked']).toBe('true');
    fireEvent.click(screen.getByTestId('journal-unlock'));
    expect(command('setJournalLocked')).toHaveBeenCalledWith(`id-${TODAY}`, false);
  });

  const personal = node('me', 'vision', 'Personal', null, { attributes: { personal: true }, sort_order: 'a0' });
  const direct = node('direct', 'roadmap', 'Personal Projects', 'me', { attributes: { implicit_default: true }, sort_order: 'a0' });
  const make = async (text: string, unlink: Unlink = () => undefined) => {
    let id: string | null = null;
    await act(async () => { id = made(text, unlink); });
    return id;
  };

  it('makes a line a task of its day in Personal › To-do, with an undo; with no line it says what to do', async () => {
    state.nodes = [personal];
    mount();
    expect(await make('')).toBeNull();
    expect(screen.getByTestId('journal-toast').textContent).toContain('Write something on the line first');
    fireEvent.click(screen.getByTestId('journal-prev'));
    const unlink = vi.fn();
    // one right after the other, before the project is back in the tree: still one project
    let ids: (string | null)[] = [];
    await act(async () => { ids = [made('Send the beta list', unlink), made('Call Ana', unlink)]; });
    expect(command('createProject')).toHaveBeenCalledTimes(1);
    expect(command('createProject')).toHaveBeenCalledWith(expect.objectContaining({ roadmapId: 'direct', title: 'To-do' }));
    expect(command('createTask')).toHaveBeenCalledWith(expect.objectContaining({ id: ids[0], parentId: 'todo', title: 'Send the beta list', dueDate: '2026-06-19' }));
    expect(screen.getByTestId('journal-toast').textContent).toContain('Added to To-do in Personal, for Fri 19 Jun');
    fireEvent.click(screen.getByTestId('journal-toast-undo'));
    expect(command('softDelete')).toHaveBeenCalledWith(ids[1]);
    expect(unlink).toHaveBeenCalledWith(ids[1]);
  });

  it('from a week’s note: in the week’s own project, due when the week ends for the user', async () => {
    state.nodes = [personal];
    mount();
    fireEvent.click(screen.getByTestId('journal-scale-week')); // (TODAY is a Saturday)
    await make('Ship the beta');
    expect(command('createProject')).toHaveBeenCalledWith(expect.objectContaining({ roadmapId: 'direct', title: 'Week 25', startDate: '2026-06-15', dueDate: '2026-06-21', attributes: { journal_period: 'week:2026-06-15' } }));
    expect(command('createTask')).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ship the beta', dueDate: '2026-06-21' }));
    expect(screen.getByTestId('journal-toast').textContent).toContain('Added to Week 25 in Personal, due Sun 21 Jun');
  });

  it('uses the To-do there already is, however it is written', async () => {
    const todo = node('mine', 'project', 'To do', 'direct', { sort_order: 'a0' });
    state.nodes = [personal, direct, todo];
    state.children = new Map([['me', [direct]], ['direct', [todo]]]);
    mount();
    await make('Call Ana');
    expect(command('createProject')).not.toHaveBeenCalled();
    expect(command('createTask')).toHaveBeenCalledWith(expect.objectContaining({ parentId: 'mine', dueDate: TODAY }));
    expect(screen.getByTestId('journal-toast').textContent).toContain('for today');
  });

  it('without a Personal vision here yet, it waits in the unassigned tasks', async () => {
    mount();
    const id = await make('Call Ana');
    expect(command('createActivity')).toHaveBeenCalledWith(expect.objectContaining({ id, title: 'Call Ana', dueDate: TODAY }));
  });

  it('a task that could not be made leaves the line as it was', async () => {
    state.nodes = [personal];
    mount();
    command('createTask').mockRejectedValueOnce(new Error('no'));
    const unlink = vi.fn();
    const id = await make('Call Ana', unlink);
    expect(unlink).toHaveBeenCalledWith(id);
    expect(screen.getByTestId('journal-toast').textContent).toContain("Couldn't add the task");
  });

  it('a link to a task that is gone says so', () => {
    state.nodes = [node('t1', 'task', 'Call Ana', null)];
    mount();
    expect(opened('t1')).toBe(true);
    act(() => { expect(opened('t2')).toBe(false); });
    expect(screen.getByTestId('journal-toast').textContent).toContain('not here any more');
  });
});

describe('the tag picker', () => {
  const setup = (props: Partial<Parameters<typeof NoteTags>[0]> = {}) => {
    const onChange = vi.fn();
    render(createElement(NoteTags, { tags: ['work'], readOnly: false, onChange, picker: true, suggestions: ['health', 'work', 'home'], ...props }));
    return onChange;
  };

  it('offers the tags of other notes, narrows as you type, and names a new one last', () => {
    const onChange = setup();
    const input = screen.getByTestId('journal-tag-input');
    expect(screen.queryByTestId('journal-tagpick')).toBeNull();
    fireEvent.focus(input);
    expect([...screen.getByTestId('journal-tagpick').children].map((n) => n.textContent)).toEqual(['#health', '#home']); // not "work": it has it
    fireEvent.change(input, { target: { value: 'ho' } });
    expect([...screen.getByTestId('journal-tagpick').children].map((n) => n.textContent)).toEqual(['#home', 'New tag #ho']);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(['work', 'home']);
  });

  it('a locked note’s tags filter the journal', () => {
    const onTag = vi.fn();
    setup({ readOnly: true, onTag });
    fireEvent.click(screen.getByTestId('journal-tagfilter-work'));
    expect(onTag).toHaveBeenCalledWith('work');
  });
});

describe('the day log on the sheet', () => {
  const nodes = [
    node('v1', 'vision', 'Health', null),
    node('p1', 'project', 'Marathon', 'v1'),
    node('t1', 'task', 'Long run', 'p1', { estimate_minutes: 60 }),
    node('t2', 'task', 'Stretch', 'p1', { completed_at: `${TODAY}T10:00:00.000Z`, completion_disposition: 'completed' }),
    node('t3', 'task', 'Race', 'p1'),
  ];
  const block = (id: string, task_id: string, h: number) => ({ id, task_id, status: 'committed', starts_at: `${TODAY}T0${h}:00:00.000Z`, ends_at: `${TODAY}T0${h}:30:00.000Z`, superseded_at: null, deleted_at: null });
  const load = () => {
    state.nodes = nodes;
    state.blocked = ['t3'];
    state.log = computeDayLog({
      date: TODAY,
      nodes: nodes as never,
      blocks: [block('b1', 't1', 7), block('b2', 't2', 8), block('b3', 't3', 9)] as never,
      timeEntries: [{ id: 'e1', task_id: 't1', started_at: `${TODAY}T07:00:00.000Z`, ended_at: `${TODAY}T08:00:00.000Z`, deleted_at: null }] as never,
      dayResetHour: 0,
      timezone: 'UTC',
    });
    mount();
  };

  it('ticks a scheduled task into its block, reopens a done one, and holds back a blocked one', () => {
    load();
    fireEvent.click(screen.getByTestId('daylog-check-b1'));
    expect(command('checkOff')).toHaveBeenCalledWith('t1', { completedInBlockId: 'b1' });
    fireEvent.click(screen.getByTestId('daylog-check-b2'));
    expect(command('uncheck')).toHaveBeenCalledWith('t2');
    expect((screen.getByTestId('daylog-check-b3') as HTMLButtonElement).disabled).toBe(true);
  });

  it('swaps tasks for sessions in place, and a session’s length sets its focus', () => {
    load();
    expect(screen.getByTestId('daylog-clock-task-t1')).toBeTruthy();
    fireEvent.click(screen.getByTestId('daylog-clock-all'));
    expect(screen.queryByTestId('daylog-clock-task-t1')).toBeNull();
    expect(screen.queryByTestId('daylog-clock-popup')).toBeNull();
    fireEvent.click(screen.getByTestId('daylog-focus-e1'));
    expect(screen.getByTestId('daylog-focus-set-0.5').textContent).toContain('counts 30m');
    fireEvent.click(screen.getByTestId('daylog-focus-set-0.5'));
    expect(command('review')).toHaveBeenCalledWith({ entryId: 'e1', focusFactor: 0.5, completedSession: false });
    fireEvent.click(screen.getByTestId('daylog-clock-all'));
    expect(screen.getByTestId('daylog-clock-task-t1')).toBeTruthy();
  });

  it('with the focus factor off, a session’s length only offers to delete it', () => {
    state.focusFactorEnabled = false;
    load();
    fireEvent.click(screen.getByTestId('daylog-clock-all'));
    fireEvent.click(screen.getByTestId('daylog-focus-e1'));
    expect(screen.getByRole('dialog', { name: 'This session' })).toBeTruthy();
    expect(screen.queryByTestId('daylog-focus-set-0.5')).toBeNull();
    expect(screen.getByTestId('daylog-session-delete')).toBeTruthy();
  });

  it('deleting a session asks first', () => {
    load();
    fireEvent.click(screen.getByTestId('daylog-clock-all'));
    fireEvent.click(screen.getByTestId('daylog-focus-e1'));
    fireEvent.click(screen.getByTestId('daylog-session-delete'));
    expect(command('deleteEntry')).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('daylog-session-delete-confirm'));
    expect(command('deleteEntry')).toHaveBeenCalledWith('e1');
  });

  it('says when a day holds nothing', () => {
    mount();
    expect(screen.getByTestId('daylog-empty').textContent).toBe('Nothing recorded for this day.');
  });
});
