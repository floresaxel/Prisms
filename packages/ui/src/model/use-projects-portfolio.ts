/**
 * The projects portfolio a project's details card reads — built the way the
 * Projects screen builds its own, over whichever tree the caller passes in (the
 * live tree, or the full one for an archived project).
 */
import { useEffect, useMemo, useState } from 'react';

import { asEpochMillis, type Instant, type TreeIndex } from '@prisms/core';
import { useDependencyEdges, useFactContext, useFullNodeTree, useProjectLoggedMinutes, useProjectPriorities } from '../index';

import { useRunningTaskIds } from './running-tasks';
import { buildProjectsPortfolio, type ProjectsPortfolio } from './projects-model';
import { useTodayDate } from './use-today-date';

export function useProjectsPortfolio(tree: TreeIndex): ProjectsPortfolio {
  const edges = useDependencyEdges();
  const factContext = useFactContext();
  const loggedMinutes = useProjectLoggedMinutes();
  const runningTaskIds = useRunningTaskIds();
  const priorities = useProjectPriorities();
  const full = useFullNodeTree(); // a project set aside keeps its tasks there
  const todayDate = useTodayDate();

  const [now, setNow] = useState<Instant>(() => asEpochMillis(Date.now()));
  useEffect(() => {
    const t = setInterval(() => setNow(asEpochMillis(Date.now())), 60_000);
    return () => clearInterval(t);
  }, []);

  return useMemo(
    () =>
      buildProjectsPortfolio({
        tree,
        full,
        edges,
        loggedMinutes,
        runningTaskIds,
        priorities,
        todayDate,
        factContext,
        now,
      }),
    [tree, full, edges, loggedMinutes, runningTaskIds, priorities, todayDate, factContext, now],
  );
}
