/**
 * The habits of one journal day, as a row of doors: each fills with the day's (or
 * its week's, month's…) progress and ticks once met.
 *
 * Pressing one: a habit that is simply done or not is checked off at once. One with
 * minutes to reach offers its timer today and is never checked off by hand: the time
 * clocked does that. A skill with no minutes to reach offers both. On an earlier day a
 * press checks it off for that day (not a time goal, which only its clocked time meets),
 * and taking a check-off back asks first, as on Habits & Skills.
 *
 * My Day lists them under its door (`look="list"`): a round check instead of the small
 * door, or for a clocked one a ring that fills, and what it has so far ("18/30m"). In both
 * looks, today's wears the pulsing dot while a task that counts towards it is clocked in.
 */
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';

import type { IsoDate } from '@prisms/core';
import { Ic, useCommands, type CommandContext } from '@prisms/ui';

import { hm, isDailyMode, PERIOD_THIS } from '../habit-board';
import { AnchorPop } from './AnchorPop';
import { CheckFace } from './CheckFace';
import { Door } from './Door';
import { byClock, nowText, useHabitClock } from './HabitCard';
import { dayLabel } from '../journal-dates';
import { RunningDot } from './RunningDot';
import { useBoardNow } from './useBoardNow';
import { useDayHabits, type DayHabit } from './useHabitBoard';

/** How it stands on that day, in a few words. */
export function habitDayText({ entry: e, day, mark, met }: DayHabit, date: IsoDate, today: IsoDate): string {
  const streak = date === today && e.view.streak.current > 1 ? `, ${e.view.streak.current} in a row` : '';
  if (date === today) return nowText(e, today) + streak;
  if (isDailyMode(e.mode)) {
    const goal = e.target ?? e.quota;
    if (met) return day.minutes > 0 ? `Done, ${hm(day.minutes)}` : 'Done';
    return day.minutes > 0 && goal ? `${hm(day.minutes)} of ${hm(goal)}` : 'Not done';
  }
  const period = PERIOD_THIS[e.mode].replace('this', 'that');
  return met ? `Done ${mark?.doneOn && mark.doneOn !== date ? `on ${dayLabel(mark.doneOn)}` : period}` : `Not done ${period}`;
}

type Ask = { id: string; kind: 'clock' } | { id: string; kind: 'undo'; days: IsoDate[] };

/** The minutes that check it off by the clock (a daily target or a time goal), when it has any. */
function goalOf({ entry: e }: DayHabit): number | null {
  const goal = e.target ?? e.quota;
  return goal !== null && goal > 0 ? goal : null;
}

/** Time counts towards it: a time goal, a skill, or a habit with minutes to reach. */
const isClocked = ({ entry: e }: DayHabit): boolean => e.kind !== 'habit' || e.target !== null;

/** What a clocked habit has so far of its goal: "18/30m", or nothing once it is met. */
function soFar(h: DayHabit): string | null {
  const e = h.entry;
  const goal = goalOf(h);
  if (h.met || goal === null) return null;
  const minutes = Math.floor(e.target !== null ? h.day.minutes : (e.view.quota?.minutes ?? 0));
  return goal % 60 === 0 && goal > 60 ? `${hm(minutes)}/${hm(goal)}` : `${minutes}/${goal}m`;
}

export function DayHabits({ date, today, ctx, onToast, look = 'doors' }: { date: IsoDate; today: IsoDate; ctx: CommandContext; onToast: (message: ReactNode) => void; look?: 'doors' | 'list' }) {
  const list = look === 'list';
  const now = useBoardNow();
  const habits = useDayHabits(now, date);
  const clock = useHabitClock(now, ctx);
  const commands = useCommands(ctx);
  const anchor = useRef<HTMLElement | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);

  // nothing tracked, or a day still to come
  if (habits.length === 0) return null;

  /**
   * The days whose check-off met this period: what taking it back would remove. None once the
   * clock met it: the check-off it has then was written by the app (`useHabitAutoComplete`), and
   * the time would still stand without it.
   */
  const checkedDays = (h: DayHabit): IsoDate[] => {
    if (h.entry.kind === 'time') return [];
    const from = isDailyMode(h.entry.mode) ? date : (h.mark?.start ?? date);
    const to = isDailyMode(h.entry.mode) ? date : (h.mark?.end ?? date);
    const days = h.entry.history.days.filter((d) => d.date >= from && d.date <= to);
    if (days.some((d) => byClock(h.entry, d.date))) return [];
    return days.filter((d) => d.checkedAt !== null).map((d) => d.date);
  };
  const uncheck = (h: DayHabit, days: readonly IsoDate[]) => {
    for (const d of days) void commands.uncheckHabit({ habitId: h.entry.id, occurrenceDate: d });
  };
  const toggle = (h: DayHabit) => {
    if (!h.met && h.entry.kind === 'time') return onToast(<><b>{h.entry.view.habit.title}</b> is met by the time clocked, not by a check-off</>);
    if (!h.met) return void commands.checkOffHabit({ habitId: h.entry.id, occurrenceDate: date });
    const days = checkedDays(h);
    if (days.length === 0) return onToast(<><b>{h.entry.view.habit.title}</b> was met by the time clocked</>);
    if (days.some((d) => d !== today)) return setAsk({ id: h.entry.id, kind: 'undo', days });
    uncheck(h, days);
  };
  const press = (h: DayHabit, el: HTMLElement) => {
    anchor.current = el;
    if (ask?.id === h.entry.id) return setAsk(null);
    if (date === today && isClocked(h)) setAsk({ id: h.entry.id, kind: 'clock' });
    else toggle(h);
  };

  const asked = ask && habits.find((h) => h.entry.id === ask.id);
  const running = asked ? clock.runningFor(asked.entry) : [];
  const nothingToClock = asked?.entry.kind === 'time' && clock.tasksFor(asked.entry).length === 0;
  const goal = asked ? goalOf(asked) : null;
  // with minutes to reach, only the clock checks it off; a check-off it already has can still be cleared
  const byHand = asked ? (asked.met ? checkedDays(asked).length > 0 : goal === null) : false;
  const close = () => setAsk(null);

  return (
    <div className={list ? 'px-dy-habits' : 'px-dl-habits'} data-testid="day-habits" role="group" aria-label="Habits">
      {list && <h2>Habits</h2>}
      {habits.map((h) => {
        const live = date === today && isClocked(h) && clock.runningFor(h.entry).length > 0;
        const text = habitDayText(h, date, today) + (live ? ', clocked in' : '');
        return (
          <button
            key={h.entry.id}
            type="button"
            className={list ? 'px-dy-habit' : 'px-dl-habit'}
            data-testid={`day-habit-${h.entry.id}`}
            data-met={h.met}
            aria-pressed={h.met}
            title={text}
            aria-label={`${h.entry.view.habit.title}: ${text}`}
            onClick={(e) => press(h, e.currentTarget)}
          >
            {!list ? (
              <><Door share={h.progress * 0.97} hex={h.entry.hex} size={26} done={h.met} /><RunningDot running={live} /></>
            ) : goalOf(h) !== null && !h.met ? (
              <i className="px-dy-ring" style={{ '--p': Math.max(0, Math.min(1, h.progress)) } as CSSProperties}>{live ? <RunningDot running /> : <Ic name="play" className="px-ic px-ic--solid" />}</i>
            ) : (
              <><i className={`px-ckb${h.met ? ' px-ckb--done' : ''}`}><CheckFace /></i><RunningDot running={live} /></>
            )}
            <span>{h.entry.view.habit.title}</span>
            {list && soFar(h) !== null && <small>{soFar(h)}</small>}
          </button>
        );
      })}
      {ask && asked && (
        <AnchorPop anchor={anchor} onClose={close} width={ask.kind === 'undo' ? 260 : 210} label={asked.entry.view.habit.title} className="px-pjf-pop px-jn-pop" testId="day-habit-pop">
          {ask.kind === 'undo' ? (
            <div className="px-jn-ask">
              <p>Take back the check-off for {ask.days.map((d) => dayLabel(d, true)).join(', ')}?</p>
              <button type="button" className="px-jn-btn px-jn-btn--red" data-testid="day-habit-undo" onClick={() => { uncheck(asked, ask.days); close(); }}>Take it back</button>
              <button type="button" className="px-jn-btn" onClick={close}>Keep it</button>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="px-jn-opt"
                data-testid="day-habit-clock"
                disabled={running.length === 0 && (clock.onBreak || nothingToClock)}
                title={clock.onBreak ? 'On a break' : nothingToClock ? 'No open tasks to clock into' : undefined}
                onClick={() => {
                  if (running.length > 0) clock.stop(running);
                  else void clock.start(asked.entry);
                  close();
                }}
              >
                <Ic name={running.length > 0 ? 'stop' : 'play'} />
                <span>{running.length > 0 ? 'Stop' : 'Start now'}</span>
              </button>
              {byHand && (
                <button type="button" className="px-jn-opt" data-testid="day-habit-check" onClick={() => { close(); toggle(asked); }}>
                  <Ic name={asked.met ? 'x' : 'check'} />
                  <span>{asked.met ? 'Clear the check-off' : 'Count it as done'}</span>
                </button>
              )}
              {!asked.met && goal !== null && (
                <div className="px-jn-opt-h" data-testid="day-habit-goal">
                  {nothingToClock ? 'No open tasks to clock into' : `Done once ${hm(goal)} is clocked`}
                </div>
              )}
            </>
          )}
        </AnchorPop>
      )}
    </div>
  );
}
