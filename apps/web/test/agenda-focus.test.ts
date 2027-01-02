// @vitest-environment jsdom
/**
 * Focus time on the Agenda: the header's button drafts a session in the first free
 * hour, its card pools up to five tasks, and the placed session lists them, is worked
 * through from its card and comes back whole with Undo.
 *
 * `@prisms/ui` hooks are mocked so the screen renders without a PowerSync runtime, as
 * in agenda-drag.test.ts; the rules (model/focus-session.ts) and the core stay real.
 */
import { createElement } from 'react';

import { asEpochMillis, localInstant } from '@prisms/core';
import type { Agenda as AgendaData, AgendaBlock, AgendaTask, FocusTask } from '@prisms/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installMemoryStorage } from './util/memory-storage';

const TZ = 'UTC';
const NOW = '2026-05-04T12:10:00.000Z'; // a Monday: the week shown runs Mon 4 – Sun 10
const TODAY = '2026-05-04';
const at = (date: string, minutes: number) => localInstant(date, 0, TZ, minutes);

const commandFns = new Map<string, ReturnType<typeof vi.fn>>();
const command = (name: string) => {
  if (!commandFns.has(name)) commandFns.set(name, vi.fn(async () => undefined));
  return commandFns.get(name)!;
};
const commands = new Proxy({} as Record<string, unknown>, { get: (_t, p: string) => command(p) });

const task = (n: number, over: Partial<AgendaTask> = {}): AgendaTask => ({
  task: { id: `t${n}`, title: `Task ${n}`, description: '' } as AgendaTask['task'],
  schedulable: { id: `t${n}`, estimateMinutes: 30 },
  estimated: true,
  scheduled: false,
  kind: 'task',
  ...over,
});
const TASKS = [task(1), task(2), task(3), task(4, { scheduled: true }), task(5), task(6), task(7, { estimated: false })];

const block = (id: string, date: string, from: number, to: number, over: Partial<AgendaBlock> = {}): AgendaBlock => ({
  id,
  taskId: null,
  blockKind: 'timeblock',
  title: 'Focus time',
  note: '',
  blocksOthers: false,
  plannedMinutes: null,
  allDay: false,
  startsAt: at(date, from),
  endsAt: at(date, to),
  status: 'committed',
  anchored: false,
  justified: true,
  suggestionReason: null,
  superseded: false,
  provenance: { source_kind: 'user', source_id: null, source_detail: {}, created_by_command_id: null, last_modified_by_command_id: null },
  ...over,
});
const pool = (...names: string[]): FocusTask[] => names.map((n) => ({ id: n.replace('!', ''), title: `Task ${n.replace(/\D/g, '')}`, done: n.endsWith('!') }));

let blocks: AgendaBlock[] = [];
let runningIds: string[] = [];
function agendaData(): AgendaData {
  const now = asEpochMillis(Date.parse(NOW));
  return {
    input: { tasks: [], committed: [], windows: [{ id: 'day', startMinute: 8 * 60, endMinute: 20 * 60 }], timezone: TZ, horizon: { from: now, to: asEpochMillis(now + 7 * 86_400_000) }, mode: 'greedy' },
    tasksById: new Map(),
    blocks,
    entries: [],
    todo: TASKS.filter((t) => !t.scheduled),
    allTasks: TASKS,
  };
}

const { SETTINGS } = vi.hoisted(() => ({ SETTINGS: { reservedHours: [{ start: 1200, end: 480 }], reservedHoursSet: true } }));
vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const { buildTreeIndex } = await import('@prisms/core');
  const tree = buildTreeIndex([]);
  return {
    ...actual,
    useRunningTimers: () => ({ timers: runningIds.map((id) => ({ entry: { id: `e-${id}`, task_id: id, started_at: '2026-05-04T12:00:00.000Z' }, task: { title: id } })), splitWays: 0 }),
    useAgenda: () => agendaData(),
    useAgendaPlans: () => [],
    useMyDayAvailable: () => [],
    useBlockedTasks: () => [{ task: { id: 't3' }, reasons: [] }],
    useTaskLoggedMinutes: () => new Map(),
    useNodeTree: () => tree,
    useTaskStepsByTask: () => new Map(),
    useCommands: () => commands,
    useIsHydrated: () => true,
    useJournalMonths: () => ({ entries: [], isLoading: false, isSettled: true }),
    useBlockTags: () => [],
    useTagCatalog: () => [],
    useUserSettings: () => SETTINGS,
  };
});
const { openDetail } = vi.hoisted(() => ({ openDetail: vi.fn() }));
vi.mock('../src/components/TaskDetail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/TaskDetail')>()),
  useOptionalTaskDetail: () => ({ open: openDetail, restoreEntry: vi.fn(), rowProps: vi.fn() }),
}));
vi.mock('../src/components/DayJournal', async () => {
  const { createElement: h } = await import('react');
  return { DayJournalPanel: () => h('div', { 'data-testid': 'journal-stub' }) };
});

// Imported AFTER the mocks (vitest hoists vi.mock).
import { Agenda } from '../src/screens/Agenda';

const CTX = { userId: 'u1', deviceId: 'web-1', now: () => NOW };
const mount = () => render(createElement(Agenda, { ctx: CTX }));

let storage: Storage;
beforeEach(() => {
  storage = installMemoryStorage();
  commandFns.clear();
  openDetail.mockClear();
  blocks = [];
  runningIds = [];
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  storage.clear();
});

const open = () => fireEvent.click(screen.getByTestId('agenda-focus-time'));
const add = (id: string) => {
  fireEvent.click(screen.getByTestId('focus-add'));
  fireEvent.click(screen.getByTestId(`focus-add-opt-${id}`));
};
const press = async (id: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(id));
  });
};
const offered = () => within(screen.getByTestId('focus-add-list')).getAllByRole('option').map((o) => o.textContent);

describe('the header’s Focus time', () => {
  it('drafts an hour in the first free time from now, its search ready with what is still to schedule first', () => {
    blocks = [block('busy', TODAY, 12 * 60, 13 * 60 + 30, { title: 'Lunch' })];
    mount();
    open();
    expect(screen.getByTestId('slot-draft').dataset).toMatchObject({ startMin: String(13 * 60 + 30), endMin: String(14 * 60 + 30) });
    expect((screen.getByTestId('slot-draft-title') as HTMLInputElement).value).toBe('Focus time');
    expect(document.activeElement).toBe(screen.getByTestId('focus-add'));
    expect(offered()).toEqual(['Task 1', 'Task 2', 'Task 3', 'Task 5', 'Task 6', 'Task 7', 'Task 4']);
    // it is for tasks: no switch to make it one
    expect(screen.queryByTestId('tb-toggle-task')).toBeNull();
  });

  it('pools tasks and saves them as one timeblock', async () => {
    mount();
    open();
    for (const id of ['t2', 't1', 't7']) add(id);
    expect(screen.getByTestId('focus-count').textContent).toContain('3 of 5');
    expect(screen.getByTestId('focus-sum').textContent).toBe('1h of tasks + 1 with no estimate');
    fireEvent.click(screen.getByTestId('focus-remove-t1'));
    await press('tb-save');
    expect(command('createBlock')).toHaveBeenCalledTimes(1);
    expect(command('createBlock')).toHaveBeenCalledWith({
      taskId: null,
      blockKind: 'timeblock',
      title: 'Focus time',
      startsAt: `${TODAY}T12:15:00.000Z`,
      endsAt: `${TODAY}T13:15:00.000Z`,
      blocksOthers: false,
      focusTasks: ['t2', 't7'],
    });
    expect(command('createActivity')).not.toHaveBeenCalled();
    expect(screen.queryByTestId('timeblock-create-card')).toBeNull();
  });

  it('takes no sixth task', () => {
    mount();
    open();
    for (const id of ['t1', 't2', 't3', 't4', 't5']) add(id);
    expect(screen.getByTestId('focus-count').textContent).toContain('5 of 5');
    expect(screen.queryByTestId('focus-add')).toBeNull();
    expect(screen.getByTestId('focus-full')).toBeTruthy();
    fireEvent.click(screen.getByTestId('focus-remove-t4'));
    expect(screen.getByTestId('focus-add')).toBeTruthy();
  });

  it('says how far its tasks run over, and can be made as long as they are', async () => {
    mount();
    open();
    for (const id of ['t1', 't2', 't3']) add(id);
    expect(screen.getByTestId('focus-sum').textContent).toBe('1h 30m of tasks · 30m over');
    fireEvent.click(screen.getByTestId('tb-dur-fit'));
    expect(screen.getByTestId('focus-sum').textContent).toBe('1h 30m of tasks');
    await press('tb-save');
    expect(command('createBlock')).toHaveBeenCalledWith(expect.objectContaining({ endsAt: `${TODAY}T13:45:00.000Z` }));
  });

  it('is kept by a press elsewhere once it holds a task, and dropped while it holds none', async () => {
    mount();
    open();
    // leaving the title for the rest of the card saves nothing
    fireEvent.blur(screen.getByTestId('slot-draft-title'));
    expect(screen.getByTestId('timeblock-create-card')).toBeTruthy();
    await act(async () => void fireEvent.mouseDown(document.body));
    expect(screen.queryByTestId('timeblock-create-card')).toBeNull();
    expect(command('createBlock')).not.toHaveBeenCalled();

    open();
    add('t1');
    fireEvent.mouseDown(screen.getByTestId('timeblock-create-card'));
    expect(screen.getByTestId('timeblock-create-card')).toBeTruthy();
    await act(async () => void fireEvent.mouseDown(document.body));
    expect(command('createBlock')).toHaveBeenCalledWith(expect.objectContaining({ focusTasks: ['t1'] }));
  });

  it('goes on the day picked', () => {
    mount();
    fireEvent.click(screen.getByTestId('day-head-3').querySelector('.px-cal-dn')!); // Thursday
    open();
    expect(screen.getByTestId('day-body-3').contains(screen.getByTestId('slot-draft'))).toBe(true);
    expect(screen.getByTestId('slot-draft').dataset.startMin).toBe(String(8 * 60));
  });

  it('opens from the month, on the week', async () => {
    storage.setItem('prisms.agenda.view', 'month');
    mount();
    await press('agenda-focus-time');
    expect(screen.getByTestId('agenda-layout').dataset.view).toBe('week');
    expect(screen.getByTestId('focus-pool')).toBeTruthy();
  });
});

describe('a placed session', () => {
  it('lists its tasks when it has the height, else how many it holds', () => {
    // 44px an hour: three hours have room for all three, an hour and a half for none but the count, one hour for none
    blocks = [
      block('long', '2026-05-05', 540, 720, { focusTasks: pool('t1!', 't2', 't3') }),
      block('mid', '2026-05-06', 540, 630, { focusTasks: pool('t1', 't2', 't3') }),
      block('short', '2026-05-07', 540, 600, { focusTasks: pool('t1', 't2') }),
      block('empty', '2026-05-08', 540, 720, { focusTasks: [] }),
    ];
    mount();
    const list = screen.getByTestId('focus-list-long');
    expect([...list.querySelectorAll('li')].map((l) => [l.textContent, l.className])).toEqual([['Task 1', 'px-cal-focus--done'], ['Task 2', ''], ['Task 3', '']]);
    expect(screen.getByTestId('focus-list-mid').textContent).toBe('3 tasks');
    expect(screen.queryByTestId('focus-list-short')).toBeNull();
    expect(screen.getByTestId('block-short').querySelector('.px-cal-block-title')!.textContent).toBe('Focus time · 2');
    expect(screen.queryByTestId('focus-list-empty')).toBeNull();
    expect(screen.getByTestId('block-empty').querySelector('.px-cal-block-title')!.textContent).toBe('Focus time');
  });

  it('is live while one of its tasks is clocked into', () => {
    blocks = [block('f', TODAY, 720, 840, { focusTasks: pool('t1', 't2') })];
    runningIds = ['t2'];
    mount();
    expect(screen.getByTestId('block-f').className).toContain('px-cal-block--live');
  });

  it('is next on the rail, which starts its first task still to do', async () => {
    blocks = [block('f', TODAY, 840, 960, { focusTasks: pool('t1!', 't2', 't3') })];
    mount();
    const card = screen.getByTestId('rail-now-card');
    expect(card.dataset.state).toBe('next');
    expect(card.textContent).toContain('starts with Task 2');
    expect(screen.getByTestId('rail-block-f').textContent).toContain('2h · 1 of 3 done');
    await press('rail-start-next');
    expect(command('clockIn')).toHaveBeenCalledWith('t2');
  });

  it('is worked through from its card: add, take out, finish, reopen, open', async () => {
    blocks = [block('f', TODAY, 840, 960, { focusTasks: pool('t1!', 't2', 't3') })];
    mount();
    await press('block-f');
    expect(screen.queryByTestId('tb-toggle-task')).toBeNull();
    add('t5');
    expect(command('updateBlock')).toHaveBeenLastCalledWith({ id: 'f', focusTasks: ['t1', 't2', 't3', 't5'] });
    await press('focus-remove-t2');
    expect(command('updateBlock')).toHaveBeenLastCalledWith({ id: 'f', focusTasks: ['t1', 't3'] });
    await press('focus-check-t2');
    expect(command('checkOff')).toHaveBeenCalledWith('t2', { completedInBlockId: 'f' });
    await press('focus-check-t1');
    expect(command('uncheck')).toHaveBeenCalledWith('t1');
    // one that waits on something unfinished can't be finished yet
    expect((screen.getByTestId('focus-check-t3') as HTMLButtonElement).disabled).toBe(true);
    await press('focus-open-t2');
    expect(openDetail).toHaveBeenCalledWith('t2');
  });

  it('comes back with its tasks when its delete is undone', async () => {
    blocks = [block('f', TODAY, 840, 960, { focusTasks: pool('t1', 't2') })];
    mount();
    await press('block-f');
    await press('tb-delete');
    expect(command('deleteBlock')).toHaveBeenCalledWith('f');
    await press('agenda-toast-undo');
    expect(command('createBlock')).toHaveBeenCalledWith(expect.objectContaining({ title: 'Focus time', focusTasks: ['t1', 't2'] }));
  });
});
