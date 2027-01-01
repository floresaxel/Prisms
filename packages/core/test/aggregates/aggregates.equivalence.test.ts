/**
 * The aggregates that no longer walk every day times every row: each against the
 * walk it replaced, written out plainly here.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { canonicalBurndown } from '../../src/aggregates/burndown';
import { habitHistory } from '../../src/aggregates/habit-history';
import { occurrenceDates } from '../../src/aggregates/occurrences';
import { canonicalQuota, quotaStreak, quotaTaskIds } from '../../src/aggregates/quota';
import { canonicalStreak, periodStart } from '../../src/aggregates/streaks';
import type { Habit } from '../../src/domain/entities';
import { archivedSubtreeIds } from '../../src/graph/archive';
import { buildTreeIndex } from '../../src/graph/tree';
import { addDays } from '../../src/time/dates';
import { asEpochMillis, epochMillisToIso, isoToEpochMillis } from '../../src/time/instant';
import { idOf, makeBlock, makeEntry, makeHabit, makeHabitCompletion, makeNode } from '../helpers/fixtures';
import { plainSubtree } from '../helpers/reference';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const UTC = { day_reset_hour: 0, timezone: 'UTC' };
const T0 = Date.UTC(2026, 0, 1);
const NOW = isoToEpochMillis('2026-06-15T12:00:00.000Z');
const iso = (ms: number) => epochMillisToIso(asEpochMillis(ms));
const dayAt = (n: number) => addDays('2026-01-01', n);
const MODES: Habit['streak_mode'][] = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'perfect_planned'];

describe('burndown: a running sum over the days instead of every task on every day', () => {
  const day = fc.integer({ min: 0, max: 40 });
  const taskArb = fc.record({ created: day, done: fc.option(day, { nil: null }), deleted: fc.option(day, { nil: null }), minutes: fc.option(fc.integer({ min: 0, max: 600 }), { nil: null }) });

  it('remaining is the sum over the tasks in scope at the end of each day', () => {
    fc.assert(
      fc.property(fc.array(taskArb, { maxLength: 12 }), day, fc.integer({ min: -2, max: 30 }), (rows, from, length) => {
        const tasks = rows.map((r, i) =>
          makeNode({
            id: idOf(i), node_type: 'task', estimate_minutes: r.minutes, created_at: iso(T0 + r.created * DAY),
            completed_at: r.done === null ? null : iso(T0 + r.done * DAY), deleted_at: r.deleted === null ? null : iso(T0 + r.deleted * DAY),
          }),
        );
        const { days } = canonicalBurndown({ tasks, settings: UTC, range: { from: dayAt(from), to: dayAt(from + length - 1) } });
        expect(days).toHaveLength(Math.max(0, length));
        days.forEach((d, i) => {
          const n = from + i;
          const inScope = rows.filter((r) => r.created <= n && (r.done === null || r.done > n) && (r.deleted === null || r.deleted > n));
          expect(d).toEqual({ date: dayAt(n), remainingMinutes: inScope.reduce((sum, r) => sum + (r.minutes ?? 0), 0), scheduledMinutes: 0 });
        });
      }),
      { numRuns: 70 },
    );
  });
});

describe('streaks', () => {
  it('a quota streak steps through periods as it did day by day', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...MODES), fc.integer({ min: 0, max: 800 }), fc.array(fc.tuple(fc.integer({ min: 0, max: 800 }), fc.integer({ min: 1, max: 5 })), { maxLength: 40 }),
        (mode, age, sessions) => {
          const habit = makeHabit({ id: idOf(70), vision_id: idOf(1), streak_mode: mode, created_at: iso(NOW - age * DAY), quota_node_id: idOf(1), quota_minutes: 90 });
          const nodes = [makeNode({ id: idOf(1), node_type: 'project' }), makeNode({ id: idOf(2), node_type: 'task', parent_id: idOf(1) })];
          // apart from one another, so a period's minutes are simply added up
          const entries = [...new Map(sessions)].map(([ago, hours], i) => makeEntry({ id: idOf(100 + i), task_id: idOf(2), started_at: iso(NOW - ago * DAY - 6 * HOUR), ended_at: iso(NOW - ago * DAY - (6 - hours) * HOUR) }));
          const today = '2026-06-15';
          const start = habit.created_at.slice(0, 10);
          const minutes = new Map<string, number>();
          for (const e of entries) {
            const day = e.started_at.slice(0, 10);
            if (day < start) continue;
            const p = periodStart(day, mode);
            minutes.set(p, (minutes.get(p) ?? 0) + (isoToEpochMillis(e.ended_at!) - isoToEpochMillis(e.started_at)) / 60_000);
          }
          const periods = new Set<string>();
          for (let d = habit.created_at.slice(0, 10); d <= today; d = addDays(d, 1)) periods.add(periodStart(d, mode));
          let run = 0;
          let longest = 0;
          let priorRun = 0;
          for (const p of periods) {
            const met = (minutes.get(p) ?? 0) >= 90;
            if (p === periodStart(today, mode)) priorRun = run;
            run = met ? run + 1 : p === periodStart(today, mode) ? run : 0;
            longest = Math.max(longest, run);
          }
          const plain = { current: run, longest, priorRun, computedThrough: today };
          expect(quotaStreak(habit, nodes, entries, UTC, NOW)).toEqual(plain);
          const tree = buildTreeIndex(nodes);
          expect(quotaStreak(habit, nodes, entries, UTC, NOW, tree)).toEqual(plain);
          expect(canonicalStreak({ habit, completions: [], nodes, tree, time_entries: entries, settings: UTC }, NOW)).toEqual(plain);
          expect(canonicalQuota(habit, nodes, entries, UTC, NOW, tree)?.streak).toEqual(plain);
          const range = [addDays(today, -40), today] as const;
          const facts = { completions: [], nodes, entries, settings: UTC };
          expect(habitHistory(habit, { ...facts, tree }, ...range, NOW)).toEqual(habitHistory(habit, facts, ...range, NOW));
        },
      ),
      { numRuns: 60 },
    );
  });

  it('perfect planned: a day holds only when a session touched every block of it', () => {
    const hourArb = fc.integer({ min: 0, max: 5 * 24 });
    fc.assert(
      fc.property(fc.array(fc.tuple(hourArb, fc.integer({ min: 1, max: 5 }), fc.boolean()), { maxLength: 8 }), fc.array(fc.tuple(hourArb, fc.integer({ min: 0, max: 30 }), fc.integer({ min: 0, max: 6 })), { maxLength: 8 }), (planned, clocked) => {
        const start = Date.UTC(2026, 5, 10);
        const habit = makeHabit({ id: idOf(70), vision_id: idOf(1), streak_mode: 'perfect_planned', created_at: iso(start) });
        const nodes = [2, 3].map((n) => makeNode({ id: idOf(n), node_type: 'task', habit_id: habit.id }));
        const blocks = planned.map(([h, long, second], i) => ({ h, end: h + long, task: idOf(second ? 3 : 2), i }));
        // (a session of no length, and one still running)
        const sessions = clocked.map(([h, long, kind]) => ({ h, end: kind === 0 ? Infinity : h + long / 4, task: idOf(kind % 2 ? 3 : 2) }));
        const dates = [0, 1, 2, 3, 4, 5].map((d) => addDays('2026-06-10', d));
        const value = canonicalStreak(
          {
            habit, nodes, settings: UTC,
            completions: dates.map((d, i) => makeHabitCompletion({ id: idOf(500 + i), habit_id: habit.id, occurrence_date: d })),
            schedule_blocks: blocks.map((b) => makeBlock({ id: idOf(600 + b.i), task_id: b.task, starts_at: iso(start + b.h * HOUR), ends_at: iso(start + b.end * HOUR) })),
            time_entries: sessions.map((s, i) => makeEntry({ id: idOf(700 + i), task_id: s.task, started_at: iso(start + s.h * HOUR), ended_at: s.end === Infinity ? null : iso(start + s.end * HOUR) })),
          },
          NOW,
        );
        let run = 0;
        let longest = 0;
        dates.forEach((_, d) => {
          const broken = d < 5 && blocks.some((b) => Math.floor(b.h / 24) === d && !sessions.some((s) => s.task === b.task && s.h < b.end && s.end > b.h));
          run = broken ? 0 : run + 1;
          longest = Math.max(longest, run);
        });
        expect([value.current, value.longest]).toEqual([run, longest]);
      }),
      { numRuns: 70 },
    );
  });
});

describe('what is under a node', () => {
  const treeArb = fc
    .array(fc.record({ id: fc.integer({ min: 0, max: 14 }), parent: fc.option(fc.integer({ min: 0, max: 14 }), { nil: null }), dead: fc.integer({ min: 0, max: 5 }).map((n) => n === 0), archived: fc.integer({ min: 0, max: 4 }).map((n) => n === 0), type: fc.constantFrom('task' as const, 'project' as const, 'roadmap' as const) }), { maxLength: 18 })
    .map((xs) => xs.map((x) => makeNode({ id: idOf(x.id), node_type: x.type, parent_id: x.parent === null ? null : idOf(x.parent), deleted_at: x.dead ? iso(T0) : null, attributes: x.archived ? { archived_at: iso(T0) } : {} })));

  it('a quota counts the live subtree, dead parents, loops and rows given twice included', () => {
    fc.assert(
      fc.property(treeArb, fc.integer({ min: 0, max: 15 }), (nodes, root) => {
        const tree = buildTreeIndex(nodes);
        const plain = plainSubtree(tree, idOf(root)).map((n) => n.id).sort();
        expect([...quotaTaskIds(idOf(root), nodes)].sort()).toEqual(plain);
        expect([...quotaTaskIds(idOf(root), nodes, tree)].sort()).toEqual(plain);
      }),
      { numRuns: 70 },
    );
  });

  it('the archive takes an archived project itself, and only what is under an archived roadmap', () => {
    fc.assert(
      fc.property(treeArb, (rows) => {
        const nodes = [...new Map(rows.map((n) => [n.id, n])).values()];
        const tree = buildTreeIndex(nodes);
        const marked = [...tree.byId.values()].filter((n) => n.attributes['archived_at'] !== undefined && n.node_type !== 'task');
        const roots = new Set(marked.map((n) => n.id));
        const plain = new Set(marked.filter((n) => n.node_type === 'project').map((n) => n.id));
        // (whatever is itself archived is not counted as "under" another)
        for (const n of marked) for (const below of plainSubtree(tree, n.id)) if (!roots.has(below.id)) plain.add(below.id);
        expect([...archivedSubtreeIds(nodes)].sort()).toEqual([...plain].sort());
      }),
      { numRuns: 70 },
    );
  });
});

describe('occurrence dates are kept', () => {
  it('and handed out as a list of the caller’s own', () => {
    const ask = () => occurrenceDates('FREQ=WEEKLY;BYDAY=MO,FR', '2026-06-01', '2026-06-01', '2026-06-15');
    const first = ask();
    expect(first).toEqual(['2026-06-01', '2026-06-05', '2026-06-08', '2026-06-12', '2026-06-15']);
    first.length = 0;
    ask().length = 0;
    expect(ask()).toHaveLength(5);
  });

  it('for far more habits than are kept at once', () => {
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < 300; i += 1) {
        const from = dayAt(i);
        expect(occurrenceDates('FREQ=DAILY;INTERVAL=2', from, from, addDays(from, 3))).toEqual([from, addDays(from, 2)]);
      }
    }
  });
});
