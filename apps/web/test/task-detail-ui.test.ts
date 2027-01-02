// @vitest-environment jsdom
/**
 * Task details as a user meets them: a row opens the card when clicked anywhere
 * but its controls, and its title renames in place when the title itself is
 * clicked. In the card every field saves through its own verb — details,
 * dates, hours budget (minutes), location (spread into the attributes bag),
 * project (move, or promote for an Inbox capture), steps and dependencies.
 * `@prisms/ui` data hooks are mocked (no PowerSync runtime).
 */
import { createElement } from 'react';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildFactContext, sortOrderBetween, SYNC_ROW_DEFAULTS, type Edge, type FactContext, type Node, type NodeType, type TaskStep } from '@prisms/core';
import type { PromoteTarget, TaskTimeEntry } from '@prisms/ui';

import type { ActiveBreak } from '../src/break';
import { clearDrafts } from '../src/drafts';
import { markCompleted, markReopened } from '../src/row-exit';

const T0 = '2026-11-01T00:00:00.000Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;

let seq = 0;
function node(type: NodeType, title: string, parent: Node | null, extra: Partial<Node> = {}): Node {
  seq += 1;
  return {
    id: uuid(seq),
    user_id: uuid(0),
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    ...SYNC_ROW_DEFAULTS,
    parent_id: parent?.id ?? null,
    node_type: type,
    title,
    description: '',
    sort_order: `a${seq.toString().padStart(3, '0')}`,
    start_date: null,
    due_date: null,
    estimate_minutes: null,
    completed_at: null,
    completion_disposition: null,
    completed_in_block_id: null, ref_number: null, template_id: null, template_number: null,
    habit_id: null,
    attributes: {},
    ...extra,
  };
}
function edge(pred: Node, succ: Node): Edge {
  seq += 1;
  return { id: uuid(seq), user_id: uuid(0), created_at: T0, updated_at: T0, deleted_at: null, ...SYNC_ROW_DEFAULTS, predecessor_id: pred.id, successor_id: succ.id, edge_type: 'FS', lag_minutes: 0 };
}
function step(task: Node, title: string, sortOrder: string, done = false): TaskStep {
  seq += 1;
  return { id: uuid(seq), user_id: uuid(0), created_at: T0, updated_at: T0, deleted_at: null, ...SYNC_ROW_DEFAULTS, task_id: task.id, title, done, sort_order: sortOrder };
}

const state = {
  facts: null as unknown as FactContext,
  targets: [] as PromoteTarget[],
  steps: [] as TaskStep[],
  entries: [] as TaskTimeEntry[],
  timers: [] as { entry: { id: string; task_id: string }; task: Node | undefined; elapsedMs: number }[],
};
const commandFns = new Map<string, ReturnType<typeof vi.fn>>();
const command = (name: string) => {
  if (!commandFns.has(name)) commandFns.set(name, vi.fn(async () => undefined));
  return commandFns.get(name)!;
};
const commands = new Proxy({} as Record<string, unknown>, { get: (_t, p: string) => command(p) });

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  return {
    ...actual,
    useCommands: () => commands,
    useFactContext: () => state.facts,
    usePromoteTargets: () => state.targets,
    useNodeTree: () => state.facts.tree,
    useCoreData: () => ({ rows: { time_entries: [] } }),
    useTaskSteps: (taskId: string) => state.steps.filter((s) => s.task_id === taskId),
    useTaskTimeEntries: (taskId: string) => state.entries.filter((e) => e.task_id === taskId),
    useTaskProgress: () => ({ consumedMinutes: 45, estimateMinutes: 60, ratio: 0.75, percent: 75 }),
    useRunningTimers: () => ({ timers: state.timers, splitWays: state.timers.length }),
  };
});

// the card's Clock in / out go through the app's TimersProvider — stood in for here
const timersApi: { requestClockIn: ReturnType<typeof vi.fn>; clockOut: ReturnType<typeof vi.fn>; activeBreak: ActiveBreak | null } = {
  requestClockIn: vi.fn(),
  clockOut: vi.fn(async () => undefined),
  activeBreak: null,
};
vi.mock('../src/components/Timers', () => ({ useTimers: () => timersApi }));
// the card's Complete / Reopen tell the list animations (and their sounds) what is coming
vi.mock('../src/row-exit', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/row-exit')>()), markCompleted: vi.fn(), markReopened: vi.fn() }));

// The live markdown field is TipTap, which needs a real browser (the journal's tests
// mock it too; Playwright drives the real one). Here it never loads, so Details is the
// plain stand-in box — except where a test hands in `richField`, a textarea standing
// in for it that reports through the same props.
type RichProps = { value: string; onChange: (s: string) => void; onFocus?: () => void; onBlur?: () => void; onKeyDown?: (e: unknown) => void; revision?: number; testId: string };
const fieldLoad = vi.hoisted(() => ({ field: null as unknown, resolve: null as ((f: unknown) => void) | null }));
vi.mock('../src/components/markdown-field-loader', () => ({
  peekMarkdownField: () => fieldLoad.field,
  loadMarkdownField: () =>
    new Promise((resolve) => {
      fieldLoad.resolve = resolve;
    }),
}));
function RichStub({ value, onChange, onFocus, onBlur, onKeyDown, revision = 0, testId }: RichProps) {
  return createElement('textarea', {
    'data-testid': testId,
    'data-live': 'true',
    'data-revision': String(revision),
    value,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    onFocus,
    onBlur,
    onKeyDown,
  });
}

const { EditableTitle, TaskDetailProvider, useTaskDetail, hoursText, parseHours, stepMinutes } = await import('../src/components/TaskDetail');

// ── a small world: one vision › roadmap › two projects ──
let v: Node, r: Node, p1: Node, p2: Node, ms: Node, task: Node, other: Node, waitsFor: Node, finished: Node, capture: Node;
let link: Edge;

function world(extraTask: Partial<Node> = {}) {
  seq = 0;
  v = node('vision', 'Work', null);
  r = node('roadmap', 'Plan', v);
  p1 = node('project', 'Launch', r);
  p2 = node('project', 'Garden', r);
  ms = node('milestone', 'Beds', p2);
  task = node('task', 'Write the press release', p1, { estimate_minutes: 60, attributes: { color: 'teal' }, ...extraTask });
  other = node('task', 'Book the venue', p1);
  waitsFor = node('task', 'Pick a date', p1);
  finished = node('task', 'Old chore', p2, { completed_at: T0, completion_disposition: 'completed' });
  capture = node('activity', 'Buy stamps', null);
  link = edge(waitsFor, task); // the press release waits on picking a date
  state.facts = buildFactContext({ nodes: [v, r, p1, p2, ms, task, other, waitsFor, finished, capture], edges: [link] });
  state.targets = [
    { id: p1.id, title: p1.title, type: 'project' },
    { id: p2.id, title: p2.title, type: 'project' },
    { id: ms.id, title: ms.title, type: 'milestone' },
  ];
}

function Rows({ nodes }: { nodes: Node[] }) {
  const detail = useTaskDetail();
  return createElement(
    'ul',
    null,
    nodes.map((n) =>
      createElement(
        'li',
        { key: n.id, 'data-testid': `row-${n.id}`, ...detail.rowProps(n.id) },
        createElement('button', { 'data-testid': `check-${n.id}` }, '✓'),
        createElement('span', { 'data-testid': `meta-${n.id}` }, 'meta'),
        createElement(EditableTitle, { node: n, commands: commands as never }),
      ),
    ),
  );
}

const mount = (nodes: Node[] = [task]) =>
  render(createElement(TaskDetailProvider, { ctx: { userId: uuid(0), deviceId: 'd' } }, createElement(Rows, { nodes })));
const card = () => screen.queryByTestId('td-dialog');
const openCard = (n: Node = task) => fireEvent.click(screen.getByTestId(`meta-${n.id}`));
const input = (testId: string) => screen.getByTestId(testId) as HTMLInputElement;

beforeEach(() => {
  fieldLoad.field = null;
  fieldLoad.resolve = null;
  clearDrafts(); // kept field text outlives a card; each test starts from a clean page load
  commandFns.clear();
  state.entries = [];
  state.timers = [];
  timersApi.requestClockIn.mockClear();
  timersApi.clockOut.mockClear();
  world();
});
afterEach(cleanup);

describe('rows', () => {
  it('clicking the title renames in place — Enter saves, and no card opens', () => {
    mount();
    fireEvent.click(screen.getByTestId(`title-${task.id}`));
    const field = input(`title-input-${task.id}`);
    expect(field.value).toBe('Write the press release');
    fireEvent.change(field, { target: { value: '  Write the launch note ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(command('rename')).toHaveBeenCalledWith(task.id, 'Write the launch note');
    expect(card()).toBeNull();
    expect(screen.queryByTestId(`title-input-${task.id}`)).toBeNull();
  });

  it('Escape leaves the title as it was; an empty title is not saved', () => {
    mount();
    fireEvent.click(screen.getByTestId(`title-${task.id}`));
    fireEvent.change(input(`title-input-${task.id}`), { target: { value: 'Nope' } });
    fireEvent.keyDown(input(`title-input-${task.id}`), { key: 'Escape' });
    expect(screen.getByTestId(`title-${task.id}`).textContent).toBe('Write the press release');
    fireEvent.click(screen.getByTestId(`title-${task.id}`));
    fireEvent.change(input(`title-input-${task.id}`), { target: { value: '   ' } });
    fireEvent.blur(input(`title-input-${task.id}`));
    expect(command('rename')).not.toHaveBeenCalled();
  });

  it('a click anywhere else on the row opens the card; the row’s own buttons do not', () => {
    mount();
    fireEvent.click(screen.getByTestId(`check-${task.id}`));
    expect(card()).toBeNull();
    openCard();
    expect(card()?.dataset.task).toBe(task.id);
    expect(input('td-title').value).toBe('Write the press release');
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Task details: Write the press release');
  });

  it('a drag that ends on the row — off the title, or across its text — does not open the card', () => {
    mount();
    const row = screen.getByTestId(`row-${task.id}`);
    // pressed on the title, released on the row: the click lands on the row
    fireEvent.mouseDown(screen.getByTestId(`title-${task.id}`), { clientX: 10, clientY: 10 });
    fireEvent.click(row, { clientX: 60, clientY: 10 });
    expect(card()).toBeNull();
    // pressed and released on the row's text, but moved in between
    fireEvent.mouseDown(screen.getByTestId(`meta-${task.id}`), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByTestId(`meta-${task.id}`), { clientX: 30, clientY: 12 });
    expect(card()).toBeNull();
    // a click that leaves text selected in the row
    const range = document.createRange();
    range.selectNodeContents(screen.getByTestId(`meta-${task.id}`));
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.mouseDown(screen.getByTestId(`meta-${task.id}`), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByTestId(`meta-${task.id}`), { clientX: 10, clientY: 10 });
    expect(card()).toBeNull();
    // …and a plain click still opens it
    window.getSelection()!.removeAllRanges();
    fireEvent.mouseDown(screen.getByTestId(`meta-${task.id}`), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByTestId(`meta-${task.id}`), { clientX: 11, clientY: 10 });
    expect(card()).not.toBeNull();
  });

  it('a long press on the row does not open the card', () => {
    const now = vi.spyOn(performance, 'now');
    try {
      mount();
      const meta = screen.getByTestId(`meta-${task.id}`);
      now.mockReturnValue(1_000);
      fireEvent.mouseDown(meta, { clientX: 10, clientY: 10 });
      now.mockReturnValue(1_700); // held 0.7 s without moving
      fireEvent.click(meta, { clientX: 10, clientY: 10 });
      expect(card()).toBeNull();
    } finally {
      now.mockRestore();
    }
  });

  it('the title is selectable text: a drag, a hold or a selection over it neither renames nor opens the card', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    try {
      mount();
      const title = screen.getByTestId(`title-${task.id}`);
      expect(title.tagName).toBe('SPAN'); // a <button>'s text can't be drag-selected
      // dragged across its text
      fireEvent.mouseDown(title, { clientX: 10, clientY: 10 });
      fireEvent.click(title, { clientX: 60, clientY: 10 });
      // held
      fireEvent.mouseDown(title, { clientX: 10, clientY: 10 });
      now.mockReturnValue(1_700);
      fireEvent.click(title, { clientX: 10, clientY: 10 });
      // a click that leaves part of it selected (a double-click on a word, say)
      const range = document.createRange();
      range.setStart(title.firstChild!, 0);
      range.setEnd(title.firstChild!, 5);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      fireEvent.mouseDown(title, { clientX: 10, clientY: 10 });
      fireEvent.click(title, { clientX: 10, clientY: 10 });
      expect(screen.queryByTestId(`title-input-${task.id}`)).toBeNull();
      expect(card()).toBeNull();
      // …a plain click still renames
      window.getSelection()!.removeAllRanges();
      fireEvent.mouseDown(title, { clientX: 10, clientY: 10 });
      fireEvent.click(title, { clientX: 11, clientY: 10 });
      expect(screen.getByTestId(`title-input-${task.id}`)).not.toBeNull();
    } finally {
      now.mockRestore();
    }
  });

  it('the title editor is a wrapping text box; Enter/Space on the focused title opens it; a pasted line break becomes a space', () => {
    mount();
    const title = screen.getByTestId(`title-${task.id}`);
    expect(title.getAttribute('role')).toBe('button');
    fireEvent.keyDown(title, { key: 'Enter' });
    const field = screen.getByTestId(`title-input-${task.id}`) as HTMLTextAreaElement;
    expect(field.tagName).toBe('TEXTAREA');
    fireEvent.change(field, { target: { value: 'Write the\npress  release' } });
    expect(field.value).toBe('Write the press  release');
    expect(card()).toBeNull();
  });

  it('Enter on a focused row opens the card too', () => {
    mount();
    const row = screen.getByTestId(`row-${task.id}`);
    expect(row.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(card()).not.toBeNull();
  });
});

describe('clocking in and out from the card', () => {
  const runningOn = (n: Node) => ({ entry: { id: `entry-${n.id}`, task_id: n.id }, task: n, elapsedMs: 5000 });

  it('an open task offers Clock in, which asks the timers for it', () => {
    mount([other]);
    openCard(other);
    expect(screen.queryByTestId('td-running')).toBeNull();
    fireEvent.click(screen.getByTestId('td-clock-in'));
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(other.id, undefined);
  });

  it('a blocked task offers a forced clock in instead', () => {
    mount();
    openCard(); // `task` waits on an unfinished task
    expect(screen.getByTestId('td-clock-in').textContent).toContain('Force clock in');
    fireEvent.click(screen.getByTestId('td-clock-in'));
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(task.id, { force: true });
  });

  it('a task that is clocked in shows it, with a Clock out that stops that timer', () => {
    state.timers = [runningOn(other)];
    mount([other]);
    openCard(other);
    expect(screen.getByTestId('td-running')).toBeTruthy();
    expect(screen.queryByTestId('td-clock-in')).toBeNull();
    fireEvent.click(screen.getByTestId('td-clock-out'));
    expect(timersApi.clockOut).toHaveBeenCalledWith([state.timers[0]]);
  });

  it('Clock in is off at the timer limit; a done task and a capture have no clock at all', () => {
    state.timers = Array.from({ length: 5 }, (_, i) => runningOn(node('task', `Busy ${i}`, p1)));
    mount([other, finished, capture]);
    openCard(other);
    expect((screen.getByTestId('td-clock-in') as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    state.timers = [];
    mount([other, finished, capture]);
    openCard(finished);
    expect(screen.queryByTestId('td-clock-in')).toBeNull();
    cleanup();
    mount([other, finished, capture]);
    openCard(capture);
    expect(screen.queryByTestId('td-clock-in')).toBeNull();
  });

  it('Clock in is off on a break, and says why', () => {
    timersApi.activeBreak = { id: 'b', startedAt: Date.now(), minutes: 15, tasks: [], prompted: false };
    try {
      mount([other]);
      openCard(other);
      const btn = screen.getByTestId('td-clock-in') as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
      expect(btn.title).toMatch(/on a break/);
    } finally {
      timersApi.activeBreak = null;
    }
  });
});

describe('completing from the card', () => {
  it('an open task has Complete, which checks it off', () => {
    mount([other]);
    openCard(other);
    fireEvent.click(screen.getByTestId('td-complete'));
    expect(command('checkOff')).toHaveBeenCalledWith(other.id);
    expect(vi.mocked(markCompleted)).toHaveBeenCalledWith(other.id);
  });

  it('a blocked task cannot be completed until what it waits on is', () => {
    mount();
    openCard(); // `task` waits on an unfinished task
    expect((screen.getByTestId('td-complete') as HTMLButtonElement).disabled).toBe(true);
  });

  it('an Inbox capture completes as it is; a done task offers Reopen instead', () => {
    mount([other, finished, capture]);
    openCard(capture);
    fireEvent.click(screen.getByTestId('td-complete'));
    expect(command('checkOff')).toHaveBeenCalledWith(capture.id);
    cleanup();
    mount([other, finished, capture]);
    openCard(finished);
    expect(screen.queryByTestId('td-complete')).toBeNull();
    expect(screen.getByTestId('td-reopen')).toBeTruthy();
  });

  it('Reopen reopens it, with the ding as its done row behind the card drains (row-exit.ts)', () => {
    mount([other, finished]);
    openCard(finished);
    fireEvent.click(screen.getByTestId('td-reopen'));
    expect(vi.mocked(markReopened)).toHaveBeenCalledWith(finished.id);
    expect(command('uncheck')).toHaveBeenCalledWith(finished.id);
  });
});

describe('Details: live markdown', () => {
  it('is a plain box until the live field has loaded, then the live field with the same text', async () => {
    world({ description: '**Quote** the mayor' });
    mount();
    openCard();
    expect(input('td-details').dataset['live']).toBeUndefined(); // the stand-in
    expect(input('td-details').value).toBe('**Quote** the mayor');
    await act(async () => fieldLoad.resolve?.(RichStub));
    expect(input('td-details').dataset['live']).toBe('true');
    expect(input('td-details').value).toBe('**Quote** the mayor');
  });

  it('what is typed in the live field saves as markdown when it is left', () => {
    fieldLoad.field = RichStub; // loaded already (an earlier card fetched it)
    mount();
    openCard();
    const box = input('td-details');
    expect(box.dataset['live']).toBe('true');
    act(() => box.focus());
    fireEvent.change(box, { target: { value: '# Brief\n\n- _one_\n' } });
    fireEvent.blur(box);
    expect(command('setDescription')).toHaveBeenCalledWith(task.id, '# Brief\n\n- _one_');
  });

  it('never swaps under the caret: a focused plain box stays until it is left', async () => {
    mount();
    openCard();
    act(() => input('td-details').focus());
    fireEvent.change(input('td-details'), { target: { value: 'half a thou' } });
    await act(async () => fieldLoad.resolve?.(RichStub));
    expect(input('td-details').dataset['live']).toBeUndefined(); // still the box being typed in
    expect(document.activeElement).toBe(input('td-details'));
    fireEvent.blur(input('td-details'));
    expect(command('setDescription')).toHaveBeenCalledWith(task.id, 'half a thou');
    expect(input('td-details').dataset['live']).toBe('true');
  });

  it('Escape in the live field puts the stored text back and keeps the card open', () => {
    fieldLoad.field = RichStub;
    world({ description: 'Stored' });
    mount();
    openCard();
    const box = input('td-details');
    act(() => box.focus());
    fireEvent.change(box, { target: { value: 'Stored, then not' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(card()).not.toBeNull();
    expect(input('td-details').value).toBe('Stored');
    expect(input('td-details').dataset['revision']).toBe('1'); // tells the live field to show it
    fireEvent.blur(input('td-details'));
    expect(command('setDescription')).not.toHaveBeenCalled();
  });
});
describe('the card’s fields', () => {
  it('shows where the task lives, its budget and the time logged against it', () => {
    mount();
    openCard();
    const dlg = card()!;
    expect(dlg.textContent).toContain('Work › Plan › Launch');
    expect(screen.getByTestId('td-project').getAttribute('data-value')).toBe(p1.id);
    expect(input('td-hours').value).toBe('1');
    expect(screen.getByTestId('td-logged').textContent).toBe('45m logged (75% of duration)');
  });

  it('toggles the time log from the logged pill, emphasizing it while expanded so clicking again collapses it', () => {
    state.entries = [
      {
        id: uuid(900),
        user_id: uuid(0),
        created_at: T0,
        updated_at: T0,
        deleted_at: null,
        ...SYNC_ROW_DEFAULTS,
        task_id: task.id,
        time_block_id: null,
        started_at: '2026-11-01T14:00:00.000Z',
        ended_at: '2026-11-01T14:45:00.000Z',
        focus_factor: 1,
        loggedMinutes: 45,
        split: false,
      },
    ];
    mount();
    openCard();
    const logged = screen.getByTestId('td-logged');
    expect(logged.getAttribute('aria-expanded')).toBe('false');
    expect(logged.classList.contains('px-td-logged--open')).toBe(false);
    expect(screen.queryByTestId('td-timelog')).toBeNull();

    fireEvent.click(logged);
    expect(logged.getAttribute('aria-expanded')).toBe('true');
    expect(logged.classList.contains('px-td-logged--open')).toBe(true);
    expect(logged.getAttribute('title')).toBe('Collapse time log');
    const list = screen.getByTestId('td-timelog-list');
    expect(list.classList.contains('px-td-log')).toBe(true);
    expect(list.querySelectorAll('li, [role="listitem"]')).toHaveLength(1);

    fireEvent.click(logged);
    expect(logged.getAttribute('aria-expanded')).toBe('false');
    expect(logged.classList.contains('px-td-logged--open')).toBe(false);
    expect(screen.queryByTestId('td-timelog')).toBeNull();
  });

  it('is compact: only fields with a value show, the rest are "+" chips that add and focus them', () => {
    world({ estimate_minutes: null });
    mount([other]);
    openCard(other);
    for (const id of ['td-start', 'td-due', 'td-location', 'td-steps', 'td-deps']) expect(screen.queryByTestId(id)).toBeNull();
    // Details is the exception: always there, even empty, with no chip
    expect(input('td-details').value).toBe('');
    // the budget row shows anyway: time is logged against the task (the mock logs 45m)
    expect(screen.getByTestId('td-logged').textContent).toContain('45m logged');
    const chips = [...screen.getByTestId('td-adds').querySelectorAll('button')].map((b) => b.textContent);
    expect(chips).toEqual(['Start date', 'Expected by', 'Location', 'Steps', 'Dependencies']);

    fireEvent.click(screen.getByTestId('td-add-location'));
    expect(document.activeElement).toBe(screen.getByTestId('td-location'));
    expect(screen.queryByTestId('td-add-location')).toBeNull();
    fireEvent.click(screen.getByTestId('td-add-steps'));
    expect(document.activeElement).toBe(screen.getByTestId('td-step-add'));
  });

  it('shows the fields a task already has, with no chip for them', () => {
    world({ start_date: '2026-11-20', description: 'Quote the mayor.', attributes: { location: 'Studio B' } });
    mount();
    openCard();
    expect(input('td-start').value).toBe('2026-11-20');
    expect(input('td-details').value).toBe('Quote the mayor.');
    expect(input('td-location').value).toBe('Studio B');
    expect(screen.getByTestId('td-deps')).toBeTruthy(); // it waits on "Pick a date"
    const chips = [...screen.getByTestId('td-adds').querySelectorAll('button')].map((b) => b.textContent);
    expect(chips).toEqual(['Expected by', 'Steps']);
  });

  it('the title is a wrapping box but stays one line: a pasted line break becomes a space', () => {
    mount();
    openCard();
    expect(input('td-title').tagName).toBe('TEXTAREA');
    fireEvent.focus(input('td-title'));
    fireEvent.change(input('td-title'), { target: { value: 'Press release\r\nfor the mayor' } });
    expect(input('td-title').value).toBe('Press release for the mayor');
    fireEvent.blur(input('td-title'));
    expect(command('rename')).toHaveBeenCalledWith(task.id, 'Press release for the mayor');
  });

  it('title, details, dates, budget and location save through their verbs', () => {
    mount();
    openCard();
    for (const k of ['due', 'start', 'location']) fireEvent.click(screen.getByTestId(`td-add-${k}`));

    fireEvent.change(input('td-title'), { target: { value: 'Press release v2' } });
    fireEvent.keyDown(input('td-title'), { key: 'Enter' });
    fireEvent.blur(input('td-title'));
    expect(command('rename')).toHaveBeenCalledWith(task.id, 'Press release v2');

    fireEvent.focus(input('td-details'));
    fireEvent.change(input('td-details'), { target: { value: 'Quote the mayor.\n\n' } });
    fireEvent.blur(input('td-details'));
    expect(command('setDescription')).toHaveBeenCalledWith(task.id, 'Quote the mayor.');

    fireEvent.change(input('td-due'), { target: { value: '2026-12-01' } });
    expect(command('setDates')).toHaveBeenCalledWith(task.id, { dueDate: '2026-12-01' });
    fireEvent.change(input('td-start'), { target: { value: '2026-11-20' } });
    expect(command('setDates')).toHaveBeenCalledWith(task.id, { startDate: '2026-11-20' });

    fireEvent.change(input('td-hours'), { target: { value: '2.5' } });
    fireEvent.blur(input('td-hours'));
    expect(command('setEstimate')).toHaveBeenCalledWith(task.id, 150);

    // location rides in the attributes bag — the other keys are carried over
    fireEvent.change(input('td-location'), { target: { value: ' Studio B ' } });
    fireEvent.blur(input('td-location'));
    expect(command('setNodeAttributes')).toHaveBeenCalledWith(task.id, { color: 'teal', location: 'Studio B' });
  });

  it('the duration arrows step by the Agenda snap grid, from zero, and clear at zero', () => {
    world({ estimate_minutes: null });
    mount();
    openCard();
    expect((screen.getByTestId('td-hours-down') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('td-hours-up')); // 0 → 15 (the default grid)
    expect(command('setEstimate')).toHaveBeenLastCalledWith(task.id, 15);
    expect(input('td-hours').value).toBe('0.25');
    fireEvent.click(screen.getByTestId('td-hours-up'));
    expect(command('setEstimate')).toHaveBeenLastCalledWith(task.id, 30);
    fireEvent.click(screen.getByTestId('td-hours-down'));
    fireEvent.click(screen.getByTestId('td-hours-down')); // back to nothing
    expect(command('setEstimate')).toHaveBeenLastCalledWith(task.id, null);
    expect(input('td-hours').value).toBe('');

    // ↑ / ↓ in the field do the same
    fireEvent.keyDown(input('td-hours'), { key: 'ArrowUp' });
    expect(command('setEstimate')).toHaveBeenLastCalledWith(task.id, 15);
  });

  it('the arrows follow the snap chosen in Settings', () => {
    vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'prisms.agenda.snap' ? '30' : null), setItem() {}, removeItem() {} });
    try {
      mount();
      openCard(); // 1h → 1h30
      fireEvent.click(screen.getByTestId('td-hours-up'));
      expect(command('setEstimate')).toHaveBeenLastCalledWith(task.id, 90);
      expect(input('td-hours').value).toBe('1.5');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a budget that is not a number puts the stored hours back', () => {
    mount();
    openCard();
    fireEvent.change(input('td-hours'), { target: { value: 'lots' } });
    fireEvent.blur(input('td-hours'));
    expect(command('setEstimate')).not.toHaveBeenCalled();
    expect(input('td-hours').value).toBe('1');
  });

  it('clearing a set location removes the key; clearing a date sends null', () => {
    world({ attributes: { color: 'teal', location: 'Studio B' }, due_date: '2026-12-01' });
    mount();
    openCard();
    expect(input('td-location').value).toBe('Studio B');
    fireEvent.change(input('td-location'), { target: { value: '' } });
    fireEvent.blur(input('td-location'));
    expect(command('setNodeAttributes')).toHaveBeenCalledWith(task.id, { color: 'teal' });
    fireEvent.click(screen.getByTestId('td-due-remove'));
    expect(command('setDates')).toHaveBeenCalledWith(task.id, { dueDate: null });
  });

  it('an open time log moves the running session on each minute', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    try {
      state.entries = [{ id: 'e1', task_id: task.id, time_block_id: null, started_at: '2026-11-20T11:59:00.000Z', ended_at: null, focus_factor: null, loggedMinutes: 0, countedMinutes: null, split: false } as unknown as TaskTimeEntry];
      mount();
      openCard();
      fireEvent.click(screen.getByTestId('td-logged'));
      const row = () => screen.getByTestId('td-log-e1').textContent;
      expect(row()).toContain('1m');
      act(() => void vi.advanceTimersByTime(3 * 60_000));
      expect(row()).toContain('4m');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a start date or expected-by date added from its chip starts as today', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    try {
      mount();
      openCard();
      fireEvent.click(screen.getByTestId('td-add-start'));
      expect(command('setDates')).toHaveBeenLastCalledWith(task.id, { startDate: '2026-11-20' });
      fireEvent.click(screen.getByTestId('td-add-due'));
      expect(command('setDates')).toHaveBeenLastCalledWith(task.id, { dueDate: '2026-11-20' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('each added field can be removed: its value is cleared and its chip comes back', () => {
    world({ start_date: '2026-11-20', due_date: '2026-12-01', attributes: { color: 'teal', location: 'Studio B' } });
    mount();
    openCard();

    fireEvent.click(screen.getByTestId('td-start-remove'));
    expect(command('setDates')).toHaveBeenCalledWith(task.id, { startDate: null });
    expect(screen.queryByTestId('td-start')).toBeNull();
    expect(screen.getByTestId('td-add-start')).toBeTruthy();

    fireEvent.click(screen.getByTestId('td-due-remove'));
    expect(command('setDates')).toHaveBeenCalledWith(task.id, { dueDate: null });
    expect(screen.queryByTestId('td-due')).toBeNull();

    fireEvent.click(screen.getByTestId('td-location-remove'));
    expect(command('setNodeAttributes')).toHaveBeenCalledWith(task.id, { color: 'teal' });
    expect(screen.queryByTestId('td-location')).toBeNull();
  });

  it('removing steps or dependencies asks first when they hold items, and not when empty', () => {
    // the press release waits on "Pick a date": one dependency
    mount();
    openCard();
    fireEvent.click(screen.getByTestId('td-deps-remove'));
    expect(command('deleteEdge')).not.toHaveBeenCalled(); // asked, not done
    fireEvent.click(screen.getByTestId('td-deps-remove-confirm'));
    expect(command('deleteEdge')).toHaveBeenCalledWith(link.id);
    expect(screen.queryByTestId('td-deps')).toBeNull();

    // an empty steps section just goes
    fireEvent.click(screen.getByTestId('td-add-steps'));
    fireEvent.click(screen.getByTestId('td-steps-remove'));
    expect(screen.queryByTestId('td-steps')).toBeNull();
  });

  it('warns when the expected completion comes before the start', () => {
    world({ start_date: '2026-12-05', due_date: '2026-12-01' });
    mount();
    openCard();
    expect(screen.getByTestId('td-dates-warn').textContent).toBe('ends before it starts');
  });
});

describe('details mark', () => {
  it('a notebook icon follows the title only when the task has details', () => {
    const plain = node('task', 'No notes here', p1);
    const noted = node('task', 'Has notes', p1, { description: 'Quote the mayor.' });
    const blank = node('task', 'Whitespace only', p1, { description: '   \n ' });
    mount([plain, noted, blank]);
    expect(screen.queryByTestId(`has-details-${plain.id}`)).toBeNull();
    expect(screen.queryByTestId(`has-details-${blank.id}`)).toBeNull();
    const mark = screen.getByTestId(`has-details-${noted.id}`);
    // right after the title button, in the same row
    expect(screen.getByTestId(`title-${noted.id}`).nextElementSibling).toBe(mark);
  });
});

describe('project', () => {
  /** Opens the project picker and clicks one of its rows. */
  const choose = (id: string) => {
    fireEvent.click(screen.getByTestId('td-project'));
    fireEvent.click(screen.getByTestId(`td-project-opt-${id}`));
  };

  it('a task moves to the end of the chosen project', () => {
    mount();
    openCard();
    const last = state.facts.tree.childrenByParent.get(p2.id)!.at(-1)!;
    choose(p2.id);
    expect(command('moveNode')).toHaveBeenCalledWith(task.id, p2.id, sortOrderBetween(last.sort_order, null));
  });

  it('milestones come under their project', () => {
    mount();
    openCard();
    fireEvent.click(screen.getByTestId('td-project'));
    const options = within(screen.getByRole('listbox', { name: 'Project' }))
      .getAllByRole('option')
      .map((o) => o.querySelector('.px-sel-opt-name')!.textContent);
    expect(options).toEqual(['Launch', 'Garden', 'Beds']);
  });

  it('offers a new project under a roadmap, and a task moves into it', async () => {
    mount();
    openCard();
    command('createProject').mockResolvedValue(uuid(999));
    fireEvent.click(screen.getByTestId('td-project'));
    fireEvent.click(screen.getByTestId('td-project-new-open'));
    fireEvent.change(screen.getByTestId('td-project-new-name'), { target: { value: 'Brand refresh' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('td-project-new-create'));
    });
    const last = state.facts.tree.childrenByParent.get(r.id)!.at(-1)!;
    expect(command('createProject')).toHaveBeenCalledWith({ roadmapId: r.id, title: 'Brand refresh', sortOrder: sortOrderBetween(last.sort_order, null) });
    expect(command('moveNode')).toHaveBeenCalledWith(task.id, uuid(999), expect.any(String));
  });

  it('an Inbox capture is promoted into it, and has no steps or dependencies until then', () => {
    mount([capture]);
    openCard(capture);
    expect(card()!.querySelector('.px-td-kind')!.textContent).toBe('Unassigned');
    expect(screen.getByTestId('td-project').textContent).toContain('Assign to project');
    expect(screen.getByTestId('td-capture-hint')).toBeTruthy();
    expect(screen.queryByTestId('td-steps')).toBeNull();
    expect(screen.queryByTestId('td-deps')).toBeNull();
    expect(screen.queryByTestId('td-add-steps')).toBeNull();
    expect(screen.queryByTestId('td-add-deps')).toBeNull();
    // no start date or duration either — only what a project-less item can carry
    expect(screen.queryByTestId('td-add-start')).toBeNull();
    expect(screen.queryByTestId('td-add-hours')).toBeNull();
    const chips = [...screen.getByTestId('td-adds').querySelectorAll('button')].map((b) => b.textContent);
    expect(chips).toEqual(['Expected by', 'Location']);
    choose(p1.id);
    expect(command('promoteActivity')).toHaveBeenCalledWith(capture.id, { parentId: p1.id });
  });
});

describe('steps', () => {
  it('add on Enter, toggle, rename, reorder and remove', () => {
    const s1 = step(task, 'Outline', 'a1');
    const s2 = step(task, 'Draft', 'a2', true);
    state.steps = [s1, s2];
    mount();
    openCard();
    const steps = screen.getByTestId('td-steps');
    expect(steps.textContent).toContain('1 of 2'); // folded: how far along it is
    expect(screen.queryByTestId('td-step-add')).toBeNull();
    fireEvent.click(screen.getByTestId('td-steps-toggle'));

    fireEvent.change(input('td-step-add'), { target: { value: 'Proofread' } });
    fireEvent.keyDown(input('td-step-add'), { key: 'Enter' });
    expect(command('addStep')).toHaveBeenCalledWith({ taskId: task.id, title: 'Proofread', sortOrder: sortOrderBetween('a2', null) });
    expect(input('td-step-add').value).toBe('');

    const row1 = within(screen.getByTestId(`td-step-${s1.id}`));
    fireEvent.click(row1.getByRole('button', { name: 'Mark “Outline” done' }));
    expect(command('toggleStep')).toHaveBeenCalledWith(s1.id, true);

    fireEvent.click(row1.getByRole('button', { name: 'Move step down' }));
    expect(command('reorderStep')).toHaveBeenCalledWith(s1.id, sortOrderBetween('a2', null));
    expect((row1.getByRole('button', { name: 'Move step up' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(row1.getByRole('button', { name: 'Outline' }));
    const rename = row1.getByRole('textbox', { name: 'Step title' });
    fireEvent.change(rename, { target: { value: 'Outline it' } });
    fireEvent.keyDown(rename, { key: 'Enter' });
    expect(command('renameStep')).toHaveBeenCalledWith(s1.id, 'Outline it');

    fireEvent.click(within(screen.getByTestId(`td-step-${s2.id}`)).getByRole('button', { name: 'Remove step “Draft”' }));
    expect(command('removeStep')).toHaveBeenCalledWith(s2.id);
  });

  it('a done task’s steps are frozen', () => {
    world({ completed_at: T0, completion_disposition: 'completed' });
    state.steps = [step(task, 'Outline', 'a1')];
    mount();
    openCard();
    fireEvent.click(screen.getByTestId('td-steps-toggle'));
    expect(screen.queryByTestId('td-step-add')).toBeNull();
    expect(screen.getByTestId('td-steps').textContent).toContain('frozen');
    expect(screen.getByTestId('td-status').textContent).toContain('done');
  });
});

describe('dependencies', () => {
  const optionIds = (testId: string) => [...(screen.getByTestId(testId) as HTMLSelectElement).options].map((o) => o.value).filter((v) => v !== '');

  it('lists what the task waits on, and offers only links that keep the graph acyclic', () => {
    mount();
    openCard();
    // folded: it says what holds the task up
    expect(screen.getByTestId('td-deps').textContent).toContain('waiting on Pick a date');
    expect(screen.queryByTestId(`td-dep-${link.id}`)).toBeNull();
    fireEvent.click(screen.getByTestId('td-deps-toggle'));
    expect(screen.getByTestId(`td-dep-${link.id}`).textContent).toContain('Pick a date');
    // waits on: not itself, not the already-linked task, not a done task
    expect(optionIds('td-dep-add-before')).toEqual([other.id]);
    // blocks: "Pick a date" would close a cycle (it already comes first)
    expect(optionIds('td-dep-add-after')).toEqual([other.id]);
  });

  it('links and unlinks', () => {
    mount();
    openCard();
    fireEvent.click(screen.getByTestId('td-deps-toggle'));
    fireEvent.change(input('td-dep-add-before'), { target: { value: other.id } });
    expect(command('createEdge')).toHaveBeenCalledWith({ predecessorId: other.id, successorId: task.id });
    fireEvent.change(input('td-dep-add-after'), { target: { value: other.id } });
    expect(command('createEdge')).toHaveBeenCalledWith({ predecessorId: task.id, successorId: other.id });
    fireEvent.click(screen.getByRole('button', { name: 'Remove dependency on “Pick a date”' }));
    expect(command('deleteEdge')).toHaveBeenCalledWith(link.id);
  });

  it('a linked task opens in the same card', () => {
    mount();
    openCard();
    fireEvent.click(screen.getByTestId('td-deps-toggle'));
    fireEvent.click(within(screen.getByTestId(`td-dep-${link.id}`)).getByRole('button', { name: 'Pick a date' }));
    expect(card()?.dataset.task).toBe(waitsFor.id);
    expect(input('td-title').value).toBe('Pick a date');
    // and from there, the press release is what it blocks
    expect(screen.getByTestId('td-deps').textContent).toContain('waits on 0, blocks 1');
    fireEvent.click(screen.getByTestId('td-deps-toggle'));
    expect(card()!.textContent).toContain('Write the press release');
  });
});

describe('closing', () => {
  it('Done keeps an edit that is still in its field', () => {
    mount();
    openCard();
    fireEvent.click(screen.getByTestId('td-add-location'));
    const loc = input('td-location');
    act(() => loc.focus());
    fireEvent.change(loc, { target: { value: 'Studio C' } });
    fireEvent.click(screen.getByTestId('td-done'));
    expect(command('setNodeAttributes')).toHaveBeenCalledWith(task.id, { color: 'teal', location: 'Studio C' });
    expect(card()).toBeNull();
  });

  it('Escape in a field with unsaved text reverts it and keeps the card; Escape again closes', () => {
    mount();
    openCard();
    fireEvent.click(screen.getByTestId('td-add-location'));
    const loc = input('td-location');
    act(() => loc.focus());
    fireEvent.change(loc, { target: { value: 'Studio C' } });
    fireEvent.keyDown(loc, { key: 'Escape' });
    expect(card()).not.toBeNull();
    expect(loc.value).toBe('');
    fireEvent.keyDown(loc, { key: 'Escape' });
    expect(card()).toBeNull();
    expect(command('setNodeAttributes')).not.toHaveBeenCalled();
  });

  it('half-typed text is still there when the card is opened again', () => {
    world({ estimate_minutes: null });
    mount([other]);
    openCard(other);
    // a step not yet added, and details not yet blurred out of their field
    fireEvent.click(screen.getByTestId('td-add-steps'));
    fireEvent.change(input('td-step-add'), { target: { value: 'Proofre' } });
    const details = input('td-details');
    act(() => details.focus());
    fireEvent.change(details, { target: { value: 'Quote the may' } });
    // the card goes away without a blur reaching the fields (as when the page is left)
    cleanup();
    expect(command('setDescription')).not.toHaveBeenCalled();

    world({ estimate_minutes: null });
    mount([other]);
    openCard(other);
    expect(input('td-details').value).toBe('Quote the may');
    // the Steps section is open on its own, so the half-typed step is not hidden behind a chip
    expect(input('td-step-add').value).toBe('Proofre');
    // finishing the sentence saves it as any edit does
    act(() => input('td-details').focus());
    fireEvent.change(input('td-details'), { target: { value: 'Quote the mayor.' } });
    fireEvent.blur(input('td-details'));
    expect(command('setDescription')).toHaveBeenCalledWith(other.id, 'Quote the mayor.');
  });

  it('a draft the stored text has caught up with is not restored over later changes', () => {
    mount();
    openCard();
    act(() => input('td-details').focus());
    fireEvent.change(input('td-details'), { target: { value: 'Same as stored later' } });
    cleanup();
    // the text reached the task by another route (or a save landed after the card went)
    world({ description: 'Same as stored later' });
    mount();
    openCard();
    expect(input('td-details').value).toBe('Same as stored later');
    cleanup();
    // …so it is no longer a draft: a later change from elsewhere shows, not the old text
    world({ description: 'Edited on another device' });
    mount();
    openCard();
    expect(input('td-details').value).toBe('Edited on another device');
  });

  it('Delete asks once, then soft-deletes and closes', async () => {
    mount();
    openCard();
    fireEvent.click(screen.getByTestId('td-delete'));
    expect(command('softDelete')).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByTestId('td-delete-confirm')));
    expect(command('softDelete')).toHaveBeenCalledWith(task.id);
    expect(card()).toBeNull();
  });

  it('a refused save shows in the card', async () => {
    command('setEstimate').mockRejectedValueOnce(Object.assign(new Error('nope'), { code: 'E_DONE_IMMUTABLE' }));
    mount();
    openCard();
    fireEvent.change(input('td-hours'), { target: { value: '3' } });
    await act(async () => fireEvent.blur(input('td-hours')));
    expect(screen.getByTestId('td-error').textContent).toContain('already done');
  });

  it('toggles universal pin (outline pentagon -> double pentagon) via setNodeAttributes', async () => {
    world({ attributes: { location: 'Studio' } });
    mount();
    openCard();

    const pinBtn = screen.getByTestId('td-pin');
    expect(pinBtn.getAttribute('aria-pressed')).toBe('false');
    expect(pinBtn.querySelector('use')?.getAttribute('href')).toBe('#i-pentagon');

    await act(async () => fireEvent.click(pinBtn));
    expect(command('setNodeAttributes')).toHaveBeenCalledWith(task.id, { location: 'Studio', pinned: true });
  });

  it('the colour circle opens the palette; a pick is saved with the other attributes and shuts it', async () => {
    world({ attributes: { location: 'Studio' } });
    mount();
    openCard();

    const circle = screen.getByTestId('td-color');
    expect(circle.getAttribute('aria-label')).toBe('Colour: Auto');
    expect(screen.queryByTestId('td-color-pop')).toBeNull();
    fireEvent.click(circle);
    expect(screen.getByTestId('td-color-auto').getAttribute('aria-checked')).toBe('true');
    await act(async () => fireEvent.click(screen.getByTestId('td-color-rose')));
    expect(command('setNodeAttributes')).toHaveBeenCalledWith(task.id, { location: 'Studio', agenda_color: 'rose' });
    expect(screen.queryByTestId('td-color-pop')).toBeNull();
    expect(card()).not.toBeNull();
  });

  it('the circle wears the picked colour, Auto drops it, and Escape shuts only the palette', async () => {
    world({ attributes: { location: 'Studio', agenda_color: 'rose' } });
    mount();
    openCard();

    const circle = screen.getByTestId('td-color');
    expect(circle.getAttribute('aria-label')).toBe('Colour: Rose');
    fireEvent.click(circle);
    const rose = screen.getByTestId('td-color-rose');
    expect(rose.getAttribute('aria-checked')).toBe('true');
    expect((circle.firstElementChild as HTMLElement).style.background).toBe(rose.style.background);
    fireEvent.keyDown(rose, { key: 'Escape' });
    expect(screen.queryByTestId('td-color-pop')).toBeNull();
    expect(card()).not.toBeNull();

    fireEvent.click(circle);
    await act(async () => fireEvent.click(screen.getByTestId('td-color-auto')));
    expect(command('setNodeAttributes')).toHaveBeenCalledWith(task.id, { location: 'Studio' });
  });

  it('a pinned task wears the double pentagon on its pin button', () => {
    world({ attributes: { pinned: true } });
    mount();
    openCard();
    const pinBtn = screen.getByTestId('td-pin');
    expect(pinBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pinBtn.querySelector('use')?.getAttribute('href')).toBe('#i-pinned');
  });
});

describe('hours ↔ minutes', () => {
  it('formats and parses the budget', () => {
    expect(hoursText(null)).toBe('');
    expect(hoursText(90)).toBe('1.5');
    expect(hoursText(100)).toBe('1.67');
    expect(parseHours('')).toBeNull();
    expect(parseHours('1,5')).toBe(90);
    expect(parseHours('0')).toBeNull();
    expect(parseHours('-1')).toBeUndefined();
    expect(parseHours('soon')).toBeUndefined();
  });

  it('steps to the next multiple of the grid, never below zero', () => {
    expect(stepMinutes(null, 1, 15)).toBe(15);
    expect(stepMinutes(60, 1, 15)).toBe(75);
    expect(stepMinutes(70, 1, 15)).toBe(75); // off-grid values land on the grid
    expect(stepMinutes(70, -1, 15)).toBe(60);
    expect(stepMinutes(15, -1, 15)).toBeNull();
    expect(stepMinutes(10, -1, 15)).toBeNull();
    expect(stepMinutes(null, -1, 15)).toBeNull();
    expect(stepMinutes(60, 1, 60)).toBe(120);
  });
});

describe('the task ID', () => {
  const idOf = (extra: Partial<Node>) => {
    world(extra);
    mount();
    openCard();
    const text = screen.getByTestId('td-ref').textContent;
    cleanup();
    return text;
  };
  it('shows on the card, with its template’s number when it is from one', () => {
    expect(idOf({ ref_number: 143 })).toBe('#143');
    expect(idOf({ ref_number: 144, template_number: 3 })).toBe('#T3-144');
    expect(idOf({ ref_number: null })).toBe('#–'); // not synced yet
  });
});
