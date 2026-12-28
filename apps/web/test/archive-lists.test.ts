/** Tasks › Archived grouping (archive-lists.ts). */
import { buildTreeIndex, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { archivedTaskGroups, asideGroups } from '../src/archive-lists';
import { buildProjectsPortfolio, filterProjects, standingText } from '../src/projects-model';

const T = '2026-01-01T00:00:00.000Z';
const n = (id: string, node_type: Node['node_type'], parent_id: string | null, extra: Partial<Node> = {}): Node =>
  ({
    id,
    user_id: 'u1',
    node_type,
    parent_id,
    title: id,
    description: '',
    sort_order: 'a0',
    attributes: {},
    estimate_minutes: null,
    completed_at: null,
    deleted_at: null,
    created_at: T,
    updated_at: T,
    ...extra,
  }) as unknown as Node;

describe('a project set aside', () => {
  const aside = (until?: string) => ({ attributes: { aside_at: T, ...(until ? { aside_until: until } : {}) } as never });
  const rows = [
    n('v', 'vision', null),
    n('r', 'roadmap', 'v'),
    n('later', 'project', 'r', aside('2027-03-01')),
    n('t1', 'task', 'later', { completed_at: T, estimate_minutes: 60 }),
    n('t2', 'task', 'later', { estimate_minutes: 60, sort_order: 'a1' }),
    n('soon', 'project', 'r', aside('2027-01-10')),
    n('t3', 'task', 'soon'),
    n('open', 'project', 'r', aside()),
    n('t4', 'task', 'open'),
    n('empty', 'project', 'r', aside()),
    n('next', 'project', 'r'),
    n('t5', 'task', 'next'),
  ];

  it('is listed with the tasks that left with it, the one back soonest first', () => {
    const groups = asideGroups(buildTreeIndex(rows));
    expect(groups.map((g) => [g.project.id, g.until, g.tasks.map((t) => t.id)])).toEqual([
      ['soon', '2027-01-10', ['t3']],
      ['later', '2027-03-01', ['t2', 't1']],
      ['open', null, ['t4']],
    ]);
  });

  it('keeps its progress and says until when, and still holds up what waits on it', () => {
    const full = buildTreeIndex(rows);
    // what the lists read: the project, without anything under it
    const live = buildTreeIndex(rows.filter((x) => !['t1', 't2', 't3', 't4'].includes(x.id)));
    const edge = { id: 'e', predecessor_id: 'later', successor_id: 'next', edge_type: 'FS', lag_minutes: 0, deleted_at: null } as never;
    const portfolio = buildProjectsPortfolio({ tree: live, full, edges: [edge], todayDate: '2026-12-28' });
    const later = portfolio.byId.get('later')!;
    expect([later.standing, standingText(later), later.doneTasks, later.tasks, later.pct]).toEqual(['aside', 'Set aside until 1 Mar', 1, 2, 50]);
    expect(portfolio.byId.get('next')).toMatchObject({ standing: 'blocked', blockedBy: ['later'] });
    expect(portfolio.totals).toMatchObject({ aside: 4, openMinutes: 0 });
    expect(filterProjects(portfolio.projects, { standing: 'open' }).map((p) => p.id)).toEqual(['next']);
  });
});

describe('archivedTaskGroups', () => {
  it('groups the tasks of each archived roadmap, newest archive first, open tasks before done ones', () => {
    const tree = buildTreeIndex([
      n('v', 'vision', null),
      n('old', 'roadmap', 'v', { attributes: { archived_at: '2026-12-01T00:00:00.000Z' } as never, sort_order: 'a1' }),
      n('new', 'roadmap', 'v', { attributes: { archived_at: '2026-12-10T00:00:00.000Z' } as never, sort_order: 'a2' }),
      n('live', 'roadmap', 'v'),
      n('p1', 'project', 'new'),
      n('m1', 'milestone', 'p1'),
      n('t1', 'task', 'p1', { completed_at: T, sort_order: 'a0' }),
      n('t2', 'task', 'm1', { sort_order: 'a1' }),
      n('p2', 'project', 'old'),
      n('p3', 'project', 'live'),
      n('t3', 'task', 'p3'),
    ]);
    const groups = archivedTaskGroups(tree);
    expect(groups.map((g) => g.roadmap.id)).toEqual(['new', 'old']);
    const [first, second] = groups;
    expect(first!.vision?.id).toBe('v');
    expect(first!.projects).toBe(1);
    expect(first!.tasks.map((t) => [t.task.id, t.project?.id])).toEqual([
      ['t2', 'p1'],
      ['t1', 'p1'],
    ]);
    expect(second!.tasks).toEqual([]);
    expect(second!.projects).toBe(1);
  });

  it('is empty when nothing is archived', () => {
    expect(archivedTaskGroups(buildTreeIndex([n('v', 'vision', null), n('r', 'roadmap', 'v')]))).toEqual([]);
  });
});
