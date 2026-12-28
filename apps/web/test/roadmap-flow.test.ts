/**
 * Plan › Roadmap › Flow, without a DOM: what lives in attributes, the
 * structured layout (a row per outcome, a column per step), the gaps between a
 * roadmap and its vision, the longest chain, and the free-flow layout.
 */
import { buildTreeIndex, type Edge, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import {
  BAND_DROP,
  buildFlow,
  CHEVRON,
  chevronsAlong,
  criticalPath,
  curve,
  F,
  freeLayout,
  NONE_LANE,
  O,
  reaches,
  readCritical,
  readExtras,
  readOutcomes,
  S,
  spotIn,
  tidyPositions,
  withCritical,
  withExtras,
  withOutcomes,
  type FlowOutcome,
} from '../src/roadmap-flow';
import { placeBoard, planBoard } from '../src/roadmap-board';
import { buildRoadmapModel } from '../src/roadmap-model';
import { buildOpen, OPEN } from '../src/roadmap-open';

import { stretches } from './util/board-fixture';

import { roadmapFixture } from './util/roadmap-fixture';

const OUTCOMES: FlowOutcome[] = [
  { id: 'o-draft', name: 'Draft', statement: 'A full draft exists', measure: '' },
  { id: 'o-feedback', name: 'Feedback', statement: 'Readers have been through it', measure: '' },
  { id: 'o-cover', name: 'Cover', statement: 'A cover people pick up', measure: '' },
];

const NONE: ReadonlySet<string> = new Set();
type FlowArgs = readonly [Parameters<typeof buildFlow>[0], ReturnType<typeof buildFlow>];
const shutPlan = (...[model, flow]: FlowArgs) => planBoard(flow, buildOpen(model, NONE, NONE, NONE), NONE, { fold: null });
/** The Structured board of `flow` with nothing open and nothing folded. */
const shutBoard = (...args: FlowArgs) => placeBoard(shutPlan(...args), undefined);

/** The novel roadmap, with Research + Draft delivering Draft, Beta + Final delivering Feedback. */
function setup(outcomes: readonly FlowOutcome[] = OUTCOMES, deliver = true) {
  const fx = roadmapFixture();
  const { ids } = fx;
  const assign = new Map<string, string>(
    deliver
      ? [
          [ids.p1.id, 'o-draft'],
          [ids.p2.id, 'o-draft'],
          [ids.p4.id, 'o-feedback'],
          [ids.p5.id, 'o-feedback'],
        ]
      : [],
  );
  const rows: Node[] = fx.rows.map((r) => (assign.has(r.id) ? { ...r, attributes: { outcome_id: assign.get(r.id)! } } : r));
  const tree = buildTreeIndex(rows);
  const model = buildRoadmapModel(tree, fx.edges, ids.r.id)!;
  return { ids, model, flow: buildFlow(model, outcomes) };
}

describe('what lives in attributes', () => {
  it('reads outcomes defensively and writes them back beside every other key', () => {
    const attrs = {
      color: 'blue',
      outcomes: [
        { id: 'a', name: 'A', statement: 'Is true', measure: 'Count', x: 40.4, y: 80 },
        { id: 'a', name: 'dup' }, // same id twice: the first wins
        { name: 'no id' },
        'junk',
        { id: 'b', name: 7, statement: null },
      ],
    };
    const read = readOutcomes(attrs);
    expect(read).toEqual([
      { id: 'a', name: 'A', statement: 'Is true', measure: 'Count', x: 40.4, y: 80 },
      { id: 'b', name: '', statement: '', measure: '' },
    ]);
    const written = withOutcomes(attrs, read);
    expect(written['color']).toBe('blue');
    expect(written['outcomes']).toEqual([
      { id: 'a', name: 'A', statement: 'Is true', measure: 'Count', x: 40, y: 80 },
      { id: 'b', name: '', statement: '', measure: '' },
    ]);
    expect(readOutcomes({})).toEqual([]);
    expect(readOutcomes(null)).toEqual([]);
  });

  it('reads and edits a project’s extras without touching anything else', () => {
    expect(readExtras({})).toEqual({ outcomeId: null, doneWhen: '', size: null });
    expect(readExtras({ outcome_id: 'o1', done_when: 'Shipped', size: 'L' })).toEqual({ outcomeId: 'o1', doneWhen: 'Shipped', size: 'L' });
    expect(readExtras({ size: 'XL' }).size).toBeNull();
    const a = withExtras({ keep: 1 }, { outcomeId: 'o1', size: 'S' });
    expect(a).toEqual({ keep: 1, outcome_id: 'o1', size: 'S' });
    expect(withExtras(a, { outcomeId: null, doneWhen: '' })).toEqual({ keep: 1, size: 'S' });
  });
});

describe('a project into its outcome', () => {
  it('runs one continuous line with chevrons riding it, pointing the way it goes, and an arrowhead', () => {
    const { flow, model } = setup();
    const decor = shutBoard(model, flow).decor(0);
    const lines = decor.filter((d) => d.from);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) {
      expect(l.head).toBeTruthy();
      expect(l.chev).toBeDefined(); // empty on a run too short to carry one
    }
    expect(lines.some((l) => l.chev)).toBe(true);
    // the outcome → vision arrows have none
    expect(decor.filter((d) => !d.from).every((d) => d.chev === undefined)).toBe(true);
  });

  it('spaces the chevrons evenly along a straight run, clear of both ends, tips forward', () => {
    const k = curve(0, 0, 208, 0); // a level line: the curve ends at 200, the head at 208
    const marks = chevronsAlong(k.pts).match(/M [^M]+/g)!.map((m) => m.trim().split(/[ML ]+/).filter(Boolean).map(Number));
    expect(marks.length).toBe(Math.floor((200 - 20) / CHEVRON.GAP) + 1);
    const tips = marks.map((m) => m[2]!);
    for (let i = 1; i < tips.length; i++) expect(tips[i]! - tips[i - 1]!).toBeCloseTo(CHEVRON.GAP, 0);
    expect(tips[0]).toBeGreaterThan(10);
    expect(tips[tips.length - 1]).toBeLessThan(200 - 5);
    // each is a `>`: its tip ahead of its two arms, the arms either side of the line
    for (const [ax, ay, tx, ty, bx, by] of marks) {
      expect(tx).toBeGreaterThan(ax!);
      expect(tx).toBeGreaterThan(bx!);
      expect(ty).toBeCloseTo(0, 5);
      expect(Math.sign(ay!)).toBe(-Math.sign(by!));
    }
    expect(chevronsAlong([0, 0, 6, 0, 12, 0, 18, 0])).toBe(''); // an 18px run: too short for any
  });

  it('never points a chevron backwards on a short run', () => {
    // a short run whose handles cross doubles back: none of its chevrons point backwards
    for (const run of [30, 40, 50]) {
      const back = chevronsAlong(curve(0, 0, run + 8, 0).pts).match(/M [^M]+/g) ?? [];
      for (const m of back) {
        const [ax, , tx] = m.trim().split(/[ML ]+/).filter(Boolean).map(Number);
        expect(tx).toBeGreaterThan(ax!);
      }
    }
  });
});

describe('the critical path', () => {
  /** The novel roadmap with `flag` projects flagged critical (outcomes as `setup` assigns them). */
  function flagged(flag: readonly ('p1' | 'p2' | 'p3' | 'p4' | 'p5')[], outcomes: readonly FlowOutcome[] = OUTCOMES) {
    const fx = roadmapFixture();
    const { ids } = fx;
    const assign = new Map<string, string>([
      [ids.p1.id, 'o-draft'],
      [ids.p2.id, 'o-draft'],
      [ids.p4.id, 'o-feedback'],
      [ids.p5.id, 'o-feedback'],
    ]);
    const crit = new Set(flag.map((k) => ids[k].id));
    const rows: Node[] = fx.rows.map((r) => {
      let attributes = r.attributes as Record<string, unknown>;
      if (assign.has(r.id)) attributes = { ...attributes, outcome_id: assign.get(r.id)! };
      if (crit.has(r.id)) attributes = withCritical(attributes, true);
      return attributes === r.attributes ? r : { ...r, attributes };
    });
    const model = buildRoadmapModel(buildTreeIndex(rows), fx.edges, ids.r.id)!;
    return { ids, flow: buildFlow(model, outcomes) };
  }
  const key = (a: { id: string }, b: { id: string }) => `${a.id}>${b.id}`;

  it('reads and writes the flags beside every other key', () => {
    expect(readCritical({ critical: true })).toBe(true);
    expect(readCritical({ critical: 'yes' })).toBe(false);
    expect(readCritical(null)).toBe(false);
    const on = withCritical({ keep: 1 }, true);
    expect(on).toEqual({ keep: 1, critical: true });
    expect(withCritical(on, false)).toEqual({ keep: 1 });
    const outs = readOutcomes({ outcomes: [{ id: 'a', name: 'A', critical: true }, { id: 'b', name: 'B', critical: 'no' }] });
    expect(outs.map((o) => o.critical)).toEqual([true, undefined]);
    expect(withOutcomes({}, [...outs, { ...outs[0]!, id: 'c', critical: false }])['outcomes']).toEqual([
      { id: 'a', name: 'A', statement: '', measure: '', critical: true },
      { id: 'b', name: 'B', statement: '', measure: '' },
      { id: 'c', name: 'A', statement: '', measure: '' },
    ]);
  });

  it('lights nothing until something is flagged', () => {
    const { flow } = flagged([]);
    expect(flow.crit.cards.size).toBe(0);
    expect(flow.crit.links.size).toBe(0);
    expect(flow.crit.outcomes.size).toBe(0);
  });

  it('lights a flagged project and everything before it, never what comes after', () => {
    const { ids, flow } = flagged(['p4']);
    expect(flow.byId.get(ids.p4.id)!.critical).toBe(true);
    expect([...flow.crit.flagged]).toEqual([ids.p4.id]);
    // Beta readers waits on Draft act two and Revise act one, which both wait on Research
    expect(new Set(flow.crit.cards)).toEqual(new Set([ids.p4.id, ids.p2.id, ids.p3.id, ids.p1.id]));
    expect(new Set(flow.crit.links)).toEqual(new Set([key(ids.p2, ids.p4), key(ids.p3, ids.p4), key(ids.p1, ids.p2), key(ids.p1, ids.p3)]));
    expect(flow.crit.cards.has(ids.p5.id)).toBe(false); // Final draft comes after
    expect(flow.crit.links.has(key(ids.p4, ids.p5))).toBe(false);
  });

  it('lights a flagged outcome, what delivers it and all they wait on', () => {
    const { ids, flow } = flagged([], OUTCOMES.map((o) => (o.id === 'o-draft' ? { ...o, critical: true } : o)));
    expect([...flow.crit.outcomes]).toEqual(['o-draft']);
    expect(flow.crit.flagged.size).toBe(0);
    expect(new Set(flow.crit.cards)).toEqual(new Set([ids.p1.id, ids.p2.id]));
    expect([...flow.crit.links]).toEqual([key(ids.p1, ids.p2)]);
    // the arrows into the flagged outcome, and its arrow into the vision, are the ones that glow
    expect(flow.caps.filter((c) => flow.crit.outcomes.has(c.outcome.id)).map((c) => c.outcome.id)).toEqual(['o-draft']);
  });

  it('works out the same from a bare list of links', () => {
    const p = (id: string, critical = false, outcomeId: string | null = null) => ({ id, critical, outcomeId });
    const links = [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'x', to: 'c' },
      { from: 'c', to: 'd' },
      { from: 'b', to: 'a' }, // a loop does not run forever
    ];
    const crit = criticalPath(links, [p('a'), p('b'), p('c', true), p('d'), p('x')], []);
    expect(new Set(crit.cards)).toEqual(new Set(['a', 'b', 'c', 'x']));
    expect(new Set(crit.links)).toEqual(new Set(['a>b', 'b>c', 'x>c', 'b>a']));
  });
});

describe('the structured layout', () => {
  it('makes a row per outcome, in order, then one for projects that deliver none', () => {
    const { flow } = setup();
    expect(flow.lanes.map((l) => l.id)).toEqual(['o-draft', 'o-feedback', 'o-cover', NONE_LANE]);
    const lane = (id: string) => flow.lanes.find((l) => l.id === id)!.members.map((c) => c.title);
    expect(lane('o-draft')).toEqual(['Research', 'Draft act two']);
    expect(lane('o-feedback')).toEqual(['Beta readers', 'Final draft']);
    expect(lane('o-cover')).toEqual([]);
    expect(lane(NONE_LANE)).toEqual(['Revise act one', 'Writing habit', 'Cover ideas']);
  });

  it('puts each project in the column of its step, worked out from the links', () => {
    const { flow, ids } = setup();
    const c = (id: string) => flow.byId.get(id)!;
    expect([c(ids.p1.id).step, c(ids.p2.id).step, c(ids.p4.id).step, c(ids.p5.id).step]).toEqual([1, 2, 3, 4]);
    expect(c(ids.p6.id).step).toBeNull(); // nothing links it: any time, first column
    expect(c(ids.p6.id).col).toBe(0);
    expect(c(ids.p2.id).x).toBe(S.X0 + S.PITCH);
    expect(flow.maxStep).toBe(4);
    // two projects in the same column of one row stack: both "any time" ones
    expect(c(ids.p6.id).row).toBe(0);
    expect(c(ids.p7.id).row).toBe(1);
    expect(c(ids.p7.id).y).toBe(c(ids.p6.id).y + S.ROW);
  });

  it('routes one path per link, and caps each outcome row', () => {
    const { flow, model } = setup();
    const b = shutBoard(model, flow);
    expect(b.lines).toHaveLength(flow.links.length);
    for (const r of b.lines) expect(r.d.startsWith('M ')).toBe(true);
    expect(flow.caps.map((c) => [c.outcome.id, c.count, c.done])).toEqual([
      ['o-draft', 2, 1],
      ['o-feedback', 2, 0],
      ['o-cover', 0, 0],
    ]);
    expect(b.capX).toBeGreaterThan(Math.max(...b.cards.map((c) => c.x + c.w)));
    expect(b.thX).toBeGreaterThan(b.capX);
  });

  it('weighs what is behind each project link', () => {
    const { model, flow } = setup();
    expect(flow.bundles.map((b) => b.project)).toEqual(model.links);
    expect(flow.bundles.map((b) => b.edges.length)).toEqual(model.links.map(() => 1));
  });
  it('lists the gaps between the roadmap and its vision', () => {
    const { flow } = setup();
    expect(flow.gaps.map((g) => g.text)).toEqual([
      '“A cover people pick up” has nothing delivering it',
      '“Revise act one” doesn’t deliver an outcome',
      '“Writing habit” doesn’t deliver an outcome',
      '“Cover ideas” doesn’t deliver an outcome',
    ]);
  });

  it('with no outcomes yet, shows one plain row and no gaps', () => {
    const { flow } = setup([], false);
    expect(flow.lanes.map((l) => l.id)).toEqual([NONE_LANE]);
    expect(flow.gaps).toEqual([]);
    expect(flow.caps).toEqual([]);
  });

  it('ignores an outcome a project names that no longer exists', () => {
    const { flow, ids } = setup(OUTCOMES.filter((o) => o.id !== 'o-feedback'));
    expect(flow.byId.get(ids.p4.id)!.outcomeId).toBeNull();
    expect(flow.byId.get(ids.p4.id)!.extras.outcomeId).toBe('o-feedback'); // still stored
  });

  it('knows who leads to an outcome, through the links', () => {
    const { flow, ids } = setup();
    expect(flow.byId.get(ids.p3.id)!.leads).toBe(true); // no outcome, but Beta readers waits on it
    expect(flow.byId.get(ids.p6.id)!.leads).toBe(false); // linked to nothing
  });

  it('marks the longest chain', () => {
    const { flow, ids } = setup();
    expect([...flow.onChain].sort()).toEqual([ids.p1.id, ids.p2.id, ids.p3.id, ids.p4.id, ids.p5.id].sort());
    expect(flow.chainLinks.has(`${ids.p4.id}>${ids.p5.id}`)).toBe(true);
  });
});

describe('a card opened in place', () => {
  type Fixture = ReturnType<typeof roadmapFixture>;
  /** The board with everything in one lane (or in `lanes`, by outcome), closed and then with `open` open. */
  function board(
    open: (ids: Fixture['ids']) => readonly Node[],
    {
      lanes,
      grow = () => [],
      t = () => 1,
    }: {
      lanes?: (ids: Fixture['ids']) => readonly (readonly Node[])[];
      grow?: (fx: Fixture) => Edge[];
      /** How far open each one is, part-way through opening or closing. */
      t?: (n: Node) => number;
    } = {},
  ) {
    const fx = roadmapFixture();
    const { ids } = fx;
    const extra = grow(fx);
    const groups = lanes?.(ids) ?? [];
    const outcomes = groups.map((_, i): FlowOutcome => ({ id: `o${i}`, name: `O${i}`, statement: '', measure: '' }));
    const rows = fx.rows.map((r) => {
      const i = groups.findIndex((g) => g.some((p) => p.id === r.id));
      return i < 0 ? r : { ...r, attributes: { outcome_id: `o${i}` } };
    });
    const model = buildRoadmapModel(buildTreeIndex(rows), [...fx.edges, ...extra], ids.r.id)!;
    const set = new Set(open(ids).map((n) => n.id));
    const whole = buildFlow(model, outcomes);
    const shut = shutBoard(model, whole);
    const flow = placeBoard(planBoard(whole, buildOpen(model, set, set, new Set()), set, { fold: null, base: shutPlan(model, whole) }), new Map(open(ids).map((n) => [n.id, t(n)])));
    const route = (from: Node, to: Node) => flow.lines.find((r) => r.key === `${from.id}>${to.id}`)!;
    const at = (n: Node) => flow.byId.get(n.id)!;
    return { ids, shut, flow, route, at };
  }
  const pushed = (b: ReturnType<typeof board>) => new Map(b.flow.cards.map((c) => [c.id, c.y - b.shut.byId.get(c.id)!.y]));

  it('is as tall as its rows, under a header that stays put', () => {
    const { ids, at, shut } = board((x) => [x.p3, x.m1]);
    const c = at(ids.p3);
    expect(c.rows.map((r) => r.id)).toEqual([ids.m1.id, ids.t6.id, ids.t5.id, ids.t7.id]);
    expect(c.h).toBe(S.H + OPEN.PAD + 4 * OPEN.ROW_H);
    expect(c.rows.map((r) => r.y)).toEqual([0, 1, 2, 3].map((i) => S.H + OPEN.PAD / 2 + i * OPEN.ROW_H));
    expect(c.cy).toBe(c.y + S.H / 2);
    expect(c.y).toBe(shut.byId.get(ids.p3.id)!.y);
  });

  it('pushes the rest of its lane and every lane below down, and nothing sideways', () => {
    // lane 1: Research over Cover ideas (both first column), Draft beside Research; what they lead to above, the habit below
    const b = board((x) => [x.p2], { lanes: (x) => [[x.p3, x.p4, x.p5], [x.p1, x.p7, x.p2], [x.p6]] });
    const { ids, at, shut, flow } = b;
    const grew = at(ids.p2).h - S.H;
    expect(grew).toBe(OPEN.PAD + 3 * OPEN.ROW_H);
    const by = pushed(b);
    expect([by.get(ids.p1.id), by.get(ids.p2.id)]).toEqual([0, 0]); // the opened card's own row stays
    expect(by.get(ids.p7.id)).toBe(grew); // the next row of its lane
    expect(by.get(ids.p6.id)).toBe(grew); // the lane below
    for (const p of [ids.p3, ids.p4, ids.p5]) expect(by.get(p.id)).toBe(0); // the one above
    expect(flow.cards.map((c) => c.x)).toEqual(shut.cards.map((c) => c.x));
    expect(flow.boardH).toBe(shut.boardH + grew);
    expect([flow.boardW, flow.capX, flow.thX]).toEqual([shut.boardW, shut.capX, shut.thX]);
    // only the opened card is taller; its neighbour keeps its own height
    expect(flow.cards.filter((c) => c.h > S.H).map((c) => c.id)).toEqual([ids.p2.id]);
  });

  it('two open side by side push by the taller one only', () => {
    const b = board((x) => [x.p1, x.p2], { lanes: (x) => [[x.p3, x.p4, x.p5], [x.p1, x.p7, x.p2]] });
    expect(pushed(b).get(b.ids.p7.id)).toBe(b.at(b.ids.p2).h - S.H);
  });

  it('opens nothing for a project with nothing in it', () => {
    const { ids, at, flow, shut } = board((x) => [x.p7]);
    expect(at(ids.p7).h).toBe(S.H);
    expect(flow.boardH).toBe(shut.boardH);
  });

  const startOf = (d: string) => d.split(' ').slice(1, 3).map(Number) as [number, number];
  const endOf = (d: string) => d.split(' ').slice(-2).map(Number) as [number, number];

  it('keeps a link between two headers in one row level: one straight line, edge to edge', () => {
    const { ids, route, at } = board((x) => [x.p1, x.p3], { lanes: (x) => [[x.p1, x.p3]] });
    const a = at(ids.p1);
    expect(route(ids.p1, ids.p3).d).toBe(`M ${a.x + S.W} ${a.cy} L ${at(ids.p3).x - 7} ${a.cy}`);
  });

  it('sends a link from the row it belongs to, the rows meeting on their way to the one card', () => {
    const { ids, route, at } = board((x) => [x.p3], { grow: (fx) => [fx.edge(fx.ids.t7, fx.ids.t8)] });
    const c = at(ids.p3);
    const to = at(ids.p4);
    const row = (n: Node) => c.rows.find((r) => r.id === n.id)!;
    for (const n of [ids.m1, ids.t7]) {
      const d = route(n, ids.p4).d;
      expect(startOf(d)).toEqual([c.x + S.W, c.y + row(n).y + OPEN.ROW_H / 2]);
      expect(endOf(d)[0]).toBe(to.x - 7);
      expect(Math.abs(endOf(d)[1] - to.cy)).toBeLessThanOrEqual(22); // beside whatever else arrives there
    }
    expect(route(ids.m1, ids.p4).d).not.toBe(route(ids.t7, ids.p4).d);
    expect(endOf(route(ids.m1, ids.p4).d)).toEqual(endOf(route(ids.t7, ids.p4).d));
    expect(route(ids.m1, ids.p4).link).toBe(route(ids.t7, ids.p4).link); // still the one project link
  });
  it('grows steadily as it opens, from exactly shut to exactly open', () => {
    const h = (t: number) => {
      const b = board((x) => [x.p3, x.m1], { t: () => t });
      return b.at(b.ids.p3).h;
    };
    const steps = Array.from({ length: 21 }, (_, i) => h(i / 20));
    expect(steps[0]).toBe(S.H);
    expect(steps.at(-1)).toBe(S.H + OPEN.PAD + 4 * OPEN.ROW_H);
    for (let i = 1; i < steps.length; i++) expect(steps[i]!).toBeGreaterThan(steps[i - 1]!);
  });

  it('a closing task group shrinks its own tasks and nothing else', () => {
    const { ids, at } = board((x) => [x.p3, x.m1], { t: (n) => (n.node_type === 'milestone' ? 0.25 : 1) });
    const c = at(ids.p3);
    expect(c.rows.map((r) => [r.id, r.vis])).toEqual([
      [ids.m1.id, 1],
      [ids.t6.id, 0.25],
      [ids.t5.id, 0.25],
      [ids.t7.id, 1],
    ]);
    expect(c.h).toBe(S.H + OPEN.PAD + 2 * OPEN.ROW_H + 2 * 0.25 * OPEN.ROW_H);
    // and inside a card that is itself closing, both count
    const both = board((x) => [x.p3, x.m1], { t: () => 0.5 });
    expect(both.at(both.ids.p3).rows.map((r) => r.vis)).toEqual([0.5, 0.25, 0.25, 0.5]);
  });

  it('leaves a busy card from each of its rows, all of them on one track', () => {
    const { ids, flow, at } = board((x) => [x.p3, x.m1], {
      grow: (fx) => {
        const tasks = Array.from({ length: 5 }, (_, i) => fx.node('task', `Extra ${i}`, fx.ids.m1));
        return [...tasks, fx.ids.t7].map((n) => fx.edge(n, fx.ids.t8));
      },
    });
    const c = at(ids.p3);
    const ds = flow.lines.filter((r) => r.item.fromProject === ids.p3.id).map((r) => r.d);
    expect(ds.length).toBeGreaterThan(5);
    const starts = ds.map((d) => startOf(d)[1]);
    expect(new Set(starts).size).toBe(starts.length);
    for (const y of starts) expect(y > c.y && y < c.y + c.h).toBe(true);
    // they all lead to the same card: one run down the gutter, not one each
    const runs = ds.flatMap((d) => stretches(d).filter((s) => s.x0 === s.x1 && Math.abs(s.y1 - s.y0) > 1).map((s) => s.x0));
    expect(new Set(runs).size).toBe(1);
  });

  it('runs a link that skips a column round the card between, never behind it', () => {
    const { ids, flow, at } = board((x) => [x.p2], {
      lanes: (x) => [[x.p1, x.p4, x.p2, x.p3]],
      // Research starts with the writing habit, which Final draft waits on: nothing longer says it
      grow: (fx) => [fx.edge(fx.ids.p6, fx.ids.p5)],
    });
    const d = flow.lines.find((l) => l.key === `${ids.p6.id}>${ids.p5.id}`)!;
    expect(d.implied).toBe(false);
    expect(startOf(d.d)[0]).toBe(at(ids.p6).x + S.W);
    expect(endOf(d.d)[0]).toBe(at(ids.p5).x - 7);
    for (const c of flow.cards)
      if (c.id !== ids.p6.id && c.id !== ids.p5.id)
        for (const s of stretches(d.d)) expect(Math.min(s.x0, s.x1) < c.x + c.w && Math.max(s.x0, s.x1) > c.x && Math.min(s.y0, s.y1) < c.y + c.h && Math.max(s.y0, s.y1) > c.y).toBe(false);
  });
});
describe('free flow', () => {
  it('tidies onto Structured’s own spots, every outcome a pentagon in a column right of the cards', () => {
    const { flow, ids } = setup();
    const t = tidyPositions(flow);
    const pitch = Math.max(flow.pitch, F.W + 36);
    for (const c of flow.cards) {
      const band = flow.lanes.findIndex((l) => l.id === c.lane);
      expect(t.proj.get(c.id)).toEqual({ x: S.X0 + 10 + c.col * pitch, y: c.y + band * BAND_DROP });
    }
    expect(t.proj.get(ids.p1.id)!.y).toBe(t.proj.get(ids.p2.id)!.y); // one band, one row
    const beta = t.proj.get(ids.p4.id)!;
    expect(beta.y).toBeGreaterThan(t.proj.get(ids.p1.id)!.y);
    expect(t.proj.get(ids.p6.id)!.y).toBeGreaterThan(beta.y); // the loose band comes last
    // every outcome stands as a pentagon, one column past the rightmost card — even one nothing delivers
    const right = Math.max(...[...t.proj.values()].map((q) => q.x + F.W));
    for (const o of flow.outcomes) expect(t.out.get(o.id)!.x).toBeGreaterThan(right);
    expect(new Set([...t.out.values()].map((q) => q.x)).size).toBe(1);
    expect(t.out.has('o-cover')).toBe(true);
  });

  it('sets every card nobody has moved down near its Structured spot, the pentagons clear of them and of each other', () => {
    const { flow } = setup();
    const t = tidyPositions(flow);
    const free = freeLayout(flow, new Map());
    for (const c of flow.cards) {
      const p = free.proj.get(c.id)!, q = t.proj.get(c.id)!;
      expect(Math.abs(p.x - q.x)).toBeLessThanOrEqual(16);
      expect(Math.abs(p.y - q.y)).toBeLessThanOrEqual(16);
    }
    const card = (q: { x: number; y: number }) => ({ ...q, w: F.W, h: F.H });
    const boxes = [...[...free.out.values()].map((q) => ({ ...q, w: O.W, h: O.H })), ...[...free.proj.values()].map(card)];
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!, b = boxes[j]!;
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart).toBe(true);
      }
  });

  it('uses saved spots, and fits unplaced cards round them', () => {
    const { flow, ids } = setup();
    expect(freeLayout(flow, new Map()).pristine).toBe(true);
    const tidy = tidyPositions(flow);
    // park Research where Draft act two would go
    const saved = new Map([[ids.p1.id, tidy.proj.get(ids.p2.id)!]]);
    const free = freeLayout(flow, saved);
    expect(free.pristine).toBe(false);
    expect(free.proj.get(ids.p1.id)).toEqual(tidy.proj.get(ids.p2.id));
    const draft = free.proj.get(ids.p2.id)!;
    const parked = tidy.proj.get(ids.p2.id)!;
    expect(Math.abs(draft.x - parked.x)).toBeLessThanOrEqual(16);
    expect(draft.y).toBeGreaterThanOrEqual(parked.y + F.H); // nudged down, clear of Research
  });

  it('finds a spot under a group’s cards for a card joining it', () => {
    const { flow, ids } = setup();
    const free = freeLayout(flow, new Map());
    const spot = spotIn(flow, free, 'o-draft', ids.p6.id);
    expect(spot.y).toBe(Math.max(free.proj.get(ids.p1.id)!.y, free.proj.get(ids.p2.id)!.y) + F.ROW);
    // nothing delivers it yet: a column left of its pentagon, level with it
    const o = free.out.get('o-cover')!;
    expect(spotIn(flow, free, 'o-cover', null)).toEqual({ x: Math.max(F.X0, o.x - F.COLP), y: o.y + (O.H - F.H) / 2 });
  });

  it('tells a loop before it is made', () => {
    const { flow, ids } = setup();
    expect(reaches(flow.links, ids.p1.id, ids.p5.id)).toBe(true);
    expect(reaches(flow.links, ids.p5.id, ids.p1.id)).toBe(false);
  });
});
