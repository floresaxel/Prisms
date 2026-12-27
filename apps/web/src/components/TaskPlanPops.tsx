/**
 * The two small menus a task is planned with on Tasks: the day it is due (today,
 * tomorrow, a month to pick from, no date) and how long it takes.
 */
import { useState, type RefObject } from 'react';

import { addDays, type IsoDate } from '@prisms/core';

import { shortMinutes, weekday } from '../tasks-page';
import { AnchorPop } from './AnchorPop';
import { MonthGrid } from './MonthGrid';
import { shiftMonth } from './project-detail-dates';

export function DayPop({ anchor, value, todayDate, onPick, onClose }: { anchor: RefObject<HTMLElement | null>; value: IsoDate | null; todayDate: IsoDate; onPick: (date: IsoDate | null) => void; onClose: () => void }) {
  const [ym, setYm] = useState((value ?? todayDate).slice(0, 7));
  const pick = (date: IsoDate | null) => {
    onClose();
    if (date !== value) onPick(date);
  };
  const choice = (label: string, date: IsoDate | null, hint?: string) => (
    <button type="button" className={`px-tl-mi${value === date ? ' px-tl-mi--on' : ''}`} onClick={() => pick(date)}>
      {label}
      {hint && <small>{hint}</small>}
    </button>
  );
  const tomorrow = addDays(todayDate, 1);
  return (
    <AnchorPop anchor={anchor} onClose={onClose} width={272} label="Pick a day" className="px-pjf-pop px-tl-pop" testId="task-day-pop" noFocus>
      {choice('Today', todayDate, weekday(todayDate))}
      {choice('Tomorrow', tomorrow, weekday(tomorrow))}
      <MonthGrid ym={ym} value={value} start={null} due={null} todayDate={todayDate} onMonth={(step) => setYm(shiftMonth(ym, step))} onPick={pick} />
      {choice('No date', null)}
    </AnchorPop>
  );
}

const DURATIONS = [5, 15, 30, 45, 60, 90, 120, 180, 240, 360, 480];

export function DurationPop({ anchor, value, onPick, onClose }: { anchor: RefObject<HTMLElement | null>; value: number | null; onPick: (minutes: number | null) => void; onClose: () => void }) {
  const pick = (minutes: number | null) => {
    onClose();
    if (minutes !== value) onPick(minutes);
  };
  return (
    <AnchorPop anchor={anchor} onClose={onClose} width={132} label="How long it takes" className="px-pjf-pop px-tl-pop" testId="task-duration-pop" noFocus>
      {DURATIONS.map((m) => (
        <button key={m} type="button" className={`px-tl-mi${value === m ? ' px-tl-mi--on' : ''}`} onClick={() => pick(m)}>
          {shortMinutes(m)}
        </button>
      ))}
      {value !== null && (
        <button type="button" className="px-tl-mi" onClick={() => pick(null)}>
          No duration
        </button>
      )}
    </AnchorPop>
  );
}
