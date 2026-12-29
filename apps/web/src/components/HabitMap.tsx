/**
 * The consistency map: weeks as columns, Mon–Sun as rows, one gold hue light →
 * dark for how much of the day's goal was done. With no habit picked it shades
 * the daily habits together; with one picked it shows that habit — a day inside
 * a week (month…) already met on another day is tinted, so a weekly habit reads
 * as covered rather than missed — and, when `onToggle` is given, a click fixes a
 * past day. Cells grow to fill the width and shrink to fit it: never a scroll
 * bar, nothing to pan. The tip is portalled to <body> so no card clips it.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';

import { addDays, periodStart, weekStart, type IsoDate } from '@prisms/core';

import { dateText } from '../date-text';
import { formatMinutes } from '../format';
import { isDailyMode, PERIOD_NOUN } from '../habit-board';
import { dayLabel, useCheckedLine } from './useCheckedAt';
import type { BoardEntry } from './useHabitBoard';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** Width of the Mon/Wed/Fri label column, and the gap after it. */
const DAY_LABEL_W = 28;
const MIN_CELL = 5;
/** Half the tip's widest text, kept off the viewport's edges. */
const TIP_HALF = 90;

function levelOf(progress: number): number {
  if (progress <= 0) return 0;
  if (progress >= 1) return 4;
  if (progress > 2 / 3) return 3;
  if (progress > 1 / 3) return 2;
  return 1;
}

/** Every map on screen, by its own way of reading its width again. */
const maps = new Set<() => void>();
/** Fit every map to its room now, rather than a frame after it changed (habitSheetSwap). */
export function remeasureMaps(): void {
  flushSync(() => maps.forEach((measure) => measure()));
}

interface Cell {
  date: IsoDate;
  kind: 'none' | 'covered' | 'level';
  level: number;
  /** The lines of the tip after the date. */
  lines: string[];
  /** A click would change it (the picked habit's day, not met by the clock). */
  editable: boolean;
  done: boolean;
}

export interface HabitMapProps {
  entries: readonly BoardEntry[];
  pick: BoardEntry | null;
  weeks: number;
  today: IsoDate;
  totalMinutesByDay: ReadonlyMap<IsoDate, number>;
  maxCell?: number;
  /** Fix a past day of the picked habit (check it off, or take the check-off back). */
  onToggle?: (date: IsoDate, done: boolean) => void;
  /** Test-id prefix: `habit` on the page, `sheet` in a habit's sheet. */
  idPrefix?: string;
}

export function HabitMap({ entries, pick, weeks, today, totalMinutesByDay, maxCell = 21, onToggle, idPrefix = 'habit' }: HabitMapProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    let pending = 0;
    // at once the first time, so the map never shows a frame at another size
    const measure = () => setWidth(el.clientWidth);
    measure();
    maps.add(measure);
    const ro = new ResizeObserver((e) => {
      pending = Math.floor(e[0]?.contentRect.width ?? 0);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setWidth((prev) => (prev === pending ? prev : pending));
      });
    });
    ro.observe(el);
    return () => {
      maps.delete(measure);
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);
  const [hover, setHover] = useState<{ cell: Cell; x: number; y: number; below: boolean } | null>(null);
  useEffect(() => {
    if (!hover) return;
    const hide = () => setHover(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [hover]);

  const first = addDays(weekStart(today), -7 * (weeks - 1));
  const editing = !!(onToggle && pick && pick.kind !== 'time');
  const checkedLine = useCheckedLine();

  const cells = useMemo(() => {
    const out = new Map<IsoDate, Cell>();
    if (pick) {
      const metPeriods = new Set(pick.marks.filter((m) => m.met).map((m) => m.start));
      const noun = PERIOD_NOUN[pick.mode];
      for (const day of pick.history.days) {
        if (day.date < first) continue;
        const lines: string[] = [];
        let kind: Cell['kind'] = 'level';
        let level = 0;
        const byClock = day.done && ((pick.target !== null && day.minutes >= pick.target) || pick.quota !== null);
        if (!day.active) {
          kind = 'none';
          lines.push('Not started yet');
        } else if (day.done) {
          level = 4;
          lines.push(day.checkedAt ? checkedLine(day.checkedAt, day.date) : byClock ? 'Done by the clock' : 'Done');
        } else if (!isDailyMode(pick.mode) && metPeriods.has(periodStart(day.date, pick.mode))) {
          kind = 'covered';
          lines.push(`Met earlier that ${noun}`);
        } else {
          const p = pick.quota !== null ? Math.min(1, day.minutes / pick.quota) : day.progress;
          level = levelOf(p);
          lines.push(pick.quota !== null || pick.target !== null ? `${Math.round(p * 100)}% of the goal` : 'Not done');
        }
        if (day.minutes > 0) lines.push(`${formatMinutes(day.minutes)} clocked`);
        const editable = editing && day.active && !byClock;
        if (editable) lines.push(day.done ? 'Click to take it back' : 'Click to mark it done');
        out.set(day.date, { date: day.date, kind, level, lines, editable, done: day.done });
      }
      return out;
    }
    // every daily habit (all of them when none is daily)
    const daily = entries.filter((e) => isDailyMode(e.mode));
    const base = daily.length > 0 ? daily : entries;
    const byDate = new Map<IsoDate, { sum: number; done: number; n: number }>();
    for (const e of base) {
      for (const day of e.history.days) {
        if (day.date < first || !day.active) continue;
        const c = byDate.get(day.date) ?? { sum: 0, done: 0, n: 0 };
        c.n += 1;
        c.sum += day.progress;
        if (day.done) c.done += 1;
        byDate.set(day.date, c);
      }
    }
    for (let d = first; d <= today; d = addDays(d, 1)) {
      const c = byDate.get(d);
      const minutes = totalMinutesByDay.get(d) ?? 0;
      if (!c) {
        out.set(d, { date: d, kind: 'none', level: 0, lines: ['No habits yet'], editable: false, done: false });
        continue;
      }
      const lines = [`${c.done} of ${c.n} ${daily.length > 0 ? 'daily ' : ''}habit${c.n === 1 ? '' : 's'} done`];
      if (minutes > 0) lines.push(`${formatMinutes(minutes)} clocked`);
      out.set(d, { date: d, kind: 'level', level: levelOf(c.sum / c.n), lines, editable: false, done: c.done === c.n });
    }
    return out;
  }, [pick, entries, first, today, totalMinutesByDay, editing, checkedLine]);

  const gap = weeks <= 5 ? 4 : weeks <= 27 ? 3 : 2;
  const fit = width > 0 ? Math.floor((width - DAY_LABEL_W - 6 - gap * (weeks - 1)) / weeks) : maxCell;
  const size = Math.max(MIN_CELL, Math.min(maxCell, fit));
  const cols = Array.from({ length: weeks }, (_, i) => addDays(first, i * 7));

  return (
    <div className={`px-hr-fit${editing ? ' px-hr-fit--edit' : ''}`} ref={ref}>
      <div className="px-hr-cal" onMouseLeave={() => setHover(null)}>
        <div className="px-hr-days" style={{ gap, paddingTop: 16 }} aria-hidden>
          {WEEKDAYS.map((w, i) => (
            <span key={w} style={{ height: size, lineHeight: `${size}px` }}>{size >= 13 || i % 2 === 0 ? w : ''}</span>
          ))}
        </div>
        <div className="px-hr-grid-wrap">
          <div className="px-hr-months" style={{ gap }} aria-hidden>
            {cols.map((w, i) => {
              const prev = i > 0 ? cols[i - 1]!.slice(5, 7) : null;
              const label = w.slice(5, 7) !== prev ? dateText(new Date(`${w}T12:00:00Z`), undefined, { month: 'short', timeZone: 'UTC' }) : '';
              return <span key={w} style={{ width: size }}>{label}</span>;
            })}
          </div>
          <div className="px-hr-grid" style={{ gap }} role="grid" aria-label={pick ? `${pick.view.habit.title} by day` : 'Daily habits by day'} data-testid={`${idPrefix}-heatmap`}>
            {cols.map((w) => (
              <div className="px-hr-col" key={w} style={{ gap }} role="row">
                {WEEKDAYS.map((_, i) => {
                  const date = addDays(w, i);
                  const cell = date <= today ? cells.get(date) : undefined;
                  if (!cell) return <span key={date} className="px-hr-cell px-hr-cell--future" style={{ width: size, height: size }} role="gridcell" />;
                  const cls = `px-hr-cell${cell.kind === 'none' ? ' px-hr-cell--none' : cell.kind === 'covered' ? ' px-hr-cell--cov' : ''}${date === today ? ' px-hr-cell--today' : ''}${cell.editable ? ' px-hr-cell--edit' : ''}`;
                  const label = `${dayLabel(date)}: ${cell.lines.join(', ')}`;
                  const props = {
                    className: cls,
                    'data-level': cell.level,
                    'data-date': date,
                    'data-testid': `${idPrefix}-cell-${date}`,
                    style: { width: size, height: size },
                    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
                      const box = e.currentTarget.getBoundingClientRect();
                      const below = box.top < 80;
                      const x = Math.min(window.innerWidth - TIP_HALF, Math.max(TIP_HALF, box.left + box.width / 2));
                      setHover({ cell, x, y: below ? box.bottom : box.top, below });
                    },
                  };
                  return cell.editable ? (
                    <button key={date} type="button" role="gridcell" aria-label={label} aria-pressed={cell.done} {...props} onClick={() => { setHover(null); onToggle?.(date, cell.done); }} />
                  ) : (
                    <span key={date} role="gridcell" aria-label={label} {...props} />
                  );
                })}
              </div>
            ))}
          </div>
          <div className="px-hr-legend" aria-hidden>
            <span>Less</span>
            {[0, 1, 2, 3, 4].map((l) => <span key={l} className="px-hr-cell" data-level={l} style={{ width: 11, height: 11 }} />)}
            <span>More</span>
          </div>
        </div>
      </div>
      {hover &&
        createPortal(
          <div className={`px-hr-tip${hover.below ? ' px-hr-tip--below' : ''}`} role="tooltip" style={{ left: hover.x, top: hover.y }} data-testid={`${idPrefix}-tip`}>
            <b>{dayLabel(hover.cell.date)}</b>
            {hover.cell.lines.map((l) => (
              <span key={l}>{l}</span>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
