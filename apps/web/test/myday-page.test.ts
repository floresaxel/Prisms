/** My Day's rules (src/myday-page.ts): its clock, what is today's, the day's blocks, the lists. */
import { asEpochMillis, buildEdgeIndex, buildTreeIndex, isoToEpochMillis, pickedDayOf, type Instant } from '@prisms/core';
import type { AgendaBlock } from '@prisms/ui';
import { describe, expect, it } from 'vitest';

import { buildMyDayLists } from '../src/myday-lists';
import { clockText, dayClock, focusOf, hourText, isDayListKey, isPinnedToday, isTodays, quarterRows, readDuration, rowsOf, runningNeeds, sessionDay, slotOf, spanNow, todayBlocks, usualStop, withDayPin, type DaySession } from '../src/myday-page';
import { dayTask as day, mapOf, names, node, NY, span, TODAY } from './util/day-task';

describe('the day’s clock', () => {
  const clock = dayClock(TODAY, NY, 4);
  it('counts minutes from the day’s midnight, in the account’s timezone, to the next reset', () => {
    expect(clock.of(isoToEpochMillis('2026-12-21T15:42:00.000Z'))).toBe(10 * 60 + 42);
    expect([clock.start, clock.end]).toEqual([4 * 60, 28 * 60]);
    // half past midnight is still this day
    expect(clock.of(isoToEpochMillis('2026-12-22T05:30:00.000Z'))).toBe(24 * 60 + 30);
    expect(clock.at(24 * 60 + 30)).toBe(isoToEpochMillis('2026-12-22T05:30:00.000Z'));
  });
  it('writes a minute the way Settings › Clock does', () => {
    expect(clockText(clock, 11 * 60, '24h')).toBe('11:00');
    expect(clockText(clock, 16 * 60 + 20, '12h')).toBe('4:20 PM');
    expect(clockText(clock, 24 * 60 + 30, '24h')).toBe('00:30');
    expect(hourText(clock, 14 * 60, '12h')).toBe('2 PM');
    expect(hourText(clock, 14 * 60, '24h')).toBe('14:00');
  });
  it('keeps to the wall clock on the day an hour is skipped', () => {
    const spring = dayClock('2027-03-14', NY, 4); // 2 am becomes 3 am
    expect(spring.wall(18, 30)).toBe(17 * 60 + 30); // an hour less has gone by
    expect(clockText(spring, spring.wall(18, 30), '24h')).toBe('18:30');
    expect(clockText(spring, spring.wall(25), '24h')).toBe('01:00');
  });
});

describe('whose day a task is', () => {
  it('is today’s when due by today, on the Agenda today, or picked for it', () => {
    expect(isTodays(node('a'), TODAY, false)).toBe(false);
    expect(isTodays(node('a'), TODAY, true)).toBe(true);
    expect(isTodays(node('a', { due_date: TODAY }), TODAY, false)).toBe(true);
    expect(isTodays(node('a', { due_date: '2026-12-18' }), TODAY, false)).toBe(true);
    expect(isTodays(node('a', { due_date: '2026-12-22' }), TODAY, false)).toBe(false);
    expect(isTodays(node('a', { due_date: '2026-12-30', attributes: { my_day: TODAY } }), TODAY, false)).toBe(true);
  });
  it('keeps a pick until the task is done, and holds one for tomorrow back', () => {
    expect(isTodays(node('a', { attributes: { my_day: '2026-12-19' } }), TODAY, false)).toBe(true);
    expect(isTodays(node('a', { attributes: { my_day: '2026-12-22' } }), TODAY, false)).toBe(false);
  });
  it('pins for every list at once, the pins of old included, and lets go of all of them', () => {
    const old = node('a', { attributes: { myday_pins: ['blocked'], my_day: TODAY } });
    expect(isPinnedToday(old)).toBe(true);
    const free = { ...old, attributes: withDayPin(old, false) };
    expect(isPinnedToday(free)).toBe(false);
    expect(pickedDayOf(free.attributes)).toBe(TODAY); // what else is in the bag stays
    expect(isPinnedToday({ ...free, attributes: withDayPin(free, true) })).toBe(true);
    expect(withDayPin(node('b', { attributes: { pinned: true } }), false)).toEqual({});
  });
});

describe('the day’s blocks', () => {
  const clock = dayClock(TODAY, NY, 4);
  const block = (id: string, h: number, len: number, extra: Partial<AgendaBlock> = {}): AgendaBlock =>
    ({ id, taskId: null, blockKind: 'timeblock', title: id, allDay: false, status: 'committed', superseded: false, anchored: false, startsAt: clock.at(h * 60), endsAt: clock.at(h * 60 + len), ...extra }) as AgendaBlock;
  it('sorts tasks, events, breaks and suggestions apart, and leaves other days out', () => {
    const b = todayBlocks(
      [
        block('late', 16, 60, { taskId: 't1', blockKind: 'task' }),
        block('early', 9, 30, { taskId: 't1', blockKind: 'task' }),
        block('call', 11.5, 30, { anchored: true }),
        block('rest', 10, 15, { blockKind: 'break' }),
        block('sugg', 17, 60, { taskId: 't2', blockKind: 'task', status: 'suggested' }),
        block('gone', 8, 30, { taskId: 't3', blockKind: 'task', status: 'suggested' }), // over already
        block('old', 18, 60, { taskId: 't4', blockKind: 'task', status: 'suggested', superseded: true }),
        block('tomorrow', 24 + 9, 60, { taskId: 't5', blockKind: 'task' }),
        block('whole', 0, 1440, { taskId: 't6', blockKind: 'task', allDay: true }),
        block('party', 24.5, 60), // after midnight, before the reset: still tonight
      ],
      clock,
      4,
      10.7 * 60,
    );
    expect(b.timed.get('t1')!.map((s) => s.id)).toEqual(['early', 'late']);
    expect([...b.timed.keys()]).toEqual(['t1']);
    expect([...b.allDay.keys()]).toEqual(['t6']);
    expect(b.taken.map((t) => [t.id, t.rest, t.span.anchored])).toEqual([['rest', true, false], ['call', false, true], ['party', false, false]]);
    expect(b.suggested.map((s) => s.taskId)).toEqual(['t2']);
  });
  it('counts the block on now or next, else the last', () => {
    const own = [span(540, 570), span(960, 1020)];
    expect(spanNow(own, 550)!.from).toBe(540);
    expect(spanNow(own, 600)!.from).toBe(960);
    expect(spanNow(own, 1100)!.from).toBe(960);
    expect(spanNow([], 600)).toBeNull();
  });
  it('a running task needs what is left of it, or of the block it is in', () => {
    expect(runningNeeds(day('a', { task: { estimate_minutes: 45 }, left: 16 }), 642)).toBe(16);
    expect(runningNeeds(day('a', { spans: [span(615, 660)] }), 642)).toBe(18);
    expect(runningNeeds(day('a'), 642)).toBe(0);
  });
});

describe('the lists', () => {
  const lists = buildMyDayLists({ available: [], blocked: [], running: new Set(), tree: buildTreeIndex([]), edges: buildEdgeIndex([]), today: TODAY });
  it('are in the order of what presses: pinned, due soonest, newest, blocked last', () => {
    const all = mapOf(
      day('free', { task: { due_date: TODAY } }),
      day('late', { task: { due_date: '2026-12-18' }, late: 3 }),
      day('held', { task: { due_date: '2026-12-18' }, blocked: true }),
      day('pinned', { task: { due_date: TODAY, attributes: { pinned: true } } }),
      day('other', { task: { due_date: '2026-12-30' } }),
    );
    expect(names(rowsOf('today', all, lists))).toEqual(['pinned', 'late', 'free', 'held']);
    expect(names(rowsOf('available', all, lists))).toEqual(['pinned', 'late', 'free', 'other']);
    expect(names(rowsOf('overdue', all, lists))).toEqual(['late']);
    expect(names(rowsOf('blocked', all, lists))).toEqual(['held']);
  });
  it('know their own names', () => {
    expect(isDayListKey('today')).toBe(true);
    expect(isDayListKey('bottlenecks')).toBe(true);
    expect(isDayListKey('toString')).toBe(false);
    expect(isDayListKey(null)).toBe(false);
  });
});

describe('when the day stops', () => {
  it('is where the reserved hours begin, unless told otherwise', () => {
    expect(usualStop([{ start: 20 * 60, end: 8 * 60 }])).toBe(20 * 60);
    expect(usualStop([{ start: 18 * 60 + 30, end: 8 * 60 }])).toBe(18 * 60 + 30);
    expect(usualStop([])).toBe(24 * 60);
    expect(usualStop([{ start: 0, end: 1440 }])).toBe(20 * 60); // no free hour at all
  });
  it('is picked from quarter hours, an hour to a row', () => {
    expect(quarterRows(645, 700)).toEqual([[600, 615, 630, 645], [660, 675, 690, 705]]);
  });
});

describe('the capture bar', () => {
  it('reads how long it takes off the end', () => {
    expect(readDuration('Call the bank 15m')).toEqual({ title: 'Call the bank', minutes: 15 });
    expect(readDuration('Write the report 1h 30m')).toEqual({ title: 'Write the report', minutes: 90 });
    expect(readDuration('Deep work 2h')).toEqual({ title: 'Deep work', minutes: 120 });
    expect(readDuration('Tidy up 20 min ')).toEqual({ title: 'Tidy up', minutes: 20 });
  });
  it('and leaves alone what is not a duration', () => {
    for (const text of ['Buy 3 apples', 'Meet at gate 12', 'Read chapter 4', '15m', 'Run 5km', 'Room 101', 'Watch 900m']) expect(readDuration(text)).toEqual({ title: text, minutes: null });
    expect(readDuration('   ')).toEqual({ title: '', minutes: null });
  });
});

describe('when a session was', () => {
  it('names the day and the part of it', () => {
    const clock = dayClock(TODAY, NY, 4);
    const at = (iso: string): Instant => asEpochMillis(Date.parse(iso));
    expect(sessionDay(at('2026-12-20T23:10:00Z'), clock, 4)).toBe('Sunday evening');
    expect(sessionDay(at('2026-12-19T14:00:00Z'), clock, 4)).toBe('Saturday morning');
    expect(sessionDay(at('2026-12-21T15:00:00Z'), clock, 4)).toBe('today');
  });
});

describe('focus time', () => {
  const HOUR = 3_600_000;
  const NOON = Date.parse('2026-12-21T17:00:00.000Z'); // 12:00 in New York
  const pool = (...tasks: string[]) => tasks.map((id) => ({ id, title: id, done: false }));
  it('is work, not taken time; of two sessions, the one on now or next counts', () => {
    const clock = dayClock(TODAY, NY, 4);
    const at = (id: string, extra: object) => ({ id, taskId: null, title: id, blockKind: 'timeblock', status: 'committed', superseded: false, allDay: false, startsAt: NOON, endsAt: NOON + HOUR, ...extra }) as unknown as AgendaBlock;
    const today = todayBlocks(
      [
        at('later', { focusTasks: pool('b'), startsAt: NOON + 2 * HOUR, endsAt: NOON + 3 * HOUR }),
        at('call', {}),
        at('focus', { focusTasks: pool('a', 'b') }),
        at('all day', { focusTasks: pool('c'), allDay: true, startsAt: NOON - 12 * HOUR, endsAt: NOON + 12 * HOUR }),
        at('tomorrow', { focusTasks: pool('d'), startsAt: NOON + 24 * HOUR, endsAt: NOON + 25 * HOUR }),
      ],
      clock,
      4,
      600,
    );
    expect(today.taken.map((x) => x.id)).toEqual(['call']);
    expect(today.focus.map((s) => [s.block.id, s.span?.from])).toEqual([['focus', 720], ['later', 840], ['all day', undefined]]);
    expect(focusOf(today.focus, 'b', 700)!.session.block.id).toBe('focus');
    expect(focusOf(today.focus, 'b', 790)!.session.block.id).toBe('later');
    expect(focusOf(today.focus, 'b', 1000)!.session.block.id).toBe('later');
    expect(focusOf(today.focus, 'c', 700)!.session.span).toBeNull();
    expect(focusOf(today.focus, 'x', 700)).toBeNull();
  });
  it('gives its tasks its own hour, unless they have one sooner', () => {
    const s: DaySession = { block: { id: 'f', title: 'Focus time' } as AgendaBlock, span: span(660, 780, { id: 'f' }), tasks: pool('a') };
    expect(slotOf([], focusOf([s], 'a', 600), 600)!.id).toBe('f');
    expect(slotOf([span(630, 645)], focusOf([s], 'a', 600), 600)!.from).toBe(630);
  });
});
