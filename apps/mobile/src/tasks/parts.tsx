/** What every task list needs: a task's place in the plan, its dates in words, and finishing it. */
import { useMemo } from 'react';

import { ancestorsOf, blockingMilestonesForTask, incomingEdges, initialSortOrder, sortOrderBetween, type FactContext, type Node, type TreeIndex } from '@prisms/core';
import { useFactContext, type PrismsCommands } from '@prisms/ui';
import { daysBetween, dayText } from '@prisms/ui/model/day-text';
import { weekdayLongOf } from '@prisms/ui/model/agenda-days';
import { hm } from '@prisms/ui/model/habit-board';
import { projectVisionHex } from '@prisms/ui/model/project-mark';
import { useStepsByTask } from '@prisms/ui/model/task-steps';
import { tr } from '@prisms/ui/model/terms';

import { useMinute } from '../lib/clock';
import { refusedWhy } from '../lib/refused';
import { C } from '../theme';
import { haptic } from '../ui/haptics';
import { showToast } from '../ui/overlay';

export const projectOf = (tree: TreeIndex, id: string): Node | null => ancestorsOf(tree, id).find((a) => a.node_type === 'project') ?? null;

/** The colour a task wears: its vision's. Without one it is gray, and that is the point. */
export function taskHex(tree: TreeIndex, task: Node): string {
  if (task.habit_id !== null) return C.accent;
  return projectVisionHex(tree, task.id) ?? C.faint;
}

/** How far a task is, 0…1: by its steps when it has any, else by the time put into it. Never full before it is done. */
export function taskFill(steps: readonly { readonly done: boolean }[] | undefined, ratio: number | null | undefined, logged = 0): number {
  const bySteps = steps && steps.length > 0 ? steps.filter((s) => s.done).length / steps.length : 0;
  const byTime = ratio ?? (logged > 0 ? 0.15 : 0);
  return Math.min(0.92, Math.max(bySteps, byTime));
}

/** Time logged: a session under a minute old has started, so it never reads "0m". */
export const spent = (min: number): string => (min > 0 && min < 0.5 ? '<1m' : hm(min));
/** How long something has gone on, in whole minutes, like the clock that ran along. */
export const lasted = (ms: number): string => (ms < 60_000 ? '<1m' : hm(Math.floor(ms / 60_000)));

/** The day a list counts as today, and the tree and steps it reads from. */
export function useTaskFacts() {
  const now = useMinute();
  const facts = useFactContext();
  const steps = useStepsByTask();
  const today = facts.today(now);
  return useMemo(() => ({ now, facts, tree: facts.tree, steps, today }), [now, facts, steps, today]);
}

/** A due date the way you would say it: "Today", "Friday", "12 Jan". */
export function dayWord(date: string, today: string): string {
  const d = daysBetween(today, date);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday';
  if (d > 1 && d < 7) return weekdayLongOf(date);
  return dayText(date, today, true);
}

/** …inside a sentence: "due today", "due Friday", "3 days late". */
export function dueWord(date: string, today: string): string {
  const late = daysBetween(date, today);
  if (late > 0) return late === 1 ? '1 day late' : `${late} days late`;
  const word = dayWord(date, today);
  return `due ${word === 'Today' || word === 'Tomorrow' ? word.toLowerCase() : word}`;
}

/** What a task waits on that is still holding it back. */
export function holdingBack(task: Node, facts: FactContext): Node[] {
  return incomingEdges(facts.edgeIndex, task.id).flatMap((e) => {
    const t = facts.tree.byId.get(e.predecessor_id);
    if (t === undefined || t.completed_at !== null) return [];
    if (e.edge_type === 'SS') return facts.hasAnyEntry(t.id) ? [] : [t];
    return e.edge_type === 'FS' ? [t] : [];
  });
}

/** Why it can't be started, in a few words: a blocker by its name, what comes before it by its title. */
export function waitsFor(task: Node, facts: FactContext, blockedBy: readonly string[]): string {
  const before = holdingBack(task, facts).map((t) => `After ${t.title}`);
  const gates = blockingMilestonesForTask(task, facts.tree, facts.edgeIndex).map((m) => `Milestone: ${m.name || 'Untitled'}`);
  const all = [...new Set([...blockedBy, ...gates, ...before])];
  return all.length === 0 ? 'Blocked' : `${all[0]}${all.length > 1 ? ` +${all.length - 1}` : ''}`;
}

export const isLate = (task: Node, today: string): boolean => task.due_date !== null && task.completed_at === null && task.due_date < today;

/** Run a write; when it is refused, say so instead of doing nothing. */
export async function attempt(write: () => Promise<unknown>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    haptic.no();
    showToast({ text: typeof code === 'string' ? refusedWhy(code) : e instanceof Error ? e.message : 'That did not work.', icon: 'alert', tone: 'bad', ms: 6000 });
    return false;
  }
}

/** Check a task off, with a way back. */
export function finishTask(commands: PrismsCommands, task: Node, blockId: string | null = null): void {
  haptic.done();
  void attempt(() => commands.checkOff(task.id, blockId === null ? undefined : { completedInBlockId: blockId })).then((ok) => {
    if (ok) showToast({ text: `Done: ${task.title}`, icon: 'check', tone: 'good', action: { label: 'Undo', onPress: () => void attempt(() => commands.uncheck(task.id)) } });
  });
}

export function reopenTask(commands: PrismsCommands, task: Node): void {
  haptic.tick();
  void attempt(() => commands.uncheck(task.id));
}

/** Delete with a way back, in place of asking first. */
export function deleteTask(commands: PrismsCommands, task: Node): void {
  haptic.bump();
  void attempt(() => commands.softDelete(task.id)).then((ok) => {
    if (ok) showToast({ text: `Deleted: ${task.title}`, icon: 'trash', action: { label: 'Undo', onPress: () => void attempt(() => commands.restore(task.id)) } });
  });
}

/** The sort order of something added at the end of `parentId`'s children. */
export const lastOrder = (tree: TreeIndex, parentId: string): string => orderAfter(tree.childrenByParent.get(parentId)?.at(-1)?.sort_order);

export const orderAfter = (last: string | null | undefined): string => (last == null ? initialSortOrder() : sortOrderBetween(last, null));

/** "Vision › Project" above a task, for the line under its name. */
export const homeOf = (tree: TreeIndex, task: Node): string => (task.node_type === 'activity' ? tr('Unassigned') : task.habit_id !== null ? tr('Habit task') : (projectOf(tree, task.id)?.title ?? ''));
