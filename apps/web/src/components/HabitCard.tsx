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

import { addDays, ancestorsOf, daysBetween, weekStart, type Instant, type IsoDate } from '@prisms/core';
import { Ic, useCommands, useNodeTree, useRunningTimers, useWorklist, type CommandContext, type RunningTimer, type WorklistItem } from '@prisms/ui';

import { hm, isDailyMode, PERIOD_NOUN, PERIOD_THIS, weeksToNext, minutesBetween, type PeriodMark } from '../habit-board';
import { Bar, Flame, HabitPent, KindTag, Ladder, LevelMark, type PentState } from './HabitMarks';
import { useTimers } from './Timers';
import type { BoardEntry } from './useHabitBoard';
import { VisionMark } from './VisionMark';
import { tr } from '../terms';

const PER: Record<string, string> = { day: 'a day', week: 'a week', month: 'a month', quarter: 'a quarter', year: 'a year' };
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdayOf = (d: IsoDate) => new Date(`${d}T12:00:00Z`).getUTCDay();

/** "today", "yesterday", "on Tuesday", or "on 3 Nov". */
export function dayWord(d: IsoDate, today: IsoDate): string {
  const ago = daysBetween(d, today);
  if (ago <= 0) return 'today';
  if (ago === 1) return 'yesterday';
  if (ago < 7) return `on ${WEEKDAY[weekdayOf(d)]}`;
  return `on ${new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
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
  /** Open tasks whose clocked time counts for it. */
  tasksFor: (e: BoardEntry) => WorklistItem[];
  /** Its timers running now. */
  runningFor: (e: BoardEntry) => RunningTimer[];
  /** Clock in: to `taskId`, or its only open task, or (not for a time goal) a new session named after it. */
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
  const tasksFor = useCallback((e: BoardEntry) => worklist.filter((i) => counts(e, i.task.id, i.task.habit_id)), [worklist, counts]);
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
  return { tasksFor, runningFor, start, stop, onBreak: activeBreak !== null };
}

/** Start / stop. With several open tasks to clock into, Start asks which. */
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
  const title = clock.onBreak ? 'On a break' : none ? `${tr('No open tasks in ')}${entry.view.quota?.nodeTitle ?? 'it'} to clock into` : 'Start the timer';
  const pick = tasks.length > 1;
  return (
    <span className="px-menu" ref={ref}>
      <button
        type="button"
        className={`px-hb-run${iconOnly ? ' px-hb-run--ico' : ''}`}
        data-testid={`habit-start-${id}`}
        title={title}
        aria-label={iconOnly ? title : undefined}
        disabled={clock.onBreak || none}
        aria-haspopup={pick ? 'menu' : undefined}
        aria-expanded={pick ? menu : undefined}
        onClick={(ev) => {
          ev.stopPropagation();
          if (pick) setMenu((o) => !o);
          else void clock.start(entry);
        }}
      >
        <Ic name="play" />
        {!iconOnly && 'Start'}
      </button>
      {menu && (
        <div className="px-menu-pop px-hb-runmenu" role="menu" onClick={(ev) => ev.stopPropagation()}>
          <span className="px-hb-eyebrow">Clock into</span>
          {tasks.slice(0, 8).map((t) => (
            <button key={t.task.id} type="button" role="menuitem" className="px-menu-item" data-testid={`habit-start-task-${t.task.id}`} onClick={() => { setMenu(false); void clock.start(entry, t.task.id); }}>
              <Ic name="play" />
              <span className="px-hb-ellip">{t.task.title}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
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
}

const shortDay = (d: IsoDate) => WEEKDAY[weekdayOf(d)]!.slice(0, 2);

/** A day met by the clock: a target reached, or a time goal crossed. */
export function byClock(e: BoardEntry, date: IsoDate): boolean {
  const d = e.history.days.find((x) => x.date === date);
  if (!d || !d.done) return false;
  return e.quota !== null || (e.target !== null && d.minutes >= e.target);
}

/** The last seven periods: days for a daily habit, weeks (months…) otherwise. */
export function slotsOf(e: BoardEntry, today: IsoDate): Slot[] {
  const out: Slot[] = [];
  const clockOnly = e.kind === 'time';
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
      out.push({
        key: date,
        label: cur ? 'Today' : shortDay(date),
        current: cur,
        state,
        mark,
        day: active && !clockOnly && !clocked ? date : null,
        title: !active ? 'Before it started' : clocked ? 'Met by the clock' : done ? 'Done. Click to take it back' : clockOnly ? 'Met by the clock' : 'Mark it done',
      });
    }
    return out;
  }
  const marks = e.marks.slice(-7);
  for (let i = 0; i < 7 - marks.length; i++) out.push({ key: `pad-${i}`, label: '', current: false, state: 'none', mark: null, day: null, title: 'Before it started' });
  for (const m of marks) {
    const state: PentState = m.met ? 1 : m.current ? e.progress : m.progress;
    const clocked = m.met && (e.quota !== null || (m.doneOn !== null && byClock(e, m.doneOn)));
    const label = m.current
      ? 'This'
      : e.mode === 'weekly'
        ? `${Number(m.start.slice(8, 10))}/${Number(m.start.slice(5, 7))}`
        : e.mode === 'monthly'
          ? new Date(`${m.start}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' })
          : e.mode === 'quarterly'
            ? `Q${Math.floor((Number(m.start.slice(5, 7)) - 1) / 3) + 1}`
            : m.start.slice(0, 4);
    out.push({
      key: m.start,
      label,
      current: m.current,
      state,
      mark: m,
      day: clockOnly || clocked ? null : m.met ? m.doneOn : m.current ? today : m.end,
      title: clocked || clockOnly ? (m.met ? 'Met by the clock' : 'Met by the clock, never by a check-off') : m.met ? 'Done. Click to take it back' : 'Mark it done',
    });
  }
  return out;
}

export interface CardActions {
  open: (id: string) => void;
  /** Check off `day`, or take back what met the period it is in. */
  togglePeriod: (e: BoardEntry, mark: PeriodMark | null, day: IsoDate, met: boolean) => void;
}

export function HabitCard({ entry: e, today, clock, selected, actions }: { entry: BoardEntry; today: IsoDate; clock: HabitClock; selected: boolean; actions: CardActions }) {
  const v = e.view;
  const id = e.id;
  const skill = e.kind === 'skill' ? skillOf(e, today) : null;
  const timed = e.kind === 'time' || e.target !== null;
  const curMark = e.marks.at(-1) ?? null;
  const currentByClock = e.met && (e.quota !== null || byClock(e, isDailyMode(e.mode) ? today : (curMark?.doneOn ?? today)));
  const stop = (ev: MouseEvent) => ev.stopPropagation();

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
          {slotsOf(e, today).map((s) => (
            <div key={s.key} className={s.current ? 'px-hb-strip-cur' : undefined}>
              {s.day ? (
                <button
                  type="button"
                  className="px-hb-hk"
                  title={s.title}
                  aria-label={`${s.label || 'Earlier'}: ${s.title}`}
                  aria-pressed={s.state === 1}
                  data-testid={`habit-day-${id}-${s.key}`}
                  onClick={(ev) => {
                    stop(ev);
                    actions.togglePeriod(e, s.mark, s.day!, s.state === 1);
                  }}
                >
                  <HabitPent state={s.state} size={15} hex={e.hex} today={s.current} />
                </button>
              ) : (
                <span className="px-hb-hk" title={s.title}>
                  <HabitPent state={s.state} size={15} hex={e.hex} today={s.current} />
                </span>
              )}
              <span>{s.label}</span>
            </div>
          ))}
        </div>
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
