/** Current and archived roadmaps (graph/archive.ts). */
import { describe, expect, it } from 'vitest';

import {
  archivedSubtreeIds,
  currentRoadmapOf,
  isArchivedRoadmap,
  roadmapArchivedAt,
  roadmapStanding,
  ROADMAP_ARCHIVED_KEY,
  VISION_CURRENT_ROADMAP_KEY,
  withCurrentRoadmap,
  withRoadmapArchived,
} from '../../src/graph/archive';
import { buildTreeIndex } from '../../src/graph/tree';
import { idOf, makeNode } from '../helpers/fixtures';

const AT = '2026-12-12T09:00:00.000Z';
const vision = (attributes: Record<string, unknown> = {}) => makeNode({ id: idOf(1), node_type: 'vision', attributes: attributes as never });
const roadmap = (n: number, sort: string, attributes: Record<string, unknown> = {}) =>
  makeNode({ id: idOf(n), node_type: 'roadmap', parent_id: idOf(1), sort_order: sort, attributes: attributes as never });

describe('roadmap archived flag', () => {
  it('reads archived_at only off roadmaps, and only a non-empty string', () => {
    expect(roadmapArchivedAt(roadmap(2, 'a0', { archived_at: AT }))).toBe(AT);
    expect(isArchivedRoadmap(roadmap(2, 'a0', { archived_at: AT }))).toBe(true);
    expect(isArchivedRoadmap(roadmap(2, 'a0'))).toBe(false);
    expect(isArchivedRoadmap(roadmap(2, 'a0', { archived_at: '' }))).toBe(false);
    expect(isArchivedRoadmap(roadmap(2, 'a0', { archived_at: 5 }))).toBe(false);
    expect(isArchivedRoadmap(makeNode({ id: idOf(9), node_type: 'project', attributes: { archived_at: AT } as never }))).toBe(false);
    expect(isArchivedRoadmap(undefined)).toBe(false);
  });

  it('sets and clears it without touching the rest of the bag', () => {
    const on = withRoadmapArchived({ implicit_default: true }, AT);
    expect(on).toEqual({ implicit_default: true, [ROADMAP_ARCHIVED_KEY]: AT });
    expect(withRoadmapArchived(on, null)).toEqual({ implicit_default: true });
  });

  it('names a vision’s current roadmap without touching the rest of the bag', () => {
    expect(withCurrentRoadmap({ color: 'blue' }, idOf(3))).toEqual({ color: 'blue', [VISION_CURRENT_ROADMAP_KEY]: idOf(3) });
  });
});

describe('currentRoadmapOf', () => {
  it('falls back to the first roadmap in sibling order', () => {
    const t = buildTreeIndex([vision(), roadmap(3, 'a1'), roadmap(2, 'a0')]);
    expect(currentRoadmapOf(t, idOf(1))?.id).toBe(idOf(2));
  });

  it('follows the vision’s choice', () => {
    const t = buildTreeIndex([vision({ current_roadmap_id: idOf(3) }), roadmap(2, 'a0'), roadmap(3, 'a1')]);
    expect(currentRoadmapOf(t, idOf(1))?.id).toBe(idOf(3));
    expect(roadmapStanding(t, t.byId.get(idOf(3))!)).toBe('current');
    expect(roadmapStanding(t, t.byId.get(idOf(2))!)).toBe('alternate');
  });

  it('skips archived roadmaps, a stale choice included', () => {
    const t = buildTreeIndex([vision({ current_roadmap_id: idOf(2) }), roadmap(2, 'a0', { archived_at: AT }), roadmap(3, 'a1')]);
    expect(currentRoadmapOf(t, idOf(1))?.id).toBe(idOf(3));
    expect(roadmapStanding(t, t.byId.get(idOf(2))!)).toBe('archived');
  });

  it('is null when every roadmap is archived, or for something that is not a vision', () => {
    const t = buildTreeIndex([vision(), roadmap(2, 'a0', { archived_at: AT })]);
    expect(currentRoadmapOf(t, idOf(1))).toBeNull();
    expect(currentRoadmapOf(t, idOf(2))).toBeNull();
    expect(currentRoadmapOf(t, idOf(99))).toBeNull();
  });

  it('treats a roadmap with no vision as current', () => {
    const orphan = makeNode({ id: idOf(4), node_type: 'roadmap' });
    expect(roadmapStanding(buildTreeIndex([orphan]), orphan)).toBe('current');
  });
});

describe('archivedSubtreeIds', () => {
  const project = (n: number, parent: number) => makeNode({ id: idOf(n), node_type: 'project', parent_id: idOf(parent) });
  const task = (n: number, parent: number, deleted = false) =>
    makeNode({ id: idOf(n), node_type: 'task', parent_id: idOf(parent), deleted_at: deleted ? AT : null });

  it('is empty when nothing is archived', () => {
    expect(archivedSubtreeIds([vision(), roadmap(2, 'a0'), project(10, 2), task(20, 10)]).size).toBe(0);
  });

  it('holds everything under an archived roadmap, not the roadmap, not its neighbours', () => {
    const rows = [
      vision(),
      roadmap(2, 'a0', { archived_at: AT }),
      roadmap(3, 'a1'),
      project(10, 2),
      makeNode({ id: idOf(11), node_type: 'milestone', parent_id: idOf(10) }),
      task(20, 11),
      task(21, 10),
      project(12, 3),
      task(22, 12),
    ];
    expect([...archivedSubtreeIds(rows)].sort()).toEqual([idOf(10), idOf(11), idOf(20), idOf(21)].sort());
  });

  it('ignores deleted rows and a deleted archived roadmap', () => {
    const rows = [vision(), roadmap(2, 'a0', { archived_at: AT }), project(10, 2), task(20, 10, true)];
    expect([...archivedSubtreeIds(rows)]).toEqual([idOf(10)]);
    const gone = { ...roadmap(2, 'a0', { archived_at: AT }), deleted_at: AT };
    expect(archivedSubtreeIds([vision(), gone, project(10, 2)]).size).toBe(0);
  });

  it('survives a parent loop', () => {
    const a = makeNode({ id: idOf(30), node_type: 'task', parent_id: idOf(31) });
    const b = makeNode({ id: idOf(31), node_type: 'task', parent_id: idOf(30) });
    const rows = [roadmap(2, 'a0', { archived_at: AT }), { ...a, parent_id: idOf(2) }, b, { ...a }];
    expect(archivedSubtreeIds(rows).has(idOf(31))).toBe(true);
  });
});
