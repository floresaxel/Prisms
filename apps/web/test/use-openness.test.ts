// @vitest-environment jsdom
/**
 * How open each card is while it opens and closes (Plan › Roadmap › Flow): one
 * rAF loop easing every id toward what was asked for, turning round from where
 * it is, and not moving at all for someone who has asked for less motion.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useOpenness } from '../src/components/useOpenness';
import { OPEN } from '../src/roadmap-open';

import { reduceMotion } from './util/reduced-motion';

const FRAME = 16;
const run = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
/** `open` keeps its identity between renders, as useOpenSet's does. */
const mountSet = (open: ReadonlySet<string>) => renderHook(({ ids }) => useOpenness(ids), { initialProps: { ids: open } });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useOpenness', () => {
  it('has what is already open simply open', () => {
    const { result } = mountSet(new Set(['a']));
    expect([...result.current]).toEqual([['a', 1]]);
  });

  it('eases to 1 over OPEN.MS, and then stops asking for frames', () => {
    const h = mountSet(new Set());
    h.rerender({ ids: new Set(['a']) });
    expect(h.result.current.get('a')).toBeUndefined(); // starts shut
    let last = 0;
    for (let at = FRAME; at < OPEN.MS; at += FRAME) {
      run(FRAME);
      const v = h.result.current.get('a')!;
      expect(v).toBeGreaterThanOrEqual(last);
      expect(v).toBeLessThan(1);
      last = v;
    }
    run(FRAME);
    expect(h.result.current.get('a')).toBe(1);
    const asked = vi.spyOn(globalThis, 'requestAnimationFrame');
    run(200);
    expect(asked).not.toHaveBeenCalled();
  });

  it('forgets what has closed', () => {
    const h = mountSet(new Set(['a']));
    h.rerender({ ids: new Set() });
    expect(h.result.current.get('a')).toBe(1);
    run(OPEN.MS + FRAME);
    expect(h.result.current.has('a')).toBe(false);
  });

  it('turns round from where it is, in the time the distance left takes', () => {
    const h = mountSet(new Set());
    h.rerender({ ids: new Set(['a']) });
    while ((h.result.current.get('a') ?? 0) < 0.4) run(FRAME);
    const turn = h.result.current.get('a')!;
    expect(turn).toBeLessThan(0.75);
    h.rerender({ ids: new Set() });
    expect(h.result.current.get('a')).toBe(turn); // no jump
    run(FRAME);
    const next = h.result.current.get('a')!;
    expect(next).toBeLessThanOrEqual(turn);
    expect(next).toBeGreaterThan(turn - 0.15);
    run(OPEN.MS * turn - 2 * FRAME);
    expect(h.result.current.has('a')).toBe(true);
    run(2 * FRAME);
    expect(h.result.current.has('a')).toBe(false); // 0.4 of the way back takes 0.4 of the time
  });

  it('undone before it has moved, goes nowhere', () => {
    const h = mountSet(new Set());
    h.rerender({ ids: new Set(['a']) });
    h.rerender({ ids: new Set() });
    run(OPEN.MS);
    expect(h.result.current.size).toBe(0);
  });

  it('moves several at once, each on its own clock', () => {
    const h = mountSet(new Set(['a']));
    h.rerender({ ids: new Set(['a', 'b']) });
    run(OPEN.MS / 2);
    h.rerender({ ids: new Set(['b']) });
    run(OPEN.MS / 2 + FRAME);
    expect(h.result.current.get('b')).toBe(1);
    expect(h.result.current.get('a')).toBeLessThan(1);
    expect(h.result.current.get('a')).toBeGreaterThan(0);
    run(OPEN.MS);
    expect([...h.result.current]).toEqual([['b', 1]]);
  });

  it('snaps with reduced motion', () => {
    const restore = reduceMotion();
    const h = mountSet(new Set());
    h.rerender({ ids: new Set(['a']) });
    expect(h.result.current.get('a')).toBe(1);
    h.rerender({ ids: new Set() });
    expect(h.result.current.size).toBe(0);
    restore();
  });

  it('stops when it goes away', () => {
    const h = mountSet(new Set());
    h.rerender({ ids: new Set(['a']) });
    run(FRAME);
    h.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
