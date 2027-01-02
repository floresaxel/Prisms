/**
 * The door: what you are clocked in to, over a whole side of My Day. It fills from the
 * floor up as its time is used (with no time set, as the next fixed thing comes nearer),
 * and every step of the task is on it. The timer started last has it; the others run
 * under it, a tile each, and a press on one brings it to the front. With nothing running
 * it is hollow and says what is next; on a break, until when and what it goes back to.
 * The top bar's own timer stays away on this screen: this is the same timer.
 *
 * Testids: day-now, run-banner (one per timer), run-clock-<task>, run-left-<task>,
 * run-estimate-<minutes>, run-step-<step>, run-clock-out-<task>, run-done-<task>, run-front-<task>,
 * run-break, myday-break, myday-break-countdown, myday-break-end, myday-break-resume,
 * day-idle, day-next-start, day-idle-open.
 */
import { memo, type CSSProperties, type ReactNode } from 'react';

import { isoToEpochMillis, type Node, type TaskStep } from '@prisms/core';
import { Ic, useTaskProgress, type PrismsCommands, type RunningTimer } from '@prisms/ui';

import { breakEndsAt, breakRemainingMs, formatCountdown, ON_BREAK_TITLE, type ActiveBreak } from '../break';
import type { ClockFormat } from '../clock-format';
import { formatElapsed } from '../format';
import { estimateFromNow, fullness, type DayStop } from '../myday-door';
import { clockText, type DayClock, type DayTask } from '../myday-page';
import { shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import { CheckFace } from './CheckFace';
import type { DayActions } from './useDayActions';
import type { TimersApi } from './Timers';
import { useSecondClock } from './useSecondClock';

/** What a task with no time can be given at a press. */
const GIVE = [15, 30, 60] as const;

/** One timer's elapsed time: on its own, so only it is drawn each second. */
function RunClock({ timer, big = false }: { timer: RunningTimer; big?: boolean }) {
  const ms = Math.max(0, useSecondClock() - isoToEpochMillis(timer.entry.started_at));
  return (
    <b className={big ? 'px-dy-big' : 'px-dy-clock'} data-long={big && ms >= 3_600_000 ? '' : undefined} data-testid={`run-clock-${timer.entry.task_id}`}>
      {formatElapsed(ms)}
    </b>
  );
}

/** "16m left of 45m", "5m over 45m". */
export function leftText(estimate: number | null, worked: number): string {
  if (estimate === null || estimate <= 0) return 'No time set';
  const left = estimate - worked;
  if (left >= 1) return `${shortMinutes(left)} left of ${shortMinutes(estimate)}`;
  return left > -1 ? `At its ${shortMinutes(estimate)}` : `${shortMinutes(-left)} over ${shortMinutes(estimate)}`;
}

const useWorked = (task: Node): number => useTaskProgress(task.id, useSecondClock())?.consumedMinutes ?? 0;

/** What is left of its time, or a press to say how long it will take. */
function RunLeft({ task, onGive }: { task: Node; onGive: (minutes: number) => void }) {
  const worked = useWorked(task);
  if (!task.estimate_minutes) {
    return (
      <span className="px-dy-give">
        <span data-testid={`run-left-${task.id}`}>No time set</span>
        {GIVE.map((m) => (
          <button key={m} type="button" className="px-dy-tb" data-testid={`run-estimate-${m}`} title={`Give it ${shortMinutes(m)} from now`} onClick={() => onGive(estimateFromNow(worked, m))}>{shortMinutes(m)}</button>
        ))}
      </span>
    );
  }
  return <span className={worked > task.estimate_minutes + 1 ? 'px-dy-over' : undefined} data-testid={`run-left-${task.id}`}>{leftText(task.estimate_minutes, worked)}</span>;
}

/** The filled part of the door; its top edge is where you are in the time you gave it. */
function Fill({ task, from, until, clock }: { task: Node; from: number; until: number; clock: DayClock }) {
  const now = useSecondClock();
  const worked = useTaskProgress(task.id, now)?.consumedMinutes ?? 0;
  const share = fullness({ estimate: task.estimate_minutes, worked, from, now: clock.of(now), until });
  return <i className="px-dy-fill" data-testid="run-fill" aria-hidden="true" style={{ transform: `scaleY(${share.toFixed(4)})` }} />;
}

function Break({ brk, clock, format, timers }: { brk: ActiveBreak; clock: DayClock; format: ClockFormat; timers: TimersApi }) {
  const left = breakRemainingMs(brk, useSecondClock());
  const over = left <= -1000;
  const back = brk.tasks.map((t) => t.title).join(', ');
  return (
    <div className="px-dy-door px-dy-door--idle" data-over={over || undefined} data-testid="myday-break">
      <p className="px-dy-nowk">{over ? 'Your break is over' : `On a break until ${clockText(clock, clock.of(breakEndsAt(brk)), format)}`}</p>
      <b className="px-dy-clock" data-testid="myday-break-countdown">{formatCountdown(left)}</b>
      <h2>{back ? `Then back to ${back}` : 'Taking a break'}</h2>
      <div className="px-dy-go">
        {back && (
          <button type="button" className="px-btn px-btn--primary" data-testid="myday-break-resume" onClick={() => void timers.resumeFromBreak()}>
            <Ic name="play" className="px-ic px-ic--solid" /> Back to it
          </button>
        )}
        <button type="button" className={back ? 'px-dy-tb' : 'px-btn px-btn--primary'} data-testid="myday-break-end" onClick={() => void timers.endBreak()}>End break</button>
      </div>
    </div>
  );
}

export const DayDoor = memo(function DayDoor({ timers, lead, splitWays, brk, next, waiting, steps, lock, clock, format, at, stop, fixed, hydrated, act, commands, api, onLead, onCould }: {
  /** Earliest clock-in first. */
  timers: readonly RunningTimer[];
  /** The one the door is for. */
  lead: RunningTimer | null;
  splitWays: number;
  brk: ActiveBreak | null;
  /** What to start next: the first task of the stops to come. */
  next: DayTask | null;
  /** How many tasks are for today without a time. */
  waiting: number;
  steps: ReadonlyMap<string, readonly TaskStep[]>;
  /** Why nothing can be started now, or null. */
  lock: string | null;
  clock: DayClock;
  format: ClockFormat;
  at: number;
  stop: number;
  /** The next event: how long there is until then. */
  fixed: DayStop | null;
  hydrated: boolean;
  act: DayActions;
  commands: PrismsCommands;
  api: TimersApi;
  onLead: (entryId: string) => void;
  onCould: () => void;
}) {
  const others = timers.filter((t) => t !== lead).reverse();
  const titleOf = (t: RunningTimer) => t.task?.title ?? tr('Running task');

  let door: ReactNode;
  if (brk && !lead) door = <Break brk={brk} clock={clock} format={format} timers={api} />;
  else if (lead) {
    const id = lead.entry.task_id;
    const from = clock.of(isoToEpochMillis(lead.entry.started_at));
    const own = steps.get(id) ?? [];
    door = (
      <div key={lead.entry.id} className="px-dy-door px-dy-door--on" data-testid="run-banner" data-task={id}>
        {lead.task && <Fill task={lead.task} from={from} until={fixed?.from ?? stop} clock={clock} />}
        <p className="px-dy-nowk"><i className="px-dy-dot" aria-hidden="true" />Clocked in since {clockText(clock, from, format)}</p>
        <h2>
          <button type="button" data-testid={`run-open-${id}`} aria-haspopup="dialog" title={titleOf(lead)} onClick={() => act.details(id)}>{titleOf(lead)}</button>
        </h2>
        {lead.task && lead.task.description.trim() !== '' && <p className="px-dy-dnote">{lead.task.description}</p>}
        {own.length > 0 && (
          <ul className="px-dy-steps">
            {own.map((s) => (
              <li key={s.id} data-done={s.done || undefined}>
                <button type="button" className={`px-ckb${s.done ? ' px-ckb--done' : ''}`} data-testid={`run-step-${s.id}`} aria-pressed={s.done} aria-label={`${s.done ? 'Not done' : 'Done'}: ${s.title}`} onClick={() => void commands.toggleStep(s.id, !s.done)}><CheckFace /></button>
                <span>{s.title}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="px-dy-foot">
          <RunClock timer={lead} big />
          <div className="px-dy-sub">
            {lead.task && <RunLeft task={lead.task} onGive={(m) => void commands.setEstimate(id, m)} />}
            {splitWays > 1 && <span title="Timers running together share the time equally">logging 1/{splitWays}</span>}
            {fixed && <span title={fixed.title}>{fixed.title} in {shortMinutes(Math.max(1, fixed.from - at))}</span>}
          </div>
          <div className="px-dy-go">
            <button type="button" className="px-dy-tb" data-testid="run-break" title="Stop everything for a while, then pick it back up" onClick={() => void api.takeBreak()}><Ic name="coffee" />Break</button>
            <button type="button" className="px-dy-tb" data-testid={`run-clock-out-${id}`} aria-label={`Stop ${titleOf(lead)}`} onClick={() => void api.clockOut([lead])}><Ic name="stop" />Stop</button>
            <button type="button" className="px-btn" data-testid={`run-done-${id}`} aria-label={`Done with ${titleOf(lead)}`} onClick={() => act.finish(lead)}><Ic name="check" /> Done</button>
          </div>
        </div>
      </div>
    );
  } else {
    door = (
      <div className="px-dy-door px-dy-door--idle" data-testid="day-idle">
        <p className="px-dy-nowk">Not clocked in</p>
        <h2>{!hydrated ? <span className="px-skeleton px-dy-wait" aria-hidden="true" /> : next ? `Up next: ${next.task.title}` : waiting > 0 ? 'Nothing has a time yet' : 'Nothing left to start'}</h2>
        {hydrated && next && (
          <div className="px-dy-go">
            <button type="button" className="px-btn px-btn--primary" data-testid="day-next-start" disabled={lock !== null} title={brk ? ON_BREAK_TITLE : (lock ?? undefined)} onClick={() => act.start(next)}>
              <Ic name="play" className="px-ic px-ic--solid" /> Start
            </button>
          </div>
        )}
        {hydrated && !next && waiting > 0 && (
          <div className="px-dy-go">
            <button type="button" className="px-btn px-btn--primary" data-testid="day-idle-open" onClick={onCould}>{waiting === 1 ? tr('See the task for today') : tr(`See the ${waiting} tasks for today`)}</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <section className="px-dy-nowbox" aria-label="Now" data-testid="day-now" style={{ '--rows': Math.ceil(others.length / 2) } as CSSProperties}>
      {door}
      {others.length > 0 && (
        <div className="px-dy-others">
          {others.map((t) => (
            <div key={t.entry.id} className="px-dy-other" data-testid="run-banner" data-task={t.entry.task_id}>
              {/* (the whole tile is its press) */}
              <button type="button" className="px-dy-name" data-testid={`run-front-${t.entry.task_id}`} title={`${titleOf(t)}. Press to bring it to the front`} onClick={() => onLead(t.entry.id)}>{titleOf(t)}</button>
              <RunClock timer={t} />
              <button type="button" className="px-dy-tb px-dy-tb--icon" data-testid={`run-clock-out-${t.entry.task_id}`} title="Stop" aria-label={`Stop ${titleOf(t)}`} onClick={() => void api.clockOut([t])}><Ic name="stop" /></button>
              <button type="button" className="px-dy-tb px-dy-tb--icon" data-testid={`run-done-${t.entry.task_id}`} title="Done" aria-label={`Done with ${titleOf(t)}`} onClick={() => act.finish(t)}><Ic name="check" /></button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
});
