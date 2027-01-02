// @vitest-environment jsdom
/**
 * The session review after clocking out of two timers: a second press of
 * Review later while the first one's clock-out is still being written must not
 * skip the next review (it used to drop it unanswered and leave its timer running).
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installMemoryStorage } from './util/memory-storage';

const timers = [
  { entry: { id: 'e1', task_id: 't1', started_at: '2026-12-20T08:00:00.000Z' }, task: { id: 't1', title: 'Answer email' } },
  { entry: { id: 'e2', task_id: 't2', started_at: '2026-12-20T08:05:00.000Z' }, task: { id: 't2', title: 'Write the report' } },
];
/** Each clock-out waits until the test lets it finish. */
const pending: (() => void)[] = [];
const clockOut = vi.fn(() => new Promise<void>((resolve) => pending.push(resolve)));
const review = vi.fn(async () => undefined);
const settings = { focusFactorEnabled: true };

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const { buildTreeIndex } = await import('@prisms/core');
  const tree = buildTreeIndex([]);
  return {
    ...actual,
    useCommands: () => ({ clockOut, review, clockIn: vi.fn(async () => undefined), logBreak: vi.fn(async () => undefined) }),
    useNodeTree: () => tree,
    useUserSettings: () => settings,
    useRunningTimers: () => ({ timers, splitWays: timers.length }),
    // the dialog as plain markup: its own motion is not this test's business
    Modal: ({ open, title, actions, children }: { open: boolean; title: string; actions?: ReactNode; children: ReactNode }) =>
      open ? createElement('div', { role: 'dialog', 'aria-label': title }, children, actions) : null,
  };
});

import { TimersProvider, useTimers } from '../src/components/Timers';

function ClockOutBoth() {
  const { clockOut: out } = useTimers();
  return createElement('button', { 'data-testid': 'out', onClick: () => void out(timers as never) }, 'Clock out');
}

afterEach(() => {
  cleanup();
  clockOut.mockClear();
  review.mockClear();
  pending.length = 0;
  settings.focusFactorEnabled = true;
});

describe('Review later, pressed twice while the first clock-out is written', () => {
  it('finishes the first review once and leaves the second on screen', async () => {
    render(createElement(TimersProvider, { ctx: { userId: 'u1', deviceId: 'd1' } }, createElement(ClockOutBoth)));
    await act(async () => fireEvent.click(screen.getByTestId('out')));
    expect(screen.getByRole('dialog').textContent).toContain('Answer email');

    // the double click: the second lands while the first clock-out is still pending
    await act(async () => {
      fireEvent.click(screen.getByTestId('review-later'));
      fireEvent.click(screen.getByTestId('review-later'));
    });
    expect(clockOut).toHaveBeenCalledTimes(1);
    expect(clockOut).toHaveBeenLastCalledWith('e1', expect.any(String));

    await act(async () => pending.shift()!());
    // the second review is still asked for, its timer not stopped behind the user's back
    expect(screen.getByRole('dialog').textContent).toContain('Write the report');
    expect(clockOut).toHaveBeenCalledTimes(1);

    // answering it stops that timer and closes the review
    await act(async () => fireEvent.click(screen.getByTestId('review-later')));
    expect(clockOut).toHaveBeenLastCalledWith('e2', expect.any(String));
    await act(async () => pending.shift()!());
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the focus factor in the review', () => {
  const save = async () => {
    await act(async () => fireEvent.click(screen.getByTestId('review-save')));
    await act(async () => pending.shift()!());
  };

  it('is asked for while it is on', async () => {
    render(createElement(TimersProvider, { ctx: { userId: 'u1', deviceId: 'd1' } }, createElement(ClockOutBoth)));
    await act(async () => fireEvent.click(screen.getByTestId('out')));
    expect(screen.getByTestId('review-focus-label').textContent).toContain('×1.0');
  });

  it('is not there while it is off: the rest of the review is, and the session is saved in full', async () => {
    settings.focusFactorEnabled = false;
    render(createElement(TimersProvider, { ctx: { userId: 'u1', deviceId: 'd1' } }, createElement(ClockOutBoth)));
    await act(async () => fireEvent.click(screen.getByTestId('out')));
    expect(screen.queryByTestId('review-focus-label')).toBeNull();
    expect(screen.queryByTestId('review-focus')).toBeNull();
    expect(screen.getByTestId('review-break')).toBeTruthy();
    fireEvent.click(screen.getByTestId('review-completed'));
    await save();
    expect(review).toHaveBeenCalledWith({ entryId: 'e1', focusFactor: 1, completedSession: true, taskId: 't1' });
  });
});

describe('Break, pressed on My Day', () => {
  function BreakNow() {
    const { takeBreak, activeBreak } = useTimers();
    return createElement('button', { 'data-testid': 'break', onClick: () => void takeBreak() }, activeBreak ? `back to ${activeBreak.tasks.map((t) => t.title).join(', ')}` : 'Break');
  }

  it('stops every timer, accepts its session as it was, and asks nothing', async () => {
    installMemoryStorage();
    render(createElement(TimersProvider, { ctx: { userId: 'u1', deviceId: 'd1' } }, createElement(BreakNow)));
    await act(async () => fireEvent.click(screen.getByTestId('break')));
    await act(async () => pending.shift()!());
    await act(async () => pending.shift()!());
    expect(clockOut.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['e1', 'e2']);
    expect(review.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { entryId: 'e1', focusFactor: 1, completedSession: false, taskId: 't1' },
      { entryId: 'e2', focusFactor: 1, completedSession: false, taskId: 't2' },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('break').textContent).toBe('back to Answer email, Write the report');
  });
});
