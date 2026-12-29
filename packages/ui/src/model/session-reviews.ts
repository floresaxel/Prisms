/**
 * Sessions waiting for their review: clocked out with "Review later", so they
 * have no focus multiple yet (a break reviews the sessions it ends, as accurate,
 * so those never come here). The Review tab lists each as a
 * regular review item — set the multiple, then Clear — and the nav badge counts
 * them with the inbox.
 *
 * Derived from the time entries themselves (a session is pending until a
 * `timer.review` gives it a multiple), so it follows the user across devices with
 * nothing extra to sync. Looks back CLOCK_LOG_DAYS days (two weeks).
 */
import { useEffect, useMemo, useState } from 'react';

import { asEpochMillis } from '@prisms/core';
import { CLOCK_LOG_DAYS, useRecentSessions, type LoggedSession } from '../index';

export function usePendingSessionReviews(): LoggedSession[] {
  const [now, setNow] = useState(() => asEpochMillis(Date.now()));
  const sessions = useRecentSessions(now);
  const pending = useMemo(() => sessions.filter((s) => !s.reviewed), [sessions]);
  // The clock alone changes this list only when its oldest session leaves the two weeks. It
  // is mounted for the whole session, so a new time every minute would render the app every
  // minute for nothing: the minute only looks whether that has happened.
  const oldest = useMemo(() => pending.reduce((min, s) => Math.min(min, Date.parse(s.entry.ended_at ?? '')), Infinity), [pending]);
  useEffect(() => {
    if (!Number.isFinite(oldest)) return undefined;
    const t = setInterval(() => {
      if (Date.now() - CLOCK_LOG_DAYS * 86_400_000 > oldest) setNow(asEpochMillis(Date.now()));
    }, 60_000);
    return () => clearInterval(t);
  }, [oldest]);
  return pending;
}