/** "By recency" on Tasks (src/tasks-recent.ts): when a task was last touched, and its columns on All. */
import { describe, expect, it } from 'vitest';

import { lastClockedByTask, lastTouched, recentCut } from '../src/tasks-recent';

const at = (stamp: string) => Date.parse(stamp);
const task = (id: string, created: string, updated = created) => ({ id, created_at: created, updated_at: updated });

describe('when a task was last touched', () => {
  const clocked = lastClockedByTask([
    { task_id: 'a', started_at: '2026-12-01T09:00:00Z', ended_at: '2026-12-01 11:00:00.5+00' },
    { task_id: 'a', started_at: '2026-11-01T09:00:00Z', ended_at: null },
    { task_id: 'b', started_at: '2026-12-02T09:00:00Z', ended_at: null },
    { task_id: 'c', started_at: '2026-12-03T09:00:00Z', ended_at: null, deleted_at: '2026-12-03T10:00:00Z' },
  ]);

  it('counts clocking out as well as in, and no deleted session', () => {
    expect(clocked.get('a')).toBe(at('2026-12-01T11:00:00.500Z'));
    expect(clocked.get('b')).toBe(at('2026-12-02T09:00:00Z'));
    expect(clocked.has('c')).toBe(false);
  });

  it('is the latest of being added, edited, clocked, or a step of it changing', () => {
    expect(lastTouched(task('new', '2026-12-05T09:00:00Z'), clocked)).toBe(at('2026-12-05T09:00:00Z'));
    expect(lastTouched(task('new', '2026-10-05T09:00:00Z', '2026-12-06 09:00:00+00'), clocked)).toBe(at('2026-12-06T09:00:00Z'));
    expect(lastTouched(task('a', '2026-10-05T09:00:00Z'), clocked)).toBe(at('2026-12-01T11:00:00.500Z'));
    expect(lastTouched(task('a', '2026-10-05T09:00:00Z'), clocked, [{ updated_at: '2026-12-07T09:00:00Z' }])).toBe(at('2026-12-07T09:00:00Z'));
    expect(lastTouched(task('odd', '', ''), clocked)).toBe(0);
  });
});

describe('recentCut', () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);

  it('runs down one column and on into the next, at the roomiest size that fits', () => {
    const cut = recentCut(list(40), 960, 690);
    expect(cut.columns).toHaveLength(3);
    expect(cut.columns.flat()).toEqual(list(40));
    expect(cut.columns.map((c) => c.length)).toEqual([14, 14, 12]);
    expect(cut.fits).toBe(true);
    expect(recentCut(list(66), 960, 690).row).toBeLessThan(cut.row);
    expect(recentCut(list(400), 960, 690).fits).toBe(false); // the page scrolls
    expect(recentCut([], 960, 690).columns.flat()).toEqual([]);
  });

  it('one task leaving, or going to the top, moves no other to another column', () => {
    const was = recentCut(list(12), 960, 690); // 4, 4, 4
    expect(recentCut(list(12).filter((id) => id !== 't1'), 960, 690, was).columns.map((c) => c[0])).toEqual(['t0', 't4', 't8']);
    const up = recentCut(['t9', ...list(12).filter((id) => id !== 't9')], 960, 690, was);
    expect(up.columns).toEqual([['t9', 't0', 't1', 't2', 't3'], ['t4', 't5', 't6', 't7'], ['t8', 't10', 't11']]);
    // the first of its column: the next one begins it
    expect(recentCut(['t4', ...list(12).filter((id) => id !== 't4')], 960, 690, was).columns[1]).toEqual(['t5', 't6', 't7']);
  });

  it('is cut again once a column is much longer than the rest, or no longer fits', () => {
    const was = recentCut(list(12), 960, 690);
    const more = [...Array.from({ length: 9 }, (_, i) => `n${i}`), ...list(12)];
    expect(recentCut(more, 960, 690, was).columns.map((c) => c.length)).toEqual([7, 7, 7]);
    expect(recentCut(['n', ...list(12)], 960, 4 * was.row, was).columns.map((c) => c.length)).toEqual([5, 5, 3]);
  });

  it('does not yank column 0 into column 1 when two items move to the top, or pile into column 0 after empty load', () => {
    const was = recentCut(list(12), 960, 690); // [0..3], [4..7], [8..11]
    const moved = ['t4', 't5', 't0', 't1', 't2', 't3', 't6', 't7', 't8', 't9', 't10', 't11'];
    expect(recentCut(moved, 960, 690, was).columns).toEqual([
      ['t4', 't5', 't0', 't1', 't2', 't3'],
      ['t6', 't7'],
      ['t8', 't9', 't10', 't11'],
    ]);
    const empty = recentCut([], 960, 690);
    expect(recentCut(['t0', 't1', 't2', 't3'], 960, 690, empty).columns.map((c) => c.length)).toEqual([2, 2, 0]);
  });
});
