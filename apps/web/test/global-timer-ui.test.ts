// @vitest-environment jsdom
/**
 * The top-bar timer bubble under split focus: it leads with the LONGEST-running
 * task (its title and its time), counts the others, and hands the lead on to the
 * next longest when that one stops. `useRunningTimers` is mocked (it returns the
 * timers earliest clock-in first, as the real hook does).
 */
import { createElement } from 'react';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const timer = (id: string, title: string, elapsedMs: number) => ({
  entry: { id: `entry-${id}`, task_id: id },
  task: { id, title },
  elapsedMs,
});

const state = { timers: [] as ReturnType<typeof timer>[] };

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  return { ...actual, useRunningTimers: () => ({ timers: state.timers, splitWays: state.timers.length }) };
});
vi.mock('../src/components/Timers', () => ({ useTimers: () => ({ clockOut: vi.fn(), activeBreak: null, resumeFromBreak: vi.fn() }) }));
vi.mock('../src/components/TaskDetail', () => ({ useTaskDetail: () => ({ open: vi.fn() }) }));

const { GlobalTimer } = await import('../src/components/GlobalTimer');
const { formatElapsed } = await import('../src/format');

const H = 3_600_000;
const pill = () => screen.getByTestId('running-timer');

afterEach(cleanup);

describe('top-bar timer bubble with several tasks clocked in', () => {
  it('shows the title and time of the longest-running task, and counts the rest', () => {
    state.timers = [timer('old', 'Write report', 3 * H), timer('mid', 'Review PR', H), timer('new', 'Reply to mail', 60_000)];
    render(createElement(GlobalTimer));
    expect(pill().textContent).toContain('Write report');
    expect(pill().textContent).not.toContain('Reply to mail');
    expect(screen.getByTestId('timer-elapsed').textContent).toBe(formatElapsed(3 * H));
    expect(screen.getByTestId('timer-more').textContent).toBe('+2');
  });

  it('hands the lead to the next longest once that one is clocked out', () => {
    state.timers = [timer('old', 'Write report', 3 * H), timer('mid', 'Review PR', H), timer('new', 'Reply to mail', 60_000)];
    const view = render(createElement(GlobalTimer));
    state.timers = state.timers.slice(1);
    view.rerender(createElement(GlobalTimer));
    expect(pill().textContent).toContain('Review PR');
    expect(screen.getByTestId('timer-elapsed').textContent).toBe(formatElapsed(H));
    expect(screen.getByTestId('timer-more').textContent).toBe('+1');
  });
});
