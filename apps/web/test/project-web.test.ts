/**
 * Pure domain model, attribute helpers, radial layout, automatic blocker
 * topological reorganization, and SVG connector geometry for Projects › Web.
 */
import {
  asEpochMillis,
  buildEdgeIndex,
  buildFactContext,
  buildTreeIndex,
  SYNC_ROW_DEFAULTS,
  type Edge,
  type Node,
  type NodeType,
} from '@prisms/core';
import { describe, expect, it } from 'vitest';

import {
  arrowTrianglePoints,
  buildProjectWebModel,
  cardEdgePoint,
  curvedBlockerPath,
  curvedRadialPath,
  layoutProjectWeb,
  readOutcomes,
  readTaskOutcomeId,
  WEB_CENTER_SIZE,
  WEB_OUTCOME_SIZE,
  WEB_TASK_SIZE,
  withOutcomes,
  withTaskOutcome,
  type BoxSize,
  type FlowOutcome,
} from '../src/project-web';

const T0 = '2026-12-01T10:00:00.000Z';
const NOW = asEpochMillis(Date.parse(T0));
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;

let seq = 0;
function mkNode(
  type: NodeType,
  title: string,
  parentId: string | null,
  extra: Partial<Node> = {},
): Node {
  seq += 1;
  return {
    id: uuid(seq),
    user_id: uuid(0),
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    ...SYNC_ROW_DEFAULTS,
    parent_id: parentId,
    node_type: type,
    title,
    description: '',
    sort_order: `a${seq.toString().padStart(3, '0')}`,
    start_date: null,
    due_date: null,
    estimate_minutes: null,
    completed_at: null,
    completion_disposition: null,
    completed_in_block_id: null, ref_number: null, template_id: null, template_number: null,
    habit_id: null,
    attributes: {},
    ...extra,
  };
}

function mkEdge(predId: string, succId: string): Edge {
  seq += 1;
  return {
    id: uuid(seq),
    user_id: uuid(0),
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    ...SYNC_ROW_DEFAULTS,
    predecessor_id: predId,
    successor_id: succId,
    edge_type: 'FS',
    lag_minutes: 0,
  };
}

function setupWorld(nodes: Node[], edges: Edge[] = []) {
  const tree = buildTreeIndex(nodes);
  const edgeIndex = buildEdgeIndex(edges);
  const facts = buildFactContext({
    nodes,
    edges,
    timeEntries: [],
    scheduleBlocks: [],
    sprints: [],
    sprintTasks: [],
    blockerRules: [],
    externalFacts: [],
  });
  return { tree, edgeIndex, facts };
}

function boxesOverlap(
  a: { x: number; y: number },
  sizeA: BoxSize,
  b: { x: number; y: number },
  sizeB: BoxSize,
): boolean {
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  return dx < (sizeA.w + sizeB.w) / 2 && dy < (sizeA.h + sizeB.h) / 2;
}

describe('project-web attribute helpers', () => {
  it('round-trips project outcomes and task outcome_id without clobbering unrelated keys', () => {
    const outcomes: FlowOutcome[] = [
      { id: 'out-1', name: 'Ship beta', statement: 'Beta live', measure: '10 users' },
      { id: 'out-2', name: 'Docs ready', statement: '', measure: '' },
    ];
    const projAttrs = withOutcomes({ color: 'blue', custom: 42 }, outcomes);
    expect(projAttrs['color']).toBe('blue');
    expect(projAttrs['custom']).toBe(42);
    expect(readOutcomes(projAttrs)).toEqual(outcomes);

    const linked = withTaskOutcome({ location: 'Desk', myday_pins: ['2026-12-01'] }, 'out-1');
    expect(linked['location']).toBe('Desk');
    expect(linked['myday_pins']).toEqual(['2026-12-01']);
    expect(readTaskOutcomeId(linked, new Set(['out-1', 'out-2']))).toBe('out-1');
    // Unrecognized/deleted outcome resolves cleanly to null (unlinked)
    expect(readTaskOutcomeId(linked, new Set(['out-2']))).toBeNull();

    const unlinked = withTaskOutcome(linked, null);
    expect('outcome_id' in unlinked).toBe(false);
    expect(unlinked['location']).toBe('Desk');
  });
});

describe('buildProjectWebModel', () => {
  it('gathers tasks across milestones, skips obsolete tasks, and tracks outcome links & blocker status', () => {
    const vision = mkNode('vision', 'V', null);
    const roadmap = mkNode('roadmap', 'R', vision.id);
    const project = mkNode('project', 'Launch', roadmap.id, {
      attributes: withOutcomes({}, [
        { id: 'o-1', name: 'Core API', statement: '', measure: '' },
        { id: 'o-2', name: 'UI Polish', statement: '', measure: '' },
      ]),
    });
    const milestone = mkNode('milestone', 'M1', project.id);
    const t1 = mkNode('task', 'Design schema', project.id, {
      attributes: { outcome_id: 'o-1' },
      estimate_minutes: 60,
    });
    const t2 = mkNode('task', 'Build endpoint', milestone.id, {
      attributes: { outcome_id: 'o-1' },
      estimate_minutes: 60,
    });
    const t3 = mkNode('task', 'Loose task', project.id, {
      attributes: { outcome_id: 'deleted-outcome' },
    });
    const tObsolete = mkNode('task', 'Old idea', project.id, {
      completed_at: T0,
      completion_disposition: 'obsolete',
    });

    const edges = [mkEdge(t1.id, t2.id)];
    const { tree, edgeIndex, facts } = setupWorld(
      [vision, roadmap, project, milestone, t1, t2, t3, tObsolete],
      edges,
    );

    const model = buildProjectWebModel(tree, edgeIndex, facts, project.id, NOW)!;
    expect(model.outcomes.map((o) => o.id)).toEqual(['o-1', 'o-2']);
    expect(model.tasks.map((t) => t.id)).toEqual([t1.id, t2.id, t3.id]);
    expect(model.byId.get(t2.id)?.milestoneTitle).toBe('M1');
    expect(model.byId.get(t2.id)?.status).toBe('blocked');
    expect(model.byId.get(t2.id)?.blockedByIds).toEqual([t1.id]);
    expect(model.byId.get(t1.id)?.blocksIds).toEqual([t2.id]);
    expect(model.byId.get(t3.id)?.outcomeId).toBeNull();
    expect(model.unlinkedCount).toBe(1);
    expect(model.edges).toHaveLength(1);
  });
});

describe('layoutProjectWeb — radial organization & automatic blocker reorganization', () => {
  it('places outcomes on the inner ring, linked tasks in their outcome sectors, and unlinked tasks in outer ring', () => {
    const vision = mkNode('vision', 'V', null);
    const roadmap = mkNode('roadmap', 'R', vision.id);
    const project = mkNode('project', 'Web App', roadmap.id, {
      attributes: withOutcomes({}, [
        { id: 'o-a', name: 'Auth', statement: '', measure: '' },
        { id: 'o-b', name: 'Billing', statement: '', measure: '' },
      ]),
    });
    const a1 = mkNode('task', 'A1', project.id, { attributes: { outcome_id: 'o-a' } });
    const a2 = mkNode('task', 'A2', project.id, { attributes: { outcome_id: 'o-a' } });
    const b1 = mkNode('task', 'B1', project.id, { attributes: { outcome_id: 'o-b' } });
    const u1 = mkNode('task', 'Unlinked', project.id);

    const { tree, edgeIndex, facts } = setupWorld([vision, roadmap, project, a1, a2, b1, u1]);
    const model = buildProjectWebModel(tree, edgeIndex, facts, project.id, NOW)!;
    const layout = layoutProjectWeb(model);

    const outA = layout.outcomes.get('o-a')!;
    const outB = layout.outcomes.get('o-b')!;
    expect(outA.radius).toBe(layout.innerRadius);
    expect(outB.radius).toBe(layout.innerRadius);
    expect(outA.taskCount).toBe(2);
    expect(outB.taskCount).toBe(1);

    for (const id of [a1.id, a2.id]) {
      const p = layout.tasks.get(id)!;
      expect(p.radius).toBeGreaterThan(layout.innerRadius);
      expect(p.angle).toBeGreaterThanOrEqual(outA.sectorStart);
      expect(p.angle).toBeLessThanOrEqual(outA.sectorEnd);
    }
    const pu = layout.tasks.get(u1.id)!;
    expect(pu.radius).toBeGreaterThan(layout.innerRadius);
  });

  it('automatically reorganizes blocked tasks into outer concentric sub-rings on chain & diamond blockers', () => {
    const vision = mkNode('vision', 'V', null);
    const roadmap = mkNode('roadmap', 'R', vision.id);
    const project = mkNode('project', 'Pipeline', roadmap.id, {
      attributes: withOutcomes({}, [{ id: 'o-1', name: 'Release', statement: '', measure: '' }]),
    });
    const tA = mkNode('task', 'Step A', project.id, { attributes: { outcome_id: 'o-1' } });
    const tB = mkNode('task', 'Step B', project.id, { attributes: { outcome_id: 'o-1' } });
    const tC = mkNode('task', 'Step C', project.id, { attributes: { outcome_id: 'o-1' } });
    const tD = mkNode('task', 'Step D', project.id, { attributes: { outcome_id: 'o-1' } });

    // Before blockers: all four sit on topological layer 0 (same first outer ring)
    const beforeW = setupWorld([vision, roadmap, project, tA, tB, tC, tD], []);
    const beforeLayout = layoutProjectWeb(
      buildProjectWebModel(beforeW.tree, beforeW.edgeIndex, beforeW.facts, project.id, NOW)!,
    );
    expect(beforeLayout.tasks.get(tA.id)!.topoDepth).toBe(0);
    expect(beforeLayout.tasks.get(tB.id)!.topoDepth).toBe(0);
    expect(beforeLayout.tasks.get(tC.id)!.topoDepth).toBe(0);
    expect(beforeLayout.tasks.get(tD.id)!.topoDepth).toBe(0);

    // Add diamond blockers: A -> B, A -> C, B -> D, C -> D
    const diamondEdges = [
      mkEdge(tA.id, tB.id),
      mkEdge(tA.id, tC.id),
      mkEdge(tB.id, tD.id),
      mkEdge(tC.id, tD.id),
    ];
    const afterW = setupWorld([vision, roadmap, project, tA, tB, tC, tD], diamondEdges);
    const afterLayout = layoutProjectWeb(
      buildProjectWebModel(afterW.tree, afterW.edgeIndex, afterW.facts, project.id, NOW)!,
    );

    const pA = afterLayout.tasks.get(tA.id)!;
    const pB = afterLayout.tasks.get(tB.id)!;
    const pC = afterLayout.tasks.get(tC.id)!;
    const pD = afterLayout.tasks.get(tD.id)!;

    expect(pA.topoDepth).toBe(0);
    expect(pB.topoDepth).toBe(1);
    expect(pC.topoDepth).toBe(1);
    expect(pD.topoDepth).toBe(2);

    expect(pA.radius).toBeLessThan(pB.radius);
    expect(pB.radius).toBe(pC.radius);
    expect(pC.radius).toBeLessThan(pD.radius);
    // Downstream merge D sits between B and C angularly
    const minBC = Math.min(pB.angle, pC.angle);
    const maxBC = Math.max(pB.angle, pC.angle);
    expect(pD.angle).toBeGreaterThanOrEqual(minBC - 0.01);
    expect(pD.angle).toBeLessThanOrEqual(maxBC + 0.01);
  });

  it('reorganizes cross-outcome blockers cleanly and never throws on transiently cyclic edges', () => {
    const vision = mkNode('vision', 'V', null);
    const roadmap = mkNode('roadmap', 'R', vision.id);
    const project = mkNode('project', 'Cross', roadmap.id, {
      attributes: withOutcomes({}, [
        { id: 'o-1', name: 'One', statement: '', measure: '' },
        { id: 'o-2', name: 'Two', statement: '', measure: '' },
      ]),
    });
    const t1 = mkNode('task', 'T1', project.id, { attributes: { outcome_id: 'o-1' } });
    const t2 = mkNode('task', 'T2', project.id, { attributes: { outcome_id: 'o-2' } });

    const cross = setupWorld([vision, roadmap, project, t1, t2], [mkEdge(t1.id, t2.id)]);
    const layout = layoutProjectWeb(
      buildProjectWebModel(cross.tree, cross.edgeIndex, cross.facts, project.id, NOW)!,
    );
    expect(layout.tasks.get(t2.id)!.ringIndex).toBeGreaterThan(layout.tasks.get(t1.id)!.ringIndex);
    expect(layout.tasks.get(t2.id)!.radius).toBeGreaterThan(layout.tasks.get(t1.id)!.radius);

    // Transient sync cycle: t1 -> t2 and t2 -> t1
    const cyclic = setupWorld(
      [vision, roadmap, project, t1, t2],
      [mkEdge(t1.id, t2.id), mkEdge(t2.id, t1.id)],
    );
    const cycLayout = layoutProjectWeb(
      buildProjectWebModel(cyclic.tree, cyclic.edgeIndex, cyclic.facts, project.id, NOW)!,
    );
    expect(Number.isFinite(cycLayout.tasks.get(t1.id)!.x)).toBe(true);
    expect(Number.isFinite(cycLayout.tasks.get(t2.id)!.x)).toBe(true);
  });

  it('guarantees zero card collisions across crowded multi-outcome + multi-ring webs', () => {
    const vision = mkNode('vision', 'V', null);
    const roadmap = mkNode('roadmap', 'R', vision.id);
    const outcomes: FlowOutcome[] = Array.from({ length: 5 }, (_, i) => ({
      id: `o-${i}`,
      name: `Outcome ${i + 1}`,
      statement: '',
      measure: '',
    }));
    const project = mkNode('project', 'Large Web', roadmap.id, {
      attributes: withOutcomes({}, outcomes),
    });

    const tasks: Node[] = [];
    for (let i = 0; i < 18; i++) {
      const outcomeId = i < 15 ? `o-${i % 5}` : null;
      tasks.push(
        mkNode('task', `Task ${i + 1}`, project.id, {
          attributes: outcomeId ? { outcome_id: outcomeId } : {},
        }),
      );
    }
    const edges = [
      mkEdge(tasks[0]!.id, tasks[5]!.id),
      mkEdge(tasks[5]!.id, tasks[10]!.id),
      mkEdge(tasks[1]!.id, tasks[6]!.id),
      mkEdge(tasks[2]!.id, tasks[15]!.id),
    ];

    const { tree, edgeIndex, facts } = setupWorld([vision, roadmap, project, ...tasks], edges);
    const layout = layoutProjectWeb(
      buildProjectWebModel(tree, edgeIndex, facts, project.id, NOW)!,
    );

    const allCards: Array<{ pt: { x: number; y: number }; size: BoxSize }> = [
      { pt: { x: layout.cx, y: layout.cy }, size: WEB_CENTER_SIZE },
      ...[...layout.outcomes.values()].map((o) => ({ pt: o, size: WEB_OUTCOME_SIZE })),
      ...[...layout.tasks.values()].map((t) => ({ pt: t, size: WEB_TASK_SIZE })),
    ];

    for (let i = 0; i < allCards.length; i++) {
      for (let j = i + 1; j < allCards.length; j++) {
        expect(
          boxesOverlap(allCards[i]!.pt, allCards[i]!.size, allCards[j]!.pt, allCards[j]!.size),
        ).toBe(false);
      }
    }
  });
});

describe('SVG connector geometry', () => {
  it('computes clean border intersections, curved spokes, and directional blocker arrows', () => {
    const origin = { x: 400, y: 400 };
    const edgePt = cardEdgePoint(origin, WEB_CENTER_SIZE, { x: 800, y: 400 }, 2);
    expect(edgePt.x).toBeCloseTo(400 + WEB_CENTER_SIZE.w / 2 + 2, 3);
    expect(edgePt.y).toBeCloseTo(400, 3);

    const spoke = curvedRadialPath(origin, WEB_CENTER_SIZE, { x: 600, y: 260 }, WEB_OUTCOME_SIZE, origin);
    expect(spoke.startsWith('M ')).toBe(true);
    expect(spoke).toContain(' C ');

    const blocker = curvedBlockerPath({ x: 600, y: 260 }, { x: 780, y: 340 }, origin);
    expect(blocker.d.startsWith('M ')).toBe(true);
    expect(blocker.d).toContain(' Q ');
    expect(Number.isFinite(blocker.angleRad)).toBe(true);

    const arrow = arrowTrianglePoints(blocker.end, blocker.angleRad, 8);
    expect(arrow.split(' ')).toHaveLength(3);
  });
});
