// @vitest-environment jsdom
/**
 * Dragging onto the Agenda week: what the pointer shows you, what the drop
 * actually writes, and what the calendar says afterwards about a placement it
 * no longer refuses.
 *
 * Two load-bearing properties:
 *  - the dashed outline and the drop are the SAME number, so the calendar can
 *    never promise 9:30 and commit 9:00;
 *  - a clash is reported, never enforced — the drop lands, the block wears a
 *    caution, and it is drawn BESIDE what it clashes with (a block hidden
 *    underneath another would hide its own caution too).
 *
 * `@prisms/ui` hooks are mocked so the screen renders without a PowerSync
 * runtime; the scheduling core (`validWindowsFor`) stays REAL, so "free" here
 * means what it means in the app. `createElement` (no JSX in the test) matches
 * the repo's screen-test setup.
 */
import { createElement } from 'react';

import { asEpochMillis, localInstant, type Instant } from '@prisms/core';
import { visionHex, type Agenda as AgendaData, type AgendaBlock, type AgendaEntry, type AgendaTask } from '@prisms/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SNAP_KEY } from '../src/agenda-snap';
import { installMemoryStorage } from './util/memory-storage';

const TZ = 'UTC'; // the grid is wall-clock, so UTC keeps the arithmetic readable
const NOW = '2026-05-04T12:00:00.000Z'; // a Monday: the week shown runs Mon 4 – Sun 10
/** Columns of the rendered week (Monday first): [0] is today. */
const FREE_DAY = '2026-05-07'; // col 3 — nothing on it
const BUSY_DAY = '2026-05-08'; // col 4 — holds the block that gets moved
const CLASH_DAY = '2026-05-09'; // col 5 — holds the placements that went wrong
const FREE_COL = 3;
const BUSY_COL = 4;
const CLASH_COL = 5;

const HOUR_PX = 44; // must match the Agenda's own grid
const GRID_START_HOUR = 0; // the grid shows the whole day (and scrolls)
/** Pixels down the column body for a wall-clock time on the grid. */
const px = (hour: number, minute = 0) => (((hour - GRID_START_HOUR) * 60 + minute) * HOUR_PX) / 60;

const at = (date: string, hour: number, minute = 0): Instant => localInstant(date, GRID_START_HOUR, TZ, (hour - GRID_START_HOUR) * 60 + minute);

const commandFns = new Map<string, ReturnType<typeof vi.fn>>();
const command = (name: string) => {
  if (!commandFns.has(name)) commandFns.set(name, vi.fn(async () => undefined));
  return commandFns.get(name)!;
};
const commands = new Proxy({} as Record<string, unknown>, { get: (_t, p: string) => command(p) });

/** Only `.id`, `.title` and `.description` (for the details mark) are read off the node here — the rest is not this screen's business. */
const node = (id: string, title: string) => ({ id, title, description: '' }) as AgendaTask['task'];

const task = (id: string, title: string, minutes: number, scheduled = false): AgendaTask => ({
  task: node(id, title),
  schedulable: { id, estimateMinutes: minutes },
  estimated: true,
  scheduled,
  kind: 'task',
});

const block = (
  id: string,
  taskId: string | null,
  title: string,
  date: string,
  fromHour: number,
  toHour: number,
  opts: { blockKind?: 'task' | 'timeblock' | 'break'; blocksOthers?: boolean; note?: string; plannedMinutes?: number | null } = {},
): AgendaBlock => ({
  id,
  taskId,
  blockKind: opts.blockKind ?? (taskId === null ? 'timeblock' : 'task'),
  title,
  note: opts.note ?? '',
  blocksOthers: opts.blocksOthers ?? true,
  plannedMinutes: opts.plannedMinutes ?? null,
  allDay: false,
  startsAt: at(date, Math.floor(fromHour), Math.round((fromHour % 1) * 60)),
  endsAt: at(date, Math.floor(toHour), Math.round((toHour % 1) * 60)),
  status: 'committed',
  anchored: false,
  justified: true,
  suggestionReason: null,
  superseded: false,
  provenance: {
    source_kind: 'user',
    source_id: null,
    source_detail: {},
    created_by_command_id: null,
    last_modified_by_command_id: null,
  },
});

const TODO = task('t1', 'Write the retro', 60);
// estimated at 45m but placed as a 1h block: a move must keep the block's own length
const PLACED = task('t2', 'Ship the fix', 45, true);
const OTHER = task('t3', 'Everything else', 60, true);

const MOVABLE = block('b1', 't2', 'Ship the fix', BUSY_DAY, 9, 10);
/** Two placements that were allowed to land on top of each other. */
const CLASH_A = block('b2', 't3', 'Standup', CLASH_DAY, 10, 11);
const CLASH_B = block('b3', 't3', 'Design review', CLASH_DAY, 10.5, 11.5);
/** …and one dropped before the day's hours open. */
const DAWN = block('b4', 't3', 'Dawn patrol', CLASH_DAY, 6.5, 7.5);
const BLOCKS = [MOVABLE, CLASH_A, CLASH_B, DAWN];
/** Logged time in the small hours: the grid shows the whole day, so both are drawn. */
const EARLY_ENTRIES: AgendaEntry[] = [
  { id: 'e1', taskId: 't3', title: 'Night shift', startsAt: at(FREE_DAY, 2), endsAt: at(FREE_DAY, 8) },
  { id: 'e2', taskId: 't3', title: 'Insomnia', startsAt: at(FREE_DAY, 2), endsAt: at(FREE_DAY, 4) },
];

let extraBlocks: AgendaBlock[] = [];
/** Where the hook's planning horizon starts (now, unless a test moves it). */
let horizonFrom: Instant | null = null;

function agendaData(): AgendaData {
  const now = horizonFrom ?? asEpochMillis(Date.parse(NOW));
  const allBlocks = [...BLOCKS, ...extraBlocks];
  return {
    input: {
      tasks: [TODO.schedulable, PLACED.schedulable, OTHER.schedulable],
      committed: allBlocks.map((b) => ({
        id: b.id,
        taskId: b.taskId,
        startsAt: b.startsAt,
        endsAt: b.endsAt,
        anchored: b.anchored,
        blocksOthers: b.blocksOthers,
      })),
      // the app's own default window: 8am–8pm, so 7am is genuinely out of hours
      windows: [{ id: 'day', startMinute: 8 * 60, endMinute: 20 * 60 }],
      timezone: TZ,
      horizon: { from: now, to: asEpochMillis(now + 7 * 86_400_000) },
      mode: 'greedy',
    },
    tasksById: new Map([TODO, PLACED, OTHER].map((t) => [t.task.id, t.schedulable])),
    blocks: allBlocks,
    entries: EARLY_ENTRIES,
    todo: [TODO],
    allTasks: [TODO, PLACED, OTHER],
  };
}

const { SETTINGS } = vi.hoisted(() => ({ SETTINGS: { reservedHours: [{ start: 1200, end: 480 }, { start: 720, end: 780 }], reservedHoursSet: true } }));
vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const { buildTreeIndex } = await import('@prisms/core');
  const tree = buildTreeIndex([]); // one, so the list's memo holds
  return {
    ...actual,
    useRunningTimers: () => ({ timers: [], splitWays: 0 }), // the lists' running dot reads the open timers
    useAgenda: () => agendaData(),
    useAgendaPlans: () => [],
    // the side list's other choices (Available now, the project lists) — not this test's business
    useBlockedTasks: () => [],
    useTaskLoggedMinutes: () => new Map(),
    useMyDayAvailable: () => [],
    useNodeTree: () => tree,
    useCommands: () => commands,
    useIsHydrated: () => true,
    useJournalMonths: () => ({ entries: [], isLoading: false, isSettled: true }),
    useBlockTags: () => [],
    useTagCatalog: () => [],
    // the hours column shades the reserved hours (Settings): 8pm → 8am, and a lunch hour
    useUserSettings: () => SETTINGS,
  };
});

// a row's plain click opens the task's details
const { openDetail } = vi.hoisted(() => ({ openDetail: vi.fn() }));
vi.mock('../src/components/TaskDetail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/TaskDetail')>()),
  useOptionalTaskDetail: () => ({ open: openDetail, restoreEntry: vi.fn(), rowProps: vi.fn() }),
}));

// the note panel drags in TipTap, which cannot run in jsdom and has no part in this
vi.mock('../src/components/DayJournal', async () => {
  const { createElement: h } = await import('react');
  return { DayJournalPanel: () => h('div', { 'data-testid': 'journal-stub' }) };
});

// Imported AFTER the mocks (vitest hoists vi.mock).
import { Agenda } from '../src/screens/Agenda';

const CTX = { userId: 'u1', deviceId: 'web-1', now: () => NOW };

/**
 * jsdom has no layout, so every rect is zero. The Agenda positions everything
 * absolutely with an inline `top`, and that is the only geometry the drag math
 * reads — so serve it back as the rect. The drop overlay covers its column body
 * and carries no inline top, which is exactly the 0 it should report, so
 * `clientY` in these tests means "pixels down the column body".
 */
function stubLayout(): () => void {
  const proto = Element.prototype;
  const original = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    const top = Number.parseFloat(this.style?.top || '0') || 0;
    const height = Number.parseFloat(this.style?.height || '0') || 0;
    return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  };
  return () => {
    proto.getBoundingClientRect = original;
  };
}

let storage: Storage;
let restoreLayout: () => void;

beforeEach(() => {
  storage = installMemoryStorage();
  restoreLayout = stubLayout();
  commandFns.clear();
  openDetail.mockClear();
  horizonFrom = null;
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  restoreLayout();
  storage.clear();
});

const mount = () => render(createElement(Agenda, { ctx: CTX }));
describe('the Today button', () => {
  it('is My Day while today is on show and picked, and goes there', () => {
    const go = vi.fn();
    render(createElement(Agenda, { ctx: CTX, onNavigate: go }));
    expect(screen.queryByTestId('week-today')).toBeNull();
    fireEvent.click(screen.getByTestId('agenda-my-day'));
    expect(go).toHaveBeenCalledWith('/');
  });

  it('is Today with another day picked, and picks today again', () => {
    render(createElement(Agenda, { ctx: CTX, onNavigate: vi.fn() }));
    fireEvent.keyDown(screen.getByTestId('day-head-2'), { key: 'Enter' });
    expect(screen.queryByTestId('agenda-my-day')).toBeNull();
    fireEvent.click(screen.getByTestId('week-today'));
    expect(screen.getByTestId('agenda-my-day').textContent).toBe('My Day');
  });
});

/**
 * Press an item and carry it past the lift distance, so it is picked up at
 * once rather than after the hold (a plain press only opens it). The lift
 * starts from where the press began, so the item is held from there.
 */
function pickUp(el: HTMLElement, init: { clientX?: number; clientY?: number }) {
  fireEvent.mouseDown(el, { button: 0, ...init });
  fireEvent.mouseMove(window, { clientX: (init.clientX ?? 0) + 20, clientY: init.clientY ?? 0 });
}
/** A plain click — press, release, click — on the same element, no travel. */
function clickOn(el: HTMLElement, init: { clientX?: number; clientY?: number } = {}) {
  fireEvent.mouseDown(el, { button: 0, ...init });
  fireEvent.mouseUp(el, init);
  fireEvent.click(el, init);
}
const col = (n: number) => screen.getByTestId(`drop-col-${n}`);
const preview = (n: number) => screen.queryByTestId(`drop-preview-${n}`);
const blockedShapes = (n: number) => [...col(n).querySelectorAll<HTMLElement>('.px-cal-blocked')];
/** What the floating block says about the slot it would land in. */
const ghostTime = () => screen.queryByTestId('drag-ghost-time')?.textContent ?? '';
/**
 * The held item is centred on the cursor, so for the hour-long to-do the
 * pointer sits half an hour (HALF px) below the top of the slot it would fill.
 */
const HALF = HOUR_PX / 2;
/** A pointer spot between snap lines: 204.5 minutes past 6am. */
const Y = px(6) + 150;

/** Grab a to-do row and hold it so the slot it would fill starts at `top` in column `n`. */
function dragTodoOver(n: number, top: number, testId = 'todo-t1') {
  pickUp(screen.getByTestId(testId), { clientX: 0, clientY: 0 });
  fireEvent.mouseMove(col(n), { clientY: top + HALF });
}

describe('time in the small hours', () => {
  it('is on the grid, which runs from midnight', () => {
    mount();
    const shown = [...screen.getByTestId(`day-${FREE_COL}`).querySelectorAll<HTMLElement>('.px-cal-entry')];
    expect(shown.map((e) => e.textContent)).toEqual(['Night shift', 'Insomnia']);
    expect(shown[0]!.style.top).toBe(`${px(2)}px`);
    expect(shown[0]!.style.height).toBe(`${px(8) - px(2)}px`);
  });
});

describe('the hours column', () => {
  it('shades the reserved hours, one band per stretch (an overnight one split at midnight)', () => {
    mount();
    const bands = [...document.querySelectorAll<HTMLElement>('.px-cal-gutter-reserved')].map((b) => [b.style.top, b.style.height]);
    expect(bands).toEqual([
      [`${px(0)}px`, `${px(8)}px`],
      [`${px(12)}px`, `${px(13) - px(12)}px`],
      [`${px(20)}px`, `${px(24) - px(20)}px`],
    ]);
  });
});

describe('the item being dragged', () => {
  it('rides the cursor from the moment it is picked up', () => {
    mount();
    expect(screen.queryByTestId('drag-ghost')).toBeNull();
    pickUp(screen.getByTestId('todo-t1'), { clientX: 200, clientY: 300 });
    const ghost = screen.getByTestId('drag-ghost');
    expect(ghost.textContent).toContain('Write the retro');
    expect(ghost.textContent).toContain('1h');
    // the mockup's card, riding just below and right of the cursor from the
    // moment it is picked up — no first-move jump
    expect(ghost.style.transform).toBe('translate3d(206px, 306px, 0)');
    fireEvent.mouseMove(window, { clientX: 260, clientY: 340 });
    expect(ghost.style.transform).toBe('translate3d(266px, 346px, 0)');
  });

  it('floats in a committed block’s colours for a task row (grey is for Inbox items)', () => {
    mount();
    pickUp(screen.getByTestId('todo-t1'), { clientX: 200, clientY: 300 });
    expect(screen.getByTestId('drag-ghost').classList.contains('px-drag-ghost--grey')).toBe(false);
  });

  it('wears the colour picked for the task in the list, on its button and under the cursor', () => {
    TODO.task.attributes = { agenda_color: 'rose' };
    try {
      mount();
      const row = screen.getByTestId('todo-t1');
      expect(row.style.getPropertyValue('--px-vc')).toBe(visionHex('rose'));
      expect(screen.getByTestId('agenda-sched-open').querySelector<HTMLElement>('.px-ag-dock-dots i')!.style.getPropertyValue('--px-vc')).toBe(visionHex('rose'));
      pickUp(row, { clientX: 200, clientY: 300 });
      expect(screen.getByTestId('drag-ghost').style.getPropertyValue('--px-vc')).toBe(visionHex('rose'));
    } finally {
      TODO.task.attributes = {};
    }
  });

  it('lets go of the calendar when the drag ends', () => {
    mount();
    dragTodoOver(FREE_COL, px(9, 30));
    expect(preview(FREE_COL)).not.toBeNull();
    fireEvent.mouseUp(window);
    expect(screen.queryByTestId('drag-ghost')).toBeNull();
    expect(preview(FREE_COL)).toBeNull();
    expect(document.querySelectorAll('.px-cal-blocked')).toHaveLength(0);
  });
});

describe('where the item does not fit', () => {
  it('stripes the out-of-hours ends of a free day, and leaves the hours it fits plain', () => {
    mount();
    pickUp(screen.getByTestId('todo-t1'), { clientX: 0, clientY: 0 });
    const shapes = blockedShapes(FREE_COL);
    // midnight–8am and 8pm–midnight around the 8am–8pm day: ONE shape per stretch
    expect(shapes.map((el) => el.dataset.spanMin)).toEqual(['480', '240']);
    expect(shapes[0]!.style.top).toBe('0px');
    expect(shapes[1]!.style.top).toBe(`${px(20)}px`);
    expect(shapes[1]!.style.height).toBe(`${px(24) - px(20)}px`);
  });

  it('stripes only the out-of-hours ends on days before today, as on any other day', () => {
    // the hook plans from now: here "now" is Thursday noon, three days into the week shown
    horizonFrom = at(FREE_DAY, 12);
    mount();
    pickUp(screen.getByTestId('todo-t1'), { clientX: 0, clientY: 0 });
    // Tuesday is past, but a drop is allowed there: not striped whole, just its ends
    expect(blockedShapes(1).map((el) => el.dataset.spanMin)).toEqual(['480', '240']);
    // …and Thursday's own morning too
    expect(blockedShapes(FREE_COL).map((el) => el.dataset.spanMin)).toEqual(['480', '240']);
  });

  it('stripes the hour another scheduled task already holds', () => {
    mount();
    pickUp(screen.getByTestId('todo-t1'), { clientX: 0, clientY: 0 });
    const spans = blockedShapes(BUSY_COL).map((el) => el.dataset.spanMin);
    expect(spans).toEqual(['480', '60', '240']); // to 8am, the 9am block, from 8pm
  });

  it('no longer outlines the stretches it does fit', () => {
    mount();
    pickUp(screen.getByTestId('todo-t1'), { clientX: 0, clientY: 0 });
    expect(document.querySelectorAll('.px-cal-free')).toHaveLength(0);
  });

  it('leaves no per-hour rectangles behind at all', () => {
    // the stacked-cell grid this replaced
    mount();
    pickUp(screen.getByTestId('todo-t1'), { clientX: 0, clientY: 0 });
    expect(document.querySelectorAll('.px-cal-cell')).toHaveLength(0);
  });

  it('shows nothing until something is being dragged', () => {
    mount();
    expect(document.querySelectorAll('.px-cal-blocked')).toHaveLength(0);
  });
});

describe('the outline where the drop would land', () => {
  it('appears only once the pointer is over the week', () => {
    mount();
    pickUp(screen.getByTestId('todo-t1'), { clientX: 0, clientY: 0 });
    expect(document.querySelectorAll('.px-cal-preview')).toHaveLength(0);
    fireEvent.mouseMove(col(FREE_COL), { clientY: px(9, 30) });
    expect(document.querySelectorAll('.px-cal-preview')).toHaveLength(1);
  });

  it('reports the exact time the item would occupy', () => {
    mount();
    dragTodoOver(FREE_COL, px(9, 30));
    const el = preview(FREE_COL)!;
    expect(el.dataset.startMin).toBe('570'); // 9:30, as minutes past midnight
    expect(el.style.height).toBe(`${HOUR_PX}px`); // its real duration, not a stub
    expect(el.style.top).toBe(`${px(9, 30)}px`);
    // the carried card says when, and so does the outline, in its corner (mockup B)
    expect(ghostTime()).toContain('9:30am – 10:30am');
    expect(el.textContent).toBe('9:30am – 10:30am');
  });

  it('is the only mark of the slot — no hour band lights up', () => {
    mount();
    dragTodoOver(FREE_COL, px(9, 30));
    expect(document.querySelectorAll('.px-cal-hot')).toHaveLength(0);
  });

  it('is centred under the hand, like the floating block', () => {
    mount();
    pickUp(screen.getByTestId('todo-t1'), { clientX: 0, clientY: 0 });
    fireEvent.mouseMove(col(FREE_COL), { clientY: px(10) }); // pointer at 10am, an hour-long task
    expect(preview(FREE_COL)!.dataset.startMin).toBe('570'); // so it would fill 9:30–10:30
  });

  it('follows the pointer across columns without leaving a trail', () => {
    mount();
    dragTodoOver(FREE_COL, px(9, 30));
    // the pointer enters the next column BEFORE the old one hears it left, which
    // is the ordering an unguarded mouseleave would blank the fresh preview on
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(14) + HALF });
    fireEvent.mouseLeave(col(FREE_COL));
    expect(preview(FREE_COL)).toBeNull();
    expect(preview(BUSY_COL)!.dataset.startMin).toBe('840'); // 2pm
    expect(document.querySelectorAll('.px-cal-preview')).toHaveLength(1);
  });

  it('goes away when the pointer leaves the calendar', () => {
    mount();
    dragTodoOver(FREE_COL, px(9, 30));
    fireEvent.mouseLeave(col(FREE_COL));
    expect(document.querySelectorAll('.px-cal-preview')).toHaveLength(0);
    expect(screen.queryByTestId('drag-ghost')).not.toBeNull(); // still held, just not over a day
    expect(blockedShapes(FREE_COL)).toHaveLength(2); // …and the day still shows where it cannot go
    expect(ghostTime()).toBe(''); // off the week, the floating block shows its length instead
  });
});

describe('the snap grid', () => {
  // One pointer position, five preferences. Y is 204.5 minutes past 6am —
  // deliberately between lines, so each grid has to round it differently.
  const CASES: [number, string, string][] = [
    [5, '565', '9:25am'],
    [10, '560', '9:20am'],
    [15, '570', '9:30am'],
    [30, '570', '9:30am'],
    [60, '540', '9am'],
  ];

  it.each(CASES)('snaps to %i-minute steps', (minutes, startMin, label) => {
    storage.setItem(SNAP_KEY, String(minutes));
    mount();
    dragTodoOver(FREE_COL, Y);
    const el = preview(FREE_COL)!;
    expect(el.dataset.startMin).toBe(startMin);
    expect(ghostTime()).toContain(label);
  });

  it('is 15 minutes when nothing has been chosen', () => {
    mount();
    dragTodoOver(FREE_COL, Y);
    expect(preview(FREE_COL)!.dataset.startMin).toBe('570');
  });
});

describe('the drop', () => {
  it('writes the minute the outline promised, not the hour it sits in', async () => {
    mount();
    dragTodoOver(FREE_COL, Y);
    expect(ghostTime()).toContain('9:30am');
    await act(async () => {
      fireEvent.mouseUp(col(FREE_COL), { clientY: Y + HALF });
    });
    expect(command('createBlock')).toHaveBeenCalledWith({
      taskId: 't1',
      startsAt: `${FREE_DAY}T09:30:00.000Z`,
      endsAt: `${FREE_DAY}T10:30:00.000Z`,
    });
  });

  it('says it was scheduled, with an Undo that takes the new block off again', async () => {
    command('createBlock').mockResolvedValueOnce('new-block');
    mount();
    dragTodoOver(FREE_COL, Y);
    await act(async () => {
      fireEvent.mouseUp(col(FREE_COL), { clientY: Y + HALF });
    });
    expect(screen.getByTestId('agenda-toast').textContent).toContain('Scheduled Write the retro');
    await act(async () => {
      fireEvent.click(screen.getByTestId('agenda-toast-undo'));
    });
    expect(command('deleteBlock')).toHaveBeenCalledWith('new-block');
  });

  it('places at a finer minute when the grid is finer', async () => {
    storage.setItem(SNAP_KEY, '5');
    mount();
    dragTodoOver(FREE_COL, Y);
    await act(async () => {
      fireEvent.mouseUp(col(FREE_COL), { clientY: Y + HALF });
    });
    expect(command('createBlock')).toHaveBeenCalledWith({
      taskId: 't1',
      startsAt: `${FREE_DAY}T09:25:00.000Z`,
      endsAt: `${FREE_DAY}T10:25:00.000Z`,
    });
  });

  it('marks a clean outline as such', () => {
    mount();
    dragTodoOver(FREE_COL, px(9, 30));
    expect(preview(FREE_COL)!.dataset.conflict).toBe('false');
    expect(preview(FREE_COL)!.className).not.toContain('px-cal-preview--clash');
  });
});

describe('a placement the calendar would rather you did not make', () => {
  it('is accepted outside your hours, and warns before the mouse comes up', async () => {
    mount();
    dragTodoOver(FREE_COL, px(7)); // 7am — the day's hours open at 8
    const el = preview(FREE_COL)!;
    expect(el.dataset.conflict).toBe('true');
    expect(el.dataset.problems).toBe('outside-hours');
    expect(el.className).toContain('px-cal-preview--clash');
    await act(async () => {
      fireEvent.mouseUp(col(FREE_COL), { clientY: px(7) + HALF });
    });
    // the drop LANDS — it used to be silently thrown away
    expect(command('createBlock')).toHaveBeenCalledWith({
      taskId: 't1',
      startsAt: `${FREE_DAY}T07:00:00.000Z`,
      endsAt: `${FREE_DAY}T08:00:00.000Z`,
    });
  });

  it('is accepted on top of another scheduled task, and says which problem it is', async () => {
    mount();
    dragTodoOver(BUSY_COL, px(9, 30)); // straight onto the 9–10 block
    const el = preview(BUSY_COL)!;
    expect(el.dataset.conflict).toBe('true');
    expect(el.dataset.problems).toBe('overlap');
    await act(async () => {
      fireEvent.mouseUp(col(BUSY_COL), { clientY: px(9, 30) + HALF });
    });
    expect(command('createBlock')).toHaveBeenCalledWith({
      taskId: 't1',
      startsAt: `${BUSY_DAY}T09:30:00.000Z`,
      endsAt: `${BUSY_DAY}T10:30:00.000Z`,
    });
  });

  it('reports both problems at once when both are true', () => {
    mount();
    dragTodoOver(CLASH_COL, px(7)); // 7am, on top of the dawn block
    expect(preview(CLASH_COL)!.dataset.problems).toBe('overlap outside-hours');
  });
});

describe('the caution a placed block wears', () => {
  it('is absent from a block that sits cleanly', () => {
    mount();
    expect(screen.queryByTestId('conflict-b1')).toBeNull();
    expect(screen.getByTestId('block-b1').dataset.conflict).toBe('false');
  });

  it('marks both sides of an overlap', () => {
    mount();
    for (const id of ['b2', 'b3']) {
      expect(screen.getByTestId(`block-${id}`).dataset.conflict).toBe('true');
      expect(screen.getByTestId(`conflict-${id}`).dataset.problems).toBe('overlap');
    }
  });

  it('marks a block dropped outside your hours', () => {
    mount();
    expect(screen.getByTestId('conflict-b4').dataset.problems).toBe('outside-hours');
  });

  it('says what is wrong in words, not just in colour', () => {
    mount();
    expect(screen.getByTestId('conflict-b2').textContent).toContain('overlaps a blocking timeblock');
    expect(screen.getByTestId('conflict-b4').textContent).toContain('outside your scheduling hours');
  });

  it('sits in the block, so it travels with it', () => {
    mount();
    expect(screen.getByTestId('block-b2').contains(screen.getByTestId('conflict-b2'))).toBe(true);
  });
});

describe('two scheduled tasks on the same minutes', () => {
  it('splits the column so neither hides the other — nor the other’s caution', () => {
    mount();
    const a = screen.getByTestId('block-b2');
    const b = screen.getByTestId('block-b3');
    expect(a.style.left).toBe('0%');
    expect(a.style.right).toBe('50%');
    expect(b.style.left).toBe('50%');
    expect(b.style.right).toBe('0%');
  });

  it('leaves a block that clashes with nothing at full width', () => {
    mount();
    for (const id of ['b1', 'b4']) {
      expect(screen.getByTestId(`block-${id}`).style.left).toBe('0%');
      expect(screen.getByTestId(`block-${id}`).style.right).toBe('0%');
    }
  });
});

describe('moving a block that is already placed', () => {
  /** Grab the 9am block by its middle (9:30), where a moved block is always held. */
  const grabMidBlock = () => pickUp(screen.getByTestId('block-b1'), { clientY: px(9, 30) });

  it('is held by its middle, so a block grabbed there stays put', () => {
    mount();
    grabMidBlock();
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(9, 30) }); // held still
    expect(preview(BUSY_COL)!.dataset.startMin).toBe('540'); // still 9am, where it already is
  });

  it('does not count the place it is leaving as a clash with itself', () => {
    mount();
    grabMidBlock();
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(9, 30) });
    expect(preview(BUSY_COL)!.dataset.conflict).toBe('false');
  });

  it('moves by how far the pointer moved', () => {
    mount();
    grabMidBlock();
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(10, 30) }); // an hour down
    expect(preview(BUSY_COL)!.dataset.startMin).toBe('600'); // 10am
    expect(ghostTime()).toContain('10am – 11am');
  });

  it('is held exactly where it was grabbed: by its top, its top stays under the hand', () => {
    mount();
    pickUp(screen.getByTestId('block-b1'), { clientY: px(9, 5) }); // 5 minutes into the 9–10 block
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(11, 5) }); // two hours down
    expect(preview(BUSY_COL)!.dataset.startMin).toBe('660'); // 11am, not 10:30 as the middle would put it
  });

  it('…and by its foot, its foot stays under the hand', () => {
    mount();
    pickUp(screen.getByTestId('block-b1'), { clientY: px(9, 50) });
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(11, 50) });
    expect(preview(BUSY_COL)!.dataset.startMin).toBe('660');
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(9, 50) }); // back where it was grabbed
    expect(preview(BUSY_COL)!.dataset.startMin).toBe('540'); // where it already is
  });

  it('commits the move to the snapped time', async () => {
    mount();
    grabMidBlock();
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(10, 30) });
    await act(async () => {
      fireEvent.mouseUp(col(BUSY_COL), { clientY: px(10, 30) });
    });
    expect(command('moveBlock')).toHaveBeenCalledWith('b1', `${BUSY_DAY}T10:00:00.000Z`, `${BUSY_DAY}T11:00:00.000Z`);
  });

  it('says where it went in a toast whose Undo puts it back', async () => {
    mount();
    grabMidBlock();
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(10, 30) });
    await act(async () => {
      fireEvent.mouseUp(col(BUSY_COL), { clientY: px(10, 30) });
    });
    expect(screen.getByTestId('agenda-toast').textContent).toMatch(/^Moved .+ to Fri 8 at 10am/);
    await act(async () => {
      fireEvent.click(screen.getByTestId('agenda-toast-undo'));
    });
    expect(command('moveBlock')).toHaveBeenLastCalledWith('b1', `${BUSY_DAY}T09:00:00.000Z`, `${BUSY_DAY}T10:00:00.000Z`);
  });

  it('stays put when it is anchored, and the toast says why', () => {
    extraBlocks = [{ ...block('anc1', 't3', 'Exam', FREE_DAY, 14, 15), anchored: true }];
    try {
      mount();
      pickUp(screen.getByTestId('block-anc1'), { clientY: px(14, 30) });
      expect(screen.queryByTestId('drag-ghost')).toBeNull();
      expect(screen.getByTestId('agenda-toast').textContent).toBe(`Exam is anchored — it can't be moved`);
    } finally {
      extraBlocks = [];
    }
  });

  it('is put back with Escape, and nothing is written', () => {
    mount();
    grabMidBlock();
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(10, 30) });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('drag-ghost')).toBeNull();
    expect(screen.queryByTestId(`drop-col-${BUSY_COL}`)).toBeNull(); // the week takes no drop now
    fireEvent.mouseUp(window);
    expect(command('moveBlock')).not.toHaveBeenCalled();
  });

  it('keeps the block’s own length, not the task’s estimate', () => {
    mount();
    grabMidBlock();
    fireEvent.mouseMove(col(BUSY_COL), { clientY: px(10, 30) });
    expect(preview(BUSY_COL)!.style.height).toBe(`${HOUR_PX}px`); // 1h block, though the task says 45m
  });

  it('has a grip on its top to hold it by', () => {
    mount();
    const grip = screen.getByTestId('move-b1');
    expect(screen.getByTestId('block-b1').firstElementChild).toBe(grip);
    pickUp(grip, { clientY: px(9) });
    expect(screen.queryByTestId('drop-col-0')).not.toBeNull(); // the drag is live
  });

  it('is only selected by a click — nothing is picked up or written', async () => {
    mount();
    const block = screen.getByTestId('block-b1');
    fireEvent.mouseDown(block, { button: 0, clientX: 40, clientY: px(9, 30) });
    fireEvent.mouseMove(window, { clientX: 42, clientY: px(9, 30) + 2 }); // a hand's jitter
    expect(screen.queryByTestId('drop-col-0')).toBeNull(); // not lifted
    await act(async () => {
      fireEvent.mouseUp(block, { clientX: 42, clientY: px(9, 30) + 2 });
      fireEvent.click(block);
    });
    expect(command('moveBlock')).not.toHaveBeenCalled();
    expect(screen.getByTestId('block-tags-b1')).toBeTruthy(); // its card opened over the list
  });

  it('is picked up once the press is held, and not before', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date(NOW));
    mount();
    fireEvent.mouseDown(screen.getByTestId('block-b1'), { button: 0, clientX: 40, clientY: px(9, 30) });
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.queryByTestId('drop-col-0')).toBeNull();
    act(() => void vi.advanceTimersByTime(100));
    expect(screen.queryByTestId('drop-col-0')).not.toBeNull(); // held: the drag is live
    expect(screen.getByTestId('drag-ghost').style.visibility).toBe(''); // and shown at once
  });

  it('is not opened by the release that ends a drag', async () => {
    mount();
    const block = screen.getByTestId('block-b1');
    pickUp(block, { clientX: 40, clientY: px(9, 30) });
    await act(async () => {
      fireEvent.mouseUp(col(BUSY_COL), { clientX: 40, clientY: px(9, 30) });
      fireEvent.click(block); // a release over the block it came from
    });
    expect(screen.queryByTestId('timeblock-card')).toBeNull();
  });
});

describe('a row of the task list', () => {
  it('opens the task’s details on a plain click, and picks nothing up', () => {
    mount();
    clickOn(screen.getByTestId('todo-t1'), { clientX: 10, clientY: 10 });
    expect(screen.queryByTestId('drag-ghost')).toBeNull();
    expect(openDetail).toHaveBeenCalledWith('t1');
  });

  it('is carried, not opened, when dragged', () => {
    mount();
    const row = screen.getByTestId('todo-t1');
    pickUp(row, { clientX: 10, clientY: 10 });
    expect(screen.getByTestId('drag-ghost')).toBeTruthy();
    fireEvent.mouseUp(row);
    fireEvent.click(row);
    expect(openDetail).not.toHaveBeenCalled();
  });
});

describe('the block card', () => {
  it('closes on a press anywhere else, and stays for a press inside it', () => {
    mount();
    clickOn(screen.getByTestId('block-b1'));
    fireEvent.mouseDown(screen.getByTestId('timeblock-card'));
    expect(screen.getByTestId('timeblock-card')).toBeTruthy();
    fireEvent.mouseDown(screen.getByTestId('journal-stub'));
    expect(screen.queryByTestId('timeblock-card')).toBeNull();
  });

  it('has no why? button, and offers the task’s details', () => {
    mount();
    clickOn(screen.getByTestId('block-b1'));
    expect(screen.queryByTestId('why-block-b1')).toBeNull();
    expect(screen.getByTestId('tb-open-task').textContent).toBe('Open details');
  });
});

describe('resizing a placed block by its bottom edge', () => {
  it('follows the pointer on the snap grid and says the new times while held', async () => {
    mount();
    fireEvent.mouseDown(screen.getByTestId('resize-b1'), { clientY: px(10) });
    fireEvent.mouseMove(window, { clientY: px(11, 20) }); // nearest 15-minute line: 11:15
    expect(screen.getByTestId('block-b1').dataset.durationMin).toBe('135');
    expect(screen.getByTestId('resize-time-b1').textContent).toBe('9am – 11:15am');
    await act(async () => {
      fireEvent.mouseUp(window);
    });
    expect(command('moveBlock')).toHaveBeenCalledWith('b1', `${BUSY_DAY}T09:00:00.000Z`, `${BUSY_DAY}T11:15:00.000Z`);
  });

  it('never shrinks below one snap step', async () => {
    mount();
    fireEvent.mouseDown(screen.getByTestId('resize-b1'), { clientY: px(10) });
    fireEvent.mouseMove(window, { clientY: px(7) }); // well above its own start
    await act(async () => {
      fireEvent.mouseUp(window);
    });
    expect(command('moveBlock')).toHaveBeenCalledWith('b1', `${BUSY_DAY}T09:00:00.000Z`, `${BUSY_DAY}T09:15:00.000Z`);
  });

  it('a press on the edge that never travels is a click: it writes nothing', async () => {
    // a jitter used to snap the end to the nearest line — stretching a short block
    // (a 4-second break became 15 minutes) out to a whole snap step
    mount();
    fireEvent.mouseDown(screen.getByTestId('resize-b1'), { clientY: px(10) });
    fireEvent.mouseMove(window, { clientY: px(10) + 3 });
    expect(screen.getByTestId('block-b1').dataset.durationMin).toBe('60');
    await act(async () => {
      fireEvent.mouseUp(window);
    });
    expect(command('moveBlock')).not.toHaveBeenCalled();
  });
});

describe('adding a task by clicking an empty slot', () => {
  const body = (n: number) => screen.getByTestId(`day-body-${n}`);
  const draft = () => screen.queryByTestId('slot-draft');

  it('no hover text about clicking or dragging: empty time, the all-day lane, a block and the draft', () => {
    mount();
    const hints = () => [...document.querySelectorAll<HTMLElement>('.px-cal-col-body, .px-cal-allday, .px-cal-grip, .px-cal-resize, .px-cal-draft')].map((el) => el.title).filter(Boolean);
    expect(screen.getByTestId('move-b1').title).toBe('');
    expect(hints()).toEqual([]);
    fireEvent.mouseDown(body(FREE_COL), { clientY: px(9, 40), button: 0 });
    fireEvent.mouseUp(window);
    expect(screen.getByTestId('slot-draft-resize')).toBeTruthy();
    expect(hints()).toEqual([]);
  });

  it('opens a title field on the slot that was clicked, an hour long', () => {
    mount();
    fireEvent.mouseDown(body(FREE_COL), { clientY: px(9, 40), button: 0 });
    fireEvent.mouseUp(window);
    const d = draft()!;
    expect(d.dataset.startMin).toBe('570'); // the 9:30 slot the pointer was in
    expect(d.dataset.endMin).toBe('630');
    expect(d.textContent).toContain('9:30am – 10:30am');
    expect(document.activeElement).toBe(screen.getByTestId('slot-draft-title'));
  });

  it('makes an Inbox task already scheduled there on Enter', async () => {
    command('createActivity').mockResolvedValue('new-task');
    mount();
    fireEvent.mouseDown(body(FREE_COL), { clientY: px(9, 40), button: 0 });
    fireEvent.mouseUp(window);
    fireEvent.change(screen.getByTestId('slot-draft-title'), { target: { value: '  Dentist ' } });
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('slot-draft-title'), { key: 'Enter' });
    });
    expect(command('createActivity')).toHaveBeenCalledWith({ title: 'Dentist', sortOrder: expect.any(String) });
    expect(command('createBlock')).toHaveBeenCalledWith({
      taskId: 'new-task',
      startsAt: `${FREE_DAY}T09:30:00.000Z`,
      endsAt: `${FREE_DAY}T10:30:00.000Z`,
    });
    expect(draft()).toBeNull();
  });

  it('takes the length of a press dragged down the column', () => {
    mount();
    fireEvent.mouseDown(body(FREE_COL), { clientY: px(9), button: 0 });
    fireEvent.mouseMove(window, { clientY: px(10, 50) });
    expect(draft()!.textContent).toContain('9am – 11am'); // the slot under the pointer is included
    fireEvent.mouseUp(window);
    expect(draft()!.dataset.startMin).toBe('540');
    expect(draft()!.dataset.endMin).toBe('660');
  });

  it('can be dragged upward too', () => {
    mount();
    fireEvent.mouseDown(body(FREE_COL), { clientY: px(11, 5), button: 0 });
    fireEvent.mouseMove(window, { clientY: px(9, 20) });
    fireEvent.mouseUp(window);
    expect(draft()!.textContent).toContain('9:15am – 11:15am');
  });

  it('is thrown away on Escape, and an empty one on blur', async () => {
    mount();
    fireEvent.mouseDown(body(FREE_COL), { clientY: px(9), button: 0 });
    fireEvent.mouseUp(window);
    fireEvent.change(screen.getByTestId('slot-draft-title'), { target: { value: 'Nope' } });
    fireEvent.keyDown(screen.getByTestId('slot-draft-title'), { key: 'Escape' });
    expect(draft()).toBeNull();

    fireEvent.mouseDown(body(FREE_COL), { clientY: px(9), button: 0 });
    fireEvent.mouseUp(window);
    await act(async () => {
      fireEvent.blur(screen.getByTestId('slot-draft-title'));
    });
    expect(draft()).toBeNull();
    expect(command('createActivity')).not.toHaveBeenCalled();
    expect(command('createBlock')).not.toHaveBeenCalled();
  });

  it('is not started by a press on a block that is already there', () => {
    mount();
    fireEvent.mouseDown(screen.getByTestId('block-b1'), { clientY: px(9, 30), button: 0 });
    fireEvent.mouseUp(window);
    expect(draft()).toBeNull();
  });
});

describe('the now line', () => {
  const ALL_TIMERS = { toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] } as const;

  it('crosses today’s column, and only today’s, at the current minute', () => {
    mount();
    const line = screen.getByTestId('now-line');
    expect(screen.getByTestId('day-body-0').contains(line)).toBe(true); // col 0 is today
    expect(document.querySelectorAll('.px-cal-now')).toHaveLength(1);
    expect(line.dataset.nowMin).toBe('720'); // noon, as minutes past midnight
    expect(line.style.top).toBe(`${px(12)}px`);
    expect(line.getAttribute('aria-label')).toBe('Now, 12pm');
  });

  it('is led by a pentagon, not a dot', () => {
    mount();
    const mark = screen.getByTestId('now-mark');
    expect(screen.getByTestId('now-line').contains(mark)).toBe(true);
    const d = mark.querySelector('path')!.getAttribute('d')!;
    expect(d.match(/[ML]/g)).toHaveLength(5); // five corners
    expect(d.startsWith('M-1.0000 0.0000')).toBe(true); // a point to the left, so a flat face meets the line
    expect(mark.querySelector('path')!.getAttribute('stroke-linejoin')).toBe('round'); // rounded corners
  });

  it('steps when the clock’s minute does', () => {
    vi.useRealTimers();
    vi.useFakeTimers(ALL_TIMERS);
    vi.setSystemTime(new Date('2026-05-04T12:00:30.000Z'));
    mount();
    expect(screen.getByTestId('now-line').dataset.nowMin).toBe('720');
    act(() => void vi.advanceTimersByTime(30_000)); // 12:01:00 on the dot
    expect(screen.getByTestId('now-line').dataset.nowMin).toBe('721');
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByTestId('now-line').dataset.nowMin).toBe('722');
  });

  it('is drawn late at night too, now the grid runs to midnight', () => {
    vi.useRealTimers();
    vi.useFakeTimers(ALL_TIMERS);
    vi.setSystemTime(new Date('2026-05-04T23:15:00.000Z'));
    mount();
    expect(screen.getByTestId('now-line').dataset.nowMin).toBe('1395');
  });
});

describe('timeblocks, optional blocking, blocked-off time, and breaks', () => {
  afterEach(() => {
    extraBlocks = [];
  });

  it('a non-blocking scheduled task does NOT trigger overlap cautions or block drag windows', () => {
    extraBlocks = [
      block('nb1', 't2', 'Flexible focus', FREE_DAY, 10, 11, { blocksOthers: false }),
      block('nb2', 't3', 'Shared slot', FREE_DAY, 10.5, 11.5, { blocksOthers: false }),
    ];
    mount();
    expect(screen.getByTestId('block-nb1').dataset.conflict).toBe('false');
    expect(screen.getByTestId('block-nb2').dataset.conflict).toBe('false');
    expect(screen.queryByTestId('conflict-nb1')).toBeNull();
    expect(screen.queryByTestId('conflict-nb2')).toBeNull();
    // Dragging a task onto 10:30 over the non-blocking tasks shows NO overlap clash
    dragTodoOver(FREE_COL, px(10, 30));
    expect(preview(FREE_COL)!.dataset.conflict).toBe('false');
  });

  it('deselecting Task on a new slot creates Blocked-off time without creating a fake task node', async () => {
    mount();
    fireEvent.mouseDown(screen.getByTestId(`day-body-${FREE_COL}`), { button: 0, clientY: px(14) });
    fireEvent.mouseUp(window, { clientY: px(14) });

    // Default is Task=ON, Blocks=OFF
    expect(screen.getByTestId('tb-toggle-task').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('tb-toggle-blocks').getAttribute('aria-pressed')).toBe('false');

    // Toggle Task OFF -> Blocks automatically flips ON for effortless Blocked-off time
    fireEvent.click(screen.getByTestId('tb-toggle-task'));
    expect(screen.getByTestId('tb-toggle-task').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('tb-toggle-blocks').getAttribute('aria-pressed')).toBe('true');

    fireEvent.change(screen.getByTestId('slot-draft-title'), { target: { value: 'Dentist appointment' } });
    fireEvent.change(screen.getByTestId('tb-note'), { target: { value: 'Downtown clinic' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('tb-save'));
    });

    expect(command('createActivity')).not.toHaveBeenCalled();
    expect(command('createBlock')).toHaveBeenCalledWith({
      taskId: null,
      blockKind: 'timeblock',
      title: 'Dentist appointment',
      startsAt: `${FREE_DAY}T14:00:00.000Z`,
      endsAt: `${FREE_DAY}T15:00:00.000Z`,
      blocksOthers: true,
      note: 'Downtown clinic',
    });
  });

  it('toolbar Block time button opens a blocked-off timeblock card with quick reason chips', async () => {
    mount();
    fireEvent.click(screen.getByTestId('agenda-block-time'));
    expect(screen.getByTestId('timeblock-create-card')).toBeTruthy();
    expect(screen.getByTestId('tb-toggle-task').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('tb-toggle-blocks').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('tb-reason-commute'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('tb-save'));
    });

    expect(command('createActivity')).not.toHaveBeenCalled();
    expect(command('createBlock')).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: null,
        blockKind: 'timeblock',
        title: 'Commute',
        blocksOthers: true,
      }),
    );
  });

  it('clicking an existing timeblock opens the edit card with blocking, task, lock, note, and unschedule controls', async () => {
    mount();
    await act(async () => {
      clickOn(screen.getByTestId('block-b1'), { clientX: 50, clientY: px(9, 30) });
    });

    expect(screen.getByTestId('timeblock-card')).toBeTruthy();
    // Toggle Blocks other items OFF
    fireEvent.click(screen.getByTestId('tb-toggle-blocks'));
    expect(command('updateBlock')).toHaveBeenCalledWith({ id: 'b1', blocksOthers: false });

    // Deselect Task -> converts to non-task timeblock
    fireEvent.click(screen.getByTestId('tb-toggle-task'));
    expect(command('updateBlock')).toHaveBeenCalledWith({
      id: 'b1',
      blockKind: 'timeblock',
      taskId: null,
      title: 'Ship the fix',
    });

    // Lock toggle
    fireEvent.click(screen.getByTestId('tb-toggle-anchor'));
    expect(command('setBlockAnchor')).toHaveBeenCalledWith('b1', 'both');

    // Unschedule / Delete
    fireEvent.click(screen.getByTestId('tb-delete'));
    expect(command('deleteBlock')).toHaveBeenCalledWith('b1');
  });

  it('renders unified break timeblocks on the Agenda grid and displays break metadata in the edit card', async () => {
    extraBlocks = [
      block('brk1', null, 'Break', FREE_DAY, 11, 11.25, {
        blockKind: 'break',
        blocksOthers: false,
        plannedMinutes: 10,
      }),
    ];
    mount();
    const tile = screen.getByTestId('block-brk1');
    expect(tile.dataset.blockKind).toBe('break');
    expect(tile.className).toContain('px-cal-block--break');

    await act(async () => {
      clickOn(tile, { clientX: 40, clientY: px(11, 5) });
    });
    expect(screen.getByTestId('tb-break-meta').textContent).toContain('15m taken (10m planned)');
  });

  it('draws a break at the length actually taken, not the length planned', () => {
    const twelve = block('brk1', null, 'Break', FREE_DAY, 11, 11.2, { blockKind: 'break', blocksOthers: false, plannedMinutes: 15 });
    // ended moments after it began: still a visible sliver, nowhere near 15 minutes
    const moment = { ...block('brk2', null, 'Break', FREE_DAY, 13, 13.25, { blockKind: 'break', blocksOthers: false, plannedMinutes: 15 }) };
    moment.endsAt = asEpochMillis(moment.startsAt + 4_000);
    extraBlocks = [twelve, moment];
    mount();
    expect(screen.getByTestId('block-brk1').style.height).toBe(`${px(11, 12) - px(11)}px`);
    expect(screen.getByTestId('block-brk2').style.height).toBe('6px');
    expect(screen.getByTestId('block-brk1').title).toBe('Break · 12m taken');
    expect(screen.getByTestId('block-brk2').title).toBe('Break · <1m taken');
  });

  it('a break is a record: no move grip or resize edge, a press drags nothing, its card cannot retime it', async () => {
    extraBlocks = [block('brk1', null, 'Break', FREE_DAY, 11, 11.2, { blockKind: 'break', blocksOthers: false, plannedMinutes: 15 })];
    mount();
    expect(screen.queryByTestId('move-brk1')).toBeNull();
    expect(screen.queryByTestId('resize-brk1')).toBeNull();

    const tile = screen.getByTestId('block-brk1');
    fireEvent.mouseDown(tile, { button: 0, clientX: 40, clientY: px(11, 5) });
    fireEvent.mouseMove(window, { clientX: 40, clientY: px(14) });
    expect(screen.queryByTestId('drag-ghost')).toBeNull();
    expect(screen.queryByTestId(`drop-col-${FREE_COL}`)).toBeNull(); // the drop layer only exists mid-drag
    await act(async () => {
      fireEvent.mouseUp(window, { clientX: 40, clientY: px(14) });
      fireEvent.click(tile);
    });
    expect(command('moveBlock')).not.toHaveBeenCalled();

    expect(screen.getByTestId('tb-break-meta').textContent).toContain('12m taken (15m planned)');
    expect((screen.getByTestId('tb-start') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('tb-end') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByTestId('tb-dur-15')).toBeNull();
  });
});

describe('an all-day item over several days', () => {
  const DAYS = Array.from({ length: 7 }, (_, i) => `2026-05-${String(4 + i).padStart(2, '0')}`);
  /** Tuesday 5 through Thursday 7. */
  const TRIP: AgendaBlock = { ...block('trip', null, 'Trip', DAYS[1]!, 0, 0), allDay: true, startsAt: at(DAYS[1]!, 0), endsAt: at(DAYS[4]!, 0) };
  const pieces = () => DAYS.map((_, i) => !!screen.getByTestId(`allday-${i}`).querySelector('[data-bid="trip"]'));
  /** jsdom lays nothing out: give each day's column 100px of the header. */
  const layHeader = () =>
    document.querySelectorAll<HTMLElement>('.px-cal-days--head [data-drop-day]').forEach((c, i) => {
      c.getBoundingClientRect = () => ({ left: i * 100, right: (i + 1) * 100, top: 0, bottom: 40, width: 100, height: 40, x: i * 100, y: 0, toJSON: () => ({}) }) as DOMRect;
    });

  beforeEach(() => {
    extraBlocks = [TRIP];
  });
  afterEach(() => {
    extraBlocks = [];
  });

  it('is one bar across its days, and on none of the others', () => {
    mount();
    expect(pieces()).toEqual([false, true, true, true, false, false, false]);
    const bar = screen.getByTestId('allday-block-trip');
    expect(bar.title).toBe('Trip · Tue 5 – Thu 7, all day');
    expect(bar.parentElement!.style.getPropertyValue('--px-of')).toBe('3');
    expect(screen.getByTestId(`allday-block-trip-${DAYS[3]}`).parentElement!.style.getPropertyValue('--px-at')).toBe('2');
  });

  it('is carried by the day it is held by, from the day rail', async () => {
    mount();
    await act(async () => void fireEvent.click(screen.getByText('Month')));
    fireEvent.click(screen.getByTestId(`month-day-${DAYS[2]}`)); // Wednesday, its second day: the rail shows it
    const piece = screen.getByTestId('rail-block-trip');
    pickUp(piece, { clientX: 0, clientY: 0 });
    await act(async () => void fireEvent.mouseUp(screen.getByTestId(`month-day-${DAYS[4]}`)));
    expect(command('moveBlock')).toHaveBeenCalledWith('trip', `${DAYS[3]}T00:00:00.000Z`, `${DAYS[6]}T00:00:00.000Z`, true);
  });

  it('is carried by the day it is held by, in the month', async () => {
    mount();
    await act(async () => void fireEvent.click(screen.getByText('Month')));
    const piece = screen.getByTestId(`month-day-${DAYS[2]}`).querySelector<HTMLElement>('[data-bid="trip"]')!;
    pickUp(piece, { clientX: 0, clientY: 0 });
    await act(async () => void fireEvent.mouseUp(screen.getByTestId(`month-day-${DAYS[5]}`)));
    expect(command('moveBlock')).toHaveBeenCalledWith('trip', `${DAYS[4]}T00:00:00.000Z`, '2026-05-11T00:00:00.000Z', true);
  });

  const cell = (day: string) => screen.getByTestId('tb-range-cal').querySelector<HTMLButtonElement>(`[data-day="${day}"]`)!;
  /** Pick its last day on the card's calendar. */
  const until = (day: string) => {
    fireEvent.click(screen.getByTestId('tb-days'));
    fireEvent.click(cell(day));
  };

  it('is drafted for as many days as the card says', async () => {
    extraBlocks = [];
    mount();
    fireEvent.click(screen.getByTestId('allday-3'));
    fireEvent.click(screen.getByTestId('tb-toggle-task'));
    fireEvent.change(screen.getByTestId('slot-draft-title'), { target: { value: 'Sanse' } });
    fireEvent.click(screen.getByTestId('tb-color-teal'));
    expect(screen.getByTestId('allday-draft').style.getPropertyValue('--px-vc')).not.toBe('');
    until(DAYS[4]!);
    expect(screen.queryByTestId('tb-range-cal')).toBeNull(); // picked: the calendar closes
    until(DAYS[5]!);
    expect(screen.getByTestId(`allday-draft-${DAYS[5]}`)).toBeTruthy(); // the bar runs on as it is set
    fireEvent.click(screen.getByTestId('tb-days'));
    expect(cell(DAYS[1]!).disabled).toBe(true); // before it starts
    fireEvent.pointerEnter(cell(DAYS[6]!)); // pointed at, not picked
    expect(screen.getByTestId('tb-days').textContent).toContain('4 days');
    fireEvent.keyDown(cell(DAYS[6]!), { key: 'Escape' }); // closes the calendar, not the card
    expect(screen.queryByTestId('tb-range-cal')).toBeNull();
    expect(screen.getByTestId('tb-days').textContent).toContain('3 days');
    await act(async () => {
      fireEvent.click(screen.getByTestId('tb-save'));
    });
    expect(command('createBlock')).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sanse', color: 'teal', startsAt: `${DAYS[3]}T00:00:00.000Z`, endsAt: `${DAYS[6]}T00:00:00.000Z`, allDay: true }));
  });

  it('its card gives it a colour, and takes it off again', async () => {
    extraBlocks = [{ ...TRIP, color: 'rose' }];
    mount();
    expect(screen.getByTestId('allday-block-trip').className).toContain('px-cal-allday-item--fill');
    await act(async () => clickOn(screen.getByTestId('allday-block-trip')));
    expect(screen.getByTestId('tb-color-rose').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByTestId('tb-color-sky'));
    expect(command('updateBlock')).toHaveBeenLastCalledWith({ id: 'trip', color: 'sky' });
    fireEvent.click(screen.getByTestId('tb-color-auto'));
    expect(command('updateBlock')).toHaveBeenLastCalledWith({ id: 'trip', color: null });
  });

  it('its card shows its first day and changes its last', async () => {
    mount();
    await act(async () => clickOn(screen.getByTestId('allday-block-trip')));
    expect(screen.getByTestId('tb-days').textContent).toContain('3 days');
    until(DAYS[5]!);
    expect(command('moveBlock')).toHaveBeenLastCalledWith('trip', `${DAYS[1]}T00:00:00.000Z`, `${DAYS[6]}T00:00:00.000Z`, true);
    until(DAYS[1]!);
    expect(command('moveBlock')).toHaveBeenLastCalledWith('trip', `${DAYS[1]}T00:00:00.000Z`, `${DAYS[2]}T00:00:00.000Z`, true);
  });

  it('stretches by its right end, never shorter than a day, and opens nothing', async () => {
    mount();
    layHeader();
    const grip = screen.getByTestId('allday-grip-trip');
    fireEvent.mouseDown(grip, { button: 0, clientX: 395 });
    fireEvent.mouseMove(window, { clientX: 550 });
    expect(pieces()).toEqual([false, true, true, true, true, true, false]);
    fireEvent.mouseMove(window, { clientX: 20 });
    expect(pieces()).toEqual([false, true, false, false, false, false, false]);
    fireEvent.mouseMove(window, { clientX: 550 });
    await act(async () => {
      fireEvent.mouseUp(window, { clientX: 550 });
    });
    expect(command('moveBlock')).toHaveBeenCalledTimes(1);
    expect(command('moveBlock')).toHaveBeenCalledWith('trip', `${DAYS[1]}T00:00:00.000Z`, `${DAYS[6]}T00:00:00.000Z`, true);
    fireEvent.click(screen.getByTestId('allday-block-trip'));
    expect(screen.queryByTestId('timeblock-card')).toBeNull();
  });

  it('carried to another day keeps its length, held by the day it was picked up on', async () => {
    mount();
    pickUp(screen.getByTestId(`allday-block-trip-${DAYS[2]}`), { clientX: 250, clientY: 20 }); // its second day
    await act(async () => {
      fireEvent.mouseUp(screen.getByTestId('day-head-4'));
    });
    expect(command('moveBlock')).toHaveBeenCalledWith('trip', `${DAYS[3]}T00:00:00.000Z`, `${DAYS[6]}T00:00:00.000Z`, true);
  });

  it('is one bar in the month too', async () => {
    storage.setItem('prisms.agenda.view', 'month');
    mount();
    const inCell = (date: string) => !!screen.getByTestId(`month-day-${date}`).querySelector('[data-bid="trip"]');
    expect(DAYS.map(inCell)).toEqual([false, true, true, true, false, false, false]);
    expect(screen.getByTestId('month-block-trip').title).toBe('Trip · Tue 5 – Thu 7, all day');
  });
});
