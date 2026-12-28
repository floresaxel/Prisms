/** The month a date is picked from: the project card's calendars, and a task's day on Tasks. */
import { Ic } from '@prisms/ui';

import { dayText, monthCells, monthTitle } from './project-detail-dates';

/** A month of days, Monday first. The project's run is tinted behind its days; today has a small pentagon under it. */
export function MonthGrid({
  ym,
  value,
  start,
  due,
  todayDate,
  hideOther,
  prev = true,
  next = true,
  min,
  max,
  onMonth,
  onPick,
  onAim,
}: {
  ym: string;
  value: string | null;
  start: string | null;
  due: string | null;
  todayDate: string;
  /** Leave the days of the months either side blank (two months side by side). */
  hideOther?: boolean;
  prev?: boolean;
  next?: boolean;
  /** The first and last day that can be picked. */
  min?: string;
  max?: string;
  onMonth: (step: number) => void;
  onPick: (iso: string) => void;
  /** The day under the pointer or the focus, or null once it has left the days. */
  onAim?: (iso: string | null) => void;
}) {
  return (
    <div className="px-pjf-cal">
      <div className="px-pjf-cal-h">
        <button
          type="button"
          className="px-pjf-ib"
          aria-label="Previous month"
          style={prev ? undefined : { visibility: 'hidden' }}
          tabIndex={prev ? undefined : -1}
          onClick={() => onMonth(-1)}
        >
          <Ic name="chevl" />
        </button>
        <b>{monthTitle(ym)}</b>
        <button
          type="button"
          className="px-pjf-ib"
          aria-label="Next month"
          style={next ? undefined : { visibility: 'hidden' }}
          tabIndex={next ? undefined : -1}
          onClick={() => onMonth(1)}
        >
          <Ic name="chevr" />
        </button>
      </div>
      <div className="px-pjf-cal-g" onPointerLeave={onAim && (() => onAim(null))} onBlur={onAim && (() => onAim(null))}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <i key={i}>{d}</i>
        ))}
        {monthCells(ym).map(({ iso, inMonth }) => {
          const inRun = start !== null && due !== null && iso >= start && iso <= due;
          const cls = [
            'px-pjf-day',
            !inMonth && (hideOther ? 'px-pjf-day--gone' : 'px-pjf-day--off'),
            inRun && 'px-pjf-day--run',
            iso === start && 'px-pjf-day--a',
            iso === due && 'px-pjf-day--b',
            iso === value && 'px-pjf-day--on',
            iso === todayDate && 'px-pjf-day--now',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={iso}
              type="button"
              className={cls}
              aria-label={dayText(iso, todayDate)}
              aria-pressed={iso === value}
              data-day={iso}
              disabled={(min !== undefined && iso < min) || (max !== undefined && iso > max)}
              onPointerEnter={onAim && (() => onAim(iso))}
              onFocus={onAim && (() => onAim(iso))}
              tabIndex={!inMonth && hideOther ? -1 : undefined}
              onClick={() => onPick(iso)}
            >
              {Number(iso.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
