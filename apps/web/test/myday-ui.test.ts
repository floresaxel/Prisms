// @vitest-environment jsdom
/**
 * The My Day screen: its itinerary and what could be added to it, the cards of its stops, the
 * door, one question at a time, what a press writes and what its Undo puts back, the keyboard,
 * and the second clock (which moves the running timer's own readout and nothing else). The data
 * hooks are mocked; the rules under them have tests of their own (myday-door.test.ts,
 * myday-page.test.ts), and what is dragged is in e2e/myday.spec.ts.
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

const openDetail = vi.hoisted(() => vi.fn());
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
  const settings = { reservedHours: [{ start: 18 * 60 + 30, end: 8 * 60 }], dayResetHour: 4, timezone: 'America/New_York', weatherLocation: null };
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
  const detail = { open: openDetail, rowProps: () => ({}) };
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
  localStorage.setItem('prisms.myday.sides', JSON.stringify({ day: true, could: true }));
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

const iso = (h: number, m = 0) => new Date(at(h, m)).toISOString();
const stopIds = () => within(screen.getByTestId('day-itinerary')).queryAllByTestId(/^stop-open-/).map((el) => el.textContent);
const text = (id: string) => screen.getByTestId(id).textContent;
/** Open a task's row under Could be added. */
const open = (task: Node) => press(`title-${task.id}`);
/** What the day has once the writes of a press are in. */
const again = (view: ReturnType<typeof mount>) => view.rerender(createElement(MyDay, { ctx: { userId: 'u', deviceId: 'd' }, onNavigate: navigate }));

describe('the itinerary', () => {
  it('has the day’s stops in order, the free time between them, and how much there is of it', () => {
    mount();
    expect(stopIds()).toEqual(['Chase two invoices', 'Call with Lena']);
    expect(text('stop-b-soon')).toMatch(/^11:00.*20mChase two invoicesin 18m, Portal/);
    expect(text('day-next-note')).toMatch(/^2 things until 12:00/);
    // 10:45 to 11:00 and 12:00 to 18:30; the ten minutes before the call count, but are not named
    expect(screen.getAllByTestId(/^day-gap-/).map((el) => el.getAttribute('data-testid'))).toEqual(['day-gap-15', 'day-gap-390']);
    expect(text('day-spare')).toMatch(/^6h 55mfree until (18:30|6:30 PM)$/);
  });

  it('starts a stop’s task, and not an event', () => {
    mount();
    press(`clock-in-${t.soon.id}`);
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(t.soon.id, undefined);
    expect(within(screen.getByTestId('stop-b-call')).queryByText('Start')).toBeNull();
  });

  it('remembers another hour to stop at for that day only', () => {
    const view = mount();
    press('day-stop');
    press(`day-time-${13 * 60}`);
    expect(text('day-spare')).toMatch(/^1h 25mfree until 13:00|^1h 25mfree until 1:00 PM/);
    expect(localStorage.getItem('prisms.myday.stop')).toBe(`${TODAY} 780`);
    view.unmount();
    localStorage.setItem('prisms.myday.stop', '2026-12-20 1000');
    mount();
    expect(text('day-stop')).toMatch(/^(18:30|6:30 PM)$/);
  });

  it('a time that went by is given the next one, or another day; worked on, it was not missed', async () => {
    state.blocks = [block('b-gone', t.due.id, at(9), 15), ...(state.blocks as AgendaBlock[])];
    const view = mount();
    expect(stopIds()[0]).toBe('Order samples');
    expect(text('stop-b-gone')).toContain('missed');
    press('stop-again-b-gone');
    expect(commands.moveBlock).toHaveBeenCalledWith('b-gone', iso(10, 45), iso(11));
    press('day-undo');
    expect(commands.moveBlock).toHaveBeenLastCalledWith('b-gone', iso(9), iso(9, 15));
    // its session this morning
    state.entries = [{ id: 'x', taskId: t.due.id, title: 'Order samples', startsAt: at(9), endsAt: at(9, 10) }];
    again(view);
    expect(text('stop-b-gone')).toContain('not done');
  });
});

describe('a stop’s card', () => {
  it('moves it and makes it longer, five minutes at a time', () => {
    mount();
    press('stop-open-b-soon');
    press('day-card-from-more');
    expect(commands.moveBlock).toHaveBeenLastCalledWith('b-soon', iso(11, 5), iso(11, 25));
    press('day-card-len-more');
    expect(commands.moveBlock).toHaveBeenLastCalledWith('b-soon', iso(11), iso(11, 25));
    press('day-card-len-less');
    expect(commands.moveBlock).toHaveBeenLastCalledWith('b-soon', iso(11), iso(11, 15));
    press('stop-open-b-soon'); // pressed again, it closes
    expect(screen.queryByTestId('day-card')).toBeNull();
  });

  it('takes it off the day: the task stays today’s, and Undo puts both back', async () => {
    mount();
    press('stop-open-b-soon');
    press('day-card-off');
    await settle();
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(t.soon.id, { my_day: TODAY }); // due on Friday: it needs the pick to stay
    expect(commands.deleteBlock).toHaveBeenCalledWith('b-soon');
    expect(text('day-toast')).toContain('“Chase two invoices” is off the day');
    t.soon.attributes = { my_day: TODAY };
    press('day-undo');
    await settle();
    expect(commands.createBlock).toHaveBeenCalledWith(expect.objectContaining({ taskId: t.soon.id, startsAt: iso(11), endsAt: iso(11, 20) }));
    expect(commands.setNodeAttributes).toHaveBeenLastCalledWith(t.soon.id, {});
  });

  it('leaves what is locked on the Agenda where it is', () => {
    state.blocks = [block('b-call', null, at(11, 30), 30, { title: 'Call with Lena', anchored: true })];
    mount();
    press('stop-open-b-call');
    expect(text('day-card')).toContain('Locked on the Agenda');
    for (const id of ['from-less', 'from-more', 'len-less', 'len-more']) expect((screen.getByTestId(`day-card-${id}`) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('day-card-off')).toBeNull();
  });

  it('keeps an event’s place on the event and a task’s on the task', async () => {
    const spot = { lat: 53.4, lon: -2.9, label: 'Harbour Road' };
    t.loose.attributes = { location: spot.label, place: spot }; // used lately: offered without a search
    mount();
    press('stop-open-b-call');
    press('day-card-place');
    press('day-card-place-opt-0');
    expect(commands.updateBlock).toHaveBeenCalledWith({ id: 'b-call', place: spot });
    fireEvent.pointerDown(document.body);
    press('stop-open-b-soon');
    press('day-card-place');
    press('day-card-place-opt-0');
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(t.soon.id, { location: 'Harbour Road', place: spot });
    // a row says where, too
    press('day-list');
    press('day-list-available');
    expect(text(`myday-row-${t.loose.id}`)).toContain('Harbour Road');
  });
});

describe('what could be added', () => {
  it('is what is not on the day yet, each with its first hour; For today to begin with', () => {
    mount();
    expect(titles()).toEqual(['Call the plumber', 'Ask Noor', 'Order samples']);
    expect(text('day-list')).toBe('For today 3');
    expect(text(`day-sub-${t.late.id}`)).toBe('2 days latePortal');
    expect(text(`day-sub-${t.due.id}`)).toBe('Due todayPortal');
    expect(text(`day-left-${t.due.id}`)).toBe('15m');
    expect(text(`day-add-${t.due.id}`)).toMatch(/^10:45/);
    expect(text(`day-add-${t.capture.id}`)).toMatch(/^12:00/); // with no time set, half an hour: after the call
    press('day-list');
    press('day-list-available');
    expect(titles()).toEqual(['Call the plumber', 'Ask Noor', 'Order samples', 'Write the chapter', 'Pick a colour']);
    expect(text(`myday-row-${t.big.id}`)).toContain('No gap');
  });

  it('puts a task on the day at a press, and Undo takes it off', async () => {
    mount();
    press(`day-add-${t.due.id}`);
    await settle();
    expect(commands.createBlock).toHaveBeenCalledWith({ taskId: t.due.id, startsAt: iso(10, 45), endsAt: iso(11) });
    expect(text('day-toast')).toMatch(/“Order samples” is at 10:45/);
    press('day-undo');
    await settle();
    expect(commands.deleteBlock).toHaveBeenCalledWith('new-id');
  });

  it('lists what fits a free stretch, whatever the list, until Escape', () => {
    mount();
    press('day-gap-15');
    expect(text('day-filling')).toMatch(/^Fits 10:45.* to 11:00/);
    expect(titles()).toEqual(['Call the plumber', 'Order samples']);
    press('day-gap-390');
    expect(titles()).toEqual(['Call the plumber', 'Ask Noor', 'Order samples', 'Pick a colour']);
    expect(text(`day-add-${t.due.id}`)).toMatch(/^12:00/);
    key('Escape');
    expect(screen.queryByTestId('day-filling')).toBeNull();
    expect(text('day-list')).toBe('For today 3');
  });

  it('keeps the other lists, and the picked one stays for next time', () => {
    const view = mount();
    press('day-list');
    expect(screen.queryByTestId('day-list-priority')).toBeNull(); // no decision board says anything
    press('day-list-blocked');
    expect(titles()).toEqual(['Publish it']);
    expect(text(`day-sub-${t.held.id}`)).toBe('Waits for the server');
    expect((screen.getByTestId(`check-${t.held.id}`) as HTMLButtonElement).disabled).toBe(true);
    open(t.held);
    press(`force-clock-in-${t.held.id}`);
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(t.held.id, { force: true });
    view.unmount();
    mount();
    expect(titles()).toEqual(['Publish it']);
  });

  it('has what is done today, to look at and to bring back', () => {
    const done = { ...t.due, completed_at: '2026-12-21T14:55:00.000Z' };
    state.available = state.available.filter((x) => (x as MyDayItem).task.id !== t.due.id);
    state.done = [{ task: done, consumedMinutes: 35, progress: {}, projectId: project.id, projectTitle: 'Portal', unfocused: false }];
    mount();
    press('day-list');
    press('day-list-done');
    expect(text(`myday-done-${t.due.id}`)).toMatch(/Order samplesPortal35m9:55/);
    press(`reopen-${t.due.id}`);
    expect(commands.uncheck).toHaveBeenCalledWith(t.due.id);
  });

  it('Tomorrow moves a late task’s date, and Undo puts it back', async () => {
    mount();
    open(t.late);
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

  it('on the hours, what is clocked in is the Agenda’s tile: its dot and its name, from its clock-in down to now, and it opens the task', () => {
    state.timers = [run(t.loose, 30)];
    mount();
    const tile = screen.getByTestId('hour-e1');
    expect(tile.className).toContain('px-cal-entry--live');
    expect(tile.textContent).toBe('Pick a colour');
    expect(within(tile).getByTestId('running-dot')).toBeTruthy();
    expect(tile.style.height).toBe('35px'); // half an hour, whatever is left of its 45 minutes
    fireEvent.click(tile);
    expect(openDetail).toHaveBeenCalledWith(t.loose.id);
  });

  it('Start clocks in; one that was not today’s becomes so once it runs, a capture can’t', async () => {
    const view = mount();
    press('day-list');
    press('day-list-available');
    open(t.due);
    press(`clock-in-${t.due.id}`);
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(t.due.id, undefined);
    open(t.loose);
    press(`clock-in-${t.loose.id}`);
    await settle();
    expect(commands.setNodeAttributes).toBeUndefined(); // not before, or it would be up next for a moment
    state.timers = [run(t.loose, 0)];
    again(view);
    await settle();
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(t.loose.id, { my_day: TODAY });
    open(t.capture);
    const capture = screen.getByTestId(`clock-in-${t.capture.id}`) as HTMLButtonElement;
    expect(capture.disabled).toBe(true);
    expect(capture.title).toBe('Assign it to a project first');
  });

  it('a task opens under its own line, one at a time: note, and how long it takes', async () => {
    mount();
    open(t.due);
    expect(text(`day-takes-${t.due.id}`)).toBe('Takes 15m');
    const note = screen.getByTestId(`day-note-${t.due.id}`);
    fireEvent.change(note, { target: { value: 'Matte, not gloss' } });
    fireEvent.blur(note);
    expect(commands.setDescription).toHaveBeenCalledWith(t.due.id, 'Matte, not gloss');
    press(`day-takes-${t.due.id}`);
    fireEvent.click(within(screen.getByTestId('task-duration-pop')).getByText('45m'));
    expect(commands.setEstimate).toHaveBeenCalledWith(t.due.id, 45);
    open(t.late);
    await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
    expect(screen.queryByTestId(`task-open-${t.due.id}`)).toBeNull();
    expect(screen.getByTestId(`task-open-${t.late.id}`)).toBeTruthy();
  });
});

describe('the two sides', () => {
  const shut = (side: string) => screen.getByTestId(`day-${side}`).hasAttribute('data-shut');
  it('are both folded at first; what is folded can’t be reached, and its strip says how many wait', () => {
    localStorage.removeItem('prisms.myday.sides');
    mount();
    expect([shut('agenda'), shut('could')]).toEqual([true, true]);
    expect(screen.getByTestId('worklist').closest('[inert]')).toBeTruthy();
    expect(text('day-could-open')).toBe('3Could be added');
    press('day-could-open');
    expect([shut('agenda'), shut('could')]).toEqual([true, false]);
    expect(screen.getByTestId('worklist').closest('[inert]')).toBeNull();
    expect(JSON.parse(localStorage.getItem('prisms.myday.sides')!)).toEqual({ day: false, could: true });
  });

  it('open for what needs them: Fill, a new task, and the header’s buttons', () => {
    localStorage.removeItem('prisms.myday.sides');
    mount();
    press('day-gap-15');
    expect([shut('agenda'), shut('could')]).toEqual([true, false]);
    press('day-focus-time');
    expect([shut('agenda'), shut('could')]).toEqual([false, false]);
    expect(screen.getByTestId('day-make-focus').getAttribute('aria-selected')).toBe('true');
  });

  it('the agenda opens the Agenda on the next 4 days', () => {
    mount();
    press('day-open-agenda');
    expect(localStorage.getItem('prisms.agenda.view')).toBe('4day');
    expect(navigate).toHaveBeenCalledWith('/agenda');
  });
});

describe('something new on the hours', () => {
  it('focus time: an hour where there is that much room, for up to five tasks', async () => {
    mount();
    press('day-focus-time');
    expect(text('day-make')).toMatch(/12:00( PM)? to (13:00|1:00 PM)1h/);
    press(`day-make-pool-${t.due.id}`);
    press(`day-make-pool-${t.loose.id}`);
    press(`day-make-pool-${t.capture.id}`);
    expect(text('day-make')).toContain('3 of 5, 1h of work, 1 with no time set');
    press('day-make-go');
    await settle();
    expect(commands.createBlock).toHaveBeenCalledWith({ blockKind: 'timeblock', title: 'Focus time', focusTasks: [t.due.id, t.loose.id, t.capture.id], startsAt: iso(12), endsAt: iso(13) });
    expect(text('day-toast')).toMatch(/Focus time at 12:00.*, 3 tasks/);
  });

  it('can be made as long as the work in it', () => {
    mount();
    press('day-focus-time');
    press(`day-make-pool-${t.big.id}`);
    press('day-make-grow');
    expect(text('day-make')).toContain('11h 45m');
  });

  it('blocked time has a reason, and nothing is scheduled over it', async () => {
    mount();
    press('day-block-time');
    fireEvent.change(screen.getByTestId('day-make-find'), { target: { value: 'School run' } });
    press('day-make-go');
    await settle();
    expect(commands.createBlock).toHaveBeenCalledWith({ blockKind: 'timeblock', title: 'School run', blocksOthers: true, place: null, startsAt: iso(12), endsAt: iso(12, 30) });
  });

  it('a new task is captured for today and put there, and Undo takes back both', async () => {
    mount();
    press('day-focus-time');
    press('day-make-task');
    fireEvent.change(screen.getByTestId('day-make-find'), { target: { value: 'Ring the bank' } });
    press('day-make-go');
    await settle();
    expect(commands.createActivity).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ring the bank', dueDate: TODAY }));
    expect(commands.setEstimate).toHaveBeenCalledWith('new-id', 60);
    expect(commands.createBlock).toHaveBeenCalledWith({ taskId: 'new-id', startsAt: iso(12), endsAt: iso(13) });
    press('day-undo');
    await settle();
    expect(commands.deleteBlock).toHaveBeenCalledWith('new-id');
    expect(commands.softDelete).toHaveBeenCalledWith('new-id');
  });
});

describe('the door', () => {
  it('has the running task with every step on it; Done ends it and accepts the session', async () => {
    state.timers = [run(t.due, 29)];
    state.steps = new Map([[t.due.id, [{ id: 's1', title: 'First', done: true }, { id: 's2', title: 'Second', done: false }]]]);
    mount();
    const box = screen.getByTestId('run-banner');
    expect(box.textContent).toMatch(/^Clocked in since 10:13.*Order samplesFirstSecond29:00/);
    expect(box.textContent).toContain('Call with Lena in 48m');
    expect(titles()).not.toContain('Order samples'); // it has its own place, not a row
    press('run-step-s2');
    expect(commands.toggleStep).toHaveBeenCalledWith('s2', true);
    press('run-step-s1');
    expect(commands.toggleStep).toHaveBeenLastCalledWith('s1', false);
    press(`run-clock-out-${t.due.id}`);
    expect(timersApi.clockOut).toHaveBeenCalledWith([state.timers[0]]);
    press('run-break');
    expect(timersApi.takeBreak).toHaveBeenCalled();
    press(`run-done-${t.due.id}`);
    await settle();
    expect(commands.checkOff).toHaveBeenCalledWith(t.due.id);
    expect(commands.review).toHaveBeenCalledWith({ entryId: 'e1', focusFactor: 1, completedSession: true });
  });

  it('is filled by the share of its time that is used; past it, the figure warns', () => {
    t.due.estimate_minutes = 58;
    state.timers = [run(t.due, 29)];
    const view = mount();
    expect(screen.getByTestId('run-fill').style.transform).toBe('scaleY(0.5000)');
    expect(text(`run-left-${t.due.id}`)).toBe('29m left of 58m');
    t.due.estimate_minutes = 20;
    view.unmount();
    mount();
    expect(screen.getByTestId('run-fill').style.transform).toBe('scaleY(1.0000)');
    expect(text(`run-left-${t.due.id}`)).toBe('9m over 20m');
    expect(screen.getByTestId(`run-left-${t.due.id}`).className).toBe('px-dy-over');
  });

  it('gives a task with no time some at a press', () => {
    t.due.estimate_minutes = null;
    state.timers = [run(t.due, 29)];
    mount();
    expect(text(`run-left-${t.due.id}`)).toBe('No time set');
    press('run-estimate-15');
    expect(commands.setEstimate).toHaveBeenCalledWith(t.due.id, 45); // 29 in it: to the half hour, and 15 more
  });

  it('is the last started of several; a press on another brings it to the front, until one more starts', () => {
    state.timers = [run(t.due, 29), run(t.late, 5, 'e2')];
    const view = mount();
    const order = () => screen.getAllByTestId('run-banner').map((b) => b.getAttribute('data-task'));
    expect(order()).toEqual([t.late.id, t.due.id]);
    expect(screen.getAllByTestId('run-banner')[0]!.textContent).toContain('logging 1/2');
    press(`run-clock-out-${t.due.id}`);
    expect(timersApi.clockOut).toHaveBeenCalledWith([state.timers[0]]);
    press(`run-front-${t.due.id}`);
    expect(order()).toEqual([t.due.id, t.late.id]);
    state.timers = [...state.timers, run(t.loose, 0, 'e3')];
    again(view);
    expect(order()).toEqual([t.loose.id, t.late.id, t.due.id]);
  });

  it('on a break says until when, and nothing can be started', () => {
    timersApi.activeBreak = { id: 'b', startedAt: Date.parse(NOW), minutes: 15, tasks: [{ taskId: t.due.id, title: 'Order samples' }], prompted: false };
    mount();
    expect(text('myday-break')).toMatch(/^On a break until 10:57.*15:00Then back to Order samples/);
    expect((screen.getByTestId(`clock-in-${t.soon.id}`) as HTMLButtonElement).disabled).toBe(true);
    press('myday-break-resume');
    expect(timersApi.resumeFromBreak).toHaveBeenCalled();
    expect(text('day-spare')).toMatch(/^6h 40m/); // the break takes its time too
  });

  it('with nothing running says what is next and starts it; with nothing planned, what waits', () => {
    const view = mount();
    expect(text('day-idle')).toBe('Not clocked inUp next: Chase two invoices Start');
    press('day-next-start');
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(t.soon.id, undefined);
    state.blocks = [];
    again(view);
    expect(text('day-idle')).toBe('Not clocked inNothing has a time yetSee the 3 tasks for today');
  });

  it('the second clock moves the timer’s readout and works nothing else out again', async () => {
    state.timers = [run(t.due, 29)];
    mount();
    await settle();
    const before = { ...counts };
    const rows = screen.getByTestId('worklist').innerHTML;
    await act(async () => void (await vi.advanceTimersByTimeAsync(5010)));
    expect(text(`run-clock-${t.due.id}`)).toBe('29:05');
    expect(counts.lists).toBe(before.lists);
    // a minute later the day is worked out again, and the rows that look the same are the same
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(screen.getByTestId('worklist').innerHTML).toBe(rows);
  });
});

describe('to decide', () => {
  it('asks one thing at a time, and leaves it for the next on request', () => {
    state.blocks = [...state.blocks, block('b-sugg', t.loose.id, at(17), 45, { status: 'suggested' })];
    state.reviews = [{ id: 'r1', itemType: 'long_session' }];
    state.long = new Map([['r1', { detail: {}, entry: { started_at: '2026-12-20T23:00:00.000Z', ended_at: '2026-12-21T06:40:00.000Z' }, taskTitle: 'Transcribe' }]]);
    mount();
    expect(text('day-ask')).toMatch(/^Pick a colour suggested for (17:00|5:00 PM)KeepSkip1 of 2/);
    press('day-ask-keep');
    expect(commands.acceptSuggestion).toHaveBeenCalledWith('b-sugg');
    press('day-ask-next');
    expect(text('day-ask')).toMatch(/^Transcribe 7h 40m on Sunday evening\. Is that right\?YesChange it2 of 2/);
    press('day-ask-fix');
    expect(navigate).toHaveBeenCalledWith('/review');
    press('day-ask-yes');
    expect(commands.resolveReviewItem).toHaveBeenCalledWith('r1');
    press('day-ask-next');
    expect(screen.getByTestId('day-ask').getAttribute('data-kind')).toBe('suggested'); // round again
  });

  it('is not there with nothing to ask: what is late is answered on its row', () => {
    mount();
    expect(screen.queryByTestId('day-ask')).toBeNull();
  });
});

describe('the capture bar', () => {
  it('adds for today, reads the duration, and starts only what has a project', async () => {
    mount();
    const input = screen.getByTestId('myday-capture-title') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Call the bank 15m' } });
    expect(text('myday-capture-takes')).toBe('Takes 15m');
    expect((screen.getByTestId('myday-capture-start') as HTMLButtonElement).disabled).toBe(true);
    press('myday-capture-add');
    await settle();
    expect(commands.createActivity).toHaveBeenCalledWith(expect.objectContaining({ title: 'Call the bank', dueDate: TODAY }));
    expect(commands.setEstimate).toHaveBeenCalledWith('new-id', 15);
    expect(input.value).toBe('');
  });
});

describe('the keyboard', () => {
  const pickedRow = () => document.querySelector('.px-dy-cd--picked')?.getAttribute('data-testid');
  it('picks a row first, then acts on it and moves on', async () => {
    mount();
    key('d');
    expect(commands.checkOff).toBeUndefined(); // the first key only picks
    expect(pickedRow()).toBe(`myday-row-${t.late.id}`);
    key('s');
    expect(timersApi.requestClockIn).toHaveBeenCalledWith(t.late.id, undefined);
    expect(pickedRow()).toBe(`myday-row-${t.capture.id}`);
    key('j');
    key('d');
    await settle();
    expect(commands.checkOff).toHaveBeenCalledWith(t.due.id, undefined);
  });

  it('leaves the keys to a field, a modifier and an open menu, and the rows alone while they are folded', () => {
    mount();
    key('ArrowDown');
    const input = screen.getByTestId('myday-capture-title');
    input.focus();
    fireEvent.keyDown(input, { key: 'd' });
    input.blur();
    fireEvent.keyDown(document.body, { key: 'd', ctrlKey: true });
    press('day-list');
    key('d');
    fireEvent.pointerDown(document.body);
    key('c');
    key('d');
    expect(commands.checkOff).toBeUndefined();
  });

  it('A and C fold the sides, F and B open their cards, N goes to the capture bar', () => {
    localStorage.removeItem('prisms.myday.sides');
    mount();
    key('a');
    expect(screen.getByTestId('day-agenda').hasAttribute('data-shut')).toBe(false);
    key('a');
    expect(screen.getByTestId('day-agenda').hasAttribute('data-shut')).toBe(true);
    key('f');
    expect(screen.getByTestId('day-make-focus').getAttribute('aria-selected')).toBe('true');
    key('Escape');
    expect(screen.queryByTestId('day-make')).toBeNull();
    key('b');
    expect(screen.getByTestId('day-make-event').getAttribute('aria-selected')).toBe('true');
    key('Escape');
    key('n');
    expect(document.activeElement).toBe(screen.getByTestId('myday-capture-title'));
  });

  it('Escape shuts the task that is open', async () => {
    mount();
    open(t.due);
    key('Escape');
    await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
    expect(screen.queryByTestId(`task-open-${t.due.id}`)).toBeNull();
  });
});

describe('focus time', () => {
  /** A session from noon to two that holds these, by their nodes. */
  const session = (...held: Node[]) => block('b-focus', null, at(12), 120, { title: 'Focus time', focusTasks: held.map((n) => ({ id: n.id, title: n.title, done: n.completed_at !== null })) });
  beforeEach(() => {
    state.blocks = [session(t.loose, t.big)];
  });

  it('is one stop with its tasks in it, which are on the day then', () => {
    mount();
    expect(stopIds()).toEqual(['Focus time']);
    expect(text('stop-b-focus')).toContain('2 of 2 to do');
    expect(titles()).toEqual(['Call the plumber', 'Ask Noor', 'Order samples']);
    const hour = screen.getByTestId('hour-b-focus');
    expect(hour.className).toContain('px-dy-bk--focus');
    expect(hour.textContent).toBe('Focus time2 of 2 to doPick a colourWrite the chapter');
    expect(text('day-idle')).toContain('Up next: Pick a colour');
  });

  it('pointed at, its stop and its block light up together', () => {
    mount();
    fireEvent.pointerOver(screen.getByTestId('hour-b-focus'));
    expect(screen.getByTestId('stop-b-focus').hasAttribute('data-lit')).toBe(true);
    fireEvent.pointerOver(screen.getByTestId('day-now'));
    expect(screen.getByTestId('stop-b-focus').hasAttribute('data-lit')).toBe(false);
  });

  it('is worked through where it stands, and its card takes tasks out and in', async () => {
    mount();
    press(`focus-check-${t.loose.id}`);
    await settle();
    expect(commands.checkOff).toHaveBeenCalledWith(t.loose.id, undefined);
    press('stop-open-b-focus');
    press(`focus-remove-${t.big.id}`);
    expect(commands.updateBlock).toHaveBeenLastCalledWith({ id: 'b-focus', focusTasks: [t.loose.id] });
    press('day-card-add');
    press(`day-card-add-${t.due.id}`);
    expect(commands.updateBlock).toHaveBeenLastCalledWith({ id: 'b-focus', focusTasks: [t.loose.id, t.big.id, t.due.id] });
  });

  it('all done, its time is free again', () => {
    state.available = state.available.filter((x) => ![t.loose.id, t.big.id].includes((x as MyDayItem).task.id));
    state.blocks = [session({ ...t.loose, completed_at: NOW }, { ...t.big, completed_at: NOW })];
    mount();
    expect(screen.queryByTestId('hour-b-focus')).toBeNull();
    expect(screen.getByTestId('day-gap-465')).toBeTruthy();
  });
});
