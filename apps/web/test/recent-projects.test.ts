/**
 * The capture bars' project list: last clocked into first (apps/web/src/recent-projects.ts).
 */
import { buildTreeIndex, type Node } from '@prisms/core';
import type { PromoteTarget } from '@prisms/ui';
import { describe, expect, it } from 'vitest';

import { byLastActivity, byLastClockIn, lastClockInByTarget, lastClockInByTask } from '../src/recent-projects';
import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();
// p1 Draft act two (t1–t4), p2 Revise act one (milestone m1 with t5/t6; t7, t8), p3 Newsletter (t9, t10)
const azTargets: PromoteTarget[] = [
  { id: ids.p1.id, title: 'Draft act two', type: 'project' },
  { id: ids.p3.id, title: 'Newsletter', type: 'project' },
  { id: ids.m1.id, title: 'Opening', type: 'milestone' },
  { id: ids.p2.id, title: 'Revise act one', type: 'project' },
];
const clock = (task: { id: string }, started_at: string, extra: Record<string, unknown> = {}) => ({ task_id: task.id, started_at, ...extra });
const titles = (ts: PromoteTarget[]) => ts.map((t) => t.title);

describe('lastClockInByTask', () => {
  it('keeps each task’s latest start, reading both timestamp forms, skipping deleted entries', () => {
    const last = lastClockInByTask([
      clock(ids.t2, '2026-12-01T09:00:00Z'),
      clock(ids.t2, '2026-12-02 09:00:00.5+00'),
      clock(ids.t3, '2026-12-03T09:00:00Z', { deleted_at: '2026-12-03T10:00:00Z' }),
    ]);
    expect(last.get(ids.t2.id)).toBe(Date.parse('2026-12-02T09:00:00.500Z'));
    expect(last.has(ids.t3.id)).toBe(false);
  });
});

describe('byLastClockIn', () => {
  it('keeps the A–Z order when nothing was ever clocked into', () => {
    expect(titles(byLastClockIn(azTargets, tree, []))).toEqual(['Draft act two', 'Newsletter', 'Opening', 'Revise act one']);
  });

  it('puts the project clocked into last first, then the one before; the rest stay A–Z after them', () => {
    const entries = [clock(ids.t2, '2026-12-01T09:00:00Z'), clock(ids.t9, '2026-12-02T09:00:00Z')];
    expect(titles(byLastClockIn(azTargets, tree, entries))).toEqual(['Newsletter', 'Draft act two', 'Opening', 'Revise act one']);
  });

  it('counts a project’s LATEST clock-in, not its first or how many', () => {
    const entries = [
      clock(ids.t2, '2026-12-01T09:00:00Z'),
      clock(ids.t3, '2026-12-01T10:00:00Z'),
      clock(ids.t9, '2026-12-03T09:00:00Z'),
      clock(ids.t4, '2026-12-04T09:00:00Z'),
    ];
    expect(titles(byLastClockIn(azTargets, tree, entries)).slice(0, 2)).toEqual(['Draft act two', 'Newsletter']);
  });

  it('a task under a milestone moves the milestone and its project up', () => {
    const entries = [clock(ids.t9, '2026-12-01T09:00:00Z'), clock(ids.t6, '2026-12-02T09:00:00Z')];
    expect(titles(byLastClockIn(azTargets, tree, entries))).toEqual(['Opening', 'Revise act one', 'Newsletter', 'Draft act two']);
  });

  it('reads both timestamp forms, and skips deleted or unreadable entries', () => {
    const entries = [
      clock(ids.t2, '2026-12-01 09:00:00.123456+00'), // as synced from the server
      clock(ids.t9, '2026-12-01T08:00:00Z'), // as written on this device: earlier
      clock(ids.t7, '2026-12-09T09:00:00Z', { deleted_at: '2026-12-09T10:00:00Z' }),
      clock(ids.t7, 'not a time'),
    ];
    expect(titles(byLastClockIn(azTargets, tree, entries)).slice(0, 2)).toEqual(['Draft act two', 'Newsletter']);
    expect(lastClockInByTarget(tree, entries).has(ids.p2.id)).toBe(false);
  });
});

describe('byLastActivity', () => {
  /** The fixture's tree, with some of its tasks added at these times. */
  const added = (at: Record<string, string>) =>
    buildTreeIndex([...tree.byId.values()].map((n) => ({ ...n, created_at: at[n.id] ?? '2026-01-01T00:00:00Z' }) as Node));

  it('goes by whichever came last, a clock-in or a task added', () => {
    const at = added({ [ids.t9.id]: '2026-12-02T09:00:00Z', [ids.t2.id]: '2026-11-01T09:00:00Z' });
    expect(titles(byLastActivity(azTargets, at, []))[0]).toBe('Newsletter');
    // clocked into after Newsletter got its task…
    expect(titles(byLastActivity(azTargets, at, [clock(ids.t2, '2026-12-03T09:00:00Z')])).slice(0, 2)).toEqual(['Draft act two', 'Newsletter']);
    // …and before it
    expect(titles(byLastActivity(azTargets, at, [clock(ids.t2, '2026-12-01T09:00:00Z')])).slice(0, 2)).toEqual(['Newsletter', 'Draft act two']);
  });

  it('a task added to a milestone moves it and its project up; untouched projects stay A–Z at the end', () => {
    expect(titles(byLastActivity(azTargets, added({ [ids.t6.id]: '2026-12-02 09:00:00+00' }), [])).slice(0, 2)).toEqual(['Opening', 'Revise act one']);
    const bare = buildTreeIndex([...tree.byId.values()].filter((n) => n.node_type !== 'task'));
    expect(titles(byLastActivity(azTargets, bare, []))).toEqual(azTargets.map((t) => t.title));
  });
});
