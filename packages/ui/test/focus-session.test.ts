/** Focus time's rules for a screen (model/focus-session.ts), and its row read back from the store. */
import { describe, expect, it } from 'vitest';

import type { AgendaBlock, AgendaTask, FocusTask } from '../src/index';
import { blockAgain } from '../src/model/block-again';
import { dayLoad, isBlockedOff } from '../src/model/agenda-days';
import { fitLength, focusCount, focusMinutes, focusOptions, MAX_FOCUS_TASKS, nextBlockOf, poolLines, runsIn, stillFor, tasksOf, withFocusTask, withoutFocusTask } from '../src/model/focus-session';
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

describe('a session among the blocks', () => {
  const block = (id: string, startsAt: number, over: object = {}) => ({ id, taskId: null, blockKind: 'timeblock', title: 'Focus time', note: '', blocksOthers: false, plannedMinutes: null, allDay: false, startsAt, endsAt: startsAt + 10, status: 'committed', anchored: false, superseded: false, ...over }) as unknown as AgendaBlock;
  it('is the next block of each task in it', () => {
    const blocks = [block('own', 50, { taskId: 't1', blockKind: 'task' }), block('focus', 20, { focusTasks: pooled(false, false) }), block('gone', 0, { focusTasks: pooled(false, false) })];
    expect(nextBlockOf(blocks, 't1', 15)?.id).toBe('focus');
    expect(nextBlockOf(blocks, 't1', 40)?.id).toBe('own');
    expect(nextBlockOf(blocks, 't0', 40)).toBeUndefined();
  });
  it('is still for what is left in it', () => {
    expect(stillFor({ taskId: null, focusTasks: pooled(true, false) })).toEqual(['t1']);
    expect(stillFor({ taskId: null, focusTasks: pooled(true) })).toEqual([]);
    expect(stillFor({ taskId: 'x' })).toEqual(['x']);
    expect(stillFor({ taskId: null })).toEqual([]);
  });
  it('made again, has its tasks', () => {
    expect(blockAgain(block('f', 0, { focusTasks: pooled(true, false) }))).toMatchObject({ title: 'Focus time', blockKind: 'timeblock', focusTasks: ['t0', 't1'] });
    expect(blockAgain(block('e', 0))).not.toHaveProperty('focusTasks');
  });
  it('can be as long as its tasks, on the quarter hour', () => {
    const all = [task('a', 40), task('b', 30), task('c', 30, { estimated: false })];
    expect(fitLength(all, ['a', 'b', 'c'])).toBe(75);
    expect(fitLength(all, ['c'])).toBeNull();
  });
  it('lists what there is room for', () => {
    expect([poolLines(0, 3), poolLines(1, 3), poolLines(2, 3), poolLines(3, 3)]).toEqual([{ shown: 0, more: 0 }, { shown: 0, more: 3 }, { shown: 1, more: 2 }, { shown: 3, more: 0 }]);
  });
  it('counts as planned work and not a day off even when blocking others', () => {
    const start = Date.parse('2026-06-15T10:00:00.000Z');
    const timedFocus = block('f', start, { endsAt: start + 60 * 60_000, blocksOthers: true, focusTasks: pooled(false) });
    const allDayFocus = block('fa', Date.parse('2026-06-15T00:00:00.000Z'), { endsAt: Date.parse('2026-06-16T00:00:00.000Z'), allDay: true, blocksOthers: true, focusTasks: pooled(false) });
    const plainBlocked = block('b', start, { endsAt: start + 60 * 60_000, blocksOthers: true });
    expect(isBlockedOff(timedFocus)).toBe(false);
    expect(isBlockedOff(plainBlocked)).toBe(true);
    const load = dayLoad('2026-06-15', [timedFocus], [allDayFocus], [], 'UTC');
    expect(load.off).toBe(false);
    expect(load.planned).toBe(60);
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
