/**
 * The projects portfolio a project's details card reads — built the way the
 * Projects screen builds its own, over whichever tree the caller passes in (the
 * live tree, or the full one for an archived project).
 */
import { useEffect, useMemo, useState } from 'react';

import { asEpochMillis, type TreeIndex } from '@prisms/core';
import { useDependencyEdges, useFactContext, useFullNodeTree, useProjectLoggedMinutes, useProjectPriorities } from '../index';

import { useRunningTaskIds } from './running-tasks';
import { buildProjectsPortfolio, type ProjectsPortfolio } from './projects-model';
import { useTodayDate } from './use-today-date';

/** What a portfolio nobody is looking at reads as: no projects. */
const EMPTY_PORTFOLIO: ProjectsPortfolio = Object.freeze({
  projects: [],
  byId: new Map(),
  visions: [],
  roadmaps: [],
  links: [],
  allTags: [],
  totals: { total: 0, active: 0, blocked: 0, ready: 0, empty: 0, done: 0, aside: 0, loggedMinutes: 0, openMinutes: 0, pct: 0 },
});

/**
 * `enabled` false: nothing is worked out and the minute does not tick, for a card that is
 * mounted but shut.
 */
export function useProjectsPortfolio(tree: TreeIndex, enabled = true): ProjectsPortfolio {
  const edges = useDependencyEdges();
  const factContext = useFactContext();
  const loggedMinutes = useProjectLoggedMinutes();
  const runningTaskIds = useRunningTaskIds();
  const priorities = useProjectPriorities();
  const full = useFullNodeTree(); // a project set aside keeps its tasks there
  const todayDate = useTodayDate();

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    const t = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, [enabled]);
  // read again each minute, and when the card opens
  const now = useMemo(() => asEpochMillis(Date.now()), [enabled, tick]);

  return useMemo(
    () =>
      enabled
        ? buildProjectsPortfolio({
            tree,
            full,
            edges,
            loggedMinutes,
            runningTaskIds,
            priorities,
            todayDate,
            factContext,
            now,
          })
        : EMPTY_PORTFOLIO,
    [enabled, tree, full, edges, loggedMinutes, runningTaskIds, priorities, todayDate, factContext, now],
  );
}
