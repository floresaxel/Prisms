/**
 * The two cards of My Day's stops. `DayMake` stands beside a new stretch on the hours: a
 * task (one there is, or a new one), focus time for up to five, or blocked time with a
 * place. `DayStopCard` is what a stop opens: when it starts, how long it takes, where it is
 * with the weather there, the tasks it holds, and off the day.
 *
 * Testids: day-make, day-make-<kind>, day-make-find, day-make-pick-<task>, day-make-pool-<task>,
 * day-make-place, day-make-grow, day-make-go; day-card, day-card-from-less / -more,
 * day-card-len-less / -more, day-card-place, day-card-check-<task>, focus-remove-<task>, day-card-add,
 * day-card-add-<task>, day-card-details, day-card-off, day-card-done, day-card-start.
 */
import { useRef, useState, type FormEvent, type RefObject } from 'react';

import { MAX_TITLE_LENGTH, type Place } from '@prisms/core';
import { Ic } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { MAX_FOCUS_TASKS } from '../focus-session';
import { takesOf, type DayStop, type Where } from '../myday-door';
import { clockText, type DayClock, type DayTask, type Span } from '../myday-page';
import { shortMinutes } from '../tasks-page';
import { tr } from '../terms';
import type { Weather, WeatherPrefs } from '../weather';
import { AnchorPop } from './AnchorPop';
import { CheckFace } from './CheckFace';
import type { Draft } from './DayAgenda';
import { Wx } from './DayWeather';
import { PlacePicker } from './PlacePicker';
import { short, type DayActions } from './useDayActions';

interface Shared {
  clock: DayClock;
  format: ClockFormat;
  /** What can still be given a time, the most pressing first. */
  free: readonly DayTask[];
  recent: readonly Place[];
  weatherFor: (where: Where | null, span: Span) => Weather | null;
  prefs: WeatherPrefs;
  act: DayActions;
}

const KINDS = [['task', 'Task'], ['focus', 'Focus time'], ['event', 'Block time']] as const;
const HOLDER = { task: 'New task, or find one', focus: 'Find tasks to pool, up to five', event: 'What is it for?' } as const;
/** What is left of a task's time, or what is in it already. */
export const lengthText = (t: Pick<DayTask, 'left' | 'logged'>): string => (t.left !== null ? shortMinutes(t.left) : t.logged >= 1 ? `${shortMinutes(t.logged)} in` : '');

export function DayMake({ draft, sized, anchor, clock, format, free, recent, weatherFor, prefs, act, roomAfter, onChange, onClose }: Shared & {
  draft: Draft;
  /** Its length was drawn: what goes into it takes that, not its own time. */
  sized: boolean;
  anchor: RefObject<HTMLElement | null>;
  /** Where the next stop, or the day, ends the room after the stretch. */
  roomAfter: number;
  onChange: (draft: Draft) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [pool, setPool] = useState<readonly string[]>([]);
  const [place, setPlace] = useState<Place | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const q = text.trim();
  const { kind, from, to } = draft;
  const length = to - from;
  const found = free.filter((t) => t.task.title.toLowerCase().includes(q.toLowerCase()));
  const pooled = pool.flatMap((id) => free.find((t) => t.id === id) ?? []);
  const need = pooled.reduce((sum, t) => sum + (t.left ?? 0), 0);
  const unknown = pooled.filter((t) => t.left === null).length;
  const grown = Math.ceil(need / 15) * 15;

  const turn = (next: Draft['kind']) => {
    // an hour for focus time, where there is that much room
    const long = next === 'focus' && !sized ? Math.max(to, Math.min(from + 60, roomAfter)) : to;
    onChange({ kind: next, from, to: long });
    input.current?.focus({ preventScroll: true });
  };
  const go = (e?: FormEvent) => {
    e?.preventDefault();
    if (kind === 'task' && q === '') return;
    onClose();
    if (kind === 'task') act.make({ kind, title: q, from, to });
    else if (kind === 'focus') act.make({ kind, tasks: pool, from, to });
    else act.make({ kind, title: q, place, from, to });
  };
  const toggle = (id: string) => setPool((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < MAX_FOCUS_TASKS ? [...p, id] : p));

  const rows = kind === 'task' ? found.filter((t) => q !== '' || !sized || t.left === null || t.left <= length + 0.5).slice(0, 5) : [...pooled, ...found.filter((t) => !pool.includes(t.id))].slice(0, 6);
  return (
    <AnchorPop anchor={anchor} onClose={onClose} width={300} label="New on the agenda" className="px-dy-pop px-dy-card" testId="day-make" side>
      <div className="px-dy-seg" role="tablist" aria-label="What it is">
        {KINDS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={k === kind} data-testid={`day-make-${k}`} onClick={() => turn(k)}>{tr(label)}</button>)}
      </div>
      <p className="px-dy-when">
        <b>{clockText(clock, from, format)} to {clockText(clock, to, format)}</b>
        <span>{shortMinutes(length)}</span>
        <Wx w={weatherFor(place && { label: place.label, spot: place }, draft)} prefs={prefs} />
      </p>
      <form onSubmit={go}>
        <input ref={input} data-first className="px-dy-find" data-testid="day-make-find" autoComplete="off" maxLength={MAX_TITLE_LENGTH} aria-label={kind === 'event' ? 'What it is for' : tr('Name of the task')} placeholder={tr(HOLDER[kind])} value={text} onChange={(e) => setText(e.target.value)} />
      </form>
      {kind === 'event' ? (
        <PlacePicker value={place && { label: place.label, spot: place }} recent={recent} testId="day-make-place" onPick={setPlace} />
      ) : (
        <div className="px-dy-clist">
          {rows.map((t) => {
            const on = pool.includes(t.id);
            return kind === 'task' ? (
              <button key={t.id} type="button" className="px-dy-mi" data-testid={`day-make-pick-${t.id}`} onClick={() => { onClose(); act.add(t, from, sized ? length : takesOf(t)); }}>
                <span>{t.task.title}</span>
                <small>{lengthText(t)}</small>
              </button>
            ) : (
              <button key={t.id} type="button" className="px-dy-mi" data-testid={`day-make-pool-${t.id}`} aria-pressed={on} disabled={!on && pool.length >= MAX_FOCUS_TASKS} onClick={() => toggle(t.id)}>
                <i className={`px-ckb${on ? ' px-ckb--done' : ''}`}><CheckFace /></i>
                <span>{t.task.title}</span>
                <small>{lengthText(t)}</small>
              </button>
            );
          })}
        </div>
      )}
      {(kind !== 'task' || q !== '') && (
        <div className="px-dy-cfoot">
          {kind === 'focus' && <span>{pool.length} of {MAX_FOCUS_TASKS}{need > 0 ? `, ${shortMinutes(need)} of work` : ''}{unknown > 0 ? `, ${unknown} with no time set` : ''}</span>}
          {kind === 'focus' && grown > length && <button type="button" className="px-dy-tb" data-testid="day-make-grow" onClick={() => onChange({ ...draft, to: from + grown })}>Make it {shortMinutes(grown)}</button>}
          <button type="button" className="px-btn px-btn--primary" data-testid="day-make-go" onClick={() => go()}>{kind === 'task' ? `Add “${short(q, 22)}”` : kind === 'focus' ? 'Add' : 'Block it'}</button>
        </div>
      )}
    </AnchorPop>
  );
}

/** A figure with a press either way. */
function Steps({ label, value, name, less, more }: { label: string; value: string; name: string; less: (() => void) | null; more: (() => void) | null }) {
  return (
    <div className="px-dy-num">
      <span>{label}</span>
      <button type="button" data-testid={`day-card-${name}-less`} aria-label={`${label}: ${name === 'from' ? 'earlier' : 'shorter'}`} disabled={!less} onClick={() => less?.()}><Ic name="minus" /></button>
      <b>{value}</b>
      <button type="button" data-testid={`day-card-${name}-more`} aria-label={`${label}: ${name === 'from' ? 'later' : 'longer'}`} disabled={!more} onClick={() => more?.()}><Ic name="plus" /></button>
    </div>
  );
}

const STEP = 5;

export function DayStopCard({ s, anchor, side, at, last, clock, format, free, recent, weatherFor, prefs, act, start, lock, onCheck, onClose }: Shared & {
  s: DayStop;
  anchor: RefObject<HTMLElement | null>;
  side: boolean;
  at: number;
  /** The last minute of the day's page. */
  last: number;
  /** The task its Start is for, or null. */
  start: DayTask | null;
  lock: string | null;
  onCheck: (held: { id: string; done: boolean }) => void;
  onClose: () => void;
}) {
  const more = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const t = s.task;
  const over = s.to <= at;
  const fixed = s.fixed || over;
  const move = (from: number, to: number) => () => act.move(s, { from, to });
  const length = s.to - s.from;
  const sub = t ? (t.projectTitle ?? tr('No project')) : s.kind === 'focus' ? tr(`${s.held.length} of ${MAX_FOCUS_TASKS} tasks`) : s.fixed ? 'Locked on the Agenda' : s.kind === 'rest' ? 'Break' : 'Blocked time';
  const ids = s.held.map((x) => x.id);
  const w = weatherFor(s.where, s);
  return (
    <AnchorPop anchor={anchor} onClose={onClose} width={300} label={s.title} className="px-dy-pop px-dy-card" testId="day-card" side={side} noFocus>
      <div className="px-dy-ch">
        <h3>{s.kind === 'focus' && <Ic name="target" />}{s.title}</h3>
        {t && <button type="button" className="px-dy-tb px-dy-tb--icon" data-testid="day-card-details" aria-haspopup="dialog" aria-label={tr('Open task details')} title={tr('Open task details')} onClick={() => { onClose(); act.details(t.id); }}><Ic name="expand" /></button>}
      </div>
      <p className="px-dy-csub">{sub}{t && s.fixed ? ', locked on the Agenda' : ''}</p>
      <Steps label="Starts" name="from" value={clockText(clock, s.from, format)} less={!fixed && s.from - STEP >= at - STEP ? move(s.from - STEP, s.to - STEP) : null} more={!fixed && s.to + STEP <= last ? move(s.from + STEP, s.to + STEP) : null} />
      <Steps label="Takes" name="len" value={shortMinutes(length)} less={!fixed && length - STEP >= 10 ? move(s.from, s.to - STEP) : null} more={!fixed && s.to + STEP <= last ? move(s.from, s.to + STEP) : null} />
      <PlacePicker value={s.where} recent={recent} testId="day-card-place" onPick={(place) => act.place(s, place)} />
      {w && <p className="px-dy-cwx"><Wx w={w} prefs={prefs} /><small>{s.where ? `at ${s.where.label}` : 'at home'}</small></p>}
      {s.kind === 'focus' && (
        <>
          {s.held.length > 0 && (
            <ul className="px-dy-pool">
              {s.held.map((x) => (
                <li key={x.id} data-done={x.done || undefined}>
                  <button type="button" className={`px-ckb${x.done ? ' px-ckb--done' : ''}`} data-testid={`day-card-check-${x.id}`} aria-pressed={x.done} aria-label={`${x.done ? 'Reopen' : 'Done'}: ${x.title}`} onClick={() => onCheck(x)}><CheckFace /></button>
                  <span>{x.title}</span>
                  <button type="button" className="px-dy-tb px-dy-tb--icon" data-testid={`focus-remove-${x.id}`} aria-label={`Take out: ${x.title}`} title="Take out of this session" onClick={() => act.hold(s, ids.filter((id) => id !== x.id))}><Ic name="x" /></button>
                </li>
              ))}
            </ul>
          )}
          {s.held.length < MAX_FOCUS_TASKS && free.length > 0 && <button ref={more} type="button" className="px-dy-tb px-dy-cadd" data-testid="day-card-add" aria-haspopup="menu" aria-expanded={adding} onClick={() => setAdding(!adding)}><Ic name="plus" />{tr('Add a task')}</button>}
          {adding && (
            <AnchorPop anchor={more} onClose={() => setAdding(false)} width={300} label={tr('Add a task')} className="px-dy-pop px-dy-menu" testId="day-card-add-menu" noFocus>
              {free.slice(0, 8).map((x) => (
                <button key={x.id} type="button" className="px-dy-mi" data-testid={`day-card-add-${x.id}`} onClick={() => { setAdding(false); act.hold(s, [...ids, x.id]); }}>
                  <span>{x.task.title}</span>
                  <small>{lengthText(x)}</small>
                </button>
              ))}
            </AnchorPop>
          )}
        </>
      )}
      <div className="px-dy-cfoot">
        {!s.fixed && !(s.kind === 'rest' && over) && <button type="button" className="px-dy-tb" data-testid="day-card-off" onClick={() => { onClose(); act.off(s); }}>Take off the day</button>}
        {t && !t.capture && <button type="button" className="px-dy-tb" data-testid="day-card-done" disabled={t.blocked} title={t.blocked ? 'Finish what it waits on first' : undefined} onClick={() => { onClose(); act.check(t); }}>Done</button>}
        {start && (
          <button type="button" className="px-btn px-btn--primary" data-testid="day-card-start" disabled={lock !== null} title={lock ?? undefined} onClick={() => { onClose(); act.start(start); }}>
            <Ic name="play" className="px-ic px-ic--solid" /> Start
          </button>
        )}
      </div>
    </AnchorPop>
  );
}
