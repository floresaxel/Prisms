/**
 * Tasks › Date: the days beside a task. Its own day holds its mark — how long it
 * takes, how late it is, or its running clock. Pressing another day plans it for
 * that day; the mark drags along the line to another day, and dragged off the days
 * the task loses its date. Pressing the mark opens the calendar, and so does landing
 * on Later, which covers more than one day.
 *
 * The keyboard plans from the opened task's date button, so the days are hidden from
 * it and from screen readers, which get the date in words.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';

import type { IsoDate, Node } from '@prisms/core';
import type { RunningTimer } from '@prisms/ui';

import { formatDueDate, useDueDateFormatPref } from '../due-date-format';
import { ignoreReleaseClick } from '../release-click';
import { dateOfDay, DAY_KEYS, dayHead, dayParts, dayKeyOf, daysLate, shortMinutes, type DayKey } from '../tasks-page';
import { RunningClock } from './RunningClock';
import { DayPop } from './TaskPlanPops';

const DRAG_PX = 4;
/** How far left of today the mark goes before letting go means "no date". */
const OFF_PX = 12;
/** A dropped mark waits this long where it was let go for the saved date to arrive. */
const SETTLE_MS = 900;

const calm = () => typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Lights the heading of the day a mark is over (TaskDayHeads draws them). */
function aimAt(key: DayKey | null): void {
  for (const el of document.querySelectorAll<HTMLElement>('.px-tl-dh [data-day]')) el.toggleAttribute('data-aim', key !== null && el.dataset.day === String(key));
}

export const TaskDayTrack = memo(function TaskDayTrack({ task, todayDate, timer, onPlan }: { task: Node; todayDate: IsoDate; timer: RunningTimer | undefined; onPlan: (task: Node, date: IsoDate | null) => void }) {
  const format = useDueDateFormatPref();
  const key = dayKeyOf(task.due_date, todayDate);
  const late = daysLate(task.due_date, todayDate);
  const track = useRef<HTMLSpanElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const [picking, setPicking] = useState(false);
  /** Where the mark was when the task was given another day: it slides from there. */
  const from = useRef<number | null>(null);
  const settle = useRef(0);
  const cleanup = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const x = from.current;
    from.current = null;
    window.clearTimeout(settle.current);
    const el = mark.current;
    if (x === null || !el || calm() || typeof el.animate !== 'function') return;
    const dx = x - el.getBoundingClientRect().left;
    if (Math.abs(dx) > 1) el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.7,.2,1)' });
  }, [task.due_date]);
  useEffect(
    () => () => {
      window.clearTimeout(settle.current);
      cleanup.current?.();
    },
    [],
  );

  const plan = (to: DayKey | null) => {
    if (to === key && to !== 'later') return;
    from.current = mark.current?.getBoundingClientRect().left ?? null;
    if (to !== key) onPlan(task, to === null ? null : dateOfDay(to, todayDate));
    if (to === 'later') setPicking(true);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const el = mark.current;
    if (e.button !== 0 || !el || !track.current) return;
    e.preventDefault(); // no text selection, and the row under it does not start its own drag
    e.stopPropagation();
    const cells = [...track.current.children].map((c, i) => ({ key: DAY_KEYS[i]!, el: c as HTMLElement, box: c.getBoundingClientRect() }));
    const x0 = e.clientX;
    let over: (typeof cells)[number] | null = null;
    let off = false;
    let moved = false;
    const light = (next: typeof over) => {
      if (over === next) return;
      over?.el.removeAttribute('data-aim');
      next?.el.setAttribute('data-aim', '');
      over = next;
      aimAt(next?.key ?? null);
    };
    const move = (m: PointerEvent) => {
      if (!moved && Math.abs(m.clientX - x0) < DRAG_PX) return;
      moved = true;
      el.dataset.held = '';
      el.style.transform = `translateX(${m.clientX - x0}px)`;
      off = m.clientX < (cells[0]?.box.left ?? 0) - OFF_PX;
      el.toggleAttribute('data-off', off);
      light(off ? null : (cells.find((c) => m.clientX < c.box.right) ?? cells.at(-1) ?? null));
    };
    const drop = () => {
      el.style.transform = '';
      delete el.dataset.held;
      el.removeAttribute('data-off');
    };
    const end = (keep: boolean, held = false) => {
      stop();
      if (!moved) return;
      ignoreReleaseClick(held); // it is not a press on the mark, or on the row
      const to = over?.key ?? null;
      light(null);
      if (!keep || (!off && to === key && to !== 'later')) {
        drop();
        return;
      }
      // it stays where it was let go until the new date is in, then slides into its day
      settle.current = window.setTimeout(drop, SETTLE_MS);
      plan(off ? null : to);
      if (to === key) drop();
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const esc = (k: KeyboardEvent) => {
      if (k.key !== 'Escape') return;
      k.preventDefault();
      k.stopPropagation();
      end(false, true);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', esc, true);
      cleanup.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', esc, true);
    cleanup.current = () => {
      stop();
      aimAt(null);
    };
  };

  const later = task.due_date === null ? '' : formatDueDate(task.due_date, format.startsWith('mm') ? 'mmm-dd' : 'dd-mmm');
  const text = timer ? <RunningClock timer={timer} /> : late > 0 ? `${late}d late` : key === 'later' ? later : task.estimate_minutes ? shortMinutes(task.estimate_minutes) : '•';
  return (
    <>
      {task.due_date !== null && (
        <span className={`px-sr-only${late > 0 ? ' px-due--past' : ''}`} data-testid="due-date" data-date={task.due_date}>
          {late > 0 ? 'Was due' : 'Due'} {formatDueDate(task.due_date, format)}
        </span>
      )}
      <span ref={track} className="px-tl-track" aria-hidden="true" data-testid={`task-days-${task.id}`}>
        {DAY_KEYS.map((k, i) => (
          <span
            key={k}
            className="px-tl-day"
            data-day={k}
            title={k === key ? 'Drag to another day, or click to change' : `Plan for ${k === 0 ? 'today' : k === 'later' ? 'later' : dayHead(k, todayDate)}`}
            onClick={(e) => {
              e.stopPropagation();
              if (k === key) setPicking((p) => !p);
              else plan(k);
            }}
          >
            {k === key && (
              // nearer days are stronger in colour, further ones paler
              <span ref={mark} className={`px-tl-mk${late > 0 && !timer ? ' px-tl-mk--late' : ''}${timer ? ' px-tl-mk--now' : ''}`} style={{ '--k': `${Math.max(9, 27 - i * 2.4)}%` } as CSSProperties} data-testid={`task-mark-${task.id}`} onPointerDown={onPointerDown}>
                {text}
              </span>
            )}
          </span>
        ))}
      </span>
      {picking && <DayPop anchor={mark} value={task.due_date} todayDate={todayDate} onPick={(date) => onPlan(task, date)} onClose={() => setPicking(false)} />}
    </>
  );
});

/** The rules between the days, down the whole list, and today's column. */
export const TaskDayRules = () => <div className="px-tl-rules" aria-hidden="true">{DAY_KEYS.map((k) => <i key={k} />)}</div>;

/** The days over the list: how much is planned on each. Pressing one shows only its tasks; pressing it again shows them all. */
export function TaskDayHeads({ tasks, todayDate, picked, onPick }: { tasks: readonly Node[]; todayDate: IsoDate; picked: DayKey | null; onPick: (key: DayKey | null) => void }) {
  const minutes = new Map<DayKey, number>();
  for (const t of tasks) {
    const k = dayKeyOf(t.due_date, todayDate);
    if (k !== null) minutes.set(k, (minutes.get(k) ?? 0) + (t.estimate_minutes ?? 0));
  }
  return (
    <div className="px-tl-dh" role="group" aria-label="Days">
      {DAY_KEYS.map((k) => {
        const on = picked === k;
        const name = dayHead(k, todayDate);
        const { week, day } = dayParts(k, todayDate);
        const planned = minutes.get(k) ? shortMinutes(minutes.get(k)!) : null;
        return (
          <button key={k} type="button" className={`px-tl-dhb${k === 0 ? ' px-tl-dhb--today' : ''}${on ? ' px-tl-dhb--on' : ''}`} data-day={k} data-testid={`tasks-day-${k}`} aria-pressed={on} aria-label={planned ? `${name}, ${planned}` : name} title={on ? 'Show every day' : `Show only ${name}`} onClick={() => onPick(on ? null : k)}>
            <i>{week}</i>
            {day !== null && <b>{day}</b>}
            <small>{planned ?? '–'}</small>
          </button>
        );
      })}
    </div>
  );
}
