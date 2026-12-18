/**
 * When a habit was checked off, in words for a hover tip: "Checked off at 9:14",
 * or "Checked off Mon, 15 Dec at 21:40" when it was checked off on another day
 * than the one it counts for (a past day fixed later). In the user's timezone,
 * day-reset hour and 12h / 24h preference.
 */
import { useCallback } from 'react';

import { bucketDate, type IsoDate } from '@prisms/core';
import { useFactContext } from '@prisms/ui';

import { formatTimeInZone, useTimeFormatPref } from '../time-format';

/** "Sat, 13 Dec". */
export function dayLabel(date: IsoDate): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** `checkedAt` → its line; `day` is the day it counts for (`null`: always name the day). */
export type CheckedLine = (checkedAt: string, day: IsoDate | null) => string;

export function useCheckedLine(): CheckedLine {
  const { timezone, dayResetHour } = useFactContext();
  const format = useTimeFormatPref();
  return useCallback(
    (checkedAt, day) => {
      const time = formatTimeInZone(timezone, format, new Date(checkedAt));
      const on = bucketDate(checkedAt, dayResetHour, timezone);
      return on === day ? `Checked off at ${time}` : `Checked off ${dayLabel(on)} at ${time}`;
    },
    [timezone, dayResetHour, format],
  );
}
