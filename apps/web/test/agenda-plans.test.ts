// @vitest-environment jsdom
/**
 * The Agenda's plans, one step back: the Plan button, the cards, a plan opened full
 * size, and using one. The commands write to a small in-memory store the screen
 * reads back, so what is asserted is what the calendar then holds.
 */
import { createElement, useSyncExternalStore } from 'react';

import { isoToEpochMillis, localInstant, asEpochMillis, type Instant } from '@prisms/core';
import type { Agenda as AgendaData, AgendaBlock, AgendaTask } from '@prisms/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgendaPlan } from '../src/agenda-plans';
import { ALONE_MS } from '../src/lone-key';
import { installMemoryStorage } from './util/memory-storage';

const TZ = 'UTC';
/** Wednesday 14:40: Tuesday's problem set was missed, the rest is ahead. */
const NOW = '2027-01-13T14:40:00.000Z';
const [TUE, WED, THU, FRI] = ['2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15'] as const;
const HOUR_PX = 44;
const px = (h: number) => h * HOUR_PX;
const at = (date: string, h: number): Instant => localInstant(date, 0, TZ, h * 60);

const block = (id: string, taskId: string | null, title: string, date: string, from: number, to: number, over: Partial<AgendaBlock> = {}): AgendaBlock => ({
  id, taskId, blockKind: taskId === null ? 'timeblock' : 'task', title, note: '', blocksOthers: false, plannedMinutes: null, allDay: false,
  startsAt: at(date, from), endsAt: at(date, to), status: 'committed', anchored: false, justified: true, suggestionReason: null, superseded: false,
  provenance: { source_kind: 'user', source_id: null, source_detail: {}, created_by_command_id: null, last_modified_by_command_id: null },
  ...over,
});
const task = (id: string, title: string): Omit<AgendaTask, 'scheduled'> => ({ task: { id, title, description: '' } as AgendaTask['task'], schedulable: { id, estimateMinutes: 60 }, estimated: true, kind: 'task' });

const TASKS = [task('sets', 'Problem set 6'), task('qa', 'Template QA'), task('run', 'Tempo run'), task('van', 'Book the van')];
const START = (): AgendaBlock[] => [
  block('b-done', 'done', 'Conflict tests', TUE, 9, 11),
  block('b-sets', 'sets', 'Problem set 6', TUE, 13, 14.5),
  block('b-qa', 'qa', 'Template QA', THU, 9, 10.5),
  block('b-dentist', null, 'Dentist', THU, 15, 16, { anchored: true }),
  block('b-run', 'run', 'Tempo run', FRI, 17, 18),
];

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    blocks: [] as unknown[],
    plans: [] as unknown[],
    entries: [] as unknown[],
    logged: new Map<string, number>(),
    log: [] as [string, ...unknown[]][],
    version: 0,
    changed() {
      this.version++;
      for (const l of [...listeners]) l();
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
});
const blocks = () => store.blocks as AgendaBlock[];
const plans = () => store.plans as AgendaPlan[];
let made = 0;

/** The commands the screen may send, applied to the store. Anything else fails the test. */
const COMMANDS = {
  moveBlock: async (id: string, from: string, to: string) => {
    store.blocks = blocks().map((b) => (b.id === id ? { ...b, startsAt: isoToEpochMillis(from), endsAt: isoToEpochMillis(to) } : b));
  },
  createBlock: async (b: { id?: string; taskId: string; startsAt: string; endsAt: string }) => {
    const id = b.id ?? `made-${++made}`;
    const title = TASKS.find((t) => t.task.id === b.taskId)?.task.title ?? '';
    store.blocks = [...blocks(), { ...block(id, b.taskId, title, WED, 0, 1), startsAt: isoToEpochMillis(b.startsAt), endsAt: isoToEpochMillis(b.endsAt) }];
    return id;
  },
  deleteBlock: async (id: string) => {
    store.blocks = blocks().filter((b) => b.id !== id);
  },
  createPlan: async (p: AgendaPlan) => {
    store.plans = [...plans(), p].sort((a, b) => (a.sortOrder < b.sortOrder ? -1 : 1));
    return p.id;
  },
  updatePlan: async (id: string, patch: Partial<AgendaPlan>) => {
    store.plans = plans().map((p) => (p.id === id ? { ...p, ...patch } : p)).sort((a, b) => (a.sortOrder < b.sortOrder ? -1 : 1));
  },
  deletePlan: async (id: string) => {
    store.plans = plans().filter((p) => p.id !== id);
  },
} as const;
const commands = new Proxy({} as Record<string, unknown>, {
  get: (_t, name: string) => (...args: unknown[]) => {
    const run = COMMANDS[name as keyof typeof COMMANDS] as ((...a: unknown[]) => Promise<unknown>) | undefined;
    if (!run) throw new Error(`unexpected command ${name}`);
    store.log.push([name, ...args]);
    const out = run(...args);
    store.changed();
    return out;
  },
});

const cache: { version: number; data: AgendaData | null } = { version: -1, data: null };
function agendaData(): AgendaData {
  if (cache.data && cache.version === store.version) return cache.data;
  const now = asEpochMillis(Date.parse(NOW));
  const all = TASKS.map((t): AgendaTask => ({ ...t, scheduled: blocks().some((b) => b.taskId === t.task.id) }));
  cache.version = store.version;
  cache.data = {
    input: {
      tasks: all.map((t) => t.schedulable),
      committed: blocks().map((b) => ({ id: b.id, taskId: b.taskId, startsAt: b.startsAt, endsAt: b.endsAt, anchored: b.anchored, blocksOthers: b.blocksOthers })),
      windows: [{ id: 'day', startMinute: 8 * 60, endMinute: 20 * 60 }],
      timezone: TZ,
      horizon: { from: now, to: asEpochMillis(now + 7 * 86_400_000) },
      mode: 'greedy',
    },
    tasksById: new Map(all.map((t) => [t.task.id, t.schedulable])),
    blocks: blocks(),
    entries: store.entries as AgendaData['entries'],
    todo: all.filter((t) => !t.scheduled),
    allTasks: all,
  };
  return cache.data;
}

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const { buildTreeIndex } = await import('@prisms/core');
  const tree = buildTreeIndex([]);
  const settings = { reservedHours: [{ start: 1200, end: 480 }], reservedHoursSet: true };
  const live = <T,>(read: () => T): T => {
    useSyncExternalStore(store.subscribe, () => store.version);
    return read();
  };
  return {
    ...actual,
    useRunningTimers: () => ({ timers: [], splitWays: 0 }),
    useAgenda: () => live(agendaData),
    useAgendaPlans: () => live(() => store.plans),
    useBlockedTasks: () => [],
    useTaskLoggedMinutes: () => live(() => store.logged),
    useMyDayAvailable: () => [],
    useNodeTree: () => tree,
    useCommands: () => commands,
    useIsHydrated: () => true,
    useJournalMonths: () => ({ entries: [], isLoading: false, isSettled: true }),
    useBlockTags: () => [],
    useTagCatalog: () => [],
    useUserSettings: () => settings,
  };
});
vi.mock('../src/components/TaskDetail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/TaskDetail')>()),
  useOptionalTaskDetail: () => ({ open: vi.fn(), restoreEntry: vi.fn(), rowProps: vi.fn() }),
}));
vi.mock('../src/components/DayJournal', async () => {
  const { createElement: h } = await import('react');
  return { DayJournalPanel: () => h('div', { 'data-testid': 'journal-stub' }) };
});

import { Agenda } from '../src/screens/Agenda';

const CTX = { userId: 'u1', deviceId: 'web-1', now: () => NOW };
const show = (id: string): string | null => {
  const b = blocks().find((x) => x.id === id);
  return b ? new Date(b.startsAt).toISOString().slice(8, 16).replace('T', ' ') : null;
};
const click = (id: string) => fireEvent.click(screen.getByTestId(id));
/** A press and release on a block, as a hand does it: the press forgets the last drag. */
const tap = (id: string) => {
  const el = screen.getByTestId(`block-${id}`);
  fireEvent.mouseDown(el, { button: 0 });
  fireEvent.mouseUp(el);
  fireEvent.click(el);
};
const sent = (name: string) => store.log.filter(([n]) => n === name);
const toast = () => screen.getByTestId('agenda-toast').textContent;

let restoreLayout: () => void;
beforeEach(() => {
  installMemoryStorage();
  // no motion: jsdom has no Web Animations
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduced-motion'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  vi.useFakeTimers({ now: Date.parse(NOW), toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  store.blocks = START();
  store.plans = [];
  store.entries = [];
  store.logged = new Map();
  store.log = [];
  store.changed();
  made = 0;
  // the inline `top` is the only geometry the drag math reads (as in agenda-drag.test.ts)
  const proto = Element.prototype;
  const original = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    const top = Number.parseFloat(this.style?.top || '0') || 0;
    const height = Number.parseFloat(this.style?.height || '0') || 0;
    return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  };
  restoreLayout = () => {
    proto.getBoundingClientRect = original;
  };
  render(createElement(Agenda, { ctx: CTX }));
});
afterEach(() => {
  cleanup();
  restoreLayout();
  vi.useRealTimers();
});

/** Pick a block up and let it go `hour` down column `col`, held by its top. */
function drag(id: string, col: number, hour: number) {
  const el = screen.getByTestId(`block-${id}`);
  const top = Number.parseFloat(el.style.top);
  fireEvent.mouseDown(el, { button: 0, clientX: 5, clientY: top });
  fireEvent.mouseMove(window, { clientX: 60, clientY: top + 20 });
  const over = screen.getByTestId(`drop-col-${col}`);
  fireEvent.mouseMove(over, { clientX: 60, clientY: px(hour) });
  fireEvent.mouseUp(over, { clientX: 60, clientY: px(hour) });
}

describe('at rest', () => {
  it('adds a Plan button, and says how much was missed; nothing is saved', () => {
    expect(screen.getByTestId('agenda-plans').textContent).toContain('Plan A');
    expect(screen.getByTestId('agenda-behind').textContent).toBe('1h 30m behind');
    expect(screen.queryByTestId('plans-overview')).toBeNull();
    expect(store.log).toEqual([]);
  });
});

describe('one step back', () => {
  it('shows the week in use as a card, and a card to add a plan', () => {
    click('agenda-plans');
    const use = screen.getByTestId('plan-card-A');
    expect(within(use).getByText('In use')).toBeTruthy();
    expect(screen.getByTestId('plan-says-A').textContent).toBe('1h 30m behind');
    expect(screen.getByTestId('plans-missed').textContent).toBe('1 task not done, and where each plan puts it');
    expect(screen.getByText('Copy this week')).toBeTruthy();
    // looking is free
    expect(store.log).toEqual([]);
  });

  it('comes back on Close, on Escape, and on the card in use', () => {
    for (const back of [() => click('plans-close'), () => fireEvent.keyDown(document.body, { key: 'Escape' }), () => click('plan-card-A')]) {
      click('agenda-plans');
      expect(screen.getByTestId('plans-overview')).toBeTruthy();
      back();
      expect(screen.queryByTestId('plans-overview')).toBeNull();
      expect(screen.queryByTestId('plan-bar')).toBeNull();
    }
  });

  it('opens on P alone, not on a word with a p in it', () => {
    const press = (key: string) => fireEvent.keyDown(document.body, { key });
    press('p');
    act(() => void vi.advanceTimersByTime(ALONE_MS + 10));
    expect(screen.getByTestId('plans-overview')).toBeTruthy();
    press('p');
    act(() => void vi.advanceTimersByTime(ALONE_MS + 10));
    expect(screen.queryByTestId('plans-overview')).toBeNull();
    act(() => void vi.advanceTimersByTime(2000));
    press('p');
    press('l');
    act(() => void vi.advanceTimersByTime(ALONE_MS + 10));
    expect(screen.queryByTestId('plans-overview')).toBeNull();
  });

  it('opens on a pinch out over the calendar, and the browser does not zoom', () => {
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: 40 });
    act(() => void screen.getByTestId('agenda-cal').dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(true);
    expect(screen.getByTestId('plans-overview')).toBeTruthy();
    // a plain scroll is only a scroll
    const plain = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 });
    screen.getByTestId('agenda-cal').dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
  });

  it('points at one task in every plan at once', () => {
    click('agenda-plans');
    click('plan-new-left');
    click('plan-all');
    const box = screen.getByTestId('plan-card-A').querySelector('[data-task="sets"]')!;
    fireEvent.mouseMove(box);
    const tip = screen.getByTestId('plan-tip').textContent!;
    expect(tip).toContain('Problem set 6');
    expect(tip).toMatch(/Tue .*not done/);
    expect(tip).toMatch(/Wed /);
  });
});

describe('a new plan', () => {
  it('saves the calendar as plan A beside it, opens it to arrange, and one Undo takes both back', () => {
    click('agenda-plans');
    click('plan-new-copy');
    expect(plans().map((p) => [p.letter, p.activeOn.length, p.slots.length])).toEqual([['A', 7, 4], ['B', 0, 3]]);
    expect(screen.getByTestId('plan-bar')).toBeTruthy();
    expect(screen.getByTestId('plan-name')).toBe(document.activeElement);
    expect(toast()).toContain('Plan B saved');
    expect(blocks()).toEqual(START()); // nothing moved
    click('agenda-toast-undo');
    expect(plans()).toEqual([]);
    expect(screen.queryByTestId('plan-bar')).toBeNull();
  });

  it('takes the name typed in the bar', () => {
    click('agenda-plans');
    click('plan-new-copy');
    const field = screen.getByTestId('plan-name');
    fireEvent.change(field, { target: { value: 'Low energy' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(plans()[1]!.name).toBe('Low energy');
    expect(screen.getByTestId('plan-bar').textContent).toContain('Low energy');
  });
});

describe('inside a plan', () => {
  beforeEach(() => {
    click('agenda-plans');
    click('plan-new-copy');
    store.log = [];
  });

  it('draws the plan’s times, the old places outlined, and says what moves', () => {
    // the missed task goes to the next free time: Wednesday 14:45
    expect(screen.getByTestId('block-b-sets').closest('[data-date]')!.getAttribute('data-date')).toBe(WED);
    expect(screen.getByTestId('was-b-sets').closest('[data-date]')!.getAttribute('data-date')).toBe(TUE);
    expect(screen.getByTestId('plan-moved').textContent).toBe('1 move');
    expect(screen.getByTestId('plan-changes').textContent).toMatch(/Moves, in Plan B's order.*Problem set 6/);
    expect(show('b-sets')).toBe('12 13:00'); // the calendar itself has not moved
  });

  it('a drag arranges the plan, not the calendar', () => {
    drag('b-qa', 4, 11);
    expect(sent('moveBlock')).toEqual([]);
    expect(sent('updatePlan')).toHaveLength(1);
    expect(screen.getByTestId('block-b-qa').closest('[data-date]')!.getAttribute('data-date')).toBe(FRI);
    expect(show('b-qa')).toBe('14 09:00');
    expect(toast()).toMatch(/Template QA is Fri 11.*in Plan B/);
    click('agenda-toast-undo');
    expect(screen.getByTestId('block-b-qa').closest('[data-date]')!.getAttribute('data-date')).toBe(THU);
  });

  it('refuses a time that has passed, and leaves finished work where it is', () => {
    drag('b-qa', 0, 9);
    expect(sent('updatePlan')).toEqual([]);
    expect(toast()).toBe('That time has passed');
    fireEvent.mouseDown(screen.getByTestId('block-b-done'), { button: 0, clientX: 5, clientY: px(9) });
    fireEvent.mouseMove(window, { clientX: 60, clientY: px(12) });
    expect(screen.queryByTestId('drag-ghost')).toBeNull();
    fireEvent.mouseUp(window);
  });

  it('a task taken out goes back to To schedule in the plan only', () => {
    tap('b-run');
    click('plan-take-out');
    expect(screen.getByTestId('plan-out').textContent).toBe('1 unscheduled');
    expect(screen.getByTestId('agenda-sched-count').textContent).toBe('2'); // the van, and now the run
    expect(show('b-run')).toBe('15 17:00');
  });

  it('empty space makes nothing while a plan is open', () => {
    fireEvent.mouseDown(screen.getByTestId('day-body-4'), { button: 0, clientY: px(9) });
    fireEvent.mouseUp(window, { clientY: px(9) });
    expect(screen.queryByTestId('slot-draft')).toBeNull();
    expect((screen.getByTestId('agenda-block-time') as HTMLButtonElement).disabled).toBe(true);
  });

  it('paging to another week leaves the plan', () => {
    click('week-next');
    expect(screen.queryByTestId('plan-bar')).toBeNull();
  });
});

describe('using a plan', () => {
  it('moves the real blocks from now on, and Undo puts every one back', () => {
    click('agenda-plans');
    click('plan-new-copy');
    drag('b-qa', 4, 11);
    tap('b-run');
    click('plan-take-out');
    click('plan-use');
    expect([show('b-sets'), show('b-qa'), show('b-run'), show('b-dentist'), show('b-done')]).toEqual(['13 14:45', '15 11:00', null, '14 15:00', '12 09:00']);
    expect(toast()).toMatch(/On Plan B from .* · 1 unscheduled/);
    expect(screen.getByTestId('agenda-plans').textContent).toContain('Plan B');
    expect(screen.queryByTestId('agenda-behind')).toBeNull();

    click('agenda-toast-undo');
    expect([show('b-sets'), show('b-qa')]).toEqual(['12 13:00', '14 09:00']);
    expect(blocks().filter((b) => b.taskId === 'run').map((b) => b.startsAt)).toEqual([at(FRI, 17)]);
    expect(screen.getByTestId('agenda-plans').textContent).toContain('Plan A');
  });

  it('from its card; and the plan left behind is there to come back to', () => {
    click('agenda-plans');
    click('plan-new-empty');
    click('plan-all');
    expect(screen.getByTestId('plan-says-B').textContent).toBe('3 unscheduled');
    click('plan-use-B');
    expect(screen.queryByTestId('plans-overview')).toBeNull();
    expect(blocks().map((b) => b.id)).toEqual(['b-done', 'b-dentist']);
    click('agenda-plans');
    // A has all three still: the missed one at the next free time
    expect(screen.getByTestId('plan-says-A').textContent).toBe('3 move');
    click('plan-use-A');
    expect(blocks().filter((b) => ['sets', 'qa', 'run'].includes(b.taskId!)).map((b) => [b.taskId, new Date(b.startsAt).toISOString().slice(8, 16)])).toEqual([['sets', '13T14:45'], ['qa', '14T09:00'], ['run', '15T17:00']]);
  });

  it('from the Day view, for that day only: the week then follows two plans', () => {
    click('view-day');
    click('week-next'); // Thursday
    click('agenda-plans');
    expect(screen.getByText('Plans for Thursday')).toBeTruthy();
    click('plan-new-left');
    click('plan-use');
    expect(toast()).toContain('Thursday is on Plan B');
    expect(show('b-sets')).toBe('14 08:00'); // the missed task first, then the day's own
    expect(show('b-run')).toBe('15 17:00');
    expect(screen.getByTestId('agenda-plans').textContent).toContain('Plan B');
    click('view-week');
    expect(screen.getByTestId('agenda-plans').textContent).toContain('Plans A + B');
    expect(screen.getByTestId('day-plan-3').textContent).toBe('B');
    expect(screen.getByTestId('day-plan-4').textContent).toBe('A');
  });

  it('a day that has passed has no plans', () => {
    click('view-day');
    click('week-prev');
    click('agenda-plans');
    expect(toast()).toBe('Tuesday has passed');
    expect(screen.queryByTestId('plans-overview')).toBeNull();
  });
});

describe('a session worked on but not finished', () => {
  it('stays on the calendar, and using a plan adds a shorter block for the rest; Undo takes it away', () => {
    // Tuesday's problem set (13:00–14:30, an hour's estimate) was clocked into for 40 minutes
    store.entries = [{ id: 'e1', taskId: 'sets', title: '', startsAt: at(TUE, 13), endsAt: at(TUE, 13 + 40 / 60) }];
    store.logged = new Map([['sets', 40]]);
    act(() => store.changed());
    expect(screen.getByTestId('agenda-behind').textContent).toBe('20m behind');
    click('agenda-plans');
    expect(screen.getByTestId('plans-missed').textContent).toContain('1 task not done');
    click('plan-new-left');
    const b = plans().find((p) => p.letter === 'B')!;
    expect(b.slots.find((s) => s.task_id === 'sets')).toMatchObject({ block_id: 'b-sets', minutes: 20 });
    // in the plan: the session where it was, and the rest of it today
    expect(screen.getByTestId('block-b-sets').getAttribute('data-duration-min')).toBe('90');
    const rest = document.querySelector<HTMLElement>('[data-bid^="new:"]')!;
    expect(rest.getAttribute('data-duration-min')).toBe('20');
    expect(screen.getByTestId('plan-changes').textContent).toContain('Worked Tue 1pm → Wed 2:45pm, 20m');
    click('plan-use');
    expect(show('b-sets')).toBe('12 13:00');
    const made = blocks().filter((x) => x.taskId === 'sets' && x.id !== 'b-sets');
    expect(made.map((x) => (x.endsAt - x.startsAt) / 60_000)).toEqual([20]);
    expect(screen.queryByTestId('agenda-behind')).toBeNull();
    click('agenda-toast-undo');
    expect(blocks().filter((x) => x.taskId === 'sets').map((x) => x.id)).toEqual(['b-sets']);
  });
});

describe('another device', () => {
  it('deleting a plan made here takes it off this screen too', () => {
    click('agenda-plans');
    click('plan-new-copy');
    click('plan-all');
    expect(screen.getByTestId('plan-card-B')).toBeTruthy();
    act(() => {
      store.plans = plans().filter((p) => p.letter !== 'B');
      store.changed();
    });
    expect(screen.queryByTestId('plan-card-B')).toBeNull();
  });
});

describe('the menu on a card', () => {
  beforeEach(() => {
    click('agenda-plans');
    click('plan-new-copy');
    click('plan-all');
  });

  it('duplicates, reorders, and deletes with an Undo; a plan in use cannot be deleted', () => {
    click('plan-menu-A');
    expect(screen.queryByTestId('plan-delete')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('plans-overview')).toBeTruthy(); // only the menu closed

    click('plan-menu-B');
    click('plan-duplicate');
    expect(plans().map((p) => p.name)).toEqual(['Plan A', 'Plan B', 'Plan B copy']);
    click('plan-menu-C');
    click('plan-earlier');
    expect(plans().map((p) => p.letter)).toEqual(['A', 'C', 'B']);
    click('plan-menu-C');
    click('plan-delete');
    expect(plans().map((p) => p.letter)).toEqual(['A', 'B']);
    click('agenda-toast-undo');
    expect(plans().map((p) => p.letter)).toEqual(['A', 'C', 'B']);
  });
});
