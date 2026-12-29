/** How long a watch lives, and which rows keep their identity while it does. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearAllWarmQueryPools, keepRows, rowEqual, WarmQueryPool, type Row } from '../src/powersync/warm-query-pool';

import { poolDb } from './pool-db';
import { seeded } from './powersync-tables';

const SQL = 'SELECT * FROM habits WHERE deleted_at IS NULL';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('keepRows', () => {
  const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id, title: id }));

  it('gives the rows it had back when nothing changed', () => {
    const prev = rows('a', 'b', 'c');
    expect(keepRows(prev, rows('a', 'b', 'c'))).toBe(prev);
  });

  it.each([
    ['one added in the middle', rows('a', 'x', 'b', 'c')],
    ['one taken out of the middle', rows('a', 'c')],
    ['another order', rows('c', 'a', 'b')],
    ['none left', []],
  ])('%s: the new list, with every row that was there the object it was', (_what, next) => {
    const prev = rows('a', 'b', 'c');
    const out = keepRows(prev, next);
    expect(out).toEqual(next);
    expect(out).not.toBe(prev);
    for (const r of out) if (r['id'] !== 'x') expect(prev).toContain(r);
  });

  it('an edited row is new, its neighbours are not', () => {
    const prev = rows('a', 'b', 'c');
    const out = keepRows(prev, [{ id: 'a', title: 'a' }, { id: 'b', title: 'edited' }, { id: 'c', title: 'c' }]);
    expect(out.map((r, i) => r === prev[i])).toEqual([true, false, true]);
  });

  it('rows without an id (a count) are compared where they stand', () => {
    const prev = [{ n: 2 }];
    expect(keepRows(prev, [{ n: 2 }])).toBe(prev);
    expect(keepRows(prev, [{ n: 3 }])).toEqual([{ n: 3 }]);
  });

  it('never changes what was read, whatever came before', () => {
    const { rnd, pick } = seeded(2);
    let prev: Row[] = [];
    for (let i = 0; i < 3000; i += 1) {
      const next = prev.map((r) => (rnd() < 0.1 ? { ...r, title: pick(['x', 'y', null]) } : { ...r })).filter(() => rnd() > 0.05);
      if (rnd() < 0.4) next.splice(Math.floor(rnd() * (next.length + 1)), 0, { id: `n${i}`, title: 'new', ...(rnd() < 0.2 ? { extra: 1 } : {}) });
      const out = keepRows(prev, next);
      expect(out).toEqual(next);
      if (out === prev) expect(next).toEqual(prev);
      prev = out;
    }
  });

  it('rowEqual tells an absent column from an empty one', () => {
    expect(rowEqual({ id: 'a', x: null }, { id: 'a' })).toBe(false);
    expect(rowEqual({ id: 'a' }, { id: 'a', x: null })).toBe(false);
    expect(rowEqual({ id: 'a', x: null }, { x: null, id: 'a' })).toBe(true);
  });
});

describe('a pool through its life', () => {
  it('is not closed by the practice unmount of StrictMode, and is by a real one', () => {
    const { db, watches } = poolDb();
    const pool = new WarmQueryPool(db);
    pool.subscribe(SQL, SQL, [], () => undefined);
    pool.keep();
    pool.release();
    pool.keep();
    vi.advanceTimersByTime(10);
    expect(watches[0]!.closed).toBe(false);
    pool.release();
    vi.advanceTimersByTime(10);
    expect(watches[0]!.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a watch opened by a render that never committed goes like any idle one', () => {
    const { db, watches } = poolDb();
    const pool = new WarmQueryPool(db, 1000);
    pool.getSnapshot(SQL, SQL, []);
    vi.advanceTimersByTime(999);
    expect(watches[0]!.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(watches[0]!.closed).toBe(true);
    // one that was subscribed to in time stays
    pool.getSnapshot(SQL, SQL, []);
    pool.subscribe(SQL, SQL, [], () => undefined);
    vi.advanceTimersByTime(5000);
    expect(watches[1]!.closed).toBe(false);
    pool.dispose();
  });

  it('starts a read still on screen over after a reset, with none of the old rows', () => {
    let rows: Row[] = [{ id: 'h1', title: 'the last account' }];
    const fake = poolDb(() => rows);
    const pool = new WarmQueryPool(fake.db, 1000);
    const changed = vi.fn();
    const leave = pool.subscribe(SQL, SQL, [], changed);
    fake.read();
    expect(pool.getSnapshot(SQL, SQL, []).data).toHaveLength(1);

    changed.mockClear();
    clearAllWarmQueryPools();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(pool.getSnapshot(SQL, SQL, [])).toMatchObject({ data: [], isLoading: true });
    expect(fake.watches.map((w) => w.closed)).toEqual([true, false]);

    rows = [{ id: 'h2', title: 'this account' }];
    fake.read();
    expect(pool.getSnapshot(SQL, SQL, []).data).toEqual(rows);
    // and it closes like any other when it is left
    leave();
    vi.advanceTimersByTime(1000);
    expect(fake.open()).toEqual([]);
    pool.dispose();
  });

  it('only the rows that changed are new, and a read that changed nothing is not told', () => {
    let rows: Row[] = [{ id: 'a', title: 'a' }, { id: 'b', title: 'b' }];
    const fake = poolDb(() => rows);
    const pool = new WarmQueryPool(fake.db);
    const changed = vi.fn();
    pool.subscribe(SQL, SQL, [], changed);
    fake.read();
    const before = pool.getSnapshot(SQL, SQL, []).data;
    fake.read();
    expect(changed).toHaveBeenCalledTimes(1);
    rows = [{ id: 'a', title: 'a' }, { id: 'b', title: 'renamed' }];
    fake.read();
    const after = pool.getSnapshot(SQL, SQL, []).data;
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toEqual({ id: 'b', title: 'renamed' });
    pool.dispose();
  });
});