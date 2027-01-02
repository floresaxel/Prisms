/**
 * My Day, "The door": what you are clocked in to takes a whole side of the page, and the
 * day's itinerary stands beside it. In the Journal's frame (Layout `frame`): the door and
 * the habits are on the grey ground, the itinerary is on the white sheet.
 *
 *   • The door (DayDoor): the running task, filling as its time is used, with every step on
 *     it. The habits are under it. The top bar's own timer stays away here (App.tsx).
 *   • The itinerary (DayNext): the day's stops in order with their weather, the free time
 *     between them, and how much of the day is free before you stop.
 *   • Two sides that fold to a slim strip, both folded at first (useDaySides): today's
 *     agenda at its left (DayAgenda), and what Could be added at its right (DayCould). A
 *     free stretch's Fill lists what fits in it there.
 *   • To decide (DayAsk), one question at a time, at the itinerary's foot.
 *   • The forecast (DayForecast) in the top bar, with Focus time and Block time.
 *
 * Tasks for today are those due by today or picked for it: a pick is kept on the task
 * (`attributes.my_day`), so its due date stays what it was. The rules are in myday-door.ts
 * and myday-page.ts, the data in useMyDay.ts, the weather in useWeather.ts, what a press
 * does in useDayActions.ts and what the pointer carries in useDayDrag.ts.
 *
 * Keys: A and C fold the sides, F and B start focus time and blocked time, N a new task;
 * in Could be added, the arrows pick a row and S, D, T, M, P and Enter act on it.
 *
 * Load-bearing testids: day-toast, day-undo, day-focus-time, day-block-time, day-error; the
 * rest are listed in the components.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';

import { asEpochMillis, isoToEpochMillis, MAX_OPEN_TIMERS, type Instant, type Node, type Place } from '@prisms/core';
import { Ic, useActivityInbox, useCommands, useIsHydrated, useLongSessions, usePromoteTargets, useReviewInbox, useUserSettings, type CommandContext } from '@prisms/ui';

import { AGENDA_VIEW_KEY } from '../agenda-view-key';
import { ON_BREAK_TITLE } from '../break';
import { useClockFormatPref } from '../clock-format';
import { CompleteInboxDialog } from '../components/CompleteInbox';
import { DayAgenda, type Draft } from '../components/DayAgenda';
import { DayAsk, questionsOf } from '../components/DayAsk';
import { DayCapture } from '../components/DayCapture';
import { DayMake, DayStopCard, lengthText } from '../components/DayCards';
import { DayCould } from '../components/DayCould';
import { DayDoor } from '../components/DayDoor';
import { DayHabits } from '../components/DayHabits';
import { DayNext, DaySpare } from '../components/DayNext';
import { DayForecast } from '../components/DayWeather';
import { GlassToast } from '../components/GlassToast';
import { PageActions, PageHead } from '../components/PageHead';
import { useTaskDetail } from '../components/TaskDetail';
import { useTimers } from '../components/Timers';
import { useDayActions } from '../components/useDayActions';
import { useDayDrag } from '../components/useDayDrag';
import { useDaySides } from '../components/useDaySides';
import { useMigrateLocalPins } from '../components/useMigrateLocalPins';
import { useMyDay } from '../components/useMyDay';
import { useNewProject } from '../components/useNewProject';
import { useForecasts, useWeatherPrefs } from '../components/useWeather';
import { zoneForPlace } from '../locate';
import { COULD_LISTS, couldRows, dayHours, doorLayout, firstOf, fitsGap, freeGaps, proposeAt, slotFor as slotIn, whereOf, type DayStop, type Side, type Where } from '../myday-door';
import { isDayListKey, sessionDay, type DayListKey, type DayTask, type Span } from '../myday-page';
import { useProjectPickGroups } from '../project-pick-groups';
import { shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import { describeTimezone, deviceTimezone } from '../timezones';
import { keysTaken, takesTyping } from '../type-to-capture';
import { useMeasuredLayout } from '../use-measured-width';
import { weatherOver } from '../weather';

const LIMIT_TITLE = `${MAX_OPEN_TIMERS} timers are already running. Stop one first`;
/** How long a toast offers Undo. */
const UNDO_MS = 6000;
const TOAST_MS = 3500;
/** Shorter than this, a free stretch is not named between the stops. */
const GAP_SHOWN = 15;
/** The least that still holds a task. */
const GAP_LEAST = 5;
/** As many places as the server answers for at once. */
const PLACES_MAX = 12;
/** What the header's buttons propose. */
const WANT = { focus: 60, event: 30 } as const;

const LIST_KEY = 'prisms.myday.tab';
/** The list last picked, remembered per device. */
function savedList(): DayListKey {
  try {
    const v = localStorage.getItem(LIST_KEY);
    return isDayListKey(v) ? v : 'today';
  } catch {
    return 'today';
  }
}

/** The minute, on the minute. */
function useMinute(): Instant {
  const [now, setNow] = useState<Instant>(() => asEpochMillis(Date.now()));
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    const tick = () => setNow(asEpochMillis(Date.now()));
    const first = setTimeout(() => {
      tick();
      interval = setInterval(tick, 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      clearTimeout(first);
      if (interval !== undefined) clearInterval(interval);
    };
  }, []);
  return now;
}

type Command = 'run' | 'check' | 'today' | 'tomorrow' | 'pin' | 'open' | 'add' | 'up' | 'down' | 'day' | 'could' | 'focus' | 'block';
const KEY_CMD: Record<string, Command> = { s: 'run', d: 'check', t: 'today', m: 'tomorrow', p: 'pin', n: 'add', k: 'up', j: 'down', a: 'day', c: 'could', f: 'focus', b: 'block', ArrowUp: 'up', ArrowDown: 'down', Enter: 'open' };

/** The screen's shortcuts, while no field, menu or dialog has the keyboard. Escape shuts what is open. */
function useDayKeys(run: (cmd: Command) => void, shut: () => void): void {
  const latest = useRef({ run, shut });
  latest.current = { run, shut };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      const cmd = KEY_CMD[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if ((!cmd && e.key !== 'Escape') || keysTaken(e.target) || takesTyping(document.activeElement)) return;
      if (!cmd) return latest.current.shut();
      if (e.repeat && cmd !== 'up' && cmd !== 'down') return;
      // Enter on something that is pressed with it is its own
      if (cmd === 'open' && e.target instanceof Element && e.target.closest('button, a, [role="button"]')) return;
      e.preventDefault();
      latest.current.run(cmd);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Point at a stop, its block or its mark on the strip, and all of them light up. */
function useTwins(root: RefObject<HTMLElement | null>): (e: ReactPointerEvent<HTMLElement>) => void {
  const lit = useRef<string | null>(null);
  return useCallback(
    (e) => {
      const id = (e.type !== 'pointerleave' && e.target instanceof Element ? e.target.closest<HTMLElement>('[data-stop]')?.dataset.stop : null) ?? null;
      if (id === lit.current) return;
      lit.current = id;
      root.current?.querySelectorAll('[data-lit]').forEach((el) => el.removeAttribute('data-lit'));
      if (id) root.current?.querySelectorAll(`[data-stop="${id}"]`).forEach((el) => el.setAttribute('data-lit', ''));
    },
    [root],
  );
}

/** Where a card hangs: found again each time it is placed, so it follows what it is about. */
const anchorAt = (find: () => HTMLElement | null): RefObject<HTMLElement | null> => ({
  get current() {
    return find();
  },
  set current(_el) {
    /* it is always looked up */
  },
});

export function MyDay({ ctx, onNavigate }: { ctx: CommandContext; onNavigate?: (href: string) => void }) {
  const [viewRef, layout] = useMeasuredLayout(doorLayout);
  const now = useMinute();
  const format = useClockFormatPref();
  const hydrated = useIsHydrated();
  const commands = useCommands(ctx);
  const detail = useTaskDetail();
  const timersApi = useTimers();
  const brk = timersApi.activeBreak;
  const day = useMyDay(now, brk);
  const { facts, clock, at, stop, setStop, all, timers, lists, stops, ahead, missed, taken, sessions } = day;
  const { tree } = facts;
  /** Why nothing can be started right now (a break, or the timer limit), or null. */
  const lock = brk ? ON_BREAK_TITLE : timers.length >= MAX_OPEN_TIMERS ? LIMIT_TITLE : null;
  // pins live on the task (attributes.myday_pins), so they follow you to every device
  useMigrateLocalPins(hydrated, tree, commands);

  const [sides, setSide] = useDaySides(layout.tight);
  const [list, setList] = useState<DayListKey>(savedList);
  const [fill, setFill] = useState<Span | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  /** The timer brought to the front, for as long as no other one starts. */
  const [front, setFront] = useState<{ id: string; of: string } | null>(null);
  /** The stop whose card is open, and which of its two places it was opened from. */
  const [card, setCard] = useState<{ id: string; on: 'hours' | 'next' } | null>(null);
  const [draft, setDraft] = useState<(Draft & { sized: boolean }) | null>(null);
  const [completing, setCompleting] = useState<Node | null>(null); // the capture whose "complete" dialog is open
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: ReactNode; undo?: () => void } | null>(null);
  useEffect(() => {
    if (!toast) return undefined;
    const t = window.setTimeout(() => setToast(null), toast.undo ? UNDO_MS : TOAST_MS);
    return () => window.clearTimeout(t);
  }, [toast]);
  const attempt = useCallback((run: Promise<unknown>) => {
    setError(null);
    run.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  const toggle = useCallback((id: string) => {
    setPicked((p) => (p === null ? p : id));
    setOpenId((o) => (o === id ? null : id));
  }, []);

  const captures = useActivityInbox();
  const act = useDayActions(
    { day, captures, commands, timers: timersApi, detail, format },
    {
      attempt,
      toggle,
      say: (message, undo) => setToast({ message, undo }),
      shut: (id) => setOpenId((o) => (o === id ? null : o)),
      complete: setCompleting,
    },
  );
  const pickGroups = useProjectPickGroups(usePromoteTargets());
  const newProject = useNewProject(commands);

  // ── the weather ──
  const { weatherLocation: home, timezone, timezoneFollowDevice } = useUserSettings();
  const prefs = useWeatherPrefs();
  const places = useMemo(() => {
    const found = new Map<string, Place>();
    const add = (p: Place | null | undefined) => {
      if (p && !found.has(p.label)) found.set(p.label, p);
    };
    for (const s of stops) add(s.where?.spot);
    for (const t of all.values()) add(whereOf(t.task)?.spot);
    return [...found.values()];
  }, [stops, all]);
  const asked = useMemo(() => [...(home ? [home] : []), ...places].slice(0, PLACES_MAX), [home, places]);
  const recent = useMemo(() => [...places.slice(0, 5), ...(home && !places.some((p) => p.label === home.label) ? [home] : [])], [places, home]);
  const forecastOf = useForecasts(asked);
  const forecast = forecastOf(home);
  /** Where you are, and the account's timezone with it. */
  const setHome = async (place: Place | null, placeZone: string | null | undefined) => {
    await commands.updateSettings({ weather_location: place });
    const zone = place && zoneForPlace(placeZone ?? forecastOf(place)?.timezone, deviceTimezone(), timezone);
    if (!zone) return;
    const letGo = timezoneFollowDevice && !zone.follows;
    if (letGo) await commands.updateSettings({ timezone_follow_device: false });
    await commands.changeTimezone({ from: timezone, to: zone.to, cause: 'manual' });
    setToast({ message: `Timezone changed to ${describeTimezone(zone.to).place}${letGo ? '. It no longer follows this device.' : ''}` });
  };
  /** Over a stretch of the day, where something is; at home when it is nowhere in particular. Words with no spot say nothing. */
  const weatherFor = useCallback(
    (where: Where | null, span: Span) => weatherOver(where ? forecastOf(where.spot) : forecast, clock.at(span.from), clock.at(span.to), prefs),
    [forecastOf, forecast, clock, prefs],
  );

  // ── the free time, and what could go in it ──
  const free = useMemo(() => freeGaps(taken, at, stop, GAP_LEAST), [taken, at, stop]);
  const named = useMemo(() => (hydrated ? free.filter((g) => g.to - g.from >= GAP_SHOWN) : []), [hydrated, free]);
  // the gap being filled moves on with the clock, and shrinks as it is filled
  const filling = fill ? (free.find((g) => g.to === fill.to || (g.from < fill.to && g.to > fill.from)) ?? null) : null;
  const slotOf = useCallback(
    (t: DayTask) => {
      const where = whereOf(t.task);
      const fair = where?.spot
        ? (from: number, to: number) => {
            const w = weatherFor(where, { from, to });
            return w !== null && !w.rainy && !w.windy;
          }
        : undefined;
      return slotIn(t, filling ? [filling] : free, fair);
    },
    [free, filling, weatherFor],
  );
  const pickList = useCallback((next: DayListKey) => {
    setList(next);
    setFill(null);
    setOpenId(null);
    setPicked(null);
    try {
      localStorage.setItem(LIST_KEY, next);
    } catch {
      /* the choice is remembered best-effort */
    }
  }, []);
  const rowsIn = useMemo(() => new Map(COULD_LISTS.map((key) => [key, couldRows(key, all, lists)])), [all, lists]);
  // by priority only says something once a decision board does
  const listMenu = useMemo(
    () => COULD_LISTS.filter((key) => key !== 'priority' || lists.options.some((o) => o.key === 'priority')).map((key) => ({ key, count: key === 'done' ? day.done.length : rowsIn.get(key)!.length })),
    [lists, rowsIn, day.done],
  );
  const rows = useMemo(() => (filling ? fitsGap(all, filling) : rowsIn.get(list)!), [filling, all, rowsIn, list]);
  const waiting = rowsIn.get('today')!.length;
  /** What can still be given a time, for the cards to offer. */
  const loose = rowsIn.get('available')!;
  const noteOf = useCallback(
    (t: DayTask): string | null => {
      if (t.blocked) return t.blockedBy;
      const n = list === 'bottlenecks' ? (day.holds.get(t.id) ?? 0) : 0;
      return n > 0 ? tr(`holds up ${n} ${n === 1 ? 'task' : 'tasks'}`) : null;
    },
    [list, day.holds],
  );

  // ── now ──
  const newest = timers.at(-1) ?? null;
  const lead = (front && newest?.entry.id === front.of && timers.find((t) => t.entry.id === front.id)) || newest;
  const onLead = useCallback((id: string) => setFront(newest && { id, of: newest.entry.id }), [newest]);
  const startOf = useCallback(
    (s: DayStop): DayTask | null => {
      for (const id of s.open) {
        const t = all.get(id);
        if (t && !t.blocked && !t.capture) return t;
      }
      return null;
    },
    [all],
  );
  const next = ahead.map(startOf).find((t) => t !== null) ?? null;
  const fixed = ahead.find((s) => s.kind === 'event' && s.from > at) ?? null;
  const worked = useMemo(() => new Set(sessions.flatMap((s) => s.taskId ?? [])), [sessions]);
  const leftOf = useCallback(
    (id: string) => {
      const t = all.get(id);
      return t ? lengthText(t) : '';
    },
    [all],
  );
  /** A task in focus time: done from the session it is in. */
  const checkHeld = useCallback(
    ({ id, done }: { id: string; done: boolean }) => {
      if (done) return act.reopen(id);
      const timer = timers.find((x) => x.entry.task_id === id);
      if (timer) return act.finish(timer);
      const t = all.get(id);
      if (!t) return;
      if (t.capture) setCard(null); // it asks for a project first, in a dialog of its own
      act.check(t);
    },
    [act, timers, all],
  );

  // ── the hours ──
  const scroller = useRef<HTMLElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLElement>(null);
  const nextBox = useRef<HTMLElement>(null);
  const suggested = useMemo(() => day.suggested.flatMap((s) => (tree.byId.get(s.taskId) ? [{ ...s, title: tree.byId.get(s.taskId)!.title }] : [])), [day.suggested, tree]);
  const hours = useMemo(() => dayHours({ clock, now: at, stop, spans: [...stops, ...day.runs, ...sessions, ...suggested.map((s) => s.span)] }), [clock, at, stop, stops, day.runs, sessions, suggested]);
  /** When a card last closed: the press that closed it does nothing else on the hours. */
  const closedAt = useRef(-1);
  const closing = useCallback((e: { timeStamp: number }) => closedAt.current >= e.timeStamp, []);
  const closeCards = useCallback(() => {
    closedAt.current = performance.now();
    setCard(null);
    setDraft(null);
  }, []);
  const openCard = useCallback((id: string, on: 'hours' | 'next') => {
    setDraft(null);
    setCard((c) => (c?.id === id ? null : { id, on }));
  }, []);
  const openOnHours = useCallback((id: string) => openCard(id, 'hours'), [openCard]);
  const openInNext = useCallback((id: string) => openCard(id, 'next'), [openCard]);
  const fold = useCallback(
    (side: Side, open: boolean) => {
      closeCards();
      // the strip's button goes as its side opens, and the other way round: the focus stays with it
      const held = viewRef.current?.querySelector(`.px-dy-pane--${side}`)?.contains(document.activeElement);
      setSide(side, open);
      if (held) requestAnimationFrame(() => viewRef.current?.querySelector<HTMLElement>(`[data-testid="day-${side === 'day' ? 'agenda' : 'could'}-${open ? 'fold' : 'open'}"]`)?.focus({ preventScroll: true }));
    },
    [closeCards, setSide, viewRef],
  );
  const foldDay = useCallback((open: boolean) => fold('day', open), [fold]);
  const foldCould = useCallback((open: boolean) => fold('could', open), [fold]);
  const drag = useDayDrag({
    hours,
    at,
    stops,
    folded: !sides.day,
    unfold: () => setSide('day', true),
    scroller: () => scroller.current,
    page: () => page.current,
    strip: () => strip.current,
    next: () => nextBox.current,
    slotFor: slotOf,
    act,
    say: (message) => setToast({ message }),
    open: openOnHours,
    compose: (span, sized) => {
      setCard(null);
      setDraft({ kind: 'task', ...span, sized });
    },
  });
  /** The header's buttons: a stretch in the first gap with room, its card open. */
  const propose = (kind: 'focus' | 'event') => {
    setCard(null);
    setSide('day', true);
    setDraft({ kind, ...proposeAt(named, WANT[kind], at), sized: true });
  };
  const fillGap = useCallback(
    (gap: Span) => {
      setFill((f) => (f?.from === gap.from ? null : gap));
      setOpenId(null);
      setPicked(null);
      setSide('could', true);
    },
    [setSide],
  );
  const openAgenda = useCallback(() => {
    try {
      localStorage.setItem(AGENDA_VIEW_KEY, '4day');
    } catch {
      /* it opens on the view it had */
    }
    // today's side grows into the Agenda's sheet (theme.css .px-vt-agenda)
    const html = document.documentElement;
    html.classList.add('px-vt-agenda');
    window.setTimeout(() => html.classList.remove('px-vt-agenda'), 1200);
    onNavigate?.('/agenda');
  }, [onNavigate]);
  const carded = card ? (stops.find((s) => s.id === card.id) ?? null) : null;
  // the stop is gone (deleted, or its task done): so is its card
  useEffect(() => {
    if (card && !carded) setCard(null);
  }, [card, carded]);

  // ── what waits for an answer ──
  const reviews = useReviewInbox();
  const longSessions = useLongSessions(reviews);
  const doubtful = reviews.flatMap((item) => {
    const s = longSessions.get(item.id);
    if (!s?.entry) return [];
    const from = isoToEpochMillis(s.entry.started_at);
    const minutes = ((s.entry.ended_at ? isoToEpochMillis(s.entry.ended_at) : now) - from) / 60_000;
    const when = sessionDay(from, clock, facts.dayResetHour);
    return [{ itemId: item.id, title: s.taskTitle, why: s.entry.ended_at === null ? `Running for ${shortMinutes(minutes)}` : `${shortMinutes(minutes)} ${when === 'today' ? when : `on ${when}`}` }];
  });
  const questions = hydrated ? questionsOf({ suggested, sessions: doubtful }) : [];

  // ── the keyboard ──
  const captureInput = useRef<HTMLInputElement>(null);
  const addNew = useCallback(() => {
    // open at once, not with the next render: a folded side takes no focus, and the letters typed right after are for it
    flushSync(() => setSide('could', true));
    captureInput.current?.focus({ preventScroll: true });
  }, [setSide]);
  const run = (cmd: Command) => {
    if (cmd === 'add') return addNew();
    if (cmd === 'day' || cmd === 'could') return fold(cmd, !sides[cmd]);
    if (cmd === 'focus' || cmd === 'block') return propose(cmd === 'focus' ? 'focus' : 'event');
    if (!sides.could || rows.length === 0 || (list === 'done' && !filling)) return;
    const i = rows.findIndex((t) => t.id === picked);
    const t = rows[i];
    // the first key only picks a row
    if (!t || cmd === 'up' || cmd === 'down') {
      const to = rows[!t ? 0 : Math.max(0, Math.min(rows.length - 1, i + (cmd === 'up' ? -1 : 1)))]!;
      setPicked(to.id);
      setOpenId(null);
      return;
    }
    if (cmd === 'open') return act.toggle(t.id);
    if (cmd === 'pin') return act.pin(t);
    if (cmd === 'today') return t.today ? undefined : act.today(t);
    if ((cmd === 'run' && (t.capture || lock !== null)) || (cmd === 'check' && t.blocked)) return;
    setPicked((rows[i + 1] ?? rows[i - 1])?.id ?? null);
    act[cmd === 'run' ? 'start' : cmd](t);
  };
  useDayKeys(run, () => {
    if (openId) setOpenId(null);
    else setFill(null);
  });
  const twins = useTwins(viewRef);

  const dateLabel = new Date(`${clock.date}T12:00:00Z`).toLocaleDateString([], { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
  const rowProps = useMemo(() => ({ prefs, lock, clock, format, recent, pickGroups, newProject, act, drag }), [prefs, lock, clock, format, recent, pickGroups, newProject, act, drag]);
  const capture = useMemo(
    () => <DayCapture input={captureInput} pickGroups={pickGroups} newProject={newProject} lock={lock} facts={facts} captures={captures} commands={commands} onStart={timersApi.requestClockIn} attempt={attempt} />,
    [pickGroups, newProject, lock, facts, captures, commands, timersApi.requestClockIn, attempt],
  );
  const shared = { clock, format, free: loose, recent, weatherFor, prefs, act };
  const hoursAnchor = useMemo(() => anchorAt(() => viewRef.current?.querySelector<HTMLElement>('[data-testid="day-draft"]') ?? null), [viewRef]);
  const cardAnchor = useMemo(() => anchorAt(() => (card ? (viewRef.current?.querySelector<HTMLElement>(card.on === 'hours' ? `.px-dy-bk[data-stop="${card.id}"]` : `.px-dy-st[data-stop="${card.id}"] .px-dy-st-m`) ?? null) : null)), [viewRef, card]);

  const weather = <DayForecast home={home} forecast={forecast} prefs={prefs} clock={clock} format={format} now={now} last={Math.max(stop, clock.wall(23))} away={ahead.filter((s) => s.where?.spot)} weatherFor={weatherFor} recent={places} onHome={(place, zone) => attempt(setHome(place, zone))} />;
  const buttons = (
    <>
      <button type="button" className="px-btn" data-testid="day-focus-time" aria-label="Focus time" title={tr('Focus time: one session for up to 5 tasks (F)')} onClick={() => propose('focus')}><Ic name="target" /> <span className="px-dy-hb-t">Focus time</span></button>
      <button type="button" className="px-btn" data-testid="day-block-time" aria-label="Block time" title="Block time with a reason (B)" onClick={() => propose('event')}><Ic name="lock" /> <span className="px-dy-hb-t">Block time</span></button>
    </>
  );

  return (
    <section ref={viewRef} className={`px-dy px-dy--${format}`} data-agenda={sides.day || undefined} data-could={sides.could || undefined} data-stacked={layout.stacked || undefined} onPointerOver={twins} onPointerLeave={twins}>
      <PageHead className="px-dy-head">
        <h1>My Day</h1>
        <span className="px-page-sub">{dateLabel}</span>
        {!layout.stacked && weather}
      </PageHead>
      {/* one column: the top bar has no room for them, so they stand over the door */}
      {layout.stacked ? <div className="px-dy-over-door">{weather}{buttons}</div> : <PageActions>{buttons}</PageActions>}

      <div className="px-dy-left">
        <DayDoor timers={timers} lead={lead} splitWays={day.splitWays} brk={brk} next={next} waiting={waiting} steps={day.steps} lock={lock} clock={clock} format={format} at={at} stop={stop} fixed={fixed} hydrated={hydrated} act={act} commands={commands} api={timersApi} onLead={onLead} onCould={() => foldCould(true)} />
        <DayHabits date={clock.date} today={clock.date} ctx={ctx} look="list" onToast={(message) => setToast({ message })} />
      </div>

      <DayAgenda
        open={sides.day}
        hours={hours}
        at={at}
        stop={stop}
        now={now}
        clock={clock}
        format={format}
        stops={stops}
        runs={day.runs}
        onBreak={brk !== null}
        logged={sessions}
        suggested={suggested}
        draft={draft}
        carded={card?.id ?? null}
        forecast={forecast}
        prefs={prefs}
        weatherFor={weatherFor}
        drag={drag}
        strip={strip}
        scroller={scroller}
        page={page}
        closing={closing}
        onFold={foldDay}
        onAgenda={openAgenda}
        onStop={setStop}
        onOpen={openOnHours}
      />

      <div className="px-dy-mid">
        <DaySpare free={free} at={at} stop={stop} clock={clock} format={format} hydrated={hydrated} onStop={setStop} />
        <DayNext ahead={ahead} missed={missed} gaps={named} fill={filling} at={at} clock={clock} format={format} hydrated={hydrated} busy={timers.length > 0 || firstOf(ahead, at) === null} lock={lock} worked={worked} startOf={startOf} leftOf={leftOf} slotFor={slotOf} weatherFor={weatherFor} prefs={prefs} act={act} drag={drag} box={nextBox} onOpen={openInNext} onFill={fillGap} onCheck={checkHeld} />
        {error && <p className="px-error" role="alert" data-testid="day-error">{error}</p>}
        <DayAsk
          questions={questions}
          clock={clock}
          format={format}
          onKeep={(id) => attempt(commands.acceptSuggestion(id))}
          onSkip={(id) => attempt(commands.rejectSuggestion(id))}
          onYes={(id) => attempt(commands.resolveReviewItem(id))}
          onFix={() => onNavigate?.('/review')}
        />
      </div>

      <DayCould open={sides.could} list={list} lists={listMenu} fill={filling} rows={rows} done={day.done} waiting={waiting} openId={openId} picked={picked} stepsOf={day.steps} noteOf={noteOf} slotOf={slotOf} weatherFor={weatherFor} at={at} hydrated={hydrated} capture={capture} row={rowProps} onFold={foldCould} onNew={addNew} onList={pickList} onUnfill={() => setFill(null)} />

      {draft && (
        <DayMake {...shared} draft={draft} sized={draft.sized} anchor={hoursAnchor} roomAfter={ahead.find((s) => s.from >= draft.to - 0.5)?.from ?? stop} onChange={(d) => setDraft({ ...d, sized: draft.sized })} onClose={closeCards} />
      )}
      {card && carded && <DayStopCard key={card.id} {...shared} s={carded} anchor={cardAnchor} side={card.on === 'hours'} at={at} last={hours.to} start={startOf(carded)} lock={lock} onCheck={checkHeld} onClose={closeCards} />}
      <CompleteInboxDialog activity={completing} groups={pickGroups} newProject={newProject} commands={commands} onClose={() => setCompleting(null)} />
      <GlassToast
        message={toast?.message ?? null}
        action={toast?.undo ? { label: 'Undo', testId: 'day-undo', onClick: () => { toast.undo?.(); setToast(null); } } : undefined}
        className="px-rf-toast px-ag-toast px-dy-toast"
        role="status"
        data-testid="day-toast"
      />
    </section>
  );
}
