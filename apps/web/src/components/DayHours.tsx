/**
 * My Day's hours: from now to the end of the day, always as tall as the window gives it.
 * On top, whether the work left fits before you stop ("1h 37m to spare until 18:30"), and
 * when it does not, the one press that makes it fit.
 *
 * A task's block is white with its vision's colour at the edge, an event is grey, what
 * runs is blue, a suggestion is an outline. Focus time is white too, says how its tasks stand,
 * and pressed opens them. A free stretch says how long it is; pressed, it
 * lists the tasks that fit in it. Tasks are dragged here from their rows, and a block
 * is dragged to another time, or off the hours to happen any time (useHoursDrag). The
 * black line is when you stop: press its time to change it.
 *
 * Testids: day-spare, day-stop, day-stop-line, day-push-out, day-hours, hour-<block id>,
 * day-gap-<minutes>, day-early.
 */
import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';

import { Ic } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { focusCount } from '../focus-session';
import { clockText, gapsOf, hourText, layLanes, quarterRows, type DayClock, type DayFit, type DayTask, type HourItem, type Span } from '../myday-page';
import { shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import { AnchorPop } from './AnchorPop';

/** Past the day's last hour there is nothing left to plan. */
const LAST_STOP = 24 * 60 - 15;

/** The quarter hours of the day, an hour to a row. Those `off` are taken or gone by. */
export function TimePop({ anchor, clock, format, value, from, to, off, any, label, onPick, onClose }: {
  anchor: RefObject<HTMLElement | null>;
  clock: DayClock;
  format: ClockFormat;
  value: number | null;
  from: number;
  to: number;
  off?: (minute: number) => boolean;
  /** Offer "Any time" too (null). */
  any?: boolean;
  label: string;
  onPick: (minute: number | null) => void;
  onClose: () => void;
}) {
  const pick = (m: number | null) => {
    onClose();
    if (m !== value) onPick(m);
  };
  return (
    <AnchorPop anchor={anchor} onClose={onClose} width={format === '24h' ? 220 : 292} label={label} className="px-pjf-pop px-tl-pop" testId="day-time-pop" noFocus>
      {any && (
        <button type="button" className={`px-tl-mi${value === null ? ' px-tl-mi--on' : ''}`} data-testid="day-time-any" onClick={() => pick(null)}>
          Any time
        </button>
      )}
      <div className="px-dy-times">
        {quarterRows(from, to).flat().map((m) => (
          <button key={m} type="button" className={m === value ? 'px-dy-times-on' : undefined} data-testid={`day-time-${m}`} disabled={m < from || m > to || off?.(m)} onClick={() => pick(m)}>
            {clockText(clock, m, format)}
          </button>
        ))}
      </div>
    </AnchorPop>
  );
}

/** The day's figure: time to spare, or how much too much there is. */
export function DaySpare({ fit, at, stop, clock, format, out, hydrated, onStop, onPushOut }: {
  fit: DayFit;
  at: number;
  stop: number;
  clock: DayClock;
  format: ClockFormat;
  /** What to push to tomorrow, when the day is too full. */
  out: DayTask | null;
  hydrated: boolean;
  onStop: (minute: number) => void;
  onPushOut: (t: DayTask) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const over = -fit.spare > 0.5;
  const past = at >= stop;
  const next = Math.ceil(at / 15) * 15;
  const until = (
    <button ref={button} type="button" className="px-dy-tb" data-testid="day-stop" aria-haspopup="dialog" aria-expanded={open} title="Change when you stop" onClick={() => setOpen(!open)}>
      {clockText(clock, stop, format)}
    </button>
  );
  return (
    <div className={`px-dy-spare${over ? ' px-dy-spare--over' : ''}`} data-testid="day-spare" aria-busy={!hydrated}>
      {hydrated ? <b title={`${shortMinutes(fit.todo)} to do, ${shortMinutes(fit.free)} free`}>{shortMinutes(Math.abs(fit.spare))}</b> : <b className="px-skeleton px-dy-wait" aria-hidden="true" />}
      <p>{past ? <>left, and it is past {until}</> : <>{over ? 'too much' : 'to spare'} until {until}</>}</p>
      {hydrated && over && out && (
        <button type="button" className="px-dy-link" data-testid="day-push-out" onClick={() => onPushOut(out)}>
          Move “{out.task.title}” to tomorrow
        </button>
      )}
      {open && (
        <TimePop anchor={button} clock={clock} format={format} value={stop} from={next} to={Math.max(LAST_STOP, Math.min(next + 180, clock.end - 15))} label="When you stop" onPick={(m) => m !== null && onStop(m)} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

/** The box's own height, followed as the window changes. */
function useBoxHeight(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setHeight(el.clientHeight);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // what is above it grows and shrinks with the day: caught before it is painted, not a frame later
  useLayoutEffect(() => {
    if (ref.current && ref.current.clientHeight !== height) setHeight(ref.current.clientHeight);
  });
  return [ref, height];
}

/** A block shorter than this keeps one line of text, centred. */
const LINE_PX = 23;
const MIN_PX = 17;
/** Before it is measured (and in a test), the hours are this tall. */
const FALLBACK_PX = 600;

export interface Logged extends Span {
  id: string;
  title: string;
  /** The vision's colour; null for a break. */
  hex: string | null;
}

export const DayHours = memo(function DayHours({ box: outer, range, items, logged, at, stop, clock, format, have, onGap, onStop, onOpen, onSession, onGrab }: {
  /** Where the drag looks for the hours. */
  box: RefObject<HTMLDivElement | null>;
  range: Span;
  items: readonly HourItem[];
  /** What was logged, drawn as a strip beside the hours gone by. */
  logged: readonly Logged[];
  at: number;
  stop: number;
  clock: DayClock;
  format: ClockFormat;
  /** The minutes the lists are held to now (the gap pressed last). */
  have: number;
  onGap: (minutes: number) => void;
  onStop: (minute: number) => void;
  onOpen: (taskId: string) => void;
  /** A focus session was pressed: its tasks open by its block. */
  onSession: (blockId: string, block: HTMLElement) => void;
  onGrab: (e: React.PointerEvent<HTMLElement>, taskId: string) => void;
}) {
  const [box, measured] = useBoxHeight();
  const height = measured || FALLBACK_PX;
  const k = height / (range.to - range.from);
  const y = (m: number) => (Math.max(range.from, Math.min(range.to, m)) - range.from) * k;
  const laid = useMemo(() => layLanes(items.filter((i) => i.to > range.from + 1 && i.from < range.to)), [items, range]);
  const gaps = useMemo(() => gapsOf(items, at, stop), [items, at, stop]);
  const stopButton = useRef<HTMLButtonElement>(null);
  const [pick, setPick] = useState(false);

  /** Late at night the hour it stopped at may be above what is shown. */
  const stops = stop >= range.from;
  const hours: number[] = [];
  for (let h = Math.ceil(range.from / 60) * 60; h < range.to - 10; h += 60) if (!stops || Math.abs(h - stop) * k > 20) hours.push(h);
  const next = Math.ceil(at / 15) * 15;

  return (
    <div
      ref={(el) => {
        box.current = el;
        outer.current = el;
      }}
      className={`px-dy-hours px-dy-hours--${format}`}
      data-testid="day-hours"
    >
      {hours.map((h) => (
        <span key={h} className="px-dy-hl" style={{ top: y(h) }}>{hourText(clock, h, format)}</span>
      ))}
      {logged.map((s) => (
        <div key={s.id} className={`px-dy-did${s.hex === null ? ' px-dy-did--rest' : ''}`} style={{ top: y(s.from), height: Math.max(3, y(s.to) - y(s.from) - 1), ...(s.hex ? ({ '--c': s.hex } as CSSProperties) : null) }} title={`${s.title}, ${clockText(clock, s.from, format)} to ${clockText(clock, s.to, format)}`} />
      ))}
      {gaps.map((g) => {
        const minutes = Math.floor(g.to - g.from);
        if ((g.to - g.from) * k < 16) return null;
        return (
          <button key={`gap${g.from}`} type="button" className={`px-dy-gap${have === minutes ? ' px-dy-gap--on' : ''}`} data-testid={`day-gap-${minutes}`} style={{ top: y(g.from) + 1, height: y(g.to) - y(g.from) - 2 }} title="Show what fits in here" aria-pressed={have === minutes} onClick={() => onGap(minutes)}>
            {shortMinutes(minutes)} free
          </button>
        );
      })}
      {laid.map((b) => {
        const h = Math.max(MIN_PX, y(b.to) - y(b.from) - 2);
        const wide = b.lanes === 1;
        const style: CSSProperties = {
          top: y(b.from) + 1,
          height: h,
          ...(b.hex ? { ['--c' as string]: b.hex } : null),
          ...(wide ? null : { left: `calc(var(--dy-gut) + (100% - var(--dy-gut)) * ${b.lane / b.lanes})`, right: `calc((100% - var(--dy-gut)) * ${(b.lanes - b.lane - 1) / b.lanes}${b.lane < b.lanes - 1 ? ' + 2px' : ''})` }),
          ...(h < LINE_PX ? { paddingBlock: 0, lineHeight: `${h}px` } : null),
        };
        const count = b.session && tr(focusCount(b.session.tasks));
        const title = `${b.title}, ${clockText(clock, b.from, format)} to ${clockText(clock, b.to, format)}${count ? `, ${count}` : ''}`;
        const text = (
          <>
            {b.session && <Ic name="target" />}
            <span>{b.title}</span>
            {wide && <small>{count ?? shortMinutes(b.minutes)}</small>}
          </>
        );
        const cls = `px-dy-hb px-dy-hb--${b.kind}`;
        const { taskId, session } = b;
        return session ? (
          <button key={b.key} type="button" className={`${cls}${b.to <= at ? ' px-dy-hb--past' : ''}`} data-testid={`hour-${b.key}`} data-day-tasks={session.tasks.map((t) => t.id).join(' ')} data-fixed aria-haspopup="dialog" style={style} title={title} onClick={(e) => onSession(b.key, e.currentTarget)}>
            {text}
          </button>
        ) : taskId ? (
          <button key={b.key} type="button" className={cls} data-testid={`hour-${b.key}`} data-day-task={taskId} data-fixed={b.kind === 'run' || b.span?.anchored || undefined} style={style} title={title} onClick={() => onOpen(taskId)} onPointerDown={b.kind === 'run' || b.span?.anchored ? undefined : (e) => onGrab(e, taskId)}>
            {text}
          </button>
        ) : (
          <div key={b.key} className={cls} data-testid={`hour-${b.key}`} style={style} title={title}>
            {text}
          </div>
        );
      })}
      {at >= range.from && at < range.to && <div className="px-dy-now" style={{ top: y(at) }} />}
      {stops && (
        <div className="px-dy-stop" style={{ top: y(stop) }}>
          <button ref={stopButton} type="button" data-testid="day-stop-line" aria-haspopup="dialog" aria-expanded={pick} title="Change when you stop" onClick={() => setPick(!pick)}>
            {clockText(clock, stop, format)}
          </button>
        </div>
      )}
      {pick && (
        <TimePop anchor={stopButton} clock={clock} format={format} value={stop} from={next} to={Math.max(LAST_STOP, Math.min(next + 180, clock.end - 15))} label="When you stop" onPick={(m) => m !== null && onStop(m)} onClose={() => setPick(false)} />
      )}
    </div>
  );
});
