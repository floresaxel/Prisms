/**
 * The app's today (YYYY-MM-DD, honouring the day-reset hour), kept current while a
 * screen stays open, so a due date turns past when the day resets.
 */
import { useFactContext } from '../index';
import { useDayOf } from '../use-day';

export function useTodayDate(): string {
  return useDayOf(useFactContext());
}