/**
 * Dashboard › Project completion: grouping by vision, the closest-to-done-first
 * order, finished projects set aside, and agreement with core's completion.
 */
import { buildTreeIndex, canonicalCompletion, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { completionOverview, hoursLeft, projectProgress } from '../src/project-completion';

import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();
const T0 = '2026-01-01T00:00:00Z';

/** A copy of `base` with a few more nodes (same row shape as the fixture's). */
function withNodes(...extra: Array<Partial<Node> & Pick<Node, 'id' | 'node_type' | 'title' | 'parent_id'>>) {
  const template = ids.p1;
  const rows = [...tree.byId.values(), ...extra.map((e, i) => ({ ...template, estimate_minutes: null, completed_at: null, completion_disposition: null, sort_order: `z${i}`, ...e }) as Node)];
  return buildTreeIndex(rows);
}
const uuid = (n: number) => `00000000-0000-4000-8000-${(900 + n).toString().padStart(12, '0')}`;

describe('one project', () => {
  it('counts tasks, open estimates and the unestimated ones', () => {
    const p = projectProgress(tree, ids.p1);
    expect(p).toMatchObject({ state: 'active', tasks: 4, doneTasks: 1, openTasks: 3, openMinutes: 720, openUnestimated: 1 });
    expect(p.vision?.id).toBe(ids.v.id);
  });

  it("agrees with core's completion on every project", () => {
    for (const p of [ids.p1, ids.p2, ids.p3]) {
      expect(projectProgress(tree, p).percent).toBeCloseTo(canonicalCompletion(p.id, tree).percent, 10);
    }
  });

  it('leaves the obsolete task out', () => {
    expect(projectProgress(tree, ids.p2)).toMatchObject({ tasks: 3, openTasks: 2 });
  });
});

describe('the overview', () => {
  const t = withNodes(
    { id: uuid(1), node_type: 'project', title: 'Empty one', parent_id: ids.r1.id },
    { id: uuid(2), node_type: 'project', title: 'Shipped', parent_id: ids.r2.id },
    { id: uuid(3), node_type: 'task', title: 'Ship it', parent_id: uuid(2), estimate_minutes: 90, completed_at: T0, completion_disposition: 'completed' },
    { id: uuid(4), node_type: 'project', title: 'Not started', parent_id: ids.r2.id },
    { id: uuid(5), node_type: 'task', title: 'Begin', parent_id: uuid(4), estimate_minutes: 45 },
  );
  const o = completionOverview(t);

  it('puts the closest to done first, then not started, then empty', () => {
    expect(o.groups).toHaveLength(1);
    expect(o.groups[0]!.vision?.id).toBe(ids.v.id);
    expect(o.groups[0]!.projects.map((p) => p.project.title)).toEqual([
      'Newsletter', // 1 of 2 tasks = 50%
      'Revise act one', // 1 of 3 = 33%
      'Draft act two', // 1 of 4 = 25%
      'Not started',
      'Empty one',
    ]);
  });

  it('sets finished projects aside', () => {
    expect(o.done.map((p) => p.project.title)).toEqual(['Shipped']);
    expect(o.totals).toMatchObject({ projects: 6, doneProjects: 1 });
  });

  it('totals what is left across every unfinished project', () => {
    expect(o.totals.openTasks).toBe(3 + 2 + 1 + 1);
    expect(o.totals.openMinutes).toBe(720 + 150 + 60 + 45);
    expect(o.totals.openUnestimated).toBe(1);
    expect(o.totals.label).toBeLessThan(100);
  });

  it('never counts a project as done by hand: a task left open keeps it open', () => {
    const closed = withNodes({ id: uuid(6), node_type: 'project', title: 'Closed early', parent_id: ids.r1.id, completed_at: T0 }, { id: uuid(7), node_type: 'task', title: 'Left over', parent_id: uuid(6), estimate_minutes: 30 });
    const ov = completionOverview(closed);
    expect(ov.done.map((p) => p.project.title)).not.toContain('Closed early');
    expect(ov.totals.openMinutes).toBe(720 + 150 + 60 + 30);
  });

  it('is empty without projects', () => {
    const ov = completionOverview(buildTreeIndex([]));
    expect(ov.groups).toEqual([]);
    expect(ov.totals).toMatchObject({ projects: 0, percent: 0, label: 0 });
  });
});

describe('hoursLeft', () => {
  it('reads compactly', () => {
    expect(hoursLeft(45)).toBe('45m');
    expect(hoursLeft(150)).toBe('2.5h');
    expect(hoursLeft(170)).toBe('3h');
    expect(hoursLeft(720)).toBe('12h');
  });
});
