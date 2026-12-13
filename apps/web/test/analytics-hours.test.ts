/**
 * Analytics › Hours by vision & project: cumulative vision sums, project
 * breakdown, estimated hours roll-up (descoping obsolete tasks, project-level
 * fallback), filtering, and clean hour axis ticks.
 */
import { buildTreeIndex, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import {
  buildHoursAnalytics,
  chartProjectsFor,
  estimateVarianceText,
  formatAxisMinutes,
  niceHourScale,
  shortBarLabel,
} from '../src/analytics-hours';

import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();
const T0 = '2026-01-01T00:00:00Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${(800 + n).toString().padStart(12, '0')}`;

function withNodes(...extra: Array<Partial<Node> & Pick<Node, 'id' | 'node_type' | 'title' | 'parent_id'>>) {
  const template = ids.p1;
  const rows = [
    ...tree.byId.values(),
    ...extra.map((e, i) => ({
      ...template,
      estimate_minutes: null,
      completed_at: null,
      completion_disposition: null,
      sort_order: `z${i}`,
      ...e,
    }) as Node),
  ];
  return buildTreeIndex(rows);
}

describe('buildHoursAnalytics', () => {
  it('sums logged hours per vision and breaks them down per project, most logged first', () => {
    const v2 = uuid(1);
    const r3 = uuid(2);
    const p4 = uuid(3);
    const t4 = uuid(4);
    const v3 = uuid(5); // empty vision with 0 logged hours

    const t = withNodes(
      { id: v2, node_type: 'vision', title: 'Health', parent_id: null, sort_order: 'b0' },
      { id: r3, node_type: 'roadmap', title: 'Fitness', parent_id: v2 },
      { id: p4, node_type: 'project', title: 'Marathon', parent_id: r3 },
      { id: t4, node_type: 'task', title: 'Long run', parent_id: p4, estimate_minutes: 180 },
      { id: v3, node_type: 'vision', title: 'Music', parent_id: null, sort_order: 'c0' },
    );

    const logged = new Map<string, number>([
      [ids.p1.id, 180], // 3h under Publish the book
      [ids.p2.id, 90],  // 1h 30m under Publish the book
      [p4, 300],        // 5h under Health
    ]);

    const a = buildHoursAnalytics(t, logged);

    expect(a.totalLoggedMinutes).toBe(570);
    // All root visions appear in their own sort order, including 0h visions
    expect(a.visions.map((v) => ({ title: v.vision?.title, logged: v.loggedMinutes }))).toEqual([
      { title: 'Become an author', logged: 270 },
      { title: 'Nothing yet', logged: 0 },
      { title: 'Health', logged: 300 },
      { title: 'Music', logged: 0 },
    ]);
    expect(a.visions[0]!.sharePercent).toBeCloseTo((270 / 570) * 100, 6);
    expect(a.visions[1]!.sharePercent).toBe(0);
    expect(a.visions[2]!.sharePercent).toBeCloseTo((300 / 570) * 100, 6);
    expect(a.visions[3]!.sharePercent).toBe(0);

    // Projects sorted by loggedMinutes desc
    expect(a.projects.slice(0, 3).map((p) => [p.project.title, p.loggedMinutes])).toEqual([
      ['Marathon', 300],
      ['Draft act two', 180],
      ['Revise act one', 90],
    ]);
  });

  it('sums live (non-obsolete) task estimates per project, including completed tasks, and falls back to project estimate', () => {
    const pBudget = uuid(10);
    const t = withNodes({
      id: pBudget,
      node_type: 'project',
      title: 'Budgeted only',
      parent_id: ids.r1.id,
      estimate_minutes: 420,
    });

    const a = buildHoursAnalytics(t, new Map([[ids.p1.id, 120]]));
    const byId = new Map(a.projects.map((p) => [p.project.id, p]));

    // p1 in shapeFixture: 4 live tasks: 180 done + 360 open + 360 open + null open = 900m total, 720m open
    expect(byId.get(ids.p1.id)).toMatchObject({
      loggedMinutes: 120,
      estimatedMinutes: 900,
      openEstimatedMinutes: 720,
      taskCount: 4,
      unestimatedTaskCount: 1,
    });
    expect(byId.get(ids.p1.id)!.ratio).toBeCloseTo(120 / 900, 6);

    // p2 in shapeFixture has an obsolete task (600m) which MUST be excluded: 60 done + 90 open + 60 open = 210m
    expect(byId.get(ids.p2.id)).toMatchObject({
      estimatedMinutes: 210,
      openEstimatedMinutes: 150,
      taskCount: 3,
      unestimatedTaskCount: 0,
    });

    // Project with no estimated tasks falls back to its own project.estimate_minutes
    expect(byId.get(pBudget)).toMatchObject({
      loggedMinutes: 0,
      estimatedMinutes: 420,
      taskEstimateMinutes: 0,
      budgetMinutes: 420,
      taskCount: 0,
    });
  });

  it('uses the greater of the hours budget and the task estimates as the project estimate', () => {
    const pBig = uuid(30); // budget 20h, tasks 2h → the budget
    const pSmall = uuid(31); // budget 1h, tasks 2h → the tasks
    const t = withNodes(
      { id: pBig, node_type: 'project', title: 'Big budget', parent_id: ids.r1.id, estimate_minutes: 1200 },
      { id: uuid(32), node_type: 'task', title: 'A', parent_id: pBig, estimate_minutes: 120 },
      { id: pSmall, node_type: 'project', title: 'Small budget', parent_id: ids.r1.id, estimate_minutes: 60 },
      { id: uuid(33), node_type: 'task', title: 'B', parent_id: pSmall, estimate_minutes: 120 },
    );
    const a = buildHoursAnalytics(t, new Map());
    const byId = new Map(a.projects.map((p) => [p.project.id, p]));
    expect(byId.get(pBig)).toMatchObject({ estimatedMinutes: 1200, taskEstimateMinutes: 120, budgetMinutes: 1200 });
    expect(byId.get(pSmall)).toMatchObject({ estimatedMinutes: 120, taskEstimateMinutes: 120, budgetMinutes: 60 });
    // the vision total counts each project's greater figure
    const vision = a.visions.find((v) => v.vision?.id === ids.v.id)!;
    expect(vision.estimatedMinutes).toBe(vision.projects.reduce((s, p) => s + p.estimatedMinutes, 0));
    expect(chartProjectsFor(a, { visionFilter: 'all', includeEstimatedOnly: true }).map((p) => p.project.id)).toContain(pBig);
  });

  it('includes logged hours on finished projects in both vision totals and project bars', () => {
    const closed = uuid(20);
    const doneTask = uuid(21);
    const t = withNodes(
      { id: closed, node_type: 'project', title: 'Shipped', parent_id: ids.r1.id, completed_at: T0 },
      { id: doneTask, node_type: 'task', title: 'Done', parent_id: closed, estimate_minutes: 120, completed_at: T0, completion_disposition: 'completed' },
    );
    const a = buildHoursAnalytics(t, new Map([[closed, 150]]));
    expect(a.totalLoggedMinutes).toBe(150);
    expect(a.visions[0]!.loggedMinutes).toBe(150);
    const row = a.projects.find((p) => p.project.id === closed)!;
    expect(row.loggedMinutes).toBe(150);
    expect(row.estimatedMinutes).toBe(120);
    expect(row.ratio).toBeCloseTo(1.25, 6);
  });

  it('handles an empty tree cleanly', () => {
    const a = buildHoursAnalytics(buildTreeIndex([]), new Map());
    expect(a.visions).toEqual([]);
    expect(a.projects).toEqual([]);
    expect(a.totalLoggedMinutes).toBe(0);
    expect(a.totalEstimatedMinutes).toBe(0);
  });
});

describe('chartProjectsFor', () => {
  const a = buildHoursAnalytics(tree, new Map([[ids.p1.id, 120]]));

  it('shows only projects with logged hours when overlay is off, and adds estimated-only projects when overlay is on', () => {
    expect(chartProjectsFor(a, { visionFilter: 'all', includeEstimatedOnly: false }).map((p) => p.project.id)).toEqual([ids.p1.id]);
    expect(chartProjectsFor(a, { visionFilter: 'all', includeEstimatedOnly: true }).map((p) => p.project.id)).toEqual([
      ids.p1.id,
      ids.p2.id,
      ids.p3.id,
    ]);
  });

  it('filters to a single vision id', () => {
    expect(chartProjectsFor(a, { visionFilter: ids.v.id, includeEstimatedOnly: false }).map((p) => p.project.id)).toEqual([ids.p1.id]);
    expect(chartProjectsFor(a, { visionFilter: uuid(99), includeEstimatedOnly: true })).toEqual([]);
  });
});

describe('niceHourScale & formatters', () => {
  it('picks clean hour/minute ticks that cover the maximum value', () => {
    expect(niceHourScale(45)).toEqual({ ceilingMinutes: 45, ticks: [0, 15, 30, 45] });
    expect(niceHourScale(210)).toEqual({ ceilingMinutes: 240, ticks: [0, 60, 120, 180, 240] });
    expect(niceHourScale(500)).toEqual({ ceilingMinutes: 540, ticks: [0, 180, 360, 540] });
    const huge = niceHourScale(15_000); // 250h
    expect(huge.ceilingMinutes).toBeGreaterThanOrEqual(15_000);
    expect(huge.ticks[0]).toBe(0);
    expect(huge.ticks[huge.ticks.length - 1]).toBe(huge.ceilingMinutes);
  });

  it('formats axis labels, bar labels, and estimate variance text cleanly', () => {
    expect(formatAxisMinutes(0, 240)).toBe('0h');
    expect(formatAxisMinutes(0, 45)).toBe('0m');
    expect(formatAxisMinutes(120, 240)).toBe('2h');

    expect(shortBarLabel(90)).toBe('1h 30m');
    expect(shortBarLabel(6250)).toBe('104h');

    expect(estimateVarianceText(60, 0)).toBeNull();
    expect(estimateVarianceText(90, 120)).toBe('75% of estimate');
    expect(estimateVarianceText(120, 120)).toBe('100% of estimate');
    expect(estimateVarianceText(165, 120)).toBe('45m over estimate (138%)');
  });
});
