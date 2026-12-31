/**
 * The rules of My Day that need no browser: which tasks are today's, what each still
 * needs, whether that fits before the hour you stop at, what waits for an answer, what
 * comes next, and how the hours are laid out. Pure, so they are unit-tested on their own.
 *
 * Times are MINUTES SINCE THE DAY'S MIDNIGHT (`DayClock`), in the account's timezone. The
 * day runs from its reset hour to the next one, so half past midnight is 1470, not 30.
 */
import {
  allDayDates,
  asEpochMillis,
  bucketDate,
  localInstant,
  pickedDayOf,
  windowsFromReserved,
  type Instant,
  type IsoDate,
  type Node,
  type ReservedRange,
} from '@prisms/core';
import type { AgendaBlock, FocusTask, MyDayItem } from '@prisms/ui';

import { formatClock, type ClockFormat } from './clock-format';
import { isUniversallyPinned, newestFirst, pinnedLists, PINS_ATTR, UNIVERSAL_PIN_ATTR, withPin, type MyDayListKey, type MyDayLists } from './myday-lists';

// ── the room there is ──

/** Narrower than this (the screen's own width, px) and the hours take less of it. */
export const TIGHT_W = 1030;
/** Narrower than this and the hours go under the tasks. */
export const STACK_W = 810;

export interface MyDayLayout {
  stacked: boolean;
  className: string;
}

/** `width` 0 = not measured yet: the roomy layout, so the common case never flashes the narrow one. */
export function myDayLayout(width: number): MyDayLayout {
  const stacked = width > 0 && width < STACK_W;
  return { stacked, className: stacked ? ' px-dy--stack' : width > 0 && width < TIGHT_W ? ' px-dy--tight' : '' };
}

// ── the day's clock ──

const MS = 60_000;
const DAY_MIN = 1440;

export interface DayClock {
  date: IsoDate;
  timezone: string;
  /** The day's first and last minute: its reset hour and the next day's. */
  start: number;
  end: number;
  of: (at: Instant | number) => number;
  at: (minute: number) => Instant;
  /** The minute a wall-clock time of this day falls on (`hour` past 24 is the small hours after it). */
  wall: (hour: number, minute?: number) => number;
}

export function dayClock(date: IsoDate, timezone: string, dayResetHour: number): DayClock {
  const midnight = localInstant(date, 0, timezone);
  const of = (at: Instant | number) => (at - midnight) / MS;
  // (hours past midnight are the next day's: localInstant takes a date and its own hours)
  const next = localInstant(nextDate(date), 0, timezone);
  const wall = (hour: number, minute = 0) => (hour < 24 ? of(localInstant(date, hour, timezone, minute)) : (next - midnight) / MS + (hour - 24) * 60 + minute);
  return { date, timezone, start: wall(dayResetHour), end: wall(24 + dayResetHour), of, at: (minute) => asEpochMillis(Math.round(midnight + minute * MS)), wall };
}

function nextDate(date: IsoDate): IsoDate {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const clocks = new Map<string, Intl.DateTimeFormat>();
/** "HH:MM" on the account's clock at a minute of the day. */
export function hhmm(clock: DayClock, minute: number): string {
  let f = clocks.get(clock.timezone);
  if (!f) clocks.set(clock.timezone, (f = new Intl.DateTimeFormat('en-GB', { timeZone: clock.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })));
  // (a hair past the minute: 14:15 stored as 14:14:59.999 is a quarter past)
  return f.format(new Date(clock.at(minute + 0.01)));
}

/** A minute of the day the way Settings › Clock writes it. */
export const clockText = (clock: DayClock, minute: number, format: ClockFormat): string => formatClock(hhmm(clock, minute), format);

/** An hour line's label: "14:00", or the short "2 PM". */
export function hourText(clock: DayClock, minute: number, format: ClockFormat): string {
  const text = clockText(clock, minute, format);
  return format === '24h' ? text : text.replace(':00', '');
}

// ── the tasks ──

/** A committed block of a task today, in minutes of the day. */
export interface DaySpan {
  id: string;
  from: number;
  to: number;
  /** Fixed on the Agenda (I7): it does not move. */
  anchored: boolean;
  block: AgendaBlock;
}

/** A focus session today: one stretch for several tasks. `span` is null when it is on all day. */
export interface DaySession {
  block: AgendaBlock;
  span: DaySpan | null;
  /** In the order they were pooled, the finished ones too. */
  tasks: readonly FocusTask[];
}

/** One open task, or an Inbox capture, with all the page needs of it. */
export interface DayTask {
  id: string;
  task: Node;
  /** What the check-off needs of an available task; null for a blocked one and a capture. */
  item: MyDayItem | null;
  /** An Inbox capture: in no project yet, so it can't be started. */
  capture: boolean;
  projectId: string | null;
  projectTitle: string | null;
  blocked: boolean;
  /** What holds it up, in words. */
  blockedBy: string;
  /** Minutes logged so far, a running session included. */
  logged: number;
  /** What is left of its estimate, or null without one. */
  left: number | null;
  /** Its timed blocks today, in order. */
  spans: DaySpan[];
  /** The one that counts: on now or next, else the last. */
  span: DaySpan | null;
  /** Its all-day block, when it is on today without a time. */
  allDay: AgendaBlock | null;
  /** The focus session it is pooled in today (on now or next, else the last), and its place in it. */
  focus: { session: DaySession; at: number } | null;
  /** The time that counts, its own block's or that session's: on now or next, else the last. */
  slot: DaySpan | null;
  today: boolean;
  /** Days past due, 0 when it is not. */
  late: number;
  pinned: boolean;
}

/** Whether a task is today's: planned for today, due by today, or picked for it (a pick waits until the task is done). */
export function isTodays(task: Node, date: IsoDate, onAgenda: boolean): boolean {
  const picked = pickedDayOf(task.attributes);
  return onAgenda || (task.due_date !== null && task.due_date <= date) || (picked !== null && picked <= date);
}

/** Pinned on My Day: one pin for every list of it (it was one per list once, and those still count). */
export const isPinnedToday = (task: Node): boolean => isUniversallyPinned(task) || pinnedLists(task).length > 0;

/** The attributes of a task pinned to the top of My Day's lists, or let go from all of them. */
export function withDayPin(task: Node, pinned: boolean): Record<string, unknown> {
  if (pinned) return withPin(task, 'available', true);
  const next: Record<string, unknown> = { ...task.attributes };
  delete next[PINS_ATTR];
  delete next[UNIVERSAL_PIN_ATTR];
  return next;
}

export interface TodayBlocks {
  /** Task id → its committed blocks today. */
  timed: Map<string, DaySpan[]>;
  allDay: Map<string, AgendaBlock>;
  /** What a scheduler put forward for today and is still to come. */
  suggested: { taskId: string; span: DaySpan }[];
  /** Taken time that is no task: events, and breaks (`done`: already over). */
  taken: { id: string; title: string; from: number; to: number; rest: boolean; color?: string | null }[];
  /** Focus time: work, not taken time. By start, all-day ones last. */
  focus: DaySession[];
}

/** Sort today's blocks out of the Agenda's. */
export function todayBlocks(blocks: readonly AgendaBlock[], clock: DayClock, dayResetHour: number, now: number): TodayBlocks {
  const out: TodayBlocks = { timed: new Map(), allDay: new Map(), suggested: [], taken: [], focus: [] };
  for (const b of blocks) {
    if (b.superseded) continue;
    if (b.allDay) {
      if (b.status !== 'committed' || !allDayDates(b.startsAt, b.endsAt, clock.timezone).includes(clock.date)) continue;
      if (b.taskId !== null) out.allDay.set(b.taskId, b);
      else if (b.focusTasks) out.focus.push({ block: b, span: null, tasks: b.focusTasks });
      continue;
    }
    if (bucketDate(b.startsAt, dayResetHour, clock.timezone) !== clock.date) continue;
    const span: DaySpan = { id: b.id, from: clock.of(b.startsAt), to: clock.of(b.endsAt), anchored: b.anchored, block: b };
    if (b.taskId === null) {
      if (b.status !== 'committed') continue;
      if (b.focusTasks) out.focus.push({ block: b, span, tasks: b.focusTasks });
      else out.taken.push({ id: b.id, title: b.title, from: span.from, to: span.to, rest: b.blockKind === 'break', color: b.color });
    } else if (b.status === 'suggested') {
      if (span.to > now) out.suggested.push({ taskId: b.taskId, span });
    } else {
      const own = out.timed.get(b.taskId);
      if (own) own.push(span);
      else out.timed.set(b.taskId, [span]);
    }
  }
  const byStart = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from - b.from || a.to - b.to;
  for (const own of out.timed.values()) own.sort(byStart);
  out.taken.sort(byStart);
  out.suggested.sort((a, b) => byStart(a.span, b.span));
  out.focus.sort((a, b) => (a.span?.from ?? Infinity) - (b.span?.from ?? Infinity) || 0);
  return out;
}

/** The block of a task that counts at `now`: the first not over yet, else its last. */
export const spanNow = (spans: readonly DaySpan[], now: number): DaySpan | null => spans.find((s) => s.to > now) ?? spans.at(-1) ?? null;

/** The focus session that counts for a task at `now`: the first not over yet, else the last with an hour, else one on all day. */
export function focusOf(sessions: readonly DaySession[], taskId: string, now: number): DayTask['focus'] {
  const held = sessions.filter((s) => s.tasks.some((t) => t.id === taskId));
  const session = held.find((s) => s.span !== null && s.span.to > now) ?? held.filter((s) => s.span !== null).at(-1) ?? held[0];
  return session ? { session, at: session.tasks.findIndex((t) => t.id === taskId) } : null;
}

/** The time that counts for a task: of its own blocks and its focus session, the first not over yet, else the last. */
export function slotOf(spans: readonly DaySpan[], focus: DayTask['focus'], now: number): DaySpan | null {
  const pooled = focus?.session.span;
  return spanNow(pooled ? [...spans, pooled].sort((a, b) => a.from - b.from) : spans, now);
}

/** Its time is a focus session's, not one of its own. */
export const isPooled = (t: Pick<DayTask, 'slot' | 'focus' | 'allDay'>): boolean => t.focus !== null && (t.slot === null ? t.allDay === null : t.slot === t.focus.session.span);

/** What is left of a session's stretch for the tasks still to do in it, but for what those running take. Nothing once all are done: the time is free again. */
export function sessionNeeds(s: DaySession, running: readonly DayTask[], now: number): number {
  if (!s.span || !isOpenSession(s, running)) return 0;
  const on = running.filter((t) => s.tasks.some((x) => x.id === t.id)).reduce((sum, t) => sum + runningNeeds(t, now), 0);
  return Math.max(0, s.span.to - Math.max(s.span.from, now) - on);
}

/** Whether a session still has its time: nothing pooled yet, or a task left that is not running (what runs is drawn, and counted, by itself). */
export const isOpenSession = (s: DaySession, running: readonly DayTask[]): boolean => s.tasks.length === 0 || s.tasks.some((t) => !t.done && !running.some((r) => r.id === t.id));

/** Pinned first, blocked last; between them what is due soonest, then the newest. */
export function byUrgency(a: DayTask, b: DayTask): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
  const da = a.task.due_date;
  const db = b.task.due_date;
  if (da !== db) return da === null ? 1 : db === null ? -1 : da < db ? -1 : 1;
  return newestFirst(a.task, b.task);
}

/** The order of the day: what has a time, by it (a focus session's tasks together, as they were pooled), then the rest by urgency. */
export function byTheDay(a: DayTask, b: DayTask): number {
  const from = (a.slot?.from ?? Infinity) - (b.slot?.from ?? Infinity);
  if (from) return from; // (NaN, between two with no time, is no difference)
  if (a.slot && b.slot && (isPooled(a) || isPooled(b))) {
    if (isPooled(a) !== isPooled(b)) return isPooled(a) ? 1 : -1;
    if (a.slot.id !== b.slot.id) return a.slot.id < b.slot.id ? -1 : 1;
    return a.focus!.at - b.focus!.at;
  }
  return byUrgency(a, b);
}

// ── the lists ──

export type DayListKey = 'today' | MyDayListKey | 'done';

export const DAY_LIST_LABEL: Record<DayListKey, string> = {
  today: 'Today',
  available: 'All available',
  priority: 'By priority',
  started: 'Started',
  overdue: 'Overdue',
  bottlenecks: 'Bottlenecks',
  blocked: 'Blocked',
  done: 'Done today',
};

/** Behind More: the lists looked at now and then. */
export const MORE_LISTS: readonly DayListKey[] = ['priority', 'started', 'overdue', 'bottlenecks', 'blocked', 'done'];

export const isDayListKey = (v: unknown): v is DayListKey => typeof v === 'string' && Object.hasOwn(DAY_LIST_LABEL, v);

/**
 * The open tasks a list shows. `lists` are the ones shared with the phone (myday-lists.ts):
 * they say what is started, what holds up others and what comes first by priority; the
 * page adds today's, and the captures.
 */
export function rowsOf(key: DayListKey, all: ReadonlyMap<string, DayTask>, lists: MyDayLists): DayTask[] {
  const open = [...all.values()];
  switch (key) {
    case 'today':
      return open.filter((t) => t.today).sort(byTheDay);
    case 'available':
      return open.filter((t) => !t.blocked).sort(byUrgency);
    case 'overdue':
      return open.filter((t) => t.late > 0).sort(byUrgency);
    case 'blocked':
      return open.filter((t) => t.blocked).sort(byUrgency);
    case 'done':
      return [];
    default: {
      const rows = lists.rows(key).flatMap((r) => all.get(r.task.id) ?? []);
      return [...rows.filter((t) => t.pinned), ...rows.filter((t) => !t.pinned)];
    }
  }
}

/** Whether what is left of a task fits in `minutes` (a task with no duration can't be said to). */
export const fitsIn = (t: DayTask, minutes: number): boolean => t.left !== null && t.left > 0 && t.left <= minutes + 0.5;

// ── does it fit ──

export interface Span {
  from: number;
  to: number;
}

/** Minutes of `spans` between `from` and `to`, overlaps counted once. */
export function minutesTaken(spans: readonly Span[], from: number, to: number): number {
  let sum = 0;
  let reached = from;
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const a = Math.max(s.from, reached);
    const b = Math.min(s.to, to);
    if (b > a) sum += b - a;
    reached = Math.max(reached, Math.min(s.to, to));
  }
  return sum;
}

/**
 * How much of the day a task still takes: the rest of its blocks where it has a time, else what is
 * left of its estimate. In a focus session still to come it takes that session's time (`sessionNeeds`),
 * none of its own.
 */
export function needsOf(t: DayTask, now: number): number {
  const ahead = t.spans.reduce((sum, s) => sum + Math.max(0, s.to - Math.max(s.from, now)), 0);
  if (ahead > 0) return ahead;
  if (t.focus?.session.span && t.focus.session.span.to > now) return 0;
  return t.left ?? (t.span ? t.span.to - t.span.from : 0);
}

/** The same for a task running now: what is left of its estimate, else the rest of the block it is in. */
export function runningNeeds(t: DayTask, now: number): number {
  if (t.left !== null) return t.left;
  const on = [...t.spans, ...(t.focus?.session.span ? [t.focus.session.span] : [])].find((s) => s.from <= now && s.to > now);
  return on ? on.to - now : 0;
}

export interface DayFit {
  /** Minutes of work left today, and minutes free for it before the day stops. */
  todo: number;
  free: number;
  /** The difference: over 0 there is time to spare, under it there is too much. */
  spare: number;
}

export function dayFit(todo: number, taken: readonly Span[], now: number, stop: number): DayFit {
  const free = stop > now ? stop - now - minutesTaken(taken, now, stop) : 0;
  return { todo, free, spare: free - todo };
}

/** What to push to tomorrow when the day is `over` minutes too full: due the latest, and just big enough. */
export function pushOut(rows: readonly DayTask[], over: number, now: number): DayTask | null {
  const can = rows
    .filter((t) => t.late === 0 && t.task.habit_id === null && !t.spans.some((s) => s.anchored) && needsOf(t, now) > 0)
    .sort((a, b) => (b.task.due_date ?? '9').localeCompare(a.task.due_date ?? '9') || needsOf(b, now) - needsOf(a, now));
  return can.find((t) => needsOf(t, now) >= over) ?? can.sort((a, b) => needsOf(b, now) - needsOf(a, now))[0] ?? null;
}

/** What to do next: the next thing with a time, else the first of the day's list. */
export function nextUp(rows: readonly DayTask[], now: number): DayTask | null {
  const can = rows.filter((t) => !t.blocked && !t.capture);
  return can.find((t) => t.slot !== null && t.slot.to > now) ?? can[0] ?? null;
}

/** How many tasks "These would still fit today" offers, and the least time worth offering for. */
const SPARE_ROWS = 4;
const SPARE_MIN = 5;

/** Tasks that are not today's and fit the time to spare. One put off to another day ("Tomorrow") is left alone. */
export function wouldFit(all: ReadonlyMap<string, DayTask>, spare: number): DayTask[] {
  if (spare < SPARE_MIN) return [];
  return [...all.values()].filter((t) => !t.today && !t.blocked && pickedDayOf(t.task.attributes) === null && fitsIn(t, spare)).sort(byUrgency).slice(0, SPARE_ROWS);
}

// ── when the day stops ──

/** The hour work stops by Settings › Reserved hours: where the last free stretch of the day ends. */
export const usualStop = (reserved: readonly ReservedRange[]): number => windowsFromReserved(reserved).at(-1)?.endMinute ?? 20 * 60;

/** The quarter hours from `from` to `to`, an hour to a row, for picking a time from. */
export function quarterRows(from: number, to: number): number[][] {
  const rows: number[][] = [];
  for (let h = Math.floor(from / 60) * 60; h <= to; h += 60) rows.push([0, 15, 30, 45].map((q) => h + q));
  return rows;
}

// ── the hours ──

export type HourKind = 'event' | 'rest' | 'task' | 'past' | 'suggested' | 'run' | 'focus';

export interface HourItem extends Span {
  key: string;
  kind: HourKind;
  title: string;
  taskId?: string;
  span?: DaySpan;
  /** Focus time: what it holds. */
  session?: DaySession;
  hex?: string | null;
  /** How long it still takes, for its label. */
  minutes: number;
}

export type LaidItem = HourItem & { lane: number; lanes: number };

/**
 * The hours shown: from the hour it is (or this morning's first, `early`) to a little past the
 * stop, and on to hold what is planned later: as far as midnight, or a night's sleep on the
 * Agenda would squeeze the day into half its height.
 */
export function hoursRange(p: { now: number; stop: number; clock: DayClock; items: readonly Span[]; runFrom?: number | null; early?: number | null }): Span {
  const { now, stop, clock, items, runFrom, early } = p;
  const since = early ?? (runFrom == null ? now : Math.max(runFrom, now - 60));
  const last = clock.end - 120;
  const from = Math.max(clock.start, Math.min(Math.floor(Math.min(since, now) / 60) * 60, last));
  const least = Math.max(stop + 30, from + 120);
  const most = Math.max(least, clock.wall(24));
  const to = Math.min(clock.end, Math.max(least, ...items.map((i) => Math.min(i.to, most))));
  return { from, to };
}

/** Items side by side where they overlap: each run of overlapping ones shares as many lanes as it needs. */
export function layLanes(items: readonly HourItem[]): LaidItem[] {
  const sorted = [...items].sort((a, b) => a.from - b.from || b.to - a.to);
  const out: LaidItem[] = [];
  let group: LaidItem[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const g of group) g.lanes = ends.length;
    group = [];
    ends = [];
  };
  for (const item of sorted) {
    if (group.length > 0 && ends.every((e) => e <= item.from + 0.5)) close();
    let lane = ends.findIndex((e) => e <= item.from + 0.5);
    if (lane < 0) lane = ends.length;
    ends[lane] = item.to;
    const laid: LaidItem = { ...item, lane, lanes: 1 };
    group.push(laid);
    out.push(laid);
  }
  close();
  return out;
}

/** The least gap worth naming. */
const GAP_MIN = 10;

/** The free stretches between now and the end of the day. */
export function gapsOf(items: readonly Span[], now: number, stop: number): Span[] {
  const out: Span[] = [];
  let at = now;
  for (const i of [...items].sort((a, b) => a.from - b.from)) {
    if (i.to <= now) continue;
    const to = Math.min(i.from, stop);
    if (to - at >= GAP_MIN) out.push({ from: at, to });
    at = Math.max(at, i.to);
  }
  if (stop - at >= GAP_MIN) out.push({ from: at, to: stop });
  return out;
}

/** Where a drop at `minute` lands: on five minutes, not before now, and inside the hours shown. */
export const snapDrop = (minute: number, now: number, range: Span): number => Math.max(Math.ceil(now / 5) * 5, Math.min(range.to - 10, Math.round(minute / 5) * 5));

// ── the capture bar ──

/** The longest a capture can say it takes: past it, "Run 5000m" is not about minutes. */
const MAX_TYPED_MIN = 480;

/** "Call the bank 15m" → the title, and how long it takes. */
export function readDuration(text: string): { title: string; minutes: number | null } {
  const whole = text.trim();
  const m = /\s+(?:(\d{1,2})\s?h(?:rs?|ours?)?)?\s*(?:(\d{1,3})\s?m(?:ins?|inutes?)?)?$/i.exec(` ${whole}`);
  const minutes = m && (m[1] || m[2]) ? Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0) : 0;
  const title = m && minutes > 0 ? ` ${whole}`.slice(0, m.index).trim() : whole;
  if (minutes <= 0 || minutes > MAX_TYPED_MIN || title === '') return { title: whole, minutes: null };
  return { title, minutes };
}

/** Day of the week and part of the day a session was in: "Sunday evening", "today". */
export function sessionDay(startMs: number, clock: DayClock, dayResetHour: number): string {
  const date = bucketDate(asEpochMillis(startMs), dayResetHour, clock.timezone);
  if (date === clock.date) return 'today';
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: clock.timezone, hour: '2-digit', hourCycle: 'h23' }).format(startMs));
  return `${day} ${hour < 5 ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : hour < 21 ? 'evening' : 'night'}`;
}

export { DAY_MIN };
