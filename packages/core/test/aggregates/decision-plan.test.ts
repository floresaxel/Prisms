/**
 * Projects › Decisions, worked out: what a project scores, the order that makes, when each
 * would end at so many hours a week, and what is worth a look. Today is Monday 28 December 2026.
 */
import { describe, expect, it } from 'vitest';

import {
  autoScore,
  decisionFacts,
  decisionLooks,
  decisionPlanSchema,
  doneBy,
  hoursToReach,
  orderProjects,
  planUntil,
  projectScore,
  projectScores,
  readDecisionPlan,
  scheduleProjects,
  storeDecisionPlan,
  withBefore,
  withPinned,
  withUsedOrder,
  workOut,
  type DecisionPlan,
  type ProjectFacts,
  type ScoringInput,
} from '../../src/aggregates/decision-plan';
import { withProjectAside } from '../../src/graph/archive';
import { buildTreeIndex } from '../../src/graph/tree';
import { idOf, makeEdge, makeNode } from '../helpers/fixtures';

const TODAY = '2026-12-28';
const [PORTAL, THESIS, NOTES, EXAM, SITE] = [idOf(11), idOf(12), idOf(13), idOf(14), idOf(15)];
const IMPACT = idOf(91);
const DEADLINE = idOf(92);

const fact = (id: string, title: string, x: Partial<ProjectFacts> = {}): ProjectFacts => ({
  id,
  title,
  leftMinutes: 600,
  openTasks: 3,
  unestimated: 0,
  due: null,
  waitsOn: [],
  unblocks: [],
  percent: 0,
  lastWorkedOn: '2026-12-27',
  ...x,
});
const factsOf = (...l: ProjectFacts[]) => new Map(l.map((f) => [f.id, f]));
const plan = (x: Partial<DecisionPlan> = {}): DecisionPlan => ({ ...readDecisionPlan({}), ...x });
const input = (facts: ReadonlyMap<string, ProjectFacts>, given: Record<string, number>, x: Partial<ScoringInput> = {}): ScoringInput => ({
  criteria: [{ id: IMPACT, weight: 1, source: null }],
  given: new Map(Object.entries(given).map(([id, v]) => [`${IMPACT}:${id}`, v])),
  facts,
  today: TODAY,
  usualHours: 10,
  ...x,
});

describe('scores', () => {
  it('is the weighted average of the criteria', () => {
    const s = input(factsOf(fact(PORTAL, 'Portal')), { [PORTAL]: 9 }, {
      criteria: [{ id: IMPACT, weight: 3, source: null }, { id: DEADLINE, weight: 1, source: 'deadline' }],
    });
    expect(projectScore(PORTAL, s)).toBeCloseTo((3 * 9 + 0) / 4); // no due date: Deadline is 0
  });

  it('leaves a missing score out instead of reading it as zero', () => {
    const s = input(factsOf(fact(PORTAL, 'Portal'), fact(THESIS, 'Thesis')), { [PORTAL]: 2 }, {
      criteria: [{ id: IMPACT, weight: 3, source: null }, { id: DEADLINE, weight: 1, source: 'unblocks' }],
    });
    expect(projectScore(THESIS, s)).toBe(0); // only Unblocks is known
    expect(projectScore(THESIS, { ...s, criteria: s.criteria.slice(0, 1) })).toBeNull(); // nothing is
    expect(projectScore(PORTAL, s)).toBeCloseTo(1.5);
  });

  it('reads a deadline off the days to spare, once the work is counted', () => {
    const at = (due: string | null, hours: number) => autoScore('deadline', fact(PORTAL, 'P', { due, leftMinutes: hours * 60 }), TODAY, 10);
    expect(at(null, 5)).toBe(0);
    expect(at('2027-01-04', 10)).toBe(10); // a week of work, a week to go
    expect(at('2027-01-29', 10)).toBe(5);
    expect(at('2027-06-01', 10)).toBe(0);
    expect(at('2026-12-01', 10)).toBe(10); // past it
  });

  it('cannot say how quick a project is when nobody said how long it takes', () => {
    expect(autoScore('quick', fact(PORTAL, 'P', { leftMinutes: null }), TODAY, 10)).toBeUndefined();
    expect(autoScore('quick', fact(PORTAL, 'P', { leftMinutes: 120 }), TODAY, 10)).toBe(9);
    expect(autoScore('unblocks', fact(PORTAL, 'P', { unblocks: [THESIS, SITE] }), TODAY, 10)).toBe(10);
    expect(autoScore('nearly_done', fact(PORTAL, 'P', { percent: 84 }), TODAY, 10)).toBe(8);
    expect(autoScore('gone_quiet', fact(PORTAL, 'P', { lastWorkedOn: null }), TODAY, 10)).toBe(0);
    expect(autoScore('gone_quiet', fact(PORTAL, 'P', { lastWorkedOn: '2026-12-03' }), TODAY, 10)).toBe(5);
  });
});

describe('the order', () => {
  const facts = factsOf(
    fact(PORTAL, 'Portal', { due: '2027-01-22' }),
    fact(THESIS, 'Thesis', { due: '2027-01-29', waitsOn: [NOTES] }),
    fact(NOTES, 'Notes', { unblocks: [THESIS] }),
    fact(EXAM, 'Exam', { due: '2027-01-15' }),
  );
  const scores = new Map<string, number | null>([[PORTAL, 5], [THESIS, 9], [NOTES, 1], [EXAM, 7]]);

  it('goes by score, with what a project waits on right before it', () => {
    const o = orderProjects(facts, scores, plan());
    expect(o.ids).toEqual([NOTES, THESIS, EXAM, PORTAL]);
    expect([...o.lifted]).toEqual([[NOTES, THESIS]]);
  });

  it('goes by date, keeps on top what is pinned, and puts one before another by hand', () => {
    expect(orderProjects(facts, scores, plan({ by: 'date' })).ids).toEqual([EXAM, PORTAL, NOTES, THESIS]);
    expect(orderProjects(facts, scores, withPinned(plan(), PORTAL, true)).ids[0]).toBe(PORTAL);
    expect(orderProjects(facts, scores, withBefore(plan(), PORTAL, EXAM)).ids).toEqual([NOTES, THESIS, PORTAL, EXAM]);
    // never before what it waits on
    expect(orderProjects(facts, scores, withBefore(plan(), THESIS, NOTES)).ids.indexOf(NOTES)).toBe(0);
  });

  it('puts the later word last when two are swapped by hand, and lets go of their pins', () => {
    const p = withBefore(withBefore(withPinned(plan(), EXAM, true), PORTAL, EXAM), EXAM, PORTAL);
    expect(p.before).toEqual([[EXAM, PORTAL]]);
    expect(p.pins).toEqual([]);
  });

  it('survives two projects that wait on each other', () => {
    const loop = factsOf(fact(PORTAL, 'A', { waitsOn: [THESIS] }), fact(THESIS, 'B', { waitsOn: [PORTAL] }));
    expect([...orderProjects(loop, new Map(), plan()).ids].sort()).toEqual([PORTAL, THESIS].sort());
  });

  it('ranks what has no score at all after everything that has one', () => {
    expect(orderProjects(facts, new Map([...scores, [EXAM, null]]), plan()).ids.at(-1)).toBe(EXAM);
  });
});

describe('the dates', () => {
  const facts = factsOf(
    fact(PORTAL, 'Portal', { leftMinutes: 20 * 60, due: '2027-01-08' }),
    fact(THESIS, 'Thesis', { leftMinutes: null }),
    fact(EXAM, 'Exam', { leftMinutes: 5 * 60, due: '2027-01-15' }),
  );

  it('works through the projects one at a time, so many hours a week', () => {
    const run = scheduleProjects([PORTAL, THESIS, EXAM], facts, 10, TODAY);
    expect(run[0]).toMatchObject({ endsOn: '2027-01-10', late: 2 }); // two weeks: the 14th day
    expect(run[1]).toMatchObject({ endsOn: null, late: 0 }); // nobody said how long it takes
    expect(run[2]).toMatchObject({ endsOn: '2027-01-14', late: 0 });
    expect(scheduleProjects([PORTAL], facts, 20, TODAY)[0]).toMatchObject({ endsOn: '2027-01-03', late: 0 });
  });

  it('draws the line after what is done by the day, and says what it takes to move it', () => {
    const run = scheduleProjects([PORTAL, EXAM], facts, 10, TODAY);
    expect(doneBy(run, '2027-01-10')).toBe(1);
    expect(doneBy(run, '2027-01-09')).toBe(0);
    expect(doneBy(run, '2027-03-01')).toBe(2);
    const hours = hoursToReach([PORTAL, EXAM], 2, facts, TODAY, '2027-01-10');
    expect(hours).toBe(13);
    expect(doneBy(scheduleProjects([PORTAL, EXAM], facts, hours, TODAY), '2027-01-10')).toBe(2);
    expect(doneBy(scheduleProjects([PORTAL, EXAM], facts, hours - 1, TODAY), '2027-01-10')).toBe(1);
  });

  it('looks four weeks ahead until a day still to come is picked', () => {
    expect(planUntil({ until: null }, TODAY)).toBe('2027-01-25');
    expect(planUntil({ until: '2027-03-01' }, TODAY)).toBe('2027-03-01');
    expect(planUntil({ until: '2026-12-20' }, TODAY)).toBe('2027-01-25');
  });
});

describe('worth a look', () => {
  const kinds = (s: ScoringInput, p: DecisionPlan) => {
    const scores = projectScores(s);
    return decisionLooks(s, p, workOut(s, p, scores), scores);
  };

  it('says which dates would be missed, what would hold them, and what putting one on top does', () => {
    const facts = factsOf(
      fact(PORTAL, 'Portal', { leftMinutes: 20 * 60, due: '2027-01-12' }),
      fact(EXAM, 'Exam', { leftMinutes: 5 * 60, due: '2027-01-02' }),
    );
    const looks = kinds(input(facts, { [PORTAL]: 9, [EXAM]: 3 }), plan({ hours: 10 }));
    expect(looks[0]).toMatchObject({ kind: 'dates', late: 1, hours: 11, more: true });
    expect(looks[1]).toMatchObject({ kind: 'late', id: EXAM, endsOn: '2026-12-31', alsoLate: [PORTAL] });
  });

  it('keeps projects already past their date apart: no order can hold those', () => {
    const looks = kinds(input(factsOf(fact(PORTAL, 'Portal', { due: '2026-12-20' })), { [PORTAL]: 5 }), plan());
    expect(looks).toEqual([{ kind: 'overdue', key: `overdue-${PORTAL}-2026-12-20`, id: PORTAL, days: 8 }]);
  });

  it('asks for the scores and hours nobody gave, and points at what went quiet', () => {
    const facts = factsOf(fact(PORTAL, 'Portal'), fact(THESIS, 'Thesis', { leftMinutes: null }), fact(SITE, 'Site', { lastWorkedOn: '2026-12-01' }));
    const looks = kinds(input(facts, { [PORTAL]: 5, [SITE]: 1 }), plan());
    expect(looks).toMatchObject([{ kind: 'blank', ids: [THESIS], criterionId: IMPACT }, { kind: 'hours', ids: [THESIS] }, { kind: 'quiet', id: SITE, days: 27 }]);
  });

  it('offers to compare two that are nearly level, until they are left or settled by hand', () => {
    const s = input(factsOf(fact(PORTAL, 'Portal'), fact(EXAM, 'Exam')), { [PORTAL]: 5, [EXAM]: 5 });
    const [near] = kinds(s, plan());
    expect(near).toMatchObject({ kind: 'near', gap: 0 });
    expect(kinds(s, plan({ hushed: [near!.key] }))).toEqual([]);
    expect(kinds(s, withBefore(plan(), EXAM, PORTAL))).toEqual([]);
  });
});

describe('the facts', () => {
  const [VISION, ROADMAP] = [idOf(1), idOf(2)];
  const project = (id: string, x: object = {}) => makeNode({ id, node_type: 'project', parent_id: ROADMAP, title: id, ...x });
  const task = (id: string, parent: string, x: object = {}) => makeNode({ id, node_type: 'task', parent_id: parent, ...x });
  const read = (nodes: ReturnType<typeof makeNode>[], edges: ReturnType<typeof makeEdge>[] = [], logged: Record<string, number> = {}) =>
    decisionFacts({
      tree: buildTreeIndex([makeNode({ id: VISION, node_type: 'vision' }), makeNode({ id: ROADMAP, node_type: 'roadmap', parent_id: VISION }), ...nodes]),
      edges,
      loggedByTask: new Map(Object.entries(logged)),
      dayOf: (iso) => iso.slice(0, 10),
    });

  it('counts what is left of the open tasks, or of the budget when that is more', () => {
    const nodes = [
      project(PORTAL),
      task(idOf(21), PORTAL, { estimate_minutes: 120 }),
      task(idOf(22), PORTAL, { estimate_minutes: null }),
      task(idOf(23), PORTAL, { estimate_minutes: 60, completed_at: '2026-12-20T10:00:00.000Z' }),
      project(THESIS, { estimate_minutes: 600 }),
      task(idOf(24), THESIS, { estimate_minutes: null }),
      project(SITE),
    ];
    const f = read(nodes, [], { [idOf(21)]: 45, [idOf(24)]: 100 });
    expect(f.get(PORTAL)).toMatchObject({ leftMinutes: 75, openTasks: 2, unestimated: 1, lastWorkedOn: '2026-12-20' });
    expect(f.get(THESIS)).toMatchObject({ leftMinutes: 500, unestimated: 1 });
    expect(f.get(SITE)).toMatchObject({ leftMinutes: null, openTasks: 0, lastWorkedOn: null });
  });

  it('leaves out finished projects and those set aside, but goes on waiting for the latter', () => {
    const aside = withProjectAside({}, '2026-12-28T09:00:00.000Z');
    const nodes = [
      project(PORTAL, { attributes: aside }),
      task(idOf(21), PORTAL),
      project(NOTES),
      task(idOf(22), NOTES, { completed_at: '2026-12-20T10:00:00.000Z' }),
      project(THESIS),
      task(idOf(23), THESIS),
    ];
    const edges = [makeEdge({ id: idOf(31), predecessor_id: PORTAL, successor_id: THESIS }), makeEdge({ id: idOf(32), predecessor_id: idOf(22), successor_id: idOf(23) })];
    const f = read(nodes, edges);
    expect([...f.keys()]).toEqual([THESIS]);
    expect(f.get(THESIS)!.waitsOn).toEqual([PORTAL]);
    // and an order can still be made of it
    expect(orderProjects(f, new Map(), plan()).ids).toEqual([THESIS]);
  });
});

describe('the stored plan', () => {
  it('stores only what was chosen, and reads damage as untouched', () => {
    expect(storeDecisionPlan(readDecisionPlan({}))).toEqual({});
    const p = withUsedOrder(plan({ hours: 12, by: 'date', until: '2027-02-01' }), [PORTAL], '2026-12-28T09:00:00.000Z');
    expect(readDecisionPlan(JSON.parse(JSON.stringify(storeDecisionPlan(p))))).toEqual(p);
    expect(decisionPlanSchema.safeParse(storeDecisionPlan(p)).success).toBe(true);
    expect(readDecisionPlan({ hours: 'many' })).toEqual(plan());
    expect(readDecisionPlan(null)).toEqual(plan());
  });

  it('keeps the order it replaces in the log', () => {
    const one = withUsedOrder(plan(), [PORTAL], '2026-12-01T09:00:00.000Z');
    const two = withUsedOrder(one, [THESIS], '2026-12-28T09:00:00.000Z');
    expect(two.used!.ids).toEqual([THESIS]);
    expect(two.log).toEqual([one.used]);
  });
});
