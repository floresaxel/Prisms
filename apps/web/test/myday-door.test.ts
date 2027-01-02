/** The itinerary's rules (src/myday-door.ts): its stops, the free time, where a task goes, the hours. */
import { buildEdgeIndex, buildTreeIndex } from '@prisms/core';
import type { AgendaBlock } from '@prisms/ui';
import { describe, expect, it } from 'vitest';

import {
  aheadOf,
  BOTH_W,
  couldRows,
  dayHours,
  doorLayout,
  draftAt,
  estimateFromNow,
  firstOf,
  fitsGap,
  freeGaps,
  fullness,
  inLanes,
  landAt,
  lastsUntil,
  miniHours,
  minutesIn,
  missedOf,
  moveTo,
  proposeAt,
  runSpan,
  sizeTo,
  slotFor,
  STACK_W,
  stopsOf,
  takesOf,
  whereOf,
  withSide,
  type DayStop,
} from '../src/myday-door';
import { buildMyDayLists } from '../src/myday-lists';
import { dayClock, focusOf, type DaySession, type DaySpan, type DayTask } from '../src/myday-page';
import { dayTask as day, mapOf, names, node, NY, span, TODAY } from './util/day-task';

const NOW = 642; // 10:42
const STOP = 1110; // 18:30
const SPOT = { lat: 45.68, lon: -111.04, label: 'Bozeman' };

const session = (from: number, to: number, tasks: string[], id = `f${from}`): DaySession => ({ block: { id, title: 'Focus time' } as AgendaBlock, span: span(from, to, { id }), tasks: tasks.map((x) => ({ id: x.replace('!', ''), title: x, done: x.endsWith('!') })) });
const event = (from: number, to: number, extra: Partial<DaySpan> = {}, rest = false) => ({ rest, span: span(from, to, { id: `e${from}`, block: { id: `e${from}`, title: 'Call', place: null } as unknown as AgendaBlock, ...extra }) });
const stops = (tasks: DayTask[], focus: DaySession[] = [], events: ReturnType<typeof event>[] = [], running: string[] = []): DayStop[] => stopsOf({ all: mapOf(...tasks), blocks: { focus }, events, running: new Set(running), hexOf: () => null, hexOfBlock: () => null });
const brief = (l: readonly DayStop[]) => l.map((s) => [s.id, s.kind]);

describe('the two sides', () => {
  it('have room together from a width on; below it, one folds as the other opens', () => {
    expect(doorLayout(0)).toEqual({ stacked: false, tight: false }); // not measured yet
    expect(doorLayout(BOTH_W)).toEqual({ stacked: false, tight: false });
    expect(doorLayout(BOTH_W - 1)).toEqual({ stacked: false, tight: true });
    expect(doorLayout(STACK_W - 1)).toEqual({ stacked: true, tight: false }); // one column: both can be open
    const open = { day: true, could: false };
    expect(withSide(open, 'could', true, false)).toEqual({ day: true, could: true });
    expect(withSide(open, 'could', true, true)).toEqual({ day: false, could: true });
    expect(withSide(open, 'day', false, true)).toEqual({ day: false, could: false });
  });
});

describe('the stops', () => {
  it('are what has a time today, in order; focus time is one, with its tasks in it', () => {
    const f = session(990, 1065, ['x', 'y!']);
    const l = stops([day('a', { spans: [span(660, 680), span(840, 870)] }), day('x', { focus: focusOf([f], 'x', NOW) }), day('loose')], [f], [event(690, 720, { anchored: true }), event(600, 615, {}, true)]);
    expect(brief(l)).toEqual([['e600', 'rest'], ['s660', 'task'], ['e690', 'event'], ['s840', 'task'], ['f990', 'focus']]);
    expect(l.map((s) => s.fixed)).toEqual([false, false, true, false, false]);
    expect(l.at(-1)).toMatchObject({ open: ['x'], title: 'Focus time' });
  });
  it('leave out focus time that is finished, or of which all that is left is running', () => {
    expect(stops([], [session(660, 720, ['a!', 'b!'])])).toEqual([]);
    expect(stops([], [session(660, 720, ['a', 'b!'])], [], ['a'])).toEqual([]);
    expect(brief(stops([], [session(660, 720, ['a', 'b'])], [], ['a']))).toEqual([['f660', 'focus']]);
    expect(brief(stops([], [session(660, 720, [])]))).toEqual([['f660', 'focus']]); // nothing pooled yet: the time is still set aside
  });
  it('are missed once their time went by, unless the task has another to come', () => {
    const l = stops([day('gone', { spans: [span(500, 530), span(560, 590)], now: NOW }), day('again', { spans: [span(500, 530), span(700, 730)], now: NOW }), day('on', { spans: [span(630, 660)], now: NOW })], [], [event(540, 600)]);
    expect(missedOf(l, NOW).map((s) => s.id)).toEqual(['s560']); // one row for a task, its last
    expect(aheadOf(l, NOW).map((s) => s.from)).toEqual([630, 700]);
    expect(firstOf(aheadOf(l, NOW), NOW)!.from).toBe(700); // the next to come, not the one that is on
    expect(firstOf(aheadOf(l, 720), 720)!.from).toBe(700); // with none to come, that one
    expect(firstOf([], NOW)).toBeNull();
    expect(lastsUntil(aheadOf(l, NOW))).toBe(730);
  });
  it('know where they are: a task by its own place, an event by its block’s', () => {
    expect(whereOf(node('a'))).toBeNull();
    expect(whereOf(node('a', { attributes: { location: 'at Sam’s' } }))).toEqual({ label: 'at Sam’s', spot: null }); // only ever typed
    expect(whereOf(node('a', { attributes: { location: 'Bozeman', place: SPOT } }))).toEqual({ label: 'Bozeman', spot: SPOT });
    // typed over since: the spot is another place’s
    expect(whereOf(node('a', { attributes: { location: 'Helena', place: SPOT } }))).toEqual({ label: 'Helena', spot: null });
    const [s] = stops([], [], [event(700, 760, { block: { id: 'b', title: 'Seminar', place: SPOT } as unknown as AgendaBlock })]);
    expect(s!.where).toEqual({ label: 'Bozeman', spot: SPOT });
  });
});

describe('the door', () => {
  it('fills with the task’s own time, or toward the next fixed thing when it has none', () => {
    expect(fullness({ estimate: 60, worked: 15, from: 600, now: NOW, until: 690 })).toBe(0.25);
    expect(fullness({ estimate: 30, worked: 45, from: 600, now: NOW, until: 690 })).toBe(1);
    expect(fullness({ estimate: null, worked: 45, from: 600, now: 645, until: 690 })).toBe(0.5);
    expect(fullness({ estimate: null, worked: 0, from: 690, now: 690, until: 690 })).toBe(0);
  });
  it('gives a task with no time some from now on, on the five minutes', () => {
    expect(estimateFromNow(18.5, 15)).toBe(35);
    expect(estimateFromNow(0, 30)).toBe(30);
  });
  it('a running task is on the hours to when its time is up', () => {
    expect(runSpan(day('a', { left: 16 }), 613, NOW)).toEqual({ from: 613, to: 658 });
    expect(runSpan(day('a'), 613, NOW)).toEqual({ from: 613, to: 645 }); // no time set: to now, and a little
  });
});

describe('the free time', () => {
  it('is what nothing takes between now and the stop, from the next five minutes', () => {
    const taken = [{ from: 613, to: 658 }, { from: 690, to: 720 }, { from: 700, to: 760 }, { from: 500, to: 600 }];
    const free = freeGaps(taken, NOW, STOP, 5);
    expect(free).toEqual([{ from: 660, to: 690 }, { from: 760, to: STOP }]);
    expect(minutesIn(free)).toBe(380);
    expect(freeGaps(taken, NOW, STOP, 60)).toEqual([{ from: 760, to: STOP }]);
    expect(freeGaps([], 1200, STOP, 5)).toEqual([]); // past the stop nothing is free
    expect(freeGaps([{ from: 1100, to: 1300 }], 1000, STOP, 5)).toEqual([{ from: 1000, to: 1100 }]);
  });
  it('a task takes what is left of it, half an hour when it has no time set', () => {
    expect(takesOf({ left: null })).toBe(30);
    expect(takesOf({ left: 22 })).toBe(25);
    expect(takesOf({ left: 0 })).toBe(10);
  });
  it('a task goes in the first gap that holds it', () => {
    const gaps = [{ from: 660, to: 690 }, { from: 760, to: 1110 }];
    expect(slotFor({ left: 30 }, gaps)).toBe(660);
    expect(slotFor({ left: null }, gaps)).toBe(660);
    expect(slotFor({ left: 31 }, gaps)).toBe(760);
    expect(slotFor({ left: 400 }, gaps)).toBeNull();
  });
  it('one with a place to go to waits for a dry and calm gap, if there is one', () => {
    const gaps = [{ from: 660, to: 690 }, { from: 760, to: 1110 }];
    expect(slotFor({ left: 20 }, gaps, (from) => from > 700)).toBe(760);
    expect(slotFor({ left: 20 }, gaps, () => false)).toBe(660); // none is: the first will do
  });
  it('the header proposes the first gap with room, else the longest', () => {
    const gaps = [{ from: 660, to: 690 }, { from: 760, to: 805 }];
    expect(proposeAt(gaps, 30, NOW)).toEqual({ from: 660, to: 690 });
    expect(proposeAt(gaps, 60, NOW)).toEqual({ from: 760, to: 805 });
    expect(proposeAt([], 60, NOW)).toEqual({ from: 645, to: 705 });
  });
});

describe('what could be added', () => {
  const lists = buildMyDayLists({ available: [], blocked: [], running: new Set(), tree: buildTreeIndex([]), edges: buildEdgeIndex([]), today: TODAY });
  const all = mapOf(
    day('due', { task: { due_date: TODAY, estimate_minutes: 15 } }),
    day('late', { task: { due_date: '2026-12-18', estimate_minutes: 90 }, late: 3 }),
    day('planned', { task: { due_date: TODAY }, spans: [span(700, 730)] }),
    day('missed', { task: { due_date: TODAY }, spans: [span(500, 530)] }),
    day('held', { task: { due_date: TODAY }, blocked: true }),
    day('someday'),
  );
  it('is not what is on the day already, nor what waits on something else', () => {
    expect(names(couldRows('today', all, lists))).toEqual(['late', 'due']);
    expect(names(couldRows('available', all, lists))).toEqual(['late', 'due', 'someday']);
    expect(names(couldRows('overdue', all, lists))).toEqual(['late']);
    expect(names(couldRows('blocked', all, lists))).toEqual(['held']);
  });
  it('fits a gap whatever list it is in', () => {
    expect(names(fitsGap(all, { from: 660, to: 690 }))).toEqual(['due', 'someday']);
    expect(names(fitsGap(all, { from: 660, to: 760 }))).toEqual(['late', 'due', 'someday']);
  });
});

describe('the hours', () => {
  const clock = dayClock(TODAY, NY, 4);
  const hours = { from: 420, to: 1380 };
  it('go from 7 to 23, and as far either way as the day needs', () => {
    expect(dayHours({ clock, now: NOW, stop: STOP, spans: [] })).toEqual(hours);
    expect(dayHours({ clock, now: 1350, stop: STOP, spans: [{ from: 345, to: 400 }] })).toEqual({ from: 300, to: 1440 });
    // never outside the day itself: it turns over at 4
    expect(dayHours({ clock, now: 250, stop: STOP, spans: [{ from: 1380, to: 1860 }] })).toEqual({ from: 240, to: 1680 });
  });
  it('the strip shows them from now to the stop, and as far as is planned', () => {
    expect(miniHours(NOW, STOP, [])).toEqual({ from: 600, to: 1130 });
    expect(miniHours(NOW, STOP, [{ from: 1200, to: 1290 }]).to).toBe(1300);
    expect(miniHours(1100, 660, [])).toEqual({ from: 1080, to: 1320 }); // four hours at least
  });
  it('lay overlapping ones side by side, and the rest full width', () => {
    const laid = inLanes([{ from: 600, to: 660 }, { from: 630, to: 690 }, { from: 640, to: 650 }, { from: 690, to: 720 }]);
    expect(laid.map((l) => [l.from, l.lane, l.lanes])).toEqual([[600, 0, 3], [630, 1, 3], [640, 2, 3], [690, 0, 1]]);
  });
  it('take a drop on five minutes, never before now', () => {
    expect(landAt(662, NOW, hours)).toBe(660);
    expect(landAt(610, NOW, hours)).toBe(645);
    expect(landAt(1379, NOW, hours)).toBe(1370);
    expect(moveTo(610, 630, NOW, hours)).toBe(630); // one that is on already may stay where it is
    expect(moveTo(610, 700, NOW, hours)).toBe(645);
    expect(sizeTo(652, 645, hours)).toBe(655); // ten minutes at least
    expect(sizeTo(2000, 645, hours)).toBe(1380);
  });
  it('a press on them takes half an hour from the quarter pressed', () => {
    expect(draftAt(671, NOW, hours)).toEqual({ from: 660, to: 690 });
    expect(draftAt(636, NOW, hours)).toEqual({ from: 645, to: 675 }); // a little before now is now
    expect(draftAt(600, NOW, hours)).toBeNull();
    expect(draftAt(1375, NOW, hours)).toBeNull();
  });
});
