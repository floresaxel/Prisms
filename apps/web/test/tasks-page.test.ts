/** The Tasks screen's rules (src/tasks-page.ts): room, days, order, filters, how many rows. */
import { buildEdgeIndex, buildTreeIndex, type Edge, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { BAR_TABS_W, byUrgency, dateOfDay, dayHead, dayKeyOf, dayParts, DAYS_MIN_W, daysLate, dueWord, NARROW_W, nodeSnapshots, openNote, passesFilter, projectOf, shortMinutes, shownRows, sortOrderAtEnd, tasksLayout, TIGHT_W, waitsOn } from '../src/tasks-page';
import { shapeFixture } from './util/shape-fixture';

const TODAY = '2026-12-21'; // a Monday
const { ids } = shapeFixture();
const task = (id: string, extra: Partial<Node> = {}): Node => ({ ...ids.t2, id, title: id, due_date: null, attributes: {}, ...extra });

describe('tasksLayout', () => {
  it('draws the days only where there is room, and groups by day instead below that', () => {
    expect(tasksLayout(0)).toEqual({ className: '', days: true, tabsInBar: true }); // not measured yet
    expect(tasksLayout(TIGHT_W)).toEqual({ className: '', days: true, tabsInBar: true });
    expect(tasksLayout(TIGHT_W - 1).className).toBe(' px-tl--tight');
    expect(tasksLayout(BAR_TABS_W - 1)).toMatchObject({ days: true, tabsInBar: false });
    expect(tasksLayout(DAYS_MIN_W - 1)).toEqual({ className: ' px-tl--plain', days: false, tabsInBar: false });
    expect(tasksLayout(NARROW_W - 1).className).toBe(' px-tl--plain px-tl--narrow');
  });
});

describe('days', () => {
  it('puts a date in its column: late ones wait in today’s, past a week is later', () => {
    expect(dayKeyOf(null, TODAY)).toBeNull();
    expect(dayKeyOf('2026-12-01', TODAY)).toBe(0);
    expect(dayKeyOf(TODAY, TODAY)).toBe(0);
    expect(dayKeyOf('2026-12-22', TODAY)).toBe(1);
    expect(dayKeyOf('2026-12-28', TODAY)).toBe(7);
    expect(dayKeyOf('2026-12-29', TODAY)).toBe('later');
  });
  it('gives each column its date, across the new year, and Later two weeks', () => {
    expect(dateOfDay(0, TODAY)).toBe(TODAY);
    expect(dateOfDay(5, '2026-12-29')).toBe('2027-01-03');
    expect(dateOfDay('later', TODAY)).toBe('2027-01-04');
  });
  it('names the columns', () => {
    expect(dayHead(0, TODAY)).toBe('Today');
    expect(dayHead(1, TODAY)).toBe('Tue 22');
    expect(dayHead(7, '2026-12-26')).toBe('Sat 2');
    expect(dayHead('later', TODAY)).toBe('Later');
    // in two parts for its heading, today by its own name too
    expect(dayParts(0, TODAY)).toEqual({ week: 'Mon', day: '21' });
    expect(dayParts(7, '2026-12-26')).toEqual({ week: 'Sat', day: '02' });
    expect(dayParts('later', TODAY)).toEqual({ week: 'Later', day: null });
  });
  it('counts late days, and says near dates in words', () => {
    expect(daysLate('2026-12-18', TODAY)).toBe(3);
    expect(daysLate(TODAY, TODAY)).toBe(0);
    expect(daysLate(null, TODAY)).toBe(0);
    expect(dueWord(TODAY, TODAY, 'dd-mmm')).toBe('Today');
    expect(dueWord('2026-12-22', TODAY, 'dd-mmm')).toBe('Tomorrow');
    expect(dueWord('2026-12-27', TODAY, 'dd-mmm')).toBe('Sun');
    expect(dueWord('2026-12-28', TODAY, 'dd-mmm')).toBe('28/Dec'); // a week on, "Mon" would read as today
    expect(dueWord('2026-12-18', TODAY, 'mmm-dd')).toBe('Dec 18');
  });
});

describe('text', () => {
  it('writes a duration without an empty half, and a group’s note', () => {
    expect([5, 60, 90, 480].map(shortMinutes)).toEqual(['5m', '1h', '1h 30m', '8h']);
    expect(openNote([task('a', { estimate_minutes: 45 }), task('b', { estimate_minutes: 60 }), task('c', { estimate_minutes: null })])).toBe('3 open, 1h 45m');
    expect(openNote([task('a', { estimate_minutes: null })])).toBe('1 open');
    expect(openNote([])).toBe('0 open');
  });
});

describe('order', () => {
  it('pinned first, blocked last; between them the soonest due, then the newest', () => {
    const rows = [
      task('old', { created_at: '2026-01-01T00:00:00Z' }),
      task('new', { created_at: '2026-03-01T00:00:00Z' }),
      task('held', { due_date: '2026-12-01' }),
      task('soon', { due_date: '2026-12-22' }),
      task('late', { due_date: '2026-12-18' }),
      task('pin', { attributes: { tasks_pinned: true } }),
      task('pinned everywhere', { attributes: { pinned: true }, due_date: '2026-12-30' }),
    ];
    expect(rows.sort(byUrgency((id) => id === 'held')).map((t) => t.id)).toEqual(['pinned everywhere', 'pin', 'late', 'soon', 'new', 'old', 'held']);
  });
  it('shows the first rows, any that must stay, and never hides just one', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7, 8];
    expect(shownRows(rows, 5, false, () => false)).toEqual([1, 2, 3, 4, 5]);
    expect(shownRows(rows, 5, false, (n) => n === 7)).toEqual([1, 2, 3, 4, 5, 7]);
    expect(shownRows(rows, 5, true, () => false)).toEqual(rows);
    expect(shownRows(rows.slice(0, 6), 5, false, () => false)).toHaveLength(6);
  });
});

describe('nodeSnapshots', () => {
  it('gives the same copy until the node is changed, even when it is changed in place', () => {
    const of = nodeSnapshots();
    const live = task('live');
    const first = of(live);
    expect(first).not.toBe(live);
    expect(of(live)).toBe(first);
    Object.assign(live, { due_date: '2026-12-23' }); // how the live tree takes a change
    const second = of(live);
    expect(second).not.toBe(first);
    expect(first.due_date).toBeNull();
    expect(second.due_date).toBe('2026-12-23');
    expect(of(live)).toBe(second);
  });
});

describe('the tree', () => {
  const second: Node = { ...ids.p1, id: 'p-other', title: 'Other', sort_order: 'z9' };
  const inside = task('inside', { parent_id: ids.p1.id, sort_order: 'a5' });
  const tree = buildTreeIndex([ids.v, ids.r1, ids.p1, second, inside]);
  it('filters by project or vision, and hides Unassigned while it does', () => {
    expect(passesFilter(tree, null, { kind: 'all' })).toBe(true);
    expect(passesFilter(tree, null, { kind: 'projects', projectIds: [ids.p1.id] })).toBe(false);
    expect(passesFilter(tree, ids.p1.id, { kind: 'projects', projectIds: [ids.p1.id] })).toBe(true);
    expect(passesFilter(tree, second.id, { kind: 'projects', projectIds: [ids.p1.id] })).toBe(false);
    expect(passesFilter(tree, ids.p1.id, { kind: 'vision', visionId: ids.v.id })).toBe(true);
    expect(passesFilter(tree, ids.p1.id, { kind: 'vision', visionId: 'another' })).toBe(false);
  });
  it('names what a blocked task waits on, while that is still open', () => {
    const edges = buildEdgeIndex([{ id: 'e', predecessor_id: inside.id, successor_id: 'next', edge_type: 'FS', lag_minutes: 0, deleted_at: null } as unknown as Edge]);
    expect(waitsOn(tree, edges, 'next')).toBe('waits on inside');
    expect(waitsOn(buildTreeIndex([{ ...inside, completed_at: '2026-12-20T10:00:00Z' }]), edges, 'next')).toBe('');
    expect(waitsOn(tree, edges, inside.id)).toBe('');
  });
  it('finds a task’s project, and the end of a project’s list', () => {
    expect(projectOf(tree, inside.id)?.id).toBe(ids.p1.id);
    expect(sortOrderAtEnd(tree, ids.p1.id) > inside.sort_order).toBe(true);
    expect(sortOrderAtEnd(tree, second.id)).toBeTruthy();
  });
});
