/**
 * The Agenda's month: whole weeks, from the one holding the 1st to the one
 * holding the last day, on one sheet that runs to the foot of the page.
 *
 * Each day is tinted by how full it is (its planned work against its hours) and
 * underlined amber when it runs over; a day off is hatched. A day lists its
 * items — all-day first, then by time — as many as fit, then "N more", which
 * opens the whole day's list over the cell. An all-day item over several days is
 * one bar across them, in the same line of each.
 *
 * A click picks the day (the rail beside the sheet shows it); a double-click
 * opens it on its own. Anything carried onto a day lands there: a task in the
 * day's first free slot (all day when there is none), a block at the same time
 * it had, an all-day item as that day's (the screen decides — `onDropDay`).
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';

import { Ic, type AgendaBlock } from '@prisms/ui';

import { allDayRun, daySpanText, fmtDuration, MONTHS_SHORT, type AllDaySlot, type DayLoad } from '../agenda-days';
import { weekNumberOf, type WeekFormat } from '../week-format';
import { LoadPentagon, loadText } from './AgendaRail';
import { RunningDot } from './RunningDot';

/** One item line, and the gap between two (theme.css `.px-ag-mi`). */
const ITEM_PX = 18;
const ITEM_GAP_PX = 2;
/** The least a month is drawn, however short the window. */
const MIN_MONTH_PX = 420;

/** How tall the month may be so it ends at the bottom of the window (like the week's sheet). */
function useFitHeight(ref: RefObject<HTMLDivElement | null>): number {
  const [h, setH] = useState(640);
  useLayoutEffect(() => {
    let raf = 0;
    const fit = () => {
      raf = 0;
      const el = ref.current;
      const content = el?.closest<HTMLElement>('.px-content');
      if (!el || !content) return;
      const top = el.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
      const avail = content.clientHeight - top - (parseFloat(getComputedStyle(content).paddingBottom) || 0);
      setH(Math.max(MIN_MONTH_PX, Math.floor(avail)));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(fit);
    };
    fit();
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
    };
  }, [ref]);
  return h;
}

/** How many item lines a cell's list holds, measured off the first cell. */
function useItemsFit(grid: RefObject<HTMLDivElement | null>, deps: unknown): number {
  const [fit, setFit] = useState(3);
  useLayoutEffect(() => {
    const el = grid.current?.querySelector<HTMLElement>('.px-ag-mc-items');
    if (!el) return undefined;
    const measure = () => {
      const h = el.clientHeight;
      if (h > 0) setFit(Math.max(1, Math.floor((h + ITEM_GAP_PX) / (ITEM_PX + ITEM_GAP_PX))));
    };
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [grid, deps]);
  return fit;
}

export interface MonthDay {
  /** By row (agenda-days.ts allDayRows): null where a row is empty on this day. */
  allDay: readonly (AllDaySlot | null)[];
  timed: readonly AgendaBlock[];
}

/**
 * A cell's lines, in order: its all-day items each in its own row, its timed
 * ones in the rows left free between them, then the rest.
 */
function cellLines({ allDay, timed }: MonthDay): (AllDaySlot | AgendaBlock | null)[] {
  const rest = [...timed];
  const lines = allDay.map((s) => s ?? rest.shift() ?? null);
  return [...lines, ...rest];
}

export const AgendaMonth = memo(function AgendaMonth({
  weeks,
  month,
  weekdays,
  weekFormat,
  todayDate,
  selectedDay,
  selectedBlockId,
  dragActive,
  slide,
  turn,
  strip,
  running,
  now,
  dayOf,
  loadOf,
  hasNote,
  colorOf,
  clockOf,
  onSelectDay,
  onOpenDay,
  onDropDay,
  onPressBlock,
  onClickBlock,
}: {
  weeks: readonly (readonly string[])[];
  /** `YYYY-MM` of the month shown: the days outside it are dimmed. */
  month: string;
  weekdays: readonly string[];
  /** Numbers the weeks in the left-most column (Settings › week format). */
  weekFormat: WeekFormat;
  todayDate: string;
  selectedDay: string | null;
  selectedBlockId: string | null;
  dragActive: boolean;
  /** The way the last page turn went, for the slide in. */
  slide: 'next' | 'prev' | null;
  /** Counts the page turns that slide in: each one's rows are new. */
  turn: number;
  /** While the month is being scrolled: its weeks with the months either side of it (agenda-pan.ts), else null. */
  strip: readonly (readonly string[])[] | null;
  running: ReadonlySet<string>;
  now: number;
  dayOf: (date: string) => MonthDay;
  loadOf: (date: string) => DayLoad;
  hasNote: (date: string) => boolean;
  /** What a task wears: its picked colour, else its vision's, else the no-vision grey (null for anything but a task). */
  colorOf: (b: AgendaBlock) => string | null;
  clockOf: (instant: number) => string;
  onSelectDay: (date: string) => void;
  onOpenDay: (date: string) => void;
  onDropDay: (date: string) => void;
  /** `date`: the day of it that was pressed. */
  onPressBlock: (b: AgendaBlock, e: ReactMouseEvent, date: string) => void;
  onClickBlock: (b: AgendaBlock) => void;
}) {
  const root = useRef<HTMLDivElement | null>(null);
  const grid = useRef<HTMLDivElement | null>(null);
  const height = useFitHeight(root);
  const drawn = strip ?? weeks;
  const fit = useItemsFit(grid, `${height}|${weeks.length}|${drawn[0]?.[0]}`);
  const [more, setMore] = useState<{ date: string; left: number; top: number; width: number } | null>(null);

  // the opened day closes on a press elsewhere, on Escape, and when the month changes or is scrolled
  useEffect(() => setMore(null), [month, strip !== null]);
  useEffect(() => {
    if (!more) return undefined;
    const onDown = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || e.target.closest('.px-ag-mo-more, .px-ag-mc-more')) return;
      setMore(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMore(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [more]);

  /** An item's line. `slot`: an all-day item's days, for its bar and what it says on hover; `testId` when it is not the item's first piece. */
  const item = (b: AgendaBlock, date: string, slot?: AllDaySlot, testId = `month-block-${b.id}`) => {
    const color = colorOf(b);
    const live = (slot ? slot.first <= todayDate && todayDate <= slot.last : date === todayDate) && b.taskId !== null && running.has(b.taskId) && b.startsAt <= now && now < b.endsAt;
    const cls = [
      'px-ag-mi',
      b.allDay ? 'px-ag-mi--allday' : '',
      // an all-day task, or an event with a colour, is a solid bar in it
      b.allDay && (b.blockKind === 'task' || color) ? 'px-ag-mi--fill' : '',
      `px-ag-mi--${b.blockKind}`,
      b.blockKind === 'timeblock' && b.blocksOthers ? 'px-ag-mi--blocked' : '',
      b.status === 'suggested' ? 'px-ag-mi--suggested' : '',
      !b.justified && !color ? 'px-ag-mi--grey' : '',
      b.id === selectedBlockId ? 'px-ag-mi--sel' : '',
    ].filter(Boolean).join(' ');
    return (
      <div
        key={b.id}
        className={cls}
        role="button"
        tabIndex={0}
        data-testid={testId}
        data-bid={b.id}
        title={b.allDay ? `${b.title} · ${slot && slot.days > 1 ? `${daySpanText(slot.first, slot.last)}, ` : ''}all day` : `${b.title} · ${clockOf(b.startsAt)}–${clockOf(b.endsAt)}`}
        style={color ? ({ '--px-vc': color } as CSSProperties) : undefined}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          onPressBlock(b, e, date);
        }}
        onClick={(e) => {
          e.stopPropagation();
          onClickBlock(b);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onClickBlock(b);
          }
        }}
      >
        {b.allDay ? b.anchored && <Ic name="lock" className="px-ag-mi-lock" /> : <span className="px-ag-mi-t">{clockOf(b.startsAt)}</span>}
        <span className="px-ag-mi-x">
          <RunningDot running={live} />
          {b.title}
        </span>
      </div>
    );
  };

  /**
   * An all-day item in a cell: that day's piece of a bar drawn across every day
   * of the week it runs over (theme.css `.px-run`).
   */
  const bar = (slot: AllDaySlot, date: string, week: readonly string[]) => {
    const run = allDayRun(slot, date, week);
    return (
      <div
        key={slot.block.id}
        className={`px-run${run.before ? ' px-run--before' : ''}${run.after ? ' px-run--after' : ''}`}
        style={{ '--px-at': run.at, '--px-of': run.of } as CSSProperties}
      >
        {item(slot.block, date, slot, run.at === 0 && !run.before ? undefined : `month-block-${slot.block.id}-${date}`)}
      </div>
    );
  };

  const opened = more ? dayOf(more.date) : null;

  /** A row's week number, the current week's in blue. */
  const weekCell = (wk: readonly string[]) => {
    const week = wk[0] ? weekNumberOf(wk[0], weekFormat).week : 0;
    return (
      <div
        className={`px-ag-mo-wk${wk.includes(todayDate) ? ' px-ag-mo-wk--now' : ''}`}
        data-testid={`month-week-${wk[0]}`}
        title={week > 0 ? `Week ${week}` : undefined}
      >
        {week > 0 ? week : ''}
      </div>
    );
  };

  return (
    <div
      ref={root}
      className={`px-ag-mo${dragActive ? ' px-ag-mo--dropping' : ''}`}
      data-testid="agenda-month"
      data-month={month}
      style={{ height }}
    >
      <div className="px-ag-mo-h" aria-hidden="true">
        <div className="px-ag-mo-wk">Wk</div>
        {weekdays.map((w) => (
          // the name in its own box: the grid's weekday names glide into it and back (agendaUnfold.ts)
          <div key={w}>
            <span data-wd={w}>{w}</span>
          </div>
        ))}
      </div>
      <div
        ref={grid}
        key={turn}
        className={`px-ag-mo-rows${slide ? ` px-ag-mo-rows--${slide}` : ''}${strip ? ' px-ag-mo-rows--pan' : ''}`}
        style={{ '--px-rows': weeks.length } as CSSProperties}
      >
        {drawn.map((wk) => (
          <div key={wk[0]} className="px-ag-mo-row">
            {weekCell(wk)}
            {wk.map((date) => {
              const all = cellLines(dayOf(date));
              const load = loadOf(date);
              const heat = load.off ? 0 : Math.round(Math.min(1, load.ratio) * 10);
              const out = date.slice(0, 7) !== month;
              const shown = all.length > fit ? all.slice(0, Math.max(0, fit - 1)) : all;
              const hidden = all.slice(shown.length).filter((x) => x !== null).length;
              const cls = [
                'px-ag-mc',
                out ? 'px-ag-mc--out' : '',
                date === todayDate ? 'px-ag-mc--today' : '',
                date === selectedDay ? 'px-ag-mc--sel' : '',
                date < todayDate ? 'px-ag-mc--past' : '',
                load.off ? 'px-ag-mc--off' : '',
                load.over ? 'px-ag-mc--over' : '',
              ].filter(Boolean).join(' ');
              const day = Number(date.slice(8));
              return (
                <div
                  key={date}
                  className={cls}
                  data-testid={`month-day-${date}`}
                  data-date={date}
                  aria-current={date === todayDate ? 'date' : undefined}
                  title={`${loadText(load)}\nDouble-click to open this day on its own`}
                  style={{ '--px-heat': heat } as CSSProperties}
                  onClick={() => onSelectDay(date)}
                  onDoubleClick={() => onOpenDay(date)}
                  onMouseUp={dragActive ? () => onDropDay(date) : undefined}
                  // the carried card reads where a drop here would land
                  data-drop-day={date}
                  data-drop-kind="month"
                >
                  <div className="px-ag-mc-h">
                    <span className="px-ag-mc-n">{day}</span>
                    {day === 1 && <span className="px-ag-mc-m">{MONTHS_SHORT[Number(date.slice(5, 7)) - 1]}</span>}
                    {hasNote(date) && (
                      <span className="px-note-ic" data-testid={`month-note-${date}`} role="img" aria-label="has note">
                        <Ic name="note" />
                      </span>
                    )}
                    <span className="px-ag-grow" />
                    {load.planned > 0 && <span className="px-ag-mc-hrs">{fmtDuration(load.planned)}</span>}
                    {(load.planned > 0 || load.off) && <LoadPentagon load={load} size={13} />}
                  </div>
                  <div className="px-ag-mc-items">
                    {shown.map((x, i) => (x === null ? <div key={`gap-${i}`} className="px-run" /> : 'block' in x ? bar(x, date, wk) : item(x, date)))}
                    {hidden > 0 && (
                      <button
                        type="button"
                        className="px-ag-mc-more"
                        data-testid={`month-more-${date}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          const cell = e.currentTarget.closest<HTMLElement>('.px-ag-mc');
                          const box = cell?.getBoundingClientRect();
                          if (!box) return;
                          setMore((m) => (m?.date === date ? null : { date, left: box.left, top: box.top, width: box.width }));
                        }}
                        onDoubleClick={(e) => e.stopPropagation()}
                      >
                        {hidden} more
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {more && opened && (
        <div
          className="px-ag-mo-more"
          data-testid="month-more-list"
          role="dialog"
          aria-label={`Everything on ${more.date}`}
          style={{ left: more.left - 6, top: more.top - 6, width: Math.max(220, more.width + 12) }}
        >
          <div className="px-ag-mo-more-h">
            {Number(more.date.slice(8))} {MONTHS_SHORT[Number(more.date.slice(5, 7)) - 1]}
            <button type="button" className="px-ag-ib" aria-label="Close" onClick={() => setMore(null)}>
              <Ic name="x" />
            </button>
          </div>
          {opened.allDay.map((s) => s && item(s.block, more.date, s))}
          {opened.timed.map((b) => item(b, more.date))}
        </div>
      )}
    </div>
  );
});
