// @vitest-environment jsdom
/**
 * Projects › Web UI & Projects hub integration tests:
 * - Default #web first tab before Board / Timeline / Graph / Decisions (and existing tabs still work)
 * - Graceful "All projects" handling with project-switch pills
 * - Inner ring outcomes: add, rename/edit, delete (cleaning up task outcome_id links)
 * - Linking many tasks to an outcome (checklist, canvas link mode, quick-add task)
 * - Task-to-task blocker linking, E_CYCLE guard, and automatic radial sub-ring reorganization
 * - Clicking a task opens TaskDetail, and prefers-reduced-motion skips RAF tweening
 */
import { createElement } from 'react';

import {
  buildFactContext,
  buildTreeIndex,
  SYNC_ROW_DEFAULTS,
  type Edge,
  type Node,
  type NodeType,
} from '@prisms/core';
import type { CommandContext } from '@prisms/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const T0 = '2026-12-01T10:00:00.000Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;

let seq = 10;
function mkNode(
  type: NodeType,
  title: string,
  parentId: string | null,
  extra: Partial<Node> = {},
): Node {
  seq += 1;
  return {
    id: uuid(seq),
    user_id: uuid(1),
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    ...SYNC_ROW_DEFAULTS,
    parent_id: parentId,
    node_type: type,
    title,
    description: '',
    sort_order: `a${seq.toString().padStart(3, '0')}`,
    start_date: null,
    due_date: null,
    estimate_minutes: null,
    completed_at: null,
    completion_disposition: null,
    completed_in_block_id: null,
    habit_id: null,
    attributes: {},
    ...extra,
  };
}

// Reactive in-memory store backing the mocked @prisms/ui hooks.
const store = {
  hydrated: true,
  nodes: [] as Node[],
  edges: [] as Edge[],
  version: 0,
  cachedVersion: -1,
  cachedTree: buildTreeIndex([]),
  cachedFacts: buildFactContext({
    nodes: [],
    edges: [],
    timeEntries: [],
    scheduleBlocks: [],
    sprints: [],
    sprintTasks: [],
    blockerRules: [],
    externalFacts: [],
  }),
  listeners: new Set<() => void>(),
};

function syncCache() {
  if (store.cachedVersion !== store.version) {
    store.cachedTree = buildTreeIndex(store.nodes);
    store.cachedFacts = buildFactContext({
      nodes: store.nodes,
      edges: store.edges,
      timeEntries: [],
      scheduleBlocks: [],
      sprints: [],
      sprintTasks: [],
      blockerRules: [],
      externalFacts: [],
    });
    store.cachedVersion = store.version;
  }
}

function notifyStore() {
  store.version += 1;
  for (const fn of store.listeners) fn();
}

const commandSpies = {
  setNodeAttributes: vi.fn(async (nodeId: string, attributes: Record<string, unknown>) => {
    store.nodes = store.nodes.map((n) => (n.id === nodeId ? { ...n, attributes } : n));
    notifyStore();
  }),
  createTask: vi.fn(
    async (input: {
      id?: string;
      parentId: string;
      title: string;
      sortOrder: string;
      attributes?: Record<string, unknown>;
    }) => {
      const created = mkNode('task', input.title, input.parentId, {
        ...(input.id ? { id: input.id } : {}),
        sort_order: input.sortOrder,
        attributes: input.attributes ?? {},
      });
      store.nodes = [...store.nodes, created];
      notifyStore();
      return created.id;
    },
  ),
  createEdge: vi.fn(
    async (input: {
      id?: string;
      predecessorId: string;
      successorId: string;
      edgeType?: 'FS' | 'SS' | 'FF' | 'SF';
    }) => {
      seq += 1;
      const e: Edge = {
        id: input.id ?? uuid(seq),
        user_id: uuid(1),
        created_at: T0,
        updated_at: T0,
        deleted_at: null,
        ...SYNC_ROW_DEFAULTS,
        predecessor_id: input.predecessorId,
        successor_id: input.successorId,
        edge_type: input.edgeType ?? 'FS',
        lag_minutes: 0,
      };
      store.edges = [...store.edges, e];
      notifyStore();
      return e.id;
    },
  ),
  deleteEdge: vi.fn(async (edgeId: string) => {
    store.edges = store.edges.filter((e) => e.id !== edgeId);
    notifyStore();
  }),
  checkOff: vi.fn(async (taskId: string) => {
    store.nodes = store.nodes.map((n) =>
      n.id === taskId ? { ...n, completed_at: T0, completion_disposition: 'completed' } : n,
    );
    notifyStore();
  }),
  uncheck: vi.fn(async (taskId: string) => {
    store.nodes = store.nodes.map((n) =>
      n.id === taskId ? { ...n, completed_at: null, completion_disposition: null } : n,
    );
    notifyStore();
  }),
};

const openTaskDetailSpy = vi.fn();

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const React = await import('react');

  function useStoreVersion() {
    const [, setTick] = React.useState(0);
    React.useEffect(() => {
      const cb = () => setTick((t) => t + 1);
      store.listeners.add(cb);
      return () => {
        store.listeners.delete(cb);
      };
    }, []);
  }

  return {
    ...actual,
    useIsHydrated: () => {
      useStoreVersion();
      return store.hydrated;
    },
    useNodeTree: () => {
      useStoreVersion();
      syncCache();
      return store.cachedTree;
    },
    // nothing archived: the full tree is the live one
    useFullNodeTree: () => {
      useStoreVersion();
      syncCache();
      return store.cachedTree;
    },
    useArchivedNodeIds: () => new Set<string>(),
    useDependencyEdges: () => {
      useStoreVersion();
      return store.edges;
    },
    useFactContext: () => {
      useStoreVersion();
      syncCache();
      return store.cachedFacts;
    },
    useRunningTimers: () => ({ timers: [], splitWays: 0 }),
    useProjectLoggedMinutes: () => new Map(),
    useTaskLoggedMinutes: () => new Map(),
    useDecisionBoards: () => [],
    useCommands: () => commandSpies,
  };
});

vi.mock('../src/components/TaskDetail', () => ({
  useOptionalTaskDetail: () => ({
    open: openTaskDetailSpy,
    rowProps: () => ({}),
  }),
  TaskOpenLink: ({ children }: { children: unknown }) => children,
}));

vi.mock('../src/screens/Kanban', () => ({
  Kanban: ({ projectId }: { projectId: string | null }) =>
    createElement('div', { 'data-testid': 'mock-kanban', 'data-project': projectId ?? '' }, 'Board'),
}));
vi.mock('../src/screens/Gantt', () => ({
  Gantt: () => createElement('div', { 'data-testid': 'mock-gantt' }, 'Timeline'),
}));
vi.mock('../src/screens/Flowchart', () => ({
  Flowchart: () => createElement('div', { 'data-testid': 'mock-flowchart' }, 'Graph'),
}));
vi.mock('../src/screens/DecisionBoard', () => ({
  DecisionBoard: () => createElement('div', { 'data-testid': 'mock-decisions' }, 'Decisions'),
}));

import { Projects } from '../src/screens/Projects';
import { ProjectWeb } from '../src/screens/ProjectWeb';

const CTX: CommandContext = { userId: uuid(1), deviceId: 'dev-1', now: () => T0 };
const flush = () => act(async () => {});

function seedFixture() {
  seq = 10;
  const vision = mkNode('vision', 'Ship Product', null, { attributes: { color: 'blue' } });
  const roadmap = mkNode('roadmap', 'Q4', vision.id);
  const alpha = mkNode('project', 'Alpha Launch', roadmap.id, {
    attributes: { keep: 'yes' },
  });
  const beta = mkNode('project', 'Beta Ops', roadmap.id);
  const t1 = mkNode('task', 'Write spec', alpha.id, { attributes: { location: 'Desk' } });
  const t2 = mkNode('task', 'Build API', alpha.id);
  const t3 = mkNode('task', 'Ship UI', alpha.id);
  const b1 = mkNode('task', 'Run audit', beta.id);

  store.hydrated = true;
  store.nodes = [vision, roadmap, alpha, beta, t1, t2, t3, b1];
  store.edges = [];
  store.version += 1;
  return { vision, roadmap, alpha, beta, t1, t2, t3, b1 };
}

beforeEach(() => {
  window.location.hash = '';
  vi.clearAllMocks();
  // Default reduced motion off unless overridden by a specific test.
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  store.listeners.clear();
});

describe('Projects hub — project-first studio tabs & inline details editor', () => {
  it('opens Gallery by default, opens project details on click, and switches across Landscape / Timeline / Outline / List / Decisions', () => {
    const { alpha, beta } = seedFixture();
    render(createElement(Projects, { ctx: CTX }));

    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((el) => el.textContent?.trim())).toEqual([
      'Gallery',
      'Landscape',
      'Timeline',
      'Outline',
      'List',
      'Decisions',
    ]);
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');

    // Shows project cards (not task boards) and opens details panel on click
    expect(screen.getByTestId('pj-gallery')).toBeTruthy();
    fireEvent.click(screen.getByTestId(`pj-card-${alpha.id}`));
    expect(screen.getByTestId('pj-detail-panel').dataset.project).toBe(alpha.id);

    // Switching tabs preserves project-first lenses
    fireEvent.click(screen.getByTestId('tab-landscape'));
    expect(screen.getByTestId('pj-landscape')).toBeTruthy();
    fireEvent.click(screen.getByTestId(`pj-land-node-${beta.id}`));
    expect(screen.getByTestId('pj-detail-panel').dataset.project).toBe(beta.id);

    fireEvent.click(screen.getByTestId('tab-timeline'));
    expect(screen.getByTestId('pj-timeline')).toBeTruthy();

    // Outline and List (moved here from Plan › Roadmap) show every project and open its details
    fireEvent.click(screen.getByTestId('tab-outline'));
    expect(screen.getByTestId('pj-outline')).toBeTruthy();
    // a row drops its tasks open; only the project's title opens its details
    fireEvent.click(screen.getByTestId(`pj-outline-${alpha.id}`));
    expect(screen.getByTestId(`pj-outline-${alpha.id}`).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByTestId(`pj-title-${alpha.id}`));
    expect(screen.getByTestId('pj-detail-panel').dataset.project).toBe(alpha.id);
    fireEvent.click(screen.getByTestId('tab-list'));
    expect(screen.getByTestId('pj-list')).toBeTruthy();
    fireEvent.click(screen.getByTestId(`pj-title-${beta.id}`));
    expect(screen.getByTestId('pj-detail-panel').dataset.project).toBe(beta.id);

    fireEvent.click(screen.getByTestId('tab-decisions'));
    expect(screen.getByTestId('mock-decisions')).toBeTruthy();

    fireEvent.click(screen.getByTestId('tab-gallery'));
    expect(screen.getByTestId('pj-gallery')).toBeTruthy();
  });
});

describe('ProjectWeb — outcomes, multi-task linking, blockers & reorganization', () => {
  it('adds, renames, links many tasks to, and deletes outcomes cleanly', async () => {
    const { alpha, t1, t2, t3 } = seedFixture();
    render(createElement(ProjectWeb, { ctx: CTX, projectId: alpha.id }));

    // 1. Add an outcome in the inner ring
    fireEvent.click(screen.getByTestId('web-add-outcome-btn'));
    fireEvent.change(screen.getByTestId('web-outcome-input'), {
      target: { value: 'Public Beta' },
    });
    fireEvent.submit(screen.getByTestId('web-outcome-form'));
    await flush();

    // Outcome persisted on project.attributes.outcomes while keeping unrelated attribute
    const updatedProj = store.nodes.find((n) => n.id === alpha.id)!;
    expect(updatedProj.attributes['keep']).toBe('yes');
    const outcomes = updatedProj.attributes['outcomes'] as Array<{ id: string; name: string }>;
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.name).toBe('Public Beta');
    const outcomeId = outcomes[0]!.id;
    expect(screen.getByTestId(`web-outcome-${outcomeId}`)).toBeTruthy();

    // 2. Rename outcome in the Inspector
    const nameInput = screen.getByTestId('web-insp-outcome-name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Beta v1' } });
    fireEvent.blur(nameInput);
    await flush();
    expect(screen.getByTestId(`web-outcome-${outcomeId}`).textContent).toContain('Beta v1');

    // 3. Link MANY tasks to this outcome via Inspector checklist (t1 & t2)
    fireEvent.click(screen.getByTestId(`web-outcome-check-${t1.id}`));
    await flush();
    fireEvent.click(screen.getByTestId(`web-outcome-check-${t2.id}`));
    await flush();

    expect(screen.getByTestId(`web-task-${t1.id}`).dataset.outcomeId).toBe(outcomeId);
    expect(screen.getByTestId(`web-task-${t2.id}`).dataset.outcomeId).toBe(outcomeId);
    expect(screen.getByTestId(`web-spoke-task-${t1.id}`).dataset.fromOutcome).toBe(outcomeId);
    expect(screen.getByTestId(`web-spoke-task-${t2.id}`).dataset.fromOutcome).toBe(outcomeId);
    // Unrelated task attribute preserved
    expect(store.nodes.find((n) => n.id === t1.id)!.attributes['location']).toBe('Desk');

    // 4. Link third task via canvas "Link on canvas" mode (clicking task links instead of opening TaskDetail)
    fireEvent.click(screen.getByTestId('web-insp-outcome-link-mode'));
    expect(screen.getByTestId('web-link-mode-banner')).toBeTruthy();
    fireEvent.click(screen.getByTestId(`web-task-${t3.id}`));
    await flush();
    expect(openTaskDetailSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId(`web-task-${t3.id}`).dataset.outcomeId).toBe(outcomeId);
    fireEvent.click(screen.getByTestId('web-insp-outcome-link-mode'));

    // 5. Add a brand-new task directly into this outcome
    fireEvent.change(screen.getByTestId('web-insp-outcome-new-task'), {
      target: { value: 'Announce launch' },
    });
    fireEvent.submit(screen.getByTestId('web-insp-outcome-add-task-form'));
    await flush();
    const createdTask = store.nodes.find((n) => n.title === 'Announce launch')!;
    expect(createdTask.attributes['outcome_id']).toBe(outcomeId);

    // 6. Delete outcome (two-step confirm) removes outcome and unlinks tasks cleanly
    fireEvent.click(screen.getByTestId('web-insp-outcome-delete'));
    fireEvent.click(screen.getByTestId('web-insp-outcome-confirm-delete'));
    await flush();
    expect(screen.queryByTestId(`web-outcome-${outcomeId}`)).toBeNull();
    expect(screen.getByTestId(`web-task-${t1.id}`).dataset.outcomeId).toBe('');
    expect(screen.getByTestId(`web-task-${t2.id}`).dataset.outcomeId).toBe('');
  });

  it('links task-to-task blockers, rejects cycles, and automatically reorganizes radial layers', { timeout: 15_000 }, async () => {
    const { alpha, t1, t2 } = seedFixture();
    render(createElement(ProjectWeb, { ctx: CTX, projectId: alpha.id }));

    // Initially both tasks sit at topoDepth 0
    expect(screen.getByTestId(`web-task-${t1.id}`).dataset.topoDepth).toBe('0');
    expect(screen.getByTestId(`web-task-${t2.id}`).dataset.topoDepth).toBe('0');

    // Two-click blocker linking: click t1's "Blocks →" port, then click t2
    const blockPort = screen.getByTestId(`web-task-block-${t1.id}`);
    fireEvent.pointerDown(blockPort, { clientX: 10, clientY: 10 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 10 });
    expect(screen.getByTestId('web-blocker-mode-banner')).toBeTruthy();

    fireEvent.click(screen.getByTestId(`web-task-${t2.id}`));
    await flush();

    expect(commandSpies.createEdge).toHaveBeenCalledWith({
      predecessorId: t1.id,
      successorId: t2.id,
      edgeType: 'FS',
    });
    expect(store.edges).toHaveLength(1);
    const edgeId = store.edges[0]!.id;
    expect(screen.getByTestId(`web-edge-${edgeId}`)).toBeTruthy();

    // Automatic radial reorganization: t2 shifted outward to topoDepth 1 / outer sub-ring
    expect(screen.getByTestId(`web-task-${t1.id}`).dataset.topoDepth).toBe('0');
    expect(screen.getByTestId(`web-task-${t2.id}`).dataset.topoDepth).toBe('1');
    expect(Number(screen.getByTestId(`web-task-${t2.id}`).dataset.ringIndex)).toBeGreaterThan(
      Number(screen.getByTestId(`web-task-${t1.id}`).dataset.ringIndex),
    );

    // Attempting reverse edge (t2 -> t1) is blocked as a cycle
    const t2BlockPort = screen.getByTestId(`web-task-block-${t2.id}`);
    fireEvent.pointerDown(t2BlockPort, { clientX: 10, clientY: 10 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByTestId(`web-task-${t1.id}`));
    await flush();

    expect(screen.getByTestId('web-error').textContent).toMatch(/cycle/i);
    expect(commandSpies.createEdge).toHaveBeenCalledTimes(1);

    // Removing the blocker edge reorganizes t2 right back to topoDepth 0
    fireEvent.click(screen.getByTestId(`web-blocker-remove-${edgeId}`));
    await flush();

    expect(commandSpies.deleteEdge).toHaveBeenCalledWith(edgeId);
    expect(screen.getByTestId(`web-task-${t2.id}`).dataset.topoDepth).toBe('0');
  });

  it('opens TaskDetail when clicking a task card and skips RAF animation under prefers-reduced-motion', async () => {
    const { alpha, t1, t2 } = seedFixture();
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    render(createElement(ProjectWeb, { ctx: CTX, projectId: alpha.id }));

    // Clicking task body opens TaskDetail
    fireEvent.click(screen.getByTestId(`web-task-${t1.id}`));
    expect(openTaskDetailSpy).toHaveBeenCalledWith(t1.id);

    // Triggering a blocker reorganization with reduced motion does NOT schedule RAF tweening
    fireEvent.change(screen.getByTestId('web-blocker-pred'), { target: { value: t1.id } });
    fireEvent.change(screen.getByTestId('web-blocker-succ'), { target: { value: t2.id } });
    fireEvent.submit(screen.getByTestId('web-blocker-form'));
    await flush();

    expect(screen.getByTestId(`web-task-${t2.id}`).dataset.topoDepth).toBe('1');
    expect(rafSpy).not.toHaveBeenCalled();
    rafSpy.mockRestore();
  });
});
