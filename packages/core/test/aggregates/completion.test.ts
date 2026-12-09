/**
 * Project completion % (§7.2). An obsolete task is descoped — it leaves
 * the denominator entirely (§7.2), so it neither counts as done nor drags the
 * project toward looking incomplete.
 */
import { describe, expect, it } from 'vitest';

import {
  canonicalCompletion,
  readRoadmapAlternateOfId,
  taskDoneFraction,
  readRoadmapOrGroupId,
  visionCompletion,
} from '../../src/aggregates/completion';
import { buildTreeIndex } from '../../src/graph/tree';
import { idOf, makeNode } from '../helpers/fixtures';

const DONE_AT = '2026-06-13T00:00:00.000Z';
const PROJECT = idOf(1);

function tree(tasks: ReturnType<typeof makeNode>[]) {
  return buildTreeIndex([makeNode({ id: PROJECT, node_type: 'project' }), ...tasks]);
}
const task = (n: number, over: Partial<ReturnType<typeof makeNode>> = {}) =>
  makeNode({ id: idOf(n), node_type: 'task', parent_id: PROJECT, estimate_minutes: 60, ...over });

describe('project completion % with obsolete disposition', () => {
  it('excludes obsolete tasks from the denominator', () => {
    const c = canonicalCompletion(
      PROJECT,
      tree([
        task(2, { completed_at: DONE_AT, completion_disposition: 'completed' }),
        task(3, { completed_at: DONE_AT, completion_disposition: 'obsolete' }),
        task(4), // pending
      ]),
    );
    // obsolete (id 3) is descoped: 1 done of 2 in-scope tasks = 50%
    expect(c.totalWeight).toBe(2);
    expect(c.completedWeight).toBe(1);
    expect(c.percent).toBe(50);
  });

  it('an all-obsolete project reads 0/0 → 0%', () => {
    const c = canonicalCompletion(
      PROJECT,
      tree([
        task(2, { completed_at: DONE_AT, completion_disposition: 'obsolete' }),
        task(3, { completed_at: DONE_AT, completion_disposition: 'obsolete' }),
      ]),
    );
    expect(c.totalWeight).toBe(0);
    expect(c.percent).toBe(0);
  });

  it('a plain completed task (no disposition / legacy null) still counts', () => {
    const c = canonicalCompletion(PROJECT, tree([task(2, { completed_at: DONE_AT })]));
    expect(c.completedWeight).toBe(1);
    expect(c.percent).toBe(100);
  });
});

describe('vision completion with OR roadmaps', () => {
  const VISION = idOf(100);
  const R1 = idOf(101);
  const R2 = idOf(102);
  const R3 = idOf(103);
  const P1 = idOf(111);
  const P2 = idOf(112);
  const P3 = idOf(113);

  const vNode = (nodes: ReturnType<typeof makeNode>[]) =>
    buildTreeIndex([makeNode({ id: VISION, node_type: 'vision' }), ...nodes]);

  it('takes the furthest OR roadmap instead of diluting across alternatives', () => {
    const t = vNode([
      makeNode({ id: R1, node_type: 'roadmap', parent_id: VISION, sort_order: 'a0', attributes: { or_group_id: 'g1' } }),
      makeNode({ id: P1, node_type: 'project', parent_id: R1 }),
      makeNode({ id: idOf(201), node_type: 'task', parent_id: P1, estimate_minutes: 60, completed_at: DONE_AT }),
      makeNode({ id: idOf(202), node_type: 'task', parent_id: P1, estimate_minutes: 60 }),

      makeNode({
        id: R2,
        node_type: 'roadmap',
        parent_id: VISION,
        sort_order: 'a1',
        attributes: { or_group_id: 'g1', alternate_of_id: R1 },
      }),
      makeNode({ id: P2, node_type: 'project', parent_id: R2 }),
      makeNode({ id: idOf(203), node_type: 'task', parent_id: P2, estimate_minutes: 180 }),
    ]);

    const vc = visionCompletion(VISION, t);
    expect(vc.completion).toEqual({ completedWeight: 1, totalWeight: 2, percent: 50 });
    expect(canonicalCompletion(VISION, t)).toEqual(vc.completion);
    expect(vc.leadingRoadmapIds).toEqual(new Set([R1]));
    expect(vc.orRoadmapIds).toEqual(new Set([R1, R2]));
    expect(vc.orGroups).toHaveLength(1);
    expect(vc.orGroups[0]!.leadingId).toBe(R1);
  });

  it('switches the leading OR path as soon as an alternate progresses further', () => {
    const t = vNode([
      makeNode({ id: R1, node_type: 'roadmap', parent_id: VISION, sort_order: 'a0', attributes: { or_group_id: 'g1' } }),
      makeNode({ id: P1, node_type: 'project', parent_id: R1 }),
      makeNode({ id: idOf(201), node_type: 'task', parent_id: P1, estimate_minutes: 60, completed_at: DONE_AT }),
      makeNode({ id: idOf(202), node_type: 'task', parent_id: P1, estimate_minutes: 60 }), // 50%

      makeNode({ id: R2, node_type: 'roadmap', parent_id: VISION, sort_order: 'a1', attributes: { or_group_id: 'g1' } }),
      makeNode({ id: P2, node_type: 'project', parent_id: R2 }),
      makeNode({ id: idOf(203), node_type: 'task', parent_id: P2, estimate_minutes: 90, completed_at: DONE_AT }),
      makeNode({ id: idOf(205), node_type: 'task', parent_id: P2, estimate_minutes: 30, completed_at: DONE_AT }),
      makeNode({ id: idOf(206), node_type: 'task', parent_id: P2, estimate_minutes: 30, completed_at: DONE_AT }),
      makeNode({ id: idOf(204), node_type: 'task', parent_id: P2, estimate_minutes: 30 }), // 3 of 4 = 75%
    ]);

    const vc = visionCompletion(VISION, t);
    expect(vc.completion.percent).toBe(75);
    expect(vc.leadingRoadmapIds).toEqual(new Set([R2]));
  });

  it('combines standalone roadmaps normally with the leading path of each OR group', () => {
    const t = vNode([
      makeNode({ id: R1, node_type: 'roadmap', parent_id: VISION, sort_order: 'a0', attributes: { or_group_id: 'g1' } }),
      makeNode({ id: P1, node_type: 'project', parent_id: R1 }),
      makeNode({ id: idOf(201), node_type: 'task', parent_id: P1, estimate_minutes: 60, completed_at: DONE_AT }), // 100%

      makeNode({ id: R2, node_type: 'roadmap', parent_id: VISION, sort_order: 'a1', attributes: { or_group_id: 'g1' } }),
      makeNode({ id: P2, node_type: 'project', parent_id: R2 }),
      makeNode({ id: idOf(202), node_type: 'task', parent_id: P2, estimate_minutes: 120 }), // 0%

      makeNode({ id: R3, node_type: 'roadmap', parent_id: VISION, sort_order: 'a2' }), // standalone
      makeNode({ id: P3, node_type: 'project', parent_id: R3 }),
      makeNode({ id: idOf(203), node_type: 'task', parent_id: P3, estimate_minutes: 60 }), // 0%
    ]);

    const vc = visionCompletion(VISION, t);
    // R1 (1/1) + R3 (0/1) = 1/2 = 50%
    expect(vc.completion).toEqual({ completedWeight: 1, totalWeight: 2, percent: 50 });
  });

  it('prefers a populated OR roadmap over an empty one at 0% so standalone completion cannot read 100%', () => {
    const t = vNode([
      makeNode({ id: R1, node_type: 'roadmap', parent_id: VISION, sort_order: 'a0', attributes: { or_group_id: 'g1' } }), // empty
      makeNode({ id: R2, node_type: 'roadmap', parent_id: VISION, sort_order: 'a1', attributes: { or_group_id: 'g1' } }),
      makeNode({ id: P2, node_type: 'project', parent_id: R2 }),
      makeNode({ id: idOf(202), node_type: 'task', parent_id: P2, estimate_minutes: 60 }), // 0% populated
      makeNode({ id: R3, node_type: 'roadmap', parent_id: VISION, sort_order: 'a2' }),
      makeNode({ id: P3, node_type: 'project', parent_id: R3 }),
      makeNode({ id: idOf(203), node_type: 'task', parent_id: P3, estimate_minutes: 60, completed_at: DONE_AT }), // 100%
    ]);

    const vc = visionCompletion(VISION, t);
    expect(vc.leadingRoadmapIds).toEqual(new Set([R2]));
    expect(vc.completion.percent).toBe(50);
  });

  it('collapses a single-roadmap OR group to standalone behavior and reads attributes safely', () => {
    const solo = makeNode({
      id: R1,
      node_type: 'roadmap',
      parent_id: VISION,
      attributes: { or_group_id: 'g1', alternate_of_id: R2 },
    });
    expect(readRoadmapOrGroupId(solo)).toBe('g1');
    expect(readRoadmapAlternateOfId(solo)).toBe(R2);
    expect(readRoadmapOrGroupId(makeNode({ id: R3, node_type: 'roadmap', attributes: { or_group_id: '  ' } }))).toBeNull();

    const t = vNode([
      solo,
      makeNode({ id: P1, node_type: 'project', parent_id: R1 }),
      makeNode({ id: idOf(201), node_type: 'task', parent_id: P1, estimate_minutes: 60, completed_at: DONE_AT }),
    ]);
    const vc = visionCompletion(VISION, t);
    expect(vc.orGroups).toEqual([]);
    expect(vc.orRoadmapIds.size).toBe(0);
    expect(vc.completion.percent).toBe(100);
  });
});

describe('every task counts 1, split by its checklist steps', () => {
  const steps = (done: number, total: number) => Array.from({ length: total }, (_, i) => ({ done: i < done }));

  it('ignores estimates: one done task of two is 50% whatever their sizes', () => {
    const c = canonicalCompletion(
      PROJECT,
      tree([task(2, { estimate_minutes: 600, completed_at: DONE_AT }), task(3, { estimate_minutes: 5 })]),
    );
    expect(c).toEqual({ completedWeight: 1, totalWeight: 2, percent: 50 });
  });

  it('a task with 2 of 9 steps ticked is 2 / (9 + 1) = 0.2 done', () => {
    expect(taskDoneFraction(task(2), steps(2, 9))).toBeCloseTo(0.2, 12);
  });

  it('all steps ticked but the task not checked off leaves the check mark open', () => {
    expect(taskDoneFraction(task(2), steps(3, 3))).toBeCloseTo(0.75, 12);
  });

  it('a checked-off task is whole, ticked steps or not; no steps means 0 or 1', () => {
    expect(taskDoneFraction(task(2, { completed_at: DONE_AT }), steps(0, 4))).toBe(1);
    expect(taskDoneFraction(task(2))).toBe(0);
    expect(taskDoneFraction(task(2), [])).toBe(0);
  });

  it("a project adds its tasks' fractions over the task count", () => {
    const t = tree([task(2, { completed_at: DONE_AT }), task(3), task(4)]);
    const byTask = new Map([[idOf(3), steps(2, 9)]]);
    // (1 + 0.2 + 0) / 3
    const c = canonicalCompletion(PROJECT, t, byTask);
    expect(c.totalWeight).toBe(3);
    expect(c.completedWeight).toBeCloseTo(1.2, 12);
    expect(c.percent).toBeCloseTo(40, 10);
    // without the steps the same project reads 1 / 3
    expect(canonicalCompletion(PROJECT, t).percent).toBeCloseTo(100 / 3, 10);
  });

  it('an obsolete task stays descoped even with steps ticked', () => {
    const t = tree([task(2, { completed_at: DONE_AT, completion_disposition: 'obsolete' }), task(3)]);
    const c = canonicalCompletion(PROJECT, t, new Map([[idOf(2), steps(5, 5)]]));
    expect(c).toEqual({ completedWeight: 0, totalWeight: 1, percent: 0 });
  });

  it('a vision counts steps too', () => {
    const VISION = idOf(100);
    const t = buildTreeIndex([
      makeNode({ id: VISION, node_type: 'vision' }),
      makeNode({ id: idOf(101), node_type: 'roadmap', parent_id: VISION }),
      makeNode({ id: PROJECT, node_type: 'project', parent_id: idOf(101) }),
      task(2),
    ]);
    expect(canonicalCompletion(VISION, t, new Map([[idOf(2), steps(1, 1)]])).percent).toBeCloseTo(50, 10);
  });
});