/**
 * The lists of open tasks My Day can show: the phone's as they are; on the web, beside
 * Today, Done today and the captures, which that page adds (apps/web/src/myday-page.ts).
 *
 * - All Available — every task you could clock into now.
 * - By priority — the same tasks in the order in use on Projects › Decisions (by the
 *   projects' scores until one is), what is due soonest first inside a project. Offered
 *   only once a decision board has something to say.
 * - Started — open tasks you have begun: time logged on them, a step ticked
 *   off, or both. The one clocked into last on top; started only by steps
 *   (never clocked into) come after, newest first.
 * - Blocked — open tasks held up by a dependency or a blocker rule.
 * - Bottlenecks — open tasks other open tasks depend on, the one holding up the
 *   most tasks first (counted all the way down the chain, not just the next link).
 * - Overdue — open tasks whose due date has passed, blocked or not.
 *
 * Every list but By priority, Bottlenecks and Started reads newest first (the task added last
 * on top); Bottlenecks falls back to newest first between tasks that hold up as
 * many. Tasks with a timer running are left out of every list — they have their
 * own place above the list.
 *
 * Pinned tasks go to the top of the list they were pinned in, keeping the
 * list's order among themselves (`pinnedFirst`); a pin belongs to one list. A
 * pin is stored ON THE TASK — `attributes.myday_pins`, the lists it is pinned
 * in — so it syncs to every device like the task's location does, offline
 * first, and goes away with the task.
 *
 * Pure: it takes what the hooks already computed and the node tree / edge index,
 * so the choices and what each one holds are unit-tested without a store.
 */
import { findAncestor, outgoingEdges, UNIVERSAL_PIN_ATTR, type EdgeIndex, type Node, type TreeIndex } from '@prisms/core';
import type { BlockedTask, MyDayItem } from '../index';
import { tr } from './terms';

export type MyDayListKey = 'available' | 'priority' | 'started' | 'blocked' | 'bottlenecks' | 'overdue';

export const MYDAY_LIST_KEYS: readonly MyDayListKey[] = ['available', 'priority', 'started', 'blocked', 'bottlenecks', 'overdue'];
export const DEFAULT_MYDAY_LIST: MyDayListKey = 'available';

export const MYDAY_LIST_LABEL: Record<MyDayListKey, string> = {
  available: 'All Available',
  priority: 'By priority',
  started: 'Started',
  blocked: 'Blocked',
  bottlenecks: 'Bottlenecks',
  overdue: 'Overdue',
};

const EMPTY: Record<MyDayListKey, string> = {
  available: 'Nothing available — everything is done, blocked, or filtered out.',
  priority: 'Nothing available — everything is done, blocked, or filtered out.',
  get started() {
    return tr('Nothing started — clock into a task or tick off one of its steps.');
  },
  blocked: 'Nothing blocked.',
  get bottlenecks() {
    return tr('No task is holding up another.');
  },
  overdue: 'Nothing overdue.',
};

/** What the list says when it has no rows. */
export function emptyText(key: MyDayListKey): string {
  return EMPTY[key];
}

export function isMyDayListKey(v: unknown): v is MyDayListKey {
  return typeof v === 'string' && (MYDAY_LIST_KEYS as readonly string[]).includes(v);
}

/** Stamp → epoch ms. A sort asks for each task's stamp some twenty times, and reading one is most of what a comparison costs. */
const stamps = new Map<string, number>();
const MAX_STAMPS = 10_000;
export function stampMs(stamp: string): number {
  let ms = stamps.get(stamp);
  if (ms === undefined) {
    if (stamps.size >= MAX_STAMPS) stamps.clear();
    stamps.set(stamp, (ms = new Date(stamp).getTime()));
  }
  return ms;
}

/**
 * Newest first: the task added last on top (ties by id, so the order is stable).
 * Compared as INSTANTS, not strings: a row written on this device carries
 * `…T…Z` until the server's copy syncs down as `… …+00` with microseconds, and
 * the two forms don't sort as text (two tasks made within a second swapped
 * places after a reload). An unreadable stamp falls back to the string.
 */
export function newestFirst(a: Node, b: Node): number {
  const ta = stampMs(a.created_at);
  const tb = stampMs(b.created_at);
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
    if (ta !== tb) return tb - ta;
  } else if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? 1 : -1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * One row of a My Day list: the task, and whichever of the two shapes the
 * screen draws it with — an available item (Clock in) or a blocked one (Force
 * clock in). Exactly one of `item` / `blocked` is set.
 */
export interface MyDayRow {
  task: Node;
  item: MyDayItem | null;
  blocked: BlockedTask | null;
  projectId: string | null;
  projectTitle: string | null;
  /** Bottlenecks only: how many open tasks wait on this one, all the way down the chain. */
  holdsUp?: number;
}

export interface MyDayLists {
  options: { key: MyDayListKey; label: string; count: number }[];
  rows: (key: MyDayListKey) => MyDayRow[];
}

/** Open tasks downstream of `id` (each counted once), following every edge type. */
function openDownstream(id: string, edges: EdgeIndex, tree: TreeIndex): number {
  if (outgoingEdges(edges, id).length === 0) return 0; // most tasks hold up nothing
  const seen = new Set<string>([id]);
  const queue = [id];
  let open = 0;
  for (let i = 0; i < queue.length; i += 1) {
    const current = queue[i]!;
    for (const edge of outgoingEdges(edges, current)) {
      const next = edge.successor_id;
      if (seen.has(next)) continue;
      seen.add(next);
      const node = tree.byId.get(next);
      if (!node) continue; // a deleted successor waits on nothing
      if (node.node_type === 'task' && node.completed_at === null) open += 1;
      queue.push(next);
    }
  }
  return open;
}

export function buildMyDayLists({
  available,
  blocked,
  running,
  tree,
  edges,
  today,
  lastClockIn = new Map(),
  stepsDone = new Set(),
}: {
  /** `useMyDayAvailable` — every actionable task, running ones included. */
  available: readonly MyDayItem[];
  /** `useBlockedTasks`. */
  blocked: readonly BlockedTask[];
  /** Task ids with a timer running: left out of every list. */
  running: ReadonlySet<string>;
  tree: TreeIndex;
  edges: EdgeIndex;
  /** Today's date (YYYY-MM-DD) — a due date before it is overdue. */
  today: string;
  /** Started: each task's last clock-in (epoch ms); a task in it has time logged. */
  lastClockIn?: ReadonlyMap<string, number>;
  /** Started: tasks with at least one step ticked off. */
  stepsDone?: ReadonlySet<string>;
}): MyDayLists {
  const project = (id: string) => findAncestor(tree, id, (a) => a.node_type === 'project') ?? null;

  const open: MyDayRow[] = [];
  for (const item of available) {
    if (running.has(item.task.id)) continue;
    open.push({ task: item.task, item, blocked: null, projectId: item.projectId, projectTitle: item.projectTitle });
  }
  for (const b of blocked) {
    if (running.has(b.task.id)) continue;
    const p = project(b.task.id);
    open.push({ task: b.task, item: null, blocked: b, projectId: p?.id ?? null, projectTitle: p?.title ?? null });
  }
  const byNewest = (a: MyDayRow, b: MyDayRow) => newestFirst(a.task, b.task);
  const byPriority = open.filter((r) => r.item !== null); // as `useMyDayAvailable` has them
  const ranked = byPriority.some((r) => r.item!.rank != null || r.item!.priority != null);
  open.sort(byNewest);
  const bottlenecks: MyDayRow[] = [];
  for (const r of open) {
    const holdsUp = openDownstream(r.task.id, edges, tree);
    if (holdsUp > 0) bottlenecks.push({ ...r, holdsUp });
  }

  const lists: Record<MyDayListKey, MyDayRow[]> = {
    available: open.filter((r) => r.item !== null),
    priority: byPriority,
    started: open
      .filter((r) => lastClockIn.has(r.task.id) || stepsDone.has(r.task.id))
      .sort((a, b) => {
        const ta = lastClockIn.get(a.task.id);
        const tb = lastClockIn.get(b.task.id);
        if (ta !== undefined && tb !== undefined && ta !== tb) return tb - ta; // last clocked into first
        if ((ta === undefined) !== (tb === undefined)) return ta === undefined ? 1 : -1; // never clocked into: after
        return byNewest(a, b);
      }),
    blocked: open.filter((r) => r.blocked !== null),
    bottlenecks: bottlenecks.sort((a, b) => b.holdsUp! - a.holdsUp! || byNewest(a, b)),
    overdue: open.filter((r) => r.task.due_date !== null && r.task.due_date < today),
  };

  return {
    options: MYDAY_LIST_KEYS.filter((key) => key !== 'priority' || ranked).map((key) => ({ key, label: MYDAY_LIST_LABEL[key], count: lists[key].length })),
    rows: (key) => lists[key],
  };
}

/** Pinned rows first, each group keeping the order it had. */
export function pinnedFirst<T extends { task: Node }>(rows: readonly T[], isPinned: (task: Node) => boolean): T[] {
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const r of rows) (isPinned(r.task) ? pinned : rest).push(r);
  return [...pinned, ...rest];
}

/** The task attribute that holds the My Day lists a task is pinned in. */
export const PINS_ATTR = 'myday_pins';
/** The task attribute that pins a task to the top of EVERY list it appears in. */
export { UNIVERSAL_PIN_ATTR };

/** True when the task has the universal pin (`attributes.pinned`) set. */
export function isUniversallyPinned(task: Node): boolean {
  return Boolean(task.attributes?.[UNIVERSAL_PIN_ATTR]);
}

/**
 * Partition plain Node rows (e.g. Unassigned activities) so pinned items lead,
 * preserving relative order inside each group.
 */
export function pinnedNodesFirst<T extends Node>(
  items: readonly T[],
  isPinned: (node: T) => boolean,
): T[] {
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const item of items) (isPinned(item) ? pinned : rest).push(item);
  return [...pinned, ...rest];
}

/**
 * The task's attribute bag with its universal pin set or cleared — the whole bag,
 * since `node.set_attributes` replaces it. Unpinning drops the key cleanly.
 */
export function withUniversalPin(task: Node, pinned: boolean): Record<string, unknown> {
  const next: Record<string, unknown> = { ...task.attributes };
  if (pinned) next[UNIVERSAL_PIN_ATTR] = true;
  else delete next[UNIVERSAL_PIN_ATTR];
  return next;
}

/** The lists `task` is pinned in (anything malformed in the bag reads as none). */
export function pinnedLists(task: Node): MyDayListKey[] {
  const raw = task.attributes[PINS_ATTR];
  return Array.isArray(raw) ? raw.filter(isMyDayListKey) : [];
}

export function isPinnedIn(task: Node, list: MyDayListKey): boolean {
  return isUniversallyPinned(task) || pinnedLists(task).includes(list);
}

/**
 * The task's attribute bag with it pinned in (or unpinned from) `list` — the
 * whole bag, since `node.set_attributes` replaces it. The key is dropped once
 * no list is left, so an unpinned task's bag is back to what it was.
 * Unpinning also clears a universal pin so row unpin always unpins here.
 */
export function withPin(task: Node, list: MyDayListKey, pinned: boolean): Record<string, unknown> {
  const lists = pinnedLists(task).filter((l) => l !== list);
  if (pinned) lists.push(list);
  const next: Record<string, unknown> = { ...task.attributes };
  if (lists.length > 0) next[PINS_ATTR] = MYDAY_LIST_KEYS.filter((k) => lists.includes(k));
  else delete next[PINS_ATTR];
  if (!pinned) delete next[UNIVERSAL_PIN_ATTR];
  return next;
}
