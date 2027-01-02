/**
 * Saved plans for the Agenda (model/agenda-plans.ts): what using a plan would do to
 * the week, worked out from the calendar as it is now. The week is the mockup's:
 * Mon 11 – Sun 17 January 2027, on Wednesday at 14:40, with two tasks missed.
 */
import { epochMillisToIso, isoToEpochMillis, localInstant, type Instant } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import type { AgendaBlock, AgendaEntry, AgendaTask } from '../src/index';
import {
  calendarSlots,
  catches,
  daysLeft,
  firstFree,
  followed,
  followedOn,
  leftOver,
  missedTasks,
  nextLetter,
  planSummary,
  plansInUse,
  planUse,
  planWorld,
  projectCalendar,
  projectPlan,
  startSlots,
  withTaskAt,
  type AgendaPlan,
  type PlanWorld,
  type PlanSlot,
} from '../src/model/agenda-plans';

const TZ = 'UTC';
const WEEK = ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16', '2027-01-17'];
const [MON, TUE, WED, THU, FRI, SAT] = WEEK as [string, string, string, string, string, string, string];

/** "WED 9:30" style times, so a test reads like the mockup's lists. */
const at = (date: string, clock: string): Instant => {
  const [h, m] = clock.split(':').map(Number) as [number, number];
  return localInstant(date, 0, TZ, h * 60 + m);
};
const show = (t: number): string => new Date(t).toISOString().slice(5, 16).replace('T', ' ').replace('01-', '');
const NOW = at(WED, '14:40');

const block = (id: string, taskId: string | null, date: string, from: string, to: string, over: Partial<AgendaBlock> = {}): AgendaBlock => ({
  id,
  taskId,
  blockKind: taskId === null ? 'timeblock' : 'task',
  title: `T ${taskId ?? id}`,
  note: '',
  blocksOthers: false,
  plannedMinutes: null,
  allDay: false,
  startsAt: at(date, from),
  endsAt: at(date, to),
  status: 'committed',
  anchored: false,
  justified: true,
  suggestionReason: null,
  superseded: false,
  provenance: { source_kind: 'user', source_id: null, source_detail: {}, created_by_command_id: null, last_modified_by_command_id: null },
  ...over,
});

const open = (...ids: string[]): AgendaTask[] =>
  ids.map((id) => ({ task: { id, title: `T ${id}`, description: '' } as AgendaTask['task'], schedulable: { id, estimateMinutes: 60 }, estimated: true, scheduled: true, kind: 'task' }));

const world = (blocks: AgendaBlock[], tasks: AgendaTask[], over: Partial<Parameters<typeof planWorld>[0]> = {}): PlanWorld =>
  planWorld({ blocks, tasks, entries: [], logged: new Map(), running: new Set(), now: NOW, tz: TZ, days: WEEK, windows: [{ id: 'day', startMinute: 9 * 60, endMinute: 19 * 60 }], snapMin: 15, ...over });

const slot = (task: string, date: string, from: string, minutes: number, blockId: string | null = `b-${task}`, over: Partial<PlanSlot> = {}): PlanSlot => ({ task_id: task, block_id: blockId, starts_at: epochMillisToIso(at(date, from)), minutes, ...over });
const plan = (letter: string, slots: PlanSlot[], over: Partial<AgendaPlan> = {}): AgendaPlan => ({ id: `plan-${letter}`, letter, name: `Plan ${letter}`, dates: WEEK, activeOn: [], slots, sortOrder: `a${letter}`, ...over });

const DONE = block('b-done', 'done', TUE, '9:30', '11:00');
const MISSED = block('b-sets', 'sets', TUE, '13:00', '14:30');
const LIVE = block('b-notes', 'notes', WED, '14:30', '15:30');
const RUN = block('b-run', 'run', WED, '18:00', '18:45');
const QA = block('b-qa', 'qa', THU, '9:30', '11:00');
const DENTIST = block('b-dentist', null, THU, '15:00', '15:45', { anchored: true });
const BASE = [DONE, MISSED, LIVE, RUN, QA, DENTIST];
const OPEN = open('sets', 'notes', 'run', 'qa');

const placedAt = (p: { placed: readonly { key: string; startsAt: number }[] }): Record<string, string> => Object.fromEntries(p.placed.map((x) => [x.key, show(x.startsAt)]));

describe('the week as it is', () => {
  it('tells done, missed, under way and still to come apart', () => {
    const w = world(BASE, OPEN);
    expect(Object.fromEntries(w.tasks.map((t) => [t.block.id, t.state]))).toEqual({ 'b-done': 'done', 'b-sets': 'missed', 'b-notes': 'live', 'b-run': 'next', 'b-qa': 'next' });
    expect(missedTasks(w).map((b) => b.id)).toEqual(['b-sets']);
    expect(projectCalendar(w).moved).toEqual([]);
  });

  it('an earlier session that was worked on is not missed while the task has time ahead', () => {
    const second = block('b-sets2', 'sets', FRI, '9:00', '10:00');
    const log: AgendaEntry = { id: 'e', taskId: 'sets', title: '', startsAt: at(TUE, '13:05'), endsAt: at(TUE, '14:00') };
    expect(missedTasks(world([MISSED, second], OPEN, { entries: [log] }))).toEqual([]);
    // never touched: it was missed
    expect(missedTasks(world([MISSED, second], OPEN)).map((b) => b.id)).toEqual(['b-sets']);
  });

  it('a block whose time ran out is still under way while its clock runs', () => {
    const late = block('b-late', 'qa', WED, '13:00', '14:00');
    expect(world([late], OPEN, { running: new Set(['qa']) }).tasks[0]!.state).toBe('live');
    expect(world([late], OPEN).tasks[0]!.state).toBe('missed');
  });

  it('suggestions, all-day items and anchored tasks are not a plan’s to arrange', () => {
    const w = world([block('s', 'qa', THU, '9:00', '10:00', { status: 'suggested' }), block('a', 'qa', THU, '0:00', '23:59', { allDay: true }), block('x', 'run', THU, '9:00', '10:00', { anchored: true })], OPEN);
    expect(w.tasks).toEqual([]);
    expect(w.fixed).toHaveLength(1);
  });
});

describe('days off', () => {
  it('a blocking all-day timeblock takes every day it runs over', () => {
    const off = block('trip', null, THU, '0:00', '0:00', { allDay: true, blocksOthers: true, endsAt: at(SAT, '24:00') });
    expect([...world([off], OPEN).off]).toEqual([THU, FRI, SAT]);
  });
});

describe('what using a plan would do', () => {
  it('keeps a time still ahead, and moves a time that has passed to the next free one', () => {
    const w = world(BASE, OPEN);
    const p = projectPlan(w, plan('B', [slot('sets', WED, '13:00', 90), slot('run', THU, '17:00', 45), slot('qa', FRI, '9:30', 90)]));
    expect(placedAt(p)).toMatchObject({ 'b-sets': '13 15:30', 'b-run': '14 17:00', 'b-qa': '15 09:30' });
    expect(catches(w, p)).toBe(1);
    expect(planSummary(w, p)).toBe('Catches 1 missed · 3 move');
  });

  it('puts the tasks whose time has passed in the plan’s own order', () => {
    const w = world([MISSED, block('b-qa', 'qa', TUE, '9:00', '10:00')], OPEN);
    const order = (slots: PlanSlot[]) => projectPlan(w, plan('B', slots)).moved.map((x) => x.key);
    expect(order([slot('sets', MON, '9:00', 90), slot('qa', MON, '11:00', 60)])).toEqual(['b-sets', 'b-qa']);
    expect(order([slot('qa', MON, '9:00', 60), slot('sets', MON, '11:00', 90)])).toEqual(['b-qa', 'b-sets']);
  });

  it('never moves what is done, under way or anchored, and steps round it', () => {
    const w = world(BASE, OPEN);
    // B wants the task under way tomorrow, and the QA on top of the dentist
    const p = projectPlan(w, plan('B', [slot('notes', THU, '9:30', 60), slot('qa', THU, '15:00', 90), slot('sets', FRI, '9:30', 90), slot('run', FRI, '17:00', 45)]));
    expect(placedAt(p)).toMatchObject({ 'b-done': '12 09:30', 'b-notes': '13 14:30' });
    expect(show(p.placed.find((x) => x.key === 'b-qa')!.startsAt)).toBe('13 15:30'); // the next free time, not over the dentist
    expect(p.moved.map((x) => x.key)).not.toContain('b-notes');
  });

  it('a task the plan has no place for goes back to To schedule', () => {
    const w = world(BASE, OPEN);
    const p = projectPlan(w, plan('B', [slot('sets', FRI, '9:30', 90)]));
    expect(p.out.map((b) => b.id)).toEqual(['b-run', 'b-qa']);
    expect(planSummary(w, p)).toBe('Catches 1 missed · 1 move · 2 unscheduled');
  });

  it('when no free time is left, the task is unscheduled, not squeezed in', () => {
    const w = world([MISSED], OPEN, { now: at('2027-01-17', '18:00') });
    const p = projectPlan(w, plan('B', [slot('sets', WED, '9:00', 90)]));
    expect(p.out.map((b) => b.id)).toEqual(['b-sets']);
    expect(p.unplaced).toEqual([0]);
  });

  it('a plan for one day leaves the other days as they are, and can pull a missed task in', () => {
    const w = world(BASE, OPEN);
    const p = projectPlan(w, plan('C', [slot('qa', THU, '13:00', 90), slot('sets', THU, '9:00', 90)], { dates: [THU] }));
    expect(placedAt(p)).toMatchObject({ 'b-run': '13 18:00', 'b-sets': '14 09:00', 'b-qa': '14 13:00' });
    expect(p.out).toEqual([]);
    // and a week's plan seen for one day only touches that day
    const week = plan('B', [slot('run', FRI, '17:00', 45), slot('qa', THU, '11:00', 90)]);
    expect(placedAt(projectPlan(w, week, [THU]))).toMatchObject({ 'b-run': '13 18:00', 'b-qa': '14 11:00' });
  });

  it('copying the week changes nothing, even where two blocks overlap', () => {
    const twin = block('b-twin', 'run', THU, '10:00', '12:00');
    const w = world([QA, twin, LIVE], OPEN);
    const p = projectPlan(w, plan('B', startSlots(w, 'copy', null)));
    expect(p.moved).toEqual([]);
    expect(planSummary(w, p)).toBe('Nothing moves');
  });

  it('skips a task that is done by now, and adds one that is not on the calendar', () => {
    const w = world([QA], open('qa', 'run'));
    const p = projectPlan(w, plan('B', [slot('gone', FRI, '9:00', 60), slot('run', FRI, '10:00', 45), slot('qa', THU, '9:30', 90)]));
    expect(p.placed.map((x) => x.key)).toEqual(['b-qa', 'new:1']);
    expect(p.moved.map((x) => x.taskId)).toEqual(['run']);
  });

  it('a task moved to another week since comes back for its slot, but is never unscheduled there', () => {
    const away = block('b-run', 'run', '2027-01-20', '9:00', '10:00');
    const w = world([QA, away], OPEN);
    expect(placedAt(projectPlan(w, plan('B', [slot('run', FRI, '10:00', 45), slot('qa', THU, '9:30', 90)])))).toMatchObject({ 'b-run': '15 10:00' });
    const full = world([away], OPEN, { now: at('2027-01-17', '18:30') });
    expect(projectPlan(full, plan('B', [slot('run', FRI, '10:00', 45)])).out).toEqual([]);
  });

  it('two sessions of one task keep to their own times', () => {
    const one = block('b1', 'qa', THU, '9:00', '10:00');
    const two = block('b2', 'qa', FRI, '9:00', '10:00');
    const w = world([one, two], OPEN);
    const p = projectPlan(w, plan('B', [slot('qa', FRI, '15:00', 60, 'b2'), slot('qa', THU, '11:00', 60, 'b1')]));
    expect(placedAt(p)).toEqual({ b1: '14 11:00', b2: '15 15:00' });
    // the blocks it was saved from are gone: matched in order instead
    const again = projectPlan(w, plan('B', [slot('qa', THU, '11:00', 60, 'x'), slot('qa', FRI, '15:00', 60, null)]));
    expect(placedAt(again)).toEqual({ b1: '14 11:00', b2: '15 15:00' });
  });
});

/** Clocked on `task`, and the minutes that makes in all. */
const clocked = (task: string, ...spans: [string, string, string][]): Pick<Parameters<typeof planWorld>[0], 'entries' | 'logged'> => {
  const entries = spans.map(([date, from, to], i): AgendaEntry => ({ id: `e${i}`, taskId: task, title: '', startsAt: at(date, from), endsAt: at(date, to) }));
  return { entries, logged: new Map([[task, entries.reduce((sum, e) => sum + (e.endsAt - e.startsAt) / 60_000, 0)]]) };
};
const estimated = (id: string, minutes: number | null): AgendaTask => {
  const [t] = open(id);
  return minutes === null ? { ...t!, estimated: false } : { ...t!, schedulable: { ...t!.schedulable, estimateMinutes: minutes } };
};
const lengths = (p: { placed: readonly { key: string; startsAt: number; endsAt: number }[] }): Record<string, number> => Object.fromEntries(p.placed.map((x) => [x.key, (x.endsAt - x.startsAt) / 60_000]));

describe('a session that was worked on but did not finish its task', () => {
  // Tuesday 13:00–14:30 was clocked into; plan B has the task on Friday morning
  const B = plan('B', [slot('sets', FRI, '9:30', 90)]);
  const after = (estimate: number | null, ...spans: [string, string, string][]) => world([MISSED], [estimated('sets', estimate)], clocked('sets', ...spans));

  it('stays where it was, and the plan has a second block for the rest', () => {
    const w = after(240, [TUE, '13:00', '14:30']);
    expect(w.tasks[0]!.state).toBe('worked');
    expect(missedTasks(w)).toEqual([]);
    const p = projectPlan(w, B);
    expect(placedAt(p)).toEqual({ 'b-sets': '12 13:00', 'new:0': '15 09:30' });
    expect(lengths(p)).toEqual({ 'b-sets': 90, 'new:0': 90 }); // plenty left: as long as the session was
    expect(p.moved.map((x) => [x.key, x.after?.id])).toEqual([['new:0', 'b-sets']]);
    expect(p.out).toEqual([]);
    expect(planSummary(w, p)).toBe('Continues 1 · 1 move');
  });

  it('is shorter when less than that is left of the estimate, and short when it is used up', () => {
    const length = (estimate: number | null, ...spans: [string, string, string][]) => lengths(projectPlan(after(estimate, ...spans), B))['new:0'];
    expect(length(90, [TUE, '13:00', '13:40'])).toBe(50);
    expect(length(90, [TUE, '13:00', '13:43'])).toBe(50); // 47 left, in steps of 5
    expect(length(90, [TUE, '13:00', '14:25'])).toBe(15); // close to it
    expect(length(60, [TUE, '13:00', '14:30'])).toBe(15); // over it
    expect(length(null, [TUE, '13:00', '14:30'])).toBe(90); // no estimate to go by
    // time logged outside the session counts too
    expect(length(120, [TUE, '13:00', '14:00'], [WED, '9:00', '9:30'])).toBe(30);
  });

  it('takes the next free time once the plan’s own has passed', () => {
    const w = after(90, [TUE, '13:00', '14:00']);
    expect(placedAt(projectPlan(w, plan('B', [slot('sets', TUE, '13:00', 90)])))).toEqual({ 'b-sets': '12 13:00', 'new:0': '13 14:45' });
  });

  it('is not carried on with where the plan leaves the task out', () => {
    const w = after(90, [TUE, '13:00', '14:00']);
    const p = projectPlan(w, plan('B', []));
    expect(placedAt(p)).toEqual({ 'b-sets': '12 13:00' });
    expect(p.out).toEqual([]);
  });

  it('a locked session is carried on from as well', () => {
    const w = world([{ ...MISSED, anchored: true }], [estimated('sets', 120)], clocked('sets', [TUE, '13:00', '14:30']));
    expect(w.left.get('sets')).toMatchObject({ minutes: 30, block: { id: 'b-sets' } });
    expect(startSlots(w, 'left', null).map((s) => [s.task_id, show(isoToEpochMillis(s.starts_at)), s.minutes])).toEqual([['sets', '13 14:45', 30]]);
  });

  it('waits while the clock is still running on the task', () => {
    const w = world([MISSED], [estimated('sets', 120)], { ...clocked('sets', [TUE, '13:00', '14:00']), running: new Set(['sets']) });
    expect(w.left.size).toBe(0);
  });

  it('needs no block of its own once it is pooled in focus time to come', () => {
    const focus = (date: string) => block('f', null, date, '9:00', '11:00', { focusTasks: [{ id: 'sets', title: 'T sets', done: false }] });
    const logged = clocked('sets', [TUE, '13:00', '14:00']);
    expect(world([MISSED, focus(FRI)], [estimated('sets', 90)], logged).left.size).toBe(0);
    expect(world([MISSED, focus(MON)], [estimated('sets', 90)], logged).left.size).toBe(1); // that one is over
  });

  it('a finished task has nothing left', () => {
    const w = world([MISSED], [], clocked('sets', [TUE, '13:00', '14:00']));
    expect(w.tasks[0]!.state).toBe('done');
    expect(w.left.size).toBe(0);
    expect(placedAt(projectPlan(w, B))).toEqual({ 'b-sets': '12 13:00' });
  });

  it('a new plan has the rest in it, as long as what is left', () => {
    const w = world([MISSED, QA], [estimated('sets', 90), ...open('qa')], clocked('sets', [TUE, '13:00', '14:00']));
    expect(startSlots(w, 'left', null).map((s) => [s.task_id, show(isoToEpochMillis(s.starts_at)), s.minutes])).toEqual([['sets', '13 14:45', 30], ['qa', '13 15:15', 90]]);
    const copy = plan('B', startSlots(w, 'copy', null));
    expect(placedAt(projectPlan(w, copy))).toEqual({ 'b-sets': '12 13:00', 'new:0': '13 14:45', 'b-qa': '14 09:30' });
  });

  it('a length given to it in the plan is kept', () => {
    const w = after(90, [TUE, '13:00', '14:00']);
    const p = projectPlan(w, plan('B', [slot('sets', FRI, '9:30', 75, null)]));
    expect(lengths(p)['new:0']).toBe(75);
    expect(p.placed.find((x) => x.key === 'new:0')!.after?.id).toBe('b-sets');
  });

  it('using the plan makes one block, with the session’s note, and the plan then has that one', () => {
    const noted = { ...MISSED, note: 'Chapter 6' };
    const w = world([noted], [estimated('sets', 90)], clocked('sets', [TUE, '13:00', '14:00']));
    const use = planUse(w, [plan('A', calendarSlots(w, null), { activeOn: WEEK }), B], 'plan-B', null, () => 'made')!;
    expect(use.moves).toEqual([]);
    expect(use.removes).toEqual([]);
    expect(use.creates).toHaveLength(1);
    expect(use.creates[0]).toMatchObject({ id: 'made', taskId: 'sets', like: { id: 'b-sets', note: 'Chapter 6' } });
    expect((use.creates[0]!.endsAt - use.creates[0]!.startsAt) / 60_000).toBe(30);
    expect(use.plans.find((p) => p.id === 'plan-B')!.slots).toEqual([slot('sets', FRI, '9:30', 30, 'made', { put_at: epochMillisToIso(at(FRI, '9:30')) })]);
    // back on the calendar: that block is the rest, so no plan adds another
    const made = block('made', 'sets', FRI, '9:30', '10:00', { madeAt: NOW });
    const then = world([noted, made], [estimated('sets', 90)], clocked('sets', [TUE, '13:00', '14:00']));
    expect(then.left.size).toBe(0);
    // plan A had the whole session: coming back to it moves the rest, at the rest's own length
    const back = projectPlan(then, plan('A', [slot('sets', TUE, '13:00', 90)]));
    expect(placedAt(back)).toEqual({ 'b-sets': '12 13:00', made: '13 14:45' });
    expect(lengths(back)).toEqual({ 'b-sets': 90, made: 30 });
  });
});

describe('a task with several blocks', () => {
  const mon = block('s1', 'sets', MON, '9:00', '10:00');
  const tue = block('s2', 'sets', TUE, '9:00', '10:00');
  const fri = block('s3', 'sets', FRI, '9:00', '10:00');

  it('gets one block for the rest, not one for each session', () => {
    const w = world([mon, tue], [estimated('sets', 180)], clocked('sets', [MON, '9:00', '10:00'], [TUE, '9:00', '10:00']));
    expect(w.left.get('sets')).toMatchObject({ block: { id: 's2' }, minutes: 60 });
    const p = projectPlan(w, plan('B', [slot('sets', THU, '9:00', 60, 's1'), slot('sets', FRI, '9:00', 60, 's2')]));
    expect(placedAt(p)).toEqual({ s1: '11 09:00', s2: '12 09:00', 'new:0': '14 09:00' });
  });

  it('needs none while its later blocks cover what is left', () => {
    const w = world([mon, fri], [estimated('sets', 120)], clocked('sets', [MON, '9:00', '10:00']));
    expect(w.left.size).toBe(0);
    const p = projectPlan(w, plan('B', [slot('sets', THU, '9:00', 60, 's1'), slot('sets', FRI, '15:00', 60, 's3')]));
    expect(placedAt(p)).toEqual({ s1: '11 09:00', s3: '15 15:00' });
    // nor when the task was only ever booked in part, and the session was worked in full
    expect(world([mon, fri], [estimated('sets', 600)], clocked('sets', [MON, '9:00', '10:00'])).left.size).toBe(0);
  });

  it('finds time for what a session fell short by, once', () => {
    const w = world([mon, fri], [estimated('sets', 120)], clocked('sets', [MON, '9:00', '9:20']));
    expect(w.left.get('sets')).toMatchObject({ block: { id: 's1' }, minutes: 40 });
    const since = block('s4', 'sets', THU, '9:00', '9:40', { madeAt: at(WED, '9:00') });
    expect(world([mon, fri, since], [estimated('sets', 600)], clocked('sets', [MON, '9:00', '9:20'])).left.size).toBe(0);
  });

  it('a missed session is still to be placed, so its time is not looked for twice', () => {
    const w = world([mon, tue], [estimated('sets', 120)], clocked('sets', [MON, '9:00', '10:00']));
    expect(w.tasks.map((t) => t.state)).toEqual(['worked', 'missed']);
    expect(w.left.size).toBe(0);
  });

  it('is never longer than the session it is left from', () => {
    const base = { clocked: () => 5, now: NOW, others: [] };
    expect(leftOver({ ...base, sessions: [mon], estimate: 900, logged: 5 })).toBe(60);
    expect(leftOver({ ...base, sessions: [block('tiny', 'sets', MON, '9:00', '9:10')], estimate: 5, logged: 5 })).toBe(10);
  });
});

describe('free time', () => {
  it('stays in the working hours, on the snap grid, off days off', () => {
    const w = world([block('hol', null, THU, '0:00', '23:59', { allDay: true, blocksOthers: true })], []);
    expect(show(firstFree(w, NOW, 60, [], WEEK)!)).toBe('13 14:45');
    expect(show(firstFree(w, at(WED, '18:30'), 60, [], WEEK)!)).toBe('15 09:00'); // Thursday is off
    expect(firstFree(w, NOW, 11 * 60, [], WEEK)).toBeNull(); // longer than any day
  });
});

describe('a new plan', () => {
  it('"What’s left" packs what is still to do from now on, missed tasks first', () => {
    const w = world(BASE, OPEN);
    const slots = startSlots(w, 'left', null);
    expect(slots.map((s) => [s.task_id, show(isoToEpochMillis(s.starts_at))])).toEqual([['notes', '13 14:30'], ['sets', '13 15:30'], ['run', '13 17:00'], ['qa', '14 09:00']]);
  });

  it('for one day it takes that day’s tasks and the missed ones', () => {
    const w = world(BASE, OPEN);
    expect(startSlots(w, 'copy', [THU]).map((s) => s.task_id)).toEqual(['qa']);
    expect(startSlots(w, 'left', [THU]).map((s) => [s.task_id, show(isoToEpochMillis(s.starts_at))])).toEqual([['sets', '14 09:00'], ['qa', '14 10:30']]);
    expect(startSlots(w, 'empty', null)).toEqual([]);
  });

  it('takes the first free letter', () => {
    expect(nextLetter([])).toBe('A');
    expect(nextLetter([plan('A', []), plan('C', [])])).toBe('B');
  });
});

describe('using a plan, and coming back', () => {
  const ids = () => {
    let n = 0;
    return () => `made-${++n}`;
  };
  const A = plan('A', calendarSlots(world(BASE, OPEN), null), { activeOn: WEEK });

  it('moves, adds and removes real blocks, and hands the days ahead over', () => {
    const w = world(BASE, open('sets', 'notes', 'run', 'qa', 'extra'));
    const B = plan('B', [slot('sets', FRI, '9:30', 90), slot('extra', SAT, '10:00', 30, null), slot('qa', THU, '9:30', 90)]);
    const use = planUse(w, [A, B], 'plan-B', null, ids())!;
    expect(use.moves.map((m) => [m.block.id, show(m.startsAt)])).toEqual([['b-sets', '15 09:30']]);
    expect(use.creates.map((c) => [c.id, c.taskId, show(c.startsAt)])).toEqual([['made-1', 'extra', '16 10:00']]);
    expect(use.removes.map((b) => b.id)).toEqual(['b-run']);
    expect(use.days).toEqual(WEEK.slice(2));
    expect(use.plans.find((p) => p.id === 'plan-A')!.activeOn).toEqual([MON, TUE]);
    expect(use.plans.find((p) => p.id === 'plan-B')!.activeOn).toEqual(WEEK.slice(2));
    // the plan knows its new block, and what it was put at
    expect(use.plans.find((p) => p.id === 'plan-B')!.slots![1]).toMatchObject({ block_id: 'made-1', put_at: epochMillisToIso(at(SAT, '10:00')) });
  });

  it('the plan left behind keeps what was changed on the calendar while it was followed', () => {
    // since A was saved: the QA moved to Friday, the run taken off, the extra added
    const moved = { ...QA, startsAt: at(FRI, '10:00'), endsAt: at(FRI, '11:30') };
    const extra = block('b-extra', 'extra', SAT, '9:00', '9:30');
    const w = world([DONE, MISSED, LIVE, moved, extra], open('sets', 'notes', 'run', 'qa', 'extra'));
    expect(followed(w, A).map((s) => [s.task_id, show(isoToEpochMillis(s.starts_at))])).toEqual([['done', '12 09:30'], ['sets', '12 13:00'], ['notes', '13 14:30'], ['qa', '15 10:00'], ['extra', '16 09:00']]);
  });

  it('a time only the plan itself moved stays as it was saved, and a task it had no room for stays in it', () => {
    const B = plan('B', [
      slot('sets', WED, '13:00', 90, 'b-sets', { put_at: epochMillisToIso(at(WED, '15:30')) }),
      slot('qa', WED, '9:00', 90, 'b-qa', { put_at: null }),
    ], { activeOn: WEEK.slice(2) });
    const w = world([{ ...MISSED, startsAt: at(WED, '15:30'), endsAt: at(WED, '17:00') }], OPEN);
    expect(followed(w, B).map((s) => [s.task_id, show(isoToEpochMillis(s.starts_at))])).toEqual([['qa', '13 09:00'], ['sets', '13 13:00']]);
  });

  it('a plan no day ahead follows is left as it was, whatever the next one does to the calendar', () => {
    // B is followed from Wednesday on, and dropped the problem set and the run
    const left = { ...A, activeOn: [MON, TUE] };
    expect(followed(world([DONE, LIVE, QA], OPEN), left)).toBe(left.slots);
  });

  it('a task another plan took to its own day stays in the plan it came from', () => {
    const mine = { ...A, activeOn: WEEK.filter((d) => d !== THU) };
    const w = world([DONE, LIVE, RUN, { ...MISSED, startsAt: at(THU, '9:00'), endsAt: at(THU, '10:30') }], OPEN);
    expect(followed(w, mine).filter((s) => s.task_id === 'sets').map((s) => show(isoToEpochMillis(s.starts_at)))).toEqual(['12 13:00']);
  });

  it('one day can follow another plan than the rest of the week', () => {
    const w = world(BASE, OPEN);
    const C = plan('C', [slot('qa', THU, '13:00', 90)], { dates: [THU] });
    const use = planUse(w, [A, C], 'plan-C', [THU], ids())!;
    expect(use.days).toEqual([THU]);
    const plans = [{ ...A, ...use.plans.find((p) => p.id === 'plan-A') }, { ...C, ...use.plans.find((p) => p.id === 'plan-C') }] as AgendaPlan[];
    expect(plansInUse(w, plans).map((p) => p.letter)).toEqual(['A', 'C']);
    expect(plansInUse(w, plans, [THU]).map((p) => p.letter)).toEqual(['C']);
    expect(followedOn(plans, FRI)!.letter).toBe('A');
  });

  it('a week that is over has no days left to plan', () => {
    expect(daysLeft(world([], [], { now: at('2027-01-20', '9:00') }))).toEqual([]);
  });
});

describe('arranging a plan', () => {
  it('moves the task’s own slot, or adds one, and covers the day it lands on', () => {
    const w = world(BASE, OPEN);
    const C = plan('C', [slot('qa', THU, '13:00', 90, 'b-qa', { put_at: null })], { dates: [THU] });
    const moved = withTaskAt(w, C, { slot: 0, taskId: 'qa', blockId: 'b-qa', startsAt: at(FRI, '9:00'), minutes: 60 });
    expect(moved).toEqual({ slots: [slot('qa', FRI, '9:00', 60)], dates: [THU, FRI] });
    expect(withTaskAt(w, C, { slot: null, taskId: 'run', blockId: null, startsAt: at(THU, '9:00'), minutes: 45 }).slots).toHaveLength(2);
  });
});
