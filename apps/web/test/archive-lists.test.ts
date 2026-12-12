/** Tasks › Archived grouping (archive-lists.ts). */
import { buildTreeIndex, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { archivedTaskGroups } from '../src/archive-lists';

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
    completed_at: null,
    deleted_at: null,
    created_at: T,
    updated_at: T,
    ...extra,
  }) as unknown as Node;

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
