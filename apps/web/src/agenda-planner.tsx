/**
 * The Agenda's plans, stepping back and in: the state behind the Plan button, and
 * everything it does. Three places to be:
 *
 *  - the calendar, as ever;
 *  - `open`: a step back, the week as one card among its saved alternates
 *    (components/AgendaPlans.tsx PlansOverview);
 *  - `look`: inside one of those alternates, full size. The calendar then shows
 *    where the plan would put things, and dragging arranges the PLAN: nothing on
 *    the real calendar moves until the plan is used.
 *
 * What a plan means is model/agenda-plans.ts; using one is ordinary block commands
 * plus a note on the plans of which days follow them, all taken back by one Undo.
 */
import { addDays, bucketDate, epochMillisToIso, initialSortOrder, sortOrderBetween, type Instant } from '@prisms/core';
import { newId, useAgendaPlans, useTaskLoggedMinutes, type Agenda, type AgendaBlock, type AgendaTask, type PrismsCommands } from '@prisms/ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';

import { weekdayLongOf, weekdayOf, weekStartOf } from './agenda-days';
import type { AgendaView } from './agenda-layout';
import { prefersReducedMotion } from './agenda-motion';
import {
  calendarSlots,
  daysLeft,
  followedOn,
  missedTasks,
  nextLetter,
  plansFor,
  plansInUse,
  plansNow,
  planUse,
  planWorld,
  projectPlan,
  startSlots,
  withTaskAt,
  type AgendaPlan,
  type PlacedTask,
  type PlanStart,
  type PlanWorld,
  type Projection,
} from './agenda-plans';
import { useLoneKey } from './lone-key';
import { takesTyping } from './type-to-capture';
import type { WeekFormat } from './week-format';

const MIN = 60_000;
/** The step back, and the step in (the mockup's). */
const OUT_MS = 420;
const IN_MS = 440;
const EASE = 'cubic-bezier(.2,.8,.2,1)';
/** One pinch is one step: the wheel events that carry on after it are not another. */
const PINCH_REST_MS = 700;

/** The plan a week follows before any is saved: the calendar as it is, plan A. */
const UNSAVED = '';

export interface PlanLook {
  plan: AgendaPlan;
  /** The one day looked at (from the Day view), or null for all the plan covers. */
  days: string[] | null;
  projection: Projection;
}

/** What the day columns need to draw a plan in place of the calendar. */
export interface PlanMarks {
  /** Blocks that change place in it. */
  moved: ReadonlySet<string>;
  /** Those that are over: faded, they are the same in every plan. */
  done: ReadonlySet<string>;
  /** Those that can be carried or stretched: the tasks still to come. */
  free: ReadonlySet<string>;
  /** Where the moved ones are now, by day: an empty dashed outline. */
  was: ReadonlyMap<string, readonly AgendaBlock[]>;
}

/**
 * Changes sent but not in the store yet. Using a plan is a dozen commands, and each
 * lands on its own: without this the calendar would show the old week again for a
 * moment, then the blocks one by one. An entry is let go as soon as the store has it.
 */
interface Ahead {
  at: ReadonlyMap<string, { startsAt: Instant; endsAt: Instant }>;
  gone: ReadonlySet<string>;
  made: readonly AgendaBlock[];
  plans: ReadonlyMap<string, Partial<AgendaPlan>>;
}
const NOTHING: Ahead = { at: new Map(), gone: new Set(), made: [], plans: new Map() };
/** A change the store never shows (it was refused) stops being shown here too. */
const AHEAD_MS = 8000;

const isEmpty = (a: Ahead): boolean => a.at.size === 0 && a.gone.size === 0 && a.made.length === 0 && a.plans.size === 0;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const holds = (p: AgendaPlan | undefined, change: Partial<AgendaPlan>): boolean => p !== undefined && Object.entries(change).every(([k, v]) => same(p[k as keyof AgendaPlan], v));

/** `a` without what the store has by now; `a` itself when it has nothing new. */
function stillAhead(a: Ahead, blocks: readonly AgendaBlock[], plans: readonly AgendaPlan[]): Ahead {
  if (isEmpty(a)) return a;
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const next: Ahead = {
    at: new Map([...a.at].filter(([id, t]) => { const b = byId.get(id); return b !== undefined && (b.startsAt !== t.startsAt || b.endsAt !== t.endsAt); })),
    gone: new Set([...a.gone].filter((id) => byId.has(id))),
    made: a.made.filter((b) => !byId.has(b.id)),
    plans: new Map([...a.plans].filter(([id, change]) => !holds(plans.find((p) => p.id === id), change))),
  };
  if (isEmpty(next)) return NOTHING;
  return next.at.size === a.at.size && next.gone.size === a.gone.size && next.made.length === a.made.length && next.plans.size === a.plans.size ? a : next;
}

export interface AgendaPlanner {
  /** The calendar's blocks, with what was just asked for already in place. */
  calendar: readonly AgendaBlock[];
  world: PlanWorld;
  /** The week's plans, as they stand; one unsaved plan A when none is saved. */
  plans: AgendaPlan[];
  /** The plans being followed on the days shown (one, or several in a mixed week). */
  inUse: AgendaPlan[];
  /** The one day planned for (the Day view), or null for the week. */
  scope: string[] | null;
  /** Work whose time went by undone, in minutes: missed blocks, and what is left of the sessions that did not finish. */
  behind: number;
  /** The blocks that is: the missed ones, and the sessions to carry on from. */
  notDone: AgendaBlock[];
  /** The plan a day follows, when the week follows more than one. */
  letterOn: (date: string) => string | null;
  open: boolean;
  look: PlanLook | null;
  marks: PlanMarks | null;
  /** The blocks to draw instead of the calendar's, while a plan is looked at. */
  blocks: AgendaBlock[] | null;
  /** …and the To schedule list that goes with them. */
  todo: AgendaTask[] | null;
  /** The plan whose name is being typed. */
  renaming: string | null;
  canAdd: boolean;
  toggle: () => void;
  stepBack: () => void;
  /** Back to the calendar, or into the plan `id`, from its card. */
  stepIn: (id?: string | null) => void;
  /** Leave whatever is open, with no motion (paging, the month). */
  leave: () => void;
  use: (id: string) => void;
  make: (kind: PlanStart) => void;
  startRename: (id: string) => void;
  rename: (id: string, name: string | null) => void;
  duplicate: (id: string) => void;
  moveEarlier: (id: string) => void;
  remove: (id: string) => void;
  /** Put a task at a time in the plan looked at. */
  put: (what: { key: string | null; taskId: string | null; title: string }, startsAt: Instant, ms: number) => void;
  /** Take a task out of the plan looked at. */
  takeOut: (key: string) => void;
}

const shrink = (card: DOMRect, sheet: DOMRect): string =>
  `translate(${card.left - sheet.left}px, ${card.top - sheet.top}px) scale(${card.width / sheet.width}, ${card.height / sheet.height})`;

export function useAgendaPlanner(input: {
  agenda: Agenda;
  now: Instant;
  tz: string;
  view: AgendaView;
  /** The first day the page shows (today in the month). */
  from: string;
  weekFormat: WeekFormat;
  snap: number;
  running: ReadonlySet<string>;
  commands: PrismsCommands;
  /** The calendar's own column (`.px-agenda-cal`). */
  calRef: RefObject<HTMLDivElement | null>;
  /** The month has no hours to step back from: open the week first, then call back. */
  openWeek: () => void;
  /** Read when something happens, not while rendering: they are the screen's latest. */
  ui: () => { toast: (message: ReactNode, undo?: () => void) => void; clock: (at: Instant) => string; range: (from: string, to: string) => string; recreate: (b: AgendaBlock, id: string) => void };
  /** Anything else open steps aside (a block's card, the fill, a draft). */
  onStep: () => void;
}): AgendaPlanner {
  const { agenda, now, tz, view, from, weekFormat, snap, running, commands, calRef } = input;
  const latest = useRef(input);
  latest.current = input;

  const saved = useAgendaPlans();
  /** Plans made here a moment ago, until the store has them. */
  const [fresh, setFresh] = useState<AgendaPlan[]>([]);
  // …and no longer: a copy kept here would bring back a plan deleted on another device
  useEffect(() => setFresh((f) => (f.some((p) => saved.some((s) => s.id === p.id)) ? f.filter((p) => !saved.some((s) => s.id === p.id)) : f)), [saved]);
  const [ahead, setAhead] = useState<Ahead>(NOTHING);
  useEffect(() => setAhead((a) => stillAhead(a, agenda.blocks, saved)), [agenda.blocks, saved, ahead]);
  useEffect(() => {
    if (isEmpty(ahead)) return undefined;
    const timer = window.setTimeout(() => setAhead(NOTHING), AHEAD_MS);
    return () => window.clearTimeout(timer);
  }, [ahead]);
  const known = useMemo(
    () =>
      [...saved, ...fresh.filter((f) => !saved.some((s) => s.id === f.id))]
        .map((p) => (ahead.plans.has(p.id) ? { ...p, ...ahead.plans.get(p.id) } : p))
        .sort((a, b) => (a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : 0)),
    [saved, fresh, ahead.plans],
  );
  const calendar = useMemo<readonly AgendaBlock[]>(() => {
    if (ahead.at.size === 0 && ahead.gone.size === 0 && ahead.made.length === 0) return agenda.blocks;
    const here = new Set(agenda.blocks.map((b) => b.id));
    return [
      ...agenda.blocks.filter((b) => !ahead.gone.has(b.id)).map((b) => (ahead.at.has(b.id) ? { ...b, ...ahead.at.get(b.id)! } : b)),
      ...ahead.made.filter((b) => !here.has(b.id)),
    ];
  }, [agenda.blocks, ahead]);

  const first = weekStartOf(from, weekFormat);
  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(first, i)), [first]);
  const scope = useMemo(() => (view === 'day' ? [from] : null), [view, from]);
  const logged = useTaskLoggedMinutes();
  const world = useMemo(
    () => planWorld({ blocks: calendar, tasks: agenda.allTasks, entries: agenda.entries, logged, running, now, tz, days: week, windows: agenda.input.windows, snapMin: snap }),
    [calendar, agenda.allTasks, agenda.entries, logged, agenda.input.windows, running, now, tz, week, snap],
  );
  const ofWeek = useMemo(() => plansFor(known, week), [known, week]);
  const plans = useMemo<AgendaPlan[]>(
    () => (ofWeek.length > 0 ? plansNow(world, ofWeek) : [{ id: UNSAVED, letter: 'A', name: 'Plan A', dates: week, activeOn: week, slots: [], sortOrder: '' }]),
    [ofWeek, world, week],
  );
  const inUse = useMemo(() => {
    const now_ = plansInUse(world, plans, scope);
    if (now_.length > 0) return now_;
    const last = followedOn(plans, scope?.[0] ?? week.at(-1)!); // all behind us: what it followed at the end
    return last ? [last] : [];
  }, [world, plans, scope, week]);
  const mixed = useMemo(() => plansInUse(world, plans).length > 1, [world, plans]);
  const letterOn = useCallback((date: string) => (mixed && week.includes(date) ? (followedOn(plans, date)?.letter ?? null) : null), [mixed, week, plans]);
  const notDone = useMemo(() => [...missedTasks(world), ...[...world.left.values()].map((l) => l.block)], [world]);
  const behind = useMemo(
    () => Math.round(missedTasks(world).reduce((sum, b) => sum + (b.endsAt - b.startsAt), 0) / MIN) + [...world.left.values()].reduce((sum, l) => sum + l.minutes, 0),
    [world],
  );

  const [open, setOpen] = useState(false);
  const [looking, setLooking] = useState<{ id: string; days: string[] | null; week: string } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const look = useMemo<PlanLook | null>(() => {
    if (!looking || looking.week !== first || view === 'month') return null;
    const plan = plans.find((p) => p.id === looking.id);
    return plan ? { plan, days: looking.days, projection: projectPlan(world, plan, looking.days) } : null;
  }, [looking, first, view, plans, world]);

  const blocks = useMemo<AgendaBlock[] | null>(() => {
    if (!look) return null;
    const { placed, out } = look.projection;
    const at = new Map(placed.map((p) => [p.key, p]));
    const gone = new Set(out.map((b) => b.id));
    const kept = calendar
      .filter((b) => b.status === 'committed' && !gone.has(b.id))
      .map((b) => {
        const p = at.get(b.id);
        return p && (p.startsAt !== b.startsAt || p.endsAt !== b.endsAt) ? { ...b, startsAt: p.startsAt, endsAt: p.endsAt } : b;
      });
    return [...kept, ...placed.filter((p) => p.block === null).map(blockToCome)];
  }, [look, calendar]);
  const marks = useMemo<PlanMarks | null>(() => {
    if (!look) return null;
    const was = new Map<string, AgendaBlock[]>();
    for (const p of look.projection.moved) {
      if (!p.block) continue;
      const date = dayOf(p.block.startsAt, tz);
      was.set(date, [...(was.get(date) ?? []), p.block]);
    }
    return {
      moved: new Set(look.projection.moved.map((p) => p.key)),
      done: new Set(look.projection.placed.filter((p) => p.state === 'done' || p.state === 'worked').map((p) => p.key)),
      free: new Set(look.projection.placed.filter((p) => p.state === 'next' || p.state === 'missed').map((p) => p.key)),
      was,
    };
  }, [look, tz]);
  const todo = useMemo<AgendaTask[] | null>(() => {
    if (!look) return null;
    const placed = new Set(look.projection.placed.filter((p) => p.state !== 'worked').map((p) => p.taskId));
    const out = new Set(look.projection.out.map((b) => b.taskId));
    return agenda.allTasks
      .filter((t) => !placed.has(t.task.id) && (!t.scheduled || out.has(t.task.id) || world.left.has(t.task.id)))
      // the rest of a task that was worked on is as long as what is left of it
      .map((t) => {
        const rest = world.left.get(t.task.id);
        return rest ? { ...t, schedulable: { ...t.schedulable, estimateMinutes: rest.minutes } } : t;
      });
  }, [look, agenda.allTasks, world]);

  // --- the motion -----------------------------------------------------------
  /** Measured before the change, played once it is on screen (the mockup's zoom). */
  const zoom = useRef<{ out: string } | { in: DOMRect | null } | null>(null);
  const sheet = (): HTMLElement | null => calRef.current?.querySelector<HTMLElement>('.px-cal-rows') ?? null;
  const cardBox = (id: string | null): HTMLElement | null => {
    const cards = [...(calRef.current?.querySelectorAll<HTMLElement>('[data-plan-card]') ?? [])];
    return cards.find((c) => c.dataset.planCard === id) ?? cards.find((c) => c.dataset.use === 'true') ?? null;
  };
  const bodyRect = (card: HTMLElement | null): DOMRect | null => (card?.querySelector<HTMLElement>('.px-pl-card-b') ?? card)?.getBoundingClientRect() ?? null;
  useLayoutEffect(() => {
    const z = zoom.current;
    zoom.current = null;
    const el = sheet();
    if (!z || !el || prefersReducedMotion() || typeof el.animate !== 'function') return;
    const S = el.getBoundingClientRect();
    if (S.width === 0 || S.height === 0) return;
    if ('in' in z) {
      if (!z.in) return;
      el.animate(
        [{ transformOrigin: '0 0', transform: shrink(z.in, S), opacity: 0.25 }, { opacity: 1, offset: 0.4 }, { transformOrigin: '0 0', transform: 'none', opacity: 1 }],
        { duration: IN_MS, easing: EASE },
      );
      return;
    }
    const mine = cardBox(z.out);
    const C = bodyRect(mine);
    if (!C) return;
    el.animate(
      [{ transformOrigin: '0 0', transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.45 }, { transformOrigin: '0 0', transform: shrink(C, S), opacity: 0 }],
      { duration: OUT_MS, easing: EASE },
    );
    calRef.current?.querySelectorAll<HTMLElement>('.px-pl-card').forEach((c, i) =>
      c.animate(c === mine ? [{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], {
        duration: OUT_MS,
        delay: c === mine ? 0 : 60 + i * 35,
        easing: EASE,
        fill: 'backwards',
      }),
    );
  }, [open, looking]);

  const stepBack = () => {
    const left = daysLeft(world, scope);
    if (left.length === 0) {
      input.ui().toast(scope ? `${weekdayLongOf(scope[0]!)} has passed` : 'That week has passed');
      return;
    }
    input.onStep();
    zoom.current = { out: look?.plan.id ?? '' };
    setLooking(null);
    setRenaming(null);
    setOpen(true);
  };
  const stepIn = (id: string | null = null) => {
    input.onStep();
    zoom.current = { in: open ? bodyRect(cardBox(id)) : null };
    setLooking(id === null || !plans.some((p) => p.id === id) ? null : { id, days: scope, week: first });
    setRenaming(null);
    setOpen(false);
  };
  const leave = () => {
    zoom.current = null;
    setLooking(null);
    setRenaming(null);
    setOpen(false);
  };
  // from the month, the week opens first
  const [openNext, setOpenNext] = useState(false);
  useEffect(() => {
    if (!openNext || view === 'month') return;
    setOpenNext(false);
    stepBack();
    // (once the grid is back)
  }, [openNext, view]);
  const toggle = () => {
    if (view === 'month') {
      setOpenNext(true);
      input.openWeek();
    } else if (open) stepIn();
    else stepBack();
  };
  // paged to a week with no day left to plan: nothing to step back to
  const over = daysLeft(world, scope).length === 0;
  useEffect(() => {
    if (open && (over || view === 'month')) leave();
  }, [open, over, view]);

  // --- saving ---------------------------------------------------------------
  const remember = (p: AgendaPlan) => setFresh((f) => [...f.filter((x) => x.id !== p.id), p]);
  const forget = (id: string) => setFresh((f) => f.filter((x) => x.id !== id));
  const save = (p: Omit<AgendaPlan, 'id'>): AgendaPlan => {
    const made = { ...p, id: newId() };
    remember(made);
    void commands.createPlan(made);
    return made;
  };
  /** The first plan saved for a week makes the calendar itself plan A, so there is a way back. */
  const saveMain = (name = 'Plan A'): AgendaPlan => save({ letter: 'A', name, dates: week, activeOn: week, slots: calendarSlots(world, null), sortOrder: initialSortOrder() });
  const drop = (id: string) => {
    forget(id);
    void commands.deletePlan(id);
  };
  const patch = (id: string, change: Parameters<PrismsCommands['updatePlan']>[1]) => {
    setAhead((a) => ({ ...a, plans: new Map(a.plans).set(id, { ...a.plans.get(id), ...(change as Partial<AgendaPlan>) }) }));
    void commands.updatePlan(id, change);
  };

  const make = (kind: PlanStart) => {
    const main = ofWeek.length === 0 ? saveMain() : null;
    const all = main ? [main] : ofWeek;
    const letter = nextLetter(all);
    if (!letter) return;
    const made = save({ letter, name: `Plan ${letter}`, dates: scope ?? week, activeOn: [], slots: startSlots(world, kind, scope), sortOrder: sortOrderBetween(all.at(-1)!.sortOrder, null) });
    input.onStep();
    zoom.current = { in: bodyRect(calRef.current?.querySelector<HTMLElement>('[data-plan-new]') ?? null) };
    setLooking({ id: made.id, days: scope, week: first });
    setRenaming(made.id);
    setOpen(false);
    input.ui().toast(<><b>Plan {letter}</b> saved. Drag blocks to arrange it.</>, () => {
      drop(made.id);
      if (main) drop(main.id);
      setLooking((l) => (l?.id === made.id ? null : l));
      setRenaming(null);
    });
  };
  const rename = (id: string, name: string | null) => {
    setRenaming(null);
    const next = name?.trim().slice(0, 60);
    if (!next || plans.find((p) => p.id === id)?.name === next) return;
    if (id === UNSAVED) saveMain(next);
    else patch(id, { name: next });
  };
  const duplicate = (id: string) => {
    const main = ofWeek.length === 0 ? saveMain() : null;
    const all = main ? [main] : ofWeek;
    const of = main ?? plans.find((p) => p.id === id);
    const letter = nextLetter(all);
    if (!of || !letter) return;
    save({ letter, name: `${of.name.slice(0, 55)} copy`, dates: of.dates, activeOn: [], slots: of.slots.map((s) => ({ task_id: s.task_id, block_id: s.block_id, starts_at: s.starts_at, minutes: s.minutes })), sortOrder: sortOrderBetween(all.at(-1)!.sortOrder, null) });
  };
  const moveEarlier = (id: string) => {
    const i = ofWeek.findIndex((p) => p.id === id);
    if (i < 1) return;
    patch(id, { sortOrder: sortOrderBetween(ofWeek[i - 2]?.sortOrder ?? null, ofWeek[i - 1]!.sortOrder) });
  };
  const remove = (id: string) => {
    const p = plans.find((x) => x.id === id);
    if (!p || p.activeOn.length > 0) return; // one being followed stays
    drop(id);
    input.ui().toast(<><b>{p.name}</b> deleted</>, () => {
      save(p); // a new row: a deleted one stays deleted
    });
  };

  const use = (id: string) => {
    const days = look ? look.days : scope;
    const u = planUse(world, ofWeek, id, days, newId);
    const plan = plans.find((p) => p.id === id);
    if (!u || !plan) return;
    const before = u.plans.map((c) => known.find((p) => p.id === c.id)!);
    const { clock, range, toast, recreate } = input.ui();
    const come = (c: (typeof u.creates)[number]): AgendaBlock => ({ ...blockToCome({ key: c.id, taskId: c.taskId, title: c.title, startsAt: c.startsAt, endsAt: c.endsAt }), done: false, note: c.like?.note ?? '', blocksOthers: c.like?.blocksOthers ?? false });
    setAhead((a) => ({ ...a, at: new Map(u.moves.map((m) => [m.block.id, { startsAt: m.startsAt, endsAt: m.endsAt }])), gone: new Set(u.removes.map((b) => b.id)), made: u.creates.map(come) }));
    for (const m of u.moves) void commands.moveBlock(m.block.id, epochMillisToIso(m.startsAt), epochMillisToIso(m.endsAt));
    for (const c of u.creates) void commands.createBlock({ id: c.id, taskId: c.taskId, startsAt: epochMillisToIso(c.startsAt), endsAt: epochMillisToIso(c.endsAt), ...(c.like?.note ? { note: c.like.note } : null), ...(c.like?.blocksOthers ? { blocksOthers: true } : null) });
    for (const b of u.removes) void commands.deleteBlock(b.id);
    for (const { id: pid, ...change } of u.plans) patch(pid, change);
    if (open) zoom.current = { in: bodyRect(cardBox(id)) };
    setLooking(null);
    setRenaming(null);
    setOpen(false);
    const on = u.days.length === 1 ? `${weekdayLongOf(u.days[0]!)} is on Plan ${plan.letter}` : week.includes(world.today) ? `On Plan ${plan.letter} from ${clock(now)}` : `${range(week[0]!, week.at(-1)!)} is on Plan ${plan.letter}`;
    toast(`${on}${u.removes.length > 0 ? ` · ${u.removes.length} unscheduled` : ''}`, () => {
      const back = u.removes.map((b) => ({ ...b, id: newId() })); // new blocks: a deleted one stays deleted
      setAhead((a) => ({ ...a, at: new Map(u.moves.map((m) => [m.block.id, { startsAt: m.block.startsAt, endsAt: m.block.endsAt }])), gone: new Set(u.creates.map((c) => c.id)), made: back }));
      for (const m of u.moves) void commands.moveBlock(m.block.id, epochMillisToIso(m.block.startsAt), epochMillisToIso(m.block.endsAt));
      for (const c of u.creates) void commands.deleteBlock(c.id);
      for (const b of back) recreate(b, b.id);
      for (const p of before) patch(p.id, { activeOn: p.activeOn, slots: p.slots });
    });
  };

  // --- arranging the plan looked at -----------------------------------------
  const put: AgendaPlanner['put'] = (what, startsAt, ms) => {
    if (!look) return;
    const { toast, clock } = input.ui();
    const { plan, projection, days } = look;
    if (startsAt < now) {
      toast('That time has passed');
      return;
    }
    const placed: PlacedTask | undefined = what.key === null ? undefined : projection.placed.find((p) => p.key === what.key);
    const taskId = placed?.taskId ?? what.taskId;
    if (!taskId) return;
    // a task the plan has but found no room for keeps that slot; one it leaves out keeps its block
    const waiting = projection.unplaced.find((i) => plan.slots[i]?.task_id === taskId);
    const block = placed ? placed.block : projection.out.find((b) => b.taskId === taskId);
    const change = withTaskAt(world, plan, { slot: placed ? placed.slot : (waiting ?? null), taskId, blockId: block?.id ?? null, startsAt, minutes: ms / MIN });
    patch(plan.id, change);
    const date = dayOf(startsAt, tz);
    if (days && !days.includes(date)) setLooking((l) => l && { ...l, days: [...days, date].sort() });
    toast(<><b>{what.title}</b> is {weekdayOf(date)} {clock(startsAt)} in Plan {plan.letter}</>, () => patch(plan.id, { slots: plan.slots, dates: plan.dates }));
  };
  const takeOut = (key: string) => {
    if (!look) return;
    const { plan, projection } = look;
    const p = projection.placed.find((x) => x.key === key);
    if (!p || p.slot === null) return;
    patch(plan.id, { slots: plan.slots.filter((_, i) => i !== p.slot) });
    input.ui().toast(<><b>{p.title}</b> is out of Plan {plan.letter}</>, () => patch(plan.id, { slots: plan.slots }));
  };

  // --- the keyboard, and the pinch ------------------------------------------
  const act = useRef({ toggle, stepBack, stepIn, open, looking: look !== null });
  act.current = { toggle, stepBack, stepIn, open, looking: look !== null };
  useLoneKey('p', () => act.current.toggle());
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { open: isOpen, looking: isLooking, stepIn: back } = act.current;
      if (e.key !== 'Escape' || e.defaultPrevented || (!isOpen && !isLooking)) return;
      if (takesTyping(document.activeElement) || document.body.classList.contains('px-carrying') || document.querySelector('[aria-modal="true"]')) return;
      back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    const el = calRef.current;
    if (!el) return undefined;
    let last = -Infinity;
    // (a trackpad's pinch arrives as a wheel with Ctrl held)
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.deltaY === 0) return;
      const resting = e.timeStamp - last < PINCH_REST_MS;
      const { open: isOpen, stepBack: out, stepIn: back } = act.current;
      const card = isOpen && e.target instanceof Element ? e.target.closest<HTMLElement>('[data-plan-card]') : null;
      const step = e.deltaY > 0 ? (isOpen ? null : out) : card ? () => back(card.dataset.use === 'true' ? null : (card.dataset.planCard ?? null)) : null;
      if (!resting && !step) return;
      e.preventDefault();
      if (resting || !step) return;
      last = e.timeStamp;
      step();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [calRef]);

  return {
    calendar,
    world,
    plans,
    inUse,
    scope,
    behind,
    notDone,
    letterOn,
    open,
    look,
    marks,
    blocks,
    todo,
    renaming,
    canAdd: nextLetter(plans) !== null,
    toggle,
    stepBack,
    stepIn,
    leave,
    use,
    make,
    startRename: setRenaming,
    rename,
    duplicate,
    moveEarlier,
    remove,
    put,
    takeOut,
  };
}

const dayOf = (at: Instant, tz: string): string => bucketDate(at, 0, tz);

/** A task the plan adds, drawn as the block it will be. */
const blockToCome = (p: Pick<PlacedTask, 'key' | 'taskId' | 'title' | 'startsAt' | 'endsAt'>): AgendaBlock => ({
  id: p.key,
  taskId: p.taskId,
  blockKind: 'task',
  title: p.title,
  note: '',
  blocksOthers: false,
  plannedMinutes: null,
  allDay: false,
  startsAt: p.startsAt,
  endsAt: p.endsAt,
  status: 'committed',
  anchored: false,
  justified: true,
  suggestionReason: null,
  superseded: false,
  madeAt: null,
  provenance: { source_kind: 'user', source_id: null, source_detail: {}, created_by_command_id: null, last_modified_by_command_id: null },
});
