/**
 * Today's agenda, at the left of the itinerary. Folded it is a slim strip that still shows
 * the shape of the day: its blocks, the hours with rain and strong wind beside them, and
 * now. Open, it is the day hour by hour, as on the Agenda: a press on the free hours (or a
 * drag over them) makes something new there, a block drags to another time, by its foot to
 * another length, and off the hours off the day (useDayDrag). Rain falls across the hours
 * it is due in and strong wind blows across its own; the figures stand at the right.
 *
 * Testids: day-agenda, day-agenda-open, day-agenda-fold, day-open-agenda, day-hours,
 * hour-<block>, day-stop-line, day-draft.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import { Ic } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { itemTextFit } from '../agenda-layout';
import { HOUR_PX, inLanes, miniHours, type DayStop, type Where } from '../myday-door';
import { clockText, hourText, type DayClock, type DaySpan, type Span } from '../myday-page';
import { shortMinutes } from '../tasks-page';
import { degrees, speed, speedUnit, stretches, weatherAt, weatherText, type PlaceForecast, type Weather, type WeatherPrefs } from '../weather';
import { PlaceLine } from './DayWeather';
import { RunningDot } from './RunningDot';
import { TimePop } from './TimePop';
import { useDragState, type DayDrag } from './useDayDrag';
import { useScrollFade } from './useScrollFade';

export interface Logged extends Span {
  id: string;
  title: string;
  /** The vision's colour; null for a break. */
  hex: string | null;
}
export interface Run extends Span {
  id: string;
  /** Null: a break. */
  taskId: string | null;
  title: string;
}
/** What is being made on the hours, its card open beside it. */
export interface Draft extends Span {
  kind: 'task' | 'focus' | 'event';
}
const DRAFT_TITLE = { task: 'New task', focus: 'Focus time', event: 'Block time' } as const;

export interface DayAgendaProps {
  open: boolean;
  hours: Span;
  at: number;
  /** When you stop. */
  stop: number;
  /** The instant it is, epoch ms. */
  now: number;
  clock: DayClock;
  format: ClockFormat;
  stops: readonly DayStop[];
  runs: readonly Run[];
  logged: readonly Logged[];
  suggested: readonly { taskId: string; title: string; span: DaySpan }[];
  draft: Draft | null;
  /** The stop whose card is open. */
  carded: string | null;
  forecast: PlaceForecast | null;
  prefs: WeatherPrefs;
  weatherFor: (where: Where | null, span: Span) => Weather | null;
  drag: DayDrag;
  strip: RefObject<HTMLElement | null>;
  scroller: RefObject<HTMLElement | null>;
  page: RefObject<HTMLDivElement | null>;
  /** True while a press only closes the card that is open. */
  closing: (e: { timeStamp: number }) => boolean;
  onFold: (open: boolean) => void;
  onAgenda: () => void;
  onStop: (minute: number) => void;
  onOpen: (stopId: string) => void;
  /** Open a task's details. */
  onTask: (taskId: string) => void;
}

/** The instants the page has hours for. */
const instants = (clock: DayClock, hours: Span) => [clock.at(hours.from), clock.at(hours.to)] as const;

/** The day as a strip. */
function Mini({ stops, runs, at, stop, clock, forecast, prefs }: Pick<DayAgendaProps, 'stops' | 'runs' | 'at' | 'stop' | 'clock' | 'forecast' | 'prefs'>) {
  const shown = miniHours(at, stop, [...stops, ...runs]);
  const y = (m: number) => ((Math.max(shown.from, Math.min(shown.to, m)) - shown.from) / (shown.to - shown.from)) * 100;
  const place = (s: Span, least = 0): CSSProperties => ({ top: `${y(s.from)}%`, height: `calc(${Math.max(least, y(s.to) - y(s.from))}% - 2px)` });
  const [from, to] = instants(clock, shown);
  const strips = (test: (w: Weather) => boolean) => stretches(forecast, from, to, prefs, test).map((s) => ({ from: clock.of(s.from), to: clock.of(s.to) }));
  return (
    <span className="px-dy-mini" aria-hidden="true">
      {strips((w) => w.rainy).map((s) => <i key={`r${s.from}`} className="px-dy-mini-r" style={place(s)} />)}
      {strips((w) => w.windy).map((s) => <i key={`w${s.from}`} className="px-dy-mini-w" style={place(s)} />)}
      {stops.filter((s) => s.to > shown.from).map((s) => <i key={s.id} className={`px-dy-mini-b px-dy-mini-b--${s.kind}`} data-stop={s.id} data-past={s.to <= at || undefined} style={{ ...place(s, 1.2), ...({ '--c': s.hex } as CSSProperties) }} />)}
      {runs.map((r) => <i key={r.id} className="px-dy-mini-b px-dy-mini-b--run" data-session={r.taskId ? r.id : undefined} style={place(r)} />)}
      <i className="px-dy-mini-n" style={{ top: `${y(at)}%` }} />
    </span>
  );
}

/** What a block has no room to say, just under it; it never stands in the pointer's way. */
function Tip({ on, s, clock, format, weatherFor, prefs }: Pick<DayAgendaProps, 'clock' | 'format' | 'weatherFor' | 'prefs'> & { on: HTMLElement; s: DayStop }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = on.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, r.left))}px`;
    el.style.top = `${r.bottom + el.offsetHeight + 12 > window.innerHeight ? r.top - el.offsetHeight - 6 : r.bottom + 6}px`;
  });
  return createPortal(
    <div ref={box} className="px-dy-tip" role="tooltip">
      <b>{s.title}</b>
      <small>{clockText(clock, s.from, format)} to {clockText(clock, s.to, format)}, {shortMinutes(s.to - s.from)}</small>
      {s.where && <PlaceLine where={s.where} w={weatherFor(s.where, s)} prefs={prefs} />}
    </div>,
    document.body,
  );
}

type Shown = Span & { key: string; title: string } & (
  | { kind: 'stop'; stop: DayStop; lifted: boolean }
  | { kind: 'run'; taskId: string | null }
  | { kind: 'suggested' }
  | { kind: 'draft' | 'slot'; icon: boolean }
);

const calm = (): boolean => typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Blocks are two pixels apart. */
const GAP_PX = 2;
const LEAST_PX = 16;
/** One line of text, two, or more. */
const sizeOf = (px: number): 's1' | 's2' | 's3' => (px < 41 ? 's1' : px < 59 ? 's2' : 's3');

const Hours = memo(function Hours({ open, hours, at, stop, now, clock, format, stops, runs, logged, suggested, draft, carded, forecast, prefs, weatherFor, drag, scroller, page, closing, onStop, onOpen, onTask }: DayAgendaProps) {
  const host = useRef<HTMLDivElement>(null);
  const fade = useScrollFade<HTMLDivElement>(36, host);
  const { carried, into } = useDragState(drag);
  const y = (m: number) => ((Math.max(hours.from, Math.min(hours.to, m)) - hours.from) / 60) * HOUR_PX;
  const time = (m: number) => clockText(clock, m, format);
  const stopButton = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const [tip, setTip] = useState<{ on: HTMLElement; id: string } | null>(null);
  const hover = useRef<HTMLDivElement>(null);

  // ── where the day is looked at ──
  const latest = useRef({ at, y });
  latest.current = { at, y };
  useLayoutEffect(() => {
    const el = fade.current;
    scroller.current = el;
    if (el) el.scrollTop = latest.current.y(latest.current.at) - HOUR_PX;
  }, [fade, scroller, open]);
  // it follows the clock: the now line never leaves by the foot
  useEffect(() => {
    const el = fade.current;
    if (!el || carried || el.clientHeight === 0) return;
    const top = latest.current.y(at);
    if (top > el.scrollTop + el.clientHeight * 0.55 && top < el.scrollTop + el.clientHeight + HOUR_PX) el.scrollTo?.({ top: top - 90, behavior: calm() ? 'auto' : 'smooth' });
    // (only as the minute changes)
  }, [at]);
  // what the header's buttons propose may be out of sight
  const draftFrom = draft?.from ?? null;
  useLayoutEffect(() => {
    const el = fade.current;
    if (draftFrom === null || !el) return;
    const top = latest.current.y(draftFrom);
    if (top < el.scrollTop + 20 || top > el.scrollTop + el.clientHeight - 120) el.scrollTop = top - el.clientHeight / 3;
  }, [draftFrom, fade]);

  // ── what is on it ──
  const shown: Shown[] = [];
  for (const s of stops) {
    if (s.kind === 'rest' && s.to <= at) continue; // a break that is over is history: the strip beside the hours has it
    const own = carried?.id === s.id ? carried : null;
    shown.push({ kind: 'stop', key: s.id, title: s.title, stop: s, lifted: own !== null, from: own?.from ?? s.from, to: own?.to ?? s.to });
  }
  // a task clocked in is what has been logged of it: from its clock-in down to now, as on the Agenda
  for (const r of runs) shown.push({ kind: 'run', key: r.id, title: r.title, taskId: r.taskId, from: r.from, to: r.taskId ? Math.max(r.from, at) : r.to });
  for (const s of suggested) shown.push({ kind: 'suggested', key: s.span.id, title: s.title, from: s.span.from, to: s.span.to });
  if (draft) shown.push({ kind: 'draft', key: 'draft', title: DRAFT_TITLE[draft.kind], icon: draft.kind === 'focus', from: draft.from, to: draft.to });
  else if (carried?.mode === 'draft') shown.push({ kind: 'draft', key: 'draft', title: carried.title, icon: false, from: carried.from, to: carried.to });
  if (carried?.mode === 'slot') shown.push({ kind: 'slot', key: 'slot', title: carried.title, icon: false, from: carried.from, to: carried.to });
  const laid = inLanes(shown.filter((s) => s.to > hours.from && s.from < hours.to));
  const resting = carried === null && draft === null && carded === null;

  // ── the weather behind it ──
  const [first, last] = instants(clock, hours);
  const bands = (test: (w: Weather) => boolean) => stretches(forecast, now, last, prefs, test).map((s) => ({ from: Math.max(hours.from, clock.of(s.from)), to: Math.min(hours.to, clock.of(s.to)) }));
  const wet = bands((w) => w.rainy);
  const windy = bands((w) => w.windy);
  const figures = (forecast?.hours ?? []).filter((h) => h.at + 3_600_000 > now && h.at >= first && h.at < last);

  const names: number[] = [];
  // an hour's name makes way for the now line's own
  for (let h = Math.ceil(hours.from / 60) * 60; h < hours.to; h += 60) names.push(h);

  // ── the pointer ──
  const stopAt = (el: EventTarget | null) => {
    const on = el instanceof Element ? el.closest<HTMLElement>('[data-stop]') : null;
    return on ? { on, stop: stops.find((s) => s.id === on.dataset.stop) ?? null } : null;
  };
  const press = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.target instanceof Element && e.target.closest('button, input')) return;
    const over = stopAt(e.target);
    setTip(null);
    if (over?.stop) return drag.block(e, over.stop, e.target instanceof Element && e.target.closest('.px-dy-rz') !== null);
    // as on the Agenda: with a card open, a press on the hours only closes it
    if (over || closing(e.nativeEvent) || (e.target instanceof Element && e.target.closest('.px-dy-bk, .px-dy-live'))) return;
    drag.draw(e);
  };
  const point = (e: ReactPointerEvent<HTMLDivElement>) => {
    const box = hover.current;
    const over = e.type === 'pointermove' && resting && e.pointerType === 'mouse' ? stopAt(e.target) : null;
    if ((over?.stop?.id ?? null) !== (tip?.id ?? null)) setTip(over?.stop ? { on: over.on, id: over.stop.id } : null);
    if (!box || !page.current) return;
    const free = e.type === 'pointermove' && resting && e.pointerType === 'mouse' && e.target instanceof Element && !e.target.closest('.px-dy-bk, .px-dy-live, button, .px-dy-wl');
    const r = page.current.getBoundingClientRect();
    const quarter = Math.floor((hours.from + ((e.clientY - r.top) / HOUR_PX) * 60) / 15) * 15;
    box.hidden = !free || quarter < at - 1 || quarter >= hours.to - 15;
    if (box.hidden) return;
    box.style.top = `${y(quarter) + 1}px`;
    box.style.height = `${HOUR_PX / 2 - GAP_PX}px`;
    box.lastChild!.textContent = time(quarter);
  };
  const onKey = (e: KeyboardEvent<HTMLElement>, id: string) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    onOpen(id);
  };
  const tipped = tip && resting ? stops.find((s) => s.id === tip.id) : undefined;

  const text = (i: Shown): { icon: 'target' | 'lock' | null; note: string; held: readonly string[]; where: Where | null } => {
    const none = { icon: null, held: [], where: null };
    if (i.kind === 'stop') {
      const s = i.stop;
      const pool = s.kind !== 'focus' ? '' : s.held.length === 0 ? 'No tasks yet' : s.open.length === 0 ? 'All done' : `${s.open.length} of ${s.held.length} to do`;
      return { icon: s.kind === 'focus' ? 'target' : s.fixed ? 'lock' : null, note: pool || `${time(i.from)}, ${shortMinutes(i.to - i.from)}`, held: s.held.filter((x) => !x.done).map((x) => x.title), where: s.where };
    }
    if (i.kind === 'run') return { ...none, note: `until ${time(i.to)}` };
    if (i.kind === 'suggested') return { ...none, note: `${time(i.from)}, suggested` };
    return { ...none, icon: i.icon ? 'target' : null, note: `${time(i.from)} to ${time(i.to)}` };
  };

  return (
    <div ref={host} className="px-td-fade px-dy-hours" data-testid="day-hours">
      <div ref={fade} className="px-td-fade-in">
        <div ref={page} className="px-dy-page" style={{ height: y(hours.to) }} onPointerDown={press} onPointerMove={point} onPointerLeave={point}>
          {names.map((h) => <div key={h} className="px-dy-hl" style={{ top: y(h) }}>{Math.abs(y(at) - y(h)) < 15 ? null : <span>{hourText(clock, h, format)}</span>}</div>)}
          {wet.map((s) => <div key={`r${s.from}`} className="px-dy-wt px-dy-wt--wet" style={{ top: y(s.from), height: y(s.to) - y(s.from) }} />)}
          {windy.map((s) => <div key={`w${s.from}`} className="px-dy-wt px-dy-wt--wind" style={{ top: y(s.from), height: y(s.to) - y(s.from) }} />)}
          {figures.map((h) => {
            const w = weatherAt(forecast, h.at, prefs)!;
            return (
              <div key={h.at} className="px-dy-wl" style={{ top: y(clock.of(h.at)) }} title={weatherText(w, prefs)}>
                <span><Ic name={w.sky} className={`px-ic px-wx-${w.sky}`} />{degrees(w.temp, prefs)}</span>
                {w.rain >= 30 && <em className={w.rainy ? 'px-wx-wet' : undefined}>{w.sky === 'snow' ? 'Snow' : 'Rain'} {Math.round(w.rain)}%</em>}
                {w.windy && <em className="px-dy-fw"><Ic name="wind" />{speed(w.gust, prefs)} {speedUnit(prefs)}</em>}
              </div>
            );
          })}
          {logged.filter((s) => s.to > hours.from).map((s) => (
            <div key={s.id} className={`px-dy-did${s.hex === null ? ' px-dy-did--rest' : ''}`} style={{ top: y(s.from), height: Math.max(3, y(s.to) - y(s.from) - 1), ...(s.hex ? ({ '--c': s.hex } as CSSProperties) : null) }} title={`${s.title}, ${time(s.from)} to ${time(s.to)}`} />
          ))}
          {laid.map((i) => {
            if (i.kind === 'run' && i.taskId) {
              const { taskId } = i;
              const height = Math.max(LEAST_PX, y(i.to) - y(i.from));
              const fit = itemTextFit(height, 1, false);
              return (
                // the Agenda's own tile for it (Agenda.tsx), and it opens the task the same way
                <div
                  key={i.key}
                  className={`px-cal-entry px-cal-entry--live${fit === 'full' ? '' : ' px-cal-entry--compact'} px-dy-live`}
                  data-testid={`hour-${i.key}`}
                  data-session={i.key}
                  role="button"
                  tabIndex={open ? 0 : -1}
                  title={`${i.title} (clocked in)`}
                  style={{ top: y(i.from), height, '--l': i.lane, '--n': i.lanes } as CSSProperties}
                  onClick={(e) => !closing(e.nativeEvent) && onTask(taskId)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    onTask(taskId);
                  }}
                >
                  <span className="px-cal-entry-title"><RunningDot running />{i.title}</span>
                </div>
              );
            }
            const px = y(i.to) - y(i.from) - GAP_PX;
            const size = sizeOf(px);
            const s = i.kind === 'stop' ? i.stop : null;
            const past = s !== null && i.to <= at;
            const kind = s ? s.kind : i.kind === 'run' ? 'rest' : i.kind;
            const { icon, note, held, where } = text(i);
            // the names of what focus time holds, as many as there is room for
            const room = Math.max(0, Math.floor((px - 24) / 17));
            const named = held.length <= room ? held : held.slice(0, Math.max(0, room - 1));
            const style = {
              top: y(i.from) + 1,
              height: Math.max(LEAST_PX, px),
              '--l': i.lane,
              '--n': i.lanes,
              ...(s ? { '--c': s.hex } : null),
            } as CSSProperties;
            const title = `${i.title}, ${time(i.from)} to ${time(i.to)}${where ? `, ${where.label}` : ''}`;
            return (
              <div
                key={i.key}
                className={`px-dy-bk px-dy-bk--${kind} px-dy-bk--${size}`}
                data-testid={i.kind === 'draft' ? 'day-draft' : i.kind === 'slot' ? 'day-slot' : `hour-${i.key}`}
                data-stop={s?.id}
                data-lanes={i.lanes > 1 ? Math.min(3, i.lanes) : undefined}
                data-past={past || undefined}
                data-fixed={s?.fixed || undefined}
                data-into={(s && into === s.id) || undefined}
                data-lift={(i.kind === 'stop' && i.lifted) || undefined}
                data-open={(s && carded === s.id) || undefined}
                style={style}
                aria-label={title}
                {...(s ? { role: 'button', tabIndex: open ? 0 : -1, 'aria-haspopup': 'dialog' as const, onKeyDown: (e: KeyboardEvent<HTMLElement>) => onKey(e, s.id) } : null)}
              >
                <b>{icon && <Ic name={icon} />}<span>{i.title}</span></b>
                <small>{note}</small>
                {named.length > 0 && (
                  <ul>
                    {named.map((t, n) => <li key={n}>{t}</li>)}
                    {held.length > named.length && <li>{held.length - named.length} more</li>}
                  </ul>
                )}
                {where && s && <PlaceLine where={where} w={weatherFor(where, i)} prefs={prefs} />}
                {s && !s.fixed && !past && <i className="px-dy-rz" />}
              </div>
            );
          })}
          <div className="px-dy-nowl" style={{ top: y(at) }}><span>{time(at).replace(/\s?[ap]m/i, '')}</span></div>
          {stop >= hours.from && (
            <div className="px-dy-stopl" style={{ top: y(stop) }}>
              <button ref={stopButton} type="button" data-testid="day-stop-line" aria-haspopup="dialog" aria-expanded={picking} title="Change when you stop" onClick={() => setPicking(!picking)}>Stop {time(stop)}</button>
            </div>
          )}
          <div ref={hover} className="px-dy-hov" hidden><Ic name="plus" /><span /></div>
        </div>
      </div>
      {tipped && <Tip on={tip!.on} s={tipped} clock={clock} format={format} weatherFor={weatherFor} prefs={prefs} />}
      {picking && <TimePop anchor={stopButton} clock={clock} format={format} value={stop} from={Math.ceil(at / 15) * 15} to={Math.max(24 * 60 - 15, Math.min(at + 180, clock.end - 15))} label="When you stop" onPick={onStop} onClose={() => setPicking(false)} />}
    </div>
  );
});

export const DayAgenda = memo(function DayAgenda(p: DayAgendaProps) {
  const { open, strip, onFold, onAgenda } = p;
  return (
    <section ref={strip} className="px-dy-pane px-dy-pane--day" data-shut={!open || undefined} aria-label="Today’s agenda" data-testid="day-agenda">
      <div className="px-dy-rail" inert={open}>
        <button type="button" className="px-dy-rail-b" data-testid="day-agenda-open" title="Show today’s agenda (A)" onClick={() => onFold(true)}>
          <Ic name="foldr" />
          <span>Agenda</span>
          <Mini {...p} />
        </button>
        <button type="button" className="px-dy-rail-o" title="Open the Agenda on the next 4 days" aria-label="Open the Agenda on the next 4 days" onClick={onAgenda}><Ic name="out" /></button>
      </div>
      <div className="px-dy-pane-in" inert={!open}>
        <div className="px-dy-ph">
          <h2>Agenda</h2>
          <button type="button" className="px-dy-tb px-dy-go4" data-testid="day-open-agenda" title="Opens the Agenda on the next 4 days" onClick={onAgenda}>Open Agenda<Ic name="out" /></button>
          <button type="button" className="px-dy-tb px-dy-tb--icon" data-testid="day-agenda-fold" title="Fold the agenda away (A)" aria-label="Fold the agenda away" onClick={() => onFold(false)}><Ic name="foldl" /></button>
        </div>
        <Hours {...p} />
      </div>
    </section>
  );
});
