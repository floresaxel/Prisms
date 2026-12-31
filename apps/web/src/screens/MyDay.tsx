/**
 * My Day: what is running, what is next, and the rest of today, beside the hours it has to
 * fit in. In the Journal's frame (Layout `frame`): the hours are on the grey ground,
 * the work is on the white sheet.
 *
 *   • The hours (DayHours): how much time is to spare before you stop, then the day from
 *     now on. A free stretch, pressed, lists what fits in it. Focus time, pressed, opens the
 *     tasks pooled in it.
 *   • Now and next (DayNow): the running task large, with its next step. The top bar's own
 *     timer stays away here (App.tsx).
 *   • To decide (DayAsk): one question at a time.
 *   • The capture bar (DayCapture), then the list: Today, All available, and behind More
 *     the rarer ones. "I have 30m" keeps only what fits. Under Today, a few tasks that
 *     would still fit. A task opens under its own line (DayLine) and drags onto the hours.
 *   • Habits, one line at the foot, and the keyboard shortcuts.
 *
 * Today's tasks are those planned for today on the Agenda (in a block or in focus time), due by today, or picked for it
 * ("Today" on a row): a pick is kept on the task (`attributes.my_day`), so its due date
 * stays what it was. The rules are in myday-page.ts, the data in useMyDay.ts, what a
 * press does in useDayActions.ts.
 *
 * Load-bearing testids: worklist, day-tab-<list>, day-more, day-more-<list>, day-have,
 * day-have-<minutes>, day-keys, day-toast, day-undo; the rest are listed in the components.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';

import { asEpochMillis, isoToEpochMillis, MAX_OPEN_TIMERS, type Instant, type Node, type TaskStep } from '@prisms/core';
import {
  DEFAULT_DRAG_MINUTES,
  Ic,
  Skeleton,
  useActivityInbox,
  useCommands,
  useIsHydrated,
  useLongSessions,
  usePromoteTargets,
  useReviewInbox,
  type CommandContext,
} from '@prisms/ui';

import { ON_BREAK_TITLE } from '../break';
import { agendaHexOf, blockHexOf } from '../agenda-color';
import { useClockFormatPref } from '../clock-format';
import { AnchorPop } from '../components/AnchorPop';
import { CompleteInboxDialog } from '../components/CompleteInbox';
import { DayAsk, questionsOf } from '../components/DayAsk';
import { DayCapture } from '../components/DayCapture';
import { DayHabits } from '../components/DayHabits';
import { DayHours, DaySpare, type Logged } from '../components/DayHours';
import { DayDoneLine, DayLine } from '../components/DayLine';
import { DayNow } from '../components/DayNow';
import { Fading } from '../components/Fading';
import { FocusPool } from '../components/FocusPool';
import { GlassToast } from '../components/GlassToast';
import { PageHead } from '../components/PageHead';
import { projectVisionHex } from '../components/ProjectDot';
import { useTaskDetail } from '../components/TaskDetail';
import { useTimers } from '../components/Timers';
import { useDayActions } from '../components/useDayActions';
import { useHoursDrag, type HoursNow } from '../components/useHoursDrag';
import { useMigrateLocalPins } from '../components/useMigrateLocalPins';
import { useMyDay } from '../components/useMyDay';
import { useNewProject } from '../components/useNewProject';
import { emptyText } from '../myday-lists';
import {
  clockText,
  DAY_LIST_LABEL,
  fitsIn,
  hoursRange,
  isDayListKey,
  isOpenSession,
  isPooled,
  MORE_LISTS,
  myDayLayout,
  nextUp,
  pushOut,
  rowsOf,
  runningNeeds,
  sessionDay,
  wouldFit,
  type DayListKey,
  type DayTask,
  type HourItem,
} from '../myday-page';
import { useProjectPickGroups } from '../project-pick-groups';
import { FlipRows } from '../row-flip';
import { shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import { keysTaken, takesTyping } from '../type-to-capture';
import { useMeasuredLayout } from '../use-measured-width';

const LIMIT_TITLE = `${MAX_OPEN_TIMERS} timers are already running. Stop one first`;
const NO_STEPS: readonly TaskStep[] = [];
const NO_ROWS: DayTask[] = [];
/** How long a toast offers Undo. */
const UNDO_MS = 6000;
const TOAST_MS = 3500;
/** The lengths "I have" offers. */
const HAVE = [15, 30, 60, 120] as const;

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

function nothing(list: DayListKey, have: number): string {
  if (have > 0) return `Nothing here takes ${shortMinutes(have)} or less.`;
  if (list === 'today') return 'Nothing left for today. Look under All available.';
  if (list === 'available') return 'Nothing available.';
  if (list === 'done') return 'Nothing done yet today.';
  return emptyText(list);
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

type Command = 'run' | 'check' | 'today' | 'tomorrow' | 'pin' | 'open' | 'add' | 'up' | 'down';
const KEYS: readonly { cmd: Command; key: string; label: string }[] = [
  { cmd: 'run', key: 'S', label: 'Start' },
  { cmd: 'check', key: 'D', label: 'Done' },
  { cmd: 'today', key: 'T', label: 'Today' },
  { cmd: 'tomorrow', key: 'M', label: 'Tomorrow' },
  { cmd: 'pin', key: 'P', label: 'Pin or unpin' },
  { cmd: 'open', key: '↵', label: 'Open' },
  { cmd: 'add', key: 'N', label: 'New task' },
  { cmd: 'up', key: '↑', label: 'Up' },
  { cmd: 'down', key: '↓', label: 'Down' },
];
const KEY_CMD: Record<string, Command> = { s: 'run', d: 'check', t: 'today', m: 'tomorrow', p: 'pin', n: 'add', k: 'up', j: 'down', ArrowUp: 'up', ArrowDown: 'down', Enter: 'open' };

/** The screen's shortcuts, while no field, menu or dialog has the keyboard. Escape shuts the open task. */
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

/** A button that opens a small menu under it. */
function Menu({ label, button, className = 'px-dy-tb', width = 210, testId, children }: { label: string; button: ReactNode; className?: string; width?: number; testId: string; children: (close: () => void) => ReactNode }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button ref={anchor} type="button" className={className} data-testid={testId} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {button}
      </button>
      {open && (
        <AnchorPop anchor={anchor} onClose={close} width={width} label={label} className="px-pjf-pop px-tl-pop" testId={`${testId}-menu`}>
          {children(close)}
        </AnchorPop>
      )}
    </>
  );
}

/** Point at a task's row or its block, and both light up; focus time lights with each of its tasks. */
function useTwins(root: RefObject<HTMLElement | null>): (e: ReactPointerEvent<HTMLElement>) => void {
  const lit = useRef<string | null>(null);
  return useCallback(
    (e) => {
      const on = e.type !== 'pointerleave' && e.target instanceof Element ? e.target.closest<HTMLElement>('[data-day-task], [data-day-tasks]') : null;
      const ids = on?.dataset.dayTask ?? on?.dataset.dayTasks ?? null;
      if (ids === lit.current) return;
      lit.current = ids;
      root.current?.querySelectorAll('[data-lit]').forEach((el) => el.removeAttribute('data-lit'));
      for (const id of ids?.split(' ').filter(Boolean) ?? []) root.current?.querySelectorAll(`[data-day-task="${id}"], [data-day-tasks~="${id}"]`).forEach((el) => el.setAttribute('data-lit', ''));
    },
    [root],
  );
}

export function MyDay({ ctx, onNavigate }: { ctx: CommandContext; onNavigate?: (href: string) => void }) {
  const [viewRef, layout] = useMeasuredLayout(myDayLayout);
  const now = useMinute();
  const format = useClockFormatPref();
  const hydrated = useIsHydrated();
  const commands = useCommands(ctx);
  const detail = useTaskDetail();
  const timersApi = useTimers();
  const brk = timersApi.activeBreak;
  const day = useMyDay(now, brk);
  const { facts, clock, at, stop, all, running, timers, today, lists, fit } = day;
  const { tree } = facts;
  /** Why nothing can be started right now (a break, or the timer limit), or null. */
  const lock = brk ? ON_BREAK_TITLE : timers.length >= MAX_OPEN_TIMERS ? LIMIT_TITLE : null;
  // pins live on the task (attributes.myday_pins), so they follow you to every device
  useMigrateLocalPins(hydrated, tree, commands);

  const [list, setList] = useState<DayListKey>(savedList);
  const [have, setHave] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [early, setEarly] = useState(false);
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

  const act = useDayActions(
    { day, commands, timers: timersApi, detail, format },
    {
      attempt,
      toggle,
      say: (message, undo) => setToast({ message, undo }),
      shut: (id) => setOpenId((o) => (o === id ? null : o)),
      complete: setCompleting,
    },
  );

  const captures = useActivityInbox();
  const pickGroups = useProjectPickGroups(usePromoteTargets());
  const newProject = useNewProject(commands);

  // ── the list ──
  const pickList = (next: DayListKey) => {
    setList(next);
    setOpenId(null);
    setPicked(null);
    try {
      localStorage.setItem(LIST_KEY, next);
    } catch {
      /* the choice is remembered best-effort */
    }
  };
  const counts = useMemo(() => {
    const n = new Map<DayListKey, number>();
    for (const key of ['today', 'available', ...MORE_LISTS] as const) n.set(key, key === 'done' ? day.done.length : key === 'today' ? today.length : rowsOf(key, all, lists).length);
    return n;
  }, [all, lists, today, day.done]);
  // by priority only says something once a decision board does
  const more = MORE_LISTS.filter((key) => key !== 'priority' || lists.options.some((o) => o.key === 'priority'));
  const rows = useMemo(() => (list === 'today' ? today : rowsOf(list, all, lists)).filter((t) => have === 0 || fitsIn(t, have)), [list, today, all, lists, have]);
  const spare = useMemo(() => (list === 'today' && have === 0 && hydrated ? wouldFit(all, fit.spare) : NO_ROWS), [list, have, hydrated, all, fit.spare]);
  const order = useMemo(() => (list === 'done' ? day.done.map((d) => d.task.id) : [...rows, ...spare].map((t) => t.id)), [list, day.done, rows, spare]);
  const listRef = useRef<HTMLUListElement>(null);

  const noteOf = (t: DayTask): string => {
    if (t.blocked) return t.blockedBy;
    if (list === 'bottlenecks') {
      const n = day.holds.get(t.id) ?? 0;
      return tr(`holds up ${n} ${n === 1 ? 'task' : 'tasks'}`);
    }
    return t.projectTitle ?? (t.task.habit_id !== null ? 'Habit' : tr('No project'));
  };

  // ── the hours ──
  const hexOf = useCallback((t: { task: Node; projectId: string | null }) => agendaHexOf(t.task) ?? (t.projectId ? projectVisionHex(tree, t.projectId) : null), [tree]);
  const lead = timers.at(-1);
  const runFrom = lead ? clock.of(isoToEpochMillis(lead.entry.started_at)) : null;
  /** The focus session whose tasks are open, by its block on the hours. */
  const [sessionId, setSessionId] = useState<string | null>(null);
  const sessionBlock = useRef<HTMLElement | null>(null);
  const session = day.focus.find((s) => s.block.id === sessionId) ?? null;
  const openSession = useCallback((id: string, block: HTMLElement) => {
    sessionBlock.current = block;
    setSessionId((open) => (open === id ? null : id));
  }, []);
  const items = useMemo<HourItem[]>(() => {
    const out: HourItem[] = [];
    for (const s of day.focus) {
      // finished, its time is free again; with its tasks open it stays put, or they would close as the last is checked
      if (!s.span || !(isOpenSession(s, running) || s.block.id === sessionId)) continue;
      out.push({ key: s.block.id, kind: 'focus', title: s.block.title, session: s, hex: blockHexOf(s.block) ?? 'var(--px-blue)', from: s.span.from, to: s.span.to, minutes: s.span.to - s.span.from });
    }
    // (a break that is over is history: it shows with this morning)
    for (const e of day.taken) if (!e.rest || e.to > at) out.push({ key: e.id, kind: e.rest ? 'rest' : 'event', title: e.title, from: e.from, to: e.to, minutes: e.to - e.from });
    for (const t of all.values()) {
      for (const span of t.spans) out.push({ key: span.id, kind: span.to <= at ? 'past' : 'task', title: t.task.title, taskId: t.id, span, hex: hexOf(t), from: span.from, to: span.to, minutes: span.to - span.from });
    }
    for (const s of day.suggested) {
      const task = tree.byId.get(s.taskId);
      if (task) out.push({ key: s.span.id, kind: 'suggested', title: task.title, taskId: s.taskId, span: s.span, from: s.span.from, to: s.span.to, minutes: s.span.to - s.span.from });
    }
    running.forEach((t) => {
      const timer = timers.find((x) => x.entry.task_id === t.id);
      if (!timer) return;
      // (started ahead of its block, it is drawn where it is happening, not twice)
      const needs = runningNeeds(t, at);
      out.push({ key: timer.entry.id, kind: 'run', title: t.task.title, taskId: t.id, from: clock.of(isoToEpochMillis(timer.entry.started_at)), to: Math.max(at + 2, at + needs), minutes: needs });
    });
    return out;
  }, [day.taken, day.focus, sessionId, day.suggested, all, running, timers, clock, at, tree, hexOf]);
  const morning = Math.min(clock.wall(8), at, ...day.sessions.map((s) => s.from));
  const range = useMemo(() => hoursRange({ now: at, stop, clock, items, runFrom, early: early ? morning : null }), [at, stop, clock, items, runFrom, early, morning]);
  const logged = useMemo<Logged[]>(() => {
    if (!early) return [];
    const done = day.sessions.map((s) => {
      const task = tree.byId.get(s.taskId);
      const project = task && [...parentsOf(task, tree.byId)].find((n) => n.node_type === 'project');
      return { ...s, hex: (task && hexOf({ task, projectId: project?.id ?? null })) ?? '#75819a' };
    });
    return [...done, ...day.taken.filter((e) => e.rest && e.to <= at).map((e) => ({ id: e.id, title: e.title, from: e.from, to: e.to, hex: null }))];
  }, [early, day.sessions, day.taken, at, tree, hexOf]);

  const hoursBox = useRef<HTMLDivElement>(null);
  const hoursNow = useRef<HoursNow>({ range, at, timeText: String });
  hoursNow.current = { range, at, timeText: (m) => clockText(clock, m, format) };
  const latest = useRef({ all, act });
  latest.current = { all, act };
  const grab = useHoursDrag(hoursBox, hoursNow, (id, minute) => {
    const t = latest.current.all.get(id);
    if (t) latest.current.act.time(t, minute);
  });
  const grabFrom = (from: 'row' | 'hours') => (e: ReactPointerEvent<HTMLElement>, id: string) => {
    const t = latest.current.all.get(id);
    if (t) grab(e, { id, title: t.task.title, minutes: t.span && !isPooled(t) ? t.span.to - t.span.from : Math.max(5, t.left || DEFAULT_DRAG_MINUTES) }, from);
  };
  const [grabRow] = useState(() => grabFrom('row'));
  const [grabBlock] = useState(() => grabFrom('hours'));
  const openDetails = useCallback((id: string) => latest.current.act.details(id), []);
  const pressGap = useCallback((minutes: number) => {
    setHave((h) => (h === minutes ? 0 : minutes));
    setList((l) => (l === 'today' ? 'available' : l));
    setOpenId(null);
    setPicked(null);
  }, []);
  const { setStop } = day;
  const blockedIds = useMemo(() => new Set([...all.values()].filter((t) => t.blocked).map((t) => t.id)), [all]);

  // ── what waits for an answer ──
  const reviews = useReviewInbox();
  const longSessions = useLongSessions(reviews);
  const sessions = reviews.flatMap((item) => {
    const s = longSessions.get(item.id);
    if (!s?.entry) return [];
    const from = isoToEpochMillis(s.entry.started_at);
    const minutes = ((s.entry.ended_at ? isoToEpochMillis(s.entry.ended_at) : now) - from) / 60_000;
    const when = sessionDay(from, clock, facts.dayResetHour);
    return [{ itemId: item.id, title: s.taskTitle, why: s.entry.ended_at === null ? `Running for ${shortMinutes(minutes)}` : `${shortMinutes(minutes)} ${when === 'today' ? when : `on ${when}`}` }];
  });
  const questions = hydrated ? questionsOf({ all, today, suggested: day.suggested, sessions, titleOf: (id) => tree.byId.get(id)?.title ?? null }) : [];

  const next = nextUp(today, at);
  const over = -fit.spare;
  const out = over > 0.5 ? pushOut(today, over, at) : null;

  // ── the keyboard ──
  const captureInput = useRef<HTMLInputElement>(null);
  const run = (cmd: Command) => {
    if (cmd === 'add') return captureInput.current?.focus();
    const shown = [...rows, ...spare];
    if (shown.length === 0) return;
    const i = shown.findIndex((t) => t.id === picked);
    const t = shown[i];
    // the first key only picks a row
    if (!t || cmd === 'up' || cmd === 'down') {
      const to = shown[!t ? 0 : Math.max(0, Math.min(shown.length - 1, i + (cmd === 'up' ? -1 : 1)))]!;
      setPicked(to.id);
      setOpenId(null);
      return;
    }
    if (cmd === 'open') return act.toggle(t.id);
    if (cmd === 'pin') return act.pin(t);
    if (cmd === 'today') return t.today ? undefined : act.today(t);
    if ((cmd === 'run' && (t.capture || lock !== null)) || (cmd === 'check' && t.blocked) || (cmd === 'tomorrow' && !t.today)) return;
    setPicked((shown[i + 1] ?? shown[i - 1])?.id ?? null);
    act[cmd === 'run' ? 'start' : cmd](t);
  };
  useDayKeys(run, () => setOpenId(null));
  const twins = useTwins(viewRef);

  const dateLabel = new Date(`${clock.date}T12:00:00Z`).toLocaleDateString([], { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
  const line = (t: DayTask) => (
    <DayLine
      key={t.id}
      t={t}
      note={noteOf(t)}
      byHour={list === 'today' && t.today}
      open={openId === t.id}
      picked={picked === t.id}
      steps={day.steps.get(t.id) ?? NO_STEPS}
      lock={lock}
      clock={clock}
      format={format}
      taken={day.taken}
      at={at}
      pickGroups={pickGroups}
      newProject={newProject}
      act={act}
      onGrab={grabRow}
    />
  );
  const tab = (key: DayListKey) => (
    <button key={key} type="button" role="tab" className="px-dy-tb" aria-selected={key === list} data-testid={`day-tab-${key}`} onClick={() => pickList(key)}>
      {DAY_LIST_LABEL[key]} <small>{hydrated ? counts.get(key) : ''}</small>
    </button>
  );

  const hours = (
    <aside className="px-dy-day" aria-label="Hours">
      <DaySpare fit={fit} at={at} stop={stop} clock={clock} format={format} out={out} hydrated={hydrated} onStop={setStop} onPushOut={act.tomorrow} />
      <DayHours box={hoursBox} range={range} items={items} logged={logged} at={at} stop={stop} clock={clock} format={format} have={have} onGap={pressGap} onStop={setStop} onOpen={openDetails} onSession={openSession} onGrab={grabBlock} />
      <button type="button" className="px-dy-tb px-dy-early" data-testid="day-early" aria-pressed={early} onClick={() => setEarly(!early)}>
        {early ? 'Hide this morning' : `${shortMinutes(day.logged)} logged so far`}
      </button>
    </aside>
  );

  return (
    <section ref={viewRef} className={`px-dy${layout.className}`} onPointerOver={twins} onPointerLeave={twins}>
      <PageHead>
        <h1>My Day</h1>
        <span className="px-page-sub">{dateLabel}</span>
      </PageHead>
      {!layout.stacked && hours}
      <div className="px-dy-sheet">
        <DayNow timers={timers} splitWays={day.splitWays} brk={brk} next={next} steps={day.steps} lock={lock} clock={clock} format={format} hydrated={hydrated} act={act} commands={commands} api={timersApi} />
        <DayAsk
          questions={questions}
          clock={clock}
          format={format}
          pickGroups={pickGroups}
          newProject={newProject}
          act={act}
          onKeep={(id) => attempt(commands.acceptSuggestion(id))}
          onSkip={(id) => attempt(commands.rejectSuggestion(id))}
          onYes={(id) => attempt(commands.resolveReviewItem(id))}
          onFix={() => onNavigate?.('/review')}
        />
        <DayCapture input={captureInput} pickGroups={pickGroups} newProject={newProject} lock={lock} facts={facts} captures={captures} commands={commands} onStart={timersApi.requestClockIn} attempt={attempt} />
        {error && <p className="px-error" role="alert" data-testid="day-error">{error}</p>}
        <div className="px-dy-flt">
          <div role="tablist" aria-label={tr('Which tasks')}>
            {tab('today')}
            {tab('available')}
            {more.includes(list) && tab(list)}
          </div>
          <Menu label="More lists" testId="day-more" button={<>More<Ic name="chevd" /></>}>
            {(close) =>
              more.map((key) => (
                <button key={key} type="button" className={`px-tl-mi${key === list ? ' px-tl-mi--on' : ''}`} data-testid={`day-more-${key}`} onClick={() => { close(); pickList(key); }}>
                  {DAY_LIST_LABEL[key]}
                  <small>{counts.get(key)}</small>
                </button>
              ))
            }
          </Menu>
          <span className="px-grow" />
          {have > 0 ? (
            <button type="button" className="px-dy-tb px-dy-tb--on" data-testid="day-have" title="Show all again" onClick={() => setHave(0)}>
              Fits in {shortMinutes(have)}
              <Ic name="x" />
            </button>
          ) : (
            <Menu label="How long you have" testId="day-have" width={132} button={<><span className="px-dy-ihave">I have</span>any time<Ic name="chevd" /></>}>
              {(close) =>
                HAVE.map((m) => (
                  <button key={m} type="button" className="px-tl-mi" data-testid={`day-have-${m}`} onClick={() => { close(); setHave(m); setOpenId(null); }}>
                    {shortMinutes(m)}
                  </button>
                ))
              }
            </Menu>
          )}
        </div>
        {/* keyed: another list is another page, not rows coming and going */}
        <Fading key={`${list}:${have}`} className="px-dy-list" fadePx={34}>
          <FlipRows enabled orderIds={order} listRef={listRef}>
            <ul ref={listRef} className="px-dy-rows" data-testid="worklist" data-list={list}>
              {order.length === spare.length && (hydrated ? <li className="px-trow px-dy-none px-muted">{nothing(list, have)}</li> : <li className="px-trow px-dy-none px-muted"><Skeleton testId="worklist-skeleton" /></li>)}
              {list === 'done' ? day.done.map((d) => <DayDoneLine key={d.task.id} item={d} clock={clock} format={format} act={act} />) : rows.map(line)}
              {spare.length > 0 && <li className="px-dy-hdr" data-testid="day-spare-rows">These would still fit today</li>}
              {spare.map(line)}
            </ul>
          </FlipRows>
        </Fading>
        <div className="px-dy-foot">
          <DayHabits date={clock.date} today={clock.date} ctx={ctx} look="line" onToast={(message) => setToast({ message })} />
          <Menu label="Shortcuts" testId="day-keys" className="px-dy-tb px-dy-keys" button="Shortcuts">
            {(close) =>
              KEYS.map(({ cmd, key, label }) => (
                <button key={cmd} type="button" className="px-tl-mi px-dy-key" data-testid={`day-key-${cmd}`} onClick={() => { close(); run(cmd); }}>
                  <kbd>{key}</kbd>
                  {label}
                </button>
              ))
            }
          </Menu>
        </div>
      </div>
      {layout.stacked && hours}

      {session && (
        <AnchorPop anchor={sessionBlock} onClose={() => setSessionId(null)} width={300} label={session.block.title} className="px-pjf-pop px-tl-pop px-dy-fpop" testId="day-session" noFocus>
          <h3>
            {session.block.title}
            {session.span && <small>{clockText(clock, session.span.from, format)} to {clockText(clock, session.span.to, format)}</small>}
          </h3>
          <FocusPool
            tasks={session.tasks}
            all={day.open}
            minutes={session.span ? session.span.to - session.span.from : null}
            blocked={blockedIds}
            onChange={(focusTasks) => attempt(commands.updateBlock({ id: session.block.id, focusTasks }))}
            onOpen={(id) => {
              setSessionId(null);
              act.details(id);
            }}
            onToggle={({ id, done }) => {
              if (done) return act.reopen(id);
              const timer = timers.find((x) => x.entry.task_id === id);
              if (timer) return act.finish(timer);
              const t = all.get(id);
              if (!t) return;
              if (t.capture) setSessionId(null); // it asks for a project first, in a dialog of its own
              act.check(t);
            }}
          />
        </AnchorPop>
      )}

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

function* parentsOf(node: Node, byId: ReadonlyMap<string, Node>): Generator<Node> {
  for (let n = node.parent_id ? byId.get(node.parent_id) : undefined, hops = 0; n && hops < 64; n = n.parent_id ? byId.get(n.parent_id) : undefined, hops += 1) yield n;
}
