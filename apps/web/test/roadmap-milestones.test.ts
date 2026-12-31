import { describe, expect, it, vi } from 'vitest';

import {
  buildTreeIndex,
  IMPLICIT_DEFAULT_ROADMAP_KEY,
  IMPLICIT_DEFAULT_ROADMAP_TITLE,
  PERSONAL_PROJECTS_ROADMAP_TITLE,
  roadmapDisplayTitle,
  SYNC_ROW_DEFAULTS,
  withImplicitDefault,
  withRoadmapMilestones,
  type Node,
} from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';

import { ensureDirectRoadmap, newProjectFor } from '../src/components/useNewProject';
import { buildRoadmapModel } from '../src/roadmap-model';
import { buildShape, layoutShape, rowLabels } from '../src/vision-shape';

const T0 = '2026-06-01T00:00:00.000Z';
const DONE = '2026-06-02T00:00:00.000Z';

const node = (overrides: Partial<Node> & Pick<Node, 'id' | 'node_type' | 'title'>): Node => ({
  user_id: 'u1',
  parent_id: null,
  description: '',
  sort_order: 'a0',
  start_date: null,
  due_date: null,
  estimate_minutes: null,
  completed_at: null,
  completion_disposition: null,
  completed_in_block_id: null, ref_number: null, template_id: null, template_number: null,
  habit_id: null,
  attributes: {},
  created_at: T0,
  updated_at: T0,
  deleted_at: null,
  ...SYNC_ROW_DEFAULTS,
  ...overrides,
});

describe('buildRoadmapModel — Roadmap Milestones', () => {
  it('blocks downstream projects collectively when blocking=true and treats blocking=false as a non-blocking checkpoint', () => {
    const v = node({ id: 'v1', node_type: 'vision', title: 'Launch' });
    const msBlocking = {
      id: 'm1',
      name: 'Core Ready',
      blocking: true,
      projectIds: ['p1', 'p2'],
      afterIds: ['p3'],
    };
    const r = node({
      id: 'r1',
      node_type: 'roadmap',
      parent_id: v.id,
      title: 'Release',
      attributes: withRoadmapMilestones({}, [msBlocking]),
    });
    const p1 = node({ id: 'p1', node_type: 'project', parent_id: r.id, title: 'API', sort_order: 'a0' });
    const p2 = node({ id: 'p2', node_type: 'project', parent_id: r.id, title: 'Web', sort_order: 'a1' });
    const p3 = node({ id: 'p3', node_type: 'project', parent_id: r.id, title: 'Marketing', sort_order: 'a2' });
    const t1 = node({ id: 't1', node_type: 'task', parent_id: p1.id, title: 'Build API', completed_at: DONE });
    const t2 = node({ id: 't2', node_type: 'task', parent_id: p2.id, title: 'Build Web' });
    const t3 = node({ id: 't3', node_type: 'task', parent_id: p3.id, title: 'Announce' });

    // p1 done, p2 still open -> m1 collectively unsatisfied & blocking -> p3 blocked
    const model1 = buildRoadmapModel(buildTreeIndex([v, r, p1, p2, p3, t1, t2, t3]), [], r.id)!;
    expect(model1.milestones).toHaveLength(1);
    expect(model1.milestones[0]?.completedCount).toBe(1);
    expect(model1.milestones[0]?.totalCount).toBe(2);
    expect(model1.milestones[0]?.currentlyBlocking).toBe(true);
    expect(model1.byId.get('p3')?.state).toBe('blocked');
    expect(model1.byId.get('p3')?.blockedByMilestones.map((m) => m.id)).toEqual(['m1']);
    expect(model1.byId.get('p3')?.step).toBe(1);

    // Toggle blocking OFF -> p3 immediately unblocked while keeping its structural step
    const rOff = { ...r, attributes: withRoadmapMilestones({}, [{ ...msBlocking, blocking: false }]) };
    const modelOff = buildRoadmapModel(buildTreeIndex([v, rOff, p1, p2, p3, t1, t2, t3]), [], r.id)!;
    expect(modelOff.milestones[0]?.currentlyBlocking).toBe(false);
    expect(modelOff.byId.get('p3')?.state).toBe('todo');
    expect(modelOff.byId.get('p3')?.blockedByMilestones).toEqual([]);
    expect(modelOff.byId.get('p3')?.step).toBe(1);

    // Keep blocking ON and finish p2 -> m1 satisfied -> p3 unblocked
    const t2Done = { ...t2, completed_at: DONE };
    const modelDone = buildRoadmapModel(buildTreeIndex([v, r, p1, p2, p3, t1, t2Done, t3]), [], r.id)!;
    expect(modelDone.milestones[0]?.satisfied).toBe(true);
    expect(modelDone.byId.get('p3')?.state).toBe('todo');
  });
});

describe('Optional Roadmaps — implicit_default auto-create, reuse & shape collapse', () => {
  it('auto-creates a hidden implicit_default roadmap when creating a project under a roadmap-less vision', async () => {
    const v = node({ id: 'v1', node_type: 'vision', title: 'Health' });
    const tree = buildTreeIndex([v]);
    const createRoadmap = vi.fn(async () => 'rm-auto');
    const createProject = vi.fn(async () => 'proj-1');
    const commands = { createRoadmap, createProject } as unknown as PrismsCommands;

    const api = newProjectFor(tree, commands);
    expect(api).toBeDefined();
    expect(api!.roadmaps).toMatchObject([{ id: 'vision:v1', title: 'Health', kind: 'vision', vision: { id: 'v1' } }]);

    const pid = await api!.create('Morning runs', 'vision:v1');
    expect(pid).toBe('proj-1');
    expect(createRoadmap).toHaveBeenCalledWith({
      visionId: 'v1',
      title: IMPLICIT_DEFAULT_ROADMAP_TITLE,
      sortOrder: expect.any(String),
      attributes: { [IMPLICIT_DEFAULT_ROADMAP_KEY]: true },
    });
    expect(createProject).toHaveBeenCalledWith({
      roadmapId: 'rm-auto',
      title: 'Morning runs',
      sortOrder: expect.any(String),
    });
  });

  it('names the Personal vision\'s auto-created roadmap "Personal Projects"', async () => {
    const v = node({ id: 'v1', node_type: 'vision', title: 'Personal', attributes: { personal: true } });
    const createRoadmap = vi.fn(async () => 'rm-auto');
    const commands = { createRoadmap } as unknown as PrismsCommands;
    await ensureDirectRoadmap(buildTreeIndex([v]), commands, v.id);
    expect(createRoadmap).toHaveBeenCalledWith(expect.objectContaining({ title: PERSONAL_PROJECTS_ROADMAP_TITLE }));

    const named = (title: string) => node({ id: 'r', node_type: 'roadmap', parent_id: v.id, title, attributes: withImplicitDefault() });
    expect(roadmapDisplayTitle(named(PERSONAL_PROJECTS_ROADMAP_TITLE))).toBe('Personal Projects');
    expect(roadmapDisplayTitle(named(IMPLICIT_DEFAULT_ROADMAP_TITLE))).toBe('Direct projects');
  });

  it('reuses the existing implicit_default roadmap for subsequent direct projects under that vision', async () => {
    const v = node({ id: 'v1', node_type: 'vision', title: 'Health' });
    const implicitRm = node({
      id: 'rm-auto',
      node_type: 'roadmap',
      parent_id: v.id,
      title: IMPLICIT_DEFAULT_ROADMAP_TITLE,
      attributes: withImplicitDefault(),
    });
    const tree = buildTreeIndex([v, implicitRm]);
    const createRoadmap = vi.fn(async () => 'should-not-be-called');
    const createProject = vi.fn(async () => 'proj-2');
    const commands = { createRoadmap, createProject } as unknown as PrismsCommands;

    const rmId = await ensureDirectRoadmap(tree, commands, v.id);
    expect(rmId).toBe('rm-auto');
    expect(createRoadmap).not.toHaveBeenCalled();

    const api = newProjectFor(tree, commands)!;
    expect(api.roadmaps).toMatchObject([{ id: 'rm-auto', title: 'Health', kind: 'vision', vision: { id: 'v1' } }]);
    await api.create('Strength', 'rm-auto');
    expect(createRoadmap).not.toHaveBeenCalled();
    expect(createProject).toHaveBeenCalledWith({
      roadmapId: 'rm-auto',
      title: 'Strength',
      sortOrder: expect.any(String),
    });
  });

  it('collapses implicit_default roadmaps in Vision Shape so projects sit directly under their vision', () => {
    const v = node({ id: 'v1', node_type: 'vision', title: 'Health' });
    const implicitRm = node({
      id: 'rm-auto',
      node_type: 'roadmap',
      parent_id: v.id,
      title: IMPLICIT_DEFAULT_ROADMAP_TITLE,
      attributes: withImplicitDefault(),
    });
    const p = node({ id: 'p1', node_type: 'project', parent_id: implicitRm.id, title: 'Morning runs' });
    const t = node({ id: 't1', node_type: 'task', parent_id: p.id, title: 'Run 5k' });
    const shape = buildShape(buildTreeIndex([v, implicitRm, p, t]), v.id)!;

    expect(shape.children.map((c) => c.node.id)).toEqual(['p1']);
    expect(rowLabels(layoutShape(shape, 'open'))).toEqual(['Vision', 'Projects', 'Tasks']);
  });
});
