/**
 * The itinerary: one line through the day's stops, each with its place and its weather, and
 * the free time between them drawn as a gap in it. A gap, pressed, lists what fits in it
 * (Could be added). A task whose time went by waits at the top for another. Above it, how
 * much of the day is still free, and until when.
 *
 * A stop's name opens its card; the row drags onto the hours (useDayDrag), and a task
 * dragged here takes the first gap with room.
 *
 * Testids: day-spare, day-stop, day-next, day-next-note, day-itinerary, stop-<block>,
 * stop-open-<block>, clock-in-<task>, stop-again-<block>, stop-tomorrow-<block>,
 * day-gap-<minutes>, focus-check-<task>.
 */
import { memo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

import { Ic, Skeleton } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { firstOf, lastsUntil, minutesIn, type DayStop, type Where } from '../myday-door';
import { clockText, type DayClock, type DayTask, type Span } from '../myday-page';
import { FlipRows } from '../row-flip';
import { shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import type { Weather, WeatherPrefs } from '../weather';
import { CheckFace } from './CheckFace';
import { PlaceLine, Wx } from './DayWeather';
import { Fading } from './Fading';
import { TimePop } from './TimePop';
import type { DayActions } from './useDayActions';
import { useDragPart, type DayDrag } from './useDayDrag';

/** Past the day's last hour there is nothing left to plan. */
const LAST_STOP = 24 * 60 - 15;

/** How much of the day is free, and the hour it stops at. */
export function DaySpare({ free, at, stop, clock, format, hydrated, onStop }: { free: readonly Span[]; at: number; stop: number; clock: DayClock; format: ClockFormat; hydrated: boolean; onStop: (minute: number) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const next = Math.ceil(at / 15) * 15;
  return (
    <div className="px-dy-spare" data-testid="day-spare" aria-busy={!hydrated}>
      {hydrated ? <b>{shortMinutes(minutesIn(free))}</b> : <b className="px-skeleton px-dy-wait" aria-hidden="true" />}
      <p>
        {at >= stop ? 'free, and it is past' : 'free until'}{' '}
        <button ref={button} type="button" className="px-dy-tb" data-testid="day-stop" aria-haspopup="dialog" aria-expanded={open} title="Change when you stop" onClick={() => setOpen(!open)}>{clockText(clock, stop, format)}</button>
      </p>
      {open && <TimePop anchor={button} clock={clock} format={format} value={stop} from={next} to={Math.max(LAST_STOP, Math.min(next + 180, clock.end - 15))} label="When you stop" onPick={onStop} onClose={() => setOpen(false)} />}
    </div>
  );
}

export interface DayNextProps {
  ahead: readonly DayStop[];
  missed: readonly DayStop[];
  /** The free stretches worth naming, from now on. */
  gaps: readonly Span[];
  /** The one being filled. */
  fill: Span | null;
  at: number;
  clock: DayClock;
  format: ClockFormat;
  hydrated: boolean;
  /** A timer runs: starting something else is no longer the thing to do. */
  busy: boolean;
  lock: string | null;
  /** What was worked on today, by task: a missed time was then not simply missed. */
  worked: ReadonlySet<string>;
  /** The task a stop's Start is for, or null. */
  startOf: (s: DayStop) => DayTask | null;
  leftOf: (taskId: string) => string;
  slotFor: (t: DayTask) => number | null;
  weatherFor: (where: Where | null, span: Span) => Weather | null;
  prefs: WeatherPrefs;
  act: DayActions;
  drag: DayDrag;
  box: RefObject<HTMLElement | null>;
  onOpen: (stopId: string) => void;
  onFill: (gap: Span) => void;
  onCheck: (held: { id: string; done: boolean }) => void;
}

export const DayNext = memo(function DayNext(p: DayNextProps) {
  const { ahead, missed, gaps, fill, at, clock, format, hydrated, drag, box } = p;
  const drop = useDragPart(drag, (s) => s.next);
  const list = useRef<HTMLUListElement>(null);
  const first = firstOf(ahead, at);
  const time = (m: number) => clockText(clock, m, format);
  const rows = [...ahead.map((s) => ({ from: s.from, stop: s, gap: null })), ...gaps.map((g) => ({ from: g.from + 0.1, stop: null, gap: g }))].sort((a, b) => a.from - b.from);
  return (
    <section ref={box} className="px-dy-next" aria-label="Next" data-testid="day-next" data-drop={drop || undefined}>
      <div className="px-dy-ph">
        <h2>Next</h2>
        {ahead.length > 0 && <span className="px-dy-note2" data-testid="day-next-note">{ahead.length} {ahead.length === 1 ? 'thing' : 'things'} until {time(lastsUntil(ahead))}</span>}
      </div>
      <Fading className="px-dy-scroll" fadePx={34}>
        <FlipRows enabled orderIds={[...missed, ...ahead].map((s) => s.id)} listRef={list}>
          <ul ref={list} className="px-dy-line" data-testid="day-itinerary">
            {missed.map((s) => <Missed key={s.id} {...p} s={s} />)}
            {rows.map(({ stop, gap }) =>
              stop ? (
                <Stop key={stop.id} {...p} s={stop} first={stop === first} />
              ) : (
                <li key={`gap${gap!.from}`} className="px-dy-gp" data-on={fill?.from === gap!.from || undefined}>
                  <span className="px-dy-st-t">{time(gap!.from)}</span>
                  <i className="px-dy-st-d" />
                  <span>{shortMinutes(gap!.to - gap!.from)} free</span>
                  <button type="button" className="px-dy-tb" data-testid={`day-gap-${Math.floor(gap!.to - gap!.from)}`} aria-pressed={fill?.from === gap!.from} title="Show what fits in here" onClick={() => p.onFill(gap!)}>{fill?.from === gap!.from ? 'Filling' : 'Fill'}</button>
                </li>
              ),
            )}
            {rows.length === 0 && missed.length === 0 && <li className="px-dy-nil">{hydrated ? 'Nothing else today.' : <Skeleton testId="itinerary-skeleton" />}</li>}
          </ul>
        </FlipRows>
      </Fading>
    </section>
  );
});

const grab = (drag: DayDrag, s: DayStop) => (s.fixed ? undefined : (e: ReactPointerEvent<HTMLElement>) => drag.row(e, s));

/** A task whose time went by: another time, or another day. */
function Missed({ s, clock, format, worked, slotFor, act, drag, onOpen }: DayNextProps & { s: DayStop }) {
  const t = s.task!;
  const slot = slotFor(t);
  return (
    <li className="px-trow px-dy-st px-dy-st--late" data-testid={`stop-${s.id}`} data-flip-id={s.id} data-stop={s.id} style={{ '--c': s.hex } as CSSProperties} onPointerDown={grab(drag, s)}>
      <span className="px-dy-st-t"><b>{clockText(clock, s.from, format)}</b><small>{worked.has(t.id) ? 'not done' : 'missed'}</small></span>
      <i className="px-dy-st-d" />
      <div className="px-dy-st-m">
        <button type="button" className="px-dy-nm" data-row-title data-testid={`stop-open-${s.id}`} aria-haspopup="dialog" onClick={() => onOpen(s.id)}>{s.title}</button>
      </div>
      <div className="px-dy-st-a">
        {slot === null ? (
          <button type="button" className="px-dy-tb" data-testid={`stop-tomorrow-${s.id}`} onClick={() => act.tomorrow(t)}>Tomorrow</button>
        ) : (
          <button type="button" className="px-dy-tb" data-testid={`stop-again-${s.id}`} onClick={() => act.move(s, { from: slot, to: slot + s.to - s.from })}>Move to {clockText(clock, slot, format)}</button>
        )}
      </div>
    </li>
  );
}

function Stop({ s, first, at, clock, format, busy, lock, startOf, leftOf, weatherFor, prefs, act, drag, onOpen, onCheck }: DayNextProps & { s: DayStop; first: boolean }) {
  const on = s.from <= at;
  const can = startOf(s);
  const w = weatherFor(s.where, s);
  const todo = s.kind === 'focus' && s.held.length > 0 ? `${s.open.length} of ${s.held.length} to do` : '';
  const what = on ? `On now, until ${clockText(clock, s.to, format)}${todo && `, ${todo}`}` : s.task ? (s.task.projectTitle ?? (s.task.capture ? tr('No project') : '')) : todo;
  const main = first && !busy;
  return (
    <li className={`px-trow px-dy-st px-dy-st--${s.kind}${first ? ' px-dy-st--first' : ''}`} data-testid={`stop-${s.id}`} data-flip-id={s.id} data-stop={s.id} data-can={can ? '' : undefined} data-fixed={s.fixed || undefined} style={{ '--c': s.hex } as CSSProperties} onPointerDown={grab(drag, s)}>
      <span className="px-dy-st-t"><b>{clockText(clock, s.from, format)}</b><small>{shortMinutes(s.to - s.from)}</small></span>
      <i className="px-dy-st-d" />
      <div className="px-dy-st-m">
        <button type="button" className="px-dy-nm" data-row-title data-testid={`stop-open-${s.id}`} aria-haspopup="dialog" onClick={() => onOpen(s.id)}>
          {s.kind === 'focus' && <Ic name="target" />}
          {s.title}
        </button>
        {first && !on ? <small className="px-dy-in">in {shortMinutes(Math.max(1, s.from - at))}{what ? `, ${what}` : ''}</small> : what ? <small>{what}</small> : null}
        {s.where && <PlaceLine where={s.where} w={w} prefs={prefs} />}
        {s.held.length > 0 && (
          <ul className="px-dy-pool">
            {s.held.map((x) => (
              <li key={x.id} data-done={x.done || undefined}>
                <button type="button" className={`px-ckb${x.done ? ' px-ckb--done' : ''}`} data-testid={`focus-check-${x.id}`} aria-pressed={x.done} aria-label={`${x.done ? 'Reopen' : 'Done'}: ${x.title}`} onClick={() => onCheck(x)}><CheckFace /></button>
                <span>{x.title}</span>
                {!x.done && <small>{leftOf(x.id)}</small>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="px-dy-st-w"><Wx w={w} prefs={prefs} /></div>
      <div className="px-dy-st-a">
        {can && (
          <button type="button" className={main ? 'px-btn px-btn--primary' : 'px-dy-tb'} data-testid={`clock-in-${can.id}`} disabled={lock !== null} title={lock ?? `Clock in to ${can.task.title}`} onClick={() => act.start(can)}>
            <Ic name="play" className="px-ic px-ic--solid" /> Start
          </button>
        )}
      </div>
    </li>
  );
}
