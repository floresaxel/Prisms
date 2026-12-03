/**
 * Tasks › All tasks: what the list holds, its order, and the pin (apps/web/src/all-tasks.ts).
 */
import { buildTreeIndex, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { ALL_TASKS_PIN_ATTR, allTasks, isPinnedOnAllTasks, withAllTasksPin } from '../src/all-tasks';
import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();

describe('allTasks', () => {
  it('holds every task — open and done, at any depth — and nothing else', () => {
    const { pinned, rest } = allTasks(tree);
    expect(pinned).toEqual([]);
    const got = rest.map((r) => r.task.id).sort();
    const want = [ids.t1, ids.t2, ids.t3, ids.t4, ids.t5, ids.t6, ids.t7, ids.t8, ids.t9, ids.t10].map((n) => n.id).sort();
    expect(got).toEqual(want);
  });

  it('reads newest first, carries the project above, and puts pinned tasks on top', () => {
    const at = (n: Node, created_at: string, extra: Partial<Node> = {}): Node => ({ ...n, created_at, ...extra });
    const capture: Node = { ...ids.t2, id: '00000000-0000-4000-8000-000000000999', parent_id: null, node_type: 'activity', title: 'Loose idea', created_at: '2026-03-09T00:00:00Z' };
    const rows: Node[] = [
      ids.v, ids.r1, ids.p1, ids.p2, ids.m1,
      at(ids.t2, '2026-03-01T00:00:00Z'),
      at(ids.t3, '2026-03-05T00:00:00Z'),
      at(ids.t6, '2026-03-03T00:00:00Z', { attributes: { [ALL_TASKS_PIN_ATTR]: true } }),
      at(ids.t7, '2026-03-07T00:00:00Z', { attributes: { [ALL_TASKS_PIN_ATTR]: true } }),
      capture,
    ];
    const { pinned, rest } = allTasks(buildTreeIndex(rows));
    expect(pinned.map((r) => r.task.title)).toEqual(['Fix POV slips', 'Rewrite opening']);
    expect(rest.map((r) => r.task.title)).toEqual(['Loose idea', 'Write ch. 12', 'Write ch. 11']);
    expect(pinned[1]!.projectTitle).toBe('Revise act one'); // through the milestone
    expect(rest[0]!.projectId).toBeNull(); // an Unassigned capture
  });
});

describe('withAllTasksPin', () => {
  it('pins and unpins without touching the rest of the bag', () => {
    const task = { ...ids.t2, attributes: { location: 'Desk', myday_pins: ['available'] } } as Node;
    const pinned = { ...task, attributes: withAllTasksPin(task, true) } as Node;
    expect(isPinnedOnAllTasks(pinned)).toBe(true);
    expect(pinned.attributes).toEqual({ location: 'Desk', myday_pins: ['available'], [ALL_TASKS_PIN_ATTR]: true });
    expect(withAllTasksPin(pinned, false)).toEqual(task.attributes);
  });
});
