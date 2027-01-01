/**
 * "By recency" on Tasks: every task by itself, whatever its project, the one something
 * last happened to on top. A clock-in or clock-out, the task being added, and any edit to
 * it or to its steps all count.
 *
 * On Tasks › All the list runs down one column and on into the next (`recentCut`).
 */
import { useMemo, useRef } from 'react';

import type { Node, TaskStep } from '@prisms/core';
import { useCoreData } from '@prisms/ui';

import { newestFirst, stampMs } from './myday-lists';
import type { ClockInLike } from './recent-projects';
import { columnsFor, SCROLLING, SIZES, type OnceSizes } from './tasks-once';

type Session = ClockInLike & { ended_at?: unknown };
type Touched = Pick<Node, 'id' | 'created_at' | 'updated_at'>;

/** When each task was last clocked into or out of, as epoch ms. Deleted or unreadable entries don't count. */
export function lastClockedByTask(entries: readonly Session[]): Map<string, number> {
  const last = new Map<string, number>();
  for (const e of entries) {
    if (e.deleted_at != null || typeof e.task_id !== 'string') continue;
    for (const stamp of [e.started_at, e.ended_at]) {
      if (typeof stamp !== 'string') continue;
      const at = stampMs(stamp);
      if (at > (last.get(e.task_id) ?? -Infinity)) last.set(e.task_id, at);
    }
  }
  return last;
}

/** When something last happened to a task, as epoch ms (0: nothing readable). */
export function lastTouched(task: Touched, clocked: ReadonlyMap<string, number>, steps: readonly Pick<TaskStep, 'updated_at'>[] = []): number {
  let at = clocked.get(task.id) ?? 0;
  for (const stamp of [task.created_at, task.updated_at, ...steps.map((s) => s.updated_at)]) {
    const ms = stampMs(stamp);
    if (ms > at) at = ms;
  }
  return at;
}

/**
 * The order, live. With `hold` (a task is open) every task keeps the place it had: the one
 * being edited would otherwise leave from under the pointer at the first change.
 */
export function useRecentOrder(steps: ReadonlyMap<string, readonly TaskStep[]>, hold: boolean | string | null): (a: Node, b: Node) => number {
  const entries = useCoreData().rows.time_entries as unknown as readonly Session[];
  const clocked = useMemo(() => lastClockedByTask(entries), [entries]);
  const kept = useRef(new Map<string, number>());
  const prevHold = useRef<boolean | string | null>(hold);
  if (!hold || prevHold.current !== hold) kept.current = new Map();
  prevHold.current = hold;
  const times = kept.current;
  const at = (t: Node): number => {
    let ms = times.get(t.id);
    if (ms === undefined) times.set(t.id, (ms = lastTouched(t, clocked, steps.get(t.id))));
    return ms;
  };
  return (a, b) => at(b) - at(a) || newestFirst(a, b);
}

// ── the columns on All ──

export interface RecentCut extends OnceSizes {
  /** The tasks in each column, in order. */
  columns: string[][];
  /** It fits the window: the page does not scroll. */
  fits: boolean;
}

/** Rows a column may have over an even share before the list is cut again. */
const SLACK = 3;

/** `ids` cut where the columns of `was` began, so that one task leaving or going to the top moves no other to another column. */
function cutAsBefore(ids: readonly string[], was: readonly (readonly string[])[]): string[][] {
  const place = new Map(ids.map((id, i) => [id, i]));
  const starts = [0];
  let before = -1; // the place of the last one, in the old order, that is still here
  was.forEach((column, c) => {
    let start: number | null = c === 0 ? 0 : null;
    for (const id of column) {
      const at = place.get(id);
      if (at === undefined) continue;
      // one that now comes before its old neighbour went up the list: the column begins with the next
      if (start === null && at > before) start = at;
      if (at > before) before = at;
    }
    if (c > 0) starts.push(Math.max(starts[c - 1]!, start ?? ids.length));
  });
  return starts.map((from, c) => ids.slice(from, starts[c + 1] ?? ids.length));
}

/**
 * The list in as many columns as a sheet `width` px wide reads well with, at the roomiest
 * size that fits `height`. Given the cut on screen (`was`: the same window), its columns
 * stay as they are for as long as they fit and none is much longer than the rest.
 */
export function recentCut(ids: readonly string[], width: number, height: number, was: RecentCut | null = null): RecentCut {
  if (was && was.columns.some((c) => c.length > 0)) {
    const columns = cutAsBefore(ids, was.columns);
    const longest = Math.max(...columns.map((c) => c.length));
    if (longest * was.row <= height === was.fits && longest <= Math.ceil(ids.length / columns.length) + SLACK) return { ...was, columns };
  }
  const { reads, most } = columnsFor(width);
  const lay = (n: number, { row, head, gap, type }: OnceSizes, fits: boolean): RecentCut => {
    const each = Math.ceil(ids.length / n);
    return { row, head, gap, type, fits, columns: Array.from({ length: n }, (_, c) => ids.slice(c * each, (c + 1) * each)) };
  };
  for (const s of SIZES) {
    const n = s.squeeze ? most : reads;
    if (Math.ceil(ids.length / n) * s.row <= height) return lay(n, s, true);
  }
  return lay(reads, SIZES[SCROLLING]!, false);
}
