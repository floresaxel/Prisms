/**
 * Roadmap gates, project phases and the reading of blocker rules are kept between
 * questions, and `StatusIndex` changes its maps in place. So nothing kept may
 * outlive a change: after every effect the live index must answer as facts indexed
 * from scratch do, and as the plain walks in helpers/reference.ts do.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { BlockerRule, Edge, Node, ScheduleBlock, TimeEntry } from '../../src/domain/entities';
import type { JsonValue } from '../../src/domain/primitives';
import { ancestorsOf, buildTreeIndex, descendantsOf, findAncestor, subtreeOf } from '../../src/graph/tree';
import { buildEdgeIndex, topologicalOrder } from '../../src/graph/dag';
import { validateNodeMove } from '../../src/graph/hierarchy';
import { buildFactContext, type FactContext } from '../../src/status/context';
import { blockingMilestonesForProject, blockingMilestonesForTask, evaluateRoadmapMilestones } from '../../src/status/milestones';
import { projectPhase } from '../../src/status/phase';
import { evaluateBlockerRules, inScope } from '../../src/status/predicate';
import { StatusIndex, type StatusEffect } from '../../src/status/status-index';
import { isBlockedForAcceptance, taskStatus } from '../../src/status/status';
import { asEpochMillis, isoToEpochMillis } from '../../src/time/instant';
import { idOf, makeBlock, makeBlockerRule, makeEdge, makeEntry, makeNode, makeWeatherFact } from '../helpers/fixtures';
import { plainAncestors, plainGates, plainSubtree } from '../helpers/reference';

const NOW = isoToEpochMillis('2026-06-15T12:00:00.000Z');
const SETTINGS = { day_reset_hour: 4, timezone: 'UTC' };
const past = '2026-06-15T08:00:00.000Z';
const future = '2026-06-15T18:00:00.000Z';

const VISION = idOf(1);
const ROADMAPS = [idOf(2), idOf(3)];
const PROJECTS = [10, 11, 12, 13].map(idOf);
const GROUP = idOf(20);
const TASKS = Array.from({ length: 7 }, (_, i) => idOf(100 + i));
const PARENTS = [...PROJECTS, GROUP];
const ANY = [VISION, ...ROADMAPS, ...PROJECTS, GROUP, ...TASKS];

const milestonesArb: fc.Arbitrary<JsonValue> = fc
  .array(fc.record({ blocking: fc.boolean(), members: fc.subarray(PROJECTS), after: fc.subarray([...PROJECTS, 'm0', 'm1']) }), { maxLength: 2 })
  .map((ms) => ({ milestones: ms.map((m, i) => ({ id: `m${i}`, name: `M${i}`, blocking: m.blocking, projectIds: m.members, afterIds: m.after })) }));

const PREDICATES: JsonValue[] = [
  { fact: 'project.phase', op: 'eq', value: 'executing' },
  { not: { fact: 'project.phase', op: 'eq', value: 'idle' } },
  { fact: 'node.title', op: 'matches', value: '^t[0-3]' },
  { fact: 'node.title', op: 'matches', value: '(a+)+$' }, // refused: could run for ever
  { fact: 'node.title', op: 'matches', value: '(' }, // not a pattern
  { any: [{ fact: 'weather.rain', op: 'gt', value: 0.5 }, { fact: 'ancestor.type', op: 'eq', value: 'milestone' }] },
  { nonsense: true },
];

type Rows = { nodes: Node[]; edges: Edge[]; entries: TimeEntry[]; blocks: ScheduleBlock[]; rules: BlockerRule[]; rain: number };
type Change = (rows: Rows, fresh: () => string) => StatusEffect | null;

const update = (table: string, id: string, fields: Record<string, unknown>): StatusEffect => ({ table, op: 'update', row_id: id, fields });
const insert = (table: string, row: { id: string }): StatusEffect => ({ table, op: 'insert', row_id: row.id, fields: { ...row } });
const drop = (table: string, id: string): StatusEffect => ({ table, op: 'delete', row_id: id, fields: {} });
/** Changes one row of the plain facts (a new object, as a query hands out) and says so. */
const patch = (rows: Node[], id: string, fields: Partial<Node>): StatusEffect | null => {
  const i = rows.findIndex((n) => n.id === id);
  if (i < 0) return null;
  rows[i] = { ...rows[i]!, ...fields };
  return update('nodes', id, fields);
};

const changeArb: fc.Arbitrary<Change> = fc.oneof(
  fc.tuple(fc.constantFrom(...TASKS), fc.constantFrom(null, past), fc.constantFrom('completed' as const, 'obsolete' as const)).map(
    ([id, done, how]): Change => (r) => patch(r.nodes, id, { completed_at: done, completion_disposition: done ? how : null }),
  ),
  fc.tuple(fc.constantFrom(...ROADMAPS), milestonesArb).map(([id, attributes]): Change => (r) => patch(r.nodes, id, { attributes: attributes as Node['attributes'] })),
  fc.tuple(fc.constantFrom(...PROJECTS), fc.constantFrom(null, past, future)).map(
    ([id, at]): Change => (r) => patch(r.nodes, id, { attributes: at ? { reopened_at: at } : {} }),
  ),
  // moves: a task, a whole project, and anything anywhere (parent loops included)
  fc.tuple(fc.constantFrom(...TASKS), fc.constantFrom(...PARENTS)).map(([id, to]): Change => (r) => patch(r.nodes, id, { parent_id: to })),
  fc.tuple(fc.constantFrom(...PROJECTS), fc.constantFrom(...ROADMAPS), fc.constantFrom('a0', 'a5', 'a9')).map(
    ([id, to, sort]): Change => (r) => patch(r.nodes, id, { parent_id: to, sort_order: sort }),
  ),
  fc.tuple(fc.constantFrom(...ANY), fc.constantFrom(...ANY)).map(([id, to]): Change => (r) => patch(r.nodes, id, { parent_id: to })),
  fc.constantFrom(...ANY).map((id): Change => (r) => {
    if (!r.nodes.some((n) => n.id === id)) return null;
    r.nodes = r.nodes.filter((n) => n.id !== id);
    return drop('nodes', id);
  }),
  fc.constantFrom(...PARENTS).map((parent): Change => (r, fresh) => {
    const node = makeNode({ id: fresh(), node_type: 'task', parent_id: parent, title: 't new' });
    r.nodes.push(node);
    return insert('nodes', node);
  }),
  fc.tuple(fc.constantFrom(...ANY, ...PROJECTS, ...PROJECTS), fc.constantFrom(...ANY, ...PROJECTS, ...PROJECTS), fc.constantFrom('FS' as const, 'SS' as const, 'FF' as const)).map(
    ([a, b, type]): Change => (r, fresh) => {
      const edge = makeEdge({ id: fresh(), predecessor_id: a, successor_id: b, edge_type: type });
      r.edges.push(edge);
      return insert('edges', edge);
    },
  ),
  fc.constant<Change>((r) => {
    const edge = r.edges.pop();
    return edge ? drop('edges', edge.id) : null;
  }),
  fc.tuple(fc.constantFrom(...TASKS), fc.constantFrom(null, past)).map(([task, end]): Change => (r, fresh) => {
    const entry = makeEntry({ id: fresh(), task_id: task, started_at: '2026-06-15T07:00:00.000Z', ended_at: end });
    r.entries.push(entry);
    return insert('time_entries', entry);
  }),
  fc.constant<Change>((r) => {
    const entry = r.entries.pop();
    return entry ? drop('time_entries', entry.id) : null;
  }),
  fc.constantFrom(...TASKS).map((task): Change => (r, fresh) => {
    const block = makeBlock({ id: fresh(), task_id: task, starts_at: past, ends_at: future });
    r.blocks.push(block);
    return insert('schedule_blocks', block);
  }),
  fc.tuple(fc.constantFrom(...PREDICATES), fc.constantFrom<JsonValue>({}, { subtree_of: PROJECTS[0]! }, { node_types: ['project'] }, { odd: 1 })).map(
    ([predicate, scope]): Change => (r) => {
      const rule = makeBlockerRule({ id: idOf(900), predicate, scope: scope as BlockerRule['scope'] });
      const op = r.rules.length ? 'update' : 'insert';
      r.rules = [rule];
      return { table: 'blocker_rules', op, row_id: rule.id, fields: { ...rule } };
    },
  ),
  fc.constantFrom(0.1, 0.9).map((rain): Change => (r) => {
    r.rain = rain;
    return insert('external_facts', weather(rain));
  }),
);

const weather = (rain: number) => makeWeatherFact({ id: idOf(950), key: 'town/2026-06-15', payload: { rain } });

const start = (): Rows => ({
  nodes: [
    makeNode({ id: VISION, node_type: 'vision' }),
    ...ROADMAPS.map((id, i) =>
      makeNode({ id, node_type: 'roadmap', parent_id: VISION, attributes: i === 0 ? { milestones: [{ id: 'm0', name: 'M0', blocking: true, projectIds: [PROJECTS[0]!], afterIds: [PROJECTS[1]!] }] } : {} }),
    ),
    ...PROJECTS.map((id, i) => makeNode({ id, node_type: 'project', parent_id: ROADMAPS[i === 3 ? 1 : 0]!, sort_order: `a${i}` })),
    makeNode({ id: GROUP, node_type: 'milestone', parent_id: PROJECTS[1]! }),
    ...TASKS.map((id, i) => makeNode({ id, node_type: 'task', title: `t${i}`, parent_id: PARENTS[i % PARENTS.length]!, sort_order: `a${i}` })),
  ],
  edges: [],
  entries: [],
  blocks: [],
  rules: [],
  rain: 0.1,
});
const factRows = (r: Rows) => ({
  nodes: r.nodes, edges: r.edges, time_entries: r.entries, schedule_blocks: r.blocks, blocker_rules: r.rules, external_facts: [weather(r.rain)], user_settings: SETTINGS,
});

/** Everything the app asks of a context, for every node of it. */
function answers(ctx: FactContext) {
  const out: Record<string, unknown> = {};
  for (const node of [...ctx.tree.byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (node.node_type === 'task') {
      const rules = evaluateBlockerRules(node, ctx, NOW);
      out[node.id] = [
        taskStatus(node, ctx, NOW), isBlockedForAcceptance(node, ctx, NOW), blockingMilestonesForTask(node, ctx.tree, ctx.edgeIndex),
        rules.blocked, rules.blockedBy.length, rules.unverified.length,
      ];
    } else if (node.node_type === 'project') {
      out[node.id] = [
        projectPhase(node.id, ctx, NOW), projectPhase(node.id, ctx, asEpochMillis(NOW + 12 * 3_600_000)), blockingMilestonesForProject(ctx.tree, ctx.edgeIndex, node.id),
      ];
    }
  }
  return out;
}

/** Asked on its own, over and over at one instant: what is kept of it holds until the facts change. */
const phases = (ctx: FactContext) => PROJECTS.map((id) => projectPhase(id, ctx, NOW));

describe('nothing kept outlives a change to the index', () => {
  it('after every effect: as from scratch, as the plain walk, and with a new object for each changed node', () => {
    fc.assert(
      fc.property(fc.array(fc.array(changeArb, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 12 }), (batches) => {
        const rows = start();
        let n = 5_000;
        const fresh = () => idOf((n += 1));
        const tracked = new StatusIndex(factRows(rows), NOW);
        const live = new StatusIndex(factRows(rows), NOW, undefined, { trackStatus: false, reportTouched: false });
        const first = live.freshView(); // (a view stays live: it reads the same maps)
        answers(first); // so there is something kept
        phases(first);

        for (const batch of batches) {
          const before = new Map([...live.freshView().tree.byId].map(([id, node]) => [id, { node, was: JSON.stringify(node) }]));
          const effects = batch.map((change) => change(rows, fresh)).filter((e) => e !== null);
          const touched = tracked.apply(effects);
          expect(live.apply(effects)).toEqual({ changed: [], recomputed: [] });
          expect(touched.changed.every((id) => tracked.statusOf(id) === undefined || touched.recomputed.includes(id))).toBe(true);

          const view = live.freshView();
          const scratch = buildFactContext(factRows(rows));
          expect(phases(first)).toEqual(phases(scratch));
          expect(answers(view)).toEqual(answers(scratch));
          expect(answers(first)).toEqual(answers(scratch));
          phases(first);
          expect(view.tree.childrenByParent.size).toBe(scratch.tree.childrenByParent.size);
          for (const [parent, children] of scratch.tree.childrenByParent) {
            expect(view.tree.childrenByParent.get(parent)?.map((c) => c.id)).toEqual(children.map((c) => c.id));
          }
          for (const [id, node] of view.tree.byId) {
            // one object per node, wherever the index holds it; never written to once handed out
            expect(view.tree.childrenByParent.get(node.parent_id)!.filter((c) => c === node)).toHaveLength(1);
            const old = before.get(id);
            if (old?.node === node) expect(JSON.stringify(node)).toBe(old.was);
            else if (old) expect(JSON.stringify(old.node)).toBe(old.was);
          }

          for (const roadmap of ROADMAPS.map((id) => view.tree.byId.get(id))) {
            if (!roadmap) continue;
            const plain = plainGates(view.tree, view.edgeIndex, roadmap);
            for (const id of PROJECTS) {
              if (view.tree.byId.get(id)?.parent_id !== roadmap.id) continue;
              expect(blockingMilestonesForProject(view.tree, view.edgeIndex, id)).toEqual(plain.get(id) ?? []);
            }
            expect([...evaluateRoadmapMilestones(view.tree, view.edgeIndex, roadmap).blockingByProjectId].sort()).toEqual([...plain].sort());
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it('a roadmap caught in a parent loop gates what the plain walk says it does', () => {
    const projects = [10, 11, 12, 13].map(idOf);
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...projects), { minLength: 5, maxLength: 5 }), milestonesArb, fc.boolean(),
        fc.array(fc.tuple(fc.constantFrom(...ANY), fc.constantFrom(...ANY)), { maxLength: 8 }),
        (homes, attributes, loop, links) => {
          const tasks = homes.map((parent, i) => makeNode({ id: TASKS[i]!, node_type: 'task', parent_id: parent }));
          const tree = buildTreeIndex([
            makeNode({ id: ROADMAPS[0]!, node_type: 'roadmap', parent_id: loop ? TASKS[0]! : null, attributes: attributes as Node['attributes'] }),
            ...projects.map((id, i) => makeNode({ id, node_type: 'project', parent_id: ROADMAPS[0]!, sort_order: `a${i}` })),
            ...tasks,
          ]);
          const edges = buildEdgeIndex(links.map(([a, b], i) => makeEdge({ id: idOf(300 + i), predecessor_id: a, successor_id: b })));
          const roadmap = tree.byId.get(ROADMAPS[0]!)!;
          expect([...evaluateRoadmapMilestones(tree, edges, roadmap).blockingByProjectId].sort()).toEqual([...plainGates(tree, edges, roadmap)].sort());
        },
      ),
      { numRuns: 400 },
    );
  });

  it('one check-off frees everything that waited on the milestone, and unchecking holds it back again', () => {
    const rows = start();
    const index = new StatusIndex(factRows(rows), NOW);
    const [first, second, , , , sixth] = TASKS as [string, string, string, string, string, string];
    expect(index.statusOf(second)).toBe('blocked');
    const check = (done: string | null) => [first, sixth].map((id) => update('nodes', id, { completed_at: done, completion_disposition: done ? 'completed' : null }));
    index.apply(check(past)); // both tasks of the member project
    expect(index.statusOf(second)).toBe('available');
    index.apply(check(null));
    expect(index.statusOf(second)).toBe('blocked');
  });

  it('view-only without the report still tells unknown rows from known ones, and reports by default', () => {
    const rows = start();
    const quiet = new StatusIndex(factRows(rows), NOW, undefined, { trackStatus: false, reportTouched: false });
    const telling = new StatusIndex(factRows(rows), NOW, undefined, { trackStatus: false });
    // (statuses need the touched tasks: asking for them wins)
    const tracking = new StatusIndex(factRows(rows), NOW, undefined, { reportTouched: false });
    const effects = [update('nodes', TASKS[0]!, { completed_at: past }), update('nodes', idOf(4_242), { title: 'who?' })];
    expect(quiet.apply(effects).recomputed).toEqual([]);
    expect(telling.apply(effects).recomputed).toEqual(tracking.apply(effects).recomputed);
    expect(tracking.statusOf(TASKS[0]!)).toBe('done');
    expect(quiet.skippedUnknownUpdates).toBe(1);
  });

  it('two rows with one id: the last is the node, as an index from scratch has it', () => {
    const rows = start();
    rows.nodes.push(makeNode({ id: TASKS[0]!, node_type: 'task', title: 'again', parent_id: PROJECTS[2]! }));
    const view = new StatusIndex(factRows(rows), NOW, undefined, { trackStatus: false }).freshView();
    const scratch = buildTreeIndex(rows.nodes);
    for (const id of [...PROJECTS, GROUP]) expect(subtreeOf(view.tree, id)).toEqual(subtreeOf(scratch, id));
  });
});

describe('a blocker rule is read once, and read again when it changes', () => {
  const task = makeNode({ id: idOf(100), node_type: 'task', title: 'Paint' });
  const ctx = (rule: BlockerRule) => buildFactContext({ nodes: [task], blocker_rules: [rule], user_settings: SETTINGS });

  it('the same row with other JSON on it is another rule', () => {
    const rule = { ...makeBlockerRule({ id: idOf(900), predicate: { fact: 'node.title', op: 'matches', value: 'paint' } }) };
    expect(evaluateBlockerRules(task, ctx(rule), NOW).blocked).toBe(true);
    expect(evaluateBlockerRules(task, ctx(rule), NOW).blocked).toBe(true); // (a kept regex must not remember where it was)
    rule.predicate = { fact: 'node.title', op: 'matches', value: 'sand' };
    expect(evaluateBlockerRules(task, ctx(rule), NOW)).toEqual({ blocked: false, blockedBy: [], unverified: [] });
    rule.scope = { node_types: ['project'] };
    rule.predicate = { all: [] };
    expect(evaluateBlockerRules(task, ctx(rule), NOW).blocked).toBe(false);
  });

  it('a pattern that is refused or invalid stays unverified however often it is asked', () => {
    for (const value of ['(a+)+$', '(', 'x'.repeat(201)]) {
      const facts = ctx(makeBlockerRule({ id: idOf(900), predicate: { fact: 'node.title', op: 'matches', value } }));
      for (let i = 0; i < 2; i += 1) expect(evaluateBlockerRules(task, facts, NOW).unverified).toHaveLength(1);
    }
  });

  it('a malformed scope applies to nothing', () => {
    expect(inScope({ odd: 1 }, task, ctx(makeBlockerRule({ id: idOf(900), predicate: { all: [] } })))).toBe(false);
  });
});

describe('walks over a tree that may hold parent loops', () => {
  /** Every node under any other: long chains and loops of every shape. */
  const worldArb = fc
    .array(fc.record({ parent: fc.option(fc.integer({ min: 0, max: 24 }), { nil: null }), sort: fc.integer({ min: 0, max: 3 }), type: fc.constantFrom('task' as const, 'project' as const, 'roadmap' as const) }), { minLength: 1, maxLength: 25 })
    .map((xs) => xs.map((x, i) => makeNode({ id: idOf(i), node_type: x.type, parent_id: x.parent === null ? null : idOf(x.parent), sort_order: `a${x.sort}` })));

  it('ancestors, the nearest that fits, subtrees and the move check', () => {
    fc.assert(
      fc.property(worldArb, (nodes) => {
        const tree = buildTreeIndex(nodes);
        for (const { id } of nodes) {
          const above = plainAncestors(tree, id);
          expect(ancestorsOf(tree, id)).toEqual(above);
          expect(findAncestor(tree, id, (n) => n.node_type === 'roadmap')).toBe(above.find((n) => n.node_type === 'roadmap'));
          const below = plainSubtree(tree, id);
          expect(subtreeOf(tree, id)).toEqual(below);
          expect(descendantsOf(tree, id)).toEqual(below.slice(1));
          for (const to of nodes.slice(0, 5)) {
            const refused = validateNodeMove(tree, id, to.id);
            if (below.some((n) => n.id === to.id)) expect(refused.ok).toBe(false);
          }
        }
        expect([subtreeOf(tree, idOf(999)), descendantsOf(tree, idOf(999)), ancestorsOf(tree, idOf(999))]).toEqual([[], [], []]);
      }),
      { numRuns: 200 },
    );
  });

  it('a chain longer than any real tree, ending in a loop', () => {
    const nodes = Array.from({ length: 60 }, (_, i) => makeNode({ id: idOf(i), node_type: 'task', parent_id: idOf(i === 59 ? 30 : i + 1) }));
    const tree = buildTreeIndex(nodes);
    expect(ancestorsOf(tree, idOf(0))).toEqual(plainAncestors(tree, idOf(0)));
    expect(ancestorsOf(tree, idOf(40))).toEqual(plainAncestors(tree, idOf(40)));
    expect(blockingMilestonesForTask(nodes[0]!, tree, buildEdgeIndex([]))).toEqual([]);
  });

  it('a topological order takes the smallest ready id each time, and names what a circle holds up', () => {
    const linkArb = fc.array(fc.tuple(fc.integer({ min: 0, max: 9 }), fc.integer({ min: 0, max: 9 })), { maxLength: 14 });
    fc.assert(
      fc.property(linkArb, (links) => {
        const ids = Array.from({ length: 10 }, (_, i) => idOf(i));
        const edges = buildEdgeIndex(links.map(([a, b], i) => makeEdge({ id: idOf(100 + i), predecessor_id: idOf(a), successor_id: idOf(b) })));
        const left = [...ids];
        const order: string[] = [];
        for (let next; (next = left.find((id) => links.every(([a, b]) => idOf(b) !== id || order.includes(idOf(a))))); ) {
          order.push(next);
          left.splice(left.indexOf(next), 1);
        }
        const got = topologicalOrder(edges, ids);
        if (left.length === 0) expect(got).toEqual({ ok: true, value: order });
        else expect(got.ok ? null : got.error.details).toEqual({ unresolved: left });
      }),
    );
  });
});
