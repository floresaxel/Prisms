/**
 * The rules of the Tasks screen that need no browser: how wide it must be for the
 * days, which day column a task sits in, what its date reads, the order inside a
 * group and how many rows a group shows. Pure, so they are unit-tested on their own.
 */
import { addDays, ancestorsOf, daysBetween, incomingEdges, initialSortOrder, sortOrderBetween, type EdgeIndex, type IsoDate, type Node, type TreeIndex } from '@prisms/core';

import { isPinnedOnAllTasks } from './all-tasks';
import { formatDueDate, type DueDateFormat } from './due-date-format';
import { newestFirst } from './myday-lists';
import { projectVision, type ProjectFilter } from './tasks-by-project';

// ── the room there is ──

/** Narrower than this (the screen's own width, px) and Date groups by day instead of drawing the days. */
export const DAYS_MIN_W = 830;
/** Narrower than this and the days, the margin and its gap are drawn tighter. */
export const TIGHT_W = 1090;
/** Narrower than this and a group's name goes above its tasks, not beside them. */
export const NARROW_W = 700;
/** Narrower than this and the views and filters sit on the page: the top bar has no room left for them. */
export const BAR_TABS_W = 900;

export interface TasksLayout {
  className: string;
  days: boolean;
  /** The views and the filters are in the top bar. */
  tabsInBar: boolean;
}

/** `width` 0 = not measured yet: the roomy layout, so the common case never flashes the narrow one. */
export function tasksLayout(width: number): TasksLayout {
  const known = width > 0;
  const days = !known || width >= DAYS_MIN_W;
  const className = `${known && days && width < TIGHT_W ? ' px-tl--tight' : ''}${days ? '' : ' px-tl--plain'}${known && width < NARROW_W ? ' px-tl--narrow' : ''}`;
  return { className, days, tabsInBar: !known || width >= BAR_TABS_W };
}

// ── days ──

/** A day column: 0 is today, 1–7 the days after it, `later` everything past those. */
export type DayKey = number | 'later';
export const DAY_KEYS: readonly DayKey[] = [0, 1, 2, 3, 4, 5, 6, 7, 'later'];
/** Dropped on Later, a task is due in two weeks until a day is picked for it. */
export const LATER_DAYS = 14;

/** The column a due date falls in (late tasks wait in today's), or null without one. */
export function dayKeyOf(due: IsoDate | null, today: IsoDate): DayKey | null {
  if (due === null) return null;
  const n = daysBetween(today, due);
  return n <= 0 ? 0 : n <= 7 ? n : 'later';
}

export const dateOfDay = (key: DayKey, today: IsoDate): IsoDate => addDays(today, key === 'later' ? LATER_DAYS : key);

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const weekday = (date: IsoDate): string => WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()] ?? '';

/** The heading of a day column: "Today", "Tue 22", "Later". */
export function dayHead(key: DayKey, today: IsoDate): string {
  if (key === 'later') return 'Later';
  if (key === 0) return 'Today';
  const date = addDays(today, key);
  return `${weekday(date)} ${Number(date.slice(8))}`;
}

/** The same in two parts, for a heading of two lines: today by its own name too ("Sun", "27"); Later has one. */
export function dayParts(key: DayKey, today: IsoDate): { week: string; day: string | null } {
  if (key === 'later') return { week: 'Later', day: null };
  const date = addDays(today, key);
  return { week: weekday(date), day: date.slice(8) };
}

/** Days past due, 0 when it is not. */
export const daysLate = (due: IsoDate | null, today: IsoDate): number => (due !== null && due < today ? daysBetween(due, today) : 0);

/** A due date as a row says it: near ones in words, the rest in the format picked in Settings. */
export function dueWord(due: IsoDate, today: IsoDate, format: DueDateFormat): string {
  const n = daysBetween(today, due);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n > 1 && n < 7) return weekday(due);
  return formatDueDate(due, format);
}

/** `45m`, `1h`, `1h 30m`: no "0m" after a whole hour, unlike `formatMinutes`. */
export function shortMinutes(min: number): string {
  const total = Math.round(min);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export const minutesOf = (tasks: readonly Node[]): number => tasks.reduce((sum, t) => sum + (t.estimate_minutes ?? 0), 0);

/** "7 open, 7h 40m" */
export function openNote(tasks: readonly Node[]): string {
  const minutes = minutesOf(tasks);
  return `${tasks.length} open${minutes > 0 ? `, ${shortMinutes(minutes)}` : ''}`;
}

// ── order and filters ──

/** Pinned first, blocked last; between them what is due soonest, then the newest. */
export function byUrgency(isBlocked: (id: string) => boolean): (a: Node, b: Node) => number {
  return (a, b) => {
    const pin = Number(isPinnedOnAllTasks(b)) - Number(isPinnedOnAllTasks(a));
    if (pin !== 0) return pin;
    const held = Number(isBlocked(a.id)) - Number(isBlocked(b.id));
    if (held !== 0) return held;
    if (a.due_date !== b.due_date) {
      if (a.due_date === null) return 1;
      if (b.due_date === null) return -1;
      return a.due_date < b.due_date ? -1 : 1;
    }
    return newestFirst(a, b);
  };
}

/** Whether a task of `projectId` (null: Unassigned) passes the project filter. */
export function passesFilter(tree: TreeIndex, projectId: string | null, filter: ProjectFilter): boolean {
  if (filter.kind === 'all' || (filter.kind === 'projects' && filter.projectIds.length === 0)) return true;
  if (projectId === null) return false;
  return filter.kind === 'projects' ? filter.projectIds.includes(projectId) : projectVision(tree, projectId)?.id === filter.visionId;
}

/**
 * Copies of nodes that are replaced only when something in them changed. The live tree is
 * patched IN PLACE (core's StatusIndex writes a change into the node it has), so a node
 * that just got another date is still the same object, and a memoised row given it would
 * not redraw. A row is given its copy instead.
 */
export function nodeSnapshots(): (node: Node) => Node {
  const kept = new Map<string, Node>();
  return (node) => {
    const was = kept.get(node.id);
    if (was && (Object.keys(node) as (keyof Node)[]).every((k) => Object.is(was[k], node[k]))) return was;
    const copy = { ...node };
    kept.set(node.id, copy);
    return copy;
  };
}

/** What a task blocked by another waits on ("waits on Draft chapter two"), or '' when it is a rule that holds it. */
export function waitsOn(tree: TreeIndex, edges: EdgeIndex, taskId: string): string {
  for (const edge of incomingEdges(edges, taskId)) {
    const before = tree.byId.get(edge.predecessor_id);
    if (before && before.completed_at === null) return `waits on ${before.title}`;
  }
  return '';
}

/** The project a task is under (a milestone may sit between them), or null. */
export const projectOf = (tree: TreeIndex, taskId: string): Node | null => ancestorsOf(tree, taskId).find((a) => a.node_type === 'project') ?? null;

/** How many rows a group shows before "N more". */
export const GROUP_ROWS = 5;
export const AVAILABLE_ROWS = 14;

/**
 * The rows a group shows: the first `limit`, and any in `keep` (just captured, open
 * right now). One row over the limit is shown rather than hidden behind "1 more".
 */
export function shownRows<T>(rows: readonly T[], limit: number, all: boolean, keep: (row: T) => boolean): T[] {
  if (all || rows.length <= limit + 1) return [...rows];
  return rows.filter((row, i) => i < limit || keep(row));
}

/** A place at the end of `parentId`'s children. */
export function sortOrderAtEnd(tree: TreeIndex, parentId: string): string {
  let last: string | null = null;
  for (const kid of tree.childrenByParent.get(parentId) ?? []) {
    if (kid.deleted_at === null && (last === null || kid.sort_order > last)) last = kid.sort_order;
  }
  return last === null ? initialSortOrder() : sortOrderBetween(last, null);
}
