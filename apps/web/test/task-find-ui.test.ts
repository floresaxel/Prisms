// @vitest-environment jsdom
/**
 * Tasks' one bar (screens/Tasks.tsx TasksCaptureForm + components/TaskFind.tsx): it
 * captures as before, shows tasks like the title being typed, and searches every task
 * after "/". What matches is task-search.test.ts; here it is the bar's behaviour.
 */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTreeIndex, type Node, type TreeIndex } from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';

import { FIND_OUT_MS } from '../src/components/TaskFind';
import type { TaskDetailApi } from '../src/components/TaskDetail';
import { clearDrafts, keepDraft } from '../src/drafts';
import { TasksCaptureForm } from '../src/screens/Tasks';
import { shapeFixture } from './util/shape-fixture';

const state = vi.hoisted(() => ({ tree: null as unknown, deleted: [] as unknown[], blocked: [] as unknown[] }));

vi.mock('@powersync/react', async (importOriginal) => ({ ...(await importOriginal<object>()), usePowerSync: () => ({}) }));
vi.mock('../src/components/useHistoryStream', () => ({ useHistoryStream: () => 'synced', historyNotice: () => null }));
vi.mock('../src/components/ProjectDot', async (importOriginal) => ({ ...(await importOriginal<object>()), PentagonTone: () => null }));
vi.mock('@prisms/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNodeTree: () => state.tree,
  useRecentlyDeleted: () => state.deleted,
  useBlockedTasks: () => state.blocked,
  useIsHydrated: () => true,
}));

const { ids } = shapeFixture();
const make = (id: string, title: string, extra: Partial<Node> = {}): Node => ({ ...ids.t2, id, title, parent_id: ids.p1.id, completed_at: null, attributes: {}, ...extra });
const plumber = make('plumber', 'Call the plumber about the sink');
const invoices = make('invoices', 'Send the December invoices');
const held = make('held', 'Email the invoice draft');
const capture = make('capture', 'Ask Noor about the invoice', { node_type: 'activity', parent_id: null });
const finished = make('finished', 'Send the November invoices', { completed_at: '2026-02-01T10:00:00.000Z' });
const gone = make('gone', 'Try the invoice app', { deleted_at: '2026-02-02T10:00:00.000Z' });

const commands = {
  createActivity: vi.fn(async () => 'new'),
  createTask: vi.fn(async () => 'new'),
  checkOff: vi.fn(async () => undefined),
  uncheck: vi.fn(async () => undefined),
  restore: vi.fn(async () => undefined),
};
const detail = { open: vi.fn() };
const onCompleteCapture = vi.fn();

function show() {
  return render(
    createElement(
      'div',
      null,
      createElement(TasksCaptureForm, {
        targets: [],
        captureTargets: [],
        newProject: undefined,
        tree: state.tree as TreeIndex,
        activities: [],
        commands: commands as unknown as PrismsCommands,
        onExpandProject: () => undefined,
        timersApi: { activeBreak: null, requestClockIn: vi.fn() } as never,
        detail: detail as unknown as TaskDetailApi,
        onCompleteCapture,
      }),
      createElement('button', { 'data-testid': 'elsewhere' }, 'Elsewhere'),
    ),
  );
}

const bar = () => screen.getByTestId<HTMLInputElement>('activity-title');
const type = (value: string) => fireEvent.change(bar(), { target: { value } });
const key = (k: string) => fireEvent.keyDown(bar(), { key: k });
const rows = () => screen.queryAllByRole('option').map((r) => r.getAttribute('data-testid')!.replace('task-find-', ''));
const pickedRow = () => screen.queryAllByRole('option').find((r) => r.getAttribute('aria-selected') === 'true')?.getAttribute('data-testid') ?? null;
const panel = () => screen.queryByTestId('task-find');
const settle = () => act(() => void vi.advanceTimersByTime(FIND_OUT_MS + 10));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  state.tree = buildTreeIndex([ids.v, ids.r1, ids.p1, plumber, invoices, held, capture, finished]);
  state.deleted = [{ task: gone, projectId: ids.p1.id, projectTitle: 'P', deletedAt: gone.deleted_at }];
  state.blocked = [{ task: held, blockedBy: ['x'] }];
  vi.clearAllMocks();
  clearDrafts();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('capturing', () => {
  it('shows tasks like the title being typed, and Enter still captures', async () => {
    show();
    type('call the plumb');
    expect(panel()!.dataset['mode']).toBe('similar');
    expect(rows()).toEqual(['plumber']);
    expect(pickedRow()).toBeNull();
    expect(key('Enter')).toBe(true); // not taken: the form submits
    await act(async () => void fireEvent.submit(bar().form!));
    expect(commands.createActivity).toHaveBeenCalledWith(expect.objectContaining({ title: 'call the plumb' }));
    expect(detail.open).not.toHaveBeenCalled();
    expect(bar().value).toBe('');
  });

  it('↓ picks a match and Enter opens it; ↑ goes back to capturing', () => {
    show();
    type('call the plumb');
    key('ArrowDown');
    expect(pickedRow()).toBe('task-find-plumber');
    expect(bar().getAttribute('aria-activedescendant')).toBe(screen.getByTestId('task-find-plumber').id);
    key('ArrowUp');
    expect(pickedRow()).toBeNull();
    key('ArrowDown');
    act(() => bar().focus());
    expect(key('Enter')).toBe(false);
    expect(detail.open).toHaveBeenCalledWith('plumber', expect.any(Function));
    // the card has the keyboard until it closes
    expect(document.activeElement).not.toBe(bar());
    act(() => detail.open.mock.calls[0]![1]());
    expect(document.activeElement).toBe(bar());
  });

  it('stays quiet when nothing is close, and never lists deleted tasks', () => {
    show();
    type('buy new curtains');
    expect(panel()).toBeNull();
    type('try the invoice app');
    expect(rows()).not.toContain('gone');
  });

  it('a new task never shows up as its own duplicate while it is being made', async () => {
    let made: (id: string) => void = () => undefined;
    commands.createActivity.mockImplementationOnce(() => new Promise<string>((resolve) => (made = resolve)));
    show();
    type('call the plumb');
    fireEvent.submit(bar().form!);
    // it is in the store before the title clears
    state.tree = buildTreeIndex([ids.v, ids.r1, ids.p1, plumber, make('fresh', 'call the plumb')]);
    act(() => void vi.advanceTimersByTime(20)); // the panel is still fading
    fireEvent.blur(bar());
    expect(rows()).toEqual(['plumber']);
    settle();
    expect(panel()).toBeNull();
    await act(async () => made('fresh'));
    expect(bar().value).toBe('');
    expect(panel()).toBeNull();
  });
  it('a title kept from before asks nothing until it is typed in again', () => {
    keepDraft('tasks.capture', 'call the plumber');
    show();
    expect(bar().value).toBe('call the plumber');
    expect(panel()).toBeNull();
    type('call the plumber n');
    expect(rows()).toEqual(['plumber']);
  });

  it('Escape hides the matches and keeps the title', () => {
    show();
    type('call the plumb');
    key('Escape');
    settle();
    expect(panel()).toBeNull();
    expect(bar().value).toBe('call the plumb');
  });
});

describe('searching', () => {
  it('"/" in an empty bar searches every task: open, then done, then deleted', () => {
    show();
    type('/');
    expect(bar().value).toBe('');
    expect(panel()!.dataset['mode']).toBe('find');
    type('invoice');
    expect(rows().slice(-2)).toEqual(['finished', 'gone']);
    expect(rows().slice(0, 3).sort()).toEqual(['capture', 'held', 'invoices']);
    expect(pickedRow()).toBe(`task-find-${rows()[0]}`);
    expect([...screen.getByTestId('task-find-finished').querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['invoice']);
  });

  it('"/" inside a title, or pasted with more, is only text', () => {
    show();
    type('Fix a');
    type('Fix a/');
    expect(bar().value).toBe('Fix a/');
    type('');
    type('/usr/bin cleanup');
    expect(bar().value).toBe('/usr/bin cleanup');
    expect(panel()).toBeNull();
  });

  it('"/" pressed with no field focused searches too, even over a half-typed title', () => {
    show();
    type('half a thought');
    act(() => bar().blur());
    fireEvent.keyDown(document.body, { key: '/' });
    expect(bar().value).toBe('');
    expect(document.activeElement).toBe(bar());
    key('Escape');
    expect(bar().value).toBe('half a thought');
  });

  it('Enter opens the picked task and never captures', () => {
    show();
    type('/');
    type('plumber');
    expect(key('Enter')).toBe(false);
    expect(detail.open).toHaveBeenCalledWith('plumber', expect.any(Function));
    fireEvent.submit(bar().form!);
    expect(commands.createActivity).not.toHaveBeenCalled();
  });

  it('checks off, reopens, restores and hands a capture to its dialog from the row', () => {
    show();
    type('/');
    type('invoice');
    fireEvent.click(screen.getByTestId('task-find-check-invoices'));
    expect(commands.checkOff).toHaveBeenCalledWith('invoices');
    fireEvent.click(screen.getByTestId('task-find-reopen-finished'));
    expect(commands.uncheck).toHaveBeenCalledWith('finished');
    fireEvent.click(screen.getByTestId('task-find-restore-gone'));
    expect(commands.restore).toHaveBeenCalledWith('gone');
    fireEvent.click(screen.getByTestId('task-find-check-capture'));
    expect(onCompleteCapture).toHaveBeenCalledWith(expect.objectContaining({ id: 'capture' }));
    expect(screen.getByTestId<HTMLButtonElement>('task-find-check-held').disabled).toBe(true);
    expect(detail.open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('task-find-gone')); // a deleted task has no card to open
    expect(detail.open).not.toHaveBeenCalled();
  });

  it('nothing found offers to capture it, and the words come along', () => {
    show();
    type('/');
    type('new curtains');
    expect(screen.getByTestId('task-find-none').textContent).toContain('“new curtains”');
    fireEvent.click(screen.getByTestId('task-find-capture'));
    expect(bar().value).toBe('new curtains');
    settle();
    expect(panel()).toBeNull();
  });

  it('a press elsewhere closes it, a press in a dialog does not', () => {
    show();
    type('/');
    type('plumber');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const scrim = document.createElement('div'); // the dimmed page around it: a press there closes the dialog only
    scrim.className = 'px-scrim';
    scrim.append(dialog);
    document.body.append(scrim);
    fireEvent.mouseDown(dialog);
    fireEvent.mouseDown(scrim);
    expect(bar().value).toBe('plumber');
    scrim.remove();
    fireEvent.mouseDown(screen.getByTestId('elsewhere'));
    expect(bar().value).toBe('');
    settle();
    expect(panel()).toBeNull();
  });

  it('the magnifier opens it and turns into the way back', () => {
    show();
    fireEvent.click(screen.getByTestId('task-find-toggle'));
    expect(panel()!.dataset['mode']).toBe('find');
    expect(rows().length).toBeGreaterThan(0); // the newest ones, before anything is typed
    fireEvent.click(screen.getByTestId('task-find-toggle'));
    settle();
    expect(panel()).toBeNull();
  });

  it('draws a long list a few rows at a time, and the arrows reach past them', () => {
    state.tree = buildTreeIndex([ids.v, ids.r1, ids.p1, ...Array.from({ length: 60 }, (_, i) => make(`n${i}`, `Note ${i}`))]);
    show();
    type('/');
    type('note');
    expect(rows()).toHaveLength(14);
    expect(panel()!.textContent).toContain('60');
    for (let i = 0; i < 20; i++) key('ArrowDown');
    expect(rows().length).toBeGreaterThan(20);
    expect(screen.queryAllByRole('option').findIndex((r) => r.getAttribute('aria-selected') === 'true')).toBe(20);
    screen.getByTestId('task-find-list').scrollTop = 300;
    type('note 7');
    expect(screen.getByTestId('task-find-list').scrollTop).toBe(0);
    expect(pickedRow()).toBe(`task-find-${rows()[0]}`);
  });
});
