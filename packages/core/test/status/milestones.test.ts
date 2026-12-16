import { describe, expect, it } from 'vitest';

import {
  blockingMilestonesForProject,
  blockingMilestonesForTask,
  buildFactContext,
  buildTreeIndex,
  buildEdgeIndex,
  evaluateRoadmapMilestones,
  isBlocked,
  isBlockedForAcceptance,
  isProjectComplete,
  isoToEpochMillis,
  readRoadmapMilestones,
  StatusIndex,
  taskBlockedByRoadmapMilestone,
  taskStatus,
  withRoadmapMilestones,
  type RoadmapMilestone,
} from '../../src';
import { idOf, makeEdge, makeNode } from '../helpers/fixtures';

const NOW = isoToEpochMillis('2026-06-05T12:00:00.000Z');
const DONE_AT = '2026-06-04T10:00:00.000Z';

function buildFixture(milestones: readonly RoadmapMilestone[]) {
  const vision = makeNode({ id: idOf(1), node_type: 'vision', title: 'Vision' });
  const roadmap = makeNode({
    id: idOf(2),
    node_type: 'roadmap',
    parent_id: vision.id,
    title: 'Roadmap',
    attributes: withRoadmapMilestones({}, milestones),
  });
  const p1 = makeNode({ id: idOf(10), node_type: 'project', parent_id: roadmap.id, title: 'P1', sort_order: 'a0' });
  const p2 = makeNode({ id: idOf(11), node_type: 'project', parent_id: roadmap.id, title: 'P2', sort_order: 'a1' });
  const p3 = makeNode({ id: idOf(12), node_type: 'project', parent_id: roadmap.id, title: 'P3', sort_order: 'a2' });
  const p4 = makeNode({ id: idOf(13), node_type: 'project', parent_id: roadmap.id, title: 'Unrelated', sort_order: 'a3' });
  const p5 = makeNode({ id: idOf(14), node_type: 'project', parent_id: roadmap.id, title: 'ChainLeaf', sort_order: 'a4' });

  const t1 = makeNode({ id: idOf(20), node_type: 'task', parent_id: p1.id, title: 'T1' });
  const t2 = makeNode({ id: idOf(21), node_type: 'task', parent_id: p2.id, title: 'T2' });
  // Task nested inside a project-level `milestone` task group under P3
  const subGroup = makeNode({ id: idOf(30), node_type: 'milestone', parent_id: p3.id, title: 'Group' });
  const t3 = makeNode({ id: idOf(22), node_type: 'task', parent_id: subGroup.id, title: 'T3' });
  const t4 = makeNode({ id: idOf(23), node_type: 'task', parent_id: p4.id, title: 'T4' });
  const t5 = makeNode({ id: idOf(24), node_type: 'task', parent_id: p5.id, title: 'T5' });

  const edgeP3ToP5 = makeEdge({ id: idOf(40), predecessor_id: p3.id, successor_id: p5.id, edge_type: 'FS' });

  return {
    vision,
    roadmap,
    p1,
    p2,
    p3,
    p4,
    p5,
    t1,
    t2,
    subGroup,
    t3,
    t4,
    t5,
    edgeP3ToP5,
    nodes: [vision, roadmap, p1, p2, p3, p4, p5, t1, t2, subGroup, t3, t4, t5],
    edges: [edgeP3ToP5],
  };
}

describe('Roadmap Milestones — persistence & parsing', () => {
  it('reads milestones safely and preserves sibling attributes on write', () => {
    expect(readRoadmapMilestones(undefined)).toEqual([]);
    expect(readRoadmapMilestones({ milestones: 'bad' })).toEqual([]);

    const parsed = readRoadmapMilestones({
      milestones: [
        null,
        { id: '', name: 'missing id' },
        { id: 'm1', name: 'Gate 1', projectIds: [idOf(10), idOf(10)], afterIds: ['m1', idOf(12)], x: 100, y: 200 },
        { id: 'm1', name: 'duplicate' },
        { id: 'm2', name: 'Checkpoint', blocking: false, projectIds: [], afterIds: [] },
      ],
    });
    expect(parsed).toEqual([
      { id: 'm1', name: 'Gate 1', blocking: true, projectIds: [idOf(10)], afterIds: [idOf(12)], x: 100, y: 200 },
      { id: 'm2', name: 'Checkpoint', blocking: false, projectIds: [], afterIds: [] },
    ]);

    const attrs = withRoadmapMilestones({ outcomes: [{ id: 'o1' }], foo: 'bar' }, parsed);
    expect(attrs['foo']).toBe('bar');
    expect(attrs['outcomes']).toEqual([{ id: 'o1' }]);

    const cleared = withRoadmapMilestones(attrs, []);
    expect('milestones' in cleared).toBe(false);
    expect(cleared['foo']).toBe('bar');
  });

  it('keeps the decisions drawn in a milestone and how far its glass is stretched', () => {
    const [m] = readRoadmapMilestones({
      milestones: [{ id: 'm1', name: 'G', projectIds: [], afterIds: [], decisionIds: ['d1', 'd1', 7, 'd2'], grow: { l: 24.4, t: -5, r: 'x', b: 99999 } }],
    });
    expect(m!.decisionIds).toEqual(['d1', 'd2']);
    expect(m!.grow).toEqual({ l: 24, t: 0, r: 0, b: 4000 });
    const back = readRoadmapMilestones(withRoadmapMilestones({}, [m!]));
    expect(back).toEqual([m]);
    // nothing stretched, nothing in it: neither key is written
    const plain = withRoadmapMilestones({}, [{ ...m!, decisionIds: [], grow: { l: 0, t: 0, r: 0, b: 0 } }]);
    expect((plain['milestones'] as Record<string, unknown>[])[0]).not.toHaveProperty('decisionIds');
    expect((plain['milestones'] as Record<string, unknown>[])[0]).not.toHaveProperty('grow');
  });
});

describe('Roadmap Milestones — completion & collective blocking', () => {
  it('detects project completion ignoring obsolete tasks and empty projects', () => {
    const f = buildFixture([]);
    const pEmpty = makeNode({ id: idOf(19), node_type: 'project', parent_id: f.roadmap.id });
    const tObsolete = makeNode({
      id: idOf(29),
      node_type: 'task',
      parent_id: f.p1.id,
      completed_at: DONE_AT,
      completion_disposition: 'obsolete',
    });
    const tDone = makeNode({ ...f.t1, completed_at: DONE_AT });
    const tree = buildTreeIndex([f.vision, f.roadmap, f.p1, pEmpty, tObsolete, tDone]);

    expect(isProjectComplete(tree, pEmpty.id)).toBe(false);
    expect(isProjectComplete(tree, f.p1.id)).toBe(true);
  });

  it('blocks downstream tasks only when all member projects are not done AND blocking is true', () => {
    const m: RoadmapMilestone = {
      id: 'ms-alpha',
      name: 'Alpha launch',
      blocking: true,
      projectIds: [idOf(10), idOf(11)], // P1 + P2
      afterIds: [idOf(12)], // P3 (+ chained P5)
    };
    const f = buildFixture([m]);

    // P1 & P2 both incomplete -> T3 (inside task group of P3) & T5 (after P3) blocked; T4 unrelated available.
    const ctx1 = buildFactContext({ nodes: f.nodes, edges: f.edges });
    expect(taskStatus(f.t3, ctx1, NOW)).toBe('blocked');
    expect(taskStatus(f.t5, ctx1, NOW)).toBe('blocked');
    expect(isBlocked(f.t3, ctx1, NOW)).toBe(true);
    expect(isBlockedForAcceptance(f.t3, ctx1, NOW)).toBe(true);
    expect(taskBlockedByRoadmapMilestone(f.t3, ctx1.tree, ctx1.edgeIndex)).toBe(true);
    expect(blockingMilestonesForTask(f.t3, ctx1.tree, ctx1.edgeIndex).map((x) => x.id)).toEqual(['ms-alpha']);
    expect(blockingMilestonesForProject(ctx1.tree, ctx1.edgeIndex, f.p3.id).map((x) => x.id)).toEqual(['ms-alpha']);
    expect(taskStatus(f.t4, ctx1, NOW)).toBe('available');
    expect(taskStatus(f.t1, ctx1, NOW)).toBe('available'); // member project is NOT self-blocked

    // Complete only T1 -> P2 still incomplete, so M collectively still blocks T3 & T5.
    const nodesP1Done = f.nodes.map((n) => (n.id === f.t1.id ? { ...n, completed_at: DONE_AT } : n));
    const ctx2 = buildFactContext({ nodes: nodesP1Done, edges: f.edges });
    expect(taskStatus(f.t3, ctx2, NOW)).toBe('blocked');
    expect(taskStatus(f.t5, ctx2, NOW)).toBe('blocked');

    // Complete T2 as well -> M is now satisfied -> T3 & T5 become available!
    const nodesBothDone = nodesP1Done.map((n) => (n.id === f.t2.id ? { ...n, completed_at: DONE_AT } : n));
    const ctx3 = buildFactContext({ nodes: nodesBothDone, edges: f.edges });
    expect(taskStatus(f.t3, ctx3, NOW)).toBe('available');
    expect(taskStatus(f.t5, ctx3, NOW)).toBe('available');
    expect(isBlocked(f.t3, ctx3, NOW)).toBe(false);
    expect(blockingMilestonesForTask(f.t3, ctx3.tree, ctx3.edgeIndex)).toEqual([]);
  });

  it('acts as a non-blocking checkpoint when blocking is false', () => {
    const m: RoadmapMilestone = {
      id: 'ms-checkpoint',
      name: 'Soft checkpoint',
      blocking: false,
      projectIds: [idOf(10)],
      afterIds: [idOf(12)],
    };
    const f = buildFixture([m]);
    const ctx = buildFactContext({ nodes: f.nodes, edges: f.edges });

    const evalRes = evaluateRoadmapMilestones(ctx.tree, ctx.edgeIndex, f.roadmap);
    expect(evalRes.byMilestoneId.get('ms-checkpoint')?.satisfied).toBe(false);
    expect(evalRes.byMilestoneId.get('ms-checkpoint')?.currentlyBlocking).toBe(false);
    expect(evalRes.byMilestoneId.get('ms-checkpoint')?.downstreamProjectIds).toEqual([f.p3.id, f.p5.id]);

    expect(taskStatus(f.t3, ctx, NOW)).toBe('available');
    expect(taskStatus(f.t5, ctx, NOW)).toBe('available');
    expect(isBlockedForAcceptance(f.t3, ctx, NOW)).toBe(false);
  });

  it('propagates across chained milestones and avoids deadlocking cyclic members', () => {
    const m1: RoadmapMilestone = {
      id: 'm1',
      name: 'M1',
      blocking: true,
      projectIds: [idOf(10)],
      afterIds: ['m2'],
    };
    const m2: RoadmapMilestone = {
      id: 'm2',
      name: 'M2',
      blocking: false,
      projectIds: [idOf(11)],
      afterIds: [idOf(12), 'm1'], // intentionally includes loop back to m1
    };
    const f = buildFixture([m1, m2]);
    const tree = buildTreeIndex(f.nodes);
    const edgeIndex = buildEdgeIndex(f.edges);
    const evalRes = evaluateRoadmapMilestones(tree, edgeIndex, f.roadmap);

    // M1 reaches M2 (member P2) and M2's downstream (P3, P5) — excludes M1's own member P1.
    expect(evalRes.byMilestoneId.get('m1')?.downstreamProjectIds).toEqual([f.p2.id, f.p3.id, f.p5.id]);
    expect(evalRes.blockingByProjectId.get(f.p1.id)).toBeUndefined();
    expect(evalRes.blockingByProjectId.get(f.p2.id)?.map((x) => x.id)).toEqual(['m1']);
    expect(evalRes.blockingByProjectId.get(f.p3.id)?.map((x) => x.id)).toEqual(['m1']);
  });
});

describe('Roadmap Milestones — StatusIndex incremental parity', () => {
  it('updates downstream tasks incrementally on toggle, task completion, new task, delete, and edge edits', () => {
    const m: RoadmapMilestone = {
      id: 'ms1',
      name: 'Gate',
      blocking: true,
      projectIds: [idOf(10)],
      afterIds: [idOf(11)],
    };
    const f = buildFixture([m]);
    const index = new StatusIndex({ nodes: f.nodes, edges: f.edges }, NOW);

    expect(index.statusOf(f.t2.id)).toBe('blocked');
    expect(index.statusOf(f.t4.id)).toBe('available');

    // Toggle milestone blocking OFF via JSON string attributes (offline SQLite overlay format)
    const toggleOff = index.apply([
      {
        table: 'nodes',
        op: 'update',
        row_id: f.roadmap.id,
        fields: { attributes: JSON.stringify(withRoadmapMilestones({}, [{ ...m, blocking: false }])) },
      },
    ]);
    expect(toggleOff.changed).toContain(f.t2.id);
    expect(index.statusOf(f.t2.id)).toBe('available');

    // Toggle blocking back ON
    index.apply([
      {
        table: 'nodes',
        op: 'update',
        row_id: f.roadmap.id,
        fields: { attributes: withRoadmapMilestones({}, [{ ...m, blocking: true }]) },
      },
    ]);
    expect(index.statusOf(f.t2.id)).toBe('blocked');

    // Complete T1 -> T2 unblocks
    const completeT1 = index.apply([
      { table: 'nodes', op: 'update', row_id: f.t1.id, fields: { completed_at: DONE_AT, completion_disposition: 'completed' } },
    ]);
    expect(completeT1.changed).toContain(f.t2.id);
    expect(index.statusOf(f.t2.id)).toBe('available');

    // Add a new incomplete task T1b under P1 -> T2 becomes blocked again!
    const t1b = makeNode({ id: idOf(99), node_type: 'task', parent_id: f.p1.id, title: 'T1b' });
    const addOpenTask = index.apply([
      {
        table: 'nodes',
        op: 'insert',
        row_id: t1b.id,
        fields: { ...t1b },
      },
    ]);
    expect(addOpenTask.changed).toContain(f.t2.id);
    expect(index.statusOf(f.t2.id)).toBe('blocked');

    // Delete T1b -> P1 is complete again -> T2 unblocks!
    const deleteT1b = index.apply([{ table: 'nodes', op: 'delete', row_id: t1b.id, fields: {} }]);
    expect(deleteT1b.changed).toContain(f.t2.id);
    expect(index.statusOf(f.t2.id)).toBe('available');

    // Reopen T1 -> P1 incomplete -> add edge P2 -> P4 -> P4 becomes blocked downstream too
    index.apply([{ table: 'nodes', op: 'update', row_id: f.t1.id, fields: { completed_at: null, completion_disposition: null } }]);
    expect(index.statusOf(f.t2.id)).toBe('blocked');
    const edge24 = makeEdge({ id: idOf(41), predecessor_id: f.p2.id, successor_id: f.p4.id, edge_type: 'FS' });
    const addEdge = index.apply([{ table: 'edges', op: 'insert', row_id: edge24.id, fields: { ...edge24 } }]);
    expect(addEdge.changed).toContain(f.t4.id);
    expect(index.statusOf(f.t4.id)).toBe('blocked');

    // Parity check against fresh buildFactContext
    const view = index.freshView();
    for (const tid of [f.t1.id, f.t2.id, f.t3.id, f.t4.id, f.t5.id]) {
      expect(index.statusOf(tid)).toBe(taskStatus(view.node(tid)!, view, NOW));
    }
  });
});
