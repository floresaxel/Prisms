// @vitest-environment jsdom
/**
 * Plan › Vision screen component tests:
 * 1. Inline "Add prism" inside the Vision Shape card creates a roadmap on the spot.
 * 2. "Create alternate roadmap (OR plan)" duplicates projects, milestones, tasks,
 *    dependency edges, and outcomes, marking both roadmaps in the same OR group.
 * 3. OR-plan roadmaps group together with a "Leading" indicator and Vision
 *    completion reflects the furthest OR path rather than diluting across them.
 */
import { createElement } from 'react';

import { buildTreeIndex, SYNC_ROW_DEFAULTS, type Edge, type Node, type TreeIndex } from '@prisms/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installMemoryStorage } from './util/memory-storage';

let mockTree: TreeIndex = buildTreeIndex([]);
let mockEdges: Edge[] = [];
const mockCommands = {
  createVision: vi.fn(),
  reorderNode: vi.fn(),
  rename: vi.fn(),
  setDescription: vi.fn(),
  setNodeAttributes: vi.fn().mockResolvedValue(undefined),
  softDelete: vi.fn(),
  createRoadmap: vi.fn().mockResolvedValue('new-rm-id'),
  createProject: vi.fn().mockResolvedValue('new-proj-id'),
  createMilestone: vi.fn().mockResolvedValue('new-ms-id'),
  createTask: vi.fn().mockResolvedValue('new-task-id'),
  createEdge: vi.fn().mockResolvedValue('new-edge-id'),
  copyRoadmapExtras: vi.fn().mockResolvedValue(undefined),
};

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  return {
    ...actual,
    useNodeTree: () => mockTree,
    useDependencyEdges: () => mockEdges,
    useCommands: () => mockCommands,
    useIsHydrated: () => true,
  };
});

vi.mock('../src/use-today-date', () => ({ useTodayDate: () => '2026-12-16' }));

vi.mock('../src/components/TaskDetail', () => ({
  useTaskDetail: () => ({ open: vi.fn() }),
}));

import { Vision } from '../src/screens/Vision';

const T0 = '2026-01-01T00:00:00Z';
const uuid = (n: number) => `00000000-0000-4000-8500-${n.toString().padStart(12, '0')}`;
const mkNode = (id: number, node_type: Node['node_type'], title: string, parent_id: string | null, extra: Partial<Node> = {}): Node => ({
  id: uuid(id),
  user_id: uuid(0),
  created_at: T0,
  updated_at: T0,
  deleted_at: null,
  ...SYNC_ROW_DEFAULTS,
  parent_id,
  node_type,
  title,
  description: '',
  sort_order: `a${id.toString().padStart(3, '0')}`,
  start_date: null,
  due_date: null,
  estimate_minutes: null,
  completed_at: null,
  completion_disposition: null,
  completed_in_block_id: null, ref_number: null, template_id: null, template_number: null,
  habit_id: null,
  attributes: {},
  ...extra,
});
const mkEdge = (id: number, pred: Node, succ: Node): Edge => ({
  id: uuid(id),
  user_id: uuid(0),
  created_at: T0,
  updated_at: T0,
  deleted_at: null,
  ...SYNC_ROW_DEFAULTS,
  predecessor_id: pred.id,
  successor_id: succ.id,
  edge_type: 'FS',
  lag_minutes: 0,
});

const ctx = { userId: uuid(0), deviceId: 'test-dev' };

beforeEach(() => {
  installMemoryStorage();
  vi.clearAllMocks();
  mockTree = buildTreeIndex([]);
  mockEdges = [];
});

afterEach(cleanup);

describe('Vision screen — progressive Shape and OR alternate roadmaps', () => {
  it('adds a prism inline right from the Vision Shape card when no prisms exist', async () => {
    const v = mkNode(1, 'vision', 'Build a boat', null, { attributes: { color: 'blue' } });
    mockTree = buildTreeIndex([v]);

    render(createElement(Vision, { ctx, onNavigate: vi.fn() }));

    expect(screen.getByTestId('vis-shape').dataset.shapeStage).toBe('0');
    // At rest, no <input> exists inside vis-detail (preserves read-only detail invariant)
    expect(screen.getByTestId('vis-detail').querySelectorAll('input')).toHaveLength(0);

    fireEvent.click(screen.getByTestId('shape-add-prism'));
    fireEvent.change(screen.getByTestId('shape-add-prism-input'), { target: { value: 'Wooden hull' } });
    fireEvent.click(screen.getByTestId('shape-add-prism-submit'));

    await waitFor(() => {
      expect(mockCommands.createRoadmap).toHaveBeenCalledWith(
        expect.objectContaining({ visionId: v.id, title: 'Wooden hull' }),
      );
    });
  });

  it('duplicates an existing roadmap into an alternate OR plan with projects, milestones, tasks, edges, and outcomes', async () => {
    const v = mkNode(1, 'vision', 'Publish book', null, { attributes: { color: 'indigo' } });
    const r1 = mkNode(2, 'roadmap', 'Traditional', v.id, {
      description: 'Agent path',
      attributes: { outcomes: [{ id: 'o1', name: 'Deal', statement: 'Signed contract', measure: 'Signature' }] },
    });
    const p1 = mkNode(3, 'project', 'Query agents', r1.id, { attributes: { outcome_id: 'o1', size: 'M' } });
    const m1 = mkNode(4, 'milestone', 'Round 1', p1.id);
    const t1 = mkNode(5, 'task', 'Write query', m1.id, { estimate_minutes: 60 });
    const t2 = mkNode(6, 'task', 'Send letters', p1.id, { estimate_minutes: 90 });

    mockTree = buildTreeIndex([v, r1, p1, m1, t1, t2]);
    mockEdges = [mkEdge(50, t1, t2)];

    render(createElement(Vision, { ctx, onNavigate: vi.fn() }));

    fireEvent.click(screen.getByTestId(`vis-alt-roadmap-${r1.id}`));
    expect(screen.getByTestId('vis-or-dialog')).not.toBeNull();
    expect((screen.getByTestId('vis-or-title') as HTMLInputElement).value).toBe('Traditional (OR)');
    expect(screen.getByTestId('vis-or-preview').textContent).toContain('1 project, 1 milestone, 2 tasks, 1 dependency link, and 1 outcome');

    fireEvent.change(screen.getByTestId('vis-or-title'), { target: { value: 'Self-publish' } });
    fireEvent.click(screen.getByTestId('vis-or-submit'));

    await waitFor(() => {
      expect(mockCommands.createRoadmap).toHaveBeenCalledTimes(1);
    });

    // Source roadmap gets stamped with shared or_group_id
    expect(mockCommands.setNodeAttributes).toHaveBeenCalledTimes(1);
    const [srcId, srcAttrs] = mockCommands.setNodeAttributes.mock.calls[0]!;
    expect(srcId).toBe(r1.id);
    const sharedGroupId = (srcAttrs as Record<string, unknown>)['or_group_id'];
    expect(typeof sharedGroupId).toBe('string');

    // New roadmap carries the same or_group_id, alternate_of_id, description, and remapped outcome
    const rmCall = mockCommands.createRoadmap.mock.calls[0]![0] as Record<string, unknown>;
    expect(rmCall['title']).toBe('Self-publish');
    expect(rmCall['description']).toBe('Agent path');
    const rmAttrs = rmCall['attributes'] as Record<string, unknown>;
    expect(rmAttrs['or_group_id']).toBe(sharedGroupId);
    expect(rmAttrs['alternate_of_id']).toBe(r1.id);

    expect(mockCommands.createProject).toHaveBeenCalledTimes(1);
    expect(mockCommands.createMilestone).toHaveBeenCalledTimes(1);
    expect(mockCommands.createTask).toHaveBeenCalledTimes(2);
    expect(mockCommands.createEdge).toHaveBeenCalledTimes(1);
    expect(mockCommands.copyRoadmapExtras).toHaveBeenCalledTimes(1);
  });

  it('shows OR-group branches with the leading path badge and furthest-path completion', () => {
    const v = mkNode(1, 'vision', 'Publish book', null, { attributes: { color: 'emerald' } });
    const r1 = mkNode(2, 'roadmap', 'Traditional', v.id, { attributes: { or_group_id: 'g1' } });
    const p1 = mkNode(3, 'project', 'Query', r1.id);
    const t1 = mkNode(4, 'task', 'Draft', p1.id, { estimate_minutes: 60, completed_at: T0, completion_disposition: 'completed' });
    const t2 = mkNode(5, 'task', 'Submit', p1.id, { estimate_minutes: 60 }); // 50%

    const r2 = mkNode(6, 'roadmap', 'Self-publish', v.id, { attributes: { or_group_id: 'g1', alternate_of_id: r1.id } });
    const p2 = mkNode(7, 'project', 'Format', r2.id);
    const t3 = mkNode(8, 'task', 'Layout', p2.id, { estimate_minutes: 180 }); // 0%

    mockTree = buildTreeIndex([v, r1, p1, t1, t2, r2, p2, t3]);

    render(createElement(Vision, { ctx, onNavigate: vi.fn() }));

    expect(screen.getByTestId('vis-completion').textContent).toContain('50%');
    expect(screen.getByTestId('vis-or-group-g1')).not.toBeNull();
    expect(screen.getByTestId(`vis-roadmap-leading-${r1.id}`).textContent).toBe('Leading');
    expect(screen.queryByTestId(`vis-roadmap-leading-${r2.id}`)).toBeNull();
  });
});

describe('Vision screen — the Personal vision', () => {
  const personal = mkNode(1, 'vision', 'Personal', null, { sort_order: 'e00000', attributes: { personal: true, color: 'red' } });
  const mine = mkNode(2, 'vision', 'Build a boat', null, { sort_order: 'a0', attributes: { color: 'blue' } });

  it('is gray with a single pentagon, is not counted, and has no Delete', () => {
    mockTree = buildTreeIndex([personal, mine]);
    render(createElement(Vision, { ctx, onNavigate: vi.fn() }));

    const row = screen.getByTestId(`vis-item-${personal.id}`);
    expect(row.dataset.color).toBe('gray');
    expect(row.querySelector('.px-vmark')?.getAttribute('data-pentagons')).toBe('1');
    expect(screen.getByTestId('vis-count').textContent).toBe('1 of 10');

    fireEvent.click(screen.getByTestId(`vis-menu-${personal.id}`));
    expect(screen.getByTestId('vis-menu-refine')).not.toBeNull();
    expect(screen.queryByTestId('vis-menu-delete')).toBeNull();
    fireEvent.click(screen.getByTestId('vis-menu-refine'));
    expect(screen.getByTestId('vision-dialog-title')).not.toBeNull();
    expect(screen.queryByTestId('vision-dialog-color')).toBeNull(); // its gray is not a choice
    fireEvent.click(screen.getByTestId('vision-dialog-cancel'));

    fireEvent.click(screen.getByTestId(`vis-menu-${mine.id}`));
    expect(screen.getByTestId('vis-menu-delete')).not.toBeNull();
  });

  it('shows no roadmap count and no timeframe, in the list or its details', () => {
    const timed = { ...personal, attributes: { personal: true, horizon: { unit: 'years', amount: 3 } } };
    const trip = mkNode(3, 'roadmap', 'Trip', personal.id);
    mockTree = buildTreeIndex([timed, mine, trip]);
    render(createElement(Vision, { ctx, onNavigate: vi.fn() }));

    const row = screen.getByTestId(`vis-item-${personal.id}`);
    expect(row.querySelector('.px-mgr-item-main')?.textContent).toBe('Personal');
    fireEvent.click(row.querySelector('.px-mgr-pick')!);
    expect(screen.getByTestId('vis-stats').textContent).not.toMatch(/roadmap|horizon|years/);
    expect(screen.getByTestId('vis-stats').textContent).toMatch(/projects.*tasks.*complete/);

    // every other vision still shows both
    const other = screen.getByTestId(`vis-item-${mine.id}`);
    expect(other.querySelector('.px-mgr-item-sub')?.textContent).toContain('0 roadmaps');
    fireEvent.click(other.querySelector('.px-mgr-pick')!);
    expect(screen.getByTestId('vis-stats').textContent).toMatch(/roadmaps.*horizon/);
  });

  it('makes its roadmaps temporary, and other visions’ permanent', async () => {
    mockTree = buildTreeIndex([personal, mine]);
    render(createElement(Vision, { ctx, onNavigate: vi.fn() }));
    const add = async (visionId: string, title: string) => {
      fireEvent.click(screen.getByTestId(`vis-item-${visionId}`).querySelector('.px-mgr-pick')!);
      fireEvent.click(screen.getByTestId('shape-add-prism'));
      fireEvent.change(screen.getByTestId('shape-add-prism-input'), { target: { value: title } });
      fireEvent.click(screen.getByTestId('shape-add-prism-submit'));
      await waitFor(() => expect(mockCommands.createRoadmap).toHaveBeenLastCalledWith(expect.objectContaining({ visionId, title })));
      return (mockCommands.createRoadmap.mock.lastCall![0] as Record<string, unknown>)['attributes'];
    };
    expect(await add(personal.id, 'Trip')).toEqual({ expires_on: '2026-12-23' });
    expect(await add(mine.id, 'Hull')).toBeUndefined();
  });

  it('keeps a new vision above it', async () => {
    mockCommands.createVision.mockResolvedValue(uuid(9));
    mockTree = buildTreeIndex([personal, mine]);
    render(createElement(Vision, { ctx, onNavigate: vi.fn() }));
    fireEvent.click(screen.getByTestId('vis-new'));
    fireEvent.change(screen.getByTestId('vision-dialog-title'), { target: { value: 'Stay healthy' } });
    fireEvent.change(screen.getByTestId('vision-dialog-description'), { target: { value: 'Move every day' } });
    fireEvent.click(screen.getByTestId('vision-dialog-create'));
    await waitFor(() => expect(mockCommands.createVision).toHaveBeenCalled());
    const { sortOrder } = mockCommands.createVision.mock.lastCall![1] as { sortOrder: string };
    expect(sortOrder > mine.sort_order && sortOrder < personal.sort_order).toBe(true);
  });
});
