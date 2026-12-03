/**
 * The app's today (YYYY-MM-DD, honouring the day-reset hour), kept current while a
 * screen stays open, so a due date turns past when the day resets.
 */
import { useEffect, useState } from 'react';

import { asEpochMillis, type Instant } from '@prisms/core';
import { useFactContext } from '@prisms/ui';

export function useTodayDate(): string {
  const facts = useFactContext();
  const [now, setNow] = useState<Instant>(() => asEpochMillis(Date.now()));
  useEffect(() => {
    const t = setInterval(() => setNow(asEpochMillis(Date.now())), 60_000);
    return () => clearInterval(t);
  }, []);
  return facts.today(now);
}
