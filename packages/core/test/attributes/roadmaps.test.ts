/**
 * Two things worked out over whole roadmaps, by the apps and the MCP tools alike:
 * copying one as an alternate, and when a vision counts as achieved.
 */
import { describe, expect, it } from 'vitest';

import { withExtras, withOutcomes, type FlowOutcome } from '../../src/attributes/outcomes';
import { nextAlternateTitle, planRoadmapClone } from '../../src/attributes/roadmap-clone';
import type { Node } from '../../src/domain/entities';
import { withProjectArchived } from '../../src/graph/archive';
import { buildTreeIndex } from '../../src/graph/tree';
import { isVisionAchieved, outcomeMet, visionsWaitedOn, wouldLoop } from '../../src/status/vision-achieved';
import { idOf, makeEdge, makeNode } from '../helpers/fixtures';

/** The helpers answer with a plain bag; a row wants one of JSON. */
const bag = (a: Record<string, unknown>) => a as Node['attributes'];
const DONE = { completed_at: '2026-06-01T00:00:00.000Z', completion_disposition: 'completed' as const };
const outcome = (id: string, visionId?: string): FlowOutcome => ({ id, name: id, statement: '', measure: '', ...(visionId ? { visionId } : {}) });

describe('the name of an alternate', () => {
  it('is the first (OR) nobody has, whatever the source is called', () => {
    expect(nextAlternateTitle('Energy', [])).toBe('Energy (OR)');
    expect(nextAlternateTitle('Energy (OR)', [{ title: 'Energy' }, { title: 'energy (or)' }])).toBe('Energy (OR 2)');
    expect(nextAlternateTitle('Energy (OR 2)', [{ title: 'Energy (OR)' }, { title: 'Energy (OR 2)' }])).toBe('Energy (OR 3)');
    const all = [{ title: 'E (OR)' }, ...Array.from({ length: 98 }, (_, i) => ({ title: `E (OR ${i + 2})` }))];
    expect(nextAlternateTitle('E', all)).toBe('E (OR 100)');
  });
});

describe('copying a roadmap', () => {
  const [vision, roadmap, project, group, task, dropped, other, elsewhere] = Array.from({ length: 8 }, (_, i) => idOf(i + 1)) as [string, string, string, string, string, string, string, string];
  const rows = (attributes: Record<string, unknown> = {}) => [
    makeNode({ id: vision, node_type: 'vision' }),
    makeNode({ id: roadmap, node_type: 'roadmap', parent_id: vision, title: 'Energy', description: 'Why', attributes: bag({ ...withOutcomes({}, [outcome('o1')]), ...attributes }) }),
    makeNode({ id: project, node_type: 'project', parent_id: roadmap, title: 'Solar', estimate_minutes: 600, due_date: '2026-09-01', attributes: bag(withExtras({}, { outcomeId: 'o1' })) }),
    makeNode({ id: group, node_type: 'milestone', parent_id: project, title: 'Panels' }),
    makeNode({ id: task, node_type: 'task', parent_id: group, title: 'Order', ...DONE }),
    makeNode({ id: dropped, node_type: 'task', parent_id: project, title: 'Dropped', completed_at: DONE.completed_at, completion_disposition: 'obsolete' }),
    makeNode({ id: other, node_type: 'project', parent_id: roadmap, title: 'Battery', attributes: { outcome_id: 'gone' } }),
    makeNode({ id: elsewhere, node_type: 'project', title: 'Elsewhere' }),
  ];
  const plan = (nodes: Node[], edges = [makeEdge({ id: idOf(20), predecessor_id: project, successor_id: other }), makeEdge({ id: idOf(21), predecessor_id: project, successor_id: elsewhere })], id = roadmap) => {
    let n = 0;
    return planRoadmapClone(buildTreeIndex(nodes), edges, id, { title: 'Energy (OR)', sortOrder: 'b0', mintId: () => `new-${++n}` });
  };

  it('copies what is under it, tasks open again, and leaves out what was dropped', () => {
    const p = plan(rows())!;
    expect(p.counts).toEqual({ projects: 2, milestones: 1, tasks: 1, edges: 1, outcomes: 1 });
    expect(p.nodes[0]).toMatchObject({ id: p.newRoadmapId, parentId: vision, nodeType: 'roadmap', title: 'Energy (OR)', description: 'Why', sortOrder: 'b0' });
    expect(p.nodes.map((x) => x.title)).not.toContain('Dropped');
    const copyOf = (id: string) => p.nodes.find((x) => x.sourceId === id)!;
    expect(copyOf(project)).toMatchObject({ parentId: p.newRoadmapId, estimateMinutes: 600, dueDate: '2026-09-01' });
    expect(copyOf(task).parentId).toBe(copyOf(group).id);
    expect(copyOf(task)).not.toHaveProperty('completedAt');
  });

  it('points at the copies: outcomes and links inside it, and nothing outside', () => {
    const p = plan(rows())!;
    const copied = (p.nodes[0]!.attributes['outcomes'] as { id: string }[])[0]!.id;
    expect(copied).not.toBe('o1');
    expect(p.nodes.find((x) => x.sourceId === project)!.attributes['outcome_id']).toBe(copied);
    expect(p.nodes.find((x) => x.sourceId === other)!.attributes['outcome_id']).toBe('gone');
    expect(p.edges).toEqual([expect.objectContaining({ predecessorId: p.nodeIdMap.get(project), successorId: p.nodeIdMap.get(other), edgeType: 'FS' })]);
  });

  it('puts both in one group, the one the source is in already if it has one', () => {
    const fresh = plan(rows())!;
    expect(fresh.needsSourceGroupUpdate).toBe(true);
    expect(fresh.sourceUpdatedAttributes['or_group_id']).toBe(fresh.orGroupId);
    expect(fresh.nodes[0]!.attributes).toMatchObject({ or_group_id: fresh.orGroupId, alternate_of_id: roadmap });
    const again = plan(rows({ or_group_id: 'g1' }))!;
    expect([again.orGroupId, again.needsSourceGroupUpdate]).toEqual(['g1', false]);
  });

  it('copies roadmaps only', () => {
    expect(plan(rows(), [], project)).toBeNull();
    expect(plan(rows(), [], idOf(99))).toBeNull();
  });
});

describe('a vision is achieved', () => {
  let n = 100;
  /** A vision with one roadmap: its outcomes, and a project per entry (done or not) delivering one. */
  const vision = (id: string, outcomes: FlowOutcome[], projects: [string, boolean, Record<string, unknown>?][] = []): Node[] => {
    const roadmap = idOf(n++);
    return [
      makeNode({ id, node_type: 'vision' }),
      makeNode({ id: roadmap, node_type: 'roadmap', parent_id: id, attributes: bag(withOutcomes({}, outcomes)) }),
      ...projects.flatMap(([outcomeId, done, more = {}]) => {
        const project = idOf(n++);
        return [makeNode({ id: project, node_type: 'project', parent_id: roadmap, attributes: bag({ ...withExtras({}, { outcomeId }), ...more }) }), makeNode({ id: idOf(n++), node_type: 'task', parent_id: project, ...(done ? DONE : {}) })];
      }),
    ];
  };
  const [A, B, C] = [idOf(1), idOf(2), idOf(3)];
  const achieved = (id: string, ...rows: Node[][]) => isVisionAchieved(buildTreeIndex(rows.flat()), id);

  it('once every outcome is delivered, and by everything that delivers it', () => {
    expect(achieved(A, vision(A, [outcome('x'), outcome('y')], [['x', true], ['y', true]]))).toBe(true);
    expect(achieved(A, vision(A, [outcome('x'), outcome('y')], [['x', true]]))).toBe(false);
    expect(achieved(A, vision(A, [outcome('x')], [['x', true], ['x', false]]))).toBe(false);
  });

  it('never with no outcomes, no roadmap, or no such vision', () => {
    expect(achieved(A, vision(A, []))).toBe(false);
    expect(achieved(A, [makeNode({ id: A, node_type: 'vision' })])).toBe(false);
    expect(achieved(A, [])).toBe(false);
  });

  it('whatever a path not taken still holds', () => {
    const archived = withProjectArchived({}, '2026-06-01T00:00:00.000Z', 'decision:d');
    expect(achieved(A, vision(A, [outcome('x')], [['x', true], ['x', false, archived]]))).toBe(true);
  });

  it('through another vision it waits on, and never in a circle', () => {
    expect(achieved(A, vision(A, [outcome('x', B)]), vision(B, [outcome('y')], [['y', true]]))).toBe(true);
    expect(achieved(A, vision(A, [outcome('x', B)]), vision(B, [outcome('y')], [['y', false]]))).toBe(false);
    expect(achieved(A, vision(A, [outcome('x', B)]), vision(B, [outcome('y', A)]))).toBe(false);
    expect(outcomeMet(1, 0, { visionId: B, title: '', achieved: true })).toBe(false);
  });

  it('a wait that would close a circle is seen before it is made', () => {
    const tree = buildTreeIndex([...vision(A, [outcome('x', B)]), ...vision(B, [outcome('y', C)]), ...vision(C, [])]);
    expect([...visionsWaitedOn(tree, A)].sort()).toEqual([B, C].sort());
    expect(wouldLoop(tree, C, A)).toBe(true);
    expect(wouldLoop(tree, A, A)).toBe(true);
    expect(wouldLoop(tree, A, C)).toBe(false);
    expect(wouldLoop(tree, null, A)).toBe(false);
  });
});
