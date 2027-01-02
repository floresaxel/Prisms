/**
 * The Agenda's day rail: the selected day on the left of the calendar sheet.
 *
 * From the top: the day's name with its load — a pentagon that fills as the day
 * does (amber once it runs over its hours, an outline only on a day off) — and
 * a line saying how much is planned and how much is free; on today, what is on
 * now (a running clock) or next; then the day itself in order, all-day items
 * first, with the free gaps between its blocks, each offering to Fill it from
 * the To schedule list; then the day's note.
 *
 * The rail scrolls on its own, with no scroll bar: the edge with more behind it
 * fades (useScrollFade). Every placed row is the block on the calendar: a click
 * opens its card, a hold (or a clear drag) carries it, as on the grid.
 */
import { memo, useId, useLayoutEffect, useRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';

import { daysBetween } from '@prisms/core';
import { Ic, type AgendaBlock } from '@prisms/ui';

import { fmtDuration, isBlockedOff, weekdayLongOf, MONTHS, type AllDaySlot, type DayLoad } from '../agenda-days';
import { fmtGridClock } from '../agenda-snap';
import type { ClockFormat } from '../clock-format';
import { focusCount, isFocus, runsIn, tasksOf } from '../focus-session';
import { PENTAGON_HEIGHT, PENTAGON_WIDTH, roundedPentagonPath } from './pentagon';
import { RunningDot } from './RunningDot';
import { useScrollFade } from './useScrollFade';
import { tr } from '../terms';

const MIN = 60_000;

// --- the load pentagon --------------------------------------------------------

const PENT_PAD = 0.14; // room for the outline's stroke
const PENT_PATH = roundedPentagonPath(1, 0.2);
const PENT_VIEWBOX = `${-PENTAGON_WIDTH / 2 - PENT_PAD} ${-1 - PENT_PAD} ${PENTAGON_WIDTH + 2 * PENT_PAD} ${PENTAGON_HEIGHT + 2 * PENT_PAD}`;
const PENT_BOTTOM = PENTAGON_HEIGHT - 1; // the flat base, from the centre

/** How a day's load reads, for its hover text. */
export function loadText(load: DayLoad): string {
  if (load.off) return 'Day off';
  if (load.planned === 0) return 'Nothing planned';
  if (load.cap === 0) return `${fmtDuration(load.planned)} planned`;
  return load.over
    ? `${fmtDuration(load.planned)} planned · ${fmtDuration(load.planned - load.cap)} over`
    : `${fmtDuration(load.planned)} planned of ${fmtDuration(load.cap)}`;
}

/** A day's load as a pentagon filling up from its base: the app's mark, as full as the day is. */
export const LoadPentagon = memo(function LoadPentagon({ load, size = 16, testId }: { load: DayLoad; size?: number; testId?: string }) {
  const clip = `px-ag-pent-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const ratio = Math.min(1, Math.max(0, load.ratio));
  const h = (PENTAGON_HEIGHT + 2 * PENT_PAD) * ratio;
  const cls = [
    'px-ag-pent',
    load.over ? 'px-ag-pent--over' : '',
    load.off ? 'px-ag-pent--off' : '',
    !load.off && load.planned === 0 ? 'px-ag-pent--empty' : '',
  ].filter(Boolean).join(' ');
  return (
    <svg
      className={cls}
      width={size}
      height={(size * (PENTAGON_HEIGHT + 2 * PENT_PAD)) / (PENTAGON_WIDTH + 2 * PENT_PAD)}
      viewBox={PENT_VIEWBOX}
      aria-hidden="true"
      data-load={Math.round(ratio * 100)}
      data-over={load.over ? 'true' : undefined}
      data-off={load.off ? 'true' : undefined}
      data-testid={testId}
    >
      <title>{loadText(load)}</title>
      <defs>
        <clipPath id={clip}>
          <rect x={-2} y={PENT_BOTTOM + PENT_PAD - h} width={4} height={h} />
        </clipPath>
      </defs>
      <path className="px-ag-pent-bg" d={PENT_PATH} />
      {ratio > 0 && !load.off && <path className="px-ag-pent-fill" d={PENT_PATH} clipPath={`url(#${clip})`} />}
      <path className="px-ag-pent-line" d={PENT_PATH} />
    </svg>
  );
});

// --- the rail -------------------------------------------------------------------

/** A free stretch of the day, in instants. */
export interface RailGap {
  start: number;
  end: number;
}

/** What the rail needs to know about the clock that is running, if any. */
export interface RailLive {
  taskId: string;
  title: string;
  startsAt: number;
}

/** "10:05" for an instant on `date` (minutes from its midnight). */
type ClockOf = (instant: number) => string;

function blockSub(b: AgendaBlock, project: string | null): string {
  const len = fmtDuration((b.endsAt - b.startsAt) / MIN);
  if (b.status === 'suggested') return `${len} · suggested`;
  if (b.blockKind === 'break') return `${len} · break`;
  if (isFocus(b)) return `${len} · ${tr(focusCount(b.focusTasks))}`;
  if (b.blockKind === 'timeblock') return b.blocksOthers ? `${len} · blocked off` : `${len} · timeblock`;
  if (!b.justified) return `${len} · ${tr('no vision')}`;
  return project ? `${len} · ${project}` : len;
}

export const AgendaRail = memo(function AgendaRail({
  date,
  isToday,
  now,
  load,
  timed,
  allDay,
  gaps,
  fillStart,
  live,
  next,
  selectedBlockId,
  running,
  blocked,
  isTask,
  clockOf,
  projectOf,
  colorOf,
  onPressBlock,
  onClickBlock,
  onFill,
  onClockIn,
  onClockOut,
  note,
}: {
  date: string;
  isToday: boolean;
  now: number;
  load: DayLoad;
  /** The day's timed blocks, by start. */
  timed: readonly AgendaBlock[];
  /** The day's all-day items, those that began on an earlier day too. */
  allDay: readonly AllDaySlot[];
  /** The day's free gaps (from now on, on today). */
  gaps: readonly RailGap[];
  /** The gap being filled, by its start, if it is on this day. */
  fillStart: number | null;
  /** The clock running now (today only). */
  live: RailLive | null;
  /** Today's next block of a task, or focus time with something left to do, when no clock runs. */
  next: AgendaBlock | null;
  selectedBlockId: string | null;
  running: ReadonlySet<string>;
  /** Tasks that can't be started from "Start now" (blocked tasks). */
  blocked?: ReadonlySet<string>;
  /** Whether a task id is a startable task (not an unassigned capture). */
  isTask?: (taskId: string) => boolean;
  clockOf: ClockOf;
  projectOf: (taskId: string | null) => string | null;
  colorOf: (b: AgendaBlock) => string | null;
  /** A press on a row: held, it carries the block; a click opens it. */
  onPressBlock: (b: AgendaBlock, e: ReactMouseEvent) => void;
  onClickBlock: (b: AgendaBlock) => void;
  onFill: (gap: RailGap) => void;
  onClockIn: (taskId: string) => void;
  onClockOut: () => void;
  /** The day's note, at the foot of the rail. */
  note: ReactNode;
}) {
  const card = useRef<HTMLDivElement | null>(null);
  const list = useScrollFade<HTMLDivElement>(56, card);
  // a new day opens at its top
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [list, date]);

  const nowRow = isToday;
  type Row = { at: number; key: string; node: ReactNode };
  const rows: Row[] = [];
  for (const { block: b, first, days } of allDay) {
    const what = isFocus(b) ? tr(focusCount(b.focusTasks)) : b.blockKind === 'timeblock' && b.blocksOthers ? 'Blocked off' : (projectOf(b.taskId) ?? 'All day');
    rows.push({
      at: -1,
      key: b.id,
      node: (
        <RailBlockRow
          b={b}
          time={tr('all day')}
          sub={days > 1 ? `${what} · day ${daysBetween(first, date) + 1} of ${days}` : what}
          color={colorOf(b)}
          past={false}
          live={false}
          selected={b.id === selectedBlockId}
          onPress={onPressBlock}
          onClick={onClickBlock}
        />
      ),
    });
  }
  for (const b of timed) {
    rows.push({
      at: b.startsAt,
      key: b.id,
      node: (
        <RailBlockRow
          b={b}
          time={clockOf(b.startsAt)}
          sub={blockSub(b, projectOf(b.taskId))}
          color={colorOf(b)}
          past={b.endsAt <= now}
          live={isToday && runsIn(b, running) && b.startsAt <= now && now < b.endsAt}
          selected={b.id === selectedBlockId}
          onPress={onPressBlock}
          onClick={onClickBlock}
        />
      ),
    });
  }
  for (const g of gaps) {
    const on = fillStart === g.start;
    const len = fmtDuration((g.end - g.start) / MIN);
    rows.push({
      at: g.start + 0.5,
      key: `gap-${g.start}`,
      node: (
        <div className={`px-ag-rr px-ag-rr--gap${on ? ' px-ag-rr--filling' : ''}`} data-testid={`rail-gap-${clockOf(g.start)}`}>
          <span className="px-ag-rr-time">{clockOf(g.start)}</span>
          <span className="px-ag-rr-gap">
            Free {len}
            <button
              type="button"
              className="px-ag-fill"
              data-testid={`rail-fill-${clockOf(g.start)}`}
              aria-pressed={on}
              title={`Fill these ${len} from the tasks to schedule`}
              onClick={() => onFill(g)}
            >
              {on ? 'Filling…' : 'Fill'}
            </button>
          </span>
        </div>
      ),
    });
  }
  if (nowRow) {
    rows.push({
      at: now + 0.25,
      key: 'now',
      node: (
        <div className="px-ag-rnow" data-testid="rail-now" aria-label={`Now, ${clockOf(now)}`}>
          {clockOf(now)}
        </div>
      ),
    });
  }
  rows.sort((a, b) => a.at - b.at);
  const items = allDay.length + timed.length;

  const free = load.cap - load.planned;
  // the times' column: "13:30" fits the mockup's 42px; "12:45pm" needs more
  const timeCol = /[ap]m/i.test(clockOf(now)) ? ({ '--px-ag-tw': '50px' } as CSSProperties) : undefined;
  return (
    <div ref={card} className="px-rows--scroll px-ag-rail-card" data-testid="agenda-rail" data-date={date} style={timeCol}>
      <div ref={list} className="px-rows-scroll px-ag-rail">
        <div className="px-ag-rail-day">
          <div className="px-ag-rail-name">
            <div className="px-ag-rail-wd">
              {weekdayLongOf(date)}
              {isToday && <em className="px-ag-rail-today">Today</em>}
            </div>
            <div className="px-ag-rail-dn" data-testid="rail-date">
              {Number(date.slice(8))} {MONTHS[Number(date.slice(5, 7)) - 1]}
            </div>
          </div>
          <LoadPentagon load={load} size={34} testId="rail-load" />
        </div>
        <div className="px-ag-rail-load" data-testid="rail-load-text">
          {load.off ? (
            'Day off'
          ) : (
            <>
              <b>{fmtDuration(load.planned)}</b> planned
              {load.cap > 0 && (
                <>
                  {' · '}
                  {load.over ? <span className="px-ag-over">{fmtDuration(-free)} over</span> : `${fmtDuration(free)} free`}
                </>
              )}
            </>
          )}
        </div>

        {isToday && (
          <NowCard now={now} live={live} next={next} timed={timed} blocked={blocked} isTask={isTask} clockOf={clockOf} projectOf={projectOf} onClockIn={onClockIn} onClockOut={onClockOut} />
        )}

        <div className="px-ag-rail-list" data-testid="rail-list">
          <div className="px-ag-rail-h">
            The day<span className="px-ag-grow" />
            {items} item{items === 1 ? '' : 's'}
          </div>
          {items === 0 && gaps.length === 0 && <div className="px-ag-rail-empty">Nothing planned.</div>}
          {rows.map((r) => (
            <div key={r.key} className="px-ag-rr-wrap">
              {r.node}
            </div>
          ))}
        </div>

        <div className="px-ag-rail-note">{note}</div>
      </div>
    </div>
  );
});

const RailBlockRow = memo(function RailBlockRow({
  b,
  time,
  sub,
  color,
  past,
  live,
  selected,
  onPress,
  onClick,
}: {
  b: AgendaBlock;
  time: string;
  sub: string;
  color: string | null;
  past: boolean;
  live: boolean;
  selected: boolean;
  onPress: (b: AgendaBlock, e: ReactMouseEvent) => void;
  onClick: (b: AgendaBlock) => void;
}) {
  const cls = [
    'px-ag-rr',
    `px-ag-rr--${b.blockKind}`,
    isBlockedOff(b) ? 'px-ag-rr--blocked' : '',
    b.status === 'suggested' ? 'px-ag-rr--suggested' : '',
    !b.justified ? 'px-ag-rr--grey' : '',
    past || b.done ? 'px-ag-rr--past' : '',
    selected ? 'px-ag-rr--sel' : '',
  ].filter(Boolean).join(' ');
  return (
    <div
      className={cls}
      role="button"
      tabIndex={0}
      data-testid={`rail-block-${b.id}`}
      data-bid={b.id}
      style={color ? ({ '--px-vc': color } as CSSProperties) : undefined}
      onMouseDown={(e) => {
        if (e.button === 0) onPress(b, e);
      }}
      onClick={() => onClick(b)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick(b);
        }
      }}
    >
      <span className="px-ag-rr-time">{time}</span>
      <span className="px-ag-rr-bar" aria-hidden="true" />
      <span className="px-ag-rr-tx">
        <b>
          {isFocus(b) && <Ic name="target" className="px-ag-rr-focus" />}
          {b.done && <Ic name="check" className="px-ag-rr-done" title="Done" />}
          {b.anchored && <Ic name="lock" className="px-ag-rr-lock" />}
          <RunningDot running={live} />
          {b.title}
        </b>
        <small>{sub}</small>
      </span>
    </div>
  );
});

/** What part of the day it is, for the calm card's kicker. */
function partOfDay(clock: string): string {
  const m = /^(\d{1,2})/.exec(clock);
  let h = m ? Number(m[1]) : 12;
  if (/pm/i.test(clock) && h < 12) h += 12;
  if (/am/i.test(clock) && h === 12) h = 0;
  return h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening';
}

function NowCard({
  now,
  live,
  next,
  timed,
  blocked,
  isTask,
  clockOf,
  projectOf,
  onClockIn,
  onClockOut,
}: {
  now: number;
  live: RailLive | null;
  next: AgendaBlock | null;
  timed: readonly AgendaBlock[];
  blocked?: ReadonlySet<string>;
  isTask?: (taskId: string) => boolean;
  clockOf: ClockOf;
  projectOf: (taskId: string | null) => string | null;
  onClockIn: (taskId: string) => void;
  onClockOut: () => void;
}) {
  if (live) {
    // the block the clock is running in, if it has one: its span, what is left, how far along
    const block = timed.find((b) => tasksOf(b).includes(live.taskId) && b.startsAt <= now && now < b.endsAt) ?? null;
    // …and what comes after it: not a break, and not this same task's own later block
    const from = block ? block.endsAt : now;
    const after = timed.find((b) => b.startsAt >= from && b.blockKind !== 'break' && !b.done && b.taskId !== live.taskId) ?? null;
    const done = block ? Math.min(1, Math.max(0, (now - block.startsAt) / (block.endsAt - block.startsAt))) : null;
    return (
      <div className="px-ag-nowc px-ag-nowc--live" data-testid="rail-now-card" data-state="live">
        <span className="px-ag-nowc-k">
          <RunningDot running />
          Now · clocked in
        </span>
        <span className="px-ag-nowc-t">{live.title}</span>
        <span className="px-ag-nowc-m">
          {block
            ? `${clockOf(block.startsAt)}–${clockOf(block.endsAt)} · ${fmtDuration((block.endsAt - now) / MIN)} left`
            : `since ${clockOf(live.startsAt)} · ${fmtDuration((now - live.startsAt) / MIN)} so far`}
          {after ? ` · then ${after.title}` : ''}
        </span>
        {done !== null && (
          <div className="px-ag-nowc-bar" aria-hidden="true">
            <i style={{ width: `${done * 100}%` }} />
          </div>
        )}
        <button type="button" className="px-btn px-ag-nowc-btn" data-testid="rail-clock-out" onClick={onClockOut}>
          <Ic name="check" /> Done, clock out
        </button>
      </div>
    );
  }
  // focus time starts with the first open, unblocked, startable task
  const first =
    next && isFocus(next)
      ? (next.focusTasks.find((t) => !t.done && !blocked?.has(t.id) && (isTask ? isTask(t.id) : true)) ?? null)
      : null;
  const taskId = next?.taskId ?? first?.id ?? null;
  if (next && taskId !== null) {
    const project = first ? `starts with ${first.title}` : projectOf(taskId);
    return (
      <div className="px-ag-nowc" data-testid="rail-now-card" data-state="next">
        <span className="px-ag-nowc-k">
          <Ic name="clock" />
          Next · in {fmtDuration((next.startsAt - now) / MIN)}
        </span>
        <span className="px-ag-nowc-t">{next.title}</span>
        <span className="px-ag-nowc-m">
          {clockOf(next.startsAt)}–{clockOf(next.endsAt)}
          {project ? ` · ${project}` : ''}
        </span>
        <button type="button" className="px-btn px-ag-nowc-btn" data-testid="rail-start-next" onClick={() => onClockIn(taskId)}>
          <Ic name="play" /> Start now
        </button>
      </div>
    );
  }
  return (
    <div className="px-ag-nowc px-ag-nowc--calm" data-testid="rail-now-card" data-state="calm">
      <span className="px-ag-nowc-k">
        <Ic name="sun" />
        {partOfDay(clockOf(now))}
      </span>
      <span className="px-ag-nowc-t">Nothing else planned today.</span>
    </div>
  );
}

/** "10:05" for an instant, read on the clock of the day it falls in (the Settings clock format). */
export function makeClockOf(dayStartOf: (instant: number) => number, format: ClockFormat = '12h'): ClockOf {
  return (instant) => fmtGridClock(0, Math.round((instant - dayStartOf(instant)) / MIN), format);
}
