import { describe, expect, it } from 'vitest';

import { buildTreeIndex, type Node } from '@prisms/core';
import { periodMarks } from '@prisms/ui/model/habit-board';
import { completionLabel } from '@prisms/ui/model/project-mark';
import type { BoardEntry } from '@prisms/ui/model/use-habit-board';

import { askText, daysMet, mapCells, slotsOf, standText, streakText } from '../src/habits/logic';
import { barsOf, splitHours, visionOfNode } from '../src/plan/hours';
import { byDue, dueKeyOf } from '../src/tasks/lists';

const TODAY = '2026-12-24';

const node = (id: string, node_type: Node['node_type'], parent_id: string | null, over: Partial<Node> = {}): Node =>
  ({ id, node_type, parent_id, title: id, description: '', sort_order: id, due_date: null, deleted_at: null, completed_at: null, attributes: {}, created_at: '2026-12-01T00:00:00Z', ...over }) as Node;

const tree = buildTreeIndex([
  node('run', 'vision', null),
  node('run-map', 'roadmap', 'run'),
  node('base', 'project', 'run-map'),
  node('studio', 'vision', null),
  node('studio-map', 'roadmap', 'studio'),
  node('site', 'project', 'studio-map'),
]);

describe('how far a project is', () => {
  it('is a whole number, and 100 only when nothing is open', () => {
    expect([0, 41.66666666666667, 50, 99.6, 100].map(completionLabel)).toEqual([0, 42, 50, 99, 100]);
  });
});

describe('where the hours went', () => {
  const logged = [
    { date: '2026-12-21', totalMinutes: 100, projects: [{ projectId: 'base', minutes: 60 }, { projectId: null, minutes: 40 }] },
    { date: '2026-12-23', totalMinutes: 90, projects: [{ projectId: 'site', minutes: 70 }, { projectId: 'gone', minutes: 20 }] },
  ];
  const habits = [{ id: 'stretch', title: 'Stretch', visionId: 'run', days: [{ date: '2026-12-21', minutes: 25 }, { date: '2026-12-22', minutes: 10 }] }];
  const hours = splitHours({ logged, habits, tree, from: '2026-12-21', to: '2026-12-24' });

  it('follows a project up to its vision', () => {
    expect(visionOfNode(tree, 'base')?.id).toBe('run');
    expect(visionOfNode(tree, 'run')?.id).toBe('run');
    expect(visionOfNode(tree, 'nowhere')).toBeNull();
  });

  it('gives every minute one place, and loses none', () => {
    expect(hours.total).toBe(190);
    const sum = [...hours.byVision.values()].reduce((n, v) => n + v.minutes, 0);
    expect(sum).toBe(190);
    expect(hours.byVision.get('run')).toEqual({
      minutes: 85,
      rows: [
        { kind: 'project', id: 'base', title: 'base', minutes: 60 },
        { kind: 'habit', id: 'stretch', title: 'Stretch', minutes: 25 },
      ],
    });
    expect(hours.byVision.get('studio')?.minutes).toBe(70);
    // time without a project, and a project that is archived
    expect(hours.byVision.get(null)?.rows.map((r) => [r.kind, r.title, r.minutes])).toEqual([
      ['project', 'Archived', 20],
      ['other', 'Without a project', 15],
    ]);
  });

  it('keeps empty days, so a chart has no holes', () => {
    expect(hours.days.map((d) => [d.date, d.total])).toEqual([
      ['2026-12-21', 100],
      ['2026-12-22', 0],
      ['2026-12-23', 90],
      ['2026-12-24', 0],
    ]);
    const bars = barsOf(hours.days, 3);
    expect(bars.map((b) => [b.from, b.to, b.total])).toEqual([
      ['2026-12-21', '2026-12-23', 190],
      ['2026-12-24', '2026-12-24', 0],
    ]);
    expect(bars[0]!.byVision.get('run')).toBe(85);
  });
});

describe('tasks by date', () => {
  it('knows late from later', () => {
    expect(['2026-12-23', TODAY, '2026-12-25', '2026-12-31', '2027-01-01', null].map((d) => dueKeyOf(d, TODAY))).toEqual(['late', 'today', 'tomorrow', 'week', 'later', 'none']);
  });
  it('puts the soonest first, pinned ones above it', () => {
    const tasks = [node('c', 'task', 'base', { due_date: '2026-12-29' }), node('a', 'task', 'base', { due_date: '2026-12-27' }), node('pin', 'task', 'base', { due_date: '2026-12-30' }), node('x', 'task', 'base')];
    expect(byDue(tasks, TODAY, (t) => t.id === 'pin').map((g) => [g.key, g.tasks.map((t) => t.id)])).toEqual([
      ['week', ['pin', 'a', 'c']],
      ['none', ['x']],
    ]);
  });
});

describe('a habit on the phone', () => {
  type Day = BoardEntry['history']['days'][number];
  const day = (date: string, done: boolean, minutes = 0, over: Partial<Day> = {}): Day => ({ date, active: true, done, minutes, progress: done ? 1 : 0, checkedAt: done ? `${date}T18:00:00Z` : null, ...over }) as Day;
  const entry = (over: { mode?: BoardEntry['mode']; target?: number | null; quota?: number | null; kind?: BoardEntry['kind']; days: Day[]; todayMinutes?: number }): BoardEntry => {
    const mode = over.mode ?? 'daily';
    const history = { days: over.days } as BoardEntry['history'];
    const marks = periodMarks(history, mode, TODAY, over.quota ?? null);
    const quota = over.quota ?? null;
    const met = marks.at(-1)?.met ?? false;
    return {
      kind: over.kind ?? 'habit',
      mode,
      target: over.target ?? null,
      quota,
      history,
      marks,
      met,
      progress: met ? 1 : 0.4,
      view: { habit: { streak_mode: mode, level_thresholds_hours: [], mastery_target_hours: null }, quota: quota === null ? null : { minutes: 250, quotaMinutes: quota, nodeTitle: 'Studio' }, todayMinutes: over.todayMinutes ?? 0 },
    } as unknown as BoardEntry;
  };
  const zone = { timezone: 'UTC', dayResetHour: 4 };
  const days = (n: number, done: (i: number) => boolean) => Array.from({ length: n }, (_, i) => day(new Date(Date.UTC(2026, 11, 24 - (n - 1 - i))).toISOString().slice(0, 10), done(i)));

  it('says what it asks', () => {
    expect(askText(entry({ days: days(3, () => true) }))).toBe('Every day');
    expect(askText(entry({ days: days(3, () => true), target: 20 }))).toBe('20 min a day');
    expect(askText(entry({ days: days(3, () => true), mode: 'weekly' }))).toBe('Every week');
    expect(askText(entry({ days: days(3, () => true), mode: 'weekly', quota: 600, kind: 'time' }))).toBe('10h a week on Studio');
  });

  it('says how it stands', () => {
    expect(standText(entry({ days: days(5, () => true) }), TODAY)).toBe('Done');
    expect(standText(entry({ days: days(5, (i) => i < 4) }), TODAY)).toBe('Every day');
    expect(standText(entry({ days: days(5, (i) => i < 4), target: 20, todayMinutes: 5 }), TODAY)).toBe('5m of 20m');
    // Thursday: today and three more
    expect(standText(entry({ days: days(5, () => false), mode: 'weekly' }), TODAY)).toBe('4 days left');
    expect(streakText(1, 'daily')).toBeNull();
    expect(streakText(12, 'daily')).toBe('12 days in a row');
    expect(streakText(3, 'weekly')).toBe('3 weeks in a row');
  });

  it('shows the last seven days, and lets only what was checked off be taken back', () => {
    const e = entry({ days: [day('2026-12-21', true), day('2026-12-22', true, 30, { checkedAt: null }), day('2026-12-23', false), day(TODAY, false)], target: 20 });
    const slots = slotsOf(e, TODAY, zone);
    expect(slots.map((s) => s.state)).toEqual(['none', 'none', 'none', 1, 1, 0, 0.4]);
    expect(slots.map((s) => s.day)).toEqual([null, null, null, '2026-12-21', null, '2026-12-23', TODAY]);
    expect(slots.at(-1)).toMatchObject({ label: 'Today', current: true, said: 'Today: not done' });
  });

  it('marks a day that was checked off later', () => {
    const e = entry({ days: [day('2026-12-22', true, 0, { checkedAt: '2026-12-23T10:00:00Z' }), day('2026-12-23', true, 0, { checkedAt: '2026-12-24T02:00:00Z' }), day(TODAY, false)] });
    // two in the morning still belongs to the day before (the day starts at 4)
    expect(slotsOf(e, TODAY, zone).slice(4).map((s) => s.late)).toEqual([true, false, false]);
  });

  it('takes a period back by every check-off that met it', () => {
    const e = entry({ days: days(4, (i) => i === 0 || i === 2), mode: 'weekly' });
    const mark = e.marks.at(-1)!;
    expect(daysMet(e, mark, TODAY)).toEqual(['2026-12-21', '2026-12-23']);
    expect(daysMet(e, null, '2026-12-23')).toEqual(['2026-12-23']);
  });

  it('draws the days of one habit, or of all of them together', () => {
    const [a, b] = [entry({ days: days(3, () => true) }), entry({ days: days(3, (i) => i === 2) })];
    const all = mapCells([a, b], null, '2026-12-21', TODAY);
    expect([...all.values()].map((c) => [c.date.slice(8), c.level, c.text])).toEqual([
      ['21', 0, 'No habits yet'],
      ['22', 2, '1 of 2 done'],
      ['23', 2, '1 of 2 done'],
      ['24', 4, '2 of 2 done'],
    ]);
    const one = mapCells([a, b], b, '2026-12-22', TODAY);
    expect(one.get(TODAY)).toMatchObject({ level: 4, done: true, editable: true });
    expect(one.get('2026-12-22')).toMatchObject({ level: 0, done: false, text: 'Not done' });
  });
});
