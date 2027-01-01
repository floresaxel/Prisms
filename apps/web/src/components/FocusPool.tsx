/**
 * The tasks pooled in a focus session, on its card: up to five, a line each, with a
 * field under them that searches everything still to do (SearchPick). The tasks not
 * on the calendar yet are offered first.
 *
 * On a placed session (FocusBlockPool) each line also wears the task's check, and its
 * name opens the task's details: the session is worked through from its card.
 */
import { useMemo, useState } from 'react';

import { ancestorsOf, type Instant, type Node } from '@prisms/core';
import { Ic, useBlockedTasks, useNodeTree, usePromoteTargets, useRunningTimers, type AgendaBlock, type AgendaTask, type FocusTask, type PrismsCommands } from '@prisms/ui';

import { fmtDuration } from '../agenda-days';
import { playCompleteSound, playReopenSound, primeCompleteSound } from '../complete-sound';
import { focusMinutes, focusOptions, MAX_FOCUS_TASKS, withFocusTask, withoutFocusTask } from '../focus-session';
import { useProjectPickGroups } from '../project-pick-groups';
import { CHECK_EMPTY_MS, CHECK_FULL_MS } from '../row-exit';
import { tr } from '../terms';
import { CheckFace } from './CheckFace';
import { CompleteInboxDialog } from './CompleteInbox';
import { ProjectDot } from './ProjectDot';
import { SearchPick } from './SearchPick';
import { useNewProject } from './useNewProject';

export function FocusPool({
  tasks,
  all,
  minutes,
  autoFocus,
  blocked,
  onChange,
  onOpen,
  onToggle,
}: {
  tasks: readonly FocusTask[];
  /** Every task still to do. */
  all: readonly AgendaTask[];
  /** How long the session is; null for an all-day one. */
  minutes: number | null;
  /** The search opens with the card. */
  autoFocus?: boolean;
  /** Tasks that wait on something unfinished: their checks wait too. */
  blocked?: ReadonlySet<string>;
  /** The whole pool, as it should be now. */
  onChange: (ids: string[]) => void;
  onOpen?: (id: string) => void;
  onToggle?: (task: FocusTask) => void;
}) {
  const tree = useNodeTree();
  const ids = useMemo(() => tasks.map((t) => t.id), [tasks]);
  const options = useMemo(
    () =>
      focusOptions(all, ids).map((t) => ({
        id: t.task.id,
        label: t.task.title,
        lead: <ProjectDot tree={tree} projectId={ancestorsOf(tree, t.task.id).find((a) => a.node_type === 'project')?.id ?? null} testId={null} />,
      })),
    [all, ids, tree],
  );
  const need = focusMinutes(all, ids);
  const over = minutes === null ? 0 : need.minutes - minutes;

  return (
    <div className="px-tb-field px-fp" data-testid="focus-pool">
      <span className="px-tb-lbl">
        {tr('Tasks')}{' '}
        <span className="px-tb-color-name" data-testid="focus-count">
          · {tasks.length} of {MAX_FOCUS_TASKS}
        </span>
      </span>
      {tasks.length > 0 && (
        <ul className="px-fp-list">
          {tasks.map((t) => {
            const waits = !t.done && blocked?.has(t.id) === true;
            return (
              <li key={t.id} className={`px-fp-row${t.done ? ' px-fp-row--done' : ''}`} data-testid={`focus-task-${t.id}`}>
                {onToggle ? (
                  <button
                    type="button"
                    className={`px-ckb${t.done ? ' px-ckb--done' : ''}`}
                    data-testid={`focus-check-${t.id}`}
                    aria-pressed={t.done}
                    aria-label={`${t.done ? 'Reopen' : 'Mark done'}: ${t.title}`}
                    title={waits ? 'Blocked — finish what it waits on first' : t.done ? 'Reopen' : 'Mark done'}
                    disabled={waits}
                    onClick={() => onToggle(t)}
                  >
                    <CheckFace />
                  </button>
                ) : (
                  <ProjectDot tree={tree} projectId={ancestorsOf(tree, t.id).find((a) => a.node_type === 'project')?.id ?? null} testId={null} />
                )}
                {onOpen ? (
                  <button type="button" className="px-fp-name" title={t.title} data-testid={`focus-open-${t.id}`} onClick={() => onOpen(t.id)}>
                    {t.title}
                  </button>
                ) : (
                  <span className="px-fp-name" title={t.title}>{t.title}</span>
                )}
                <button
                  type="button"
                  className="px-fp-x"
                  data-testid={`focus-remove-${t.id}`}
                  aria-label={`Take out: ${t.title}`}
                  title="Take out of this session"
                  // the search keeps the focus it has, so its list stays as it is
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onChange(withoutFocusTask(ids, t.id))}
                >
                  <Ic name="x" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {need.minutes > 0 && (
        <div className="px-tb-hint" data-testid="focus-sum">
          {fmtDuration(need.minutes)} {tr('of tasks')}
          {need.unknown > 0 && ` + ${need.unknown} with no estimate`}
          {over > 0 && <span className="px-ag-over"> · {fmtDuration(over)} over</span>}
        </div>
      )}
      {tasks.length >= MAX_FOCUS_TASKS ? (
        <div className="px-tb-hint" data-testid="focus-full">{tr('That is as many tasks as one session holds.')}</div>
      ) : (
        <SearchPick
          options={options}
          placeholder={tr('Add a task')}
          label={tr('Add a task to this session')}
          testId="focus-add"
          nothing={tr('No other task is open')}
          autoFocus={autoFocus}
          onPick={(id) => onChange(withFocusTask(ids, id))}
        />
      )}
    </div>
  );
}

/** The pool of a session on the calendar: every change is saved as it is made. */
export function FocusBlockPool({
  block,
  tasks,
  all,
  now,
  isToday,
  commands,
  onOpen,
}: {
  block: AgendaBlock;
  tasks: readonly FocusTask[];
  all: readonly AgendaTask[];
  now: Instant;
  /** Finished on the session's own day, a task is logged to it, as My Day does. */
  isToday: boolean;
  commands: PrismsCommands;
  onOpen: (id: string) => void;
}) {
  const tree = useNodeTree();
  const waiting = useBlockedTasks(now);
  const { timers } = useRunningTimers(now);
  const blocked = useMemo(() => new Set(waiting.map((t) => t.task.id)), [waiting]);
  /** A capture whose check was clicked, in its dialog (null: closed again; undefined: never asked for). */
  const [completing, setCompleting] = useState<Node | null | undefined>(undefined);

  const report = (label: string) => (err: unknown) => {
    console.error(`focus block ${label} failed`, err);
  };

  const toggle = (t: FocusTask) => {
    if (t.done) {
      playReopenSound(CHECK_EMPTY_MS);
      void commands.uncheck(t.id).catch(report('uncheck'));
      return;
    }
    const node = tree.byId.get(t.id);
    if (node?.node_type === 'activity') {
      setCompleting(node);
      return;
    }
    primeCompleteSound();
    playCompleteSound(CHECK_FULL_MS);
    const live = timers.find((x) => x.entry.task_id === t.id);
    void commands
      .checkOff(t.id, isToday ? { completedInBlockId: block.id } : undefined)
      .then(() => {
        if (live) return commands.review({ entryId: live.entry.id, focusFactor: 1, completedSession: true });
        return undefined;
      })
      .catch(report('checkOff'));
  };

  return (
    <>
      <FocusPool
        tasks={tasks}
        all={all}
        minutes={block.allDay ? null : Math.round((block.endsAt - block.startsAt) / 60_000)}
        blocked={blocked}
        onChange={(focusTasks) => void commands.updateBlock({ id: block.id, focusTasks }).catch(report('update'))}
        onOpen={onOpen}
        onToggle={toggle}
      />
      {completing !== undefined && <CompleteCapture activity={completing} commands={commands} onClose={() => setCompleting(null)} />}
    </>
  );
}

/** A capture has no project yet: its check asks for one, or completes it as it is, as its row on Tasks does. */
function CompleteCapture({ activity, commands, onClose }: { activity: Node | null; commands: PrismsCommands; onClose: () => void }) {
  const groups = useProjectPickGroups(usePromoteTargets());
  const newProject = useNewProject(commands);
  return <CompleteInboxDialog activity={activity} groups={groups} newProject={newProject} commands={commands} onClose={onClose} />;
}
