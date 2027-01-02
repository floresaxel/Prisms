// @vitest-environment jsdom
/**
 * Tasks' one bar (screens/Tasks.tsx TasksCaptureForm + components/TaskFind.tsx): it
 * captures, and searches every task only once its switch is on. What matches is
 * task-search.test.ts; here it is the bar's behaviour.
 */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTreeIndex, type Node, type TreeIndex } from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';

import { FIND_OUT_MS } from '../src/components/TaskFind';
import type { TaskDetailApi } from '../src/components/TaskDetail';
import { clearDrafts } from '../src/drafts';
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
        pickGroups: [],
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
const toggle = () => fireEvent.click(screen.getByTestId('task-find-toggle'));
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
  it('typing a title never searches, however close a task is, and Enter captures', async () => {
    show();
    type('call the plumber');
    expect(panel()).toBeNull();
    key('ArrowDown');
    expect(panel()).toBeNull();
    expect(key('Enter')).toBe(true); // not taken: the form submits
    await act(async () => void fireEvent.submit(bar().form!));
    expect(commands.createActivity).toHaveBeenCalledWith(expect.objectContaining({ title: 'call the plumber' }));
    expect(detail.open).not.toHaveBeenCalled();
    expect(bar().value).toBe('');
  });

  it('"/" is only text, in the bar or typed with no field focused', () => {
    show();
    type('/');
    expect(bar().value).toBe('/');
    expect(panel()).toBeNull();
    act(() => bar().blur());
    expect(fireEvent.keyDown(document.body, { key: '/' })).toBe(true); // left to the browser to type
    expect(document.activeElement).toBe(bar());
    expect(panel()).toBeNull();
  });
});
describe('searching', () => {
  it('lists every task: open, then done, then deleted', () => {
    show();
    toggle();
    expect(bar().value).toBe('');
    expect(panel()).not.toBeNull();
    type('invoice');
    expect(rows().slice(-2)).toEqual(['finished', 'gone']);
    expect(rows().slice(0, 3).sort()).toEqual(['capture', 'held', 'invoices']);
    expect(pickedRow()).toBe(`task-find-${rows()[0]}`);
    expect([...screen.getByTestId('task-find-finished').querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['invoice']);
  });

  it('Enter opens the picked task and never captures', () => {
    show();
    toggle();
    type('plumber');
    expect(bar().getAttribute('aria-activedescendant')).toBe(screen.getByTestId('task-find-plumber').id);
    expect(key('Enter')).toBe(false);
    expect(detail.open).toHaveBeenCalledWith('plumber', expect.any(Function));
    // the card has the keyboard until it closes
    expect(document.activeElement).not.toBe(bar());
    act(() => detail.open.mock.calls[0]![1]());
    expect(document.activeElement).toBe(bar());
    expect(bar().value).toBe('');
    fireEvent.submit(bar().form!);
    expect(commands.createActivity).not.toHaveBeenCalled();
  });

  it('a click that opens a task empties the bar, and the search stays on for the next one', () => {
    show();
    toggle();
    type('plumber');
    fireEvent.click(screen.getByTestId('task-find-plumber'));
    expect(detail.open).toHaveBeenCalledWith('plumber', expect.any(Function));
    expect(bar().value).toBe('');
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    cleanup();
    show(); // nor does the kept draft bring it back
    expect(bar().value).toBe('');
  });

  it('checks off, reopens, restores and hands a capture to its dialog from the row', () => {
    show();
    toggle();
    type('invoice');
    fireEvent.click(screen.getByTestId('task-find-check-invoices'));
    expect(commands.checkOff).toHaveBeenCalledWith('invoices');
    fireEvent.click(screen.getByTestId('task-find-reopen-finished'));
    expect(commands.uncheck).toHaveBeenCalledWith('finished');
    fireEvent.click(screen.getByTestId('task-find-restore-gone'));
    expect(commands.restore).toHaveBeenCalledWith('gone');
    fireEvent.click(screen.getByTestId('task-find-check-capture'));
    expect(onCompleteCapture).toHaveBeenCalledWith(expect.objectContaining({ id: 'capture' }), expect.any(Function));
    expect(screen.getByTestId<HTMLButtonElement>('task-find-check-held').disabled).toBe(true);
    expect(detail.open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('task-find-gone')); // a deleted task has no card to open
    expect(detail.open).not.toHaveBeenCalled();
  });

  it('nothing found offers to capture it, and the words come along', () => {
    show();
    toggle();
    type('new curtains');
    expect(screen.getByTestId('task-find-none').textContent).toContain('“new curtains”');
    fireEvent.click(screen.getByTestId('task-find-capture'));
    expect(bar().value).toBe('new curtains');
    settle();
    expect(panel()).toBeNull();
  });

  it('a press elsewhere closes it, a press in a dialog does not', () => {
    show();
    toggle();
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
    // the capture controls stay in place, inert: a real press on them lands on the form behind
    const controls = document.querySelector('.px-capture-side')!;
    expect(controls.hasAttribute('inert')).toBe(true);
    fireEvent.mouseDown(document.querySelector('.px-capture')!);
    settle();
    expect(panel()).toBeNull();
    expect(controls.hasAttribute('inert')).toBe(false);
    toggle();
    expect(panel()).not.toBeNull();
    fireEvent.mouseDown(screen.getByTestId('elsewhere'));
    expect(bar().value).toBe('plumber');
    settle();
    expect(panel()).toBeNull();
  });

  it('leaving the window goes back to capturing, unless a card is open over the search', () => {
    show();
    toggle();
    type('plumber');
    key('Enter'); // the card has the keyboard now
    fireEvent.blur(window);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    act(() => detail.open.mock.calls[0]![1]());
    fireEvent.blur(window);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(bar().value).toBe('');
    settle();
    expect(panel()).toBeNull();
  });

  it('the switch turns searching on and off, and the words stay in the bar', () => {
    show();
    const on = () => screen.getByRole('switch').getAttribute('aria-checked');
    type('half a thought');
    expect(on()).toBe('false');
    const field = screen.getByRole('switch');
    const solid = () => [...field.querySelectorAll('svg:not(.px-findsw-ghost)')];
    const icon = solid()[0];
    toggle();
    // one icon that changes shape, over a ghost of each: the pill covers the one in use
    expect(icon).toBeDefined();
    expect(solid()).toEqual([icon]);
    expect([...field.querySelectorAll('.px-findsw-ghost use')].map((u) => u.getAttribute('href'))).toEqual(['#i-list', '#i-search']);
    expect(on()).toBe('true');
    expect(bar().value).toBe('half a thought');
    expect(screen.getByTestId('task-find-none').textContent).toContain('“half a thought”'); // searched for at once
    expect(document.activeElement).toBe(bar());
    type('');
    expect(rows().length).toBeGreaterThan(0); // the newest ones, with nothing typed
    expect(pickedRow()).toBeNull();
    type('plumber');
    toggle();
    expect(on()).toBe('false');
    expect(bar().value).toBe('plumber');
    expect(document.activeElement).toBe(bar());
    settle();
    expect(panel()).toBeNull();
  });

  it('Capture comes out for words searched only once back to capturing, so the bar keeps its length', () => {
    show();
    const out = () => document.querySelector('.px-capture-go')!.classList.contains('px-capture-go--on');
    toggle();
    type('plumber');
    expect(out()).toBe(false);
    toggle();
    expect(out()).toBe(true);
    toggle();
    type('');
    expect(out()).toBe(true);
    toggle();
    expect(out()).toBe(false);
  });

  it('Escape goes back to capturing too', () => {
    show();
    toggle();
    type('plumber');
    key('Escape');
    expect(bar().value).toBe('plumber');
    settle();
    expect(panel()).toBeNull();
  });

  it('the switch stays when the title is long enough to show its limit', () => {
    show();
    type('x'.repeat(5000));
    expect(screen.getByTestId('activity-title-limit')).toBeTruthy();
    toggle();
    expect(panel()).not.toBeNull();
    expect(screen.queryByTestId('activity-title-limit')).toBeNull();
  });

  it('the arrows go round the list', () => {
    show();
    toggle();
    key('ArrowUp');
    expect(pickedRow()).toBe(`task-find-${rows().at(-1)}`);
    key('ArrowDown');
    expect(pickedRow()).toBe(`task-find-${rows()[0]}`);
  });
  it('draws a long list a few rows at a time, and the arrows reach past them', () => {
    state.tree = buildTreeIndex([ids.v, ids.r1, ids.p1, ...Array.from({ length: 60 }, (_, i) => make(`n${i}`, `Note ${i}`))]);
    show();
    toggle();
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
