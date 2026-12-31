/**
 * Focus time on the Agenda: one timeblock that holds up to MAX_FOCUS_TASKS tasks to
 * work through in its stretch. What a screen asks of one, pure, so it is tested
 * without a browser.
 */
import { MAX_FOCUS_TASKS } from '@prisms/core';
import type { AgendaBlock, AgendaTask, FocusTask } from '../index';

export { MAX_FOCUS_TASKS } from '@prisms/core';

/** What a new focus session is called until it is given another name. */
export const FOCUS_TITLE = 'Focus time';

export const isFocus = (b: Pick<AgendaBlock, 'focusTasks'>): b is { focusTasks: readonly FocusTask[] } => b.focusTasks != null;

/** The tasks a block gives time to: its own, or those pooled in it. */
export const tasksOf = (b: Pick<AgendaBlock, 'taskId' | 'focusTasks'>): readonly string[] =>
  b.taskId !== null ? [b.taskId] : (b.focusTasks ?? []).map((t) => t.id);

/** Whether a clock runs on one of the block's tasks. */
export const runsIn = (b: Pick<AgendaBlock, 'taskId' | 'focusTasks'>, running: ReadonlySet<string>): boolean => tasksOf(b).some((id) => running.has(id));

/** A task's next block on the agenda, its own or a focus session it is pooled in (the one it is in now counts). */
export const nextBlockOf = (blocks: readonly AgendaBlock[], id: string, now: number): AgendaBlock | undefined =>
  blocks.filter((b) => tasksOf(b).includes(id) && b.status === 'committed' && !b.superseded && b.endsAt > now).sort((a, b) => a.startsAt - b.startsAt)[0];

/** The tasks a block's time is still for: the ones left to do in a focus session (none left, none), else its own. */
export const stillFor = (b: Pick<AgendaBlock, 'taskId' | 'focusTasks'>): readonly string[] => (isFocus(b) ? b.focusTasks.filter((t) => !t.done).map((t) => t.id) : tasksOf(b));

/** Of `count` tasks, what to list where there is `room` for that many lines: names, then a line for how many `more`. */
export function poolLines(room: number, count: number): { shown: number; more: number } {
  if (room <= 0 || count <= 0) return { shown: 0, more: 0 };
  return count <= room ? { shown: count, more: 0 } : { shown: room - 1, more: count - room + 1 };
}

/** A session's length made to hold its tasks: their estimates, up to the next quarter hour. Null when they have none. */
export function fitLength(all: readonly AgendaTask[], pooled: readonly string[]): number | null {
  const { minutes } = focusMinutes(all, pooled);
  return minutes > 0 ? Math.ceil(minutes / 15) * 15 : null;
}

/** `id` added to the pool, unless it is full or already holds it. */
export const withFocusTask = (ids: readonly string[], id: string): string[] => (ids.includes(id) || ids.length >= MAX_FOCUS_TASKS ? [...ids] : [...ids, id]);

export const withoutFocusTask = (ids: readonly string[], id: string): string[] => ids.filter((x) => x !== id);

/**
 * What can be pooled, in the order it is offered: the tasks still to schedule, then
 * those with a time already; never one the pool holds.
 */
export function focusOptions(all: readonly AgendaTask[], pooled: readonly string[]): AgendaTask[] {
  const open = all.filter((t) => !pooled.includes(t.task.id));
  return [...open.filter((t) => !t.scheduled), ...open.filter((t) => t.scheduled)];
}

/** Minutes the pooled tasks still to do are estimated at, and how many of those have no estimate. */
export function focusMinutes(all: readonly AgendaTask[], pooled: readonly string[]): { minutes: number; unknown: number } {
  let minutes = 0;
  let unknown = 0;
  for (const t of all) {
    if (!pooled.includes(t.task.id)) continue;
    if (t.estimated) minutes += t.schedulable.estimateMinutes;
    else unknown += 1;
  }
  return { minutes, unknown };
}

/** "3 tasks", "2 of 3 done", "All 3 done", "No tasks yet": the pool in a few words. */
export function focusCount(tasks: readonly FocusTask[]): string {
  if (tasks.length === 0) return 'No tasks yet';
  const done = tasks.filter((t) => t.done).length;
  if (done === tasks.length) return tasks.length === 1 ? 'Done' : `All ${done} done`;
  if (done > 0) return `${done} of ${tasks.length} done`;
  return `${tasks.length} task${tasks.length === 1 ? '' : 's'}`;
}