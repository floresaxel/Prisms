/**
 * Saved plans for the Agenda: other arrangements of a week's tasks, or of one
 * day's, to fall back on when the day does not go as laid out.
 *
 * The blocks on the calendar stay the only schedule there is. A plan is a list of
 * times for tasks; `projectPlan` says what the calendar would look like were it
 * used now, and `planUse` turns that into the block moves that make it so. All of
 * it is pure, so the rules are tested without a browser:
 *
 *  - What is done, anchored or under way never moves. Nor does anything that is not
 *    a task: timeblocks and breaks are the same in every plan.
 *  - A time still ahead is kept. One that has passed (or that something fixed now
 *    sits on) goes to the next free time, in the plan's order.
 *  - A task the plan has no place for goes back to To schedule.
 *  - A plan for one day only touches that day (and the tasks it pulls into it).
 *  - The plan a day follows is whatever the calendar says: `followed` folds the
 *    changes made there back into it, so coming back to it later finds them.
 */
import { allDayDates, asEpochMillis, bucketDate, epochMillisToIso, isoToEpochMillis, type Instant, type Interval, type NamedWindow, type PlanSlot } from '@prisms/core';
import type { AgendaBlock, AgendaEntry, AgendaTask } from '../index';

import { dayHours, dayBounds } from './agenda-days';
import { mergeIntervals, overlapping } from './agenda-fit';

export type { PlanSlot } from '@prisms/core';

const MIN = 60_000;

export interface AgendaPlan {
  id: string;
  /** "A" … "Z": how the plan is marked everywhere. */
  letter: string;
  name: string;
  /** The days it covers, in order. */
  dates: string[];
  /** Those of them that follow it now. */
  activeOn: string[];
  slots: PlanSlot[];
  sortOrder: string;
}

/** `missed`: its time is over and the task is not done. `live`: its time is on now. */
export type PlanState = 'done' | 'missed' | 'live' | 'next';

/** One task as a plan (or the calendar as it is) has it. */
export interface PlacedTask {
  /** The block's id, or `new:<n>` for a task the plan adds to the calendar. */
  key: string;
  taskId: string;
  title: string;
  /** The block on the calendar now; null for a task the plan adds. */
  block: AgendaBlock | null;
  /** Which of the plan's slots it is (null: the plan has none, it stays where it is). */
  slot: number | null;
  startsAt: Instant;
  endsAt: Instant;
  state: PlanState;
}

export interface Projection {
  placed: PlacedTask[];
  /** Blocks the plan has no place for: back to To schedule. */
  out: AgendaBlock[];
  /** Tasks that change place, or join the calendar, in the plan's order. */
  moved: PlacedTask[];
  /** Tasks still to do that stay where they are. */
  same: PlacedTask[];
  /** The plan's slots that found no time (indexes into its slots). */
  unplaced: number[];
}

/** The facts every plan is worked out from: a week of the calendar, now. */
export interface PlanWorld {
  now: Instant;
  tz: string;
  today: string;
  /** The week's days, in order. */
  days: readonly string[];
  windows: readonly NamedWindow[];
  snapMin: number;
  /** The week's task blocks a plan arranges, by start (anchored ones are not: they never move). */
  tasks: readonly { block: AgendaBlock; state: PlanState }[];
  /** Task blocks still to do in other weeks, by id: a saved time may be one's. */
  elsewhere: ReadonlyMap<string, AgendaBlock>;
  /** Titles of the tasks still to do. */
  open: ReadonlyMap<string, string>;
  /** Nothing may be put here: anchored blocks and blocked-off time. */
  fixed: readonly Interval[];
  /** Nothing is put here by itself, though a saved time may be: other timeblocks and breaks. */
  soft: readonly Interval[];
  /** Days off (a blocking all-day timeblock): nothing goes there by itself. */
  off: ReadonlySet<string>;
}

const lengthOf = (b: { startsAt: number; endsAt: number }): number => b.endsAt - b.startsAt;
const spanOf = (b: { startsAt: number; endsAt: number }): Interval => ({ start: b.startsAt, end: b.endsAt });
const minutesOf = (ms: number): number => Math.min(1440, Math.max(1, Math.round(ms / MIN)));
const byStart = (a: { startsAt: number }, b: { startsAt: number }): number => a.startsAt - b.startsAt;
const slotStart = (s: PlanSlot): Instant => isoToEpochMillis(s.starts_at);
const slotDate = (w: PlanWorld, s: PlanSlot): string => bucketDate(slotStart(s), 0, w.tz);
const dateOf = (w: PlanWorld, at: Instant): string => bucketDate(at, 0, w.tz);

export function planWorld(input: {
  blocks: readonly AgendaBlock[];
  /** Every task still to do. */
  tasks: readonly AgendaTask[];
  /** Logged sessions. */
  entries: readonly AgendaEntry[];
  /** Tasks with a clock running. */
  running: ReadonlySet<string>;
  now: Instant;
  tz: string;
  days: readonly string[];
  windows: readonly NamedWindow[];
  snapMin: number;
}): PlanWorld {
  const { now, tz, days } = input;
  const today = bucketDate(now, 0, tz);
  const open = new Map(input.tasks.map((t) => [t.task.id, t.task.title]));
  const inWeek = new Set(days);
  const placed = input.blocks.filter((b) => b.status === 'committed' && !b.superseded);
  const isTask = (b: AgendaBlock): b is AgendaBlock & { taskId: string } => b.blockKind === 'task' && b.taskId !== null && !b.allDay;

  /** Tasks with time ahead of them still: an earlier session that was worked on is then not a missed one. */
  const ahead = new Set(placed.filter((b) => isTask(b) && b.endsAt > now).map((b) => b.taskId!));
  const workedOn = (b: AgendaBlock): boolean => input.entries.some((e) => e.taskId === b.taskId && e.startsAt < b.endsAt && b.startsAt < e.endsAt);
  const stateOf = (b: AgendaBlock & { taskId: string }): PlanState => {
    if (!open.has(b.taskId)) return 'done';
    if (b.startsAt > now) return 'next';
    if (b.endsAt > now) return 'live';
    // its time ran out, but the clock on it is still going
    if (input.running.has(b.taskId) && dayOfBlock(b) === today) return 'live';
    return ahead.has(b.taskId) && workedOn(b) ? 'done' : 'missed';
  };
  const dayOfBlock = (b: AgendaBlock): string => bucketDate(b.startsAt, 0, tz);

  const tasks: { block: AgendaBlock; state: PlanState }[] = [];
  const elsewhere = new Map<string, AgendaBlock>();
  const fixed: Interval[] = [];
  const soft: Interval[] = [];
  const off = new Set<string>();
  for (const b of placed) {
    const blockedOff = b.blockKind === 'timeblock' && b.blocksOthers && b.focusTasks == null;
    if (b.allDay) {
      if (blockedOff) for (const d of allDayDates(b.startsAt, b.endsAt, tz)) off.add(d);
    } else if (b.anchored || blockedOff) {
      fixed.push(spanOf(b));
    } else if (!isTask(b)) {
      soft.push(spanOf(b));
    } else if (inWeek.has(dayOfBlock(b))) {
      tasks.push({ block: b, state: stateOf(b) });
    } else if (open.has(b.taskId)) {
      elsewhere.set(b.id, b);
    }
  }
  tasks.sort((a, b) => byStart(a.block, b.block));
  return { now, tz, today, days, windows: input.windows, snapMin: input.snapMin, tasks, elsewhere, open, fixed, soft, off };
}

/** The days a plan can still change: today and later, within `days` when given. */
export const daysLeft = (w: PlanWorld, days?: readonly string[] | null): string[] => w.days.filter((d) => d >= w.today && (!days || days.includes(d)));

/** The first free start for `minutes` on one of `days`, from `from` on, inside the working hours; null when there is none. */
export function firstFree(w: PlanWorld, from: number, minutes: number, busy: readonly Interval[], days: readonly string[]): Instant | null {
  const taken = mergeIntervals(busy);
  const step = w.snapMin * MIN;
  const length = minutes * MIN;
  for (const d of days) {
    if (w.off.has(d)) continue;
    const day = dayBounds(d, w.tz);
    if (day.end <= from) continue;
    const snapUp = (t: number): number => day.start + Math.ceil((t - day.start) / step) * step;
    for (const hours of dayHours(d, w.windows, w.tz)) {
      let s = snapUp(Math.max(hours.start, from));
      while (s + length <= hours.end) {
        const hit = taken.find((t) => overlapping(t, { start: s, end: s + length }));
        if (!hit) return asEpochMillis(s);
        s = snapUp(hit.end);
      }
    }
  }
  return null;
}

/** The part of a plan that `days` sees: the days it covers there. All of it for null. */
const coveredBy = (w: PlanWorld, plan: AgendaPlan, days?: readonly string[] | null): Set<string> =>
  new Set(w.days.filter((d) => plan.dates.includes(d) && (!days || days.includes(d))));

/**
 * Which block each of `slots` is about: the one it was saved from while that is
 * still there, else the task's next block in order. Returns slot → block index.
 */
function pairSlots(slots: readonly { at: number; slot: PlanSlot }[], blocks: readonly AgendaBlock[]): Map<number, number> {
  const pairs = new Map<number, number>();
  const used = new Set<number>();
  for (const { at, slot } of slots) {
    const i = blocks.findIndex((b, k) => !used.has(k) && b.id === slot.block_id && b.taskId === slot.task_id);
    if (i >= 0) {
      pairs.set(at, i);
      used.add(i);
    }
  }
  for (const { at, slot } of slots) {
    if (pairs.has(at)) continue;
    const i = blocks.findIndex((b, k) => !used.has(k) && b.taskId === slot.task_id);
    if (i >= 0) {
      pairs.set(at, i);
      used.add(i);
    }
  }
  return pairs;
}

/** The week as it is on the calendar. */
export function projectCalendar(w: PlanWorld): Projection {
  const placed = w.tasks.map(({ block, state }) => placedOf(block, state, block.startsAt, lengthOf(block), null));
  return { placed, out: [], moved: [], same: placed.filter((p) => p.state !== 'done'), unplaced: [] };
}

const placedOf = (block: AgendaBlock, state: PlanState, startsAt: number, ms: number, slot: number | null): PlacedTask => ({
  key: block.id,
  taskId: block.taskId!,
  title: block.title,
  block,
  slot,
  startsAt: asEpochMillis(startsAt),
  endsAt: asEpochMillis(startsAt + ms),
  state,
});

/** What the week would be were `plan` used now, on `days` only when given. */
export function projectPlan(w: PlanWorld, plan: AgendaPlan, days?: readonly string[] | null): Projection {
  const covered = coveredBy(w, plan, days);
  const placed: PlacedTask[] = [];
  const out: AgendaBlock[] = [];
  const unplaced: number[] = [];

  const slots = plan.slots
    .map((slot, at) => ({ slot, at }))
    .filter(({ slot }) => covered.has(slotDate(w, slot)))
    .sort((a, b) => slotStart(a.slot) - slotStart(b.slot));
  const todo = w.tasks.filter((t) => t.state !== 'done');
  // a slot may be about a block now in another week: it is still that block
  const strays = slots.flatMap(({ slot }) => {
    const b = slot.block_id === null ? undefined : w.elsewhere.get(slot.block_id);
    return b && b.taskId === slot.task_id ? [b] : [];
  });
  const blocks = [...todo.map((t) => t.block), ...strays];
  const pairs = pairSlots(slots, blocks);
  const slotOf = new Map([...pairs].map(([at, i]) => [i, at]));

  // what holds its time whatever the plan says
  const busy: Interval[] = [...w.fixed];
  const hold = (p: PlacedTask): void => {
    placed.push(p);
    busy.push(spanOf(p));
  };
  for (const { block, state } of w.tasks) if (state === 'done') hold(placedOf(block, state, block.startsAt, lengthOf(block), null));
  todo.forEach(({ block, state }, i) => {
    if (state === 'live') hold(placedOf(block, state, block.startsAt, lengthOf(block), slotOf.get(i) ?? null));
    else if (slotOf.has(i)) return;
    else if (covered.has(dateOf(w, block.startsAt))) out.push(block);
    else hold(placedOf(block, state, block.startsAt, lengthOf(block), null));
  });

  // the plan's own times: kept while they are ahead and clear of all that
  const kept: PlacedTask[] = [];
  const late: { slot: PlanSlot; at: number; block: AgendaBlock | null; here: boolean }[] = [];
  for (const { slot, at } of slots) {
    const i = pairs.get(at);
    const block = i === undefined ? null : blocks[i]!;
    if (block && todo[i!]?.state === 'live') continue; // under way: it stayed
    if (!block && !w.open.has(slot.task_id)) continue; // done, or gone
    const start = slotStart(slot);
    const span = { start, end: start + slot.minutes * MIN };
    const there = block !== null && block.startsAt === start && block.endsAt === span.end;
    if (start >= w.now && (there || !busy.some((b) => overlapping(b, span)))) kept.push(planned(w, slot, at, block, start));
    else late.push({ slot, at, block, here: i !== undefined && i < todo.length });
  }
  const taken = [...busy, ...w.soft, ...kept.map(spanOf)];
  const free = daysLeft(w, [...covered]);
  for (const { slot, at, block, here } of late) {
    const start = firstFree(w, w.now, slot.minutes, taken, free);
    if (start === null) {
      unplaced.push(at);
      if (block && here) out.push(block); // (one of another week stays there)
      continue;
    }
    const p = planned(w, slot, at, block, start);
    kept.push(p);
    taken.push(spanOf(p));
  }
  placed.push(...kept);

  const todoPlaced = placed.filter((p) => p.state !== 'done').sort(byStart);
  const stays = (p: PlacedTask): boolean => p.block !== null && p.block.startsAt === p.startsAt && p.block.endsAt === p.endsAt;
  return { placed: placed.sort(byStart), out: out.sort(byStart), moved: todoPlaced.filter((p) => !stays(p)), same: todoPlaced.filter(stays), unplaced };
}

function planned(w: PlanWorld, slot: PlanSlot, at: number, block: AgendaBlock | null, start: Instant): PlacedTask {
  if (block) return placedOf(block, 'next', start, slot.minutes * MIN, at);
  return {
    key: `new:${at}`,
    taskId: slot.task_id,
    title: w.open.get(slot.task_id) ?? '',
    block: null,
    slot: at,
    startsAt: start,
    endsAt: asEpochMillis(start + slot.minutes * MIN),
    state: 'next',
  };
}

// --- what a plan is worth ----------------------------------------------------

/** The week's tasks whose time went by with the task not done. */
export const missedTasks = (w: PlanWorld): AgendaBlock[] => w.tasks.filter((t) => t.state === 'missed').map((t) => t.block);

/** How many missed tasks a plan finds a new time for. */
export function catches(w: PlanWorld, p: Projection): number {
  const missed = new Set(missedTasks(w).map((b) => b.id));
  return p.placed.filter((x) => missed.has(x.key) && x.state !== 'missed').length;
}

/** A plan in a line: "Catches 1 missed · 4 move · 1 unscheduled". */
export function planSummary(w: PlanWorld, p: Projection): string {
  const n = catches(w, p);
  return [n > 0 && `Catches ${n} missed`, p.moved.length > 0 && `${p.moved.length} move`, p.out.length > 0 && `${p.out.length} unscheduled`].filter(Boolean).join(' · ') || 'Nothing moves';
}

// --- which plan a day follows ------------------------------------------------

/** The saved plans that cover any of `days`, in their order. */
export const plansFor = (plans: readonly AgendaPlan[], days: readonly string[]): AgendaPlan[] => plans.filter((p) => p.dates.some((d) => days.includes(d)));

/** The plan `date` follows: the one marked so, else the first that covers it, else the first there is. */
export function followedOn(plans: readonly AgendaPlan[], date: string): AgendaPlan | null {
  return plans.find((p) => p.activeOn.includes(date)) ?? plans.find((p) => p.dates.includes(date)) ?? plans[0] ?? null;
}

/** The plans the days still ahead follow, each once, in day order. */
export function plansInUse(w: PlanWorld, plans: readonly AgendaPlan[], days?: readonly string[] | null): AgendaPlan[] {
  const seen = new Map<string, AgendaPlan>();
  for (const d of daysLeft(w, days)) {
    const p = followedOn(plans, d);
    if (p) seen.set(p.id, p);
  }
  return [...seen.values()];
}

/**
 * A followed plan's slots with what was changed on the calendar since folded in:
 * a task moved there moves in the plan, one scheduled there joins it, one taken off
 * leaves it. A time only the plan itself moved (it had passed) is still the saved
 * one, and a task it had no room for is still in it, as is one that another plan
 * took to a day of its own. Once no day ahead follows it any more it is left alone:
 * what happens then is the other plan's doing.
 */
export function followed(w: PlanWorld, plan: AgendaPlan): PlanSlot[] {
  const on = new Set(plan.activeOn.filter((d) => w.days.includes(d)));
  if (![...on].some((d) => d >= w.today)) return plan.slots;
  const here = w.tasks.filter((t) => on.has(dateOf(w, t.block.startsAt))).map((t) => t.block);
  const slots = plan.slots.map((slot, at) => ({ slot, at }));
  const pairs = pairSlots(slots, here);
  const slotOf = new Map([...pairs].map(([at, i]) => [i, at]));
  const taken = new Set(w.tasks.filter((t) => !on.has(dateOf(w, t.block.startsAt))).map((t) => t.block.taskId));
  const next: PlanSlot[] = [];
  here.forEach((b, i) => {
    const at = slotOf.get(i);
    const saved = at === undefined ? undefined : plan.slots[at];
    const minutes = minutesOf(lengthOf(b));
    const untouched = saved?.put_at != null && isoToEpochMillis(saved.put_at) === b.startsAt && saved.minutes === minutes;
    next.push(untouched ? saved : { task_id: b.taskId!, block_id: b.id, starts_at: epochMillisToIso(b.startsAt), minutes });
  });
  for (const { slot, at } of slots) {
    if (pairs.has(at)) continue;
    if (slot.put_at === null || !on.has(slotDate(w, slot)) || taken.has(slot.task_id)) next.push(slot);
  }
  return next.sort((a, b) => slotStart(a) - slotStart(b));
}

/** Every plan as it stands: those being followed carry the calendar's own changes. */
export const plansNow = (w: PlanWorld, plans: readonly AgendaPlan[]): AgendaPlan[] =>
  plans.map((p) => {
    const slots = followed(w, p);
    return slots === p.slots ? p : { ...p, slots };
  });

// --- using a plan ------------------------------------------------------------

export interface PlanUse {
  moves: { block: AgendaBlock; startsAt: Instant; endsAt: Instant }[];
  creates: { id: string; taskId: string; title: string; startsAt: Instant; endsAt: Instant }[];
  removes: AgendaBlock[];
  /** What changes on the saved plans: who follows whom, and the slots as they now stand. */
  plans: { id: string; activeOn?: string[]; slots?: PlanSlot[] }[];
  /** The days that now follow it. */
  days: string[];
}

/** Everything that has to change for the calendar to follow `id` from now on (on `days` only, when given). */
export function planUse(w: PlanWorld, plans: readonly AgendaPlan[], id: string, days: readonly string[] | null, newId: () => string): PlanUse | null {
  const now = plansNow(w, plans);
  const plan = now.find((p) => p.id === id);
  if (!plan) return null;
  const p = projectPlan(w, plan, days);
  const on = daysLeft(w, [...coveredBy(w, plan, days)]);
  const creates = p.moved.filter((x) => x.block === null).map((x) => ({ key: x.key, id: newId(), taskId: x.taskId, title: x.title, startsAt: x.startsAt, endsAt: x.endsAt }));
  const madeOf = new Map(creates.map((c) => [c.key, c.id]));

  const slots = plan.slots.map((s): PlanSlot => ({ ...s }));
  for (const x of p.placed) {
    if (x.slot === null) continue;
    const s = slots[x.slot]!;
    s.block_id = x.block?.id ?? madeOf.get(x.key) ?? null;
    s.put_at = epochMillisToIso(x.startsAt);
  }
  for (const at of p.unplaced) slots[at]!.put_at = null;

  return {
    moves: p.moved.flatMap((x) => (x.block ? [{ block: x.block, startsAt: x.startsAt, endsAt: x.endsAt }] : [])),
    creates: creates.map(({ id: made, taskId, title, startsAt, endsAt }) => ({ id: made, taskId, title, startsAt, endsAt })),
    removes: p.out,
    plans: now.flatMap((q, i): PlanUse['plans'] => {
      if (q.id === id) return [{ id, slots, activeOn: [...new Set([...q.activeOn, ...on])].sort() }];
      const left = q.activeOn.filter((d) => !on.includes(d));
      if (left.length === q.activeOn.length) return [];
      return [{ id: q.id, activeOn: left, ...(q.slots !== plans[i]!.slots ? { slots: q.slots } : null) }];
    }),
    days: on,
  };
}

// --- a new plan --------------------------------------------------------------

/** What a new plan starts from. */
export type PlanStart = 'copy' | 'left' | 'empty';

const slotFor = (b: AgendaBlock, startsAt: Instant = b.startsAt): PlanSlot => ({ task_id: b.taskId!, block_id: b.id, starts_at: epochMillisToIso(startsAt), minutes: minutesOf(lengthOf(b)) });

/** The calendar as a plan, on `days` (all the week for null): done work included, so the plan is whole. */
export const calendarSlots = (w: PlanWorld, days: readonly string[] | null): PlanSlot[] =>
  w.tasks.filter((t) => !days || days.includes(dateOf(w, t.block.startsAt))).map((t) => slotFor(t.block));

/**
 * A new plan's slots. `copy`: what is still to do on those days, as it is now.
 * `left`: the same and every missed task, one after another in the free time from
 * now on, in the order they are planned. `empty`: none.
 */
export function startSlots(w: PlanWorld, kind: PlanStart, days: readonly string[] | null): PlanSlot[] {
  if (kind === 'empty') return [];
  const todo = w.tasks.filter((t) => t.state !== 'done');
  const on = (b: AgendaBlock): boolean => !days || days.includes(dateOf(w, b.startsAt));
  if (kind === 'copy') return todo.filter((t) => on(t.block)).map((t) => slotFor(t.block));
  const live = todo.filter((t) => t.state === 'live').map((t) => t.block);
  const busy: Interval[] = [...w.fixed, ...w.soft, ...live.map(spanOf), ...w.tasks.filter((t) => t.state === 'done').map((t) => spanOf(t.block))];
  const slots = live.filter(on).map((b) => slotFor(b));
  for (const { block, state } of todo) {
    if (state === 'live' || (state !== 'missed' && !on(block))) continue;
    const start = firstFree(w, w.now, minutesOf(lengthOf(block)), busy, daysLeft(w, days));
    if (start === null) continue;
    slots.push(slotFor(block, start));
    busy.push({ start, end: start + lengthOf(block) });
  }
  return slots.sort((a, b) => slotStart(a) - slotStart(b));
}

/** The first letter no plan of the week has; null once all twenty-six are taken. */
export const nextLetter = (plans: readonly AgendaPlan[]): string | null => [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find((l) => !plans.some((p) => p.letter === l)) ?? null;

// --- arranging a plan --------------------------------------------------------

/** `plan` with a task put at `startsAt`: its own slot moved, or a new one. A day it did not cover joins it. */
export function withTaskAt(w: PlanWorld, plan: AgendaPlan, put: { slot: number | null; taskId: string; blockId: string | null; startsAt: Instant; minutes: number }): Pick<AgendaPlan, 'slots' | 'dates'> {
  const slot: PlanSlot = { task_id: put.taskId, block_id: put.blockId, starts_at: epochMillisToIso(put.startsAt), minutes: minutesOf(put.minutes * MIN) };
  const slots = put.slot === null ? [...plan.slots, slot] : plan.slots.map((s, i) => (i === put.slot ? slot : s));
  const date = dateOf(w, put.startsAt);
  return { slots, dates: plan.dates.includes(date) ? plan.dates : [...plan.dates, date].sort() };
}
