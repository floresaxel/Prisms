/**
 * The rules of Tasks › All that need no browser: which tasks each light picks out,
 * how heavy a title is, what a row says at its end, and how the projects are cut into
 * columns so that every task fits the window. Pure, so they are unit-tested on their own.
 */
import type { IsoDate, Node } from '@prisms/core';

import type { DueDateFormat } from './due-date-format';
import { dayKeyOf, daysLate, dueWord, shortMinutes } from './tasks-page';

// ── the lights ──

export type LightKey = 'all' | 'late' | 'today' | 'tomorrow' | 'week' | 'later' | 'none' | 'blocked' | 'short';
/** "15m or less" */
export const SHORT_MINUTES = 15;
/** How far back "Done" goes, and how much further "Show older" takes it each time. */
export const DONE_DAYS = 7;
export const OLDER_DAYS = 28;

type Lit = (task: Node, today: IsoDate, blocked: boolean) => boolean;
const onDay = (test: (key: ReturnType<typeof dayKeyOf>) => boolean): Lit => (t, today) => test(dayKeyOf(t.due_date, today));

/** A light dims every task it does not pick out; none is moved or hidden. */
export const LIGHTS: readonly { key: LightKey; label: string; lit: Lit }[] = [
  { key: 'all', label: 'Everything', lit: () => true },
  { key: 'late', label: 'Late', lit: (t, today) => daysLate(t.due_date, today) > 0 },
  { key: 'today', label: 'Today', lit: (t, today) => t.due_date === today },
  { key: 'tomorrow', label: 'Tomorrow', lit: onDay((k) => k === 1) },
  { key: 'week', label: 'Next 7 days', lit: onDay((k) => typeof k === 'number' && k > 1) },
  { key: 'later', label: 'Later', lit: onDay((k) => k === 'later') },
  { key: 'none', label: 'No date', lit: onDay((k) => k === null) },
  { key: 'blocked', label: 'Blocked', lit: (_t, _today, blocked) => blocked },
  { key: 'short', label: `${SHORT_MINUTES}m or less`, lit: (t, _today, blocked) => !blocked && t.estimate_minutes !== null && t.estimate_minutes <= SHORT_MINUTES },
];

export const litBy = (key: LightKey): Lit => (LIGHTS.find((l) => l.key === key) ?? LIGHTS[0]!).lit;

// ── closed tasks ──

export type ClosedKey = 'done' | 'deleted' | 'archived';

/** The closed sections that are on, and whether the open tasks are put away for them. */
export interface ClosedShown {
  on: readonly ClosedKey[];
  only: boolean;
  /** "Only closed" turned them on itself, so they go when it does. */
  lent: boolean;
}
export const NO_CLOSED: ClosedShown = { on: [], only: false, lent: false };

/** A section pressed. With the last one off there is nothing left to show alone. */
export function toggleClosed(was: ClosedShown, key: ClosedKey): ClosedShown {
  const on = was.on.includes(key) ? was.on.filter((k) => k !== key) : [...was.on, key];
  return { on, only: was.only && on.length > 0, lent: false };
}

/** Back to the open tasks, if they were put away. */
export const leaveOnlyClosed = (was: ClosedShown): ClosedShown => (!was.only ? was : was.lent ? NO_CLOSED : { ...was, only: false });

/** The line over the sections pressed: only closed tasks, all of them unless some are picked; and back. */
export function toggleOnlyClosed(was: ClosedShown, all: readonly ClosedKey[]): ClosedShown {
  if (was.only) return leaveOnlyClosed(was);
  return was.on.length > 0 ? { ...was, only: true } : { on: all, only: true, lent: true };
}

// ── a row ──

/** How heavy a title is, 0 (due now, or late) to 4 (no date). */
export function weightOf(due: IsoDate | null, today: IsoDate): 0 | 1 | 2 | 3 | 4 {
  const key = dayKeyOf(due, today);
  return key === null ? 4 : key === 'later' ? 3 : key === 0 ? 0 : key === 1 ? 1 : 2;
}

/** The one thing a row says at its end: how late, when it is due, or else how long it takes. */
export function endWord(task: Node, today: IsoDate, format: DueDateFormat, light: LightKey): string {
  const takes = task.estimate_minutes === null ? '' : shortMinutes(task.estimate_minutes);
  if (light === 'short' && takes !== '') return takes; // what this light is about
  const late = daysLate(task.due_date, today);
  if (late > 0) return `${late}d late`;
  return task.due_date === null ? takes : dueWord(task.due_date, today, format);
}

/** Whether a task finished at `at` is still shown by "Done". */
export const doneLately = (at: string | null, nowMs: number, days: number = DONE_DAYS): boolean => at !== null && nowMs - new Date(at).getTime() < days * 86_400_000;

/** "3 done, 1 deleted" */
export const closedNote = (done: number, deleted: number): string => [done > 0 && `${done} done`, deleted > 0 && `${deleted} deleted`].filter(Boolean).join(', ');

// ── the columns ──

/** Row, heading and gap heights and the type size, px. */
export interface OnceSizes {
  row: number;
  head: number;
  gap: number;
  type: number;
}

export interface OnceCut extends OnceSizes {
  /** The column each project is in, in order. */
  at: number[];
  columns: number;
  /** The tallest column, px. */
  tall: number;
}

/** From roomy to tight; the last two may use one more column than reads best. */
export const SIZES: readonly (OnceSizes & { squeeze: boolean })[] = [
  { row: 36, head: 42, gap: 14, type: 14, squeeze: false },
  { row: 33, head: 40, gap: 12, type: 13.5, squeeze: false },
  { row: 30, head: 38, gap: 12, type: 13.5, squeeze: false },
  { row: 28, head: 36, gap: 10, type: 13, squeeze: false },
  { row: 28, head: 36, gap: 10, type: 13, squeeze: true },
  { row: 25, head: 33, gap: 9, type: 12.5, squeeze: true },
];
/** What it settles for when nothing fits: the page scrolls then. */
export const SCROLLING = 2;

/** How many columns a sheet `width` px wide reads well with, and how many it can take. */
export function columnsFor(width: number): { reads: number; most: number } {
  if (width <= 0) return { reads: 3, most: 3 }; // not measured yet
  if (width < 480) return { reads: 1, most: 1 };
  if (width < 780) return { reads: 2, most: width < 640 ? 2 : 3 };
  return width < 1330 ? { reads: 3, most: 4 } : { reads: 4, most: 5 };
}

const heightOf = (rows: number, s: OnceSizes): number => s.head + s.gap + Math.max(1, rows) * s.row;

function columnHeights(rows: readonly number[], at: readonly number[], s: OnceSizes): number[] {
  const out: number[] = [];
  rows.forEach((n, i) => { const c = at[i] ?? 0; out[c] = (out[c] ?? 0) + heightOf(n, s); });
  return out;
}

/** Break the projects into at most `n` columns, in order, so that the tallest is as short as it can be. */
function cutInto(rows: readonly number[], s: OnceSizes, n: number): OnceCut {
  const heights = rows.map((r) => heightOf(r, s));
  const total = heights.reduce((a, b) => a + b, 0);
  const lay = (limit: number): number[] | null => {
    const at: number[] = [];
    let column = 0;
    let y = 0;
    for (const h of heights) {
      if (y > 0 && y + h > limit) {
        column += 1;
        y = 0;
      }
      y += h;
      at.push(column);
    }
    return column < n ? at : null;
  };
  let low = Math.max(0, ...heights, total / n);
  let high = Math.max(low, total);
  while (high - low > 1) {
    const mid = (low + high) / 2;
    if (lay(mid)) high = mid;
    else low = mid;
  }
  const at = lay(high) ?? lay(total) ?? rows.map(() => 0);
  return { row: s.row, head: s.head, gap: s.gap, type: s.type, at, columns: Math.max(0, ...at) + 1, tall: Math.max(0, ...columnHeights(rows, at, s)) };
}

/**
 * The roomiest cut of projects with `rows` tasks each that still fits a sheet of `width` by
 * `height`. Given the cut on screen (`was`: the same projects in the same window), it keeps
 * that one for as long as it fits: checking a task off must not send projects across the page.
 */
export function onceCut(rows: readonly number[], width: number, height: number, was: OnceCut | null = null): OnceCut {
  if (was && was.at.length === rows.length) {
    const tall = Math.max(0, ...columnHeights(rows, was.at, was));
    if (tall <= height) return tall === was.tall ? was : { ...was, tall };
  }
  const { reads, most } = columnsFor(width);
  for (const s of SIZES) {
    const cut = cutInto(rows, s, s.squeeze ? most : reads);
    if (cut.tall <= height) return cut;
  }
  return cutInto(rows, SIZES[SCROLLING]!, reads);
}
