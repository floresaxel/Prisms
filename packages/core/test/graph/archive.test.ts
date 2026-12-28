/** Current and archived roadmaps (graph/archive.ts). */
import { describe, expect, it } from 'vitest';

import {
  archivedSubtreeIds,
  currentRoadmapOf,
  defaultRoadmapExpiry,
  defaultRoadmapTerm,
  expiredRoadmapIds,
  isAsideProject,
  projectAsideUntil,
  returningProjectIds,
  withProjectAside,
  isArchivedRoadmap,
  isExpiredRoadmap,
  isTemporaryRoadmap,
  roadmapArchivedAt,
  roadmapDaysLeft,
  roadmapExpiresOn,
  roadmapStanding,
  ROADMAP_ARCHIVED_KEY,
  ROADMAP_EXPIRES_KEY,
  TEMPORARY_ROADMAP_DAYS,
  VISION_CURRENT_ROADMAP_KEY,
  withCurrentRoadmap,
  withRoadmapArchived,
  withRoadmapExpiry,
  withRoadmapRestored,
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

describe('temporary roadmaps', () => {
  const TODAY = '2026-12-13';

  it('reads expires_on only off roadmaps, and only a civil date', () => {
    expect(roadmapExpiresOn(roadmap(2, 'a0', { expires_on: '2026-12-20' }))).toBe('2026-12-20');
    expect(isTemporaryRoadmap(roadmap(2, 'a0', { expires_on: '2026-12-20' }))).toBe(true);
    expect(isTemporaryRoadmap(roadmap(2, 'a0'))).toBe(false);
    expect(isTemporaryRoadmap(roadmap(2, 'a0', { expires_on: '' }))).toBe(false);
    expect(isTemporaryRoadmap(roadmap(2, 'a0', { expires_on: '2026-12-20T00:00:00Z' }))).toBe(false);
    expect(isTemporaryRoadmap(roadmap(2, 'a0', { expires_on: 7 }))).toBe(false);
    expect(isTemporaryRoadmap(makeNode({ id: idOf(9), node_type: 'project', attributes: { expires_on: '2026-12-20' } as never }))).toBe(false);
  });

  it('lasts a week by default', () => {
    expect(TEMPORARY_ROADMAP_DAYS).toBe(7);
    expect(defaultRoadmapExpiry(TODAY)).toBe('2026-12-20');
    expect(defaultRoadmapExpiry('2026-12-28')).toBe('2027-01-04');
  });

  it('is what a new roadmap is by default under the Personal vision, and nowhere else', () => {
    expect(defaultRoadmapTerm(vision({ personal: true }), TODAY)).toBe('2026-12-20');
    expect(defaultRoadmapTerm(vision(), TODAY)).toBeNull();
    expect(defaultRoadmapTerm(undefined, TODAY)).toBeNull();
  });

  it('is live through its last day, and expired the day after', () => {
    const r = roadmap(2, 'a0', { expires_on: '2026-12-20' });
    expect(roadmapDaysLeft(r, TODAY)).toBe(7);
    expect(roadmapDaysLeft(r, '2026-12-20')).toBe(0);
    expect(isExpiredRoadmap(r, '2026-12-20')).toBe(false);
    expect(isExpiredRoadmap(r, '2026-12-21')).toBe(true);
    expect(roadmapDaysLeft(r, '2026-12-22')).toBe(-2);
    expect(roadmapDaysLeft(roadmap(3, 'a1'), TODAY)).toBeNull();
    expect(isExpiredRoadmap(roadmap(3, 'a1'), '2099-01-01')).toBe(false);
  });

  it('sets and clears the date without touching the rest of the bag', () => {
    const on = withRoadmapExpiry({ outcomes: [] }, '2026-12-20');
    expect(on).toEqual({ outcomes: [], [ROADMAP_EXPIRES_KEY]: '2026-12-20' });
    expect(withRoadmapExpiry(on, null)).toEqual({ outcomes: [] });
  });

  it('comes back from the archive for a fresh week once its time ran out, and keeps a date still ahead', () => {
    const ranOut = { expires_on: '2026-12-10', archived_at: AT, color: 'x' };
    expect(withRoadmapRestored(ranOut, TODAY)).toEqual({ expires_on: '2026-12-20', color: 'x' });
    const archivedEarly = { expires_on: '2026-12-15', archived_at: AT };
    expect(withRoadmapRestored(archivedEarly, TODAY)).toEqual({ expires_on: '2026-12-15' });
    const lastDay = { expires_on: TODAY, archived_at: AT };
    expect(withRoadmapRestored(lastDay, TODAY)).toEqual({ expires_on: TODAY });
    expect(withRoadmapRestored({ archived_at: AT }, TODAY)).toEqual({});
  });

  it('sweeps only live, unarchived temporary roadmaps whose last day is over', () => {
    const rows = [
      vision(),
      roadmap(2, 'a0', { expires_on: '2026-12-12' }), // ran out yesterday
      roadmap(3, 'a1', { expires_on: TODAY }), // its last day
      roadmap(4, 'a2', { expires_on: '2026-12-01', archived_at: AT }), // already archived
      { ...roadmap(5, 'a3', { expires_on: '2026-12-01' }), deleted_at: AT }, // deleted
      roadmap(6, 'a4'), // permanent
    ];
    expect(expiredRoadmapIds(rows, TODAY)).toEqual([idOf(2)]);
    expect(expiredRoadmapIds(rows, '2026-12-14')).toEqual([idOf(2), idOf(3)]);
  });
});

describe('a project set aside', () => {
  it('hides what is under it, but not the project, until it is back', () => {
    const aside = withProjectAside({ size: 'S' }, AT, '2026-12-20');
    const project = makeNode({ id: idOf(10), node_type: 'project', parent_id: idOf(2), attributes: aside as never });
    const under = makeNode({ id: idOf(20), node_type: 'task', parent_id: idOf(10) });
    expect([isAsideProject(project), projectAsideUntil(project)]).toEqual([true, '2026-12-20']);
    expect([...archivedSubtreeIds([vision(), roadmap(2, 'a0'), project, under])]).toEqual([idOf(20)]);
    expect(withProjectAside(aside, null)).toEqual({ size: 'S' });
    expect(projectAsideUntil({ ...project, attributes: withProjectAside({}, AT) })).toBeNull(); // until brought back
    expect(isAsideProject(roadmap(3, 'a0', { aside_at: AT }))).toBe(false);
  });

  it('is brought back on its day, never one without a day', () => {
    const TODAY = '2026-12-13';
    const p = (n: number, until: string | null) => makeNode({ id: idOf(n), node_type: 'project', attributes: withProjectAside({}, AT, until) as never });
    const rows = [p(10, '2026-12-12'), p(11, TODAY), p(12, '2026-12-14'), p(13, null), { ...p(14, '2026-12-01'), deleted_at: AT }];
    expect(returningProjectIds(rows, TODAY)).toEqual([idOf(10), idOf(11)]);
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
