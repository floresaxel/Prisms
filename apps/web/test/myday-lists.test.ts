/**
 * The lists My Day's main card offers in its title dropdown, and what each one
 * holds (apps/web/src/myday-lists.ts).
 */
import { buildEdgeIndex, SYNC_ROW_DEFAULTS, type Edge, type Node } from '@prisms/core';
import type { BlockedTask, MyDayItem } from '@prisms/ui';
import { describe, expect, it } from 'vitest';

import { legacyPinWrites } from '../src/components/useMigrateLocalPins';
import { buildMyDayLists, emptyText, isMyDayListKey, isPinnedIn, isUniversallyPinned, newestFirst, pinnedFirst, pinnedLists, pinnedNodesFirst, PINS_ATTR, UNIVERSAL_PIN_ATTR, withPin, withUniversalPin } from '../src/myday-lists';
import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();

// the fixture creates every node at one instant — give the open tasks their own
const at = (n: Node, created_at: string): Node => ({ ...n, created_at });
const t2 = at(ids.t2, '2026-03-01T00:00:00Z');
const t3 = at({ ...ids.t3, due_date: '2026-05-01' }, '2026-03-04T00:00:00Z'); // overdue
const t4 = at(ids.t4, '2026-03-02T00:00:00Z');
const t6 = at({ ...ids.t6, due_date: '2026-06-02' }, '2026-03-03T00:00:00Z'); // due today: not overdue
const t7 = at({ ...ids.t7, due_date: '2026-04-01' }, '2026-03-05T00:00:00Z'); // blocked, and overdue
const t9 = at(ids.t9, '2026-03-06T00:00:00Z'); // running

const item = (n: Node): MyDayItem =>
  ({ task: n, projectId: null, projectTitle: null, priority: null, status: 'available', progress: { estimateMinutes: null, consumedMinutes: 0, ratio: null, percent: 0 } }) as unknown as MyDayItem;
const blockedTask = (n: Node): BlockedTask => ({ task: n, blockedBy: [], unverified: [] });

let edgeSeq = 0;
const edge = (from: Node, to: Node): Edge =>
  ({
    id: `edge-${(edgeSeq += 1)}`,
    user_id: ids.v.user_id,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
    ...SYNC_ROW_DEFAULTS,
    predecessor_id: from.id,
    successor_id: to.id,
    edge_type: 'FS',
    lag_minutes: 0,
  }) as Edge;

// t2 → t7 → t4 (a chain: t2 holds up two), t3 → t4 (one), t6 → t1 (done: holds up nothing)
const edges = buildEdgeIndex([edge(ids.t2, ids.t7), edge(ids.t7, ids.t4), edge(ids.t3, ids.t4), edge(ids.t6, ids.t1)]);

const lists = buildMyDayLists({
  available: [item(t2), item(t3), item(t4), item(t6), item(t9)],
  blocked: [blockedTask(t7)],
  running: new Set([t9.id]),
  tree,
  edges,
  today: '2026-06-02',
  // Started: t2 clocked into earlier, t7 (blocked) later, t9 last — but it is running;
  // t3 and t6 only have a step ticked off (t2 has one too)
  lastClockIn: new Map([
    [t2.id, 100],
    [t7.id, 300],
    [t9.id, 400],
  ]),
  stepsDone: new Set([t3.id, t6.id, t2.id]),
});
const titles = (key: Parameters<typeof lists.rows>[0]) => lists.rows(key).map((r) => r.task.title);

describe('buildMyDayLists', () => {
  it('offers the five lists, All Available first, with their counts', () => {
    expect(lists.options.map((o) => [o.key, o.label, o.count])).toEqual([
      ['available', 'All Available', 4],
      ['started', 'Started', 4],
      ['blocked', 'Blocked', 1],
      ['bottlenecks', 'Bottlenecks', 3],
      ['overdue', 'Overdue', 2],
    ]);
  });

  it('offers By priority once a board has something to say, in the order it was given', () => {
    const ranked = [t4, t2, t6].map((n, i) => ({ ...item(n), priority: 5 - i, rank: i + 1 }));
    const l = buildMyDayLists({ available: [...ranked, { ...item(t3), rank: null }], blocked: [], running: new Set(), tree, edges: buildEdgeIndex([]), today: '2026-06-02' });
    expect(l.options.map((o) => o.key).slice(0, 2)).toEqual(['available', 'priority']);
    expect(l.rows('priority').map((r) => r.task.id)).toEqual([t4, t2, t6, t3].map((n) => n.id));
  });

  it('lists All Available newest first, without the running task', () => {
    expect(titles('available')).toEqual(['Write ch. 12', 'Rewrite opening', 'Pick a title', 'Write ch. 11']);
  });

  it('lists Started: time logged or a step ticked off, last clocked into first, steps-only after (newest first)', () => {
    expect(titles('started')).toEqual([
      'Fix POV slips', // clocked into last (blocked rows count too)
      'Write ch. 11', // clocked into before that (and a step done)
      'Write ch. 12', // only a step done — newer
      'Rewrite opening', // only a step done
    ]);
    // t4 has neither; t9 is running (its own run card)
    expect(titles('started')).not.toContain('Pick a title');
    expect(titles('started')).not.toContain('Write issue 2');
  });

  it('Started is empty when nothing was clocked into and no step ticked off', () => {
    const none = buildMyDayLists({ available: [item(t2)], blocked: [], running: new Set(), tree, edges, today: '2026-06-02' });
    expect(none.rows('started')).toEqual([]);
  });

  it('lists the blocked tasks as blocked rows, with their project', () => {
    const [row] = lists.rows('blocked');
    expect(row?.task.title).toBe('Fix POV slips');
    expect(row?.item).toBeNull();
    expect(row?.blocked?.task.id).toBe(t7.id);
    expect(row?.projectTitle).toBe('Revise act one');
  });

  it('ranks bottlenecks by the open tasks they hold up down the chain, then newest first', () => {
    expect(lists.rows('bottlenecks').map((r) => [r.task.title, r.holdsUp])).toEqual([
      ['Write ch. 11', 2], // t7 and, through it, t4
      ['Fix POV slips', 1], // newer than t3
      ['Write ch. 12', 1],
    ]);
  });

  it('lists the tasks due before today as overdue, blocked ones too, newest first', () => {
    expect(titles('overdue')).toEqual(['Fix POV slips', 'Write ch. 12']);
  });
});

describe('pins and order', () => {
  it('puts pinned rows on top, each group keeping its order', () => {
    const rows = lists.rows('available');
    const pinned = new Set([t2.id, t6.id]);
    expect(pinnedFirst(rows, (task) => pinned.has(task.id)).map((r) => r.task.title)).toEqual(['Rewrite opening', 'Write ch. 11', 'Write ch. 12', 'Pick a title']);
  });

  it('keeps pins on the task, per list, leaving the rest of the bag alone', () => {
    const task = { ...t2, attributes: { location: 'Library' } } as Node;
    const once = { ...task, attributes: withPin(task, 'overdue', true) } as Node;
    expect(once.attributes).toEqual({ location: 'Library', [PINS_ATTR]: ['overdue'] });
    expect(isPinnedIn(once, 'overdue')).toBe(true);
    expect(isPinnedIn(once, 'available')).toBe(false);
    // a second list joins in list order; unpinning the last drops the key
    const twice = { ...once, attributes: withPin(once, 'available', true) } as Node;
    expect(pinnedLists(twice)).toEqual(['available', 'overdue']);
    const back = { ...twice, attributes: withPin({ ...twice, attributes: withPin(twice, 'overdue', false) } as Node, 'available', false) } as Node;
    expect(back.attributes).toEqual({ location: 'Library' });
    // anything malformed reads as no pins
    expect(pinnedLists({ ...task, attributes: { [PINS_ATTR]: 'available' } } as Node)).toEqual([]);
    expect(pinnedLists({ ...task, attributes: { [PINS_ATTR]: ['nope', 'blocked'] } } as Node)).toEqual(['blocked']);
  });

  it('moves pins saved on this device the old way onto their tasks', () => {
    const raw = JSON.stringify({ available: [ids.t2.id, 'gone'], overdue: [ids.t2.id, ids.t3.id], bogus: [ids.t4.id] });
    const writes = legacyPinWrites(raw, tree);
    expect([...writes.keys()].sort()).toEqual([ids.t2.id, ids.t3.id].sort());
    expect(writes.get(ids.t2.id)).toEqual({ [PINS_ATTR]: ['available', 'overdue'] });
    expect(writes.get(ids.t3.id)).toEqual({ [PINS_ATTR]: ['overdue'] });
    expect(legacyPinWrites('not json', tree).size).toBe(0);
  });

  it('orders newest first, ties by id', () => {
    expect([t2, t4, t9].sort(newestFirst).map((n) => n.title)).toEqual(['Write issue 2', 'Pick a title', 'Write ch. 11']);
    const same = { ...t2, id: 'b' };
    expect(newestFirst({ ...t2, id: 'a' }, same)).toBe(-1);
  });

  it('orders by the instant, whatever form each timestamp is written in', () => {
    // as written on this device, then as the server's copy syncs down: as text, "T" sorts after " "
    const local = at(ids.t2, '2026-12-03T12:23:28.500Z');
    const synced = at(ids.t3, '2026-12-03 12:23:28.654411+00');
    expect([local, synced].sort(newestFirst).map((n) => n.id)).toEqual([ids.t3.id, ids.t2.id]);
    expect([synced, local].sort(newestFirst).map((n) => n.id)).toEqual([ids.t3.id, ids.t2.id]);
  });

  it('accepts only list keys, and has an empty line for each', () => {
    for (const k of ['available', 'started', 'blocked', 'bottlenecks', 'overdue']) {
      expect(isMyDayListKey(k)).toBe(true);
      expect(emptyText(k as 'available')).not.toBe('');
    }
    for (const k of [null, '', 'todo', 42]) expect(isMyDayListKey(k)).toBe(false);
  });

  it('supports universal pinning across all My Day lists and plain node arrays', () => {
    const base = { ...ids.t2, attributes: { location: 'Desk' } } as Node;
    const pinned = { ...base, attributes: withUniversalPin(base, true) } as Node;
    expect(isUniversallyPinned(pinned)).toBe(true);
    expect(pinned.attributes).toEqual({ location: 'Desk', [UNIVERSAL_PIN_ATTR]: true });
    for (const k of ['available', 'started', 'blocked', 'bottlenecks', 'overdue'] as const) {
      expect(isPinnedIn(pinned, k)).toBe(true);
    }
    // Unpinning from a list also clears the universal pin while preserving unrelated keys
    expect(withPin(pinned, 'available', false)).toEqual({ location: 'Desk' });
    expect(withUniversalPin(pinned, false)).toEqual({ location: 'Desk' });

    const ordered = pinnedNodesFirst([ids.t3, pinned, ids.t4], isUniversallyPinned);
    expect(ordered.map((n) => n.id)).toEqual([pinned.id, ids.t3.id, ids.t4.id]);
  });
});
