/**
 * The rules of My Day that need no browser: its clock, which tasks are today's, the day's
 * blocks sorted out, the lists, and when the day stops. Pure, so they are unit-tested on
 * their own. What the itinerary makes of them is in myday-door.ts.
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

// ── the day's clock ──

const MS = 60_000;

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
  taken: { id: string; title: string; from: number; to: number; rest: boolean; span: DaySpan }[];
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
      else out.taken.push({ id: b.id, title: b.title, from: span.from, to: span.to, rest: b.blockKind === 'break', span });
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

/** Pinned first, blocked last; between them what is due soonest, then the newest. */
export function byUrgency(a: DayTask, b: DayTask): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
  const da = a.task.due_date;
  const db = b.task.due_date;
  if (da !== db) return da === null ? 1 : db === null ? -1 : da < db ? -1 : 1;
  return newestFirst(a.task, b.task);
}

// ── the lists ──

export type DayListKey = 'today' | MyDayListKey | 'done';

export const DAY_LIST_LABEL: Record<DayListKey, string> = {
  today: 'For today',
  available: 'All available',
  priority: 'By priority',
  started: 'Started',
  overdue: 'Overdue',
  bottlenecks: 'Bottlenecks',
  blocked: 'Blocked',
  done: 'Done today',
};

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
      return open.filter((t) => t.today).sort(byUrgency);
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

// ── how long it takes ──

export interface Span {
  from: number;
  to: number;
}

/** What a running task still takes: what is left of its estimate, else the rest of the block it is in. */
export function runningNeeds(t: DayTask, now: number): number {
  if (t.left !== null) return t.left;
  const on = [...t.spans, ...(t.focus?.session.span ? [t.focus.session.span] : [])].find((s) => s.from <= now && s.to > now);
  return on ? on.to - now : 0;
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
