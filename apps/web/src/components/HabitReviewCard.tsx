/**
 * Habits › Tracking: review habit completion over this week, the past few
 * weeks or months, in a calendar heatmap (weeks as columns, Mon–Sun as rows).
 *
 * A cell's shade is the day's progress, one gold hue light → dark (the streak flame's amber): a habit
 * that was done fills it, part of a daily target / daily quota shades it
 * partly. "All habits" averages the habits that existed that day. Stats above
 * it (completion rate per streak period, average clocked time per day,
 * streaks, done / perfect days) follow the picked range and habit; the table
 * below lists every habit's numbers, so nothing is told by colour alone.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { addDays, weekStart, type HabitHistory, type Instant, type IsoDate } from '@prisms/core';
import { Ic, useFactContext, useHabitHistory, type HabitView } from '@prisms/ui';

import { formatMinutes } from '../format';

type RangeKey = 'week' | '4w' | '3m' | '6m' | 'year';
const RANGES: { key: RangeKey; label: string; weeks: number; cell: number }[] = [
  { key: 'week', label: 'This week', weeks: 1, cell: 30 },
  { key: '4w', label: '4 weeks', weeks: 4, cell: 26 },
  { key: '3m', label: '3 months', weeks: 13, cell: 15 },
  { key: '6m', label: '6 months', weeks: 26, cell: 13 },
  { key: 'year', label: 'Year', weeks: 53, cell: 11 },
];
const ALL = 'all';
/** Width of the Mon/Wed/Fri label column. */
const DAY_LABEL_W = 28;
const MAX_CELL = 24;
const MIN_CELL = 5;
/** Half the tip's widest text, kept off the viewport's edges. */
const TIP_HALF = 80;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const PERIOD_NOUN: Record<HabitView['habit']['streak_mode'], string> = {
  daily: 'day', perfect_planned: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year',
};

/** 0 = nothing, 1–4 = one gold hue light → dark (4 = done). */
function levelOf(progress: number | null): number {
  if (progress === null || progress <= 0) return 0;
  if (progress >= 1) return 4;
  if (progress > 2 / 3) return 3;
  if (progress > 1 / 3) return 2;
  return 1;
}

function percent(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

function dayLabel(date: IsoDate): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

interface Cell {
  date: IsoDate;
  /** null = no habit existed that day. */
  progress: number | null;
  minutes: number;
  done: number;
  active: number;
}

export function HabitReviewCard({ now, habitsHydrated }: { now: Instant; habitsHydrated: boolean }) {
  const fact = useFactContext();
  const [rangeKey, setRangeKey] = useState<RangeKey>('4w');
  const [picked, setPicked] = useState<string>(ALL);
  // viewport coordinates: the tip is portalled to <body> so no card clips it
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
  const calRef = useRef<HTMLDivElement>(null);
  const [calWidth, setCalWidth] = useState(0);
  useLayoutEffect(() => {
    const el = calRef.current;
    if (!el) return;
    // fires once on observe, then on every resize; contentRect excludes padding
    const ro = new ResizeObserver((entries) => setCalWidth(Math.floor(entries[0]?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const range = RANGES.find((r) => r.key === rangeKey)!;
  const today = fact.today(now);
  const lastWeek = weekStart(today);
  const from = addDays(lastWeek, -7 * (range.weeks - 1));
  const to = addDays(lastWeek, 6);
  const { histories, totalMinutesByDay } = useHabitHistory(now, from, to);

  const selected = picked === ALL ? null : histories.find((h) => h.view.habit.id === picked) ?? null;
  const shown: { view: HabitView; history: HabitHistory }[] = selected ? [selected] : histories;

  const cells = useMemo(() => {
    const byDate = new Map<IsoDate, Cell>();
    for (let d = from; d <= today; d = addDays(d, 1)) byDate.set(d, { date: d, progress: null, minutes: 0, done: 0, active: 0 });
    for (const { history } of shown) {
      for (const day of history.days) {
        const cell = byDate.get(day.date);
        if (!cell || !day.active) continue;
        cell.active += 1;
        cell.done += day.done ? 1 : 0;
        cell.progress = (cell.progress ?? 0) + day.progress;
      }
    }
    for (const cell of byDate.values()) {
      if (cell.active > 0) cell.progress = (cell.progress ?? 0) / cell.active;
      // one habit: its own minutes; all: the union (a task two habits count, once)
      cell.minutes = selected ? (selected.history.days.find((d) => d.date === cell.date)?.minutes ?? 0) : (totalMinutesByDay.get(cell.date) ?? 0);
    }
    return byDate;
  }, [shown, selected, totalMinutesByDay, from, today]);

  // stats for the picked habit (or all of them)
  const stats = useMemo(() => {
    let periods = 0;
    let satisfied = 0;
    let current = 0;
    let longest = 0;
    for (const { view, history } of shown) {
      periods += history.stats.periods;
      satisfied += history.stats.satisfiedPeriods;
      current = Math.max(current, view.streak.current);
      longest = Math.max(longest, view.streak.longest);
    }
    const elapsed = [...cells.values()].filter((c) => c.active > 0);
    const minutes = elapsed.reduce((s, c) => s + c.minutes, 0);
    return {
      rate: periods > 0 ? satisfied / periods : null,
      periods,
      satisfied,
      avg: elapsed.length > 0 ? minutes / elapsed.length : 0,
      current,
      longest,
      doneDays: elapsed.filter((c) => c.active > 0 && c.done === c.active).length,
    };
  }, [shown, cells]);

  const weeks = Array.from({ length: range.weeks }, (_, i) => addDays(from, i * 7));
  // cells fill the card's width — never huge, and shrinking when the card is
  // narrow so the map always fits (no scrollbar, nothing to pan)
  const gap = range.weeks <= 4 ? 4 : range.weeks <= 26 ? 3 : 2;
  const fit = calWidth > 0 ? Math.floor((calWidth - DAY_LABEL_W - 6 - gap * (range.weeks - 1)) / range.weeks) : range.cell;
  const size = Math.max(MIN_CELL, Math.min(MAX_CELL, fit));

  return (
    <div className="px-card px-dash-wide" data-testid="habit-review">
      <div className="px-card-title px-hr-title">
        <span>Habits</span>
        <span className="px-hr-ranges" role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              className="px-hr-range"
              aria-pressed={r.key === rangeKey}
              data-testid={`habit-range-${r.key}`}
              onClick={() => setRangeKey(r.key)}
            >
              {r.label}
            </button>
          ))}
        </span>
      </div>

      <div className="px-dash-pad" ref={calRef}>
        {histories.length === 0 ? (
          <div className="px-muted">{habitsHydrated ? 'No habits yet.' : 'Loading…'}</div>
        ) : (
          <>
            <div className="px-hr-chips" role="group" aria-label="Habit">
              <button type="button" className="px-hr-chip" aria-pressed={picked === ALL} data-testid="habit-pick-all" onClick={() => setPicked(ALL)}>
                All habits
              </button>
              {histories.map(({ view }) => (
                <button
                  key={view.habit.id}
                  type="button"
                  className="px-hr-chip"
                  aria-pressed={picked === view.habit.id}
                  data-testid={`habit-pick-${view.habit.id}`}
                  onClick={() => setPicked(view.habit.id)}
                >
                  {view.habit.title}
                </button>
              ))}
            </div>

            <div className="px-hr-stats" data-testid="habit-review-stats">
              <div className="px-hr-stat">
                <span className="px-hr-k">Completion</span>
                <span className="px-hr-v" data-testid="habit-review-rate">{percent(stats.rate)}</span>
                <span className="px-hr-sub">{stats.satisfied} of {stats.periods} periods</span>
              </div>
              <div className="px-hr-stat">
                <span className="px-hr-k">Avg time / day</span>
                <span className="px-hr-v" data-testid="habit-review-avg">{formatMinutes(stats.avg)}</span>
                <span className="px-hr-sub">clocked toward {selected ? 'this habit' : 'habits'}</span>
              </div>
              <div className="px-hr-stat">
                <span className="px-hr-k">Current streak</span>
                <span className="px-hr-v" data-testid="habit-review-streak"><Ic name="flame" />{stats.current}</span>
                <span className="px-hr-sub">best {stats.longest}</span>
              </div>
              <div className="px-hr-stat">
                <span className="px-hr-k">{selected ? 'Done days' : 'Perfect days'}</span>
                <span className="px-hr-v" data-testid="habit-review-done">{stats.doneDays}</span>
                <span className="px-hr-sub">{selected ? 'in this range' : 'every habit done'}</span>
              </div>
            </div>

            <div className="px-hr-body">
            <div className="px-hr-cal" onMouseLeave={() => setHover(null)}>
              <div className="px-hr-days" style={{ gap, paddingTop: 16 }} aria-hidden>
                {WEEKDAYS.map((w, i) => (
                  <span key={w} style={{ height: size, lineHeight: `${size}px` }}>{size >= 20 || i % 2 === 0 ? w : ''}</span>
                ))}
              </div>
              <div className="px-hr-grid-wrap">
                <div className="px-hr-months" style={{ gap }} aria-hidden>
                  {weeks.map((w, i) => {
                    const month = w.slice(5, 7);
                    const prev = i > 0 ? weeks[i - 1]!.slice(5, 7) : null;
                    const label = month !== prev ? new Date(`${w}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' }) : '';
                    return <span key={w} style={{ width: size }}>{label}</span>;
                  })}
                </div>
                <div className="px-hr-grid" style={{ gap }} role="grid" aria-label="Habit completion by day" data-testid="habit-heatmap">
                  {weeks.map((w) => (
                    <div className="px-hr-col" key={w} style={{ gap }} role="row">
                      {WEEKDAYS.map((_, i) => {
                        const date = addDays(w, i);
                        const cell = cells.get(date);
                        if (!cell) return <span key={date} className="px-hr-cell px-hr-cell--future" style={{ width: size, height: size }} role="gridcell" />;
                        const level = levelOf(cell.progress);
                        return (
                          <span
                            key={date}
                            role="gridcell"
                            className={`px-hr-cell${cell.active === 0 ? ' px-hr-cell--none' : ''}${date === today ? ' px-hr-cell--today' : ''}`}
                            data-level={level}
                            data-date={date}
                            data-testid={`habit-cell-${date}`}
                            aria-label={`${dayLabel(date)}: ${cell.active === 0 ? 'no habits yet' : `${cell.done} of ${cell.active} done, ${formatMinutes(cell.minutes)}`}`}
                            style={{ width: size, height: size }}
                            onMouseEnter={(e) => {
                              const box = e.currentTarget.getBoundingClientRect();
                              const below = box.top < 72; // no room above: open under the cell
                              const x = Math.min(window.innerWidth - TIP_HALF, Math.max(TIP_HALF, box.left + box.width / 2));
                              setHover({ cell, x, y: below ? box.bottom : box.top, below });
                            }}
                          />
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
              {hover && createPortal(
                <div className={`px-hr-tip${hover.below ? ' px-hr-tip--below' : ''}`} role="tooltip" style={{ left: hover.x, top: hover.y }} data-testid="habit-tip">
                  <b>{dayLabel(hover.cell.date)}</b>
                  {hover.cell.active === 0 ? (
                    <span>No habits yet</span>
                  ) : (
                    <>
                      <span>{hover.cell.done} of {hover.cell.active} done</span>
                      <span>{formatMinutes(hover.cell.minutes)} clocked</span>
                    </>
                  )}
                </div>,
                document.body,
              )}
            </div>

            <table className="px-hr-table" data-testid="habit-review-table">
              <thead>
                <tr><th>Habit</th><th>Completion</th><th>Avg / day</th><th>Streak</th><th>Best</th><th>Done days</th></tr>
              </thead>
              <tbody>
                {histories.map(({ view, history }) => {
                  const tc = view.tagConfirmation;
                  const tcTotal = tc.yes + tc.no + tc.pending;
                  return (
                    <tr key={view.habit.id} data-testid={`habit-review-row-${view.habit.id}`} data-state={picked === view.habit.id ? 'on' : undefined}>
                      <td>
                        {view.habit.title}
                        <span className="px-hr-per">
                          {view.quota ? ` · ${formatMinutes(view.quota.quotaMinutes).replace(/ 0m$/, '')} / ${PERIOD_NOUN[view.habit.streak_mode]}` : ` · ${view.habit.streak_mode}`}
                        </span>
                        {tcTotal > 0 && (
                          <span className="px-hr-per" data-testid={`tagconf-${view.habit.id}`}>
                            {' · '}✓ {tc.yes}/{tcTotal}{tc.pending > 0 ? ` (${tc.pending} pending)` : ''}
                          </span>
                        )}
                      </td>
                      <td>{percent(history.stats.rate)}</td>
                      <td>{formatMinutes(history.stats.avgMinutesPerDay)}</td>
                      <td><span className="px-streak" style={{ marginLeft: 0 }}><Ic name="flame" />{view.streak.current}</span></td>
                      <td>{view.streak.longest}</td>
                      <td>{history.stats.doneDays}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
