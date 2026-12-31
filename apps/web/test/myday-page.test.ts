/** My Day's rules (src/myday-page.ts): what is today's, whether it fits, what is next, the hours. */
import { asEpochMillis, buildEdgeIndex, buildTreeIndex, isoToEpochMillis, pickedDayOf, type Instant, type Node } from '@prisms/core';
import type { AgendaBlock } from '@prisms/ui';
import { describe, expect, it } from 'vitest';

import { buildMyDayLists } from '../src/myday-lists';
import {
  byTheDay,
  clockText,
  dayClock,
  dayFit,
  fitsIn,
  focusOf,
  gapsOf,
  hoursRange,
  hourText,
  isDayListKey,
  isOpenSession,
  isPinnedToday,
  isTodays,
  layLanes,
  minutesTaken,
  myDayLayout,
  needsOf,
  nextUp,
  pushOut,
  quarterRows,
  readDuration,
  rowsOf,
  runningNeeds,
  sessionDay,
  sessionNeeds,
  slotOf,
  snapDrop,
  spanNow,
  STACK_W,
  TIGHT_W,
  todayBlocks,
  usualStop,
  withDayPin,
  wouldFit,
  type DaySession,
  type DaySpan,
  type DayTask,
  type HourItem,
} from '../src/myday-page';
import { shapeFixture } from './util/shape-fixture';

const TODAY = '2026-12-21'; // a Monday
const NY = 'America/New_York';
const { ids } = shapeFixture();
const node = (id: string, extra: Partial<Node> = {}): Node => ({ ...ids.t2, id, title: id, due_date: null, estimate_minutes: null, habit_id: null, attributes: {}, ...extra });
const span = (from: number, to: number, extra: Partial<DaySpan> = {}): DaySpan => ({ id: `s${from}`, from, to, anchored: false, block: {} as AgendaBlock, ...extra });

/** An open task as the page has it. `spans` make it today's, as the Agenda does. */
function day(id: string, { task = {}, spans = [], focus = null, now = 600, ...rest }: Partial<Omit<DayTask, 'task' | 'spans'>> & { task?: Partial<Node>; spans?: DaySpan[]; now?: number } = {}): DayTask {
  const n = node(id, task);
  return {
    id,
    task: n,
    item: null,
    capture: false,
    projectId: 'p',
    projectTitle: 'Project',
    blocked: false,
    blockedBy: '',
    logged: 0,
    left: n.estimate_minutes,
    spans,
    span: spanNow(spans, now),
    allDay: null,
    focus,
    slot: slotOf(spans, focus, now),
    today: isTodays(n, TODAY, spans.length > 0 || focus !== null),
    late: 0,
    pinned: isPinnedToday(n),
    ...rest,
  };
}
const mapOf = (...tasks: DayTask[]) => new Map(tasks.map((t) => [t.id, t]));
const names = (tasks: readonly DayTask[]) => tasks.map((t) => t.id);

describe('the room there is', () => {
  it('puts the hours beside the tasks, tighter, then under them', () => {
    expect(myDayLayout(0)).toEqual({ stacked: false, className: '' }); // not measured yet
    expect(myDayLayout(TIGHT_W)).toEqual({ stacked: false, className: '' });
    expect(myDayLayout(TIGHT_W - 1).className).toBe(' px-dy--tight');
    expect(myDayLayout(STACK_W - 1)).toEqual({ stacked: true, className: ' px-dy--stack' });
  });
});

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
        block('call', 11.5, 30),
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
    expect(b.taken.map((t) => [t.id, t.rest])).toEqual([['rest', true], ['call', false], ['party', false]]);
    expect(b.suggested.map((s) => s.taskId)).toEqual(['t2']);
  });
  it('counts the block on now or next, else the last', () => {
    const own = [span(540, 570), span(960, 1020)];
    expect(spanNow(own, 550)!.from).toBe(540);
    expect(spanNow(own, 600)!.from).toBe(960);
    expect(spanNow(own, 1100)!.from).toBe(960);
    expect(spanNow([], 600)).toBeNull();
  });
});

describe('the lists', () => {
  const lists = buildMyDayLists({ available: [], blocked: [], running: new Set(), tree: buildTreeIndex([]), edges: buildEdgeIndex([]), today: TODAY });
  it('orders the day by the clock, then pinned, due soonest, newest, blocked last', () => {
    const all = mapOf(
      day('free', { task: { due_date: TODAY } }),
      day('late', { task: { due_date: '2026-12-18' }, late: 3 }),
      day('held', { task: { due_date: '2026-12-18' }, blocked: true }),
      day('pinned', { task: { due_date: TODAY, attributes: { pinned: true } } }),
      day('four', { spans: [span(960, 1020)] }),
      day('eleven', { spans: [span(660, 680)] }),
      day('other', { task: { due_date: '2026-12-30' } }),
    );
    expect(names(rowsOf('today', all, lists))).toEqual(['eleven', 'four', 'pinned', 'late', 'free', 'held']);
    expect(names([...all.values()].sort(byTheDay)).slice(0, 2)).toEqual(['eleven', 'four']);
    expect(names(rowsOf('available', all, lists))).toEqual(['pinned', 'late', 'free', 'other', 'eleven', 'four'].filter((n) => all.has(n)));
    expect(names(rowsOf('overdue', all, lists))).toEqual(['late']);
    expect(names(rowsOf('blocked', all, lists))).toEqual(['held']);
  });
  it('knows its own names', () => {
    expect(isDayListKey('today')).toBe(true);
    expect(isDayListKey('bottlenecks')).toBe(true);
    expect(isDayListKey('toString')).toBe(false);
    expect(isDayListKey(null)).toBe(false);
  });
  it('says what fits only of tasks that say how long they take', () => {
    expect(fitsIn(day('a', { task: { estimate_minutes: 15 } }), 15)).toBe(true);
    expect(fitsIn(day('a', { task: { estimate_minutes: 20 } }), 15)).toBe(false);
    expect(fitsIn(day('a'), 120)).toBe(false);
  });
});

describe('whether the day fits', () => {
  it('counts overlapping events once, and only between now and the end', () => {
    expect(minutesTaken([{ from: 690, to: 720 }, { from: 700, to: 740 }, { from: 1100, to: 1200 }], 600, 1110)).toBe(60);
    expect(minutesTaken([{ from: 500, to: 620 }], 600, 1110)).toBe(20);
  });
  it('needs the rest of a task’s blocks where it has a time, else what is left of its estimate', () => {
    expect(needsOf(day('a', { task: { estimate_minutes: 240 }, spans: [span(700, 760)] }), 600)).toBe(60);
    expect(needsOf(day('a', { spans: [span(580, 640)] }), 600)).toBe(40); // it is on now
    expect(needsOf(day('a', { task: { estimate_minutes: 60 }, left: 40 }), 600)).toBe(40);
    expect(needsOf(day('a', { task: { estimate_minutes: 45 }, spans: [span(500, 530)] }), 600)).toBe(45); // its hour went by
    expect(needsOf(day('a', { spans: [span(500, 530)] }), 600)).toBe(30);
    expect(needsOf(day('a'), 600)).toBe(0);
  });
  it('a running task needs what is left of it, or of the block it is in', () => {
    expect(runningNeeds(day('a', { task: { estimate_minutes: 45 }, left: 16 }), 642)).toBe(16);
    expect(runningNeeds(day('a', { spans: [span(615, 660)] }), 642)).toBe(18);
    expect(runningNeeds(day('a'), 642)).toBe(0);
  });
  it('sets the work against the free time before the stop', () => {
    expect(dayFit(240, [{ from: 690, to: 720 }], 642, 1110)).toEqual({ todo: 240, free: 438, spare: 198 });
    expect(dayFit(30, [], 1200, 1110)).toEqual({ todo: 30, free: 0, spare: -30 }); // past the stop nothing is free
  });
  it('pushes out what is due the latest and just big enough', () => {
    const rows = [
      day('late', { task: { due_date: '2026-12-18', estimate_minutes: 90 }, late: 3 }),
      day('today', { task: { due_date: TODAY, estimate_minutes: 60 } }),
      day('friday', { task: { due_date: '2026-12-25', estimate_minutes: 60, attributes: { my_day: TODAY } } }),
      day('small', { task: { due_date: '2026-12-30', estimate_minutes: 10, attributes: { my_day: TODAY } } }),
      day('fixed', { task: { due_date: '2027-01-30' }, spans: [span(700, 800, { anchored: true })] }),
      day('habit', { task: { due_date: TODAY, estimate_minutes: 120, habit_id: 'h' } }),
    ];
    expect(pushOut(rows, 45, 600)!.id).toBe('friday');
    expect(pushOut(rows, 5, 600)!.id).toBe('small');
    expect(pushOut(rows, 300, 600)!.id).toBe('friday'); // nothing is big enough: the biggest there is
    expect(pushOut([rows[0]!], 10, 600)).toBeNull();
  });
  it('offers a few tasks that are not today’s and would still fit', () => {
    const all = mapOf(
      day('today', { task: { due_date: TODAY, estimate_minutes: 10 } }),
      ...[10, 20, 30, 40, 50].map((m, i) => day(`t${m}`, { task: { estimate_minutes: m, due_date: `2026-12-2${4 + i}` } })),
      day('long', { task: { estimate_minutes: 500 } }),
      day('held', { task: { estimate_minutes: 10 }, blocked: true }),
      day('unknown'),
      day('putoff', { task: { estimate_minutes: 10, due_date: '2026-12-22', attributes: { my_day: '2026-12-22' } } }),
    );
    expect(names(wouldFit(all, 60))).toEqual(['t10', 't20', 't30', 't40']);
    expect(names(wouldFit(all, 22))).toEqual(['t10', 't20']);
    expect(wouldFit(all, 4)).toEqual([]);
  });
});

describe('what is next', () => {
  it('is the next thing with a time, else the first that can be started', () => {
    const rows = [day('missed', { spans: [span(500, 530)] }), day('soon', { spans: [span(660, 680)] }), day('free', { task: { due_date: TODAY } })];
    expect(nextUp(rows, 600)!.id).toBe('soon');
    expect(nextUp([rows[0]!, rows[2]!], 600)!.id).toBe('missed');
    expect(nextUp([day('held', { blocked: true }), day('capture', { capture: true }), rows[2]!], 600)!.id).toBe('free');
    expect(nextUp([], 600)).toBeNull();
  });
});

describe('the hours', () => {
  const clock = dayClock(TODAY, NY, 4);
  const item = (from: number, to: number, extra: Partial<HourItem> = {}): HourItem => ({ key: `i${from}-${to}`, kind: 'event', title: 'x', from, to, minutes: to - from, ...extra });
  it('start at the hour it is, reach a little past the stop, and hold every block', () => {
    expect(hoursRange({ now: 642, stop: 1110, clock, items: [] })).toEqual({ from: 600, to: 1140 });
    expect(hoursRange({ now: 642, stop: 1110, clock, items: [item(1200, 1290)] }).to).toBe(1290);
    // a night's sleep on the Agenda does not squeeze the day: midnight is far enough
    expect(hoursRange({ now: 642, stop: 1110, clock, items: [item(23 * 60, 31 * 60)] }).to).toBe(24 * 60);
    // a timer running since a while shows an hour of itself at most; this morning, on request
    expect(hoursRange({ now: 642, stop: 1110, clock, items: [], runFrom: 400 }).from).toBe(540);
    expect(hoursRange({ now: 642, stop: 1110, clock, items: [], early: 480 }).from).toBe(480);
    // late: never less than two hours, and no further than the day goes
    expect(hoursRange({ now: 1700, stop: 1110, clock, items: [] })).toEqual({ from: 1560, to: 1680 });
  });
  it('lays overlapping ones side by side, and the rest full width', () => {
    const laid = layLanes([item(600, 660), item(630, 690), item(640, 650), item(690, 720)]);
    expect(laid.map((l) => [l.from, l.lane, l.lanes])).toEqual([[600, 0, 3], [630, 1, 3], [640, 2, 3], [690, 0, 1]]);
  });
  it('names the free stretches between now and the stop', () => {
    expect(gapsOf([item(500, 610), item(660, 680), item(685, 720)], 600, 1110)).toEqual([{ from: 610, to: 660 }, { from: 720, to: 1110 }]);
    expect(gapsOf([item(1100, 1300)], 600, 1110)).toEqual([{ from: 600, to: 1100 }]);
    expect(gapsOf([], 1200, 1110)).toEqual([]);
  });
  it('drops on five minutes, never before now', () => {
    const range = { from: 600, to: 1140 };
    expect(snapDrop(662, 642, range)).toBe(660);
    expect(snapDrop(610, 642, range)).toBe(645);
    expect(snapDrop(1139, 642, range)).toBe(1130);
  });
  it('stops where the reserved hours begin, unless told otherwise', () => {
    expect(usualStop([{ start: 20 * 60, end: 8 * 60 }])).toBe(20 * 60);
    expect(usualStop([{ start: 18 * 60 + 30, end: 8 * 60 }])).toBe(18 * 60 + 30);
    expect(usualStop([])).toBe(24 * 60);
    expect(usualStop([{ start: 0, end: 1440 }])).toBe(20 * 60); // no free hour at all
  });
  it('offers quarter hours, an hour to a row', () => {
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
  const pool = (...tasks: string[]) => tasks.map((x) => ({ id: x.replace('!', ''), title: x, done: x.endsWith('!') }));
  const session = (from: number, to: number, tasks: string[], id = `f${from}`): DaySession => ({ block: { id, title: 'Focus time' } as AgendaBlock, span: span(from, to, { id }), tasks: pool(...tasks) });
  const pooled = (id: string, s: DaySession, task: Partial<Node> = {}, spans: DaySpan[] = []) => day(id, { task, spans, focus: focusOf([s], id, 600) });

  it('is work, not taken time', () => {
    const clock = dayClock(TODAY, NY, 4);
    const at = (id: string, extra: object) => ({ id, taskId: null, title: id, blockKind: 'timeblock', status: 'committed', superseded: false, allDay: false, startsAt: NOON, endsAt: NOON + HOUR, ...extra }) as unknown as AgendaBlock;
    const blocks = [
      at('later', { focusTasks: pool('b'), startsAt: NOON + 2 * HOUR, endsAt: NOON + 3 * HOUR }),
      at('call', {}),
      at('focus', { focusTasks: pool('a', 'b') }),
      at('all day', { focusTasks: pool('c'), allDay: true, startsAt: NOON - 12 * HOUR, endsAt: NOON + 12 * HOUR }),
      at('tomorrow', { focusTasks: pool('d'), startsAt: NOON + 24 * HOUR, endsAt: NOON + 25 * HOUR }),
    ];
    const today = todayBlocks(blocks, clock, 4, 600);
    expect(today.taken.map((x) => x.id)).toEqual(['call']);
    expect(today.focus.map((s) => [s.block.id, s.span?.from])).toEqual([['focus', 720], ['later', 840], ['all day', undefined]]);
    // of two sessions the one that counts is on now or next, else the last
    expect(focusOf(today.focus, 'b', 700)!.session.block.id).toBe('focus');
    expect(focusOf(today.focus, 'b', 790)!.session.block.id).toBe('later');
    expect(focusOf(today.focus, 'b', 1000)!.session.block.id).toBe('later');
    expect(focusOf(today.focus, 'c', 700)!.session.span).toBeNull();
    expect(focusOf(today.focus, 'x', 700)).toBeNull();
  });

  it('puts its tasks in the day at its hour, as they were pooled, and starts with the first', () => {
    const s = session(660, 780, ['z', 'a', 'm']);
    const rows = [pooled('a', s, { due_date: TODAY }), pooled('m', s), pooled('z', s), day('early', { spans: [span(630, 645)] }), day('same', { spans: [span(660, 690)] }), day('loose', { task: { due_date: TODAY } })].sort(byTheDay);
    expect(names(rows)).toEqual(['early', 'same', 'z', 'a', 'm', 'loose']);
    expect(rows.every((t) => t.today)).toBe(true);
    expect(nextUp(rows, 700)!.id).toBe('z'); // 'same' and 'early' are over
  });

  it('counts its stretch once, whatever its tasks are estimated at', () => {
    const s = session(660, 780, ['a', 'b']);
    const a = pooled('a', s, { estimate_minutes: 90 });
    const b = pooled('b', s);
    expect([needsOf(a, 600), needsOf(b, 600), sessionNeeds(s, [], 600)]).toEqual([0, 0, 120]);
    expect(sessionNeeds(s, [], 720)).toBe(60); // it is on now
    // gone by, what was not done still takes its time
    expect([needsOf(a, 800), sessionNeeds(s, [], 800)]).toEqual([90, 0]);
    // one with an hour of its own takes that besides
    expect(needsOf(pooled('a', s, {}, [span(900, 930)]), 600)).toBe(30);
    // moving one to tomorrow frees nothing, so none is offered for it
    expect(pushOut([a, b], 30, 600)).toBeNull();
  });

  it('gives its time back once all is done, and lets what runs count for itself', () => {
    const open = session(660, 780, ['a', 'b']);
    const a = pooled('a', open, { estimate_minutes: 30 });
    expect(runningNeeds(a, 700)).toBe(30);
    expect(sessionNeeds(open, [a], 700)).toBe(50); // 80 left, 30 of it running
    expect(runningNeeds(pooled('b', open), 700)).toBe(80); // no estimate: the rest of the session
    expect(isOpenSession(session(660, 780, ['a!', 'b!']), [])).toBe(false);
    expect(sessionNeeds(session(660, 780, ['a!', 'b!']), [], 600)).toBe(0);
    expect(sessionNeeds(session(660, 780, ['a', 'b!']), [a], 600)).toBe(0);
    // nothing pooled yet: the time is still set aside
    expect(sessionNeeds(session(660, 780, []), [], 600)).toBe(120);
  });
});