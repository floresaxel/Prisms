/** How long a running timer has run, ticking. On its own, so only it re-renders each second. */
import { isoToEpochMillis } from '@prisms/core';
import type { RunningTimer } from '@prisms/ui';

import { formatElapsed } from '../format';
import { useSecondClock } from './useSecondClock';

export function RunningClock({ timer }: { timer: RunningTimer }) {
  const now = useSecondClock();
  return <>{formatElapsed(Math.max(0, now - isoToEpochMillis(timer.entry.started_at)))}</>;
}
