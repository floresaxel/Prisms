/** The user's day, kept current while a screen stays open. */
import { useEffect, useRef, useState } from 'react';

import { asEpochMillis, type FactContext, type IsoDate } from '@prisms/core';

/** How often the day is read again: it can turn over while the app is open. */
const DAY_TICK_MS = 60_000;

/**
 * The day `facts` says it is (the account's timezone and day-reset hour). The clock is
 * read once a minute, and the caller is rendered only when the day turns over: the same
 * date again is no news.
 */
export function useDayOf(facts: Pick<FactContext, 'today'>): IsoDate {
  const latest = useRef(facts);
  latest.current = facts;
  /** When the clock was last read. Not state, or every minute would be a render. */
  const [at] = useState(() => ({ now: asEpochMillis(Date.now()) }));
  const [, turn] = useState(0);
  useEffect(() => {
    const t = setInterval(() => {
      const before = latest.current.today(at.now);
      at.now = asEpochMillis(Date.now());
      if (latest.current.today(at.now) !== before) turn((n) => n + 1);
    }, DAY_TICK_MS);
    return () => clearInterval(t);
  }, [at]);
  return facts.today(at.now);
}