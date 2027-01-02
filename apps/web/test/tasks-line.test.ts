// @vitest-environment jsdom
/**
 * A task's line on Tasks (components/TaskLine), the days beside it (TaskDayTrack) and the
 * group it sits in (TaskGroup): what each press does. The rules behind them are in
 * tasks-page.test.ts; how it looks and drags with a real mouse is e2e/tasks-page.spec.ts.
 */
import { createElement, useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Node, TaskStep } from '@prisms/core';
import type { PrismsCommands, RunningTimer } from '@prisms/ui';

import { TaskDayHeads } from '../src/components/TaskDayTrack';
import { TaskGroup } from '../src/components/TaskGroup';
import { TaskLine, type LineActions, type TaskLineProps } from '../src/components/TaskLine';
import type { TimersApi } from '../src/components/Timers';
import type { DayKey } from '../src/tasks-page';
import { shapeFixture } from './util/shape-fixture';

vi.mock('@prisms/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@prisms/ui')>()),
  useNodeTree: () => ({ byId: new Map(), childrenByParent: new Map() }),
}));
vi.mock('../src/components/ProjectDot', () => ({ ProjectDot: () => null }));

const TODAY = '2026-12-21';
const { ids } = shapeFixture();
const task: Node = { ...ids.t2, id: 'task-1', title: 'Order tile samples', due_date: '2026-12-22', estimate_minutes: 45, description: 'Ask for matt ones.', attributes: {} };
const capture: Node = { ...task, id: 'cap-1', node_type: 'activity', parent_id: null, title: 'Call the dentist', due_date: null, estimate_minutes: null, description: '' };
const steps = [
  { id: 's1', task_id: 'task-1', title: 'Pick two', done: true, sort_order: 'a0' },
  { id: 's2', task_id: 'task-1', title: 'Send the order', done: false, sort_order: 'a1' },
] as unknown as TaskStep[];

function actions() {
  const fn = () => vi.fn();
  return { commands: {} as PrismsCommands, toggle: fn(), shut: fn(), openDetails: fn(), check: fn(), reopen: fn(), restore: fn(), completeCapture: fn(), pin: fn(), plan: fn(), estimate: fn(), assign: fn(), remove: fn(), drag: fn() } satisfies LineActions;
}
const timersApi = (extra: Partial<TimersApi> = {}) => ({ requestClockIn: vi.fn(), clockOut: vi.fn(async () => undefined), activeBreak: null, ...extra }) as unknown as TimersApi;

let act: ReturnType<typeof actions>;
const propsOf = (props: Partial<TaskLineProps> = {}): TaskLineProps => ({
    task, state: 'open', testId: 'row', projectId: 'p', projectTitle: 'Kitchen', withProject: false, days: false, draggable: true, open: false, blocked: false, blockedBy: '',
    steps, timer: undefined, todayDate: TODAY, pickGroups: [{ vision: null, rows: [{ target: { id: 'p', title: 'Kitchen', type: 'project' }, project: null }] }] as TaskLineProps['pickGroups'], newProject: undefined, timersApi: timersApi(), act, ...props,
});
const show = (props: Partial<TaskLineProps> = {}) => render(createElement('ul', null, createElement(TaskLine, propsOf(props))));
const row = () => screen.getByTestId('row');

beforeEach(() => {
  act = actions();
});
afterEach(cleanup);

describe('TaskLine', () => {
  it('says what matters on one line: steps, date, duration, and that it has a note, not the note', () => {
    show();
    expect(screen.getByTestId('steps-count-task-1').textContent).toBe('1/2');
    expect(screen.getByTestId('due-date').textContent).toBe('Tomorrow');
    expect(row().textContent).toContain('45m');
    expect(screen.getByTestId('has-details-task-1')).toBeTruthy();
    expect(row().textContent).not.toContain('Ask for matt ones.');
  });

  it('opens under itself on a press, from the title too; its controls keep their own press', () => {
    show();
    fireEvent.click(row().querySelector('.px-tl-line')!);
    fireEvent.click(screen.getByTestId('title-task-1'));
    expect(act.toggle).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTestId('task-check-task-1'));
    fireEvent.click(screen.getByTestId('open-details-task-1'));
    fireEvent.click(screen.getByTestId('pin-task-1'));
    expect(act.toggle).toHaveBeenCalledTimes(2);
    expect(act.check).toHaveBeenCalledWith('task-1');
    expect(act.openDetails).toHaveBeenCalledWith('task-1');
    expect(act.pin).toHaveBeenCalledWith(task);
  });

  it('opened: steps and what it is planned with, no note, and a way into the details', () => {
    show({ open: true });
    const panel = within(screen.getByTestId('task-open-task-1'));
    expect(panel.getByText('Send the order')).toBeTruthy();
    expect(panel.queryByText('Ask for matt ones.')).toBeNull();
    fireEvent.click(panel.getByTestId('task-details-task-1'));
    expect(act.openDetails).toHaveBeenCalledWith('task-1');
    // Escape folds it; nothing in the panel folds it by being pressed
    fireEvent.click(panel.getByText('Send the order'));
    expect(act.toggle).not.toHaveBeenCalled();
    fireEvent.keyDown(panel.getByTestId('task-details-task-1'), { key: 'Escape' });
    expect(act.toggle).toHaveBeenCalledWith('task-1');
  });

  it('opened, its actions are icons that say what they are: delete, details, clock', () => {
    show({ open: true });
    const icons = [...screen.getByTestId('task-open-task-1').querySelectorAll('.px-tl-acts button')];
    expect(icons.map((b) => b.getAttribute('data-testid'))).toEqual(['task-delete-task-1', 'task-details-task-1', 'task-clock-task-1']);
    expect(icons.map((b) => b.textContent)).toEqual(['', '', '']);
    expect(icons.map((b) => b.getAttribute('aria-label'))).toEqual(['delete', 'Open details', 'Clock in']);
  });

  it('opened, it folds from its corner, or on a click elsewhere; not from its own menus or what is over the page', () => {
    const { rerender } = show({ open: true });
    const click = (el: Element) => {
      fireEvent.pointerDown(el);
      fireEvent.click(el, { detail: 1 });
    };
    click(screen.getByText('Send the order'));
    click(screen.getByTestId('task-due-task-1'));
    click(within(screen.getByTestId('task-day-pop')).getByText('Today')); // drawn on the page, not in the row
    const card = document.createElement('div');
    card.setAttribute('aria-modal', 'true');
    document.body.append(card);
    click(card);
    card.remove();
    // text selected from the row out past its edge
    fireEvent.pointerDown(screen.getByText('Send the order'));
    fireEvent.click(document.body, { detail: 1 });
    expect(act.shut).not.toHaveBeenCalled();

    click(document.body);
    expect(act.shut).toHaveBeenCalledTimes(1);
    expect(act.shut).toHaveBeenCalledWith('task-1');
    // a button elsewhere pressed from the keyboard, after a press in the row
    fireEvent.pointerDown(screen.getByText('Send the order'));
    fireEvent.click(document.body, { detail: 0 });
    expect(act.shut).toHaveBeenCalledTimes(2);

    expect(act.toggle).not.toHaveBeenCalled();
    click(screen.getByTestId('task-collapse-task-1'));
    expect(act.toggle).toHaveBeenCalledTimes(1);
    expect(act.shut).toHaveBeenCalledTimes(2);

    rerender(createElement('ul', null, createElement(TaskLine, propsOf({ open: false }))));
    expect(screen.queryByTestId('task-collapse-task-1')).toBeNull();
    click(document.body);
    expect(act.shut).toHaveBeenCalledTimes(2);
  });

  it('opened, a click on its own empty space folds it, but not on a control, close to one, or to close a menu', () => {
    show({ open: true });
    const panel = screen.getByTestId('task-open-task-1');
    const date = screen.getByTestId('task-due-task-1');
    vi.spyOn(date, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 80, 28)); // the rest is not laid out here
    const click = (el: Element, x: number, y: number, from: [Element, number, number] = [el, x, y]) => {
      fireEvent(from[0], new MouseEvent('pointerdown', { bubbles: true, clientX: from[1], clientY: from[2] }));
      fireEvent.click(el, { detail: 1, clientX: x, clientY: y });
    };
    click(screen.getByText('Send the order'), 400, 20); // a step renames
    click(panel, 186, 110); // just past the date's right edge
    click(panel, 140, 93); // and just over it
    click(panel, 400, 110, [date, 140, 110]); // pressed on the date, let go beside it
    click(date, 140, 110);
    expect(screen.getByTestId('task-day-pop')).toBeTruthy();
    click(panel, 400, 110); // closes the menu, no more
    expect(screen.queryByTestId('task-day-pop')).toBeNull();
    expect(act.toggle).not.toHaveBeenCalled();

    click(panel, 400, 110);
    expect(act.toggle).toHaveBeenCalledTimes(1);
    expect(act.toggle).toHaveBeenCalledWith('task-1');
    click(row().querySelector('.px-tl-line')!, 400, 10); // its line too, once
    expect(act.toggle).toHaveBeenCalledTimes(2);
    expect(act.shut).not.toHaveBeenCalled();
  });

  it('Escape goes to what is over the task first: its details card, or its "Delete?"', () => {
    show({ open: true });
    const button = screen.getByTestId('task-details-task-1');
    const card = document.createElement('div');
    card.setAttribute('aria-modal', 'true');
    document.body.append(card);
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    fireEvent.keyDown(button, { key: 'Escape' }); // the focus is still on the button behind the card
    expect(act.toggle).not.toHaveBeenCalled();
    expect(heard).toHaveBeenCalledTimes(1); // it reached the card
    window.removeEventListener('keydown', heard);
    card.remove();
    fireEvent.click(screen.getByTestId('task-delete-task-1'));
    fireEvent.keyDown(screen.getByTestId('task-delete-task-1'), { key: 'Escape' });
    expect(screen.queryByTestId('inbox-delete-confirm')).toBeNull();
    expect(act.toggle).not.toHaveBeenCalled();
    // Escape folds a task opened by mouse even when focus is on document.body
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(act.toggle).toHaveBeenCalledWith('task-1');
  });

  it('does not fold when clicking a portalled popover opened inside a modal', () => {
    show({ open: true });
    const pop = document.createElement('div');
    pop.className = 'px-sel-pop';
    document.body.append(pop);
    fireEvent.pointerDown(pop);
    fireEvent.click(pop, { detail: 1 });
    expect(act.shut).not.toHaveBeenCalled();
    pop.remove();
  });

  it('plans from its menus, and a press in a menu does not reach the line', () => {
    show({ open: true });
    fireEvent.click(screen.getByTestId('task-due-task-1'));
    fireEvent.click(within(screen.getByTestId('task-day-pop')).getByText('Today'));
    expect(act.plan).toHaveBeenLastCalledWith(task, TODAY);
    fireEvent.click(screen.getByTestId('task-due-task-1'));
    fireEvent.click(within(screen.getByTestId('task-day-pop')).getByText('No date'));
    expect(act.plan).toHaveBeenLastCalledWith(task, null);
    fireEvent.click(screen.getByTestId('task-estimate-task-1'));
    fireEvent.click(within(screen.getByTestId('task-duration-pop')).getByText('1h 30m'));
    expect(act.estimate).toHaveBeenCalledWith(task, 90);
    expect(act.toggle).not.toHaveBeenCalled();
  });

  it('a late date is red; a blocked task can’t be checked off and says what holds it', () => {
    show({ task: { ...task, due_date: '2026-12-18' }, blocked: true, blockedBy: 'Compare quotes' });
    expect(screen.getByTestId('due-date').className).toContain('px-due--past');
    expect((screen.getByTestId('task-check-task-1') as HTMLButtonElement).disabled).toBe(true);
    expect(row().textContent).toContain('Compare quotes');
    expect(within(row()).queryByLabelText('Clock in')).toBeNull();
  });

  it('is drawn short for Tasks › All: only what it is given at its end, and it still opens', () => {
    show({ end: '3d late', tone: 'px-ao-w0 px-ao-dim', blocked: true, blockedBy: 'waits on Compare quotes' });
    expect(row().className).toContain('px-ao-dim');
    expect(row().querySelector('.px-tl-end-w')!.textContent).toBe('3d late');
    expect(row().querySelector('.px-tl-end-w')!.getAttribute('title')).toBe('waits on Compare quotes');
    expect(screen.queryByTestId('open-details-task-1')).toBeNull();
    expect(screen.queryByTestId('due-date')).toBeNull();
    fireEvent.click(screen.getByTestId('title-task-1'));
    expect(act.toggle).toHaveBeenCalledWith('task-1');
  });

  it('clocks in, and out of a running timer; not on a break', () => {
    const api = timersApi();
    show({ timersApi: api });
    fireEvent.click(within(row()).getByLabelText('Clock in'));
    expect(api.requestClockIn).toHaveBeenCalledWith('task-1');
    cleanup();
    const timer = { entry: { id: 'e', task_id: 'task-1', started_at: new Date(Date.now() - 65_000).toISOString() }, task, elapsedMs: 0 } as unknown as RunningTimer;
    show({ timersApi: api, timer });
    expect(row().querySelector('.px-tl-est')!.textContent).toMatch(/^1:0\d$/);
    fireEvent.click(within(row()).getByLabelText('Clock out'));
    expect(api.clockOut).toHaveBeenCalledWith([timer]);
    cleanup();
    show({ timersApi: timersApi({ activeBreak: {} as TimersApi['activeBreak'] }) });
    expect((within(row()).getByLabelText('Clock in') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a capture takes a project straight from its line, and has no steps or duration to set', () => {
    show({ task: capture, steps: [] });
    fireEvent.click(screen.getByTestId('promote-target-cap-1'));
    fireEvent.click(screen.getByTestId('promote-target-cap-1-opt-p'));
    expect(act.assign).toHaveBeenCalledWith(capture, 'p');
    fireEvent.click(screen.getByTestId('inbox-check-cap-1'));
    expect(act.completeCapture).toHaveBeenCalledWith(capture);
    cleanup();
    show({ task: capture, steps: [], open: true });
    expect(screen.queryByTestId('substeps-cap-1')).toBeNull();
    expect(screen.queryByTestId('task-estimate-cap-1')).toBeNull();
    expect(screen.getByTestId('task-due-cap-1')).toBeTruthy();
  });

  it('a finished task opens its details and reopens from its tick; a deleted one only restores', () => {
    show({ state: 'done' });
    fireEvent.click(screen.getByTestId('title-task-1'));
    expect(act.openDetails).toHaveBeenCalledWith('task-1');
    fireEvent.click(screen.getByTestId('reopen-task-1'));
    expect(act.reopen).toHaveBeenCalledWith('task-1');
    cleanup();
    act = actions();
    show({ state: 'deleted', end: 'Yesterday' });
    expect(screen.getByTestId('restore-task-1').title).toBe('Deleted Yesterday');
    fireEvent.click(row().querySelector('.px-tl-line')!);
    expect(act.openDetails).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('restore-task-1'));
    expect(act.restore).toHaveBeenCalledWith('task-1');
  });
});

describe('the days beside a task', () => {
  const day = (key: DayKey) => screen.getByTestId('task-days-task-1').querySelector<HTMLElement>(`[data-day="${key}"]`)!;

  it('holds its mark in its own day; pressing another plans it there, without opening the task', () => {
    show({ days: true });
    expect(within(day(1)).getByTestId('task-mark-task-1').textContent).toBe('45m');
    fireEvent.click(day(3));
    expect(act.plan).toHaveBeenCalledWith(task, '2026-12-24');
    expect(act.toggle).not.toHaveBeenCalled();
  });

  it('moves its mark when the task gets another day, and draws one when it gets its first', () => {
    const { rerender } = show({ days: true, task: { ...task, due_date: null } });
    expect(screen.queryByTestId('task-mark-task-1')).toBeNull();
    const again = (due: string | null) => rerender(createElement('ul', null, createElement(TaskLine, { ...propsOf({ days: true, task: { ...task, due_date: due } }) })));
    fireEvent.click(day(2));
    again('2026-12-23');
    expect(within(day(2)).getByTestId('task-mark-task-1').textContent).toBe('45m');
    again('2026-12-26');
    expect(within(day(5)).getByTestId('task-mark-task-1')).toBeTruthy();
    again(null);
    expect(screen.queryByTestId('task-mark-task-1')).toBeNull();
  });

  it('says how late a task is, in today’s column', () => {
    show({ days: true, task: { ...task, due_date: '2026-12-18' } });
    expect(day(0).textContent).toBe('3d late');
  });

  it('Later plans two weeks on and asks which day; pressing the mark opens the calendar', () => {
    show({ days: true });
    fireEvent.click(day('later'));
    expect(act.plan).toHaveBeenCalledWith(task, '2027-01-04');
    expect(screen.getByTestId('task-day-pop')).toBeTruthy();
    cleanup();
    show({ days: true });
    fireEvent.click(day(1));
    expect(act.plan).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('task-day-pop')).toBeTruthy();
  });

  it('the calendar Later opens waits for its mark: a scroll before the date is in does not close it', () => {
    const undated = { ...task, due_date: null };
    const { rerender } = show({ days: true, task: undated });
    fireEvent.click(day('later'));
    fireEvent.scroll(document); // the mark it hangs from is not drawn yet
    expect(screen.getByTestId('task-day-pop')).toBeTruthy();
    rerender(createElement('ul', null, createElement(TaskLine, propsOf({ days: true, task: { ...task, due_date: '2027-01-04' } }))));
    fireEvent.scroll(document);
    expect(screen.getByTestId('task-day-pop')).toBeTruthy();
    // once it hangs from the mark, it goes when the mark leaves the window
    vi.spyOn(screen.getByTestId('task-mark-task-1'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, window.innerHeight + 50, 60, 23));
    fireEvent.scroll(document);
    expect(screen.queryByTestId('task-day-pop')).toBeNull();
  });

  it('adds up each day over the list, and picks one', () => {
    const pick = vi.fn();
    const tasks = [task, { ...task, id: 'b', estimate_minutes: 60 }, { ...task, id: 'c', due_date: '2026-12-01', estimate_minutes: 30 }, { ...task, id: 'd', due_date: null }];
    const { rerender } = render(createElement(TaskDayHeads, { tasks, todayDate: TODAY, picked: null, onPick: pick }));
    expect(screen.getByTestId('tasks-day-0').textContent).toBe('Mon2130m'); // late work waits today
    expect(screen.getByTestId('tasks-day-0').getAttribute('aria-label')).toBe('Today, 30m');
    expect(screen.getByTestId('tasks-day-1').textContent).toBe('Tue221h 45m');
    expect(screen.getByTestId('tasks-day-2').textContent).toBe('Wed23–');
    fireEvent.click(screen.getByTestId('tasks-day-1'));
    expect(pick).toHaveBeenLastCalledWith(1);
    rerender(createElement(TaskDayHeads, { tasks, todayDate: TODAY, picked: 1, onPick: pick }));
    fireEvent.click(screen.getByTestId('tasks-day-1'));
    expect(pick).toHaveBeenLastCalledWith(null);
  });
});

describe('TaskGroup', () => {
  function Fold() {
    const [folded, setFolded] = useState(false);
    return createElement(TaskGroup, { listTestId: 'list', title: 'Kitchen', note: '2 open', order: ['a'], dropProject: 'p', fold: { folded, onToggle: () => setFolded(!folded), testId: 'fold', label: 'Hide' }, children: createElement('li', null, 'A task') });
  }
  it('folds its tasks away from its name, and out of reach', () => {
    render(createElement(Fold));
    const name = screen.getByTestId('fold');
    expect(name.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(name.getAttribute('aria-controls')!)).toBe(screen.getByTestId('list'));
    fireEvent.click(name);
    expect(name.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('list').closest('[inert]')).not.toBeNull();
    expect(name.closest('section')!.dataset.dropProject).toBe('p');
  });
});
