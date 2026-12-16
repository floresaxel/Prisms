/**
 * The Vision screen's Shape chart, without a DOM: how a vision's branch rolls
 * up, how the blocks are placed, and the words the card says about them.
 *
 * The load-bearing property is AGREEMENT: a project's "% done" here has to equal
 * the Dashboard's project completion (aggregates/completion), or the two screens
 * would tell the user different stories about the same project.
 */
import { buildTreeIndex, canonicalCompletion, SYNC_ROW_DEFAULTS, type Edge, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import {
  buildShape,
  cellStat,
  donePercent,
  donePercentLabel,
  findInShape,
  layoutShape,
  nextAlternateTitle,
  planRoadmapClone,
  roadmapOf,
  rowLabels,
  SHAPE_METRICS,
  shapeDefinition,
  shapeValue,
  shortMinutes,
  trailOf,
  type ShapeNode,
} from '../src/vision-shape';

import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();
const shape = buildShape(tree, ids.v.id)!;
const at = (id: string) => findInShape(shape, id)!;

describe('rolling a vision up', () => {
  it('counts every live task under it, open ones and their estimates', () => {
    expect(shape.tasks).toBe(9); // t1–t7, t9, t10; t8 is obsolete
    expect(shape.openTasks).toBe(6); // t2 t3 t4 t6 t7 t9
    expect(shape.openMinutes).toBe(360 + 360 + 120 + 30 + 60);
    expect(shape.openUnestimated).toBe(1); // t4
  });

  it('leaves an obsolete task out entirely, not even as done', () => {
    const p2 = at(ids.p2.id);
    expect(p2.children.map((c) => c.node.id)).toEqual([ids.m1.id, ids.t7.id]);
    expect(p2.tasks).toBe(3);
    expect(findInShape(shape, ids.t8.id)).toBeNull();
  });

  it("agrees with the Dashboard's project completion on every project", () => {
    for (const p of [ids.p1, ids.p2, ids.p3]) {
      expect(donePercent(at(p.id))).toBeCloseTo(canonicalCompletion(p.id, tree).percent, 10);
    }
  });

  it('counts "% done" by task, whatever the estimates', () => {
    // done: t1 t5 t10 of the 9 live tasks
    expect(donePercent(shape)).toBeCloseTo((3 / 9) * 100, 10);
  });

  it('counts a half-done checklist as part of its task', () => {
    // t2 has 2 of 3 steps ticked: 2 / (3 + 1) = 0.5 of a task
    const steps = new Map([[ids.t2.id, [{ done: true }, { done: true }, { done: false }]]]);
    const withSteps = buildShape(tree, ids.v.id, steps)!;
    expect(donePercent(withSteps)).toBeCloseTo((3.5 / 9) * 100, 10);
    expect(findInShape(withSteps, ids.t2.id)!.doneWeight).toBeCloseTo(0.5, 12);
    expect(findInShape(withSteps, ids.t2.id)!.openTasks).toBe(1);
    for (const p of [ids.p1, ids.p2, ids.p3]) {
      expect(donePercent(findInShape(withSteps, p.id)!)).toBeCloseTo(canonicalCompletion(p.id, tree, steps).percent, 10);
    }
  });

  it('is null for a vision that is not there', () => {
    expect(buildShape(tree, '00000000-0000-4000-8000-999999999999')).toBeNull();
  });

  it('has nothing to count under an empty vision', () => {
    const empty = buildShape(tree, ids.empty.id)!;
    expect(empty.tasks).toBe(0);
    expect(donePercent(empty)).toBe(0);
  });
});

describe('placing the blocks', () => {
  it('puts the focus across the whole width on the top row', () => {
    const [top] = layoutShape(shape, 'open');
    expect(top).toMatchObject({ x: 0, w: 1, row: 0 });
    expect(top!.item).toBe(shape);
  });

  it('splits a parent by the chosen measure', () => {
    const w = (metric: Parameters<typeof layoutShape>[1], id: string) =>
      layoutShape(shape, metric).find((c) => c.item.node.id === id)!.w;
    // open tasks: novel 5, audience 1, published 0
    expect(w('open', ids.r1.id)).toBeCloseTo(5 / 6, 10);
    expect(w('open', ids.r2.id)).toBeCloseTo(1 / 6, 10);
    // time left: novel 870m of 930m
    expect(w('time', ids.r1.id)).toBeCloseTo(870 / 930, 10);
    // all tasks: novel 7 of 9
    expect(w('all', ids.r1.id)).toBeCloseTo(7 / 9, 10);
  });

  it('keeps a branch worth nothing, at zero width, so a metric switch can animate it', () => {
    const r3 = layoutShape(shape, 'open').find((c) => c.item.node.id === ids.r3.id);
    expect(r3).toMatchObject({ w: 0, row: 1 });
  });

  it("tiles every parent exactly with its children, for every measure and focus", () => {
    const focuses: ShapeNode[] = [shape, at(ids.r1.id), at(ids.p2.id)];
    for (const { value: metric } of SHAPE_METRICS) {
      for (const focus of focuses) {
        const cells = layoutShape(focus, metric);
        const byId = new Map(cells.map((c) => [c.item.node.id, c]));
        for (const cell of cells) {
          const kids = cell.item.children.map((k) => byId.get(k.node.id)!);
          if (kids.length === 0 || shapeValue(cell.item, metric) === 0) continue;
          expect(kids[0]!.x).toBeCloseTo(cell.x, 10);
          expect(kids.reduce((s, k) => s + k.w, 0)).toBeCloseTo(cell.w, 10);
          for (const k of kids) expect(k.row).toBe(cell.row + 1);
        }
      }
    }
  });

  it('starts a zoomed-in focus on row 0', () => {
    const cells = layoutShape(at(ids.p2.id), 'all');
    const row = (id: string) => cells.find((c) => c.item.node.id === id)!.row;
    expect(row(ids.p2.id)).toBe(0);
    expect(row(ids.m1.id)).toBe(1);
    expect(row(ids.t7.id)).toBe(1);
    expect(row(ids.t6.id)).toBe(2);
    expect(cells.some((c) => c.item.node.id === ids.r2.id)).toBe(false);
  });
});

describe('naming the rows', () => {
  it('names a row for both types when milestones sit beside tasks', () => {
    expect(rowLabels(layoutShape(shape, 'open'))).toEqual([
      'Vision',
      'Roadmaps',
      'Projects',
      'Task groups · Tasks',
      'Tasks',
    ]);
  });

  it('calls the focus by its singular name', () => {
    expect(rowLabels(layoutShape(at(ids.p1.id), 'open'))).toEqual(['Project', 'Tasks']);
  });

  it('drops a row when nothing in it is visible', () => {
    // t6 is the milestone's only open task; flatten it and its row has nothing to show
    const cells = layoutShape(at(ids.m1.id), 'open').map((c) =>
      c.item.node.id === ids.t6.id ? { ...c, w: 0 } : c,
    );
    expect(rowLabels(cells)).toEqual(['Task group']);
  });
});

describe('what the card says', () => {
  it('walks from the vision down to a block', () => {
    expect(trailOf(at(ids.t6.id)).map((n) => n.node.title)).toEqual([
      'Become an author',
      'Finish the novel',
      'Revise act one',
      'Opening',
      'Rewrite opening',
    ]);
  });

  it('finds the roadmap a block sits under', () => {
    expect(roadmapOf(at(ids.t6.id))?.node.id).toBe(ids.r1.id);
    expect(roadmapOf(at(ids.r2.id))?.node.id).toBe(ids.r2.id);
    expect(roadmapOf(shape)).toBeNull();
  });

  it('writes a task line from its own state', () => {
    expect(cellStat(at(ids.t1.id), 'open')).toBe('done');
    expect(cellStat(at(ids.t2.id), 'open')).toBe('6h est.');
    expect(cellStat(at(ids.t4.id), 'time')).toBe('no estimate');
  });

  it('writes a branch line for the chosen measure', () => {
    const p1 = at(ids.p1.id); // 1 of 4 tasks done → 25%
    expect(cellStat(p1, 'open')).toBe('25% done · 3 open');
    expect(cellStat(p1, 'time')).toBe('25% done · 12h left');
    expect(cellStat(p1, 'all')).toBe('25% done · 4 tasks');
    expect(cellStat(at(ids.p3.id), 'all')).toMatch(/· 2 tasks$/);
  });

  it('never says 100% while a task is still open', () => {
    // one task left open beside hundreds of finished ones
    const p2 = at(ids.p2.id);
    const sliver = { ...p2, doneWeight: 999, totalWeight: 1000, openTasks: 1 };
    expect(donePercent(sliver)).toBeCloseTo(99.9, 10);
    expect(donePercentLabel(sliver)).toBe(99);
    expect(donePercentLabel({ ...sliver, openTasks: 0, doneWeight: 1000 })).toBe(100);
    expect(cellStat(sliver, 'open')).toBe('99% done · 1 open');
  });

  it('shortens minutes to fit a small block', () => {
    expect(shortMinutes(45)).toBe('45m');
    expect(shortMinutes(90)).toBe('1.5h');
    expect(shortMinutes(2040)).toBe('34h');
  });
});

const T0 = '2026-01-01T00:00:00Z';
const uuid = (n: number) => `00000000-0000-4000-9000-${n.toString().padStart(12, '0')}`;
const mkNode = (id: number, node_type: Node['node_type'], title: string, parent_id: string | null, extra: Partial<Node> = {}): Node => ({
  id: uuid(id),
  user_id: uuid(0),
  created_at: T0,
  updated_at: T0,
  deleted_at: null,
  ...SYNC_ROW_DEFAULTS,
  parent_id,
  node_type,
  title,
  description: '',
  sort_order: `a${id.toString().padStart(3, '0')}`,
  start_date: null,
  due_date: null,
  estimate_minutes: null,
  completed_at: null,
  completion_disposition: null,
  completed_in_block_id: null, ref_number: null, template_id: null, template_number: null,
  habit_id: null,
  attributes: {},
  ...extra,
});

describe('progressive definition without all layers', () => {
  it('steps blur down and sharpness up as prisms, projects, and tasks are added', () => {
    const v = mkNode(1, 'vision', 'Launch studio', null);
    const r = mkNode(2, 'roadmap', 'Studio prism', v.id);
    const p = mkNode(3, 'project', 'Lease space', r.id);
    const t = mkNode(4, 'task', 'Sign lease', p.id, { estimate_minutes: 60 });

    const s0 = shapeDefinition(buildShape(buildTreeIndex([v]), v.id)!);
    const s1 = shapeDefinition(buildShape(buildTreeIndex([v, r]), v.id)!);
    const s2 = shapeDefinition(buildShape(buildTreeIndex([v, r, p]), v.id)!);
    const s3 = shapeDefinition(buildShape(buildTreeIndex([v, r, p, t]), v.id)!);

    expect([s0.stage, s1.stage, s2.stage, s3.stage]).toEqual([0, 1, 2, 3]);
    expect(s0.sunburstBlur).toBeGreaterThan(s1.sunburstBlur);
    expect(s1.sunburstBlur).toBeGreaterThan(s2.sunburstBlur);
    expect(s2.sunburstBlur).toBeGreaterThan(s3.sunburstBlur);
    expect(s3.sunburstBlur).toBe(0);
    expect(s0.icicleBlur).toBeGreaterThan(s1.icicleBlur);
    expect(s1.icicleBlur).toBeGreaterThan(s2.icicleBlur);
    expect(s2.icicleBlur).toBeGreaterThan(s3.icicleBlur);
    expect(s3.icicleBlur).toBe(0);
    expect(s0.sharpness).toBe(0);
    expect(s3.sharpness).toBe(1);
  });

  it('lays out structural layers equally before any tasks exist', () => {
    const v = mkNode(1, 'vision', 'Launch studio', null);
    const r1 = mkNode(2, 'roadmap', 'Prism A', v.id);
    const r2 = mkNode(3, 'roadmap', 'Prism B', v.id);
    const p1 = mkNode(4, 'project', 'Site prep', r1.id);

    const onlyVision = buildShape(buildTreeIndex([v]), v.id)!;
    expect(layoutShape(onlyVision, 'open')).toHaveLength(1);
    expect(rowLabels(layoutShape(onlyVision, 'open'))).toEqual(['Vision']);
    expect(cellStat(onlyVision, 'open')).toBe('No prisms yet');

    const withPrismsAndProject = buildShape(buildTreeIndex([v, r1, r2, p1]), v.id)!;
    const cells = layoutShape(withPrismsAndProject, 'open');
    expect(rowLabels(cells)).toEqual(['Vision', 'Roadmaps', 'Projects']);
    expect(cells.find((c) => c.item.node.id === r1.id)?.w).toBeCloseTo(0.5, 9);
    expect(cells.find((c) => c.item.node.id === r2.id)?.w).toBeCloseTo(0.5, 9);
    expect(cells.find((c) => c.item.node.id === p1.id)?.w).toBeCloseTo(0.5, 9);
  });
});

describe('OR roadmaps rollup and cloning', () => {
  it('rolls up vision progress using the furthest OR path and agrees with canonicalCompletion', () => {
    const v = mkNode(1, 'vision', 'Publish book', null);
    const r1 = mkNode(2, 'roadmap', 'Traditional', v.id, { attributes: { or_group_id: 'g1' } });
    const p1 = mkNode(3, 'project', 'Query agents', r1.id);
    const t1 = mkNode(4, 'task', 'Send queries', p1.id, { estimate_minutes: 60, completed_at: T0, completion_disposition: 'completed' });
    const t2 = mkNode(5, 'task', 'Sign deal', p1.id, { estimate_minutes: 60 });

    const r2 = mkNode(6, 'roadmap', 'Self-publish', v.id, { attributes: { or_group_id: 'g1', alternate_of_id: r1.id } });
    const p2 = mkNode(7, 'project', 'Format & upload', r2.id);
    const t3 = mkNode(8, 'task', 'Typeset', p2.id, { estimate_minutes: 180 });

    const t = buildTreeIndex([v, r1, p1, t1, t2, r2, p2, t3]);
    const s = buildShape(t, v.id)!;
    expect(donePercent(s)).toBeCloseTo(canonicalCompletion(v.id, t).percent, 10);
    expect(donePercent(s)).toBe(50);
    expect(s.openTasks).toBe(1);
    expect(findInShape(s, r1.id)!.or).toEqual({ groupId: 'g1', leading: true, count: 2 });
    expect(findInShape(s, r2.id)!.or).toEqual({ groupId: 'g1', leading: false, count: 2 });
  });

  it('plans a full alternate roadmap clone with remapped outcomes, descendants, and internal edges', () => {
    const v = mkNode(1, 'vision', 'Publish book', null);
    const r1 = mkNode(2, 'roadmap', 'Traditional', v.id, {
      description: 'Agent route',
      attributes: { outcomes: [{ id: 'out-1', name: 'Deal', statement: 'Signed', measure: 'Contract' }] },
    });
    const p1 = mkNode(3, 'project', 'Query', r1.id, { attributes: { outcome_id: 'out-1', size: 'M' } });
    const m1 = mkNode(4, 'milestone', 'Batch 1', p1.id);
    const t1 = mkNode(5, 'task', 'Draft letter', m1.id, { estimate_minutes: 60, completed_at: T0, completion_disposition: 'completed' });
    const t2 = mkNode(6, 'task', 'Send batch', p1.id, { estimate_minutes: 90, due_date: '2026-08-01' });
    const tObs = mkNode(7, 'task', 'Old step', p1.id, { estimate_minutes: 30, completed_at: T0, completion_disposition: 'obsolete' });
    const other = mkNode(8, 'roadmap', 'Marketing', v.id);
    const pOther = mkNode(9, 'project', 'Site', other.id);

    const mkEdge = (id: number, pred: Node, succ: Node, edge_type: Edge['edge_type'] = 'FS', lag_minutes = 0): Edge => ({
      id: uuid(id),
      user_id: uuid(0),
      created_at: T0,
      updated_at: T0,
      deleted_at: null,
      ...SYNC_ROW_DEFAULTS,
      predecessor_id: pred.id,
      successor_id: succ.id,
      edge_type,
      lag_minutes,
    });

    const edges = [
      mkEdge(50, t1, t2, 'FS', 15),
      mkEdge(51, p1, pOther, 'SS', 0), // cross-roadmap edge must not be copied
    ];

    let seq = 100;
    const plan = planRoadmapClone(buildTreeIndex([v, r1, p1, m1, t1, t2, tObs, other, pOther]), edges, r1.id, {
      title: 'Traditional (OR)',
      sortOrder: 'a002V',
      mintId: () => uuid(++seq),
    })!;

    expect(plan).not.toBeNull();
    expect(plan.needsSourceGroupUpdate).toBe(true);
    expect(plan.sourceUpdatedAttributes['or_group_id']).toBe(plan.orGroupId);
    expect(plan.counts).toEqual({ projects: 1, milestones: 1, tasks: 2, edges: 1, outcomes: 1 });

    const clonedRm = plan.nodes[0]!;
    expect(clonedRm.nodeType).toBe('roadmap');
    expect(clonedRm.attributes['or_group_id']).toBe(plan.orGroupId);
    expect(clonedRm.attributes['alternate_of_id']).toBe(r1.id);
    const clonedOutcomes = clonedRm.attributes['outcomes'] as Array<{ id: string; name: string }>;
    expect(clonedOutcomes).toHaveLength(1);
    expect(clonedOutcomes[0]!.id).not.toBe('out-1');

    const clonedProj = plan.nodes.find((n) => n.nodeType === 'project')!;
    expect(clonedProj.attributes['outcome_id']).toBe(clonedOutcomes[0]!.id);
    expect(clonedProj.attributes['size']).toBe('M');
    expect(plan.nodes.some((n) => n.sourceId === tObs.id)).toBe(false);

    expect(plan.edges).toHaveLength(1);
    expect(plan.edges[0]).toMatchObject({
      predecessorId: plan.nodeIdMap.get(t1.id),
      successorId: plan.nodeIdMap.get(t2.id),
      edgeType: 'FS',
      lagMinutes: 15,
    });
  });

  it('generates non-colliding "(OR)" titles', () => {
    expect(nextAlternateTitle('Launch', [{ title: 'Launch' }])).toBe('Launch (OR)');
    expect(nextAlternateTitle('Launch', [{ title: 'Launch' }, { title: 'Launch (OR)' }])).toBe('Launch (OR 2)');
    expect(nextAlternateTitle('Launch (OR)', [{ title: 'Launch' }, { title: 'Launch (OR)' }])).toBe('Launch (OR 2)');
  });
});
