/**
 * Focus time (0042): one timeblock that holds up to five tasks. What may be in it, and
 * that every reader of the schedule sees each of its tasks as having that time.
 */
import { describe, expect, it } from 'vitest';

import { canonicalStreak } from '../../src/aggregates/streaks';
import { minutesUntilNextBlock } from '../../src/aggregates/timeleft';
import { COMMAND_SCHEMAS } from '../../src/commands/payloads';
import { MAX_OPEN_TIMERS } from '../../src/commands/timer-merge';
import { blockTaskIds, MAX_FOCUS_TASKS, readFocusTasks, type ScheduleBlock } from '../../src/domain/entities';
import { computeDayLog } from '../../src/journal/day-log';
import { scheduleGreedy } from '../../src/scheduler/greedy';
import { committedBlocksOf } from '../../src/scheduler/types';
import { buildFactContext } from '../../src/status/context';
import { StatusIndex } from '../../src/status/status-index';
import { taskStatus } from '../../src/status/status';
import { asEpochMillis, isoToEpochMillis } from '../../src/time/instant';
import { idOf, makeBlock, makeHabit, makeHabitCompletion, makeNode } from '../helpers/fixtures';

const STARTS = '2026-06-15T14:00:00.000Z';
const ENDS = '2026-06-15T16:00:00.000Z';
const NOW = isoToEpochMillis('2026-06-15T12:00:00.000Z');
const ids = (n: number) => Array.from({ length: n }, (_, i) => idOf(100 + i));
const focus = (tasks: string[] | null, over: Partial<ScheduleBlock> = {}) =>
  makeBlock({ id: idOf(300), task_id: null, block_kind: 'timeblock', title: 'Focus time', starts_at: STARTS, ends_at: ENDS, focus_tasks: tasks, ...over });

describe('what a focus session may hold', () => {
  const create = (over: object) => COMMAND_SCHEMAS['block.create'].safeParse({ id: idOf(1), block_kind: 'timeblock', title: 'Focus time', starts_at: STARTS, ends_at: ENDS, ...over }).success;
  const update = (over: object) => COMMAND_SCHEMAS['block.update'].safeParse({ id: idOf(1), ...over }).success;

  it('none to five tasks, as many as can be clocked into at once', () => {
    expect(MAX_FOCUS_TASKS).toBe(MAX_OPEN_TIMERS);
    expect(create({ focus_tasks: [] })).toBe(true);
    expect(create({ focus_tasks: ids(5) })).toBe(true);
    expect(create({ focus_tasks: ids(6) })).toBe(false);
    expect(update({ focus_tasks: ids(5) })).toBe(true);
    expect(update({ focus_tasks: ids(6) })).toBe(false);
  });

  it('each task once', () => {
    expect(create({ focus_tasks: [idOf(100), idOf(100)] })).toBe(false);
  });

  it('only on a timeblock: not on a task’s own block, nor a break', () => {
    expect(create({ block_kind: 'task', title: undefined, task_id: idOf(9), focus_tasks: ids(1) })).toBe(false);
    expect(create({ block_kind: 'break', focus_tasks: ids(1) })).toBe(false);
    expect(update({ block_kind: 'task', task_id: idOf(9), focus_tasks: ids(1) })).toBe(false);
    expect(update({ focus_tasks: null })).toBe(true);
  });
});

describe('reading a stored pool', () => {
  it('takes a list or its JSON; no pool is null, a damaged one is empty', () => {
    expect(readFocusTasks(ids(2))).toEqual(ids(2));
    expect(readFocusTasks(JSON.stringify(ids(2)))).toEqual(ids(2));
    expect(readFocusTasks('[]')).toEqual([]);
    for (const none of [null, undefined, 'null']) expect(readFocusTasks(none)).toBeNull();
    for (const bad of ['{', '{"a":1}', '["x"]', 7]) expect(readFocusTasks(bad)).toEqual([]);
  });

  it('names the tasks a block gives time to', () => {
    expect(blockTaskIds(focus(ids(3)))).toEqual(ids(3));
    expect(blockTaskIds(focus(null))).toEqual([]);
    expect(blockTaskIds(makeBlock({ id: idOf(1), task_id: idOf(9), starts_at: STARTS, ends_at: ENDS }))).toEqual([idOf(9)]);
  });
});

describe('a pooled task is a scheduled one', () => {
  const nodes = [
    makeNode({ id: idOf(1), node_type: 'vision' }),
    makeNode({ id: idOf(2), node_type: 'project', parent_id: idOf(1) }),
    ...ids(3).map((id) => makeNode({ id, node_type: 'task', parent_id: idOf(2) })),
  ];
  const SETTINGS = { day_reset_hour: 4, timezone: 'UTC' };
  const statuses = (block: ScheduleBlock) => {
    const ctx = buildFactContext({ nodes, schedule_blocks: [block], user_settings: SETTINGS });
    return ids(3).map((id) => taskStatus(nodes.find((n) => n.id === id)!, ctx, NOW));
  };

  it('in a full build', () => {
    expect(statuses(focus(ids(2)))).toEqual(['scheduled', 'scheduled', 'available']);
  });

  it('in the index kept up to date, whether the pool comes as a list or as the store’s JSON', () => {
    const index = new StatusIndex({ nodes, schedule_blocks: [focus(ids(2))], user_settings: SETTINGS }, NOW, SETTINGS);
    const now = () => ids(3).map((id) => index.statusOf(id));
    expect(now()).toEqual(['scheduled', 'scheduled', 'available']);
    index.apply([{ table: 'schedule_blocks', row_id: idOf(300), op: 'update', fields: { focus_tasks: JSON.stringify([idOf(101), idOf(102)]) } }]);
    expect(now()).toEqual(['available', 'scheduled', 'scheduled']);
    index.apply([{ table: 'schedule_blocks', row_id: idOf(300), op: 'update', fields: { focus_tasks: [idOf(100)] } }]);
    expect(now()).toEqual(['scheduled', 'available', 'available']);
    index.apply([{ table: 'schedule_blocks', row_id: idOf(300), op: 'delete', fields: {} }]);
    expect(now()).toEqual(['available', 'available', 'available']);
  });

  it('its next block is the session', () => {
    expect(minutesUntilNextBlock([focus(ids(2))], NOW, idOf(101))).toBe(120);
    expect(minutesUntilNextBlock([focus(ids(2))], NOW, idOf(102))).toBeNull();
  });

  it('finished that day, it was planned', () => {
    const done = nodes.map((n) => (n.id === idOf(100) || n.id === idOf(102) ? { ...n, completed_at: '2026-06-15T15:00:00.000Z' } : n));
    const log = computeDayLog({ date: '2026-06-15', nodes: done, blocks: [focus(ids(2))], dayResetHour: 4, timezone: 'UTC' })!;
    expect(new Map(log.completed.map((c) => [c.task_id, c.planned]))).toEqual(new Map([[idOf(100), true], [idOf(102), false]]));
    expect(log.scheduled.map((s) => [s.title, s.task_id])).toEqual([['Focus time', null]]);
  });
});

describe('the scheduler', () => {
  const span = { id: idOf(300), startsAt: isoToEpochMillis(STARTS), endsAt: isoToEpochMillis(ENDS), anchored: false, blocksOthers: false };

  it('has the session once for each of its tasks, never to be moved for one of them', () => {
    expect(committedBlocksOf(span, focus(ids(2))).map((b) => [b.taskId, b.anchored])).toEqual([[idOf(100), true], [idOf(101), true]]);
    expect(committedBlocksOf(span, focus([]))).toEqual([{ ...span, taskId: null }]);
    expect(committedBlocksOf(span, { task_id: idOf(9) })).toEqual([{ ...span, taskId: idOf(9) }]);
  });

  it('puts what waits on a pooled task after the session', () => {
    const { proposals } = scheduleGreedy({
      tasks: [{ id: idOf(200), estimateMinutes: 30, dependencies: [{ predecessorId: idOf(101), edgeType: 'FS', lagMinutes: 0 }] }],
      committed: committedBlocksOf(span, focus(ids(2))),
      windows: [{ id: 'day', startMinute: 0, endMinute: 1440 }],
      timezone: 'UTC',
      horizon: { from: NOW, to: asEpochMillis(NOW + 86_400_000) },
      mode: 'greedy',
    });
    expect(proposals.map((p) => p.startsAt)).toEqual([isoToEpochMillis(ENDS)]);
  });
});

describe('case-insensitive focus task deduplication & perfect_planned streaks', () => {
  it('normalizes uppercase UUIDs and rejects case-only duplicates', () => {
    const id = idOf(100);
    const upper = id.toUpperCase();
    const parsed = COMMAND_SCHEMAS['block.create'].safeParse({ id: idOf(1), block_kind: 'timeblock', title: 'Focus time', starts_at: STARTS, ends_at: ENDS, focus_tasks: [upper] });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.focus_tasks).toEqual([id]);
    const dup = COMMAND_SCHEMAS['block.create'].safeParse({ id: idOf(1), block_kind: 'timeblock', title: 'Focus time', starts_at: STARTS, ends_at: ENDS, focus_tasks: [id, upper] });
    expect(dup.success).toBe(false);
  });

  it('breaks a perfect_planned streak when a past focus session pooled the habit task with no session', () => {
    const habit = makeHabit({ id: idOf(50), vision_id: idOf(10), streak_mode: 'perfect_planned', rrule: 'FREQ=DAILY', created_at: '2026-06-14T00:00:00.000Z' });
    const task = makeNode({ id: idOf(100), node_type: 'task', habit_id: habit.id, title: 'T' });
    const pastFocus = focus([task.id], { starts_at: '2026-06-14T10:00:00.000Z', ends_at: '2026-06-14T11:00:00.000Z' });
    const completion = makeHabitCompletion({ id: idOf(60), habit_id: habit.id, occurrence_date: '2026-06-14' });
    const streak = canonicalStreak({
      habit,
      completions: [completion],
      nodes: [task],
      schedule_blocks: [pastFocus],
      time_entries: [],
      settings: { day_reset_hour: 4, timezone: 'UTC' },
    }, isoToEpochMillis('2026-06-15T12:00:00.000Z'));
    expect(streak.current).toBe(0);
  });
});
