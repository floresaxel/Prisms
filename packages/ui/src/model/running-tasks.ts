/**
 * Which tasks have a timer running. Read ONCE per screen; rows are handed a
 * boolean, so a long list does not each open a timer subscription. Only WHICH
 * tasks are running matters here (not elapsed time), so the clock is read once.
 */
import { useMemo, useState } from 'react';

import { asEpochMillis } from '@prisms/core';

import { useRunningTimers } from '../index';

export function useRunningTaskIds(): ReadonlySet<string> {
  const [at] = useState(() => asEpochMillis(Date.now()));
  const { timers } = useRunningTimers(at);
  return useMemo(() => new Set(timers.map((t) => t.entry.task_id)), [timers]);
}
