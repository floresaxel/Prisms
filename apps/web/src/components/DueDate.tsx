/**
 * A task's due date as a list shows it: a small calendar icon, then the date in the
 * format chosen in Settings (`20/Nov` by default). With `todayDate` given, a date
 * already past is written in a soft red, and a chip dated today reads "Today"
 * instead and takes the blue "today" colour.
 */
import { Ic } from '@prisms/ui';

import { formatDueDate, useDueDateFormatPref } from '../due-date-format';

/** Past due: dated before the app's today (both YYYY-MM-DD). With no today, nothing is. */
export const isPastDue = (date: string, todayDate: string | undefined): boolean => todayDate !== undefined && date < todayDate;

export function DueDate({ date, todayDate, chip }: { date: string; todayDate?: string; chip?: boolean }) {
  const format = useDueDateFormatPref();
  const today = chip === true && date === todayDate;
  const past = isPastDue(date, todayDate);
  return (
    <span
      className={`${chip ? 'px-due' : 'px-t-due'}${today ? ' px-due--today' : ''}${past ? ' px-due--past' : ''}`}
      title={`Due ${formatDueDate(date, 'iso')}`}
      data-testid="due-date"
      data-date={date}
    >
      <Ic name="cal" />
      {today ? 'Today' : formatDueDate(date, format)}
    </span>
  );
}
