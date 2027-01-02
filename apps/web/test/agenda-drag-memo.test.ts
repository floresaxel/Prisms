// @vitest-environment jsdom
/**
 * Carrying a task over the week draws the Agenda once per snap line it crosses. What
 * the drag does not change — the To schedule list, the day rail — is not drawn with it.
 */
import { createElement, memo } from 'react';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { asEpochMillis, buildTreeIndex } from '@prisms/core';
import type { AgendaData } from '@prisms/ui';

const { counts, DATA } = vi.hoisted(() => ({ counts: { list: 0, rail: 0, screen: 0 }, DATA: { current: null as unknown } }));

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const none: never[] = [];
  const logged = new Map();
  const timers = { timers: none, splitWays: 0 };
  const journal = { entries: none, isLoading: false, isSettled: true };
  const settings = { reservedHours: none, reservedHoursSet: true };
  const commands = new Proxy({}, { get: () => vi.fn(async () => undefined) });
  const tree = (await import('@prisms/core')).buildTreeIndex([]);
  return {
    ...actual,
    useRunningTimers: () => timers,
    useAgenda: () => {
      counts.screen += 1;
      return DATA.current;
    },
    useBlockedTasks: () => none,
    useTaskLoggedMinutes: () => logged,
    useMyDayAvailable: () => none,
    useNodeTree: () => tree,
    useCommands: () => commands,
    useIsHydrated: () => true,
    useJournalMonths: () => journal,
    useBlockTags: () => none,
    useTagCatalog: () => none,
    useUserSettings: () => settings,
    useAgendaPlans: () => none,
  };
});
vi.mock('../src/components/TaskDetail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/TaskDetail')>()),
  useOptionalTaskDetail: () => null,
}));
vi.mock('../src/components/DayJournal', () => ({ DayJournalPanel: () => null }));
// the real list and rail, each inside a counter that is memoised just as they are
vi.mock('../src/components/AgendaTaskList', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/AgendaTaskList')>();
  const Real = actual.AgendaTaskList as never;
  return { ...actual, AgendaTaskList: memo((p: object) => { counts.list += 1; return createElement(Real, p); }) };
});
vi.mock('../src/components/AgendaRail', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/AgendaRail')>();
  const Real = actual.AgendaRail as never;
  return { ...actual, AgendaRail: memo((p: object) => { counts.rail += 1; return createElement(Real, p); }) };
});

import { Agenda } from '../src/screens/Agenda';

const NOW = '2026-12-07T12:00:00.000Z';
const now = asEpochMillis(Date.parse(NOW));
const T0 = '2026-12-01T00:00:00.000Z';
const task = (id: string, title: string) => ({
  task: { id, title, description: '', created_at: T0, due_date: null, node_type: 'task', attributes: {}, parent_id: null, sort_order: 'a0', completed_at: null, deleted_at: null },
  schedulable: { id, estimateMinutes: 60, priority: null, dueAt: null, earliestStart: null },
  kind: 'task',
  scheduled: false,
  projectTitle: null,
});

const realRect = Element.prototype.getBoundingClientRect;
beforeEach(() => {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v), removeItem: (k: string) => map.delete(k) });
  const todo = Array.from({ length: 30 }, (_, i) => task(`t${i}`, `Task ${i}`));
  DATA.current = {
    input: { tasks: [], committed: [], windows: [{ id: 'day', startMinute: 480, endMinute: 1200 }], timezone: 'UTC', horizon: { from: now, to: asEpochMillis(now + 7 * 86_400_000) }, mode: 'greedy' },
    tasksById: new Map(),
    blocks: [],
    entries: [],
    todo,
    allTasks: todo,
  } as unknown as AgendaData;
  Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const top = Number.parseFloat(this.style?.top || '0') || 0;
    const height = Number.parseFloat(this.style?.height || '0') || 0;
    return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  };
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Element.prototype.getBoundingClientRect = realRect;
});

describe('a drag over the week', () => {
  it('leaves the To schedule list and the day rail alone from one snap line to the next', async () => {
    expect(buildTreeIndex([]).byId.size).toBe(0);
    render(createElement(Agenda, { ctx: { userId: 'u1', deviceId: 'web-1' } }));
    await act(async () => undefined);
    const row = screen.getByTestId('todo-t3');
    fireEvent.mouseDown(row, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.mouseMove(window, { clientX: 20, clientY: 0 });
    const col = screen.getByTestId('drop-col-1');
    fireEvent.mouseMove(col, { clientY: 300 });
    const at = () => screen.getByTestId('drop-preview-1').getAttribute('data-start-min');

    const before = { ...counts };
    const seen = new Set([at()]);
    for (let i = 1; i <= 5; i++) {
      fireEvent.mouseMove(col, { clientY: 300 + i * 40 });
      seen.add(at());
    }
    expect(seen.size).toBe(6); // the outline really moved, line by line
    expect(counts.screen).toBeGreaterThan(before.screen);
    expect(counts.list).toBe(before.list);
    expect(counts.rail).toBe(before.rail);
  });
});