/**
 * The hooks over a live provider with the warm query pool (web and phone both run it): one
 * watch a read, one answer a question, and no render for something a component does not read.
 */
import { createElement, StrictMode, type ReactNode } from 'react';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Instant } from '@prisms/core';

import { act, cleanup, render, renderHook } from './page';
import { poolDb } from './pool-db';
import { seeded } from './powersync-tables';

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({ db: null as object | null }));
vi.mock('@powersync/react', () => ({
  // with a pool, nothing opens a watch of its own
  useQuery: (sql: string) => {
    throw new Error(`a watch outside the pool: ${sql}`);
  },
  useStatus: () => ({ hasSynced: true, connected: true, lastSyncedAt: null }),
  usePowerSync: () => h.db,
}));

import {
  __resetReadCacheForTests,
  clearReadCaches,
  PrismsDataLater,
  PrismsDataProvider,
  useAgenda,
  useCommands,
  useFullNodeTree,
  useHabits,
  useHabitsHydrated,
  useIsHydrated,
  useNodeTree,
  usePrismsData,
  useSharedReady,
  useSyncQueue,
  useTagCatalog,
  useTaskSteps,
  useTaskStepsByTask,
  useUserSettings,
  useWorklist,
} from '../src/index';
import { timeGoalsOf } from '../src/hooks';
import { usePendingSessionReviews } from '../src/model/session-reviews';
import { useProjectsPortfolio } from '../src/model/use-projects-portfolio';
import { useTodayDate } from '../src/model/use-today-date';

const NOW = Date.parse('2026-12-26T12:00:00Z') as Instant;
const stamps = { user_id: 'u', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', deleted_at: null };
const node = (id: string, type: string, parent: string | null, extra: Row = {}): Row => ({ ...stamps, id, node_type: type, parent_id: parent, title: id, sort_order: 'a0', attributes: '{}', completed_at: null, estimate_minutes: 30, habit_id: null, ...extra });

let tables: Record<string, Row[]>;
let fake: ReturnType<typeof poolDb>;
const tableOf = (sql: string) => /\bFROM\s+(\w+)/i.exec(sql)![1]!;

beforeEach(() => {
  tables = {
    nodes: [node('v', 'vision', null), node('r', 'roadmap', 'v'), node('p', 'project', 'r'), node('t1', 'task', 'p'), node('t2', 'task', 'p')],
    user_settings: [{ id: 'u', day_reset_hour: 4, timezone: 'UTC' }],
    tags: [{ ...stamps, id: 'g1', label: 'Focus', habit_id: null }],
  };
  fake = poolDb((sql, params) => {
    const rows = tables[tableOf(sql)] ?? [];
    if (/count\(\*\)/.test(sql)) return [{ n: rows.length }];
    return /task_id = \?/.test(sql) ? rows.filter((r) => r['task_id'] === params[0]) : rows;
  });
  h.db = fake.db;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetReadCacheForTests();
});

const Provider = ({ children }: { children: ReactNode }) => createElement(PrismsDataProvider, { db: fake.db, children });
const effect = (n: number, table: string, id: string, op: string, fields: Row): Row => ({ command_id: `c${n}`, hlc: `h${n}`, table_name: table, row_id: id, op, fields: JSON.stringify(fields), seq: 0 });

describe('the provider over the pool', () => {
  it('opens each of its reads once, StrictMode and all, and keeps them open', () => {
    vi.useFakeTimers();
    const screen = render(createElement(StrictMode, null, createElement(Provider, null, createElement('i'))));
    act(() => vi.advanceTimersByTime(100));
    const sqls = fake.open().map((w) => w.sql);
    expect(sqls).toHaveLength(11);
    expect(new Set(sqls).size).toBe(11);
    expect(fake.watches).toHaveLength(11); // none was opened and thrown away either
    screen.unmount();
    vi.advanceTimersByTime(100);
    expect(fake.open()).toEqual([]);
  });

  it('is ready when every read has answered, and hydrated then', () => {
    const { result } = renderHook(() => [useSharedReady(), useIsHydrated()], { wrapper: Provider });
    expect(result.current).toEqual([false, false]);
    act(() => fake.read('nodes'));
    expect(result.current).toEqual([false, false]);
    act(() => fake.read());
    expect(result.current).toEqual([true, true]);
  });

  it('after sign-out the reads on screen start over, and hold nothing of the last account', () => {
    const { result } = renderHook(() => ({ titles: [...useNodeTree().byId.keys()], tags: useTagCatalog().map((t) => t.label), hydrated: useIsHydrated(), habits: useHabitsHydrated() }), { wrapper: Provider });
    act(() => fake.read());
    expect(result.current).toMatchObject({ tags: ['Focus'], hydrated: true });
    tables = {};
    act(() => clearReadCaches());
    expect(result.current).toEqual({ titles: [], tags: [], hydrated: false, habits: false });
    act(() => fake.read());
    expect(result.current.titles).toEqual([]);
  });
});

describe('who renders for what', () => {
  function counted<T>(use: () => T) {
    const seen: T[] = [];
    return { seen, Part: () => (seen.push(use()), null) };
  }

  it('a write to one table renders the components that read it, and no list', () => {
    tables['overlay_effects'] = [effect(1, 'nodes', 't1', 'update', { title: 'pending' })];
    const tree = counted(useNodeTree);
    const work = counted(() => useWorklist(NOW));
    const tags = counted(useTagCatalog);
    render(createElement(Provider, null, createElement(tree.Part), createElement(work.Part), createElement(tags.Part)));
    act(() => fake.read());
    expect(tree.seen.at(-1)!.byId.get('t1')?.title).toBe('pending');

    const before = [tree.seen.length, work.seen.length, tags.seen.length];
    tables['overlay_effects'] = [...tables['overlay_effects']!, effect(2, 'tags', 'g1', 'update', { label: 'Deep focus' })];
    act(() => fake.read('overlay_effects'));
    expect(tags.seen.at(-1)!.map((t) => t.label)).toEqual(['Deep focus']);
    expect([tree.seen.length, work.seen.length, tags.seen.length]).toEqual([before[0], before[1], before[2]! + 1]);

    // typing in a note: neither of them
    tables['journal_entries'] = [{ ...stamps, id: 'j', entry_date: '2026-12-26', month_key: '2026-12', content: 'hello' }];
    act(() => fake.read('journal_entries'));
    expect([tree.seen.length, tags.seen.length]).toEqual([before[0], before[2]! + 1]);
  });

  it('a read that brought nothing new renders nothing at all', () => {
    const all = counted(usePrismsData);
    render(createElement(Provider, null, createElement(all.Part)));
    act(() => fake.read());
    const before = all.seen.length;
    act(() => fake.read());
    expect(all.seen).toHaveLength(before);
  });

  it('a covered part gets every slice from the same moment', () => {
    const seen: string[] = [];
    const Part = () => {
      const all = usePrismsData();
      const title = useNodeTree().byId.get('t1')?.title ?? '-';
      seen.push(`${title}|${all.tree.byId.get('t1')?.title ?? '-'}|${all.tree === useNodeTree()}`);
      return null;
    };
    render(createElement(Provider, null, createElement(PrismsDataLater, { on: true, children: createElement(Part) })));
    act(() => fake.read());
    tables['nodes'] = tables['nodes']!.map((r) => (r['id'] === 't1' ? { ...r, title: 'renamed' } : r));
    act(() => fake.read('nodes'));
    expect(seen.at(-1)).toBe('renamed|renamed|true');
    expect(seen.every((s) => s.endsWith('|true'))).toBe(true);
  });
});

describe('one answer however many ask', () => {
  it('two components get the very same worklist, agenda, steps and settings', () => {
    tables['time_entries'] = [{ ...stamps, id: 'e1', task_id: 't1', started_at: '2026-12-26T09:00:00Z', ended_at: '2026-12-26T10:00:00Z' }];
    tables['task_steps'] = [{ ...stamps, id: 's1', task_id: 't1', title: 'one', sort_order: 'a0', done: 0 }];
    const got: Record<string, unknown[]> = {};
    const Asks = () => {
      for (const [k, v] of Object.entries({ work: useWorklist(NOW), agenda: useAgenda(NOW), steps: useTaskStepsByTask(), settings: useUserSettings(), habits: useHabits(NOW) })) (got[k] ??= []).push(v);
      return null;
    };
    render(createElement(Provider, null, createElement(Asks), createElement(Asks)));
    act(() => fake.read());
    for (const [k, answers] of Object.entries(got)) expect(answers.at(-1), k).toBe(answers.at(-2));
    expect(got['work']!.at(-1)).toHaveLength(2);
    // and nothing of it is kept past the account
    const last = got['work']!.at(-1);
    act(() => clearReadCaches());
    act(() => fake.read());
    expect(got['work']!.at(-1)).toEqual(last);
    expect(got['work']!.at(-1)).not.toBe(last);
  });

  it('the full tree is built once for all who show the archive, and is the live one without an archive', () => {
    const { result } = renderHook(() => [useFullNodeTree(), useFullNodeTree(), useNodeTree()] as const, { wrapper: Provider });
    act(() => fake.read());
    expect(result.current[0]).toBe(result.current[2]);
    tables['nodes'] = [...tables['nodes']!, node('gone', 'roadmap', 'v', { attributes: '{"archived_at":"2026-12-01T00:00:00Z"}' })];
    act(() => fake.read('nodes'));
    expect(result.current[0]).toBe(result.current[1]);
    expect(result.current[0].byId.has('gone')).toBe(true);
    expect(result.current[2].byId.has('gone')).toBe(false);
  });

  it('every writer shares one command set, so its clock never repeats or goes back', async () => {
    const written: string[] = [];
    h.db = {
      ...fake.db,
      getAll: async () => [],
      execute: async () => undefined,
      writeTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({ execute: async (sql: string, p: unknown[]) => void (sql.includes('INTO client_commands') && written.push(String(p[2]))), getAll: async () => [] }),
    };
    const ctx = { userId: 'u', deviceId: 'd' };
    const { result } = renderHook(() => [useCommands(ctx), useCommands(ctx), useCommands({ ...ctx })] as const);
    const [a, b, other] = result.current;
    expect(a).toBe(b);
    expect(other).not.toBe(a);
    const id = '00000000-0000-7000-8000-000000000001';
    for (let i = 0; i < 20; i += 1) await (i % 2 ? a : b).rename(id, `n${i}`);
    expect(written).toEqual([...new Set(written)].sort());
    expect(written).toHaveLength(20);
  });

  it('the pending count is one watch, whoever shows it', () => {
    tables['client_commands'] = [{ id: 'c1' }, { id: 'c2' }];
    const { result } = renderHook(() => [useSyncQueue(), useSyncQueue()], { wrapper: Provider });
    act(() => fake.read());
    expect(result.current).toEqual([{ pending: 2, busy: true }, { pending: 2, busy: true }]);
    expect(fake.open().filter((w) => /client_commands/.test(w.sql))).toHaveLength(1);
  });

  it('opening many tasks forgets the oldest of their steps, never a whole list', () => {
    vi.useFakeTimers();
    tables['task_steps'] = Array.from({ length: 130 }, (_, i) => ({ ...stamps, id: `s${i}`, task_id: `t${i}`, title: `step ${i}`, sort_order: 'a0', done: 0 }));
    const { result, rerender } = renderHook(({ id, tags }: { id: string; tags: boolean }) => [useTaskSteps(id).map((s) => s.title), createElement('i', { hidden: tags })] as const, { wrapper: Provider, initialProps: { id: 't0', tags: false } });
    const tags = renderHook(useTagCatalog, { wrapper: Provider });
    act(() => fake.read());
    tags.unmount();
    for (let i = 0; i < 130; i += 1) {
      rerender({ id: `t${i}`, tags: false });
      act(() => fake.read('task_steps'));
      expect(result.current[0]).toEqual([`step ${i}`]);
    }
    act(() => vi.advanceTimersByTime(61_000)); // every idle watch has closed by now
    rerender({ id: 't129', tags: false });
    expect(result.current[0]).toEqual(['step 129']);
    rerender({ id: 't0', tags: false });
    expect(result.current[0]).toEqual([]); // the oldest: read again
    // the tag list is a list, not one of many: there at once
    expect(renderHook(useTagCatalog, { wrapper: Provider }).result.current.map((t) => t.label)).toEqual(['Focus']);
  });
});

describe('time goals', () => {
  it('say of each habit what the full habit views say', () => {
    const { rnd, pick } = seeded(9);
    let met = 0;
    for (let round = 0; round < 25; round += 1) {
      cleanup();
      __resetReadCacheForTests();
      const nodes = [node('v', 'vision', null), node('r', 'roadmap', 'v'), node('p', 'project', 'r'), node('q', 'project', 'r')];
      for (let i = 0; i < 12; i += 1) nodes.push(node(`t${i}`, 'task', pick(['p', 'q']), { habit_id: pick([null, 'h0', 'h1', 'h2', 'h3']) }));
      tables['nodes'] = nodes;
      tables['habits'] = Array.from({ length: 5 }, (_, i) => {
        const quota = rnd() < 0.4;
        return { ...stamps, id: `h${i}`, vision_id: 'v', title: pick(['B', 'A', 'C', 'A']), rrule: 'FREQ=DAILY', streak_mode: pick(['daily', 'weekly', 'monthly', 'perfect_planned']), daily_target_minutes: pick([null, 0, 30, 90]), quota_node_id: quota ? pick(['p', 'q', 'v']) : null, quota_minutes: quota ? pick([0, 60, 300]) : null, level_thresholds_hours: '[]' };
      });
      tables['habit_completions'] = Array.from({ length: 8 }, (_, i) => ({ ...stamps, id: `c${i}`, habit_id: `h${Math.floor(rnd() * 5)}`, occurrence_date: pick(['2026-12-26', '2026-12-25', '2026-12-21', '2026-12-01']), completed_at: '2026-12-26T00:00:00Z' }));
      tables['time_entries'] = Array.from({ length: 14 }, (_, i) => {
        const start = NOW - Math.floor(rnd() * (rnd() < 0.6 ? 7 : 200)) * 3_600_000 - 1_800_000;
        return { ...stamps, id: `e${i}`, task_id: `t${Math.floor(rnd() * 12)}`, started_at: new Date(start).toISOString(), ended_at: i === 0 && rnd() < 0.5 ? null : new Date(start + pick([600_000, 1_800_000, 3_600_000])).toISOString(), focus_factor: pick([null, 1, 1.25]) };
      });
      const { result } = renderHook(() => ({ views: useHabits(NOW), data: usePrismsData() }), { wrapper: Provider });
      act(() => fake.read());
      const { views, data } = result.current;
      const goals = timeGoalsOf(data.factContext, tables['habits']!, tables['habit_completions']!, data.mappedTimeEntries, NOW);
      const wanted = views.filter((v) => v.quota !== null || (v.dailyTargetMinutes ?? 0) > 0);
      expect(views.filter((v) => !wanted.includes(v)).every((v) => !v.timeGoalMet)).toBe(true);
      expect(goals.map((g) => ({ ...g, habit: g.habit.id }))).toEqual(wanted.map((v) => ({ habit: v.habit.id, quota: v.quota !== null, met: v.timeGoalMet, checkedThisPeriod: v.checkedThisPeriod, doneToday: v.doneToday })));
      met += goals.filter((g) => g.met).length;
    }
    expect(met).toBeGreaterThan(10);
  }, 30_000);
});

describe('idle time', () => {
  const HOUR = 3_600_000;
  function watching<T>(use: () => T) {
    const seen: T[] = [];
    renderHook(() => void seen.push(use()), { wrapper: Provider });
    act(() => fake.read());
    const from = seen.length;
    return { since: () => seen.length - from, last: () => seen.at(-1) };
  }
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  it('the day renders once when it turns, and not in the hours before', () => {
    const day = watching(useTodayDate);
    expect(day.last()).toBe('2026-12-26');
    act(() => vi.advanceTimersByTime(15 * HOUR)); // 03:00, an hour before the reset
    expect(day.since()).toBe(0);
    act(() => vi.advanceTimersByTime(HOUR + 60_000));
    expect(day.since()).toBe(1);
    expect(day.last()).toBe('2026-12-27');
  });

  it('a changed reset hour is judged at the time it is now, not at the last turn', () => {
    const day = watching(useTodayDate);
    act(() => vi.advanceTimersByTime(13 * HOUR)); // 01:00 the next day; the reset is at 04:00
    expect(day.last()).toBe('2026-12-26');
    tables['user_settings'] = [{ id: 'u', day_reset_hour: 0, timezone: 'UTC' }];
    act(() => fake.read('user_settings'));
    expect(day.last()).toBe('2026-12-27');
  });

  it('sessions waiting for a review render nothing until the oldest is two weeks old', () => {
    const ended = (daysAgo: number, hours = 0) => new Date(NOW - daysAgo * 24 * HOUR + hours * HOUR).toISOString();
    tables['time_entries'] = [
      { ...stamps, id: 'old', task_id: 't1', started_at: ended(14, 1), ended_at: ended(14, 2), focus_factor: null },
      { ...stamps, id: 'new', task_id: 't1', started_at: ended(1, 1), ended_at: ended(1, 2), focus_factor: null },
      { ...stamps, id: 'done', task_id: 't2', started_at: ended(14, 1), ended_at: ended(14, 1.5), focus_factor: 1 },
    ];
    const pending = watching(() => usePendingSessionReviews().map((s) => s.entry.id));
    expect(pending.last()).toEqual(['new', 'old']);
    act(() => vi.advanceTimersByTime(2 * HOUR - 60_000));
    expect(pending.since()).toBe(0);
    act(() => vi.advanceTimersByTime(2 * 60_000));
    expect(pending.last()).toEqual(['new']);
    expect(pending.since()).toBe(1);
  });

  it('a portfolio nobody looks at is not worked out, and is there the moment it is asked for', () => {
    const { result, rerender } = renderHook(({ on }: { on: boolean }) => useProjectsPortfolio(useNodeTree(), on), { wrapper: Provider, initialProps: { on: false } });
    act(() => fake.read());
    const shut = result.current;
    expect(shut.projects).toEqual([]);
    expect(shut.byId.get('p')).toBeUndefined();
    act(() => vi.advanceTimersByTime(HOUR));
    expect(result.current).toBe(shut);
    rerender({ on: true });
    expect(result.current.byId.get('p')?.node.id).toBe('p');
    const plain = renderHook(() => useProjectsPortfolio(useNodeTree()), { wrapper: Provider });
    act(() => fake.read());
    expect(result.current.totals).toEqual(plain.result.current.totals);
  });
});