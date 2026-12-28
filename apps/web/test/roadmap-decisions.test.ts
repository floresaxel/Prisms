/** Roadmap decisions on the model (roadmap-model), the board (roadmap-flow) and the archive lists. */
import { describe, expect, it } from 'vitest';

import {
  buildTreeIndex,
  decisionArchiver,
  newDecision,
  SYNC_ROW_DEFAULTS,
  withProjectArchived,
  withRoadmapDecisions,
  type Edge,
  type Node,
  type RoadmapDecision,
} from '@prisms/core';

import { decisionArchiveGroups } from '../src/archive-lists';
import { placeBoard, planBoard } from '../src/roadmap-board';
import { buildFlow, decisionLines, decisionPorts, freeLayout, S } from '../src/roadmap-flow';
import { buildRoadmapModel } from '../src/roadmap-model';
import { buildOpen } from '../src/roadmap-open';

const T0 = '2026-06-01T00:00:00.000Z';
const AT = '2026-12-14T09:00:00.000Z';

const node = (overrides: Partial<Node> & Pick<Node, 'id' | 'node_type' | 'title'>): Node => ({
  user_id: 'u1',
  parent_id: null,
  description: '',
  sort_order: 'a0',
  start_date: null,
  due_date: null,
  estimate_minutes: null,
  completed_at: null,
  completion_disposition: null,
  completed_in_block_id: null, ref_number: null, template_id: null, template_number: null,
  habit_id: null,
  attributes: {},
  created_at: T0,
  updated_at: T0,
  deleted_at: null,
  ...SYNC_ROW_DEFAULTS,
  ...overrides,
});
const edge = (from: string, to: string): Edge =>
  ({ id: `${from}>${to}`, user_id: 'u1', predecessor_id: from, successor_id: to, edge_type: 'FS', lag_minutes: 0, created_at: T0, updated_at: T0, deleted_at: null, ...SYNC_ROW_DEFAULTS }) as unknown as Edge;

/** origin → decision → A: a1 → a2 ; B: b1, with a2 pointing back to the decision. */
function fixture(d: Partial<RoadmapDecision> = {}, archived: readonly string[] = []) {
  const decision: RoadmapDecision = {
    ...newDecision('d1', ['o']),
    question: 'Build or buy?',
    a: { label: 'Build', ids: ['a1'] },
    b: { label: 'Buy', ids: ['b1'] },
    backIds: ['a2'],
    ...d,
  };
  const v = node({ id: 'v', node_type: 'vision', title: 'Vision' });
  const r = node({ id: 'r', node_type: 'roadmap', parent_id: 'v', title: 'Plan', attributes: withRoadmapDecisions({}, [decision]) });
  const project = (id: string, sort: string) =>
    node({ id, node_type: 'project', parent_id: 'r', title: id, sort_order: sort, attributes: archived.includes(id) ? withProjectArchived({}, AT, decisionArchiver('d1')) : {} });
  const nodes = [
    v,
    r,
    project('o', 'a0'),
    project('a1', 'a1'),
    project('a2', 'a2'),
    project('b1', 'a3'),
    node({ id: 'tb', node_type: 'task', parent_id: 'b1', title: 'Call vendors' }),
    node({ id: 'ta', node_type: 'task', parent_id: 'a1', title: 'Spike' }),
  ];
  const tree = buildTreeIndex(nodes);
  return { tree, model: buildRoadmapModel(tree, [edge('a1', 'a2')], 'r')! };
}

describe('roadmap decisions — the model', () => {
  it('stands a decision one phase after its origin, and its paths one after it', () => {
    const { model } = fixture();
    const step = (id: string) => model.byId.get(id)!.step;
    expect(step('o')).toBe(0);
    expect(model.decisions[0]!.step).toBe(1);
    expect([step('a1'), step('b1'), step('a2')]).toEqual([2, 2, 3]);
  });

  it('makes both paths wait on it until it is decided', () => {
    const open = fixture().model;
    expect(open.byId.get('a1')!.state).toBe('blocked');
    expect(open.byId.get('a1')!.blockedByDecisions).toEqual(['d1']);
    expect(open.byId.get('b1')!.state).toBe('blocked');
    const decided = fixture({ chosen: 'a', decidedAt: AT, archivedIds: ['b1'] }, ['b1']).model;
    expect(decided.byId.get('a1')!.blockedByDecisions).toEqual([]);
    expect(decided.byId.get('a1')!.state).toBe('todo');
  });

  it('hides the path not taken: archived projects and their tasks leave the roadmap', () => {
    const { model } = fixture({ chosen: 'a', decidedAt: AT, archivedIds: ['b1'] }, ['b1']);
    expect(model.byId.has('b1')).toBe(false);
    expect(model.tree.byId.has('tb')).toBe(false);
    expect(model.tasks).toBe(1);
    expect(model.decisions[0]!.b.ids).toEqual([]);
  });
});

describe('roadmap decisions — the board', () => {
  it('places the diamond in its origin’s row, in its own column', () => {
    const { model } = fixture();
    const flow = buildFlow(model, []);
    const d = flow.decisionById.get('d1')!;
    expect(d.col).toBe(1);
    expect(d.x).toBe(S.X0 + flow.pitch);
    expect(d.lane).toBe(flow.byId.get('o')!.lane);
    expect(flow.maxStep).toBe(4);
  });

  it('draws the origin in, each path out and what points back', () => {
    const none = new Set<string>();
    const board = ({ model }: ReturnType<typeof fixture>) => placeBoard(planBoard(buildFlow(model, []), buildOpen(model, none, none, none), none, { fold: null }), undefined);
    expect(board(fixture()).decisionLines.map((l) => `${l.kind}:${l.projectId}`).sort()).toEqual(['a:a1', 'b:b1', 'back:a2', 'from:o']);
    // decided: the path not taken has no line
    const decided = board(fixture({ chosen: 'a', decidedAt: AT, archivedIds: ['b1'] }, ['b1']));
    expect(decided.decisionLines.map((l) => l.kind).sort()).toEqual(['a', 'back', 'from']);
  });

  it('meets the diamond at its points', () => {
    const p = decisionPorts({ x: 0, y: 0, w: 100, h: 60 });
    expect(p).toEqual({ in: { x: 0, y: 30 }, a: { x: 75, y: 15 }, b: { x: 75, y: 45 }, back: { x: 50, y: 60 } });
    const lines = decisionLines(fixture().model.decisions, () => ({ x: 200, y: 0, w: 100, h: 60 }), () => ({ x: 0, y: 0, w: 100, h: 60 }));
    expect(lines.find((l) => l.kind === 'from')!.d.startsWith('M 300 30')).toBe(true);
  });

  it('puts the diamond where it was dropped in Free flow, else near its Structured spot', () => {
    const { model } = fixture();
    expect(freeLayout(buildFlow(model, []), new Map()).dec.has('d1')).toBe(true);
    const moved = fixture({ x: 400, y: 120 }).model;
    expect(freeLayout(buildFlow(moved, []), new Map()).dec.get('d1')).toEqual({ x: 400, y: 120 });
  });
});

describe('roadmap decisions — the archive', () => {
  it('groups what a decision archived by the decision, with its tasks', () => {
    const { tree } = fixture({ chosen: 'a', decidedAt: AT, archivedIds: ['b1'] }, ['b1']);
    const groups = decisionArchiveGroups(tree);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ decisionId: 'd1', question: 'Build or buy?', path: 'Buy', archivedAt: AT });
    expect(groups[0]!.projects.map((p) => p.id)).toEqual(['b1']);
    expect(groups[0]!.tasks.map((t) => t.task.id)).toEqual(['tb']);
  });
});
