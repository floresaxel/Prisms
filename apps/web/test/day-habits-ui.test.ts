// @vitest-environment jsdom
/**
 * The habits row of a journal day: what a press does today, on an earlier day, for a
 * plain habit and for one that is clocked; and a card opened from inside another
 * (`AnchorPop`), which must not close the one it came from.
 */
import { createElement, useRef, useState } from 'react';

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const TODAY = '2026-06-20';
const state = { habits: [] as unknown[], running: [] as unknown[] };
const commands = { checkOffHabit: vi.fn(), uncheckHabit: vi.fn() };
const clock = { start: vi.fn(), stop: vi.fn(), tasksFor: () => [{}], runningFor: () => state.running, onBreak: false };

vi.mock('@prisms/ui', async (importOriginal) => ({ ...(await importOriginal<typeof import('@prisms/ui')>()), useCommands: () => commands }));
vi.mock('../src/components/useBoardNow', () => ({ useBoardNow: () => 0 }));
vi.mock('../src/components/useHabitBoard', () => ({ useDayHabits: () => state.habits }));
vi.mock('../src/components/HabitCard', async (importOriginal) => ({ byClock: (await importOriginal<typeof import('../src/components/HabitCard')>()).byClock, useHabitClock: () => clock, nowText: () => 'now' }));

import { AnchorPop } from '../src/components/AnchorPop';
import { DayHabits } from '../src/components/DayHabits';

const day = (date: string, x: object = {}) => ({ date, active: true, minutes: 0, done: false, checkedAt: null, progress: 0, ...x });
const habit = (id: string, date: string, x: { met?: boolean; kind?: string; mode?: string; target?: number; quota?: number; days?: ReturnType<typeof day>[]; mark?: object } = {}) => {
  const days = x.days ?? [day(date)];
  return {
    entry: { id, kind: x.kind ?? 'habit', mode: x.mode ?? 'daily', target: x.target ?? null, quota: x.quota ?? null, hex: '#123456', met: !!x.met, progress: 0, marks: [], history: { days }, view: { habit: { id, title: id }, streak: { current: 0 } } },
    day: days.find((d) => d.date === date),
    mark: x.mark ?? null,
    met: !!x.met,
    progress: x.met ? 1 : 0,
  };
};
const onToast = vi.fn();
const mount = (date: string) => render(createElement(DayHabits, { date, today: TODAY, ctx: {} as never, onToast }));
const press = (id: string) => fireEvent.click(screen.getByTestId(`day-habit-${id}`));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.habits = [];
  state.running = [];
});

describe('DayHabits', () => {
  it('a plain habit is checked off for the open day, today or earlier', () => {
    state.habits = [habit('read', '2026-06-18')];
    mount('2026-06-18');
    press('read');
    expect(commands.checkOffHabit).toHaveBeenCalledWith({ habitId: 'read', occurrenceDate: '2026-06-18' });
  });

  it.each([
    ['minutes a day', { target: 45 }, '45m'],
    ['a time goal', { kind: 'time', mode: 'weekly', quota: 120 }, '2h'],
    ['a skill with minutes a day', { kind: 'skill', target: 20 }, '20m'],
  ])('today %s offers the timer only: it cannot be counted as done without the time', (_name, x, goal) => {
    state.habits = [habit('guitar', TODAY, x)];
    mount(TODAY);
    press('guitar');
    expect(screen.queryByTestId('day-habit-check')).toBeNull();
    expect(screen.getByTestId('day-habit-goal').textContent).toBe(`Done once ${goal} is clocked`);
    fireEvent.click(screen.getByTestId('day-habit-clock'));
    expect(clock.start).toHaveBeenCalled();
    expect(commands.checkOffHabit).not.toHaveBeenCalled();
  });

  it('today a skill with no minutes to reach can still be counted as done', () => {
    state.habits = [habit('chess', TODAY, { kind: 'skill' })];
    mount(TODAY);
    press('chess');
    expect(screen.queryByTestId('day-habit-goal')).toBeNull();
    fireEvent.click(screen.getByTestId('day-habit-check'));
    expect(commands.checkOffHabit).toHaveBeenCalledWith({ habitId: 'chess', occurrenceDate: TODAY });
  });

  it('a timed one already checked off without its time can be cleared; one met by the clock cannot', () => {
    state.habits = [
      habit('guitar', TODAY, { target: 45, met: true, days: [day(TODAY, { done: true, checkedAt: 'x' })] }),
      // (the app writes a check-off of its own once the time is in)
      habit('run', TODAY, { target: 30, met: true, days: [day(TODAY, { done: true, minutes: 40, checkedAt: 'x' })] }),
    ];
    mount(TODAY);
    press('run');
    expect(screen.getByTestId('day-habit-clock')).toBeTruthy();
    expect(screen.queryByTestId('day-habit-check')).toBeNull();
    press('run');
    press('guitar');
    fireEvent.click(screen.getByTestId('day-habit-check'));
    expect(commands.uncheckHabit).toHaveBeenCalledWith({ habitId: 'guitar', occurrenceDate: TODAY });
  });

  it('on an earlier day a time goal says what meets it instead of taking a check-off', () => {
    state.habits = [habit('work', '2026-06-18', { kind: 'time', quota: 60 })];
    mount('2026-06-18');
    press('work');
    expect(commands.checkOffHabit).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalled();
  });

  it('while it runs, the same press offers to stop it', () => {
    state.habits = [habit('guitar', TODAY, { target: 45 })];
    state.running = [{}];
    mount(TODAY);
    press('guitar');
    expect(screen.getByTestId('day-habit-clock').textContent).toBe('Stop');
    fireEvent.click(screen.getByTestId('day-habit-clock'));
    expect(clock.stop).toHaveBeenCalledWith(state.running);
  });

  it('while a task that counts towards it runs, it wears the pulsing dot: a clocked one, and only today', () => {
    const dot = (id: string) => within(screen.getByTestId(`day-habit-${id}`)).queryByTestId('running-dot');
    state.habits = [habit('guitar', TODAY, { target: 45 }), habit('goal', TODAY, { kind: 'time', quota: 60 }), habit('read', TODAY)];
    const { unmount } = mount(TODAY);
    expect(['guitar', 'goal', 'read'].map(dot)).toEqual([null, null, null]);
    unmount();
    state.running = [{}];
    const again = mount(TODAY);
    expect(['guitar', 'goal', 'read'].map((id) => dot(id) !== null)).toEqual([true, true, false]);
    expect(screen.getByTestId('day-habit-guitar').getAttribute('aria-label')).toContain('clocked in');
    again.unmount();
    state.habits = [habit('guitar', '2026-06-18', { target: 45 })];
    mount('2026-06-18');
    expect(dot('guitar')).toBeNull();
  });

  it('takes back today’s check-off at once, an earlier one only after a yes', () => {
    state.habits = [habit('read', TODAY, { met: true, days: [day(TODAY, { done: true, checkedAt: 'x' })] })];
    const view = mount(TODAY);
    press('read');
    expect(commands.uncheckHabit).toHaveBeenCalledWith({ habitId: 'read', occurrenceDate: TODAY });
    view.unmount();
    commands.uncheckHabit.mockClear();

    state.habits = [habit('read', '2026-06-18', { met: true, days: [day('2026-06-18', { done: true, checkedAt: 'x' })] })];
    mount('2026-06-18');
    press('read');
    expect(commands.uncheckHabit).not.toHaveBeenCalled();
    expect(screen.getByTestId('day-habit-pop').textContent).toContain('Thu 18 Jun');
    fireEvent.click(screen.getByTestId('day-habit-undo'));
    expect(commands.uncheckHabit).toHaveBeenCalledWith({ habitId: 'read', occurrenceDate: '2026-06-18' });
  });

  it('a weekly one takes back the day that met the week, whichever day is open', () => {
    const days = [day('2026-06-15'), day('2026-06-16', { done: true, checkedAt: 'x' }), day('2026-06-17')];
    state.habits = [habit('gym', '2026-06-17', { met: true, mode: 'weekly', days, mark: { start: '2026-06-15', end: '2026-06-17', doneOn: '2026-06-16', met: true } })];
    mount('2026-06-17');
    press('gym');
    fireEvent.click(screen.getByTestId('day-habit-undo'));
    expect(commands.uncheckHabit).toHaveBeenCalledTimes(1);
    expect(commands.uncheckHabit).toHaveBeenCalledWith({ habitId: 'gym', occurrenceDate: '2026-06-16' });
  });

  it('one met by the clock has no check-off to take back, and says so', () => {
    state.habits = [habit('run', '2026-06-18', { met: true, target: 30, days: [day('2026-06-18', { done: true, minutes: 40 })] })];
    mount('2026-06-18');
    press('run');
    expect(commands.uncheckHabit).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalled();
  });
});

describe('DayHabits under the door (My Day)', () => {
  it('wears the round check, a clocked one a ring that fills, and says how far it has got until it is met', () => {
    state.habits = [
      habit('stretch', TODAY, { met: true, days: [day(TODAY, { done: true, checkedAt: 'x' })] }),
      habit('read', TODAY, { target: 30, days: [day(TODAY, { minutes: 18.4 })] }),
      habit('piano', TODAY, { target: 120, days: [day(TODAY, { minutes: 65 })] }),
      habit('done', TODAY, { met: true, target: 15, days: [day(TODAY, { minutes: 20 })] }),
    ];
    render(createElement(DayHabits, { date: TODAY, today: TODAY, ctx: {} as never, onToast, look: 'list' }));
    const text = (id: string) => screen.getByTestId(`day-habit-${id}`).textContent;
    expect(['stretch', 'read', 'piano', 'done'].map(text)).toEqual(['stretch', 'read18/30m', 'piano1h 5m/2h', 'done']);
    expect(screen.getByTestId('day-habit-stretch').querySelector('.px-ckb--done')).toBeTruthy();
    expect(screen.getByTestId('day-habit-read').querySelector('.px-ckb--done')).toBeNull();
    expect(['stretch', 'read', 'piano', 'done'].map((id) => screen.getByTestId(`day-habit-${id}`).querySelector('.px-dy-ring') !== null)).toEqual([false, true, true, false]);
    press('stretch'); // the same press as in the journal
    expect(commands.uncheckHabit).toHaveBeenCalledWith({ habitId: 'stretch', occurrenceDate: TODAY });
  });
});

describe('AnchorPop — a card opened from inside another', () => {
  function Nested() {
    const outer = useRef<HTMLButtonElement>(null);
    const inner = useRef<HTMLButtonElement>(null);
    const [a, setA] = useState(true);
    const [b, setB] = useState(false);
    return createElement(
      'div',
      null,
      createElement('button', { ref: outer }, 'outer'),
      a &&
        createElement(AnchorPop, {
          anchor: outer, onClose: () => setA(false), label: 'A', testId: 'a',
          children: [
            createElement('button', { ref: inner, key: 'i', onClick: () => setB(true) }, 'inner'),
            b && createElement(AnchorPop, { key: 'b', anchor: inner, onClose: () => setB(false), label: 'B', testId: 'b', children: createElement('button', { 'data-testid': 'in-b' }, 'pick') }),
          ],
        }),
    );
  }

  it('a press in the inner card keeps both; Escape closes them one at a time; outside closes both', () => {
    render(createElement(Nested));
    fireEvent.click(screen.getByText('inner'));
    fireEvent.pointerDown(screen.getByTestId('in-b'));
    expect(screen.queryByTestId('a')).toBeTruthy();
    expect(screen.queryByTestId('b')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('b')).toBeNull();
    expect(screen.queryByTestId('a')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('a')).toBeNull();
  });
});
