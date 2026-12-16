import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { rowsEqual, WarmQueryPool, type Row, type WarmPoolDb } from '../src/powersync/warm-query-pool';

interface FakeWatch {
  sql: string;
  params: readonly unknown[];
  closed: boolean;
  emit: (state: { data: Row[]; isLoading: boolean; isFetching: boolean }) => void;
}

function makeFakeDb() {
  const watches: FakeWatch[] = [];
  const db: WarmPoolDb = {
    getAll: async <T,>() => [] as T[],
    customQuery<RowType>(q: { compile(): { sql: string; parameters: readonly unknown[] }; execute(): Promise<RowType[]> }) {
      const { sql, parameters } = q.compile();
      return {
        watch() {
          const listeners = new Set<(s: { data: Row[]; isLoading: boolean; isFetching: boolean }) => void>();
          let state = { data: [] as Row[], isLoading: true, isFetching: false };
          const handle: FakeWatch = {
            sql,
            params: parameters,
            closed: false,
            emit(next) {
              state = next;
              for (const l of listeners) l(next);
            },
          };
          watches.push(handle);
          return {
            get state() {
              return state;
            },
            registerListener(listener: { onStateChange?: (s: { data: Row[]; isLoading: boolean; isFetching: boolean }) => void }) {
              if (listener.onStateChange) listeners.add(listener.onStateChange);
              return () => {
                if (listener.onStateChange) listeners.delete(listener.onStateChange);
              };
            },
            close() {
              handle.closed = true;
              listeners.clear();
            },
          };
        },
      };
    },
  };
  return { db, watches };
}

describe('rowsEqual', () => {
  it('detects structurally identical and differing flat SQLite rows', () => {
    expect(rowsEqual([{ id: '1', name: 'A', n: 2 }], [{ id: '1', name: 'A', n: 2 }])).toBe(true);
    expect(rowsEqual([{ id: '1', name: 'A' }], [{ id: '1', name: 'B' }])).toBe(false);
    expect(rowsEqual([{ id: '1' }], [{ id: '1' }, { id: '2' }])).toBe(false);
    expect(rowsEqual([], [])).toBe(true);
  });
});

describe('WarmQueryPool', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('deduplicates concurrent subscribers and keeps watches warm across unmount/remount', () => {
    const { db, watches } = makeFakeDb();
    const pool = new WarmQueryPool(db, 1000);
    const sql = 'SELECT * FROM habits WHERE deleted_at IS NULL';
    const cb1 = vi.fn();
    const cb2 = vi.fn();

    const unsub1 = pool.subscribe(sql, sql, [], cb1);
    const unsub2 = pool.subscribe(sql, sql, [], cb2);
    expect(watches).toHaveLength(1);

    // Emit initial rows — both subscribers notified once.
    watches[0]!.emit({ data: [{ id: 'h1', title: 'Run' }], isLoading: false, isFetching: false });
    expect(cb1).toHaveBeenCalledTimes(1);
    expect(cb2).toHaveBeenCalledTimes(1);
    const snap1 = pool.getSnapshot(sql, sql, []);
    expect(snap1.isLoading).toBe(false);
    expect(snap1.data).toEqual([{ id: 'h1', title: 'Run' }]);

    // Emitting structurally identical rows triggers zero notifications and preserves array identity.
    watches[0]!.emit({ data: [{ id: 'h1', title: 'Run' }], isLoading: false, isFetching: false });
    expect(cb1).toHaveBeenCalledTimes(1);
    expect(pool.getSnapshot(sql, sql, []).data).toBe(snap1.data);

    // Both unmount (tab switch away): watch stays warm during grace window.
    unsub1();
    unsub2();
    vi.advanceTimersByTime(500);
    expect(watches[0]!.closed).toBe(false);

    // Tab switch back: reuses the SAME warm watch with zero extra queries and live snapshot on frame 1.
    const cb3 = vi.fn();
    const unsub3 = pool.subscribe(sql, sql, [], cb3);
    expect(watches).toHaveLength(1);
    expect(pool.getSnapshot(sql, sql, []).data).toBe(snap1.data);

    // After unmount + full grace window, idle watch closes cleanly.
    unsub3();
    vi.advanceTimersByTime(1000);
    expect(watches[0]!.closed).toBe(true);

    pool.dispose();
  });

  it('reset and dispose immediately close all watches for sign-out safety', () => {
    const { db, watches } = makeFakeDb();
    const pool = new WarmQueryPool(db, 60_000);
    const sql = 'SELECT * FROM tags WHERE deleted_at IS NULL';

    const unsub = pool.subscribe(sql, sql, [], () => {});
    watches[0]!.emit({ data: [{ id: 't1', label: 'Focus' }], isLoading: false, isFetching: false });
    expect(pool.getSnapshot(sql, sql, []).data).toHaveLength(1);

    pool.reset();
    expect(watches[0]!.closed).toBe(true);
    unsub();

    // After reset, the pool is clean and ready for a fresh account.
    const snap = pool.getSnapshot(sql, sql, []);
    expect(snap.isLoading).toBe(true);
    expect(watches).toHaveLength(2);

    pool.dispose();
    expect(watches[1]!.closed).toBe(true);
  });
});
