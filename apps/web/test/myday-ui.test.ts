// @vitest-environment jsdom
/**
 * The My Day screen: its lists and filters, one question at a time, what a press on a row
 * writes and what its Undo puts back, the keyboard, and the second clock (which moves the
 * running timer's own readout and nothing else). The data hooks are mocked; the rules under
 * them have tests of their own (myday-page.test.ts).
 */
import { createElement } from 'react';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildFactContext, SYNC_ROW_DEFAULTS, type FactContext, type Node, type NodeType } from '@prisms/core';
import type { AgendaBlock, MyDayItem } from '@prisms/ui';

import { installMemoryStorage } from './util/memory-storage';

const NOW = '2026-12-21T15:42:00.000Z'; // Monday, 10:42 in New York
const NY = 'America/New_York';
const TODAY = '2026-12-21';

const { state, commands, timersApi, counts } = vi.hoisted(() => {
  const calls: Record<string, ReturnType<typeof import('vitest').vi.fn>> = {};
  return {
    counts: { lists: 0, titles: 0 },
    state: { facts: null as unknown, available: [] as unknown[], blocked: [] as unknown[], captures: [] as unknown[], done: [] as unknown[], timers: [] as unknown[], blocks: [] as unknown[], tasks: [] as unknown[], entries: [] as unknown[], steps: new Map(), reviews: [] as unknown[], long: new Map() },
    commands: calls as unknown as Record<string, ReturnType<typeof import('vitest').vi.fn>>,
    timersApi: { requestClockIn: null as never, clockOut: null as never, takeBreak: null as never, resumeFromBreak: null as never, endBreak: null as never, activeBreak: null as unknown } as Record<string, unknown>,
  };
});
const cmds = new Proxy({} as Record<string, unknown>, { get: (_t, name: string) => (commands[name] ??= vi.fn(async () => 'new-id')) });

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const none: never[] = [];
  const logged = new Map();
  const settings = { reservedHours: [{ start: 18 * 60 + 30, end: 8 * 60 }], dayResetHour: 4, timezone: 'America/New_York' };
  return {
    ...actual,
    useFactContext: () => state.facts,
    useNodeTree: () => (state.facts as FactContext).tree,
    useCommands: () => cmds,
    useIsHydrated: () => true,
    useRunningTimers: () => ({ timers: state.timers, splitWays: state.timers.length }),
    useMyDayAvailable: () => state.available,
    useBlockedTasks: () => state.blocked,
    useDoneToday: () => state.done,
    useAgenda: () => ({ blocks: state.blocks, entries: state.entries, todo: none, allTasks: state.tasks }),
    useLoggedTimeByDay: () => ({ today: '2026-12-21', days: [{ date: '2026-12-21', totalMinutes: 125, projects: none }] }),
    useTaskLoggedMinutes: () => logged,
    useTaskProgress: () => ({ consumedMinutes: 29, estimateMinutes: 45, ratio: 0.6, percent: 60 }),
    useTaskStepsByTask: () => state.steps,
    useActivityInbox: () => state.captures,
    useUserSettings: () => settings,
    usePromoteTargets: () => none,
    useReviewInbox: () => state.reviews,
    useLongSessions: () => state.long,
  };
});
vi.mock('../src/myday-lists', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/myday-lists')>();
  return { ...actual, buildMyDayLists: (...a: Parameters<typeof actual.buildMyDayLists>) => ((counts.lists += 1), actual.buildMyDayLists(...a)) };
});
vi.mock('../src/components/Timers', () => ({ useTimers: () => timersApi }));
vi.mock('../src/components/TaskDetail', () => {
  const detail = { open: vi.fn(), rowProps: () => ({}) };
  return {
    EditableText: ({ value }: { value: string }) => createElement('span', null, value),
    EditableTitle: ({ node }: { node: Node }) => createElement('span', { 'data-testid': `title-${node.id}` }, node.title),
    useTaskDetail: () => detail,
  };
});
vi.mock('../src/components/DetailsMark', () => ({ DetailsMark: () => ((counts.titles += 1), null) }));
vi.mock('../src/components/DayHabits', () => ({ DayHabits: () => null }));
vi.mock('../src/recent-projects', () => {
  const last = new Map();
  return { useLastClockInByTask: () => last };
});
vi.mock('../src/project-pick-groups', async (importOriginal) => {
  const none: never[] = [];
  return { ...(await importOriginal<typeof import('../src/project-pick-groups')>()), useProjectPickGroups: () => none };
});

const { MyDay } = await import('../src/screens/MyDay');

let seq = 0;
const node = (type: NodeType, title: string, parent: Node | null, extra: Partial<Node> = {}): Node =>
  ({ id: `00000000-0000-4000-8000-${(++seq).toString().padStart(12, '0')}`, user_id: 'u', created_at: `2026-12-01T00:00:${String(seq % 60).padStart(2, '0')}.000Z`, updated_at: NOW, deleted_at: null, ...SYNC_ROW_DEFAULTS, parent_id: parent?.id ?? null, node_type: type, title, description: '', sort_order: `a${seq}1`, start_date: null, due_date: null, estimate_minutes: 30, completed_at: null, completion_disposition: null, completed_in_block_id: null, ref_number: null, template_id: null, template_number: null, habit_id: null, attributes: {}, ...extra }) as Node;
const item = (task: Node, project: Node): MyDayItem =>
  ({ task, projectId: project.id, projectTitle: project.title, priority: null, rank: null, status: 'available', scheduled: false, committedBlockId: null, unverified: [], minutesLeftInTask: null, progress: { estimateMinutes: task.estimate_minutes, consumedMinutes: 0, ratio: 0, percent: 0 } }) as MyDayItem;
const at = (h: number, m = 0) => Date.parse('2026-12-21T05:00:00.000Z') + (h * 60 + m) * 60_000; // (midnight in New York)
const block = (id: string, taskId: string | null, from: number, minutes: number, extra: object = {}): AgendaBlock =>
  ({ id, taskId, blockKind: taskId ? 'task' : 'timeblock', title: id, note: '', blocksOthers: false, plannedMinutes: null, allDay: false, color: null, startsAt: from, endsAt: from + minutes * 60_000, status: 'committed', anchored: false, superseded: false, ...extra }) as unknown as AgendaBlock;

let t: Record<'soon' | 'late' | 'due' | 'loose' | 'big' | 'held' | 'capture', Node>;
let project: Node;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  installMemoryStorage();
  for (const k of Object.keys(commands)) delete commands[k];
  Object.assign(timersApi, { requestClockIn: vi.fn(), clockOut: vi.fn(async () => undefined), takeBreak: vi.fn(async () => undefined), resumeFromBreak: vi.fn(async () => undefined), endBreak: vi.fn(async () => undefined), activeBreak: null });
  seq = 0;
  const v = node('vision', 'Vision', null);
  const r = node('roadmap', 'Roadmap', v);
  project = node('project', 'Portal', r);
  t = {
    soon: node('task', 'Chase two invoices', project, { due_date: '2026-12-25', estimate_minutes: 20 }),
    late: node('task', 'Call the plumber', project, { due_date: '2026-12-19', estimate_minutes: 10 }),
    due: node('task', 'Order samples', project, { due_date: TODAY, estimate_minutes: 15 }),
    loose: node('task', 'Pick a colour', project, { estimate_minutes: 45 }),
    big: node('task', 'Write the chapter', project, { due_date: '2026-12-30', estimate_minutes: 700 }),
    held: node('task', 'Publish it', project, { due_date: '2026-12-24' }),
    capture: node('activity', 'Ask Noor', null, { due_date: TODAY, estimate_minutes: null }),
  };
  state.facts = buildFactContext({ nodes: [v, r, project, ...Object.values(t)], settings: { timezone: NY, day_reset_hour: 4 } } as never);
  state.available = [t.soon, t.late, t.due, t.loose, t.big].map((x) => item(x, project));
  state.blocked = [{ task: t.held, blockedBy: ['Waits for the server'], unverified: [] }];
  state.captures = [t.capture];
  state.done = [];
  state.timers = [];
  state.entries = [];
  state.tasks = [t.soon, t.late, t.due, t.loose, t.big].map((task) => ({ task, schedulable: { id: task.id, estimateMinutes: 30 }, estimated: true, scheduled: false, kind: 'task' }));
  state.steps = new Map();
  state.reviews = [];
  state.long = new Map();
  state.blocks = [block('b-soon', t.soon.id, at(11), 20), block('b-call', null, at(11, 30), 30, { title: 'Call with Lena' })];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const navigate = vi.fn();
const mount = () => render(createElement(MyDay, { ctx: { userId: 'u', deviceId: 'd' }, onNavigate: navigate }));
const titles = () => within(screen.getByTestId('worklist')).queryAllByTestId(/^title-/).map((el) => el.textContent);
const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const key = (k: string) => fireEvent.keyDown(document.body, { key: k });
const run = (task: Node, minutes: number, id = 'e1') => ({ entry: { id, task_id: task.id, started_at: new Date(Date.parse(NOW) - minutes * 60_000).toISOString() }, task, elapsedMs: minutes * 60_000 });

describe('the lists', () => {
  it('opens on today: by the hour, then late, due and captured, then what would still fit', () => {
    mount();
    expect(titles()).toEqual(['Chase two invoices', 'Call the plumber', 'Ask Noor', 'Order samples', 'Pick a colour']);
    expect(screen.getByTestId('day-spare-rows').textContent).toBe('These would still fit today');
    expect(screen.getByTestId('day-tab-today').textContent).toBe('Today 4');
    expect(screen.getByTestId('day-tab-available').textContent).toBe('All available 6');
    // what each line says: its hour or how late it is, and what it still takes
    expect(screen.getByTestId(`day-when-${t.soon.id}`).textContent).toMatch(/^11:00/);
    expect(screen.getByTestId(`day-when-${t.late.id}`).textContent).toBe('2 days late');
    expect(screen.getByTestId(`day-when-${t.due.id}`).textContent).toBe('');
    expect(screen.getByTestId(`day-left-${t.due.id}`).textContent).toBe('15m');
    expect(screen.getByTestId(`day-tag-${t.capture.id}`).textContent).toBe('No project');
  });

  it('keeps the rarer lists behind More, and the picked one stays for next time', () => {
    const view = mount();
    press('day-more');
    expect(screen.queryByTestId('day-more-priority')).toBeNull(); // no decision board says anything
    press('day-more-blocked');
    expect(titles()).toEqual(['Publish it']);
    expect(screen.getByTestId(`day-tag-${t.held.id}`).textContent).toBe('Waits for the server');
    expect(screen.getByTestId('day-tab-blocked').getAttribute('aria-selected')).toBe('true');
    expect((screen.getByTestId(`check-${t.held.id}`) as HTMLButtonElement).disabled).toBe(true);
    press(`force-clock-in-${t.held.id}`);
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(t.held.id, { force: true });
    view.unmount();
    mount();
    expect(titles()).toEqual(['Publish it']);
  });

  it('holds the list to what fits, from the menu or a free stretch of the day', () => {
    mount();
    press('day-have');
    press('day-have-15');
    expect(titles()).toEqual(['Call the plumber', 'Order samples']);
    press('day-have');
    expect(titles()).toHaveLength(5);
    // 10:42 to 11:00: pressed, it lists everything that fits in there
    press('day-gap-18');
    expect(screen.getByTestId('day-tab-available').getAttribute('aria-selected')).toBe('true');
    expect(titles()).toEqual(['Call the plumber', 'Order samples']);
    press('day-gap-18');
    expect(titles()).toHaveLength(6);
  });

  it('has what is done today, to look at and to bring back', () => {
    const done = { ...t.due, completed_at: '2026-12-21T14:55:00.000Z' };
    state.available = state.available.filter((x) => (x as MyDayItem).task.id !== t.due.id);
    state.done = [{ task: done, consumedMinutes: 35, progress: {}, projectId: project.id, projectTitle: 'Portal', unfocused: false }];
    mount();
    press('day-more');
    press('day-more-done');
    expect(screen.getByTestId(`myday-done-${t.due.id}`).textContent).toMatch(/Order samplesPortal35m9:55/);
    press(`reopen-${t.due.id}`);
    expect(commands.uncheck).toHaveBeenCalledWith(t.due.id);
  });
});

describe('the time there is', () => {
  it('sets the work left against the hours before the stop, which starts at the reserved ones', async () => {
    mount();
    // 10:42 to 18:30 less the call: 438 free; 20 + 10 + 15 to do
    expect(screen.getByTestId('day-spare').textContent).toBe(`6h 33mto spare until ${screen.getByTestId('day-stop').textContent}`);
    expect(screen.getByTestId('day-stop').textContent).toMatch(/^(18:30|6:30 PM)$/);
    press('day-stop');
    press(`day-time-${11 * 60 + 15}`); // stop at 11:15
    expect(screen.getByTestId('day-spare').textContent).toMatch(/^12mtoo much until 11:15/);
    // and one press makes it fit: the block goes, and the task keeps the day it is due
    press('day-push-out');
    await settle();
    expect(screen.getByTestId('day-toast').textContent).toContain('to tomorrow');
  });

  it('remembers another stop for that day only', () => {
    localStorage.setItem('prisms.myday.stop', '2026-12-20 1000');
    mount();
    expect(screen.getByTestId('day-stop').textContent).toMatch(/^(18:30|6:30 PM)$/);
  });

  it('shows this morning on request', () => {
    state.entries = [{ id: 'x', taskId: t.due.id, title: 'Order samples', startsAt: at(8, 12), endsAt: at(9, 4) }];
    mount();
    expect(screen.getByTestId('day-early').textContent).toBe('2h 5m logged so far');
    expect(document.querySelectorAll('.px-dy-did')).toHaveLength(0);
    press('day-early');
    expect(document.querySelectorAll('.px-dy-did')).toHaveLength(1);
    expect(screen.getByTestId('day-early').textContent).toBe('Hide this morning');
  });
});

describe('what a row does', () => {
  it('Tomorrow moves a late task’s date, and Undo puts it back', async () => {
    mount();
    press(`day-tomorrow-${t.late.id}`);
    await settle();
    expect(commands.setDates).toHaveBeenCalledWith(t.late.id, { dueDate: '2026-12-22' });
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(t.late.id, { my_day: '2026-12-22' }); // so today does not offer it again
    Object.assign(t.late, { due_date: '2026-12-22', attributes: { my_day: '2026-12-22' } }); // (as the tree would have it now)
    press('day-undo');
    await settle();
    expect(commands.setDates).toHaveBeenLastCalledWith(t.late.id, { dueDate: '2026-12-19' });
    expect(commands.setNodeAttributes).toHaveBeenLastCalledWith(t.late.id, {});
  });

  it('a task due later keeps its date: it is picked for tomorrow and comes off the hours', async () => {
    mount();
    press(`day-tomorrow-${t.soon.id}`);
    await settle();
    expect(commands.deleteBlock).toHaveBeenCalledWith('b-soon');
    expect(commands.setDates).toBeUndefined();
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(t.soon.id, { my_day: '2026-12-22' });
    t.soon.attributes = { my_day: '2026-12-22' };
    press('day-undo');
    await settle();
    expect(commands.setNodeAttributes).toHaveBeenLastCalledWith(t.soon.id, {});
    expect(commands.createBlock).toHaveBeenCalledWith(expect.objectContaining({ taskId: t.soon.id, startsAt: new Date(at(11)).toISOString(), endsAt: new Date(at(11, 20)).toISOString() }));
  });

  it('Today picks a task for the day without touching its date', async () => {
    mount();
    press(`day-today-${t.loose.id}`);
    await settle();
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(t.loose.id, { my_day: TODAY });
    expect(commands.setDates).toBeUndefined();
  });

  it('Start clocks in; one that was not today’s becomes so once it runs, a capture can’t', async () => {
    const view = mount();
    press(`clock-in-${t.due.id}`);
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(t.due.id, undefined);
    expect(commands.setNodeAttributes).toBeUndefined();
    press(`clock-in-${t.loose.id}`);
    await settle();
    expect(commands.setNodeAttributes).toBeUndefined(); // not before, or it would be "Next" for a moment
    state.timers = [run(t.loose, 0)];
    view.rerender(createElement(MyDay, { ctx: { userId: 'u', deviceId: 'd' }, onNavigate: navigate }));
    await settle();
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(t.loose.id, { my_day: TODAY });
    const capture = screen.getByTestId(`clock-in-${t.capture.id}`) as HTMLButtonElement;
    expect(capture.disabled).toBe(true);
    expect(capture.title).toBe('Assign it to a project first');
  });

  it('opens under its own line, one at a time: note, time and duration', async () => {
    mount();
    press(`title-${t.due.id}`);
    expect(screen.getByTestId(`day-due-${t.due.id}`).textContent).toBe('Due today');
    expect(screen.getByTestId(`day-takes-${t.due.id}`).textContent).toBe('Takes 15m');
    const note = screen.getByTestId(`day-note-${t.due.id}`);
    fireEvent.change(note, { target: { value: 'Matte, not gloss' } });
    fireEvent.blur(note);
    expect(commands.setDescription).toHaveBeenCalledWith(t.due.id, 'Matte, not gloss');
    // a time gives it a block as long as what is left of it; a taken hour is off
    press(`day-time-${t.due.id}`);
    expect((screen.getByTestId(`day-time-${11 * 60 + 30}`) as HTMLButtonElement).disabled).toBe(true);
    press(`day-time-${13 * 60 + 15}`);
    expect(commands.createBlock).toHaveBeenCalledWith({ taskId: t.due.id, startsAt: new Date(at(13, 15)).toISOString(), endsAt: new Date(at(13, 30)).toISOString() });
    press(`title-${t.late.id}`);
    await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
    expect(screen.queryByTestId(`task-open-${t.due.id}`)).toBeNull();
    expect(screen.getByTestId(`task-open-${t.late.id}`)).toBeTruthy();
  });

  it('Any time takes it off the hours and leaves it today', async () => {
    mount();
    press(`title-${t.soon.id}`);
    press(`day-time-${t.soon.id}`);
    press('day-time-any');
    await settle();
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(t.soon.id, { my_day: TODAY }); // due on Friday: it needs the pick to stay
    expect(commands.deleteBlock).toHaveBeenCalledWith('b-soon');
  });
});

describe('now', () => {
  it('shows the running task with its next step; Done ends it and accepts the session', async () => {
    state.timers = [run(t.due, 29)];
    state.steps = new Map([[t.due.id, [{ id: 's1', title: 'First', done: true }, { id: 's2', title: 'Second', done: false }]]]);
    mount();
    const box = screen.getByTestId('run-banner');
    expect(box.textContent).toContain('Order samples');
    expect(screen.getByTestId(`run-clock-${t.due.id}`).textContent).toBe('29:00');
    expect(titles()).not.toContain('Order samples'); // it has its own place, not a row
    press('run-step-s2');
    expect(commands.toggleStep).toHaveBeenCalledWith('s2', true);
    press(`run-clock-out-${t.due.id}`);
    expect(timersApi.clockOut).toHaveBeenCalledWith([state.timers[0]]);
    press('run-break');
    expect(timersApi.takeBreak).toHaveBeenCalled();
    press(`run-done-${t.due.id}`);
    await settle();
    expect(commands.checkOff).toHaveBeenCalledWith(t.due.id);
    expect(commands.review).toHaveBeenCalledWith({ entryId: 'e1', focusFactor: 1, completedSession: true });
  });

  it('gives each of several timers its own Stop and Done, the last started in front', () => {
    state.timers = [run(t.due, 29), run(t.late, 5, 'e2')];
    mount();
    const boxes = screen.getAllByTestId('run-banner');
    expect(boxes.map((b) => b.getAttribute('data-task'))).toEqual([t.late.id, t.due.id]);
    expect(boxes[0]!.textContent).toContain('logging 1/2');
    press(`run-clock-out-${t.due.id}`);
    expect(timersApi.clockOut).toHaveBeenCalledWith([state.timers[0]]);
  });

  it('on a break says until when, and nothing can be started', () => {
    timersApi.activeBreak = { id: 'b', startedAt: Date.parse(NOW), minutes: 15, tasks: [{ taskId: t.due.id, title: 'Order samples' }], prompted: false };
    mount();
    expect(screen.getByTestId('myday-break').textContent).toMatch(/On a break until 10:57.*15:00Then back to Order samples/);
    expect((screen.getByTestId(`clock-in-${t.due.id}`) as HTMLButtonElement).disabled).toBe(true);
    press('myday-break-resume');
    expect(timersApi.resumeFromBreak).toHaveBeenCalled();
  });

  it('says what is next, and starts it', () => {
    mount();
    expect(screen.getByTestId('day-idle').textContent).toBe('Nothing running');
    expect(screen.getByTestId('day-next').textContent).toMatch(/^Next at 11:00.*Chase two invoices/);
    press('day-next-start');
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(t.soon.id, undefined);
  });

  it('the second clock moves the timer’s readout and works nothing else out again', async () => {
    state.timers = [run(t.due, 29)];
    mount();
    await settle();
    const before = { ...counts };
    await act(async () => void (await vi.advanceTimersByTimeAsync(5010)));
    expect(screen.getByTestId(`run-clock-${t.due.id}`).textContent).toBe('29:05');
    expect(counts).toEqual(before);
    // a minute later the day is worked out again, and the rows that look the same are not drawn again
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(counts.titles).toBe(before.titles);
  });
});

describe('to decide', () => {
  it('asks one thing at a time, and leaves it for the next on request', async () => {
    state.blocks = [...state.blocks, block('b-sugg', t.loose.id, at(17), 45, { status: 'suggested' })];
    state.reviews = [{ id: 'r1', itemType: 'long_session' }];
    state.long = new Map([['r1', { detail: {}, entry: { started_at: '2026-12-20T23:00:00.000Z', ended_at: '2026-12-21T06:40:00.000Z' }, taskTitle: 'Transcribe' }]]);
    mount();
    const ask = () => screen.getByTestId('day-ask');
    expect(ask().textContent).toMatch(/^Pick a coloursuggested for (17:00|5:00 PM)KeepSkip1 of 4/);
    press('day-ask-keep');
    expect(commands.acceptSuggestion).toHaveBeenCalledWith('b-sugg');
    press('day-ask-next');
    expect(ask().textContent).toMatch(/^Call the plumber2 days lateTodayTomorrowPick a day2 of 4/);
    press('day-ask-today');
    await settle();
    expect(commands.setDates).toHaveBeenCalledWith(t.late.id, { dueDate: TODAY });
    press('day-ask-next');
    expect(ask().getAttribute('data-kind')).toBe('project');
    press('day-ask-next');
    expect(ask().textContent).toMatch(/^Transcribe7h 40m on Sunday evening\. Is that right\?YesChange it4 of 4/);
    press('day-ask-fix');
    expect(navigate).toHaveBeenCalledWith('/review');
    press('day-ask-yes');
    expect(commands.resolveReviewItem).toHaveBeenCalledWith('r1');
    press('day-ask-next');
    expect(ask().getAttribute('data-kind')).toBe('suggested'); // round again
  });

  it('is not there with nothing to ask', () => {
    state.available = [item(t.due, project)];
    state.captures = [];
    mount();
    expect(screen.queryByTestId('day-ask')).toBeNull();
  });
});

describe('the capture bar', () => {
  it('adds for today, reads the duration, and starts only what has a project', async () => {
    mount();
    const input = screen.getByTestId('myday-capture-title') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Call the bank 15m' } });
    expect(screen.getByTestId('myday-capture-takes').textContent).toBe('Takes 15m');
    expect((screen.getByTestId('myday-capture-start') as HTMLButtonElement).disabled).toBe(true);
    press('myday-capture-add');
    await settle();
    expect(commands.createActivity).toHaveBeenCalledWith(expect.objectContaining({ title: 'Call the bank', dueDate: TODAY }));
    expect(commands.setEstimate).toHaveBeenCalledWith('new-id', 15);
    expect(input.value).toBe('');
  });
});

describe('the keyboard', () => {
  it('picks a row first, then acts on it and moves on', async () => {
    mount();
    key('d');
    expect(commands.checkOff).toBeUndefined(); // the first key only picks
    expect(document.querySelector('.px-dy-row--picked')!.getAttribute('data-testid')).toBe(`myday-row-${t.soon.id}`);
    key('ArrowDown');
    key('s');
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(t.late.id, undefined);
    expect(document.querySelector('.px-dy-row--picked')!.getAttribute('data-testid')).toBe(`myday-row-${t.capture.id}`);
    key('j');
    key('d');
    await settle();
    expect(commands.checkOff).toHaveBeenCalledWith(t.due.id, undefined);
  });

  it('leaves the keys to a field, a modifier and an open menu', () => {
    mount();
    key('ArrowDown');
    const input = screen.getByTestId('myday-capture-title');
    input.focus();
    fireEvent.keyDown(input, { key: 'd' });
    input.blur();
    fireEvent.keyDown(document.body, { key: 'd', ctrlKey: true });
    press('day-more');
    key('d');
    expect(commands.checkOff).toBeUndefined();
  });

  it('Escape shuts the task that is open', async () => {
    mount();
    press(`title-${t.due.id}`);
    expect(screen.getByTestId(`task-open-${t.due.id}`)).toBeTruthy();
    key('Escape');
    await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
    expect(screen.queryByTestId(`task-open-${t.due.id}`)).toBeNull();
  });

  it('N goes to the capture bar', () => {
    mount();
    key('n');
    expect(document.activeElement).toBe(screen.getByTestId('myday-capture-title'));
  });
});

describe('focus time', () => {
  /** A session from noon to two that holds these, by their nodes. */
  const session = (...held: Node[]) => block('b-focus', null, at(12), 120, { title: 'Focus time', focusTasks: held.map((n) => ({ id: n.id, title: n.title, done: n.completed_at !== null })) });
  beforeEach(() => {
    state.blocks = [session(t.loose, t.big)];
  });

  it('puts its tasks in Today at its hour, and is on the hours as one block of work', () => {
    mount();
    expect(titles().slice(0, 2)).toEqual(['Pick a colour', 'Write the chapter']);
    expect(screen.getByTestId(`day-when-${t.big.id}`).textContent).toMatch(/^12:00/);
    expect(screen.getByTestId(`day-left-${t.big.id}`).textContent).toBe('11h 40m'); // its own estimate, not the session's length
    const hour = screen.getByTestId('hour-b-focus');
    expect(hour.className).toContain('px-dy-hb--focus');
    expect(hour.textContent).toBe('Focus time2 tasks');
    // 10:42 to 18:30 is 468: the session's 120 and the 25 of what is due, not the chapter's 700
    expect(screen.getByTestId('day-spare').textContent).toMatch(/^5h 23mto spare/);
    expect(screen.getByTestId('day-next').textContent).toMatch(/^Next at 12:00.*Pick a colour/);
  });

  it('pointed at, lights its tasks', () => {
    mount();
    fireEvent.pointerOver(screen.getByTestId('hour-b-focus'));
    const lit = [t.loose, t.big, t.due].map((n) => screen.getByTestId(`myday-row-${n.id}`).hasAttribute('data-lit'));
    expect(lit).toEqual([true, true, false]);
  });

  it('pressed, opens its tasks: finish, take out, add', async () => {
    mount();
    press('hour-b-focus');
    const pop = within(screen.getByTestId('day-session'));
    expect(pop.getByTestId('focus-count').textContent).toContain('2 of 5');
    press(`focus-check-${t.loose.id}`);
    await settle();
    expect(commands.checkOff).toHaveBeenCalledWith(t.loose.id, undefined);
    press(`focus-remove-${t.big.id}`);
    expect(commands.updateBlock).toHaveBeenLastCalledWith({ id: 'b-focus', focusTasks: [t.loose.id] });
    fireEvent.click(pop.getByTestId('focus-add'));
    press(`focus-add-opt-${t.due.id}`);
    expect(commands.updateBlock).toHaveBeenLastCalledWith({ id: 'b-focus', focusTasks: [t.loose.id, t.big.id, t.due.id] });
  });

  it('Tomorrow takes a task out of it, and Undo puts it back in its place', async () => {
    const view = mount();
    press(`day-tomorrow-${t.loose.id}`);
    await settle();
    expect(commands.updateBlock).toHaveBeenLastCalledWith({ id: 'b-focus', focusTasks: [t.big.id] });
    expect(commands.deleteBlock).toBeUndefined();
    // meanwhile another joined it: that one stays, and this one is first again
    state.blocks = [session(t.big, t.due)];
    view.rerender(createElement(MyDay, { ctx: { userId: 'u', deviceId: 'd' }, onNavigate: navigate }));
    press('day-undo');
    await settle();
    expect(commands.updateBlock).toHaveBeenLastCalledWith({ id: 'b-focus', focusTasks: [t.loose.id, t.big.id, t.due.id] });
  });

  it('a time of its own takes it out of it; Any time does too, and leaves it today', async () => {
    mount();
    press(`title-${t.loose.id}`);
    press(`day-time-${t.loose.id}`);
    press(`day-time-${15 * 60}`);
    await settle();
    expect(commands.createBlock).toHaveBeenCalledWith({ taskId: t.loose.id, startsAt: '2026-12-21T20:00:00.000Z', endsAt: '2026-12-21T20:45:00.000Z' });
    expect(commands.updateBlock).toHaveBeenLastCalledWith({ id: 'b-focus', focusTasks: [t.big.id] });
    expect(commands.moveBlock).toBeUndefined(); // the session stays where it is
    press(`day-time-${t.loose.id}`);
    press('day-time-any');
    await settle();
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(t.loose.id, { my_day: TODAY });
  });

  it('all done, its time is free again', () => {
    state.available = state.available.filter((x) => ![t.loose.id, t.big.id].includes((x as MyDayItem).task.id));
    state.blocks = [session({ ...t.loose, completed_at: NOW }, { ...t.big, completed_at: NOW })];
    mount();
    expect(screen.queryByTestId('hour-b-focus')).toBeNull();
    expect(screen.getByTestId('day-gap-468')).toBeTruthy();
  });
});