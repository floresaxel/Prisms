/**
 * The archived tasks on Tasks › All at once (archive-lists.ts): a block for each project set
 * aside, each path a roadmap decision didn't take and each archived roadmap, with what brings
 * it back. Its tasks are only what they were until then: they can't be opened or checked off.
 *
 * Testids: archived-aside-<id>, archived-decision-tasks-<id>, archived-tasks-<id> (the lists),
 * archived-<task id>, archived-back-<id>, archived-reopen-<id>, archived-restore-<id>.
 */
import { useMemo } from 'react';

import { Ic, useFullNodeTree, type PrismsCommands } from '@prisms/ui';

import { archivedTaskGroups, asideGroups, decisionArchiveGroups, type ArchivedTask } from '../archive-lists';
import { formatShortDate } from '../projects-model';
import { archivedLabel, restoreLabel } from '../roadmap-term';
import type { ProjectFilter } from '../tasks-by-project';
import { passesFilter } from '../tasks-page';
import { tr } from '../terms';
import { useTodayDate } from '../use-today-date';

export interface ArchivedGroup {
  key: string;
  listTestId: string;
  title: string;
  /** Why it is here. */
  note: string;
  tasks: ArchivedTask[];
  back: { label: string; testId: string; run: () => void };
}

/** Everything set aside or archived, within the project filter. */
export function useArchivedGroups(commands: PrismsCommands, filter: ProjectFilter): ArchivedGroup[] {
  const full = useFullNodeTree();
  const today = useTodayDate();
  return useMemo(() => {
    const all: ArchivedGroup[] = [
      ...asideGroups(full).map((g) => ({
        key: `aside:${g.project.id}`,
        listTestId: `archived-aside-${g.project.id}`,
        title: g.project.title,
        note: `Set aside${g.until ? ` until ${formatShortDate(g.until)}` : ''}`,
        tasks: g.tasks.map((task) => ({ task, project: g.project })),
        back: { label: 'Bring back', testId: `archived-back-${g.project.id}`, run: () => void commands.bringProjectBack(g.project.id) },
      })),
      ...decisionArchiveGroups(full).map((g) => ({
        key: `decision:${g.roadmap.id}:${g.decisionId}`,
        listTestId: `archived-decision-tasks-${g.decisionId}`,
        title: g.path,
        note: `Not taken at “${g.question}”, ${g.roadmap.title}`,
        tasks: g.tasks,
        back: { label: 'Reopen decision', testId: `archived-reopen-${g.decisionId}`, run: () => void commands.reopenRoadmapDecision(g.roadmap.id, g.decisionId) },
      })),
      ...archivedTaskGroups(full).map((g) => {
        const when = archivedLabel(g.roadmap, today);
        return {
          key: `roadmap:${g.roadmap.id}`,
          listTestId: `archived-tasks-${g.roadmap.id}`,
          title: g.roadmap.title,
          note: g.vision ? `${g.vision.title}, ${when}` : `${when.charAt(0).toUpperCase()}${when.slice(1)}`,
          tasks: g.tasks,
          back: { label: restoreLabel(g.roadmap, today, tr('Restore roadmap')), testId: `archived-restore-${g.roadmap.id}`, run: () => void commands.restoreRoadmap(g.roadmap.id) },
        };
      }),
    ];
    if (filter.kind === 'all') return all;
    return all.map((g) => ({ ...g, tasks: g.tasks.filter((t) => t.project !== null && passesFilter(full, t.project.id, filter)) })).filter((g) => g.tasks.length > 0);
  }, [full, today, commands, filter]);
}

/** The rows a group takes on the sheet: its note is one. */
export const archivedRows = (g: ArchivedGroup): number => g.tasks.length + 1;

export function ArchivedBlock({ group, dim }: { group: ArchivedGroup; dim: boolean }) {
  return (
    <section className="px-ao-b" aria-label={group.title}>
      <header className="px-ao-h">
        <b>{group.title}</b>
        <button type="button" className="px-tl-b px-tl-b--go" data-testid={group.back.testId} onClick={group.back.run}>
          {group.back.label}
        </button>
      </header>
      <ul className="px-tl-rows" data-testid={group.listTestId}>
        <li className="px-trow px-tl-none px-ao-why" title={group.note}>{group.note}</li>
        {group.tasks.map(({ task, project }) => {
          const done = task.completed_at !== null;
          return (
            <li key={task.id} className={`px-trow px-tl-row px-trow--archived px-ao-w4${done ? ' px-tl-row--done' : ''}${dim ? ' px-ao-dim' : ''}`} data-testid={`archived-${task.id}`}>
              <div className="px-tl-line" title={project?.title}>
                <span className="px-deleted-ic"><Ic name={done ? 'check' : 'archive'} /></span>
                <span className="px-tl-tt px-t-title"><span className="px-tl-name">{task.title}</span></span>
                <span className="px-tl-end-w">{done ? 'Done' : ''}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
