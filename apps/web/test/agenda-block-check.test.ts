// @vitest-environment jsdom
/**
 * The check in the corner of a scheduled task: one click completes the task where it
 * stands, another reopens it, and neither opens the block's card. A capture with no
 * project is asked about first; a blocked task's check waits.
 */
import { createElement } from 'react';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { asEpochMillis, buildTreeIndex, localInstant, type Node } from '@prisms/core';
import type { Agenda as AgendaData, AgendaBlock } from '@prisms/ui';

const { state, sent } = vi.hoisted(() => ({
  state: { agenda: null as unknown, tree: null as unknown, blocked: [] as unknown[] },
  sent: [] as unknown[][],
}));

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const none: never[] = [];
  const nothing = new Map();
  const settings = { reservedHours: none, reservedHoursSet: true };
  const commands = new Proxy({}, { get: (_t, name: string) => async (...args: unknown[]) => void sent.push([name, ...args]) });
  return {
    ...actual,
    useRunningTimers: () => ({ timers: none, splitWays: 0 }),
    useAgenda: () => state.agenda,
    useAgendaPlans: () => none,
    useBlockedTasks: () => state.blocked,
    useTaskLoggedMinutes: () => nothing,
    usePromoteTargets: () => none,
    useMyDayAvailable: () => none,
    useNodeTree: () => state.tree,
    useCommands: () => commands,
    useIsHydrated: () => true,
    useJournalMonths: () => ({ entries: none, isLoading: false, isSettled: true }),
    useBlockTags: () => none,
    useTagCatalog: () => none,
    useUserSettings: () => settings,
  };
});
vi.mock('../src/components/TaskDetail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/TaskDetail')>()),
  useOptionalTaskDetail: () => null,
}));
vi.mock('../src/components/DayJournal', () => ({ DayJournalPanel: () => null }));
vi.mock('../src/project-pick-groups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/project-pick-groups')>()),
  useProjectPickGroups: () => [],
}));

import { Agenda } from '../src/screens/Agenda';

const NOW = '2027-01-13T14:40:00.000Z';
const now = asEpochMillis(Date.parse(NOW));
const TODAY = '2027-01-13';
const TOMORROW = '2027-01-14';

const node = (id: string, node_type: 'task' | 'activity', done: boolean): Node =>
  ({ id, node_type, title: `Task ${id}`, description: '', parent_id: null, sort_order: `a${id}`, attributes: {}, due_date: null, estimate_minutes: 60, created_at: NOW, completed_at: done ? NOW : null, deleted_at: null }) as unknown as Node;

const block = (id: string, taskId: string | null, date: string, hour: number, over: Partial<AgendaBlock> = {}): AgendaBlock => ({
  id, taskId, blockKind: taskId === null ? 'timeblock' : 'task', title: taskId === null ? 'Lunch' : `Task ${taskId}`, note: '', blocksOthers: false, plannedMinutes: null, allDay: false,
  startsAt: localInstant(date, 0, 'UTC', hour * 60), endsAt: localInstant(date, 0, 'UTC', hour * 60 + 60), status: 'committed', anchored: false, justified: true, done: taskId === null ? null : false,
  suggestionReason: null, superseded: false,
  provenance: { source_kind: 'user', source_id: null, source_detail: {}, created_by_command_id: null, last_modified_by_command_id: null },
  ...over,
});

function show(blocks: AgendaBlock[], nodes: Node[], blocked: string[] = []) {
  state.tree = buildTreeIndex(nodes);
  state.blocked = nodes.filter((n) => blocked.includes(n.id)).map((task) => ({ task, blockedBy: [], unverified: [] }));
  const all = nodes.filter((n) => n.completed_at === null).map((task) => ({ task, schedulable: { id: task.id, estimateMinutes: 60 }, estimated: true, scheduled: true, kind: task.node_type === 'activity' ? 'activity' : 'task' }));
  state.agenda = {
    input: { tasks: [], committed: [], windows: [{ id: 'day', startMinute: 480, endMinute: 1200 }], timezone: 'UTC', horizon: { from: now, to: asEpochMillis(now + 7 * 86_400_000) }, mode: 'greedy' },
    tasksById: new Map(), blocks, entries: [], todo: [], allTasks: all,
  } as unknown as AgendaData;
}
const agenda = () => createElement(Agenda, { ctx: { userId: 'u1', deviceId: 'web-1' } });
const check = (id: string) => screen.getByTestId(`block-check-${id}`) as HTMLButtonElement;
const press = (el: HTMLElement) => {
  fireEvent.mouseDown(el, { button: 0 });
  fireEvent.mouseUp(el);
  fireEvent.click(el, { detail: 1 });
};

beforeEach(() => {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v), removeItem: (k: string) => map.delete(k) });
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) });
  sent.length = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a scheduled task’s check', () => {
  it('completes the task, logged to its block on the day itself, and leaves the card shut', () => {
    show([block('b1', 'a', TODAY, 9), block('b2', 'b', TOMORROW, 9)], [node('a', 'task', false), node('b', 'task', false)]);
    render(agenda());
    expect(check('b1').getAttribute('aria-pressed')).toBe('false');
    press(check('b1'));
    press(check('b2'));
    expect(sent).toEqual([['checkOff', 'a', { completedInBlockId: 'b1' }], ['checkOff', 'b', undefined]]);
    expect(screen.queryByTestId('timeblock-card')).toBeNull();
  });

  it('a double click is one click', () => {
    show([block('b1', 'a', TODAY, 9)], [node('a', 'task', false)]);
    render(agenda());
    press(check('b1'));
    fireEvent.click(check('b1'), { detail: 2 });
    expect(sent).toHaveLength(1);
  });

  it('reopens a done task, and every block of a task shows it is done', () => {
    show([block('b1', 'a', TODAY, 9, { done: true }), block('b2', 'a', TOMORROW, 9, { done: true })], [node('a', 'task', true)]);
    render(agenda());
    for (const id of ['b1', 'b2']) {
      expect(check(id).getAttribute('aria-pressed')).toBe('true');
      expect(check(id).classList.contains('px-ckb--done')).toBe(true);
      expect(screen.getByTestId(`block-${id}`).classList.contains('px-cal-block--done')).toBe(true);
    }
    press(check('b2'));
    expect(sent).toEqual([['uncheck', 'a']]);
  });

  it('is only on tasks: not on a timeblock, a suggestion, or a block whose task is gone', () => {
    show([block('lunch', null, TODAY, 12), block('maybe', 'a', TODAY, 16, { status: 'suggested' }), block('gone', 'x', TODAY, 9, { done: null }), block('b1', 'a', TODAY, 10)], [node('a', 'task', false)]);
    render(agenda());
    for (const id of ['lunch', 'maybe', 'gone']) expect(screen.queryByTestId(`block-check-${id}`)).toBeNull();
    expect(check('b1')).toBeTruthy();
  });

  it('waits on a blocked task', () => {
    show([block('b1', 'a', TODAY, 9)], [node('a', 'task', false)], ['a']);
    render(agenda());
    expect(check('b1').disabled).toBe(true);
    expect(check('b1').title).toContain('Blocked');
  });

  it('asks where a capture with no project goes', async () => {
    show([block('b1', 'cap', TODAY, 9)], [node('cap', 'activity', false)]);
    render(agenda());
    press(check('b1'));
    expect(sent).toEqual([]);
    expect(screen.getByTestId('inbox-complete-dialog')).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByTestId('inbox-complete-unfocused')));
    expect(sent).toEqual([['checkOff', 'cap']]);
  });

  it('is on an all-day task too', () => {
    const allDay = block('day', 'a', TODAY, 0, { allDay: true, endsAt: localInstant(TOMORROW, 0, 'UTC') });
    show([allDay], [node('a', 'task', false)]);
    render(agenda());
    press(screen.getByTestId('allday-check-day'));
    expect(sent).toEqual([['checkOff', 'a', { completedInBlockId: 'day' }]]);
    expect(screen.queryByTestId('timeblock-card')).toBeNull();
  });

  it('a done task is not what comes next', () => {
    show([block('b1', 'a', TODAY, 16, { done: true }), block('b2', 'b', TODAY, 18)], [node('a', 'task', true), node('b', 'task', false)]);
    render(agenda());
    expect(screen.getByTestId('rail-now-card').textContent).toContain('Task b');
  });
});
