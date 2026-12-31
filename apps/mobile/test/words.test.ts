import { describe, expect, it } from 'vitest';

import { roomFor } from '../src/account/room';
import { conditionWords, thenWords, whenWords } from '../src/account/rule-words';
import { reasonOf, refusedWhat, refusedWhy } from '../src/lib/refused';
import { HABITS_AT_HOUR, MOST, remindersFor, type ReminderFacts } from '../src/lib/reminder-list';
import { rank } from '../src/tasks/search';
import { shortTime, spanText } from '../src/today/time';

describe('finding a task by its name', () => {
  it('puts a name that starts with it first, then one that has it, then what is around it', () => {
    const score = (q: string, title: string, rest = '') => rank(q, title, rest);
    expect(score('case', 'Case study')).toBeGreaterThan(score('case', 'Write the case study'));
    expect(score('case', 'Write the case study')).toBeGreaterThan(score('case', 'Buy a suitcase'));
    expect(score('case', 'Buy a suitcase')).toBeGreaterThan(score('case', 'Draw', 'Case studies'));
    expect(score('case', 'Draw')).toBe(0);
  });
  it('needs every word, in any order, and does not mind accents or capitals', () => {
    expect(rank('study bakery', 'Write the bakery case study', '')).toBeGreaterThan(0);
    expect(rank('study clinic', 'Write the bakery case study', '')).toBe(0);
    expect(rank('jose', 'Call José', '')).toBeGreaterThan(0);
    expect(rank('JOSÉ', 'call jose', '')).toBeGreaterThan(0);
    expect(rank('  ', 'Anything', '')).toBe(0);
  });
});

describe('clock times', () => {
  const at = (hhmm: string) => Date.parse(`2026-12-24T${hhmm}:00Z`);
  it('says am and pm once when both ends share it', () => {
    expect(spanText(at('09:00'), at('10:30'), 'UTC', '12h')).toBe('9 – 10:30am');
    expect(spanText(at('11:00'), at('12:30'), 'UTC', '12h')).toBe('11am – 12:30pm');
    expect(spanText(at('09:00'), at('10:30'), 'UTC', '24h')).toBe('9:00 – 10:30');
    expect(shortTime('00:00', '12h')).toBe('12am');
    expect(shortTime('12:05', '12h')).toBe('12:05pm');
  });
});

describe('reminders', () => {
  const now = Date.parse('2026-12-24T09:00:00Z');
  const block = (id: string, startMin: number, over: object = {}) => ({ id, taskId: `t${id}`, blockKind: 'task', title: `Task ${id}`, status: 'committed', allDay: false, startsAt: now + startMin * 60_000, endsAt: now + (startMin + 60) * 60_000, ...over }) as ReminderFacts['blocks'][number];
  const facts = (over: Partial<ReminderFacts>): ReminderFacts => ({ now, blocks: [], projectOf: () => null, leadMinutes: 5, format: '12h', zone: 'UTC', habits: [], wantBlocks: true, wantHabits: true, ...over });

  it('come a little before each block, soonest first', () => {
    const list = remindersFor(facts({ blocks: [block('b', 120), block('a', 30)], projectOf: (id) => (id === 'ta' ? 'Portfolio site' : null) }));
    expect(list.map((r) => [r.title, r.body, (r.at - now) / 60_000, r.url])).toEqual([
      ['Task a', 'In 5 min · 9:30 – 10:30am · Portfolio site', 25, 'prisms://task/ta'],
      ['Task b', 'In 5 min · 11am – 12pm', 115, 'prisms://task/tb'],
    ]);
  });
  it('leave out what has begun, breaks, suggestions and whole days', () => {
    const blocks = [block('past', 3), block('break', 60, { blockKind: 'break' }), block('maybe', 60, { status: 'suggested' }), block('day', 60, { allDay: true })];
    expect(remindersFor(facts({ blocks }))).toEqual([]);
    expect(remindersFor(facts({ blocks: [block('a', 30)], wantBlocks: false }))).toEqual([]);
  });
  it('open the agenda for a block that is no task', () => {
    expect(remindersFor(facts({ blocks: [block('a', 30, { taskId: null })], leadMinutes: 0 }))[0]).toMatchObject({ url: 'prisms://agenda', body: 'Now · 9:30 – 10:30am' });
  });
  it('say what focus time is for, and leave it once all of that is done', () => {
    const pool = (...done: boolean[]) => done.map((d, i) => ({ id: `t${i}`, title: `Part ${i + 1}`, done: d }));
    const focus = (focusTasks: object[]) => block('f', 30, { taskId: null, blockKind: 'timeblock', title: 'Focus time', focusTasks });
    expect(remindersFor(facts({ blocks: [focus(pool(true, false, false))] }))[0]).toMatchObject({ title: 'Focus time', body: 'In 5 min · 9:30 – 10:30am · Part 2, Part 3', url: 'prisms://agenda' });
    expect(remindersFor(facts({ blocks: [focus([])] }))[0]!.body).toBe('In 5 min · 9:30 – 10:30am');
    expect(remindersFor(facts({ blocks: [focus(pool(true, true))] }))).toEqual([]);
  });
  it('say in the evening which habits are open', () => {
    const list = remindersFor(facts({ habits: ['Stretch', 'Read'] }));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: '2 habits are still open today', body: 'Stretch, Read', url: 'prisms://habits' });
    expect(new Date(list[0]!.at).getHours()).toBe(HABITS_AT_HOUR);
    expect(remindersFor(facts({ habits: ['Stretch'] }))[0]!.title).toBe('Stretch is still open today');
    expect(remindersFor(facts({ habits: ['Stretch'], wantHabits: false }))).toEqual([]);
  });
  it('never fill the phone with alarms', () => {
    expect(remindersFor(facts({ blocks: Array.from({ length: 90 }, (_, i) => block(String(i), 10 + i)) }))).toHaveLength(MOST);
  });
});

describe('automations in words', () => {
  it('says when and what', () => {
    expect(whenWords('task_completed', { all: [{ fact: 'node.title', op: 'matches', value: 'lecture' }] })).toBe('When a task is done and its name has “lecture”');
    expect(whenWords('task_created', {})).toBe('When a task is added');
    expect(thenWords([{ type: 'create_task', template: { title: 'Follow-up: {trigger.title}' } }])).toBe('add “Follow-up: (its name)”');
    expect(thenWords([])).toBe('nothing yet');
    expect(thenWords(null)).toBe('nothing yet');
  });
  it('says what holds a task back', () => {
    expect(conditionWords({ any: [{ fact: 'weather.precip_prob', op: 'gt', value: 0.6 }, { fact: 'graph.unfinished_predecessors', op: 'gt', value: 0 }] })).toBe('rain is more likely than 60% or something before it is not done');
    expect(conditionWords({ fact: 'project.phase', op: 'eq', value: 'late' })).toBe('its project is late');
    expect(conditionWords({ all: [{ fact: 'some.thing', op: 'gte', value: 3 }] })).toBe('some thing is at least 3');
    for (const nothing of [null, 'x', {}, { all: [] }, { all: ['x'] }]) expect(conditionWords(nothing)).toBeNull();
  });
});

describe('a change the server turned down', () => {
  it('is told without its codes', () => {
    expect(refusedWhat('timer.review rejected (E_NOT_FOUND)')).toBe('A change to your clocked time was not accepted');
    expect(refusedWhat('node.check_off rejected (E_COMPLETION_BLOCKED)')).toBe('Finishing a task was not accepted');
    expect(refusedWhat('something.new rejected')).toBe('A change was not accepted');
    for (const code of ['E_NOT_FOUND', 'E_COMPLETION_BLOCKED', 'E_SOMETHING_NEW', undefined]) expect(refusedWhy(code)).not.toMatch(/E_/);
  });
  it('gives its reason in words', () => {
    expect(reasonOf('{"reason":"time entry aad20f6d not found","reject_code":"E_NOT_FOUND"}')).toBe(refusedWhy('E_NOT_FOUND'));
    expect(reasonOf('{"reason":"It ran past midnight"}')).toBe('It ran past midnight');
    expect(reasonOf('Plain words')).toBe('Plain words');
    expect(reasonOf('')).toBeNull();
    expect(reasonOf('{}')).toBeNull();
    expect(reasonOf('null')).toBeNull();
  });
});

describe('another stretch of reserved hours', () => {
  it('starts in the longest open part of the day', () => {
    expect(roomFor([])).toEqual({ start: 660, end: 720 });
    // nights kept free: the day in between is what is open
    const lunch = roomFor([{ start: 22 * 60, end: 7 * 60 }]);
    expect(lunch).toEqual({ start: 13 * 60, end: 14 * 60 });
  });
  it('is not offered when there is no hour left', () => {
    expect(roomFor([{ start: 0, end: 700 }, { start: 740, end: 1440 }])).toBeNull();
  });
});
