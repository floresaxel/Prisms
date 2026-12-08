import { describe, expect, it } from 'vitest';
import { buildTreeIndex, type Node } from '@prisms/core';
import {
  allLiveProjects,
  buildProjectGroups,
  BY_PROJECT_LAYOUT_KEY,
  filterProjectGroups,
  legendSectionsForGroups,
  projectFilterLabel,
  projectVision,
  readByProjectLayout,
  readUnassignedPinned,
  saveByProjectLayout,
  saveUnassignedPinned,
  UNASSIGNED_PINNED_KEY,
  visionOptionsForProjects,
  type ProjectGroup,
} from '../src/tasks-by-project';
import { UNIVERSAL_PIN_ATTR } from '../src/myday-lists';
import { shapeFixture } from './util/shape-fixture';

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

describe('tasks-by-project persistence', () => {
  it('defaults to vertical layout and unpinned Unassigned, and persists toggles', () => {
    const storage = memoryStorage();
    expect(readByProjectLayout(storage)).toBe('vertical');
    expect(readUnassignedPinned(storage)).toBe(false);

    saveByProjectLayout('horizontal', storage);
    saveUnassignedPinned(true, storage);
    expect(storage.getItem(BY_PROJECT_LAYOUT_KEY)).toBe('horizontal');
    expect(storage.getItem(UNASSIGNED_PINNED_KEY)).toBe('1');
    expect(readByProjectLayout(storage)).toBe('horizontal');
    expect(readUnassignedPinned(storage)).toBe(true);

    saveByProjectLayout('vertical', storage);
    saveUnassignedPinned(false, storage);
    expect(readByProjectLayout(storage)).toBe('vertical');
    expect(readUnassignedPinned(storage)).toBe(false);
  });
});

describe('tasks-by-project grouping, filtering, and legend', () => {
  const { ids } = shapeFixture();
  const v2: Node = {
    ...ids.v,
    id: 'v-health',
    title: 'Health & Vitality',
    sort_order: 'b0',
    attributes: { color: 'emerald' },
  };
  const p3: Node = {
    ...ids.p1,
    id: 'p-run',
    parent_id: v2.id,
    title: 'Half Marathon',
    sort_order: 'c0',
  };
  const pEmpty: Node = {
    ...ids.p2,
    id: 'p-empty',
    parent_id: ids.r1.id,
    title: 'Backlog Ideas',
    sort_order: 'd0',
  };
  const tPinned: Node = {
    ...ids.t3,
    attributes: { [UNIVERSAL_PIN_ATTR]: true },
  };
  const tRun: Node = {
    ...ids.t2,
    id: 't-run-1',
    parent_id: p3.id,
    title: 'Buy trail shoes',
    sort_order: 'a0',
  };

  const tree = buildTreeIndex([ids.v, v2, ids.r1, ids.p1, ids.p2, p3, pEmpty, ids.m1, ids.t2, tPinned, tRun]);
  const activeGroups: ProjectGroup[] = [
    {
      project: ids.p1,
      tasks: [
        { task: ids.t2, status: 'available', blockedBy: [] },
        { task: tPinned, status: 'available', blockedBy: [] },
      ],
    },
    {
      project: p3,
      tasks: [{ task: tRun, status: 'available', blockedBy: [] }],
    },
  ];

  it('finds live projects and resolves their ancestor vision', () => {
    const projects = allLiveProjects(tree);
    expect(projects.map((p) => p.id)).toEqual([ids.p1.id, ids.p2.id, p3.id, pEmpty.id]);
    expect(projectVision(tree, ids.p1.id)?.id).toBe(ids.v.id);
    expect(projectVision(tree, p3.id)?.id).toBe(v2.id);
  });

  it('puts universally pinned tasks first inside each project group', () => {
    const built = buildProjectGroups(tree, activeGroups, { includeEmpty: false, filter: { kind: 'all' } });
    expect(built.map((g) => g.project.id)).toEqual([ids.p1.id, p3.id]);
    expect(built[0]!.tasks.map((t) => t.task.id)).toEqual([tPinned.id, ids.t2.id]);
  });

  it('includes empty live projects in horizontal mode so every project is a drop target', () => {
    const built = buildProjectGroups(tree, activeGroups, { includeEmpty: true, filter: { kind: 'all' } });
    expect(built.map((g) => g.project.id)).toEqual([ids.p1.id, ids.p2.id, p3.id, pEmpty.id]);
    expect(built.find((g) => g.project.id === pEmpty.id)?.tasks).toEqual([]);
  });

  it('filters by Vision and by specific projects (including selected empty projects in vertical mode)', () => {
    const byVision = buildProjectGroups(tree, activeGroups, {
      includeEmpty: true,
      filter: { kind: 'vision', visionId: v2.id },
    });
    expect(byVision.map((g) => g.project.id)).toEqual([p3.id]);

    const byProjects = buildProjectGroups(tree, activeGroups, {
      includeEmpty: false,
      filter: { kind: 'projects', projectIds: [pEmpty.id, p3.id] },
    });
    expect(byProjects.map((g) => g.project.id)).toEqual([p3.id, pEmpty.id]);

    expect(filterProjectGroups(activeGroups, tree, { kind: 'projects', projectIds: [] })).toHaveLength(2);
  });

  it('computes vision options, grouped legend sections, and filter labels', () => {
    const live = allLiveProjects(tree);
    const visions = visionOptionsForProjects(tree, live);
    expect(visions.map((v) => ({ id: v.id, count: v.projectCount }))).toEqual([
      { id: ids.v.id, count: 3 },
      { id: v2.id, count: 1 },
    ]);

    const twoVisionLegend = legendSectionsForGroups(tree, activeGroups);
    expect(twoVisionLegend).toHaveLength(2);
    expect(twoVisionLegend[0]!.visionTitle).toBe(ids.v.title);
    expect(twoVisionLegend[1]!.visionTitle).toBe(v2.title);

    const singleVisionLegend = legendSectionsForGroups(tree, [activeGroups[0]!]);
    expect(singleVisionLegend).toHaveLength(1);
    expect(singleVisionLegend[0]!.visionTitle).toBeNull();

    expect(projectFilterLabel({ kind: 'all' }, tree, live)).toBe('All projects');
    expect(projectFilterLabel({ kind: 'vision', visionId: v2.id }, tree, live)).toBe('Vision: Health & Vitality');
    expect(projectFilterLabel({ kind: 'projects', projectIds: [p3.id] }, tree, live)).toBe('Half Marathon');
    expect(projectFilterLabel({ kind: 'projects', projectIds: [ids.p1.id, p3.id] }, tree, live)).toBe('2 projects');
  });
});
