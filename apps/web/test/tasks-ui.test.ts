// @vitest-environment jsdom
/**
 * Focused UI tests for the 5 Tasks-tab refinements:
 * 1. Horizontal "By project" columns view, sticky Unassigned pin, drag-and-drop
 *    (Unassigned -> project promoteActivity; project -> project moveNode), and
 *    top project filter selector (All / Vision / specific projects).
 * 2. Clickable Project Legend (distinct legend-dot-* testids, expanding folded
 *    projects on jump, rail vs horizontal jump bar).
 * 3. Dynamic viewport height on ScrollRows (`maxHeightPx` + `fillHeight`).
 * 4. CompleteInboxDialog immediate close before async checkOff + sound priming.
 */
import { createElement, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTreeIndex, type Node } from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';

import { CompleteInboxDialog } from '../src/components/CompleteInbox';
import { ScrollRows } from '../src/components/ScrollRows';
import { TasksByProjectView } from '../src/components/TasksByProjectView';
import { BY_PROJECT_LAYOUT_KEY, UNASSIGNED_PINNED_KEY, type ProjectGroup } from '../src/tasks-by-project';
import { shapeFixture } from './util/shape-fixture';

const soundMocks = vi.hoisted(() => ({
  primeCompleteSound: vi.fn(),
  playCompleteSound: vi.fn(),
  playReopenSound: vi.fn(),
}));

vi.mock('../src/complete-sound', () => ({
  primeCompleteSound: soundMocks.primeCompleteSound,
  playCompleteSound: soundMocks.playCompleteSound,
  playReopenSound: soundMocks.playReopenSound,
  DING_RING_S: 0.68,
  RISE_PEAK_S: 0.09,
  RISE_RING_S: 0.34,
}));

// the complete dialog lists projects under their visions, which it reads from the tree
vi.mock('@prisms/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@prisms/ui')>()),
  useNodeTree: () => ({ byId: new Map(), childrenByParent: new Map() }),
}));

const { ids } = shapeFixture();
const v2: Node = {
  ...ids.v,
  id: 'v-health',
  title: 'Health & Vitality',
  sort_order: 'b0',
  attributes: { color: 'emerald' },
};
const pRun: Node = {
  ...ids.p1,
  id: 'p-run',
  parent_id: v2.id,
  title: 'Half Marathon',
  sort_order: 'c0',
};
const inboxAct: Node = {
  ...ids.t2,
  id: 'act-1',
  node_type: 'activity',
  parent_id: null,
  title: 'Call dentist',
  sort_order: 'a0',
};
const taskA: Node = {
  ...ids.t2,
  id: 'task-a',
  parent_id: ids.p1.id,
  title: 'Draft chapter 1',
  sort_order: 'a0',
};
const taskB: Node = {
  ...ids.t3,
  id: 'task-b',
  parent_id: pRun.id,
  title: 'Run 5k',
  sort_order: 'a0',
};

const tree = buildTreeIndex([ids.v, v2, ids.r1, ids.p1, ids.p2, pRun, taskA, taskB, inboxAct]);
const activeGroups: ProjectGroup[] = [
  { project: ids.p1, tasks: [{ task: taskA, status: 'available', blockedBy: [] }] },
  { project: pRun, tasks: [{ task: taskB, status: 'available', blockedBy: [] }] },
];

function mockCommands() {
  return {
    promoteActivity: vi.fn(async () => undefined),
    moveNode: vi.fn(async () => undefined),
    checkOff: vi.fn(async () => undefined),
    setNodeAttributes: vi.fn(async () => undefined),
  } as unknown as PrismsCommands & {
    promoteActivity: ReturnType<typeof vi.fn>;
    moveNode: ReturnType<typeof vi.fn>;
    checkOff: ReturnType<typeof vi.fn>;
    setNodeAttributes: ReturnType<typeof vi.fn>;
  };
}

function Harness({
  commands,
  initialCollapsed = [],
}: {
  commands: PrismsCommands;
  initialCollapsed?: string[];
}) {
  const [folded, setFolded] = useState<Set<string>>(() => new Set(initialCollapsed));
  return createElement(TasksByProjectView, {
    tree,
    hydrated: true,
    activities: [inboxAct],
    inboxNewestFirst: [inboxAct],
    inboxRows: 10,
    activeGroups,
    isProjectCollapsed: (id: string) => folded.has(id),
    toggleProjectFold: (id: string) =>
      setFolded((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    expandProjectFold: (id: string) =>
      setFolded((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      }),
    commands,
    renderInboxRow: (a, drag) =>
      createElement(
        'li',
        {
          key: a.id,
          className: 'px-trow px-trow--inbox',
          'data-testid': `inbox-row-${a.id}`,
          onMouseDown: drag?.onMouseDown,
        },
        drag ? createElement('span', { className: 'px-drag-grip', 'data-testid': drag.gripTestId }, '⋮⋮') : null,
        a.title,
      ),
    renderTaskRow: (t, drag) =>
      createElement(
        'li',
        {
          key: t.task.id,
          className: 'px-trow',
          'data-testid': `task-row-${t.task.id}`,
          onMouseDown: drag?.onMouseDown,
        },
        drag ? createElement('span', { className: 'px-drag-grip', 'data-testid': drag.gripTestId }, '⋮⋮') : null,
        t.task.title,
      ),
  });
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => { map.delete(k); },
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TasksByProjectView', () => {
  it('toggles between vertical and horizontal columns, persists layout, and toggles sticky Unassigned pin', () => {
    const commands = mockCommands();
    render(createElement(Harness, { commands }));

    expect(screen.getByTestId('byproject-root').getAttribute('data-layout')).toBe('vertical');

    fireEvent.click(screen.getByTestId('byproject-view-horizontal'));
    expect(screen.getByTestId('byproject-root').getAttribute('data-layout')).toBe('horizontal');
    expect(localStorage.getItem(BY_PROJECT_LAYOUT_KEY)).toBe('horizontal');

    // Unassigned is leftmost column with a pin toggle
    const unassignedCol = screen.getByTestId('unassigned-col');
    expect(unassignedCol.getAttribute('data-pinned')).toBe('false');
    fireEvent.click(screen.getByTestId('unassigned-col-pin'));
    expect(unassignedCol.getAttribute('data-pinned')).toBe('true');
    expect(localStorage.getItem(UNASSIGNED_PINNED_KEY)).toBe('1');

    // Horizontal mode shows empty live project (ids.p2) too as a droppable column
    expect(screen.getByTestId(`proj-col-${ids.p1.id}`)).toBeTruthy();
    expect(screen.getByTestId(`proj-col-${ids.p2.id}`)).toBeTruthy();
    expect(screen.getByTestId(`proj-col-${pRun.id}`)).toBeTruthy();
  });

  it('drags Unassigned item onto a project column (promoteActivity) and task between projects (moveNode)', async () => {
    localStorage.setItem(BY_PROJECT_LAYOUT_KEY, 'horizontal');
    const commands = mockCommands();
    render(createElement(Harness, { commands }));

    const colP1 = screen.getByTestId(`proj-col-${ids.p1.id}`);
    const colPRun = screen.getByTestId(`proj-col-${pRun.id}`);
    vi.spyOn(colP1, 'getBoundingClientRect').mockReturnValue({
      left: 380, right: 700, top: 100, bottom: 600, width: 320, height: 500, x: 380, y: 100, toJSON: () => ({}),
    });
    vi.spyOn(colPRun, 'getBoundingClientRect').mockReturnValue({
      left: 720, right: 1040, top: 100, bottom: 600, width: 320, height: 500, x: 720, y: 100, toJSON: () => ({}),
    });

    // 1. Drag Unassigned item onto pRun
    const inboxGrip = screen.getByTestId(`col-drag-${inboxAct.id}`);
    fireEvent.mouseDown(inboxGrip, { button: 0, clientX: 100, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 800, clientY: 250 });
    expect(screen.getByTestId('byproject-drag-ghost').textContent).toBe('Call dentist');
    await act(async () => {
      fireEvent.mouseUp(window, { clientX: 800, clientY: 250 });
    });
    expect(commands.promoteActivity).toHaveBeenCalledWith(inboxAct.id, { parentId: pRun.id });

    // 2. Drag taskA from p1 onto pRun
    const taskGrip = screen.getByTestId(`col-drag-${taskA.id}`);
    fireEvent.mouseDown(taskGrip, { button: 0, clientX: 450, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 820, clientY: 260 });
    await act(async () => {
      fireEvent.mouseUp(window, { clientX: 820, clientY: 260 });
    });
    expect(commands.moveNode).toHaveBeenCalledTimes(1);
    expect(commands.moveNode.mock.calls[0]![0]).toBe(taskA.id);
    expect(commands.moveNode.mock.calls[0]![1]).toBe(pRun.id);
    expect(typeof commands.moveNode.mock.calls[0]![2]).toBe('string');
  });

  it('filters projects by Vision and specific projects from the top selector', () => {
    const commands = mockCommands();
    render(createElement(Harness, { commands }));

    fireEvent.click(screen.getByTestId('byproject-filter-btn'));
    expect(screen.getByTestId('byproject-filter-menu')).toBeTruthy();

    // Filter by Vision v2 -> only pRun remains
    fireEvent.click(screen.getByTestId(`byproject-filter-vision-${v2.id}`));
    expect(screen.queryByTestId(`project-group-${ids.p1.id}`)).toBeNull();
    expect(screen.getByTestId(`project-group-${pRun.id}`)).toBeTruthy();

    // Clear back to all
    fireEvent.click(screen.getByTestId('byproject-filter-clear'));
    expect(screen.getByTestId(`project-group-${ids.p1.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-group-${pRun.id}`)).toBeTruthy();

    // Select specific project (including empty project ids.p2)
    fireEvent.click(screen.getByTestId('byproject-filter-btn'));
    fireEvent.click(screen.getByTestId(`byproject-filter-proj-${ids.p2.id}`));
    expect(screen.getByTestId(`project-group-${ids.p2.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`project-group-${ids.p1.id}`)).toBeNull();
  });

  it('renders Project Legend without colliding project-dot testids and expands collapsed projects on click', () => {
    const commands = mockCommands();
    render(createElement(Harness, { commands, initialCollapsed: [ids.p1.id] }));

    // Strict single project-dot-* on main header, distinct legend-dot-* in legend
    expect(screen.getAllByTestId(`project-dot-${ids.p1.id}`)).toHaveLength(1);
    expect(screen.getByTestId(`legend-dot-${ids.p1.id}`)).toBeTruthy();

    const toggle = screen.getByTestId(`project-toggle-${ids.p1.id}`);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(screen.getByTestId(`legend-item-${ids.p1.id}`));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('ScrollRows dynamic height fitting', () => {
  it('applies explicit maxHeightPx and fillHeight to the scroll list', () => {
    const { rerender } = render(
      createElement(
        ScrollRows,
        { testId: 'bydate-list', maxHeightPx: 480, fillHeight: true },
        createElement('li', { className: 'px-trow' }, 'Row 1'),
      ),
    );
    const ul = screen.getByTestId('bydate-list');
    expect(ul.style.maxHeight).toBe('480px');
    expect(ul.style.height).toBe('480px');

    rerender(
      createElement(
        ScrollRows,
        { testId: 'bydate-list', maxHeightPx: 320, fillHeight: true },
        createElement('li', { className: 'px-trow' }, 'Row 1'),
      ),
    );
    expect(ul.style.maxHeight).toBe('320px');
    expect(ul.style.height).toBe('320px');
  });
});

describe('CompleteInboxDialog unfocused ding timing', () => {
  it('primes audio and closes immediately before async checkOff resolves', async () => {
    let resolveCheckOff!: () => void;
    const checkOff = vi.fn(
      () => new Promise<void>((res) => { resolveCheckOff = res; }),
    );
    const commands = { ...mockCommands(), checkOff } as unknown as PrismsCommands;
    const onClose = vi.fn();

    render(
      createElement(CompleteInboxDialog, {
        activity: inboxAct,
        targets: [],
        newProject: undefined,
        commands,
        onClose,
      }),
    );

    fireEvent.click(screen.getByTestId('inbox-complete-unfocused'));

    // Dialog closes and primes sound synchronously on click — never stalled behind checkOff
    expect(soundMocks.primeCompleteSound).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(checkOff).toHaveBeenCalledWith(inboxAct.id);

    await act(async () => {
      resolveCheckOff();
    });
  });
});
