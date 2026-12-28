/** The rules of Tasks › All at once (src/tasks-once.ts): the lights, a row's weight and end, the columns. */
import { describe, expect, it } from 'vitest';
import type { Node } from '@prisms/core';

import { closedNote, columnsFor, doneLately, endWord, leaveOnlyClosed, LIGHTS, litBy, NO_CLOSED, onceCut, toggleClosed, toggleOnlyClosed, weightOf, type LightKey } from '../src/tasks-once';

const TODAY = '2026-12-21';
const task = (due: string | null, estimate: number | null = null) => ({ due_date: due, estimate_minutes: estimate }) as unknown as Node;

describe('the lights', () => {
  const lights = (t: Node, blocked = false) => LIGHTS.filter((l) => l.key !== 'all' && l.lit(t, TODAY, blocked)).map((l) => l.key);

  it('each date is under exactly one of them', () => {
    expect(lights(task('2026-12-18'))).toEqual(['late']);
    expect(lights(task(TODAY))).toEqual(['today']);
    expect(lights(task('2026-12-22'))).toEqual(['tomorrow']);
    expect(lights(task('2026-12-23'))).toEqual(['week']);
    expect(lights(task('2026-12-28'))).toEqual(['week']);
    expect(lights(task('2026-12-29'))).toEqual(['later']);
    expect(lights(task(null))).toEqual(['none']);
  });

  it('points out short tasks that can be done, and blocked ones whatever they take', () => {
    expect(litBy('short')(task(null, 15), TODAY, false)).toBe(true);
    expect(litBy('short')(task(null, 16), TODAY, false)).toBe(false);
    expect(litBy('short')(task(null), TODAY, false)).toBe(false); // nobody said how long
    expect(lights(task(null, 5), true)).toEqual(['none', 'blocked']);
    expect(litBy('all')(task(null), TODAY, true)).toBe(true);
  });
});

describe('a row', () => {
  it('is heavier the sooner it is due', () => {
    expect(['2026-12-01', TODAY, '2026-12-22', '2026-12-25', '2027-02-01', null].map((d) => weightOf(d, TODAY))).toEqual([0, 0, 1, 2, 3, 4]);
  });

  it('ends with how late it is, its date, or else how long it takes', () => {
    const end = (t: Node, light: LightKey = 'all') => endWord(t, TODAY, 'dd/mmm', light);
    expect(end(task('2026-12-18', 60))).toBe('3d late');
    expect(end(task('2026-12-22', 60))).toBe('Tomorrow');
    expect(end(task(null, 90))).toBe('1h 30m');
    expect(end(task(null))).toBe('');
    expect(end(task('2026-12-22', 10), 'short')).toBe('10m'); // what that light is about
    expect(end(task('2026-12-22'), 'short')).toBe('Tomorrow');
  });

  it('Done goes back a week', () => {
    const now = Date.parse('2026-12-21T12:00:00Z');
    expect(doneLately('2026-12-15T12:00:00Z', now)).toBe(true);
    expect(doneLately('2026-12-14T11:00:00Z', now)).toBe(false);
    expect(doneLately(null, now)).toBe(false);
    expect(doneLately('2026-12-01T12:00:00Z', now, 28)).toBe(true); // "Show older"
  });
});

describe('closed tasks', () => {
  const ALL = ['done', 'deleted', 'archived'] as const;

  it('each section goes on and off by itself, beside the open tasks', () => {
    const done = toggleClosed(NO_CLOSED, 'done');
    expect(done).toEqual({ on: ['done'], only: false, lent: false });
    expect(toggleClosed(done, 'deleted').on).toEqual(['done', 'deleted']);
    expect(toggleClosed(done, 'done')).toEqual(NO_CLOSED);
  });

  it('the line over them shows them alone: all of them, unless some are picked', () => {
    const alone = toggleOnlyClosed(NO_CLOSED, ALL);
    expect(alone).toMatchObject({ on: [...ALL], only: true });
    expect(toggleOnlyClosed(alone, ALL)).toEqual(NO_CLOSED); // it turned them on, so it turns them off
    const picked = toggleOnlyClosed(toggleClosed(NO_CLOSED, 'deleted'), ALL);
    expect(picked).toMatchObject({ on: ['deleted'], only: true });
    expect(leaveOnlyClosed(picked)).toEqual({ on: ['deleted'], only: false, lent: false }); // yours stay
  });

  it('what you change while they are alone is yours; with none left the open tasks are back', () => {
    const two = toggleClosed(toggleOnlyClosed(NO_CLOSED, ALL), 'archived');
    expect(two).toEqual({ on: ['done', 'deleted'], only: true, lent: false });
    expect(leaveOnlyClosed(two).on).toEqual(['done', 'deleted']);
    expect(toggleClosed(toggleClosed(two, 'done'), 'deleted')).toEqual(NO_CLOSED);
    expect(leaveOnlyClosed(NO_CLOSED)).toBe(NO_CLOSED);
  });

  it('says what a project’s closed tasks are', () => {
    expect(closedNote(3, 1)).toBe('3 done, 1 deleted');
    expect(closedNote(0, 2)).toBe('2 deleted');
    expect(closedNote(0, 0)).toBe('');
  });
});

describe('onceCut', () => {
  const rows = [4, 7, 5, 7, 4, 8, 5];

  it('keeps the projects in order, in columns that fit, at the roomiest size that does', () => {
    const cut = onceCut(rows, 960, 690);
    expect(cut.columns).toBe(3);
    expect(cut.at).toEqual([...cut.at].sort((a, b) => a - b));
    expect(cut.tall).toBeLessThanOrEqual(690);
    expect(onceCut(rows, 960, 2000).row).toBeGreaterThan(cut.row); // more height, roomier rows
    expect(onceCut(rows, 960, 560).row).toBeLessThan(cut.row);
  });

  it('squeezes in one more column before it gives up, then lets the page scroll', () => {
    const many = Array.from({ length: 14 }, () => 6);
    expect(onceCut(many, 960, 830).columns).toBe(4);
    const scrolls = onceCut(many, 960, 300);
    expect(scrolls.tall).toBeGreaterThan(300);
    expect(scrolls.columns).toBe(3);
    expect(scrolls.row).toBe(30); // readable, not the smallest
  });

  it('stays as it is while it fits, so checking a task off moves no project', () => {
    const was = onceCut(rows, 960, 690);
    const fewer = rows.map((n, i) => (i === 0 ? n - 3 : n));
    const now = onceCut(fewer, 960, 690, was);
    expect(now.at).toEqual(was.at);
    expect(now.row).toBe(was.row);
    expect(onceCut(rows, 960, 690, was)).toBe(was); // the very same: nothing to draw again
    const more = rows.map((n, i) => (i === 1 ? n + 9 : n));
    expect(onceCut(more, 960, 690, was).tall).toBeLessThanOrEqual(690); // it no longer fitted: cut again
    expect(onceCut([4, 7], 960, 690, was).at).toHaveLength(2); // other projects
  });

  it('copes with one long project, none at all, and a page not measured yet', () => {
    expect(onceCut([60], 960, 690)).toMatchObject({ at: [0], columns: 1 });
    expect(onceCut([], 960, 690)).toMatchObject({ at: [], columns: 1 });
    expect(onceCut(rows, 0, 0).columns).toBe(3);
  });

  it('takes fewer columns on a narrow sheet', () => {
    expect(columnsFor(320).most).toBe(1);
    expect(columnsFor(560)).toEqual({ reads: 2, most: 2 });
    expect(columnsFor(1500).reads).toBe(4);
  });
});
