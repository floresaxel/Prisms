// @vitest-environment jsdom
/** What editing a note does to the tasks it names: their titles follow, and their words leaving asks about them. */
import { createElement } from 'react';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nodes = new Map<string, { id: string; title: string; parent_id: string | null }>();
vi.mock('@prisms/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@prisms/ui')>()),
  useNodeTree: () => ({ byId: nodes, childrenByParent: new Map() }),
}));

import { useNoteTasks, type NoteTasks } from '../src/components/note-tasks';
import type { TaskTextEdit } from '../src/components/task-link-mark';

const commands = {
  rename: vi.fn(async (id: string, title: string) => void nodes.set(id, { ...nodes.get(id)!, title })),
  softDelete: vi.fn<(id: string) => Promise<void>>(async () => undefined),
  restore: vi.fn<(id: string) => Promise<void>>(async () => undefined),
};
const toast = vi.fn();
const focus = vi.fn();
let tasks: NoteTasks;
const Host = () => {
  tasks = useNoteTasks(commands, toast);
  return tasks.dialog;
};
const NONE: TaskTextEdit = { edited: [], gone: [], back: [], cut: false };
const text = (e: Partial<TaskTextEdit>) => act(() => tasks.onText({ ...NONE, ...e }, focus));
/** The words of task a, one edit after the other, as typing makes them. */
const words = (...steps: string[]) => steps.slice(1).forEach((t, i) => text({ edited: [{ id: 'a', was: steps[i]!, text: t }] }));
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const asked = () => screen.queryByTestId('note-task-ask');

beforeEach(() => {
  vi.useFakeTimers();
  nodes.clear();
  nodes.set('p', { id: 'p', title: 'To-do', parent_id: null });
  nodes.set('a', { id: 'a', title: 'Buy milk', parent_id: 'p' });
  nodes.set('b', { id: 'b', title: 'Call Ana', parent_id: 'p' });
  render(createElement(Host));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('the words are the title', () => {
  it('takes them once the typing rests, and at once when they are left', () => {
    words('Buy milk', 'Buy milk a', 'Buy milk an', 'Buy milk and eggs');
    wait(400);
    expect(commands.rename).not.toHaveBeenCalled();
    wait(200);
    expect(commands.rename.mock.calls).toEqual([['a', 'Buy milk and eggs']]);
    words('Buy milk and eggs', 'Buy eggs');
    act(() => tasks.settle());
    expect(commands.rename).toHaveBeenLastCalledWith('a', 'Buy eggs');
    wait(2000);
    expect(commands.rename).toHaveBeenCalledTimes(2);
  });

  it('back to what it was is no rename; leaving the page saves the last one', () => {
    words('Buy milk', 'Buy milks', 'Buy milk');
    wait(600);
    expect(commands.rename).not.toHaveBeenCalled();
    words('Buy milk', 'Buy oats');
    cleanup();
    expect(commands.rename).toHaveBeenCalledWith('a', 'Buy oats');
  });

  it('a task just made gets its title when it is there', () => {
    text({ edited: [{ id: 'new', was: 'x', text: 'xy' }] });
    wait(600);
    expect(commands.rename).not.toHaveBeenCalled();
    nodes.set('new', { id: 'new', title: 'x', parent_id: 'p' });
    wait(600);
    expect(commands.rename).toHaveBeenCalledWith('new', 'xy');
  });
});

describe('the words are gone', () => {
  it('asks, keeps the task unless told, and gives the writing its keyboard back', () => {
    text({ gone: ['a'] });
    expect(asked()!.textContent).toContain('Buy milkTo-do');
    expect(document.activeElement).toBe(screen.getByTestId('note-task-keep'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(asked()).toBeNull();
    expect(commands.softDelete).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalled();
  });

  it('deletes it when told, with an undo', () => {
    text({ gone: ['a', 'b'] });
    fireEvent.click(screen.getByTestId('note-task-delete'));
    expect(commands.softDelete.mock.calls).toEqual([['a'], ['b']]);
    expect(toast).toHaveBeenCalledWith('2 tasks deleted', expect.any(Function));
    (toast.mock.calls[0]![1] as () => void)();
    expect(commands.restore.mock.calls).toEqual([['a'], ['b']]);
  });

  it('taken back letter by letter, the task keeps its whole name', () => {
    words('Buy milk', 'Buy mil', 'Buy m');
    wait(600); // slow enough for the title to follow
    expect(commands.rename).toHaveBeenLastCalledWith('a', 'Buy m');
    words('Buy m', 'B');
    text({ gone: ['a'] });
    expect(commands.rename).toHaveBeenLastCalledWith('a', 'Buy milk');
    expect(asked()!.textContent).toContain('Buy milk');
    wait(2000);
    expect(nodes.get('a')!.title).toBe('Buy milk');
  });

  it('a title made shorter on purpose, and left, is the whole name from then on', () => {
    words('Buy milk', 'Buy');
    act(() => tasks.settle());
    words('Buy', 'B');
    text({ gone: ['a'] });
    wait(600);
    expect(nodes.get('a')!.title).toBe('Buy');
  });

  it('back with Ctrl+Z, a deleted task is back too, and one that was kept is left alone', () => {
    text({ gone: ['a'] });
    fireEvent.click(screen.getByTestId('note-task-keep'));
    text({ back: ['a'] });
    expect(commands.restore).not.toHaveBeenCalled();
    text({ gone: ['a'] });
    fireEvent.click(screen.getByTestId('note-task-delete'));
    text({ back: ['a'] });
    text({ back: ['a'] });
    expect(commands.restore.mock.calls).toEqual([['a']]);
  });

  it('does not ask about a line that was cut to be moved, nor a task that is gone already', () => {
    text({ gone: ['a'], cut: true });
    expect(asked()).toBeNull();
    text({ gone: ['nowhere'] });
    expect(asked()).toBeNull();
  });
});
