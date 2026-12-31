// @vitest-environment jsdom
/**
 * My Day UI behavior tests:
 * - DoneCollapse animated expand / collapse + prefers-reduced-motion;
 * - ScrollRows dynamic height resize animation (smooth + timer-exit hold + window resize snap);
 * - MyDay viewport fitting (--px-day-avail on right rail, shrinking/growing worklist when
 *   running-timer cards or Done today open/close, preserving stacked reflow).
 */
import { createElement } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildFactContext, SYNC_ROW_DEFAULTS, type FactContext, type Node, type NodeType } from '@prisms/core';
import type { MyDayItem } from '@prisms/ui';

import { DoneCollapse } from '../src/components/DoneCollapse';
import { ScrollRows, type ScrollResizeAnim } from '../src/components/ScrollRows';
import { MYDAY_RESIZE_EASE, MYDAY_RESIZE_MS } from '../src/myday-fit';
import { CARD_EXIT_MS, CARD_FADE_AT } from '../src/row-exit';

interface FakeAnim {
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
  cancel: ReturnType<typeof vi.fn>;
  playState?: string;
}

let anims: { el: Element; frames: Keyframe[]; opts: KeyframeAnimationOptions; anim: FakeAnim }[] = [];
const realAnimate = Element.prototype.animate;

const T0 = '2026-12-01T00:00:00.000Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
let seq = 0;
function makeNode(type: NodeType, title: string, parent: Node | null, extra: Partial<Node> = {}): Node {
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
    estimate_minutes: 30,
    completed_at: null,
    completion_disposition: null,
    completed_in_block_id: null, ref_number: null, template_id: null, template_number: null,
    habit_id: null,
    attributes: {},
    ...extra,
  };
}

const uiState = {
  facts: null as unknown as FactContext,
  available: [] as MyDayItem[],
  done: [] as { task: Node; projectId: string | null; projectTitle: string | null; progress: MyDayItem['progress']; unfocused: boolean }[],
  timers: [] as { entry: { id: string; task_id: string; started_at: string }; task: Node | undefined; elapsedMs: number }[],
  measuredWidth: 1200,
};

const setNodeAttributes = vi.fn(async () => undefined);
const commands = new Proxy({ setNodeAttributes } as Record<string, unknown>, {
  get: (target, prop: string) => target[prop] ?? vi.fn(async () => undefined),
});

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  return {
    ...actual,
    useFactContext: () => uiState.facts,
    useNodeTree: () => uiState.facts.tree,
    useCommands: () => commands,
    useIsHydrated: () => true,
    useRunningTimers: () => ({ timers: uiState.timers, splitWays: uiState.timers.length }),
    useMyDayAvailable: () => uiState.available,
    useBlockedTasks: () => [],
    useDoneToday: () => uiState.done,
    useDayTimeLeft: () => 240,
    useTimeBlocksForDay: () => [],
    useAgenda: () => ({ blocks: [], entries: [], todo: [], allTasks: [], input: { windows: [], timezone: 'UTC' } }),
    useHabits: () => [],
    useTaskStepsByTask: () => new Map(),
    useActivityInbox: () => [],
    usePromoteTargets: () => [],
  };
});

vi.mock('../src/components/Timers', () => ({
  useTimers: () => ({
    requestClockIn: vi.fn(),
    clockOut: vi.fn(async () => undefined),
    activeBreak: null,
    resumeFromBreak: vi.fn(async () => undefined),
    endBreak: vi.fn(async () => undefined),
  }),
}));

vi.mock('../src/components/TaskDetail', () => ({
  EditableTitle: ({ node }: { node: Node }) => createElement('span', null, node.title),
  useTaskDetail: () => ({ open: vi.fn(), rowProps: () => ({}) }),
}));

vi.mock('../src/components/useSecondClock', () => ({ useSecondClock: () => Date.parse(T0) }));
vi.mock('../src/recent-projects', () => ({ useLastClockInByTask: () => new Map() }));
vi.mock('../src/project-pick-groups', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/project-pick-groups')>()), useProjectPickGroups: () => [] }));
vi.mock('../src/use-measured-width', () => ({ useMeasuredWidth: () => [{ current: null }, uiState.measuredWidth] }));

const { MyDay } = await import('../src/screens/MyDay');

beforeEach(() => {
  anims = [];
  seq = 0;
  uiState.measuredWidth = 1200;
  uiState.timers = [];
  uiState.done = [];
  uiState.available = [];
  try {
    window.localStorage?.clear?.();
  } catch {
    /* jsdom without --localstorage-file */
  }
  Element.prototype.animate = vi.fn(function (this: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) {
    const anim: FakeAnim = {
      onfinish: null,
      oncancel: null,
      cancel: vi.fn(),
      playState: 'running',
    };
    anims.push({ el: this, frames, opts, anim });
    return anim as unknown as Animation;
  }) as typeof Element.prototype.animate;
});

afterEach(() => {
  cleanup();
  Element.prototype.animate = realAnimate;
});

describe('DoneCollapse', () => {
  it('starts collapsed and hidden without animating on mount, then animates open and shut', () => {
    const view = render(createElement(DoneCollapse, { open: false, testId: 'dc' }, createElement('div', null, 'Done items')));
    const el = screen.getByTestId('dc');
    expect(el.style.height).toBe('0px');
    expect(el.style.visibility).toBe('hidden');
    expect(anims).toHaveLength(0);

    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => (el.style.height === '0px' ? 0 : 220) });
    el.getBoundingClientRect = () => ({ height: el.style.height === '0px' ? 0 : 220 } as DOMRect);

    view.rerender(createElement(DoneCollapse, { open: true, testId: 'dc' }, createElement('div', null, 'Done items')));
    expect(anims).toHaveLength(1);
    expect(anims[0]!.frames).toEqual([
      { height: '0px', opacity: 0 },
      { height: '220px', opacity: 1 },
    ]);
    expect(anims[0]!.opts).toEqual({ duration: MYDAY_RESIZE_MS, easing: MYDAY_RESIZE_EASE });

    anims[0]!.anim.playState = 'finished';
    anims[0]!.anim.onfinish?.();
    expect(el.style.height).toBe('');
    expect(el.style.visibility).toBe('');

    view.rerender(createElement(DoneCollapse, { open: false, testId: 'dc' }, createElement('div', null, 'Done items')));
    expect(anims).toHaveLength(2);
    expect(anims[1]!.frames).toEqual([
      { height: '220px', opacity: 1 },
      { height: '0px', opacity: 0 },
    ]);
    anims[1]!.anim.playState = 'finished';
    anims[1]!.anim.onfinish?.();
    expect(el.style.height).toBe('0px');
    expect(el.style.visibility).toBe('hidden');
  });

  it('waits while ready is false and respects prefers-reduced-motion', () => {
    const view = render(createElement(DoneCollapse, { open: false, ready: false, testId: 'dc' }, createElement('div', null, 'Done')));
    const el = screen.getByTestId('dc');
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => 180 });
    view.rerender(createElement(DoneCollapse, { open: true, ready: false, testId: 'dc' }, createElement('div', null, 'Done')));
    expect(anims).toHaveLength(0);

    const realMatch = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q })) as unknown as typeof window.matchMedia;
    try {
      view.rerender(createElement(DoneCollapse, { open: true, ready: true, testId: 'dc' }, createElement('div', null, 'Done')));
      expect(anims).toHaveLength(0);
      expect(el.style.visibility).toBe('');
    } finally {
      window.matchMedia = realMatch;
    }
  });
});

describe('ScrollRows dynamic maxHeightPx resize animation', () => {
  function mountCard(maxHeightPx: number, resizeAnim: ScrollResizeAnim) {
    return createElement(
      ScrollRows,
      { testId: 'list', maxRows: 10, maxHeightPx, resizeAnim },
      createElement('li', { className: 'px-trow' }, 'Row 1'),
    );
  }

  it('animates card height on maxHeightPx change and restores target maxHeight on finish', () => {
    const view = render(mountCard(600, { kind: 'none' }));
    const ul = screen.getByTestId('list');
    const card = ul.parentElement as HTMLDivElement;
    // Reflect current ul.style.maxHeight in card.offsetHeight
    Object.defineProperty(card, 'offsetHeight', {
      configurable: true,
      get: () => {
        const parsed = parseFloat(ul.style.maxHeight);
        return Number.isFinite(parsed) ? parsed + 2 : 602;
      },
    });
    // Establish baseline height (602) on a non-animated pass
    view.rerender(mountCard(600, { kind: 'none' }));
    expect(ul.style.maxHeight).toBe('600px');
    expect(anims).toHaveLength(0);

    // Shrink with smooth animation
    view.rerender(mountCard(420, { kind: 'smooth', duration: MYDAY_RESIZE_MS, easing: MYDAY_RESIZE_EASE }));
    expect(anims).toHaveLength(1);
    expect(anims[0]!.el).toBe(card);
    expect(anims[0]!.frames).toEqual([{ height: '602px' }, { height: '422px' }]);
    expect(ul.style.maxHeight).toBe('100%');
    anims[0]!.anim.playState = 'finished';
    anims[0]!.anim.onfinish?.();
    expect(ul.style.maxHeight).toBe('420px');

    // Grow back in sync with a departing timer card (holds until CARD_FADE_AT)
    view.rerender(mountCard(600, { kind: 'timer-exit' }));
    expect(anims).toHaveLength(2);
    expect(anims[1]!.frames).toEqual([
      { height: '422px' },
      { height: '422px', offset: CARD_FADE_AT },
      { height: '602px' },
    ]);
    expect(anims[1]!.opts.duration).toBe(CARD_EXIT_MS);
  });
});

describe('MyDay viewport fit and stacked reflow', () => {
  function seedTasks() {
    const v = makeNode('vision', 'Vision', null);
    const r = makeNode('roadmap', 'Roadmap', v);
    const p = makeNode('project', 'Project', r);
    const tasks = Array.from({ length: 12 }, (_, i) =>
      makeNode('task', `Task ${i + 1}`, p, { created_at: `2026-12-01T00:${String(i).padStart(2, '0')}:00.000Z` }),
    );
    const doneTask = makeNode('task', 'Done Task', p, { completed_at: T0 });
    uiState.facts = buildFactContext({ nodes: [v, r, p, ...tasks, doneTask] });
    uiState.available = tasks.map((t) => ({
      task: t,
      projectId: p.id,
      projectTitle: p.title,
      priority: null,
      status: 'available',
      scheduled: false,
      committedBlockId: null,
      openEntryId: null,
      progress: { estimateMinutes: 30, consumedMinutes: 0, ratio: 0, percent: 0 },
    })) as unknown as MyDayItem[];
    uiState.done = [
      {
        task: doneTask,
        projectId: p.id,
        projectTitle: p.title,
        progress: { estimateMinutes: 30, consumedMinutes: 30, ratio: 1, percent: 100 },
        unfocused: false,
      },
    ];
    return { tasks, doneTask };
  }

  it('sets --px-day-avail and fits worklist inside .px-content when side-by-side, and clears it when stacked', () => {
    seedTasks();
    const host = document.createElement('main');
    host.className = 'px-content';
    host.style.paddingBottom = '40px';
    Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => 900 });
    host.getBoundingClientRect = () => ({ top: 50, bottom: 950, height: 900 } as DOMRect);
    document.body.appendChild(host);

    const view = render(createElement(MyDay, { ctx: { userId: uuid(0), deviceId: 'dev-1' } }), { container: host });
    const cols = host.querySelector<HTMLElement>('.px-day-cols')!;
    cols.getBoundingClientRect = () => ({ top: 170, bottom: 910, height: 740 } as DOMRect);
    const left = host.querySelector<HTMLElement>('.px-day-left')!;
    const workUl = screen.getByTestId('worklist');
    const workCard = workUl.parentElement as HTMLElement;
    Object.defineProperty(workUl, 'scrollHeight', { configurable: true, get: () => 700 });
    Object.defineProperty(workCard, 'offsetHeight', { configurable: true, get: () => 502 });
    Object.defineProperty(workCard, 'clientHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(left, 'offsetHeight', { configurable: true, get: () => 640 });

    // Trigger resize measurement with real mocked geometry
    fireEvent(window, new Event('resize'));
    // avail = 900 - (170 - 50) - 40 = 740; chrome = (640 - 502) + 2 = 140; room = 600
    expect(cols.style.getPropertyValue('--px-day-avail')).toBe('740px');
    expect(workUl.style.maxHeight).toBe('600px');

    // Narrow stacked layout clears viewport cap so stacked reflow works as before
    uiState.measuredWidth = 700;
    view.rerender(createElement(MyDay, { ctx: { userId: uuid(0), deviceId: 'dev-1' } }));
    expect(host.querySelector('section')!.classList.contains('px-list--stack')).toBe(true);
    expect(cols.style.getPropertyValue('--px-day-avail')).toBe('');

    host.remove();
  });

  it('toggles Done today open via DoneCollapse without display:none', () => {
    seedTasks();
    render(createElement(MyDay, { ctx: { userId: uuid(0), deviceId: 'dev-1' } }));
    const collapse = screen.getByTestId('done-collapse');
    expect(collapse.getAttribute('data-open')).toBe('false');
    expect(collapse.style.visibility).toBe('hidden');
    expect(screen.getByTestId('done-list').parentElement!.classList.contains('px-hide')).toBe(false);

    fireEvent.click(screen.getByTestId('sec-done'));
    expect(collapse.getAttribute('data-open')).toBe('true');
  });

  it('dynamically shrinks worklist with animation when a running timer card opens and grows back when it closes', () => {
    const { tasks } = seedTasks();
    const host = document.createElement('main');
    host.className = 'px-content';
    host.style.paddingBottom = '40px';
    Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => 900 });
    host.getBoundingClientRect = () => ({ top: 50, bottom: 950, height: 900 } as DOMRect);
    document.body.appendChild(host);

    const view = render(createElement(MyDay, { ctx: { userId: uuid(0), deviceId: 'dev-1' } }), { container: host });
    const cols = host.querySelector<HTMLElement>('.px-day-cols')!;
    cols.getBoundingClientRect = () => ({ top: 170, bottom: 910, height: 740 } as DOMRect);
    const left = host.querySelector<HTMLElement>('.px-day-left')!;
    const workUl = screen.getByTestId('worklist');
    const workCard = workUl.parentElement as HTMLElement;
    let extraChrome = 0;
    Object.defineProperty(workUl, 'scrollHeight', { configurable: true, get: () => 700 });
    Object.defineProperty(workCard, 'offsetHeight', {
      configurable: true,
      get: () => {
        const parsed = parseFloat(workUl.style.maxHeight);
        return Number.isFinite(parsed) ? parsed + 2 : 602;
      },
    });
    Object.defineProperty(workCard, 'clientHeight', {
      configurable: true,
      get: () => {
        const parsed = parseFloat(workUl.style.maxHeight);
        return Number.isFinite(parsed) ? parsed : 600;
      },
    });
    Object.defineProperty(left, 'offsetHeight', {
      configurable: true,
      get: () => workCard.offsetHeight + 138 + extraChrome,
    });

    // Establish baseline fitted height (600px) via resize (non-animated)
    fireEvent(window, new Event('resize'));
    expect(workUl.style.maxHeight).toBe('600px');
    anims = [];

    // Open a running-timer card (+74px chrome) -> worklist shrinks to 526px with animation
    extraChrome = 74;
    uiState.timers = [{ entry: { id: 'entry-1', task_id: tasks[0]!.id, started_at: T0 }, task: tasks[0], elapsedMs: 1000 }];
    view.rerender(createElement(MyDay, { ctx: { userId: uuid(0), deviceId: 'dev-1' } }));
    const shrinkAnim = anims.find((a) => a.el === workCard);
    expect(shrinkAnim).toBeDefined();
    expect(shrinkAnim!.frames).toEqual([{ height: '602px' }, { height: '528px' }]);
    shrinkAnim!.anim.playState = 'finished';
    shrinkAnim!.anim.onfinish?.();
    expect(workUl.style.maxHeight).toBe('526px');

    // Close running-timer card -> worklist grows back to 600px in sync with card departure
    anims = [];
    extraChrome = 0;
    uiState.timers = [];
    view.rerender(createElement(MyDay, { ctx: { userId: uuid(0), deviceId: 'dev-1' } }));
    const growAnim = anims.find((a) => a.el === workCard);
    expect(growAnim).toBeDefined();
    expect(growAnim!.frames).toEqual([
      { height: '528px' },
      { height: '528px', offset: CARD_FADE_AT },
      { height: '602px' },
    ]);
    growAnim!.anim.playState = 'finished';
    growAnim!.anim.onfinish?.();
    expect(workUl.style.maxHeight).toBe('600px');

    host.remove();
  });
});
