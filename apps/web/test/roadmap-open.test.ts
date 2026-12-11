/**
 * Plan › Roadmap › Flow, opened in place, without a DOM: what an open card
 * lists, where a dependency attaches, and how the links between two projects
 * split into links between the things inside them.
 */
import { buildTreeIndex, type Edge, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { buildOpen, ease, isInternal, litIds, moreId, openableIds, traceFrom, traceReadout, weightOf, type OpenModel } from '../src/roadmap-open';
import { buildRoadmapModel, type RoadmapModel } from '../src/roadmap-model';

import { roadmapFixture } from './util/roadmap-fixture';

type Fixture = ReturnType<typeof roadmapFixture>;
const NONE: ReadonlySet<string> = new Set();

/** The novel roadmap, after `grow` has added whatever the test needs. */
function setup(grow: (fx: Fixture) => Edge[] = () => []) {
  const fx = roadmapFixture();
  const extra = grow(fx);
  const edges = [...fx.edges, ...extra];
  const model = buildRoadmapModel(buildTreeIndex(fx.rows), edges, fx.ids.r.id)!;
  return { fx, ids: fx.ids, edges, model };
}
const opened = (model: RoadmapModel, open: readonly string[], showAll: readonly string[] = []): OpenModel =>
  buildOpen(model, new Set(open), new Set(open), new Set(showAll));
/** The anchors an edge is drawn between. */
const ends = (o: OpenModel, e: Edge) => o.itemLinks.filter((l) => l.edges.some((x) => x.id === e.id)).map((l) => [l.from, l.to]);
const done: Partial<Node> = { completed_at: '2026-01-01T00:00:00Z', completion_disposition: 'completed' };

describe('what an open card lists', () => {
  it('is nothing until it opens, then its task groups and loose tasks, unfinished first', () => {
    const { model, ids } = setup();
    expect(opened(model, []).rows.size).toBe(0);
    const rows = opened(model, [ids.p2.id]).rows.get(ids.p2.id)!;
    expect(rows.map((r) => [r.id, r.depth])).toEqual([
      [ids.t3.id, 0],
      [ids.t4.id, 0],
      [ids.t2.id, 0], // done: last
    ]);
    expect(rows.every((r) => r.kind === 'item' && !r.canOpen)).toBe(true); // tasks are leaves
  });

  it('opens a task group into its tasks, right under it', () => {
    const { model, ids } = setup();
    const rows = opened(model, [ids.p3.id, ids.m1.id]).rows.get(ids.p3.id)!;
    expect(rows.map((r) => [r.id, r.depth])).toEqual([
      [ids.m1.id, 0],
      [ids.t6.id, 1],
      [ids.t5.id, 1],
      [ids.t7.id, 0],
    ]);
    // an open task group inside a closed project shows nothing
    expect(opened(model, [ids.m1.id]).rows.size).toBe(0);
  });

  it('a task group with nothing in it cannot open', () => {
    let empty = '';
    const { model, ids } = setup((fx) => {
      empty = fx.node('milestone', 'Later', fx.ids.p2).id;
      return [];
    });
    const row = opened(model, [ids.p2.id, empty]).rows.get(ids.p2.id)!.find((r) => r.id === empty)!;
    expect(row.kind === 'item' && row.canOpen).toBe(false);
  });

  it('shows up to five, else four and a count of the rest, until asked for all', () => {
    const grow = (n: number) => (fx: Fixture) => {
      for (let i = 0; i < n; i++) fx.node('task', `Extra ${i}`, fx.ids.p6);
      return [];
    };
    const five = setup(grow(4));
    expect(opened(five.model, [five.ids.p6.id]).rows.get(five.ids.p6.id)!.map((r) => r.kind)).toEqual(Array(5).fill('item'));
    const six = setup(grow(5));
    const p6 = six.ids.p6.id;
    const rows = opened(six.model, [p6]).rows.get(p6)!;
    expect(rows.map((r) => r.kind)).toEqual(['item', 'item', 'item', 'item', 'more']);
    const more = rows[4]!;
    expect(more.kind === 'more' && [more.id, more.parentId, more.hidden.length]).toEqual([moreId(p6), p6, 2]);
    expect(opened(six.model, [p6], [p6]).rows.get(p6)!.map((r) => r.kind)).toEqual(Array(6).fill('item'));
  });

  it('keeps the rows of what is still closing, while links already attach as if it were closed', () => {
    const { model, ids, fx } = setup();
    const o = buildOpen(model, NONE, new Set([ids.p3.id]), NONE);
    expect(o.rows.get(ids.p3.id)!.map((r) => r.id)).toEqual([ids.m1.id, ids.t7.id]);
    expect(ends(o, fx.edges[3]!)).toEqual([[ids.p3.id, ids.p4.id]]);
  });
});

describe('what can be opened', () => {
  it('is every project and task group that holds something', () => {
    const { model, ids } = setup((fx) => {
      fx.node('milestone', 'Empty', fx.ids.p2);
      return [];
    });
    expect(openableIds(model)).toEqual([ids.p1.id, ids.p2.id, ids.p3.id, ids.m1.id, ids.p4.id, ids.p5.id, ids.p6.id]); // not Cover ideas: it has no tasks
  });
});

describe('links between what is showing', () => {
  it('with nothing open, are exactly the project links, each carrying every edge behind it', () => {
    const { model, edges } = setup((fx) => [
      fx.edge(fx.ids.t2, fx.ids.t8), // a second Draft → Beta
      fx.edge(fx.ids.p2, fx.ids.p4), // and a third, project to project
      fx.edge(fx.ids.t7, fx.ids.t8), // a second Revise → Beta
    ]);
    const links = opened(model, []).itemLinks;
    expect(links.some(isInternal)).toBe(false);
    expect(links.map(({ from, to, kind }) => ({ from, to, kind }))).toEqual(model.links.map(({ from, to, kind }) => ({ from, to, kind })));
    expect(links.map((l) => l.project)).toEqual(model.links);
    const projectOf = (id: string) => {
      for (let n = model.tree.byId.get(id); n; n = model.tree.byId.get(n.parent_id ?? '')) if (model.byId.has(n.id)) return n.id;
      return null;
    };
    for (const l of links) {
      const behind = edges.filter((e) => projectOf(e.predecessor_id) === l.from && projectOf(e.successor_id) === l.to);
      expect(l.edges.map((e) => e.id)).toEqual(behind.map((e) => e.id));
      expect(l.key).toBe(`${l.from}>${l.to}`);
    }
    expect(links.find((l) => l.from === model.projects[1]!.node.id)!.edges).toHaveLength(3);
  });

  it('attach to the deepest thing showing: the header, the task group, then the task', () => {
    const { model, ids, fx } = setup();
    const e = fx.edges[3]!; // Rewrite opening (in Opening, in Revise) → Send manuscript
    expect(ends(opened(model, []), e)).toEqual([[ids.p3.id, ids.p4.id]]);
    expect(ends(opened(model, [ids.p3.id]), e)).toEqual([[ids.m1.id, ids.p4.id]]);
    expect(ends(opened(model, [ids.p3.id, ids.m1.id]), e)).toEqual([[ids.t6.id, ids.p4.id]]);
    expect(ends(opened(model, [ids.p3.id, ids.m1.id, ids.p4.id]), e)).toEqual([[ids.t6.id, ids.t8.id]]);
    // an edge on the project itself stays on its header
    expect(ends(opened(model, [ids.p1.id, ids.p3.id]), fx.edges[1]!)).toEqual([[ids.p1.id, ids.p3.id]]);
  });

  it('split a bundle by item, in row order, all still part of the one project link', () => {
    const { model, ids } = setup((fx) => [fx.edge(fx.ids.t7, fx.ids.t8)]);
    const closed = opened(model, []).itemLinks.filter((l) => l.fromProject === ids.p3.id);
    expect(closed.map((l) => l.edges.length)).toEqual([2]);
    const open = opened(model, [ids.p3.id]).itemLinks.filter((l) => l.fromProject === ids.p3.id);
    expect(open.map((l) => [l.from, l.to, l.edges.length])).toEqual([
      [ids.m1.id, ids.p4.id, 1],
      [ids.t7.id, ids.p4.id, 1],
    ]);
    expect(new Set(open.map((l) => l.project))).toEqual(new Set([closed[0]!.project]));
  });

  it('attach to "+N more" when the item is past the cap, and to its own row once shown', () => {
    let last!: Node;
    const { model, ids, edges } = setup((fx) => {
      for (let i = 0; i < 6; i++) last = fx.node('task', `Extra ${i}`, fx.ids.p6);
      return [fx.edge(last, fx.ids.t9)];
    });
    const e = edges.at(-1)!;
    expect(ends(opened(model, [ids.p6.id]), e)).toEqual([[moreId(ids.p6.id), ids.p5.id]]);
    expect(ends(opened(model, [ids.p6.id], [ids.p6.id]), e)).toEqual([[last.id, ids.p5.id]]);
  });

  it('a task inside a hidden task group attaches to "+N more" too', () => {
    let inside!: Node;
    const { model, ids, edges } = setup((fx) => {
      for (let i = 0; i < 5; i++) fx.node('task', `Extra ${i}`, fx.ids.p6);
      inside = fx.node('task', 'Deep', fx.node('milestone', 'Last', fx.ids.p6));
      return [fx.edge(inside, fx.ids.t9)];
    });
    const group = inside.parent_id!;
    expect(ends(opened(model, [ids.p6.id, group]), edges.at(-1)!)).toEqual([[moreId(ids.p6.id), ids.p5.id]]);
  });

  it('an obsolete task has no row: its links attach to its parent', () => {
    let gone!: Node;
    const { model, ids, edges } = setup((fx) => {
      gone = fx.node('task', 'Dropped', fx.ids.m1, { ...done, completion_disposition: 'obsolete' });
      return [fx.edge(gone, fx.ids.t9)];
    });
    const o = opened(model, [ids.p3.id, ids.m1.id]);
    expect(o.rows.get(ids.p3.id)!.some((r) => r.id === gone.id)).toBe(false);
    expect(ends(o, edges.at(-1)!)).toEqual([[ids.m1.id, ids.p5.id]]);
    expect(o.resolveAnchor(gone.id)).toBe(ids.m1.id);
  });

  it('inside one project are internal, and belong to no project link', () => {
    const { model, ids, fx } = setup();
    expect(ends(opened(model, []), fx.edges[5]!)).toEqual([]); // closed: both ends are the header
    const link = opened(model, [ids.p2.id]).itemLinks.find((l) => l.edges[0]!.id === fx.edges[5]!.id)!;
    expect([link.from, link.to, link.project, isInternal(link)]).toEqual([ids.t3.id, ids.t4.id, null, true]);
  });

  it('from another roadmap are skipped', () => {
    const { model, ids, fx } = setup();
    const o = opened(model, model.projects.map((p) => p.node.id));
    expect(ends(o, fx.edges[6]!)).toEqual([]);
    expect(o.resolveAnchor(ids.q1.id)).toBeNull();
    expect(o.resolveAnchor(ids.r.id)).toBeNull();
    expect(o.resolveAnchor('not-a-node')).toBeNull();
  });

  it('are start-together only when every edge behind them is a project-to-project SS edge', () => {
    const ss = (e: Edge): Edge => ({ ...e, edge_type: 'SS' });
    const { model, ids } = setup((fx) => [ss(fx.edge(fx.ids.p6, fx.ids.p7)), ss(fx.edge(fx.ids.t10, fx.ids.p5))]);
    const kind = (from: string) => opened(model, []).itemLinks.find((l) => l.from === from && (l.to === ids.p7.id || l.to === ids.p5.id))!.kind;
    const links = opened(model, []).itemLinks;
    expect(links.find((l) => l.to === ids.p7.id)!.kind).toBe('SS');
    expect(links.find((l) => l.from === ids.p6.id && l.to === ids.p5.id)!.kind).toBe('FS'); // a task's edge
    expect(kind(ids.p4.id)).toBe('FS');
  });
});

describe('tracing a chain', () => {
  const has = (set: ReadonlySet<string>, ...nodes: Node[]) => nodes.map((n) => set.has(n.id));

  it('follows dependencies all the way up and down, and no further', () => {
    const { model, ids, fx } = setup();
    const { nodes, edges } = traceFrom(model, [ids.t8.id]); // Send manuscript, in Beta readers
    // up: Draft's chapter and Revise's opening; then what Revise as a whole waits on
    expect(has(nodes, ids.t3, ids.t6, ids.p1, ids.t1)).toEqual([true, true, true, true]);
    // down: what waits on Beta readers as a whole
    expect(has(nodes, ids.t9)).toEqual([true]);
    // not on the way: an unlinked project, and a sibling task nothing here needs
    expect(has(nodes, ids.p6, ids.t10, ids.t7, ids.t4)).toEqual([false, false, false, false]);
    expect([...edges].sort()).toEqual([1, 2, 3, 4].map((i) => fx.edges[i]!.id));
  });

  it('a dependency on a project covers every task in it, and one on a task group its tasks', () => {
    const { model, ids } = setup((fx) => [fx.edge(fx.ids.m1, fx.ids.t10)]);
    expect(has(traceFrom(model, [ids.p1.id]).nodes, ids.p3, ids.m1, ids.t5, ids.t6, ids.t7)).toEqual(Array(5).fill(true)); // Research → Revise
    expect(has(traceFrom(model, [ids.t5.id]).nodes, ids.t10)).toEqual([true]); // in Opening, which Morning pages waits on
    expect(has(traceFrom(model, [ids.t7.id]).nodes, ids.t10)).toEqual([false]); // beside it, not in it
  });

  it('does not leave the roadmap', () => {
    const { model, ids } = setup();
    const { nodes, edges } = traceFrom(model, [ids.t10.id]); // only a task in another roadmap leads to it
    expect([[...nodes], edges.size]).toEqual([[ids.t10.id], 0]);
  });

  it('goes both ways round a loop rolled up from tasks', () => {
    // Draft waits on Research (t1→t2); now Research's new task waits on Draft, and Habit waits on that
    let late!: Node;
    const { model, ids, edges } = setup((fx) => {
      late = fx.node('task', 'Follow up', fx.ids.p1);
      return [fx.edge(fx.ids.p2, late), fx.edge(fx.ids.p1, fx.ids.p2), fx.edge(late, fx.ids.t10)];
    });
    const trace = traceFrom(model, [ids.p2.id]);
    expect(has(trace.nodes, late, ids.t10)).toEqual([true, true]);
    expect(trace.edges.has(edges.at(-1)!.id)).toBe(true);
  });

  it('lights what holds any of it', () => {
    const { model, ids } = setup();
    const lit = litIds(model, traceFrom(model, [ids.t8.id]));
    expect(has(lit, ids.m1, ids.p3, ids.p4)).toEqual([true, true, true]); // Opening holds t6
    expect(has(lit, ids.p6, ids.p7)).toEqual([false, false]);
  });

  it('reads out the dependencies straight in and out', () => {
    const { model, ids } = setup((fx) => [fx.edge(fx.ids.t2, fx.ids.t8)]);
    expect(traceReadout(model, [ids.p4.id], 'Beta readers')).toBe('Beta readers · waits on 3 from Draft act two, Revise act one · unblocks 1 in Final draft');
    expect(traceReadout(model, [ids.t6.id], 'Rewrite opening')).toBe('Rewrite opening · unblocks 1 in Beta readers');
    expect(traceReadout(model, [ids.p6.id], 'Writing habit')).toBe('Writing habit');
  });
});

describe('the look', () => {
  it('eases from 0 to 1 without turning back', () => {
    expect([ease(-1), ease(0), ease(1), ease(2)]).toEqual([0, 0, 1, 1]);
    let last = 0;
    for (let x = 0; x <= 1.0001; x += 0.01) {
      const y = ease(x);
      expect(y).toBeGreaterThanOrEqual(last);
      last = y;
    }
    // cubic-bezier(0.4, 0, 0.2, 1) at its middle
    expect(ease(0.5)).toBeCloseTo(0.7756, 3);
  });

  it('draws a link thicker the more it carries, up to 4px', () => {
    expect([1, 2, 3, 4, 5, 6].map(weightOf)).toEqual([1.5, 2.25, 3, 3.75, 4, 4]);
  });
});
