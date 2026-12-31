/**
 * The top of My Day: what is happening now, large, and what comes next.
 *
 * A running task shows its time, what is left of its estimate and the step it is at, with
 * Break, Stop and Done. The one started last is the large one; any others running beside
 * it (split focus) follow as a line each. On a break it says until when, and what it goes
 * back to. The top bar's timer stays away on this screen: this is the same timer.
 *
 * Testids: day-now, run-banner (one per timer), run-clock-out-<task>, run-done-<task>,
 * run-break, myday-break, myday-break-countdown, myday-break-end, myday-break-resume,
 * day-next, day-next-start.
 */
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

import { isoToEpochMillis, type Node, type TaskStep } from '@prisms/core';
import { Ic, useTaskProgress, type PrismsCommands, type RunningTimer } from '@prisms/ui';

import { breakEndsAt, breakRemainingMs, formatCountdown, ON_BREAK_TITLE, type ActiveBreak } from '../break';
import type { ClockFormat } from '../clock-format';
import { formatElapsed } from '../format';
import { clockText, type DayClock, type DayTask } from '../myday-page';
import { shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import type { DayActions } from './useDayActions';
import type { TimersApi } from './Timers';
import { useSecondClock } from './useSecondClock';

const calm = (): boolean => typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The box eases to the height of what it now holds, so what is under it slides instead of jumping. */
export function useEasedHeight(): RefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement>(null);
  const was = useRef<number | null>(null);
  const moving = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const shown = moving.current?.playState === 'running' ? el.offsetHeight : was.current;
    moving.current?.cancel();
    const height = el.offsetHeight;
    was.current = height;
    if (shown === null || Math.abs(shown - height) < 1 || calm() || typeof el.animate !== 'function') return;
    moving.current = el.animate({ height: [`${shown}px`, `${height}px`], overflow: ['clip', 'clip'] }, { duration: 260, easing: 'cubic-bezier(.2, .7, .2, 1)' });
  });
  return ref;
}

/** One timer's elapsed time: on its own, so only it is drawn each second. */
function RunClock({ timer }: { timer: RunningTimer }) {
  const now = useSecondClock();
  return <b className="px-dy-clock" data-testid={`run-clock-${timer.entry.task_id}`}>{formatElapsed(Math.max(0, now - isoToEpochMillis(timer.entry.started_at)))}</b>;
}

/** "16m left of 45m", "5m over 45m". */
export function leftText(estimate: number | null, worked: number): string {
  if (estimate === null || estimate <= 0) return 'No time set';
  const left = estimate - worked;
  if (left >= 1) return `${shortMinutes(left)} left of ${shortMinutes(estimate)}`;
  return left > -1 ? `At its ${shortMinutes(estimate)}` : `${shortMinutes(-left)} over ${shortMinutes(estimate)}`;
}

function RunLeft({ task }: { task: Node }) {
  const live = useTaskProgress(task.id, useSecondClock());
  const worked = live?.consumedMinutes ?? 0;
  const over = task.estimate_minutes !== null && worked > task.estimate_minutes + 1;
  return (
    <span className={over ? 'px-dy-over' : undefined} data-testid={`run-left-${task.id}`}>
      {leftText(task.estimate_minutes, worked)}
    </span>
  );
}

function Break({ brk, clock, format, timers }: { brk: ActiveBreak; clock: DayClock; format: ClockFormat; timers: TimersApi }) {
  const left = breakRemainingMs(brk, useSecondClock());
  const over = left <= -1000;
  const back = brk.tasks.map((t) => t.title).join(', ');
  return (
    <div className={`px-dy-run${over ? ' px-dy-run--over' : ''}`} data-testid="myday-break">
      <div className="px-dy-main">
        <h2>{over ? 'Your break is over' : `On a break until ${clockText(clock, clock.of(breakEndsAt(brk)), format)}`}</h2>
        <div className="px-dy-sub">
          <b className="px-dy-clock" data-testid="myday-break-countdown">{formatCountdown(left)}</b>
          {back && <span>Then back to {back}</span>}
        </div>
      </div>
      <div className="px-dy-go">
        <button type="button" className="px-dy-tb" data-testid="myday-break-end" onClick={() => void timers.endBreak()}>End break</button>
        {back && (
          <button type="button" className="px-btn px-btn--primary" data-testid="myday-break-resume" onClick={() => void timers.resumeFromBreak()}>
            <Ic name="play" className="px-ic px-ic--solid" /> Back to it
          </button>
        )}
      </div>
    </div>
  );
}

export function DayNow({ timers, splitWays, brk, next, steps, lock, clock, format, hydrated, act, commands, api }: {
  /** Earliest clock-in first. */
  timers: readonly RunningTimer[];
  splitWays: number;
  brk: ActiveBreak | null;
  next: DayTask | null;
  steps: ReadonlyMap<string, readonly TaskStep[]>;
  /** Why nothing can be started now, or null. */
  lock: string | null;
  clock: DayClock;
  format: ClockFormat;
  hydrated: boolean;
  act: DayActions;
  commands: PrismsCommands;
  api: TimersApi;
}) {
  const box = useEasedHeight();
  const lead = timers.at(-1);
  const beside = timers.slice(0, -1).reverse();
  const buttons = (t: RunningTimer, small: boolean): ReactNode => (
    <>
      <button type="button" className="px-dy-tb" data-testid={`run-clock-out-${t.entry.task_id}`} aria-label={`Stop ${t.task?.title ?? tr('this task')}`} onClick={() => void api.clockOut([t])}>Stop</button>
      <button type="button" className={small ? 'px-dy-tb' : 'px-btn px-btn--primary'} data-testid={`run-done-${t.entry.task_id}`} aria-label={`Done with ${t.task?.title ?? tr('this task')}`} onClick={() => act.finish(t)}>
        {!small && <Ic name="check" />} Done
      </button>
    </>
  );
  const step = lead && steps.get(lead.entry.task_id)?.find((s) => !s.done);

  return (
    <section ref={box} className="px-dy-nowbox" aria-label="Now and next" data-testid="day-now">
      {brk && !lead ? (
        <Break brk={brk} clock={clock} format={format} timers={api} />
      ) : lead ? (
        <div key={lead.entry.id} className="px-dy-run px-dy-in" data-testid="run-banner" data-task={lead.entry.task_id}>
          <div className="px-dy-main">
            <h2>
              <button type="button" data-testid={`run-open-${lead.entry.task_id}`} aria-haspopup="dialog" title={tr('Open task details')} onClick={() => act.details(lead.entry.task_id)}>
                {lead.task?.title ?? tr('Running task')}
              </button>
            </h2>
            <div className="px-dy-sub">
              <RunClock timer={lead} />
              {lead.task && <RunLeft task={lead.task} />}
              {splitWays > 1 && <span title="Timers running together share the time equally">logging 1/{splitWays}</span>}
              {step && (
                <span className="px-dy-step">
                  <button type="button" className="px-ss-ck" data-testid={`run-step-${step.id}`} aria-label={`Check off ${step.title}`} onClick={() => void commands.toggleStep(step.id, true)}><Ic name="check" /></button>
                  <span>{step.title}</span>
                </span>
              )}
            </div>
          </div>
          <div className="px-dy-go">
            <button type="button" className="px-dy-tb" data-testid="run-break" title="Stop everything for a while, then pick it back up" onClick={() => void api.takeBreak()}>Break</button>
            {buttons(lead, false)}
          </div>
        </div>
      ) : (
        <div className="px-dy-run" data-testid="day-idle">
          <div className="px-dy-main">
            <h2>{!hydrated ? <span className="px-skeleton px-dy-wait" aria-hidden="true" /> : next ? 'Nothing running' : 'Nothing left for today'}</h2>
          </div>
        </div>
      )}
      {beside.map((t) => (
        <div key={t.entry.id} className="px-dy-beside px-dy-in" data-testid="run-banner" data-task={t.entry.task_id}>
          <RunClock timer={t} />
          <button type="button" className="px-dy-name" aria-haspopup="dialog" onClick={() => act.details(t.entry.task_id)}>{t.task?.title ?? tr('Running task')}</button>
          {buttons(t, true)}
        </div>
      ))}
      {next && (
        <div className="px-dy-next" data-testid="day-next" data-day-task={next.id}>
          <small>Next{next.span && next.span.to > clock.of(Date.now()) ? ` at ${clockText(clock, next.span.from, format)}` : ''}</small>
          <button type="button" className="px-dy-name" aria-haspopup="dialog" title={tr('Open task details')} onClick={() => act.details(next.id)}>{next.task.title}</button>
          <button type="button" className={lead || brk ? 'px-dy-tb' : 'px-btn px-btn--primary px-btn--sm'} data-testid="day-next-start" disabled={lock !== null} title={brk ? ON_BREAK_TITLE : (lock ?? undefined)} onClick={() => act.start(next)}>
            <Ic name="play" className="px-ic px-ic--solid" /> Start
          </button>
        </div>
      )}
    </section>
  );
}
