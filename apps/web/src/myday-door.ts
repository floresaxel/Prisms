/**
 * The rules of My Day's itinerary: what the day's stops are, which were missed, the free
 * time between them, where a task would go, and what could still be added. Pure, in
 * minutes of the day like myday-page.ts, which has the tasks and the clock they use.
 */
import { readTaskDetails, taskPlaceOf, type Node, type Place } from '@prisms/core';
import type { AgendaBlock, FocusTask } from '@prisms/ui';

import type { MyDayLists } from './myday-lists';
import { byUrgency, rowsOf, runningNeeds, type DayClock, type DayListKey, type DaySession, type DaySpan, type DayTask, type Span, type TodayBlocks } from './myday-page';

// ── the room there is ──

/** Narrower than this (the page's own width, px), one side folds when the other opens. */
export const BOTH_W = 1340;
/** Narrower than this and the page is one column: the sides are bars that open downwards. */
export const STACK_W = 760;

export interface DoorLayout {
  stacked: boolean;
  /** There is no room for both sides open. */
  tight: boolean;
}

/** `width` 0 = not measured yet: the roomy layout, so the common case never flashes the narrow one. */
export function doorLayout(width: number): DoorLayout {
  return { stacked: width > 0 && width < STACK_W, tight: width >= STACK_W && width < BOTH_W };
}

export type Side = 'day' | 'could';
export type Sides = Record<Side, boolean>;

/** The sides with one of them opened or folded; with no room for both, opening one folds the other. */
export function withSide(sides: Sides, side: Side, open: boolean, tight: boolean): Sides {
  const next = { ...sides, [side]: open };
  if (open && tight) next[side === 'day' ? 'could' : 'day'] = false;
  return next;
}

// ── the stops ──

/** Where a stop or a task is: its name, and its spot once it is known. */
export interface Where {
  label: string;
  spot: Place | null;
}

export interface DayStop extends Span {
  /** The block's own id. */
  id: string;
  kind: 'task' | 'focus' | 'event' | 'rest';
  title: string;
  /** Fixed on the Agenda: it does not move. */
  fixed: boolean;
  block: AgendaBlock;
  /** A task's own block. */
  task: DayTask | null;
  /** What focus time holds, the finished ones too. */
  held: readonly FocusTask[];
  /** The ids still to do in it. */
  open: readonly string[];
  where: Where | null;
  hex: string;
}

export function whereOf(task: Node): Where | null {
  const { location } = readTaskDetails(task.attributes);
  return location === '' ? null : { label: location, spot: taskPlaceOf(task.attributes) };
}
const whereIs = (place: Place | null | undefined): Where | null => (place ? { label: place.label, spot: place } : null);

/** Focus time still has its time while there is something left in it, or nothing in it yet. */
const isLive = (s: DaySession): boolean => s.tasks.length === 0 || s.tasks.some((t) => !t.done);

/**
 * Today's stops in order: what has a time on the Agenda. Not the task that is running
 * (`all` is without it: it has the door), nor one that is done, nor a suggestion.
 */
export function stopsOf(p: { all: ReadonlyMap<string, DayTask>; blocks: Pick<TodayBlocks, 'focus'>; events: readonly { span: DaySpan; rest: boolean }[]; running: ReadonlySet<string>; hexOf: (t: DayTask) => string | null; hexOfBlock: (b: AgendaBlock) => string | null }): DayStop[] {
  const out: DayStop[] = [];
  for (const t of p.all.values()) {
    for (const s of t.spans) out.push({ id: s.id, kind: 'task', title: t.task.title, from: s.from, to: s.to, fixed: s.anchored, block: s.block, task: t, held: [], open: [t.id], where: whereOf(t.task), hex: p.hexOf(t) ?? SLATE });
  }
  for (const s of p.blocks.focus) {
    if (!s.span || !isLive(s)) continue;
    out.push({ id: s.block.id, kind: 'focus', title: s.block.title, from: s.span.from, to: s.span.to, fixed: s.span.anchored, block: s.block, task: null, held: s.tasks, open: s.tasks.filter((t) => !t.done).map((t) => t.id), where: whereIs(s.block.place), hex: p.hexOfBlock(s.block) ?? 'var(--px-accent)' });
  }
  for (const { span, rest } of p.events) {
    out.push({ id: span.id, kind: rest ? 'rest' : 'event', title: span.block.title, from: span.from, to: span.to, fixed: span.anchored, block: span.block, task: null, held: [], open: [], where: whereIs(span.block.place), hex: p.hexOfBlock(span.block) ?? SLATE });
  }
  // focus time of which only what runs is left gives its time to the door
  return out.filter((s) => s.kind !== 'focus' || s.open.length === 0 || s.open.some((id) => !p.running.has(id))).sort((a, b) => a.from - b.from || a.to - b.to);
}
/** What belongs to no vision. */
export const SLATE = '#75819a';

/** The stops not over yet. */
export const aheadOf = (stops: readonly DayStop[], now: number): DayStop[] => stops.filter((s) => s.to > now);

/** Task stops that went by with the task not done, and no other time for it today. One each. */
export function missedOf(stops: readonly DayStop[], now: number): DayStop[] {
  const last = new Map<string, DayStop>();
  for (const s of stops) if (s.task && s.to <= now && !(s.task.slot && s.task.slot.to > now)) last.set(s.task.id, s);
  return [...last.values()];
}

/** The stop to look at: the next to come, else the one that is on. */
export const firstOf = (ahead: readonly DayStop[], now: number): DayStop | null => ahead.find((s) => s.from > now) ?? ahead[0] ?? null;

/** Where the day's last stop ends. */
export const lastsUntil = (ahead: readonly DayStop[]): number => Math.max(...ahead.map((s) => s.to));

// ── what runs ──

/** A running task is drawn to when its time is up, and for a moment at least. */
export const runSpan = (t: DayTask, from: number, now: number): Span => ({ from, to: Math.max(now + 3, now + runningNeeds(t, now)) });

/** How full the door is: of the task's own time or, with none set, of the time until the next fixed thing. */
export function fullness(p: { estimate: number | null; worked: number; from: number; now: number; until: number }): number {
  const share = p.estimate ? p.worked / p.estimate : (p.now - p.from) / Math.max(1, p.until - p.from);
  return Math.max(0, Math.min(1, share));
}

/** A time for a running task that has none: `minutes` more than what is in it, on the five minutes. */
export const estimateFromNow = (worked: number, minutes: number): number => Math.ceil(worked / 5) * 5 + minutes;

// ── the free time ──

/** Free stretches from now to the stop, each from the next five minutes, `least` long or more. */
export function freeGaps(taken: readonly Span[], now: number, stop: number, least: number): Span[] {
  const out: Span[] = [];
  let at = now;
  for (const s of [...taken].sort((a, b) => a.from - b.from)) {
    if (s.to <= now) continue;
    out.push({ from: at, to: Math.min(s.from, stop) });
    at = Math.max(at, s.to);
  }
  out.push({ from: at, to: stop });
  // (a hair past five minutes is still on it)
  return out.map((g) => ({ from: Math.ceil(g.from / 5 - 0.01) * 5, to: g.to })).filter((g) => g.to - g.from >= least);
}

export const minutesIn = (gaps: readonly Span[]): number => gaps.reduce((sum, g) => sum + g.to - g.from, 0);

/** With no time set, a task takes half an hour of the day. */
const NO_ESTIMATE = 30;
/** What a task takes on the hours: what is left of its time, on five minutes. */
export const takesOf = (t: Pick<DayTask, 'left'>): number => (t.left === null ? NO_ESTIMATE : Math.max(10, Math.ceil(t.left / 5) * 5));

/**
 * The first gap that holds a task, by where it starts; null when none does. One with a
 * place to go to takes a dry and calm one before any other (`fair`).
 */
export function slotFor(t: Pick<DayTask, 'left'>, gaps: readonly Span[], fair?: (from: number, to: number) => boolean): number | null {
  const need = t.left === null ? NO_ESTIMATE : Math.max(5, t.left);
  const can = gaps.filter((g) => g.to - g.from >= need - 0.5);
  return ((fair && can.find((g) => fair(g.from, g.from + need))) || can[0])?.from ?? null;
}

// ── what could be added ──

/** The lists of Could be added: the four looked at most, then the rest of My Day's. */
export const COULD_LISTS: readonly DayListKey[] = ['today', 'available', 'overdue', 'blocked', 'priority', 'started', 'bottlenecks', 'done'];

/** On the day already: it has a time still to come, or one that was missed and waits for an answer among the stops. */
export const isOnDay = (t: DayTask): boolean => t.slot !== null;

/** A list's tasks that are not on the day yet. What waits on something else shows under Blocked only. */
export function couldRows(key: DayListKey, all: ReadonlyMap<string, DayTask>, lists: MyDayLists): DayTask[] {
  const rows = rowsOf(key, all, lists).filter((t) => !isOnDay(t) && (key === 'blocked' || !t.blocked));
  return key === 'today' ? rows.sort(byUrgency) : rows;
}

/** What fits in one gap, out of everything that could be added. */
export const fitsGap = (all: ReadonlyMap<string, DayTask>, gap: Span): DayTask[] => [...all.values()].filter((t) => !t.blocked && !isOnDay(t) && slotFor(t, [gap]) !== null).sort(byUrgency);

// ── the hours ──

/** How tall an hour is. */
export const HOUR_PX = 70;

/** The hours the day's page has: 7 to 23 as a rule, and as far either way as the day needs. */
export function dayHours(p: { clock: DayClock; now: number; stop: number; spans: readonly Span[] }): Span {
  const { clock, now, stop, spans } = p;
  const from = Math.min(clock.wall(7), now, ...spans.map((s) => s.from));
  const to = Math.max(clock.wall(23), stop + 30, now + 60, ...spans.map((s) => s.to));
  return { from: Math.max(clock.start, Math.floor(from / 60) * 60), to: Math.min(clock.end, Math.ceil(to / 60) * 60) };
}

/** What the folded side shows of the day: from now to the stop, and as far as it is planned. */
export function miniHours(now: number, stop: number, stops: readonly Span[]): Span {
  const from = Math.floor((now - 20) / 60) * 60;
  return { from, to: Math.max(stop + 20, from + 240, ...stops.map((s) => s.to + 10)) };
}

export type Laned<T> = T & { lane: number; lanes: number };

/** What ends this little into the next thing (a running task, its time nearly up) is not beside it. */
const TOUCH_MIN = 2;
/** Side by side where they overlap: each run of overlapping ones shares as many lanes as it needs. */
export function inLanes<T extends Span>(items: readonly T[]): Laned<T>[] {
  const out: Laned<T>[] = [];
  let group: Laned<T>[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const g of group) g.lanes = ends.length;
    group = [];
    ends = [];
  };
  for (const item of [...items].sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (group.length > 0 && ends.every((e) => e <= item.from + TOUCH_MIN)) close();
    let lane = ends.findIndex((e) => e <= item.from + TOUCH_MIN);
    if (lane < 0) lane = ends.length;
    ends[lane] = item.to;
    const laid = { ...item, lane, lanes: 1 };
    group.push(laid);
    out.push(laid);
  }
  close();
  return out;
}

export const snapTo = (minute: number, by: number): number => Math.round(minute / by) * by;
const clamp = (v: number, least: number, most: number): number => Math.max(least, Math.min(most, v));
/** The next five minutes: nothing is planned before them. */
export const soonest = (now: number): number => Math.ceil(now / 5) * 5;

/** Where something `minutes` long lands at `minute`: on five minutes, not before now, inside the hours. */
export const landAt = (minute: number, now: number, hours: Span): number => clamp(snapTo(minute, 5), soonest(now), hours.to - 10);
/** Where a block already on them may go: no earlier than now, unless that is where it was. */
export const moveTo = (minute: number, was: number, now: number, hours: Span): number => clamp(snapTo(minute, 5), Math.min(was, soonest(now)), hours.to - 10);
/** Where a block's end may go. */
export const sizeTo = (minute: number, from: number, hours: Span): number => clamp(snapTo(minute, 5), from + 10, hours.to);

/** The stretch a press on the free hours takes: half an hour from the quarter pressed. Null where the time has gone by. */
export function draftAt(minute: number, now: number, hours: Span): Span | null {
  if (minute < now - 10 || minute > hours.to - 15) return null;
  const from = Math.max(soonest(now), Math.floor(minute / 15) * 15);
  return { from, to: Math.min(hours.to, from + 30) };
}

/** The stretch the header's buttons propose: the first gap with room for `want`, else the longest there is. */
export function proposeAt(gaps: readonly Span[], want: number, now: number): Span {
  const g = gaps.find((x) => x.to - x.from >= want) ?? [...gaps].sort((a, b) => b.to - b.from - (a.to - a.from))[0] ?? { from: soonest(now), to: soonest(now) + want };
  return { from: g.from, to: Math.min(g.from + want, Math.max(g.to, g.from + 15)) };
}
