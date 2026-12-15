/**
 * The projects portfolio a project's details card reads — built the way the
 * Projects screen builds its own, over whichever tree the caller passes in (the
 * live tree, or the full one for an archived project).
 */
import { useEffect, useMemo, useState } from 'react';

import { asEpochMillis, type Instant, type TreeIndex } from '@prisms/core';
import { useDecisionBoards, useDependencyEdges, useFactContext, useProjectLoggedMinutes } from '@prisms/ui';

import { useRunningTaskIds } from './components/RunningDot';
import { buildProjectsPortfolio, type ProjectsPortfolio } from './projects-model';
import { useTodayDate } from './use-today-date';

export function useProjectsPortfolio(tree: TreeIndex): ProjectsPortfolio {
  const edges = useDependencyEdges();
  const factContext = useFactContext();
  const loggedMinutes = useProjectLoggedMinutes();
  const runningTaskIds = useRunningTaskIds();
  const boards = useDecisionBoards();
  const todayDate = useTodayDate();

  const [now, setNow] = useState<Instant>(() => asEpochMillis(Date.now()));
  useEffect(() => {
    const t = setInterval(() => setNow(asEpochMillis(Date.now())), 60_000);
    return () => clearInterval(t);
  }, []);

  // Priority scores from the first decision board, when there is one
  const priorityScores = useMemo(() => {
    const first = boards[0];
    if (!first) return undefined;
    return new Map(first.ranking.map((r) => [r.project.id, r.priority]));
  }, [boards]);

  return useMemo(
    () =>
      buildProjectsPortfolio({
        tree,
        edges,
        loggedMinutes,
        runningTaskIds,
        priorityScores,
        todayDate,
        factContext,
        now,
      }),
    [tree, edges, loggedMinutes, runningTaskIds, priorityScores, todayDate, factContext, now],
  );
}
