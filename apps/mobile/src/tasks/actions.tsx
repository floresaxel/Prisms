/**
 * What a task row does wherever it is shown: finish, open, start, and the menu a
 * long press opens. One place, so every list behaves the same.
 */
import { useMemo, useRef, type ReactElement } from 'react';

import { ancestorsOf, taskStatus, type FactContext, type Node } from '@prisms/core';
import { useAgenda, type AgendaBlock, type PrismsCommands } from '@prisms/ui';
import { isFocus, nextBlockOf } from '@prisms/ui/model/focus-session';
import { hm } from '@prisms/ui/model/habit-board';
import { isUniversallyPinned, withUniversalPin } from '@prisms/ui/model/myday-lists';
import { tr } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { useTimers, type TimersApi } from '../timers/timers';
import { openBlock } from '../today/block';
import { openSchedule } from '../today/schedule';
import type { IconName } from '../ui/icon';
import { openSheet, showToast } from '../ui/overlay';
import { DateSheet, openChoice, type Choice } from '../ui/pickers';
import { completeCapture } from './complete-capture';
import { attempt, deleteTask, dueWord, finishTask, homeOf, isLate, lastOrder, reopenTask, taskFill, taskHex, useTaskFacts } from './parts';
import { openProjectPick } from './project-pick';
import { TaskRow, type TaskRowProps } from './row';
import { openTask } from './sheet';

export interface TaskActions {
  check: (task: Node) => void;
  open: (task: Node) => void;
  play: (task: Node) => void;
  more: (task: Node) => void;
}


/** Stable handlers for every row of a list. */
export function useTaskActions(): TaskActions {
  const commands = useCmd();
  const timers = useTimers();
  const { facts, now, today } = useTaskFacts();
  const { blocks } = useAgenda(now);
  const latest = useRef({ commands, timers, facts, now, today, blocks });
  latest.current = { commands, timers, facts, now, today, blocks };
  return useMemo(
    () => ({
      check: (task) => {
        const l = latest.current;
        if (task.completed_at !== null) return reopenTask(l.commands, task);
        if (task.node_type !== 'task') return completeCapture(l.commands, task);
        // a running clock stops through its review, which can finish the task too
        const running = l.timers.timers.find((t) => t.entry.task_id === task.id);
        if (running) return l.timers.clockOut([running]);
        const block = nextBlockOf(l.blocks, task.id, l.now);
        finishTask(l.commands, task, block && block.startsAt <= l.now ? block.id : null);
      },
      open: (task) => openTask(task.id),
      play: (task) => startOrStop(latest.current.timers, latest.current.facts, task, latest.current.now),
      more: (task) => {
        const l = latest.current;
        openTaskMenu({ commands: l.commands, facts: l.facts, today: l.today, task, next: nextBlockOf(l.blocks, task.id, l.now) });
      },
    }),
    [],
  );
}

/** Start the clock on a task, or stop it. One that is held back is started anyway: the row says so. */
export function startOrStop(timers: TimersApi, facts: FactContext, task: Node, now: number): void {
  const running = timers.timers.find((t) => t.entry.task_id === task.id);
  if (running) timers.clockOut([running]);
  else timers.requestClockIn(task.id, taskStatus(task, facts, now as never) === 'blocked' ? { force: true } : undefined);
}

/** The menu of one task: what you would do to it without opening it. */
export function openTaskMenu({ commands, facts, today, task, next }: { commands: PrismsCommands; facts: FactContext; today: string; task: Node; next?: AgendaBlock }): void {
  const tree = facts.tree;
  const live = () => tree.byId.get(task.id) ?? task;
  const done = task.completed_at !== null;
  const isTask = task.node_type === 'task';
  const pinned = isUniversallyPinned(task);
  /** Its time is a focus session's: that is opened, not moved for one task. */
  const pooled = next !== undefined && isFocus(next);
  const options: Choice<string>[] = [
    { value: 'pin', label: pinned ? 'Unpin' : 'Pin to the top of every list', icon: 'pinned' },
    ...(!done ? [{ value: 'due', label: task.due_date ? 'Change the due date' : 'Give it a due date', icon: 'cal' as IconName }] : []),
    ...(isTask && !done ? [{ value: 'schedule', label: pooled ? 'Open its focus time' : next ? 'Move it on the agenda' : 'Put it on the agenda', icon: 'clock' as IconName }] : []),
    ...(task.habit_id === null && !done ? [{ value: 'project', label: isTask ? tr('Move to another project') : tr('Give it a project'), icon: 'layers' as IconName }] : []),
    { value: 'delete', label: 'Delete', icon: 'trash', danger: true },
  ];
  openChoice({
    title: task.title,
    options,
    onPick: (what) => {
      if (what === 'pin') void attempt(() => commands.setNodeAttributes(task.id, withUniversalPin(live(), !pinned)));
      else if (what === 'due') openSheet((p) => <DateSheet {...p} title="Due" value={task.due_date} today={today} none="No date" onPick={(d) => void attempt(() => commands.setDates(task.id, { dueDate: d }))} />);
      else if (what === 'schedule' && pooled) openBlock(next.id);
      else if (what === 'schedule') openSchedule({ task, block: next });
      else if (what === 'project') moveToProject(commands, facts, task);
      else deleteTask(commands, task);
    },
  });
}

/** Pick another project for a task, or a first one for a capture. */
export function moveToProject(commands: PrismsCommands, { tree }: FactContext, task: Node): void {
  openProjectPick({
    value: task.parent_id ?? undefined,
    onPick: (parentId) => {
      if (parentId === null || parentId === task.parent_id) return;
      void attempt(() => (task.node_type === 'task' ? commands.moveNode(task.id, parentId, lastOrder(tree, parentId)) : commands.promoteActivity(task.id, { parentId }))).then((ok) => {
        const title = tree.byId.get(parentId)?.title;
        if (ok && title) showToast({ text: `Now in ${title}`, icon: 'check', tone: 'good' });
      });
    },
  });
}

type RowExtras = Partial<Pick<TaskRowProps, 'sub' | 'warn' | 'side' | 'blocked' | 'done' | 'testID'>> & {
  /** Say which project it is in (left out in a list that is already of one project). */
  home?: boolean;
  /** 0…1 by the time put in, when the list knows it. */
  ratio?: number | null;
  /** No play button (a list of finished things). */
  still?: boolean;
  pinned?: boolean;
};

/** Draws a task as a row, with everything a row says worked out from the task. */
export function useTaskRow(): (task: Node, extras?: RowExtras) => ReactElement {
  const actions = useTaskActions();
  const { tree, steps, today } = useTaskFacts();
  const { runningIds } = useTimers();
  return (task, { home = true, ratio, still = false, ...x } = {}) => {
    const list = steps.get(task.id) ?? [];
    const done = x.done ?? task.completed_at !== null;
    const milestone = ancestorsOf(tree, task.id).find((a) => a.node_type === 'milestone')?.title;
    const place = home ? homeOf(tree, task) : (milestone ?? '');
    const late = isLate(task, today);
    const due = !done && task.due_date !== null && !late ? dueWord(task.due_date, today) : '';
    return (
      <TaskRow
        key={task.id}
        task={task}
        hex={taskHex(tree, task)}
        fill={taskFill(list, ratio)}
        sub={x.sub ?? ([due, place].filter(Boolean).join(' · ') || (task.node_type === 'activity' && home ? tr('Unassigned') : ''))}
        warn={x.warn ?? (late && !done ? dueWord(task.due_date!, today) : undefined)}
        side={x.side ?? (!done && task.estimate_minutes !== null ? hm(task.estimate_minutes) : undefined)}
        stepsDone={done ? undefined : list.filter((s) => s.done).length}
        stepsOf={done ? undefined : list.length}
        done={done}
        blocked={x.blocked}
        running={runningIds.has(task.id)}
        pinned={x.pinned ?? isUniversallyPinned(task)}
        onCheck={actions.check}
        onOpen={actions.open}
        onPlay={!still && !done && task.node_type === 'task' ? actions.play : undefined}
        onMore={actions.more}
        testID={x.testID}
      />
    );
  };
}
