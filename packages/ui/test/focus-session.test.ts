/** Focus time's rules for a screen (model/focus-session.ts), and its row read back from the store. */
import { describe, expect, it } from 'vitest';

import type { AgendaTask, FocusTask } from '../src/index';
import { focusCount, focusMinutes, focusOptions, MAX_FOCUS_TASKS, runsIn, tasksOf, withFocusTask, withoutFocusTask } from '../src/model/focus-session';
import { toScheduleBlock } from '../src/powersync/rows';

const task = (id: string, minutes: number, over: Partial<AgendaTask> = {}): AgendaTask => ({
  task: { id, title: `T ${id}` } as AgendaTask['task'],
  schedulable: { id, estimateMinutes: minutes },
  estimated: true,
  scheduled: false,
  kind: 'task',
  ...over,
});
const pooled = (...done: boolean[]): FocusTask[] => done.map((d, i) => ({ id: `t${i}`, title: `T ${i}`, done: d }));

describe('the pool', () => {
  it('takes a task once, and no sixth', () => {
    expect(withFocusTask(['a'], 'b')).toEqual(['a', 'b']);
    expect(withFocusTask(['a', 'b'], 'a')).toEqual(['a', 'b']);
    const full = ['a', 'b', 'c', 'd', 'e'];
    expect(full).toHaveLength(MAX_FOCUS_TASKS);
    expect(withFocusTask(full, 'f')).toEqual(full);
    expect(withoutFocusTask(full, 'c')).toEqual(['a', 'b', 'd', 'e']);
  });

  it('is offered what is not on the calendar first, and never what it holds', () => {
    const all = [task('a', 30, { scheduled: true }), task('b', 30), task('c', 30), task('d', 30, { scheduled: true })];
    expect(focusOptions(all, ['c']).map((t) => t.task.id)).toEqual(['b', 'a', 'd']);
  });

  it('adds up the estimates there are, and counts those there are not', () => {
    const all = [task('a', 45), task('b', 30, { estimated: false }), task('c', 60), task('d', 15)];
    expect(focusMinutes(all, ['a', 'b', 'c'])).toEqual({ minutes: 105, unknown: 1 });
    // a finished task is not among those still to do: it needs no more time
    expect(focusMinutes(all, ['a', 'gone'])).toEqual({ minutes: 45, unknown: 0 });
  });

  it('says how it stands in a few words', () => {
    expect(focusCount([])).toBe('No tasks yet');
    expect(focusCount(pooled(false))).toBe('1 task');
    expect(focusCount(pooled(false, false, false))).toBe('3 tasks');
    expect(focusCount(pooled(true, false, false))).toBe('1 of 3 done');
    expect(focusCount(pooled(true, true))).toBe('All 2 done');
    expect(focusCount(pooled(true))).toBe('Done');
  });

  it('is live while any of its tasks is clocked into', () => {
    const session = { taskId: null, focusTasks: pooled(false, false) };
    expect(tasksOf(session)).toEqual(['t0', 't1']);
    expect(runsIn(session, new Set(['t1']))).toBe(true);
    expect(runsIn(session, new Set(['t9']))).toBe(false);
    expect(runsIn({ taskId: 't9' }, new Set(['t9']))).toBe(true);
  });
});

describe('a synced row', () => {
  const ID = '11111111-1111-7111-8111-111111111111';
  const row = (focus_tasks: unknown) => toScheduleBlock({ id: 'b', user_id: 'u', task_id: null, block_kind: 'timeblock', title: 'Focus time', starts_at: '', ends_at: '', status: 'committed', focus_tasks }).focus_tasks;
  it('has its pool as a list; one synced before the column existed has none', () => {
    expect(row(JSON.stringify([ID]))).toEqual([ID]);
    expect(row('[]')).toEqual([]);
    expect(row(undefined)).toBeNull();
    expect(row(null)).toBeNull();
  });
});
