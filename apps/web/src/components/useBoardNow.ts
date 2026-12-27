import { useEffect, useMemo, useState } from 'react';

import { asEpochMillis, type Instant } from '@prisms/core';
import { usePrismsData } from '@prisms/ui';

/** Ticks every minute, every 15 s while a timer runs (a card fills as it goes). */
export function useBoardNow(): Instant {
  const { mappedTimeEntries } = usePrismsData();
  const running = useMemo(() => mappedTimeEntries.some((e) => e.ended_at === null && e.deleted_at === null), [mappedTimeEntries]);
  const [now, setNow] = useState<Instant>(asEpochMillis(Date.now()));
  useEffect(() => {
    const tick = () => setNow(asEpochMillis(Date.now()));
    if (running) {
      tick();
      const t = setInterval(tick, 15_000);
      return () => clearInterval(t);
    }
    let interval: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => {
      tick();
      interval = setInterval(tick, 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      clearTimeout(first);
      if (interval !== undefined) clearInterval(interval);
    };
  }, [running]);
  return now;
}
