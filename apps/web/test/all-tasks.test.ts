/**
 * Tasks › By date: what each mode holds, its order, and the pin (apps/web/src/all-tasks.ts).
 */
import { buildTreeIndex, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { ALL_TASKS_PIN_ATTR, BY_DATE_MIN_HEIGHT_PX, byDateRows, fitByDateHeightPx, isByDateMode, isPinnedOnAllTasks, withAllTasksPin } from '../src/all-tasks';
import { UNIVERSAL_PIN_ATTR } from '../src/myday-lists';
import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();
const allTaskIds = [ids.t1, ids.t2, ids.t3, ids.t4, ids.t5, ids.t6, ids.t7, ids.t8, ids.t9, ids.t10].map((n) => n.id).sort();
const doneIds = new Set([ids.t1, ids.t5, ids.t8, ids.t10].map((n) => n.id));

describe('byDateRows', () => {
  it('All holds every task — open and done, at any depth — and nothing else', () => {
    const rows = byDateRows(tree, [], 'all');
    expect(rows.map((r) => r.task.id).sort()).toEqual(allTaskIds);
    for (const r of rows) expect(r.state).toBe(doneIds.has(r.task.id) ? 'done' : 'open');
  });

  it('Open leaves out done tasks', () => {
    const rows = byDateRows(tree, [], 'open');
    expect(rows.map((r) => r.task.id).sort()).toEqual(allTaskIds.filter((id) => !doneIds.has(id)));
    expect(rows.every((r) => r.state === 'open')).toBe(true);
  });

  it('All adds the recently deleted (never pinned, never twice); Open never shows them', () => {
    const gone: Node = { ...ids.t2, id: '00000000-0000-4000-8000-000000000998', title: 'Gone', created_at: '2027-01-01T00:00:00Z', attributes: { [ALL_TASKS_PIN_ATTR]: true } };
    const restored = { task: ids.t3, projectId: ids.p1.id, projectTitle: ids.p1.title }; // back in the tree already
    const deleted = [{ task: gone, projectId: null, projectTitle: null }, restored];
    const all = byDateRows(tree, deleted, 'all');
    expect(all[0]).toMatchObject({ state: 'deleted', pinned: false, task: { title: 'Gone' } });
    expect(all.filter((r) => r.task.id === ids.t3.id)).toHaveLength(1);
    expect(byDateRows(tree, deleted, 'open').some((r) => r.state === 'deleted')).toBe(false);
  });

  it('reads newest first, carries the project above, and puts pinned tasks on top', () => {
    const at = (n: Node, created_at: string, extra: Partial<Node> = {}): Node => ({ ...n, created_at, ...extra });
    const capture: Node = { ...ids.t2, id: '00000000-0000-4000-8000-000000000999', parent_id: null, node_type: 'activity', title: 'Loose idea', created_at: '2026-03-09T00:00:00Z' };
    const rows: Node[] = [
      ids.v, ids.r1, ids.p1, ids.p2, ids.m1,
      at(ids.t2, '2026-03-01T00:00:00Z'),
      at(ids.t3, '2026-03-05T00:00:00Z'),
      at(ids.t6, '2026-03-03T00:00:00Z', { attributes: { [ALL_TASKS_PIN_ATTR]: true } }),
      at(ids.t7, '2026-03-07T00:00:00Z', { attributes: { [ALL_TASKS_PIN_ATTR]: true } }),
      capture,
    ];
    const got = byDateRows(buildTreeIndex(rows), [], 'open');
    expect(got.map((r) => r.task.title)).toEqual(['Fix POV slips', 'Rewrite opening', 'Loose idea', 'Write ch. 12', 'Write ch. 11']);
    expect(got[1]!.projectTitle).toBe('Revise act one'); // through the milestone
    expect(got[2]!.projectId).toBeNull(); // an Unassigned capture
  });
});

describe('modes and the pin', () => {
  it('knows its modes', () => {
    expect(isByDateMode('all')).toBe(true);
    expect(isByDateMode('open')).toBe(true);
    expect(isByDateMode('done')).toBe(false);
    expect(isByDateMode(null)).toBe(false);
  });

  it('pins and unpins without touching the rest of the bag', () => {
    const task = { ...ids.t2, attributes: { location: 'Desk', myday_pins: ['available'] } } as Node;
    const pinned = { ...task, attributes: withAllTasksPin(task, true) } as Node;
    expect(isPinnedOnAllTasks(pinned)).toBe(true);
    expect(pinned.attributes).toEqual({ location: 'Desk', myday_pins: ['available'], [ALL_TASKS_PIN_ATTR]: true });
    expect(withAllTasksPin(pinned, false)).toEqual(task.attributes);
  });

  it('treats universal attributes.pinned as pinned on By date and clears it on unpin', () => {
    const uni = { ...ids.t2, attributes: { location: 'Studio', [UNIVERSAL_PIN_ATTR]: true } } as Node;
    expect(isPinnedOnAllTasks(uni)).toBe(true);
    expect(withAllTasksPin(uni, false)).toEqual({ location: 'Studio' });
  });

  it('fits By date height dynamically to available space with a safe floor', () => {
    expect(fitByDateHeightPx(640)).toBe(640);
    expect(fitByDateHeightPx(640.7, 20)).toBe(620);
    expect(fitByDateHeightPx(90)).toBe(BY_DATE_MIN_HEIGHT_PX);
    expect(fitByDateHeightPx(Number.NaN)).toBeUndefined();
  });
});
