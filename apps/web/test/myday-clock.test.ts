// @vitest-environment jsdom
/**
 * My Day with a timer running: the second clock moves the timer's own readout and
 * nothing else — the lists are not worked out again, no row is drawn again.
 */
import { createElement } from 'react';

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildFactContext, isoToEpochMillis, SYNC_ROW_DEFAULTS, type FactContext, type Node, type NodeType } from '@prisms/core';

const T0 = '2026-12-01T12:00:00.000Z';
const { built, titles, state } = vi.hoisted(() => ({
  built: { n: 0 },
  titles: { n: 0 },
  state: { facts: null as unknown, available: [] as unknown[], timers: { timers: [] as unknown[], splitWays: 0 } },
}));

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const none: never[] = [];
  const steps = new Map();
  const commands = new Proxy({}, { get: () => vi.fn(async () => undefined) });
  const agenda = { blocks: none, entries: none, todo: none, allTasks: none, input: { windows: none, timezone: 'UTC' } };
  return {
    ...actual,
    useFactContext: () => state.facts,
    useNodeTree: () => (state.facts as FactContext).tree,
    useCommands: () => commands,
    useIsHydrated: () => true,
    useRunningTimers: () => state.timers,
    useTaskProgress: () => null,
    useMyDayAvailable: () => state.available,
    useBlockedTasks: () => none,
    useDoneToday: () => none,
    useDayTimeLeft: () => 240,
    useTimeBlocksForDay: () => none,
    useAgenda: () => agenda,
    useHabits: () => none,
    useTaskStepsByTask: () => steps,
    useActivityInbox: () => none,
    usePromoteTargets: () => none,
  };
});
vi.mock('../src/myday-lists', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/myday-lists')>();
  return {
    ...actual,
    buildMyDayLists: (...a: Parameters<typeof actual.buildMyDayLists>) => {
      built.n += 1;
      return actual.buildMyDayLists(...a);
    },
  };
});
vi.mock('../src/components/Timers', () => {
  const api = { requestClockIn: vi.fn(), clockOut: vi.fn(async () => undefined), activeBreak: null, resumeFromBreak: vi.fn(), endBreak: vi.fn() };
  return { useTimers: () => api };
});
vi.mock('../src/components/TaskDetail', () => {
  const detail = { open: vi.fn(), rowProps: () => ({}) };
  return {
    EditableTitle: ({ node }: { node: Node }) => {
      titles.n += 1;
      return createElement('span', null, node.title);
    },
    useTaskDetail: () => detail,
  };
});
vi.mock('../src/recent-projects', () => {
  const last = new Map();
  return { useLastClockInByTask: () => last };
});
vi.mock('../src/project-pick-groups', async (importOriginal) => {
  const none: never[] = [];
  return { ...(await importOriginal<typeof import('../src/project-pick-groups')>()), useProjectPickGroups: () => none };
});
vi.mock('../src/use-measured-width', () => ({ useMeasuredWidth: () => [{ current: null }, 1200] }));

const { MyDay } = await import('../src/screens/MyDay');

let seq = 0;
const node = (type: NodeType, title: string, parent: Node | null): Node =>
  ({ id: `00000000-0000-4000-8000-${(++seq).toString().padStart(12, '0')}`, user_id: 'u', created_at: T0, updated_at: T0, deleted_at: null, ...SYNC_ROW_DEFAULTS, parent_id: parent?.id ?? null, node_type: type, title, description: '', sort_order: `a${seq}`, start_date: null, due_date: null, estimate_minutes: 30, completed_at: null, completion_disposition: null, completed_in_block_id: null, ref_number: null, template_id: null, template_number: null, habit_id: null, attributes: {} }) as Node;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T12:00:10.000Z'));
  const v = node('vision', 'Vision', null);
  const r = node('roadmap', 'Roadmap', v);
  const p = node('project', 'Project', r);
  const tasks = Array.from({ length: 6 }, (_, i) => node('task', `Task ${i}`, p));
  state.facts = buildFactContext({ nodes: [v, r, p, ...tasks] });
  state.available = tasks.map((task) => ({ task, projectId: p.id, projectTitle: p.title, priority: null, status: 'available', scheduled: false, committedBlockId: null, openEntryId: null, progress: { estimateMinutes: 30, consumedMinutes: 0, ratio: 0, percent: 0 } }));
  state.timers = { timers: [{ entry: { id: 'e1', task_id: tasks[0]!.id, started_at: T0 }, task: tasks[0], elapsedMs: 0 }], splitWays: 1 };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const mount = () => render(createElement(MyDay, { ctx: { userId: 'u', deviceId: 'd' } }));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe('My Day, second by second', () => {
  it('moves the running clock and works nothing else out again', async () => {
    mount();
    await wait(0);
    const clock = () => screen.getByTestId('run-card-e1').querySelector('.px-run-clock')!.textContent!;
    const before = { built: built.n, titles: titles.n };
    const started = Date.now() - isoToEpochMillis(T0);
    expect(clock()).toMatch(/^0:00:10$|^00:10$|^0:10$/);
    await wait(5010); // (it ticks a hair past the second)
    expect(clock().endsWith(':15')).toBe(true);
    expect(started).toBe(10_000);
    expect(built.n).toBe(before.built);
    expect(titles.n).toBe(before.titles);
  });

  it('ticks once a minute, not once a second, with nothing running', async () => {
    state.timers = { timers: [], splitWays: 0 };
    mount();
    await wait(0);
    const { n } = built;
    const ticks = vi.spyOn(globalThis, 'setTimeout');
    await wait(5000);
    expect(ticks).not.toHaveBeenCalled(); // the second clock re-arms itself each tick: it is not there
    expect(built.n).toBe(n);
  });
});