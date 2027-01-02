/**
 * A habit, time goal or skill on the Habits & Skills board: what it asks, its
 * last seven periods (each fixable in place), how the current one stands, and
 * the one thing to do now — mark it done, or start the clock.
 *
 * The clock goes through the app's own timer flow (`useTimers`): a second timer
 * asks whether to switch or split, and stopping asks for the focus review. A
 * habit or skill clocks into one of its sessions (a task carrying `habit_id`),
 * making one named after it when it has none; a time goal clocks into a task
 * inside the vision or project it counts.
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';

import { addDays, ancestorsOf, daysBetween, weekStart, type Instant, type IsoDate } from '@prisms/core';
import { Ic, useCommands, useNodeTree, useRunningTimers, useWorklist, type CommandContext, type RunningTimer, type WorklistItem } from '@prisms/ui';

import { dateText } from '../date-text';
import { hm, isDailyMode, PERIOD_NOUN, PERIOD_THIS, weeksToNext, minutesBetween, type PeriodMark } from '../habit-board';
import { Bar, Flame, HabitPent, KindTag, Ladder, LevelMark, type PentState } from './HabitMarks';
import { useLastClockInByTask } from '../recent-projects';
import { RunningDot } from './RunningDot';
import { useTimers } from './Timers';
import { dayLabel, useCheckedLine, type CheckedLine } from './useCheckedAt';
import type { BoardEntry } from './useHabitBoard';
import { VisionMark } from './VisionMark';
import { tr } from '../terms';

const PER: Record<string, string> = { day: 'a day', week: 'a week', month: 'a month', quarter: 'a quarter', year: 'a year' };
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdayOf = (d: IsoDate) => new Date(`${d}T12:00:00Z`).getUTCDay();
/** Half the day tip's widest text, kept off the viewport's edges. */
const TIP_HALF = 90;

/** "today", "yesterday", "on Tuesday", or "on 3 Nov". */
export function dayWord(d: IsoDate, today: IsoDate): string {
  const ago = daysBetween(d, today);
  if (ago <= 0) return 'today';
  if (ago === 1) return 'yesterday';
  if (ago < 7) return `on ${WEEKDAY[weekdayOf(d)]}`;
  return `on ${dateText(new Date(`${d}T12:00:00Z`), undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
}

/** What it asks, in a few words: "20 min a day · mastery at 200h", "2h a week on Prisms". */
export function cadText(e: BoardEntry): string {
  const h = e.view.habit;
  const noun = PERIOD_NOUN[e.mode];
  if (e.quota !== null) return `${hm(e.quota)} ${PER[noun]} on ${e.view.quota?.nodeTitle ?? tr('its vision')}`;
  const base = e.target ? (isDailyMode(e.mode) ? `${e.target} min a day` : `${e.target} min, once ${PER[noun]}`) : `Every ${noun}`;
  if (e.kind === 'skill') return `${base}${h.mastery_target_hours ? ` · mastery at ${h.mastery_target_hours}h` : ''}`;
  return base + (h.streak_mode === 'perfect_planned' ? ' · planned sessions only' : '');
}

/** How the current period stands, in words. */
export function nowText(e: BoardEntry, today: IsoDate): string {
  const v = e.view;
  const c = PERIOD_THIS[e.mode];
  if (v.quota) return e.met ? `${hm(v.quota.minutes)} · met ${c}` : `${hm(v.quota.minutes)} of ${hm(v.quota.quotaMinutes)} ${c}`;
  if (e.met) {
    if (isDailyMode(e.mode)) return e.target && v.todayMinutes >= e.target ? `Done · ${hm(v.todayMinutes)} practiced` : 'Done today';
    const on = e.marks.at(-1)?.doneOn;
    return on ? `Done ${dayWord(on, today)}` : `Done ${c}`;
  }
  if (e.target) return `${hm(v.todayMinutes)} of ${e.target} min today`;
  if (isDailyMode(e.mode)) return 'Not yet today';
  if (e.mode === 'weekly') {
    const left = daysBetween(today, addDays(weekStart(today), 6));
    return `Not yet this week · ${left ? `${left + 1} days left` : 'last day'}`;
  }
  return `Not yet ${c}`;
}

/** A skill's level, the share of the way to the next one, and when it comes at the last 4 weeks' pace. */
export function skillOf(e: BoardEntry, today: IsoDate) {
  const p = e.view.practice;
  const levels = e.view.habit.level_thresholds_hours;
  const prev = p.level > 0 ? (levels[p.level - 1] ?? 0) : 0;
  const next = p.nextThresholdHours;
  const frac = next !== null && next > prev ? (p.hours - prev) / (next - prev) : 1;
  const { pace, weeks } = weeksToNext(p.hours, next, minutesBetween(e.history, addDays(today, -27), today));
  const mastery = e.view.habit.mastery_target_hours;
  return { level: p.level, hours: p.hours, next, frac, pace, weeks, mastery: mastery ? Math.min(1, p.hours / mastery) : null };
}

// ── the clock ─────────────────────────────────────────────────────────────

export interface HabitClock {
  /** Open tasks whose clocked time counts for it, the one you last clocked into first (never-clocked ones after, in worklist order). */
  tasksFor: (e: BoardEntry) => WorklistItem[];
  /** When each task was last clocked into, as epoch ms. */
  lastClockIn: ReadonlyMap<string, number>;
  /** Its timers running now. */
  runningFor: (e: BoardEntry) => RunningTimer[];
  /** Clock in: to `taskId`, or its most recently clocked open task, or (not for a time goal) a new session named after it. */
  start: (e: BoardEntry, taskId?: string) => Promise<void>;
  stop: (running: readonly RunningTimer[]) => void;
  onBreak: boolean;
}

export function useHabitClock(now: Instant, ctx: CommandContext): HabitClock {
  const worklist = useWorklist(now);
  const tree = useNodeTree();
  const { timers } = useRunningTimers(now);
  const { requestClockIn, clockOut, activeBreak } = useTimers();
  const commands = useCommands(ctx);
  const counts = useCallback(
    (e: BoardEntry, taskId: string, habitId: string | null) => {
      const root = e.view.habit.quota_node_id;
      if (!root) return habitId === e.id;
      return taskId !== root && ancestorsOf(tree, taskId).some((a) => a.id === root);
    },
    [tree],
  );
  const lastClockIn = useLastClockInByTask();
  const tasksFor = useCallback(
    (e: BoardEntry) =>
      worklist
        .filter((i) => counts(e, i.task.id, i.task.habit_id))
        .map((item, i) => ({ item, i, at: lastClockIn.get(item.task.id) }))
        .sort((a, b) => {
          if (a.at !== undefined && b.at !== undefined && a.at !== b.at) return b.at - a.at;
          if ((a.at === undefined) !== (b.at === undefined)) return a.at === undefined ? 1 : -1;
          return a.i - b.i;
        })
        .map((x) => x.item),
    [worklist, counts, lastClockIn],
  );
  const runningFor = useCallback(
    (e: BoardEntry) => timers.filter((t) => counts(e, t.entry.task_id, t.task?.habit_id ?? null)),
    [timers, counts],
  );
  const start = useCallback(
    async (e: BoardEntry, taskId?: string) => {
      if (activeBreak) return;
      if (taskId) {
        requestClockIn(taskId);
        return;
      }
      const open = tasksFor(e);
      if (open.length > 0) {
        requestClockIn(open[0]!.task.id);
        return;
      }
      if (e.kind === 'time') return;
      const id = await commands.createHabitTask({ habitId: e.id, title: e.view.habit.title });
      requestClockIn(id);
    },
    [activeBreak, tasksFor, requestClockIn, commands],
  );
  const stop = useCallback((running: readonly RunningTimer[]) => void clockOut(running), [clockOut]);
  return { tasksFor, lastClockIn, runningFor, start, stop, onBreak: activeBreak !== null };
}

/**
 * Start / stop. With several open tasks, Start clocks into the one you were
 * last clocked into and the chevron beside it lists the rest, most recent first.
 */
export function ClockButton({ entry, clock, iconOnly = false }: { entry: BoardEntry; clock: HabitClock; iconOnly?: boolean }) {
  const running = clock.runningFor(entry);
  const tasks = clock.tasksFor(entry);
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (ev: PointerEvent) => {
      if (!ref.current?.contains(ev.target as Node)) setMenu(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [menu]);
  const id = entry.id;
  if (running.length > 0) {
    const ms = running.reduce((m, t) => Math.max(m, t.elapsedMs), 0);
    return (
      <button type="button" className="px-hb-run px-hb-run--on" data-testid={`habit-stop-${id}`} title="Clock out" onClick={(ev) => { ev.stopPropagation(); clock.stop(running); }}>
        <Ic name="stop" />
        {!iconOnly && hm(ms / 60000)}
      </button>
    );
  }
  const none = entry.kind === 'time' && tasks.length === 0;
  const pick = tasks.length > 1;
  // Start goes straight to the task you were last clocked into, if it is still
  // open, else to the most recent one that is (`tasksFor` puts it first). With
  // several open and none ever clocked into, Start asks which.
  const recent = pick && clock.lastClockIn.has(tasks[0]!.task.id) ? tasks[0]! : null;
  const asks = pick && !recent;
  const title = clock.onBreak
    ? 'On a break'
    : none
      ? `${tr('No open tasks in ')}${entry.view.quota?.nodeTitle ?? 'it'} to clock into`
      : recent
        ? `Start: ${recent.task.title}`
        : 'Start the timer';
  const disabled = clock.onBreak || none;
  return (
    <span className={`px-menu${recent ? ' px-hb-split' : ''}`} ref={ref}>
      <button
        type="button"
        className={`px-hb-run${iconOnly ? ' px-hb-run--ico' : ''}`}
        data-testid={`habit-start-${id}`}
        title={title}
        aria-label={iconOnly ? title : undefined}
        disabled={disabled}
        aria-haspopup={asks ? 'menu' : undefined}
        aria-expanded={asks ? menu : undefined}
        onClick={(ev) => {
          ev.stopPropagation();
          if (asks) setMenu((o) => !o);
          else void clock.start(entry, recent?.task.id);
        }}
      >
        <Ic name="play" />
        {!iconOnly && 'Start'}
      </button>
      {recent && (
        <button
          type="button"
          className="px-hb-run px-hb-run-pick"
          data-testid={`habit-pick-${id}`}
          title="Clock into another task"
          aria-label="Clock into another task"
          aria-haspopup="menu"
          aria-expanded={menu}
          disabled={disabled}
          onClick={(ev) => {
            ev.stopPropagation();
            setMenu((o) => !o);
          }}
        >
          <Ic name="chevd" />
        </button>
      )}
      {menu && (
        <div className="px-menu-pop px-hb-runmenu" role="menu" onClick={(ev) => ev.stopPropagation()}>
          <span className="px-hb-eyebrow">Clock into</span>
          {tasks.slice(0, 8).map((t) => {
            const at = clock.lastClockIn.get(t.task.id);
            return (
              <button key={t.task.id} type="button" role="menuitem" className="px-menu-item" data-testid={`habit-start-task-${t.task.id}`} onClick={() => { setMenu(false); void clock.start(entry, t.task.id); }}>
                <Ic name="play" />
                <span className="px-hb-ellip">{t.task.title}</span>
                {at !== undefined && <span className="px-hb-runmenu-ago">{agoText(at)}</span>}
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
}

/** When a clock-in was, short: "now", "25m", "3h", "2d", "5w". */
function agoText(at: number): string {
  const min = Math.max(0, (Date.now() - at) / 60000);
  if (min < 1) return 'now';
  if (min < 60) return `${Math.floor(min)}m`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}h`;
  if (min < 14 * 24 * 60) return `${Math.floor(min / (24 * 60))}d`;
  return `${Math.floor(min / (7 * 24 * 60))}w`;
}

// ── the card ──────────────────────────────────────────────────────────────

interface Slot {
  key: string;
  label: string;
  current: boolean;
  state: PentState;
  mark: PeriodMark | null;
  /** The day a click checks off (null: nothing to click). */
  day: IsoDate | null;
  title: string;
  /** The hover tip: which day (week, month…), then when it was checked off or the time logged. */
  tip: { head: string; lines: string[] };
  /** Checked off on a later day than the one (or the period) it counts for: wears an asterisk. */
  late: boolean;
}

/** Checked off on a later day: a small round-capped asterisk at the pentagon's top right. */
function LateMark({ testId }: { testId: string }) {
  return (
    <svg className="px-hb-late" viewBox="0 0 12 12" aria-hidden="true" data-testid={testId}>
      <path d="M6 1.5v9M2.1 3.75l7.8 4.5M2.1 8.25l7.8-4.5" />
    </svg>
  );
}

const shortDay = (d: IsoDate) => WEEKDAY[weekdayOf(d)]!.slice(0, 2);

/** "Week of 8 Dec", "December 2026", "Q4 2026", "2026". */
function periodHead(mode: BoardEntry['mode'], start: IsoDate): string {
  const at = new Date(`${start}T12:00:00Z`);
  if (mode === 'weekly') return `Week of ${dateText(at, undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
  if (mode === 'monthly') return dateText(at, undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  if (mode === 'quarterly') return `Q${Math.floor((Number(start.slice(5, 7)) - 1) / 3) + 1} ${start.slice(0, 4)}`;
  return start.slice(0, 4);
}

/** "3h 20m logged", "1h 10m of 4h logged" (a target or a time goal), or "Nothing logged" for a timed habit. */
function loggedLine(minutes: number, goal: number | null, timed: boolean): string | null {
  if (minutes <= 0) return timed ? 'Nothing logged' : null;
  return goal ? `${hm(minutes)} of ${hm(goal)} logged` : `${hm(minutes)} logged`;
}

/** A day met by the clock: a target reached, or a time goal crossed. */
export function byClock(e: BoardEntry, date: IsoDate): boolean {
  const d = e.history.days.find((x) => x.date === date);
  if (!d || !d.done) return false;
  return e.quota !== null || (e.target !== null && d.minutes >= e.target);
}

/** The last seven periods: days for a daily habit, weeks (months…) otherwise. */
export function slotsOf(e: BoardEntry, today: IsoDate, checkedLine: CheckedLine): Slot[] {
  const out: Slot[] = [];
  const clockOnly = e.kind === 'time';
  const timed = clockOnly || e.target !== null;
  const hint = (day: IsoDate | null, done: boolean) => (day ? [done ? 'Click to take it back' : 'Click to mark it done'] : []);
  if (isDailyMode(e.mode)) {
    for (let i = 6; i >= 0; i--) {
      const date = addDays(today, -i);
      const day = e.history.days.find((d) => d.date === date);
      const cur = i === 0;
      const active = !!day?.active;
      const done = !!day?.done;
      const mark = e.marks.find((m) => m.start === date) ?? null;
      const state: PentState = !active ? 'none' : done ? 1 : cur ? e.progress : (day?.progress ?? 0);
      const clocked = done && byClock(e, date);
      const late = !!day?.checkedAt && checkedLine.dayOf(day.checkedAt) !== date;
      const click = active && !clockOnly && !clocked ? date : null;
      const lines: string[] = [];
      if (!active) lines.push('Before it started');
      else {
        lines.push(day?.checkedAt ? checkedLine(day.checkedAt, date) : done ? 'Met by the clock' : cur ? 'Not done yet' : 'Not done');
        const logged = loggedLine(day?.minutes ?? 0, e.quota ?? e.target, timed);
        if (logged) lines.push(logged);
        lines.push(...hint(click, done));
      }
      out.push({
        key: date,
        label: cur ? 'Today' : shortDay(date),
        current: cur,
        state,
        mark,
        day: click,
        title: !active ? 'Before it started' : clocked ? 'Met by the clock' : done ? 'Done. Click to take it back' : clockOnly ? 'Met by the clock' : 'Mark it done',
        tip: { head: cur ? `Today, ${dayLabel(date).replace(/^[^,]*, /, '')}` : dayLabel(date), lines },
        late,
      });
    }
    return out;
  }
  const marks = e.marks.slice(-7);
  for (let i = 0; i < 7 - marks.length; i++) {
    out.push({ key: `pad-${i}`, label: '', current: false, state: 'none', mark: null, day: null, title: 'Before it started', tip: { head: 'Earlier', lines: ['Before it started'] }, late: false });
  }
  for (const m of marks) {
    const state: PentState = m.met ? 1 : m.current ? e.progress : m.progress;
    const clocked = m.met && (e.quota !== null || (m.doneOn !== null && byClock(e, m.doneOn)));
    const click = clockOnly || clocked ? null : m.met ? m.doneOn : m.current ? today : m.end;
    // the check-off that met it: on the day it was met, else the latest one inside it
    const days = e.history.days.filter((d) => d.active && d.date >= m.start && d.date <= m.end);
    const checked = days.find((d) => d.date === m.doneOn)?.checkedAt ?? [...days].reverse().find((d) => d.checkedAt)?.checkedAt ?? null;
    const late = !!checked && checkedLine.dayOf(checked) > m.end;
    const lines: string[] = [
      checked ? checkedLine(checked, null) : m.met && m.doneOn ? `Met by the clock ${dayLabel(m.doneOn)}` : m.current ? 'Not done yet' : 'Not done',
    ];
    const logged = loggedLine(m.minutes, e.quota, timed);
    if (logged) lines.push(logged);
    lines.push(...hint(click, m.met));
    const label = m.current
      ? 'This'
      : e.mode === 'weekly'
        ? `${Number(m.start.slice(8, 10))}/${Number(m.start.slice(5, 7))}`
        : e.mode === 'monthly'
          ? dateText(new Date(`${m.start}T12:00:00Z`), undefined, { month: 'short', timeZone: 'UTC' })
          : e.mode === 'quarterly'
            ? `Q${Math.floor((Number(m.start.slice(5, 7)) - 1) / 3) + 1}`
            : m.start.slice(0, 4);
    out.push({
      key: m.start,
      label,
      current: m.current,
      state,
      mark: m,
      day: click,
      title: clocked || clockOnly ? (m.met ? 'Met by the clock' : 'Met by the clock, never by a check-off') : m.met ? 'Done. Click to take it back' : 'Mark it done',
      tip: { head: m.current ? `This ${PERIOD_NOUN[e.mode]}` : periodHead(e.mode, m.start), lines },
      late,
    });
  }
  return out;
}

export interface CardActions {
  open: (id: string) => void;
  /** Check off `day`, or take back what met the period it is in. True when it asks first (a day other than today). */
  togglePeriod: (e: BoardEntry, mark: PeriodMark | null, day: IsoDate, met: boolean) => boolean;
}

export function HabitCard({ entry: e, today, clock, selected, actions }: { entry: BoardEntry; today: IsoDate; clock: HabitClock; selected: boolean; actions: CardActions }) {
  const v = e.view;
  const id = e.id;
  const skill = e.kind === 'skill' ? skillOf(e, today) : null;
  const timed = e.kind === 'time' || e.target !== null;
  const curMark = e.marks.at(-1) ?? null;
  const currentByClock = e.met && (e.quota !== null || byClock(e, isDailyMode(e.mode) ? today : (curMark?.doneOn ?? today)));
  const stop = (ev: MouseEvent) => ev.stopPropagation();
  const checkedLine = useCheckedLine();
  const slots = skill ? [] : slotsOf(e, today, checkedLine);
  // the hovered (or focused) period: kept by key so its tip follows a click that changes it
  const [tip, setTip] = useState<{ key: string; x: number; y: number; below: boolean } | null>(null);
  useEffect(() => {
    if (!tip) return;
    const hide = () => setTip(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [tip]);
  const showTip = (key: string) => (ev: { currentTarget: HTMLElement }) => {
    const box = ev.currentTarget.getBoundingClientRect();
    const below = box.top < 80;
    const x = Math.min(window.innerWidth - TIP_HALF, Math.max(TIP_HALF, box.left + box.width / 2));
    setTip({ key, x, y: below ? box.bottom : box.top, below });
  };
  const hideTip = () => setTip(null);
  const tipSlot = tip ? slots.find((s) => s.key === tip.key) : undefined;

  const markPill = (
    <button
      type="button"
      className={`px-hb-mark${e.met ? ' px-hb-mark--on' : ''}`}
      data-testid={`habit-check-${id}`}
      aria-pressed={e.met}
      disabled={currentByClock}
      title={currentByClock ? 'Met by the clock' : e.met ? 'Done. Click to take it back' : `Mark it done ${PERIOD_THIS[e.mode]}`}
      onClick={(ev) => {
        stop(ev);
        actions.togglePeriod(e, curMark?.current ? curMark : null, e.met ? (curMark?.doneOn ?? today) : today, e.met);
      }}
    >
      <HabitPent state={e.met ? 1 : 0} size={15} hex={e.met ? 'var(--px-green)' : 'var(--px-accent)'} />
      {e.met ? 'Done' : 'Mark done'}
    </button>
  );

  return (
    <li
      className={`px-card px-hb-card${selected ? ' px-hb-card--sel' : ''}${e.met ? ' px-hb-card--ok' : ''}`}
      data-testid={`habit-card-${id}`}
      data-kind={e.kind}
      onClick={() => actions.open(id)}
    >
      <div className="px-hb-top">
        <VisionMark hex={e.hex} />
        <RunningDot running={(timed || e.kind === 'skill') && clock.runningFor(e).length > 0} />
        <button type="button" className="px-hb-open" data-testid={`habit-edit-${id}`} aria-expanded={selected} onClick={(ev) => { stop(ev); actions.open(id); }}>
          {v.habit.title}
        </button>
        {e.kind !== 'habit' && <KindTag kind={e.kind} />}
        {skill ? (
          <LevelMark level={skill.level} frac={skill.frac} size={26} title={`Level ${skill.level}${skill.next !== null ? `, ${Math.round(skill.frac * 100)}% to level ${skill.level + 1}` : ' (max)'}`} />
        ) : (
          <Flame n={v.streak.current} testId={`streak-${id}`} />
        )}
      </div>
      <div className="px-hb-sub" data-testid={`habit-stats-${id}`}>{cadText(e)}</div>
      {skill ? (
        <div className="px-hb-skill">
          {v.habit.level_thresholds_hours.length > 0 && <Ladder levels={v.habit.level_thresholds_hours} hours={skill.hours} />}
          <small data-testid={`practice-${id}`}>
            <b>{skill.hours.toFixed(1)}h</b> practiced
            {skill.next !== null
              ? skill.weeks !== null
                ? ` · level ${skill.level + 1} in ~${skill.weeks} wk at ${skill.pace.toFixed(1)}h/wk`
                : ` · level ${skill.level + 1} at ${skill.next}h`
              : v.habit.level_thresholds_hours.length > 0
                ? ' · every level in'
                : ''}
          </small>
        </div>
      ) : (
        <div className="px-hb-strip" role="group" aria-label={`Last ${PERIOD_NOUN[e.mode]}s`}>
          {slots.map((s) => {
            const label = `${s.tip.head}: ${s.tip.lines.join(', ')}`;
            const hover = { onMouseEnter: showTip(s.key), onMouseLeave: hideTip, onFocus: showTip(s.key), onBlur: hideTip };
            return (
              <div key={s.key} className={s.current ? 'px-hb-strip-cur' : undefined}>
                {s.day ? (
                  <button
                    type="button"
                    className="px-hb-hk"
                    aria-label={label}
                    aria-pressed={s.state === 1}
                    data-testid={`habit-day-${id}-${s.key}`}
                    {...hover}
                    onClick={(ev) => {
                      stop(ev);
                      // the confirm covers the page: its tip would float over it
                      if (actions.togglePeriod(e, s.mark, s.day!, s.state === 1)) hideTip();
                    }}
                  >
                    <HabitPent state={s.state} size={15} hex={e.hex} today={s.current} />
                    {s.late && <LateMark testId={`habit-late-${id}-${s.key}`} />}
                  </button>
                ) : (
                  <span className="px-hb-hk" role="img" aria-label={label} data-testid={`habit-day-${id}-${s.key}`} {...hover}>
                    <HabitPent state={s.state} size={15} hex={e.hex} today={s.current} />
                    {s.late && <LateMark testId={`habit-late-${id}-${s.key}`} />}
                  </span>
                )}
                <span>{s.label}</span>
              </div>
            );
          })}
        </div>
      )}
      {tip &&
        tipSlot &&
        createPortal(
          <div className={`px-hr-tip${tip.below ? ' px-hr-tip--below' : ''}`} role="tooltip" style={{ left: tip.x, top: tip.y }} data-testid={`habit-day-tip-${id}`}>
            <b>{tipSlot.tip.head}</b>
            {tipSlot.tip.lines.map((l) => (
              <span key={l}>{l}</span>
            ))}
          </div>,
          document.body,
        )}
      <div className="px-hb-foot">
        <div className="px-hb-now">
          <span data-testid={e.quota !== null ? `quota-${id}` : `habit-now-${id}`}>{e.met ? <b>{nowText(e, today)}</b> : nowText(e, today)}</span>
          {timed && (
            <div data-testid={`ring-${id}`} data-fill={e.progress.toFixed(3)}>
              <Bar fill={e.progress} ok={e.met} />
            </div>
          )}
        </div>
        {!timed && markPill}
        {(timed || e.kind === 'skill') && <ClockButton entry={e} clock={clock} iconOnly={!timed} />}
      </div>
    </li>
  );
}
