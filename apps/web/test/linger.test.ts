// @vitest-environment jsdom
/**
 * A done list that empties stays on the page a moment, so the last row reopened
 * still has a list to drain and close in (row-exit.ts).
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LINGER_MS, useLinger, useLingerGroups } from '../src/linger';
import { REOPEN_HOLD_MS, ROW_EXIT_MS } from '../src/row-exit';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useLinger', () => {
  it('outlasts the drain and the close', () => {
    expect(LINGER_MS).toBeGreaterThan(REOPEN_HOLD_MS + ROW_EXIT_MS);
  });

  it('is false until active, then stays true for LINGER_MS after it stops', () => {
    const { result, rerender } = renderHook(({ on }) => useLinger(on), { initialProps: { on: false } });
    expect(result.current).toBe(false);
    rerender({ on: true });
    expect(result.current).toBe(true);
    rerender({ on: false });
    expect(result.current).toBe(true);
    act(() => void vi.advanceTimersByTime(LINGER_MS - 1));
    expect(result.current).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toBe(false);
  });

  it('coming back before the moment is up keeps it', () => {
    const { result, rerender } = renderHook(({ on }) => useLinger(on), { initialProps: { on: true } });
    rerender({ on: false });
    act(() => void vi.advanceTimersByTime(LINGER_MS / 2));
    rerender({ on: true });
    act(() => void vi.advanceTimersByTime(LINGER_MS * 2));
    expect(result.current).toBe(true);
  });
});

describe('useLingerGroups', () => {
  type G = { label: string; items: string[] };
  const g = (label: string, ...items: string[]): G => ({ label, items });
  const use = (groups: G[]) => useLingerGroups(groups, (x) => x.label, (label): G => ({ label, items: [] }));

  it('a group that empties stays in its place, with no items, for LINGER_MS', () => {
    const { result, rerender } = renderHook(({ gs }) => use(gs), { initialProps: { gs: [g('Today', 'a'), g('Yesterday', 'b'), g('Mon', 'c')] } });
    rerender({ gs: [g('Today', 'a'), g('Mon', 'c')] });
    expect(result.current.map((x) => `${x.label}:${x.items.length}`)).toEqual(['Today:1', 'Yesterday:0', 'Mon:1']);
    act(() => void vi.advanceTimersByTime(LINGER_MS));
    expect(result.current.map((x) => x.label)).toEqual(['Today', 'Mon']);
  });

  it('no render goes without it — not even the one in which it empties (its list would unmount)', () => {
    const seen: string[][] = [];
    const { rerender } = renderHook(({ gs }) => {
      const out = use(gs);
      seen.push(out.map((x) => x.label));
      return out;
    }, { initialProps: { gs: [g('Today', 'a')] } });
    rerender({ gs: [] });
    expect(seen.every((labels) => labels.includes('Today'))).toBe(true);
    act(() => void vi.advanceTimersByTime(LINGER_MS));
    expect(seen.at(-1)).toEqual([]);
  });

  it('the last group too', () => {
    const { result, rerender } = renderHook(({ gs }) => use(gs), { initialProps: { gs: [g('Today', 'a')] } });
    rerender({ gs: [] });
    expect(result.current).toEqual([{ label: 'Today', items: [] }]);
    act(() => void vi.advanceTimersByTime(LINGER_MS));
    expect(result.current).toEqual([]);
  });

  it('groups put away by a switch (another scope) go at once, and one that empties after it stays', () => {
    const { result, rerender } = renderHook(({ groups, scope }: { groups: G[]; scope: string }) => useLingerGroups(groups, (x) => x.label, (label): G => ({ label, items: [] }), { scope }), {
      initialProps: { groups: [{ label: 'a', items: [1] }, { label: 'b', items: [2] }] as G[], scope: 'done' },
    });
    rerender({ groups: [{ label: 'a', items: [1] }] as G[], scope: 'none' });
    expect(result.current.map((g) => g.label)).toEqual(['a']);
    rerender({ groups: [], scope: 'none' });
    expect(result.current).toEqual([{ label: 'a', items: [] }]);
    act(() => void vi.advanceTimersByTime(LINGER_MS + 1));
    expect(result.current).toEqual([]);
  });
});
