// @vitest-environment jsdom
/**
 * useSecondClock: only ticks once per second while at least one enabled
 * subscriber is mounted; `useSecondClock(false)` schedules zero timers.
 */
import { createElement } from 'react';

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSecondClock } from '../src/components/useSecondClock';

function Probe({ enabled, onRender }: { enabled: boolean; onRender: (now: number) => void }) {
  const now = useSecondClock(enabled);
  onRender(now);
  return createElement('span', { 'data-testid': 'clock-val' }, String(now));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-08T12:00:00.000Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useSecondClock', () => {
  it('schedules zero timers when disabled', () => {
    const renders = vi.fn();
    render(createElement(Probe, { enabled: false, onRender: renders }));
    expect(renders).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(renders).toHaveBeenCalledTimes(1);
  });

  it('ticks every second when enabled and cleans up when disabled', () => {
    const renders = vi.fn();
    const view = render(createElement(Probe, { enabled: true, onRender: renders }));
    expect(vi.getTimerCount()).toBe(1);
    const before = renders.mock.calls.length;

    act(() => {
      vi.advanceTimersByTime(1050);
    });
    act(() => {
      vi.advanceTimersByTime(1050);
    });
    expect(renders.mock.calls.length).toBeGreaterThanOrEqual(before + 2);

    view.rerender(createElement(Probe, { enabled: false, onRender: renders }));
    expect(vi.getTimerCount()).toBe(0);
    const afterDisable = renders.mock.calls.length;
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(renders.mock.calls.length).toBe(afterDisable);
  });
});
