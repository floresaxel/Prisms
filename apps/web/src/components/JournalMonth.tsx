/**
 * The Journal's month calendar: a way to jump to any day, and a look at the month.
 * A day with a note is bold, the bar under it is as long as the time clocked that
 * day, today is blue and the open day is filled. While a filter is on, the days it
 * leaves out fade. Weeks start on the day the week-number setting says and carry
 * their number. A week's number, the month's name and the quarter beside it open the
 * notes of those, and are filled like a day while theirs is the open one.
 */
import { memo } from 'react';

import { addDays, notePeriodStart, quarterOf, type IsoDate } from '@prisms/core';
import { Ic } from '@prisms/ui';
import { weekFirstDay } from '@prisms/ui/model/journal-periods';

import { weekNumberOf, type WeekFormat } from '../week-format';
import { longDate, monthLabel } from '../journal-dates';
import type { NoteScale } from './DayJournal';

/** A day clocked this long (minutes) fills its bar. */
const FULL_DAY_MIN = 300;
const BAR_MAX = 18;
const ISO_DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const US_DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** The rows of a month: whole weeks, from the one its 1st is in to the one its last day is in. */
export function monthWeeks(month: string, weekFormat: WeekFormat): IsoDate[][] {
  const first = `${month}-01`;
  const dow = new Date(`${first}T00:00:00Z`).getUTCDay(); // Sun 0
  const lead = weekFormat === 'us' ? dow : (dow + 6) % 7;
  const weeks: IsoDate[][] = [];
  for (let d = addDays(first, -lead); weeks.length === 0 || d.slice(0, 7) === month; d = addDays(d, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(d, i)));
  }
  return weeks;
}

export const JournalMonth = memo(function JournalMonth({
  month,
  scale,
  selected,
  today,
  weekFormat,
  written,
  minutesOf,
  fits,
  weekNotes,
  onMonth,
  onPick,
}: {
  /** 'YYYY-MM' */
  month: string;
  /** What the open note is about: `selected`, or the week, month or quarter it is in. */
  scale: NoteScale;
  selected: IsoDate;
  today: IsoDate;
  weekFormat: WeekFormat;
  written: ReadonlySet<string>;
  minutesOf: (date: IsoDate) => number;
  /** The days the filter keeps, or null when nothing is filtered. */
  fits: ReadonlySet<string> | null;
  onMonth: (step: 1 | -1) => void;
  /** The weeks with a note, by their start (`notePeriodStart`). */
  weekNotes: ReadonlySet<string>;
  onPick: (scale: NoteScale, date: IsoDate) => void;
}) {
  const firstDay = weekFirstDay(weekFormat);
  const openWeek = scale === 'week' ? notePeriodStart('week', selected, firstDay) : null;
  const first = `${month}-01`;
  const monthOpen = scale === 'month' && selected.slice(0, 7) === month;
  const quarterOpen = scale === 'quarter' && notePeriodStart('quarter', selected) === notePeriodStart('quarter', first);
  return (
    <div className="px-jn-cal" data-testid="journal-cal">
      <div className="px-jn-cal-h">
        <button type="button" className="px-jn-cal-t" data-testid="journal-cal-month" aria-current={monthOpen || undefined} title="Open this month's note" onClick={() => onPick('month', first)}>
          {monthLabel(month)}
        </button>
        <button type="button" className="px-jn-cal-t px-jn-cal-t--q" data-testid="journal-cal-quarter" aria-current={quarterOpen || undefined} title="Open this quarter's note" onClick={() => onPick('quarter', first)}>
          Q{quarterOf(first)}
        </button>
        <span className="px-jn-gap" />
        <button type="button" className="px-jn-ib" data-testid="journal-cal-prev" aria-label="Earlier month" title="Earlier month" onClick={() => onMonth(-1)}>
          <Ic name="chevl" />
        </button>
        <button type="button" className="px-jn-ib" data-testid="journal-cal-next" aria-label="Later month" title="Later month" onClick={() => onMonth(1)}>
          <Ic name="chevr" />
        </button>
      </div>
      <div className="px-jn-cal-g">
        <i />
        {(weekFormat === 'us' ? US_DAYS : ISO_DAYS).map((d, i) => (
          <i key={i} aria-hidden="true">{d}</i>
        ))}
        {monthWeeks(month, weekFormat).map((week) => {
          const start = notePeriodStart('week', week[0]!, firstDay);
          const number = weekNumberOf(week[0]!, weekFormat).week;
          const noted = weekNotes.has(start);
          return [
            <button
              key={`w${start}`}
              type="button"
              className={`px-jn-cal-wn${noted ? ' px-jn-cal-wn--has' : ''}`}
              data-testid={`journal-cal-week-${start}`}
              aria-label={`Week ${number}${noted ? ', has a note' : ''}`}
              aria-current={start === openWeek || undefined}
              title={`Open the note of week ${number}`}
              onClick={() => onPick('week', start)}
            >
              {number}
            </button>,
            ...week.map((d) => {
              const has = written.has(d);
              const minutes = minutesOf(d);
              const cls = [
                'px-jn-cal-d',
                d.slice(0, 7) !== month && 'px-jn-cal-d--out',
                has && 'px-jn-cal-d--has',
                d === today && 'px-jn-cal-d--today',
                scale === 'day' && d === selected && 'px-jn-cal-d--on',
                start === openWeek && 'px-jn-cal-d--in',
                fits !== null && !fits.has(d) && 'px-jn-cal-d--dim',
              ];
              return (
                <button
                  key={d}
                  type="button"
                  className={cls.filter(Boolean).join(' ')}
                  data-testid={`journal-cal-${d}`}
                  aria-label={`${longDate(d)}${has ? ', has a note' : ''}`}
                  aria-current={scale === 'day' && d === selected ? 'date' : undefined}
                  onClick={() => onPick('day', d)}
                >
                  {Number(d.slice(8))}
                  {minutes > 0 && <u style={{ width: Math.max(2, Math.min(1, minutes / FULL_DAY_MIN) * BAR_MAX) }} />}
                </button>
              );
            }),
          ];
        })}
      </div>
    </div>
  );
});
