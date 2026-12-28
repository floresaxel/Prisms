/**
 * Annex L — the derived journal day log.
 *
 * What these tests pin, in the order the design leans on it:
 * - day assignment is `bucketDate` and nothing else (reset-hour edges, DST, a
 *   block crossing midnight);
 * - the done/planned/disposition matrix;
 * - DETERMINISM: shuffled input rows produce a deep-equal result, ordering and
 *   the 100-cap truncation included;
 * - EQUIVALENCE: `computeDayLog(D)` === `computeDayLogsByDate(...).get(D)`, so
 *   the client path and the export path cannot drift;
 * - TOTALITY: dirty rows filter instead of throwing;
 * - the markdown golden + the compose property (`content` is a verbatim prefix).
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import {
  composeDayMarkdown,
  computeDayLog,
  computeDayLogsByDate,
  DAY_LOG_MAX_ENTRIES,
  dayLogEntriesSchema,
  dayLogRefs,
  filterDayLog,
  formatDayLogDuration,
  formatDayLogTime,
  isDayLogEmpty,
  renderDayLogMarkdown,
  type DayLogEntries,
} from '../../src/journal/day-log';
import type { Node, ScheduleBlock } from '../../src/domain/entities';
import { idOf, makeBlock, makeEntry, makeNode } from '../helpers/fixtures';

const NY = 'America/New_York';

/** A completed task. `at` is an absolute instant; bucketing is the test's subject. */
function task(n: number, over: Partial<Node> = {}): Node {
  return makeNode({ id: idOf(n), node_type: 'task', title: `task ${n}`, ...over });
}

function block(n: number, taskId: string, starts: string, ends: string, over: Partial<ScheduleBlock> = {}): ScheduleBlock {
  return makeBlock({ id: idOf(1000 + n), task_id: taskId, starts_at: starts, ends_at: ends, ...over });
}

const settings = { dayResetHour: 4, timezone: NY };

describe('computeDayLog — day assignment goes through bucketDate (D3)', () => {
  it('buckets a completion before the reset hour to the PREVIOUS day', () => {
    // 03:59 EDT on the 9th → still the 8th's day; 04:00 flips it.
    const before = task(1, { completed_at: '2026-05-09T07:59:00.000Z' }); // 03:59 EDT
    const after = task(2, { completed_at: '2026-05-09T08:00:00.000Z' }); // 04:00 EDT
    const facts = { nodes: [before, after], blocks: [] };
    expect(computeDayLog({ date: '2026-05-08', ...facts, ...settings })?.completed.map((c) => c.task_id))
      .toEqual([before.id]);
    expect(computeDayLog({ date: '2026-05-09', ...facts, ...settings })?.completed.map((c) => c.task_id))
      .toEqual([after.id]);
  });

  it('day_reset_hour 0 puts both sides of 04:00 on the same day', () => {
    const before = task(1, { completed_at: '2026-05-09T07:59:00.000Z' });
    const after = task(2, { completed_at: '2026-05-09T08:00:00.000Z' });
    const log = computeDayLog({
      date: '2026-05-09',
      nodes: [before, after],
      blocks: [],
      dayResetHour: 0,
      timezone: NY,
    });
    expect(log?.completed).toHaveLength(2);
  });

  it('keeps the boundary at 04:00 LOCAL on a DST spring-forward day', () => {
    // 2026-03-08 is the US spring-forward: 02:00 EST (07:00 UTC) jumps to 03:00
    // EDT, so this day is 23 h long. The boundary must still sit at 04:00 on the
    // WALL clock — subtracting 4 absolute hours from the instant would move it.
    const early = task(1, { completed_at: '2026-03-08T07:30:00.000Z' }); // 03:30 EDT → prev day
    const late = task(2, { completed_at: '2026-03-08T08:00:00.000Z' }); // 04:00 EDT → same day
    const facts = { nodes: [early, late], blocks: [] };
    expect(computeDayLog({ date: '2026-03-07', ...facts, ...settings })?.completed.map((c) => c.task_id))
      .toEqual([early.id]);
    expect(computeDayLog({ date: '2026-03-08', ...facts, ...settings })?.completed.map((c) => c.task_id))
      .toEqual([late.id]);
  });

  it('a block running 23:00–01:30 stays on its START day', () => {
    const t = task(1);
    // 23:00 EDT on the 8th → 01:30 EDT on the 9th.
    const b = block(1, t.id, '2026-05-09T03:00:00.000Z', '2026-05-09T05:30:00.000Z');
    const facts = { nodes: [t], blocks: [b] };
    expect(computeDayLog({ date: '2026-05-08', ...facts, ...settings })?.scheduled).toHaveLength(1);
    expect(computeDayLog({ date: '2026-05-09', ...facts, ...settings })).toBeNull();
  });

  it('re-buckets under a different timezone (the D3 "history moves" behaviour)', () => {
    const t = task(1, { completed_at: '2026-05-09T05:00:00.000Z' }); // 01:00 EDT / 05:00 UTC
    const facts = { nodes: [t], blocks: [] };
    expect(computeDayLog({ date: '2026-05-08', ...facts, ...settings })).not.toBeNull();
    expect(computeDayLog({ date: '2026-05-09', ...facts, dayResetHour: 4, timezone: 'UTC' })).not.toBeNull();
  });

  it('falls back to the DDL defaults for absent or nonsense settings', () => {
    const t = task(1, { completed_at: '2026-05-09T05:00:00.000Z' }); // 01:00 EDT → the 8th at reset 4
    const nodes = [t];
    expect(computeDayLog({ date: '2026-05-08', nodes, blocks: [] })).not.toBeNull();
    expect(
      computeDayLog({ date: '2026-05-08', nodes, blocks: [], dayResetHour: 99, timezone: 'Mars/Olympus' }),
    ).not.toBeNull();
  });
});

describe('computeDayLog — membership (D2)', () => {
  const day = '2026-05-08';
  const noon = '2026-05-08T16:00:00.000Z'; // 12:00 EDT
  const one = '2026-05-08T17:00:00.000Z';

  it('returns null for a day with nothing on it', () => {
    expect(computeDayLog({ date: day, nodes: [task(1)], blocks: [], ...settings })).toBeNull();
  });

  it('excludes suggested, superseded, and soft-deleted blocks', () => {
    const t = task(1);
    const blocks = [
      block(1, t.id, noon, one, { status: 'suggested' }),
      block(2, t.id, noon, one, { superseded_at: '2026-05-08T18:00:00.000Z' }),
      block(3, t.id, noon, one, { deleted_at: '2026-05-08T18:00:00.000Z' }),
    ];
    expect(computeDayLog({ date: day, nodes: [t], blocks, ...settings })).toBeNull();
  });

  it('excludes a block whose task is deleted or absent (no title to render)', () => {
    const deleted = task(1, { deleted_at: '2026-05-08T18:00:00.000Z' });
    const blocks = [block(1, deleted.id, noon, one), block(2, idOf(99), noon, one)];
    expect(computeDayLog({ date: day, nodes: [deleted], blocks, ...settings })).toBeNull();
  });

  it('excludes soft-deleted completions', () => {
    const t = task(1, { completed_at: noon, deleted_at: one });
    expect(computeDayLog({ date: day, nodes: [t], blocks: [], ...settings })).toBeNull();
  });

  it('marks a scheduled task done when it is complete NOW, on any day', () => {
    const t = task(1, { completed_at: '2026-06-01T16:00:00.000Z' }); // weeks later
    const log = computeDayLog({ date: day, nodes: [t], blocks: [block(1, t.id, noon, one)], ...settings });
    expect(log?.scheduled[0]!.done).toBe(true);
  });

  it('carries planned / unplanned and the obsolete disposition', () => {
    const planned = task(1, { completed_at: one, title: 'planned work' });
    const adhoc = task(2, { completed_at: one, title: 'ad-hoc work' });
    const descoped = task(3, { completed_at: one, completion_disposition: 'obsolete', title: 'dead idea' });
    const log = computeDayLog({
      date: day,
      nodes: [planned, adhoc, descoped],
      blocks: [block(1, planned.id, noon, one)],
      ...settings,
    });
    const byId = new Map(log!.completed.map((c) => [c.task_id, c]));
    expect(byId.get(planned.id)!.planned).toBe(true);
    expect(byId.get(adhoc.id)!.planned).toBe(false);
    expect(byId.get(descoped.id)!.disposition).toBe('obsolete');
    expect(byId.get(planned.id)!.disposition).toBe('completed');
  });

  it('planned is per-DAY: a block on another day does not mark it planned', () => {
    const t = task(1, { completed_at: one });
    const log = computeDayLog({
      date: day,
      nodes: [t],
      blocks: [block(1, t.id, '2026-05-07T16:00:00.000Z', '2026-05-07T17:00:00.000Z')],
      ...settings,
    });
    expect(log!.completed[0]!.planned).toBe(false);
  });

  it('logs a completed activity, not only tasks', () => {
    const a = makeNode({ id: idOf(5), node_type: 'activity', title: 'Renew passport', completed_at: one });
    const log = computeDayLog({ date: day, nodes: [a], blocks: [], ...settings });
    expect(log?.completed.map((c) => c.title)).toEqual(['Renew passport']);
  });

  it('produces a schema-valid envelope', () => {
    const t = task(1, { completed_at: one });
    const log = computeDayLog({ date: day, nodes: [t], blocks: [block(1, t.id, noon, one)], ...settings });
    expect(dayLogEntriesSchema.parse(log)).toEqual(log);
    expect(log!.v).toBe(2);
  });
});

describe('computeDayLog — determinism and truncation', () => {
  const day = '2026-05-08';
  const at = (minute: number) => `2026-05-08T${String(12 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00.000Z`;

  /** 120 blocks + 120 completions, all on the same day, all at the SAME instant. */
  function crowd(): { nodes: Node[]; blocks: ScheduleBlock[] } {
    const nodes: Node[] = [];
    const blocks: ScheduleBlock[] = [];
    for (let i = 0; i < 120; i += 1) {
      const t = task(i, { completed_at: at(30) });
      nodes.push(t);
      blocks.push(block(i, t.id, at(0), at(60)));
    }
    return { nodes, blocks };
  }

  it('caps each list at 100 and records the DROPPED count', () => {
    const log = computeDayLog({ date: day, ...crowd(), ...settings })!;
    expect(log.scheduled).toHaveLength(DAY_LOG_MAX_ENTRIES);
    expect(log.completed).toHaveLength(DAY_LOG_MAX_ENTRIES);
    expect(log.truncated).toEqual({ scheduled: 20, clocked: 0, completed: 20 });
  });

  it('omits `truncated` when nothing overflowed', () => {
    const t = task(1, { completed_at: at(10) });
    const log = computeDayLog({ date: day, nodes: [t], blocks: [], ...settings })!;
    expect(log.truncated).toBeUndefined();
  });

  it('is deep-equal under shuffled input, ordering and the cap included', () => {
    const { nodes, blocks } = crowd();
    const reference = computeDayLog({ date: day, nodes, blocks, ...settings });
    fc.assert(
      fc.property(fc.shuffledSubarray(nodes, { minLength: nodes.length }), fc.shuffledSubarray(blocks, { minLength: blocks.length }), (n, b) => {
        expect(computeDayLog({ date: day, nodes: n, blocks: b, ...settings })).toEqual(reference);
      }),
      { numRuns: 25 },
    );
  });

  it('orders scheduled by (starts_at, block_id) and completed by (completed_at, task_id)', () => {
    const early = task(1, { completed_at: at(5) });
    const late = task(2, { completed_at: at(50) });
    const log = computeDayLog({
      date: day,
      nodes: [late, early],
      blocks: [block(2, late.id, at(40), at(60)), block(1, early.id, at(0), at(30))],
      ...settings,
    })!;
    expect(log.scheduled.map((s) => s.task_id)).toEqual([early.id, late.id]);
    expect(log.completed.map((c) => c.task_id)).toEqual([early.id, late.id]);
  });

  it('breaks an exact tie by id, not by input order', () => {
    const a = task(1, { completed_at: at(10) });
    const b = task(2, { completed_at: at(10) });
    const forward = computeDayLog({ date: day, nodes: [a, b], blocks: [], ...settings })!;
    const reverse = computeDayLog({ date: day, nodes: [b, a], blocks: [], ...settings })!;
    expect(forward.completed.map((c) => c.task_id)).toEqual([a.id, b.id]);
    expect(reverse).toEqual(forward);
  });
});

describe('computeDayLogsByDate — the export path equals the client path', () => {
  it('agrees with computeDayLog on every day it produced', () => {
    const nodes = [
      task(1, { completed_at: '2026-05-08T16:00:00.000Z' }),
      task(2, { completed_at: '2026-05-09T16:00:00.000Z' }),
      task(3, { completed_at: '2026-05-09T02:00:00.000Z' }), // 22:00 EDT on the 8th
      task(4),
    ];
    const blocks = [
      block(1, nodes[0]!.id, '2026-05-08T13:00:00.000Z', '2026-05-08T14:00:00.000Z'),
      block(2, nodes[3]!.id, '2026-05-10T13:00:00.000Z', '2026-05-10T14:00:00.000Z'),
    ];
    const byDate = computeDayLogsByDate({ nodes, blocks }, settings);
    expect([...byDate.keys()].sort()).toEqual(['2026-05-08', '2026-05-09', '2026-05-10']);
    for (const [date, entries] of byDate) {
      expect(computeDayLog({ date, nodes, blocks, ...settings })).toEqual(entries);
    }
    // …and days it did NOT produce are empty for the single-day path too.
    expect(computeDayLog({ date: '2026-05-11', nodes, blocks, ...settings })).toBeNull();
  });

  it('never stores an empty day', () => {
    expect(computeDayLogsByDate({ nodes: [task(1)], blocks: [] }, settings).size).toBe(0);
  });

  it('walks a one-shot iterator exactly once', () => {
    const t = task(1, { completed_at: '2026-05-08T16:00:00.000Z' });
    const b = block(1, t.id, '2026-05-08T13:00:00.000Z', '2026-05-08T14:00:00.000Z');
    const once = <T,>(items: T[]): Iterable<T> => items[Symbol.iterator]() as unknown as Iterable<T>;
    const log = computeDayLog({ date: '2026-05-08', nodes: once([t]), blocks: once([b]), ...settings });
    expect(log?.scheduled).toHaveLength(1);
    expect(log?.completed).toHaveLength(1);
  });
});

describe('totality over dirty rows', () => {
  const day = '2026-05-08';
  const good = '2026-05-08T16:00:00.000Z';

  it('filters unusable timestamps instead of throwing', () => {
    const dirty = [
      task(1, { completed_at: 'not a date' }),
      task(2, { completed_at: '' }),
      task(3, { completed_at: '9999999-01-01T00:00:00.000Z' }),
      task(4, { completed_at: null }),
    ];
    expect(computeDayLog({ date: day, nodes: dirty, blocks: [], ...settings })).toBeNull();
  });

  it('filters blocks with unusable or missing fields', () => {
    const t = task(1);
    const blocks = [
      block(1, t.id, 'garbage', good),
      block(2, t.id, good, 'garbage'),
      { ...block(3, t.id, good, good), id: '' } as ScheduleBlock,
      { ...block(4, t.id, good, good), task_id: '' } as ScheduleBlock,
    ];
    expect(computeDayLog({ date: day, nodes: [t], blocks, ...settings })).toBeNull();
  });

  it('survives null-ish rows and non-string titles', () => {
    const weird = { ...task(1, { completed_at: good }), title: undefined } as unknown as Node;
    const nodes = [weird, null as unknown as Node];
    const log = computeDayLog({ date: day, nodes, blocks: [null as unknown as ScheduleBlock], ...settings });
    expect(log!.completed[0]!.title).toBe('');
  });

  it('treats a null completion_disposition as `completed`', () => {
    const t = task(1, { completed_at: good, completion_disposition: null });
    expect(computeDayLog({ date: day, nodes: [t], blocks: [], ...settings })!.completed[0]!.disposition)
      .toBe('completed');
  });

  it('fuzz: arbitrary junk rows never throw', () => {
    const junk = fc.record({
      id: fc.oneof(fc.string(), fc.constant(null), fc.integer()),
      deleted_at: fc.oneof(fc.constant(null), fc.string()),
      completed_at: fc.oneof(fc.constant(null), fc.string(), fc.integer()),
      completion_disposition: fc.oneof(fc.constant(null), fc.string()),
      title: fc.oneof(fc.string(), fc.constant(null), fc.integer()),
      status: fc.oneof(fc.constant('committed'), fc.string()),
      superseded_at: fc.oneof(fc.constant(null), fc.string()),
      task_id: fc.oneof(fc.string(), fc.constant(null)),
      starts_at: fc.oneof(fc.string(), fc.constant(null), fc.integer()),
      ends_at: fc.oneof(fc.string(), fc.constant(null), fc.integer()),
    });
    fc.assert(
      fc.property(fc.array(junk, { maxLength: 12 }), (rows) => {
        const nodes = rows as unknown as Node[];
        const blocks = rows as unknown as ScheduleBlock[];
        expect(() => computeDayLog({ date: '2026-05-08', nodes, blocks, ...settings })).not.toThrow();
        expect(() => computeDayLogsByDate({ nodes, blocks }, settings)).not.toThrow();
      }),
      { numRuns: 100 },
    );
  });
});

describe('rendering (D7)', () => {
  const day = '2026-05-08';

  const entries = (): DayLogEntries => {
    const planned = task(1, { title: 'Write the April retro 📝', completed_at: '2026-05-08T18:20:00.000Z' });
    const adhoc = task(2, { title: 'Fix the flaky test', completed_at: '2026-05-08T19:05:00.000Z' });
    const descoped = task(3, { title: 'Old idea', completed_at: '2026-05-08T20:00:00.000Z', completion_disposition: 'obsolete' });
    const upcoming = task(4, { title: 'Review PRs' });
    return computeDayLog({
      date: day,
      nodes: [planned, adhoc, descoped, upcoming],
      blocks: [
        block(1, planned.id, '2026-05-08T17:00:00.000Z', '2026-05-08T18:30:00.000Z'),
        block(2, upcoming.id, '2026-05-08T21:00:00.000Z', '2026-05-08T22:00:00.000Z'),
      ],
      ...settings,
    })!;
  };

  it('formats HH:mm in the user timezone without Intl.Segmenter', () => {
    expect(formatDayLogTime('2026-05-08T17:00:00.000Z', NY)).toBe('13:00');
    expect(formatDayLogTime('2026-05-08T17:00:00.000Z', 'UTC')).toBe('17:00');
    expect(formatDayLogTime('2026-05-08T17:00:00.000Z', 'Mars/Olympus')).toBe('13:00'); // default zone
    expect(formatDayLogTime('nope', NY)).toBe('--:--');
  });

  it('renders the markdown golden', () => {
    expect(renderDayLogMarkdown(entries(), { timezone: NY })).toBe(
      [
        '### Day log',
        '',
        '**Scheduled**',
        '',
        '- [x] 13:00–14:30 Write the April retro 📝',
        '- [ ] 17:00–18:00 Review PRs',
        '',
        '**Completed**',
        '',
        '- 14:20 Write the April retro 📝',
        '- 15:05 Fix the flaky test (unplanned)',
        '- 16:00 Old idea (unplanned) (descoped)',
        '',
      ].join('\n'),
    );
  });

  it('renders "+N more" for a truncated list', () => {
    const many: DayLogEntries = {
      v: 2,
      scheduled: [],
      clocked: [],
      clocked_minutes: 0,
      completed: [],
      truncated: { scheduled: 0, clocked: 0, completed: 7 },
    };
    many.completed.push({
      task_id: idOf(1),
      title: 'One of many',
      project: null,
      vision: null,
      completed_at: '2026-05-08T17:00:00.000Z',
      disposition: 'completed',
      planned: true,
    });
    expect(renderDayLogMarkdown(many, { timezone: NY })).toContain('- +7 more');
  });

  it('omits a section that has no lines', () => {
    const t = task(1, { completed_at: '2026-05-08T17:00:00.000Z' });
    const md = renderDayLogMarkdown(computeDayLog({ date: day, nodes: [t], blocks: [], ...settings })!, { timezone: NY });
    expect(md).not.toContain('**Scheduled**');
    expect(md).toContain('**Completed**');
  });

  it('flattens a multi-line title so it cannot break out of the list', () => {
    const t = task(1, { title: 'line one\nline two', completed_at: '2026-05-08T17:00:00.000Z' });
    const md = renderDayLogMarkdown(computeDayLog({ date: day, nodes: [t], blocks: [], ...settings })!, { timezone: NY });
    expect(md).toContain('- 13:00 line one line two');
    expect(md.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(1);
  });

  it('renders a blank title as (untitled)', () => {
    const t = task(1, { title: '   ', completed_at: '2026-05-08T17:00:00.000Z' });
    const md = renderDayLogMarkdown(computeDayLog({ date: day, nodes: [t], blocks: [], ...settings })!, { timezone: NY });
    expect(md).toContain('(untitled)');
  });
});

describe('composeDayMarkdown (D7) — content is verbatim', () => {
  const log = computeDayLog({
    date: '2026-05-08',
    nodes: [task(1, { title: 'Ship it 🚀', completed_at: '2026-05-08T17:00:00.000Z' })],
    blocks: [],
    ...settings,
  })!;

  it('appends after a deterministic separator and keeps content byte-exact', () => {
    const content = '# Kickoff\n\nStarted the **build** 🚀\n\n- [ ] one';
    const composed = composeDayMarkdown(content, log, { timezone: NY });
    expect(composed.startsWith(content)).toBe(true);
    expect(composed.slice(content.length)).toBe(`\n\n---\n\n${renderDayLogMarkdown(log, { timezone: NY })}`);
  });

  it('returns the section alone for a log-only day (empty note)', () => {
    expect(composeDayMarkdown('', log, { timezone: NY })).toBe(renderDayLogMarkdown(log, { timezone: NY }));
  });

  it('returns content untouched when there is no log', () => {
    expect(composeDayMarkdown('just a note', null)).toBe('just a note');
    expect(composeDayMarkdown('just a note', undefined)).toBe('just a note');
    const empty: DayLogEntries = { v: 2, scheduled: [], clocked: [], clocked_minutes: 0, completed: [] };
    expect(composeDayMarkdown('just a note', empty)).toBe('just a note');
    expect(isDayLogEmpty(empty)).toBe(true);
  });

  it('property: content is always a verbatim prefix of the composed file', () => {
    fc.assert(
      fc.property(fc.string(), fc.option(fc.constant(log), { nil: null }), (content, entries) => {
        expect(composeDayMarkdown(content, entries, { timezone: NY }).startsWith(content)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});

describe('computeDayLog — clocked time + project/vision attribution', () => {
  const day = '2026-05-08';
  // vision 1 › roadmap 2 › project 3 › task 4;  vision 5 › project 6 › task 7
  const tree: Node[] = [
    makeNode({ id: idOf(1), node_type: 'vision', title: 'Health' }),
    makeNode({ id: idOf(2), node_type: 'roadmap', parent_id: idOf(1), title: 'Roadmap' }),
    makeNode({ id: idOf(3), node_type: 'project', parent_id: idOf(2), title: 'Marathon' }),
    makeNode({ id: idOf(4), node_type: 'task', parent_id: idOf(3), title: 'Long run' }),
    makeNode({ id: idOf(5), node_type: 'vision', title: 'Craft' }),
    makeNode({ id: idOf(6), node_type: 'project', parent_id: idOf(5), title: 'Novel' }),
    makeNode({ id: idOf(7), node_type: 'task', parent_id: idOf(6), title: 'Draft ch. 3' }),
  ];
  const runStart = '2026-05-08T12:00:00.000Z'; // 08:00 EDT
  const runEnd = '2026-05-08T13:30:00.000Z'; // 09:30 EDT → 90 min
  const entries = [
    makeEntry({ id: idOf(501), task_id: idOf(4), started_at: runStart, ended_at: runEnd }),
    makeEntry({ id: idOf(502), task_id: idOf(7), started_at: '2026-05-08T18:00:00.000Z', ended_at: '2026-05-08T18:45:00.000Z' }),
  ];

  it('logs clocked time per entry with its duration and the day total', () => {
    const log = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries: entries, ...settings })!;
    expect(log.clocked.map((c) => [c.entry_id, c.minutes])).toEqual([[idOf(501), 90], [idOf(502), 45]]);
    expect(log.clocked_minutes).toBe(135);
  });

  it('rolls each line up to its nearest project and vision', () => {
    const log = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries: entries, ...settings })!;
    expect(log.clocked[0]).toMatchObject({
      project: { id: idOf(3), title: 'Marathon' },
      vision: { id: idOf(1), title: 'Health' },
    });
    expect(log.clocked[1]).toMatchObject({ project: { id: idOf(6) }, vision: { id: idOf(5) } });
  });

  it('attributes scheduled and completed lines too, and leaves a rootless task unattributed', () => {
    const loose = makeNode({ id: idOf(8), node_type: 'task', title: 'Loose', completed_at: '2026-05-08T17:00:00.000Z' });
    const done = makeNode({ id: idOf(9), node_type: 'task', parent_id: idOf(3), title: 'Stretch', completed_at: '2026-05-08T17:30:00.000Z' });
    const b = block(1, idOf(4), '2026-05-08T20:00:00.000Z', '2026-05-08T21:00:00.000Z');
    const log = computeDayLog({ date: day, nodes: [...tree, loose, done], blocks: [b], ...settings })!;
    expect(log.scheduled[0]?.project?.id).toBe(idOf(3));
    expect(log.completed.find((c) => c.task_id === loose.id)).toMatchObject({ project: null, vision: null });
    expect(log.completed.find((c) => c.task_id === done.id)?.vision?.id).toBe(idOf(1));
  });

  it('a running clock has no end and no duration, and adds nothing to the total', () => {
    const running = makeEntry({ id: idOf(503), task_id: idOf(4), started_at: runStart, ended_at: null });
    const log = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries: [running], ...settings })!;
    expect(log.clocked[0]).toMatchObject({ ended_at: null, minutes: null });
    expect(log.clocked_minutes).toBe(0);
    expect(renderDayLogMarkdown(log, { timezone: NY })).toContain('- 08:00– (running) Long run');
  });

  it('buckets a clock to the day it STARTED on, and a clock-only day is not empty', () => {
    // 23:30 EDT on the 8th → 00:30 on the 9th: still the 8th.
    const late = makeEntry({ id: idOf(504), task_id: idOf(4), started_at: '2026-05-09T03:30:00.000Z', ended_at: '2026-05-09T04:30:00.000Z' });
    const facts = { nodes: tree, blocks: [], timeEntries: [late] };
    expect(computeDayLog({ date: '2026-05-08', ...facts, ...settings })?.clocked).toHaveLength(1);
    expect(computeDayLog({ date: '2026-05-09', ...facts, ...settings })).toBeNull();
  });

  it('skips deleted entries, entries on a gone task, and dirty timestamps', () => {
    const facts = {
      nodes: tree,
      blocks: [],
      timeEntries: [
        makeEntry({ id: idOf(510), task_id: idOf(4), started_at: runStart, ended_at: runEnd, deleted_at: runEnd }),
        makeEntry({ id: idOf(511), task_id: idOf(99), started_at: runStart, ended_at: runEnd }),
        makeEntry({ id: idOf(512), task_id: idOf(4), started_at: 'nope', ended_at: runEnd }),
      ],
    };
    expect(computeDayLog({ date: day, ...facts, ...settings })).toBeNull();
  });

  it('shows a session trimmed back to its own start as finished with 0 minutes, not as running', () => {
    const none = makeEntry({ id: idOf(515), task_id: idOf(4), started_at: runStart, ended_at: runStart, original_ended_at: runEnd, edited: true });
    const log = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries: [none], ...settings })!;
    expect(log.clocked[0]).toMatchObject({ ended_at: runStart, minutes: 0, edited: true, original_ended_at: runEnd });
    expect(log.clocked_minutes ?? 0).toBe(0);
    expect(dayLogEntriesSchema.safeParse(log).success).toBe(true);
    expect(renderDayLogMarkdown(log, { timezone: NY })).not.toContain('running');
  });

  it('treats a backwards end as still running rather than a negative duration', () => {
    const odd = makeEntry({ id: idOf(513), task_id: idOf(4), started_at: runEnd, ended_at: runStart });
    const log = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries: [odd], ...settings })!;
    expect(log.clocked[0]?.minutes).toBeNull();
  });

  it('survives a parent cycle without looping', () => {
    const a = makeNode({ id: idOf(20), node_type: 'task', parent_id: idOf(21), title: 'A' });
    const c = makeNode({ id: idOf(21), node_type: 'task', parent_id: idOf(20), title: 'B' });
    const e = makeEntry({ id: idOf(514), task_id: idOf(20), started_at: runStart, ended_at: runEnd });
    const log = computeDayLog({ date: day, nodes: [a, c], blocks: [], timeEntries: [e], ...settings })!;
    expect(log.clocked[0]).toMatchObject({ project: null, vision: null });
  });

  it('overlapping timers (split focus) split only the overlapping portion, note split, and never exceed wall time', () => {
    // Task 4: 08:00–09:30 (overlaps Task 7 during 08:15–08:45 and 09:00–09:30) → 30m solo + 60m/2 = 60m (split)
    // Task 7 #1: 08:15–08:45 (overlaps Task 4) → 30m/2 = 15m (split)
    // Task 7 #2: 09:00–10:00 (overlaps Task 4 09:00–09:30, solo 09:30–10:00) → 15m + 30m = 45m (split)
    const both = [
      makeEntry({ id: idOf(520), task_id: idOf(4), started_at: runStart, ended_at: runEnd }),
      makeEntry({ id: idOf(521), task_id: idOf(7), started_at: '2026-05-08T13:00:00.000Z', ended_at: '2026-05-08T14:00:00.000Z' }),
      makeEntry({ id: idOf(522), task_id: idOf(7), started_at: '2026-05-08T12:15:00.000Z', ended_at: '2026-05-08T12:45:00.000Z' }),
    ];
    const log = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries: both, ...settings })!;
    expect(log.clocked.map((c) => [c.minutes, c.split])).toEqual([
      [60, true],
      [15, true],
      [45, true],
    ]);
    expect(log.clocked_minutes).toBe(120);
    expect(dayLogEntriesSchema.safeParse(log).success).toBe(true);
    // a filter narrows to one project's lines and keeps their split-credited total
    expect(filterDayLog(log, { project_id: idOf(3), vision_id: null })?.clocked_minutes).toBe(60);
    expect(filterDayLog(log, { project_id: idOf(6), vision_id: null })?.clocked_minutes).toBe(60);
    // markdown notes split sessions without touching unsplit ones
    const md = renderDayLogMarkdown(log, { timezone: NY });
    expect(md).toContain('- 08:00–09:30 (1h, split) Long run');
    expect(md).toContain('- 08:15–08:45 (15m, split) Draft ch. 3');
    expect(md).toContain('- 09:00–10:00 (45m, split) Draft ch. 3');
  });

  it('staggered multi-clockin (A&B 1h, A alone 1h, B&C 1h) totals 3h and marks split only on overlapping entries', () => {
    const taskC = makeNode({ id: idOf(10), node_type: 'task', parent_id: idOf(6), title: 'Edit ch. 3' });
    const solo = makeEntry({ id: idOf(530), task_id: idOf(10), started_at: '2026-05-08T17:00:00.000Z', ended_at: '2026-05-08T17:30:00.000Z' });
    const staggered = [
      // 12:00–14:00 (08:00–10:00 EDT): Task 4 runs 2h (first 1h with Task 7, second 1h alone) → 90m (split)
      makeEntry({ id: idOf(531), task_id: idOf(4), started_at: '2026-05-08T12:00:00.000Z', ended_at: '2026-05-08T14:00:00.000Z' }),
      // 12:00–13:00 (08:00–09:00 EDT): Task 7 with Task 4 → 30m (split)
      makeEntry({ id: idOf(532), task_id: idOf(7), started_at: '2026-05-08T12:00:00.000Z', ended_at: '2026-05-08T13:00:00.000Z' }),
      // 14:00–15:00 (10:00–11:00 EDT): Task 7 & Task 10 together → 30m each (split)
      makeEntry({ id: idOf(533), task_id: idOf(7), started_at: '2026-05-08T14:00:00.000Z', ended_at: '2026-05-08T15:00:00.000Z' }),
      makeEntry({ id: idOf(534), task_id: idOf(10), started_at: '2026-05-08T14:00:00.000Z', ended_at: '2026-05-08T15:00:00.000Z' }),
    ];
    const log = computeDayLog({ date: day, nodes: [...tree, taskC], blocks: [], timeEntries: staggered, ...settings })!;
    expect(log.clocked_minutes).toBe(180);
    expect(log.clocked.map((c) => [c.entry_id, c.minutes, c.split])).toEqual([
      [idOf(531), 90, true],
      [idOf(532), 30, true],
      [idOf(533), 30, true],
      [idOf(534), 30, true],
    ]);
    // adding a separate unsplit 30m session does not mark it split
    const withSolo = computeDayLog({ date: day, nodes: [...tree, taskC], blocks: [], timeEntries: [...staggered, solo], ...settings })!;
    expect(withSolo.clocked_minutes).toBe(210);
    const soloLine = withSolo.clocked.find((c) => c.entry_id === idOf(530))!;
    expect(soloLine.minutes).toBe(30);
    expect(soloLine.split).toBeUndefined();
  });

  it('splits overlaps across the day-reset boundary identically in single-day and by-date paths', () => {
    // 03:30–05:00 EDT on May 9 → bucketed to May 8 (before 04:00 reset)
    const late = makeEntry({ id: idOf(540), task_id: idOf(4), started_at: '2026-05-09T07:30:00.000Z', ended_at: '2026-05-09T09:00:00.000Z' });
    // 04:00–05:00 EDT on May 9 → bucketed to May 9 (overlaps `late` for 1h)
    const next = makeEntry({ id: idOf(541), task_id: idOf(7), started_at: '2026-05-09T08:00:00.000Z', ended_at: '2026-05-09T09:00:00.000Z' });
    const facts = { nodes: tree, blocks: [], timeEntries: [late, next] };
    const day8 = computeDayLog({ date: '2026-05-08', ...facts, ...settings })!;
    const day9 = computeDayLog({ date: '2026-05-09', ...facts, ...settings })!;
    expect(day8.clocked[0]).toMatchObject({ minutes: 60, split: true });
    expect(day8.clocked_minutes).toBe(60);
    expect(day9.clocked[0]).toMatchObject({ minutes: 30, split: true });
    expect(day9.clocked_minutes).toBe(30);
    // filtered day 9 preserves the cross-day split
    expect(filterDayLog(day9, { project_id: idOf(6), vision_id: null })?.clocked_minutes).toBe(30);
    // by-date agrees
    const byDate = computeDayLogsByDate(facts, settings);
    expect(byDate.get('2026-05-08')).toEqual(day8);
    expect(byDate.get('2026-05-09')).toEqual(day9);
  });

  it('applies focus_factor to counted minutes and marks edited logs with an asterisk in markdown', () => {
    const focused = makeEntry({
      id: idOf(550),
      task_id: idOf(4),
      started_at: '2026-05-08T12:00:00.000Z',
      ended_at: '2026-05-08T13:00:00.000Z',
      focus_factor: 0.5,
      original_started_at: '2026-05-08T12:15:00.000Z',
      original_ended_at: null,
      edited: true,
    });
    const plain = makeEntry({
      id: idOf(551),
      task_id: idOf(7),
      started_at: '2026-05-08T14:00:00.000Z',
      ended_at: '2026-05-08T15:00:00.000Z',
      focus_factor: 1.0,
    });
    const log = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries: [focused, plain], ...settings })!;
    expect(log.clocked_minutes).toBe(90); // 60 * 0.5 + 60 * 1.0
    expect(log.clocked[0]).toMatchObject({
      minutes: 30,
      focus_factor: 0.5,
      edited: true,
      original_started_at: '2026-05-08T12:15:00.000Z',
      original_ended_at: null,
    });
    expect(log.clocked[1]!.edited).toBeUndefined();
    expect(filterDayLog(log, { project_id: idOf(3), vision_id: null })?.clocked_minutes).toBe(30);
    expect(dayLogEntriesSchema.safeParse(log).success).toBe(true);
    const md = renderDayLogMarkdown(log, { timezone: NY });
    expect(md).toContain('**Clocked** — 1h 30m');
    expect(md).toContain('- 08:00–09:00* (30m) Long run');
    expect(md).toContain('- 10:00–11:00 (1h) Draft ch. 3');
  });

  it('the day total counts every entry even when the list is capped', () => {
    const many = Array.from({ length: DAY_LOG_MAX_ENTRIES + 5 }, (_, i) =>
      makeEntry({
        id: idOf(600 + i),
        task_id: idOf(4),
        started_at: new Date(Date.parse(runStart) + i * 60_000).toISOString(),
        ended_at: new Date(Date.parse(runStart) + i * 60_000 + 30_000 * 2).toISOString(),
      }),
    );
    const log = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries: many, ...settings })!;
    expect(log.clocked).toHaveLength(DAY_LOG_MAX_ENTRIES);
    expect(log.truncated?.clocked).toBe(5);
    expect(log.clocked_minutes).toBe(DAY_LOG_MAX_ENTRIES + 5);
  });

  it('is deterministic under row order and matches the by-date path', () => {
    const forward = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries: entries, ...settings });
    const reversed = computeDayLog({ date: day, nodes: [...tree].reverse(), blocks: [], timeEntries: [...entries].reverse(), ...settings });
    expect(reversed).toEqual(forward);
    const byDate = computeDayLogsByDate({ nodes: tree, blocks: [], timeEntries: entries }, settings);
    expect(byDate.get(day)).toEqual(forward);
    expect(dayLogEntriesSchema.safeParse(forward).success).toBe(true);
  });

  it('renders a Clocked section with the total, between Scheduled and Completed', () => {
    const done = makeNode({ id: idOf(9), node_type: 'task', parent_id: idOf(3), title: 'Stretch', completed_at: '2026-05-08T17:30:00.000Z' });
    const b = block(1, idOf(4), '2026-05-08T20:00:00.000Z', '2026-05-08T21:00:00.000Z');
    const log = computeDayLog({ date: day, nodes: [...tree, done], blocks: [b], timeEntries: entries, ...settings })!;
    const md = renderDayLogMarkdown(log, { timezone: NY });
    expect(md).toContain('**Clocked** — 2h 15m');
    expect(md).toContain('- 08:00–09:30 (1h 30m) Long run');
    expect(md).toContain('- 14:00–14:45 (45m) Draft ch. 3');
    expect(md.indexOf('**Scheduled**')).toBeLessThan(md.indexOf('**Clocked**'));
    expect(md.indexOf('**Clocked**')).toBeLessThan(md.indexOf('**Completed**'));
  });
});

describe('formatDayLogDuration', () => {
  it('formats whole minutes', () => {
    expect(formatDayLogDuration(0)).toBe('0m');
    expect(formatDayLogDuration(45)).toBe('45m');
    expect(formatDayLogDuration(60)).toBe('1h');
    expect(formatDayLogDuration(135)).toBe('2h 15m');
    expect(formatDayLogDuration(-5)).toBe('0m');
    expect(formatDayLogDuration(Number.NaN)).toBe('0m');
  });
});

describe('filterDayLog / dayLogRefs — narrowing by project and vision', () => {
  const day = '2026-05-08';
  const tree: Node[] = [
    makeNode({ id: idOf(1), node_type: 'vision', title: 'Health' }),
    makeNode({ id: idOf(3), node_type: 'project', parent_id: idOf(1), title: 'Marathon' }),
    makeNode({ id: idOf(4), node_type: 'task', parent_id: idOf(3), title: 'Long run' }),
    makeNode({ id: idOf(5), node_type: 'vision', title: 'Craft' }),
    makeNode({ id: idOf(6), node_type: 'project', parent_id: idOf(5), title: 'Novel' }),
    makeNode({ id: idOf(7), node_type: 'task', parent_id: idOf(6), title: 'Draft', completed_at: '2026-05-08T19:00:00.000Z' }),
  ];
  const timeEntries = [
    makeEntry({ id: idOf(501), task_id: idOf(4), started_at: '2026-05-08T12:00:00.000Z', ended_at: '2026-05-08T13:00:00.000Z' }),
    makeEntry({ id: idOf(502), task_id: idOf(7), started_at: '2026-05-08T18:00:00.000Z', ended_at: '2026-05-08T18:30:00.000Z' }),
  ];
  const log = computeDayLog({ date: day, nodes: tree, blocks: [], timeEntries, ...settings })!;

  it('no filter returns the log unchanged', () => {
    expect(filterDayLog(log, { project_id: null, vision_id: null })).toBe(log);
    expect(filterDayLog(null, { project_id: idOf(3), vision_id: null })).toBeNull();
  });

  it('narrows every list and recomputes the clocked total', () => {
    const out = filterDayLog(log, { project_id: idOf(6), vision_id: null })!;
    expect(out.clocked.map((c) => c.entry_id)).toEqual([idOf(502)]);
    expect(out.completed.map((c) => c.task_id)).toEqual([idOf(7)]);
    expect(out.clocked_minutes).toBe(30);
  });

  it('a vision filter keeps everything under it', () => {
    expect(filterDayLog(log, { project_id: null, vision_id: idOf(1) })?.clocked.map((c) => c.entry_id)).toEqual([idOf(501)]);
  });

  it('both set means BOTH must match, and a miss yields null', () => {
    expect(filterDayLog(log, { project_id: idOf(3), vision_id: idOf(5) })).toBeNull();
    expect(filterDayLog(log, { project_id: idOf(99), vision_id: null })).toBeNull();
  });

  it('lists the distinct projects and visions of a day, A–Z', () => {
    const refs = dayLogRefs(log);
    expect(refs.projects.map((p) => p.title)).toEqual(['Marathon', 'Novel']);
    expect(refs.visions.map((v) => v.title)).toEqual(['Craft', 'Health']);
    expect(dayLogRefs(null)).toEqual({ projects: [], visions: [] });
  });
});
describe('breaks — an event of the day, not work', () => {
  const day = '2026-05-08';
  // 14:26–14:40 EDT on the 8th: 14 minutes against 10 planned
  const brk = { id: idOf(7001), started_at: '2026-05-08T18:26:00.000Z', ended_at: '2026-05-08T18:40:00.000Z', planned_minutes: 10, deleted_at: null };
  const p = makeNode({ id: idOf(7100), node_type: 'project', title: 'Proj' });
  const t = makeNode({ id: idOf(7101), node_type: 'task', parent_id: p.id, title: 'Work' });
  const worked = makeEntry({ id: idOf(7200), task_id: t.id, started_at: '2026-05-08T17:00:00.000Z', ended_at: '2026-05-08T18:00:00.000Z' });

  it('a day with only a break has a log, and the break carries its length and plan', () => {
    const log = computeDayLog({ date: day, nodes: [], blocks: [], breaks: [brk], ...settings });
    expect(log).not.toBeNull();
    expect(isDayLogEmpty(log)).toBe(false);
    expect(log!.breaks).toEqual([{ break_id: brk.id, started_at: brk.started_at, ended_at: brk.ended_at, minutes: 14, planned_minutes: 10 }]);
    expect(dayLogEntriesSchema.safeParse(log).success).toBe(true);
  });

  it('is bucketed to the day it started on, adds nothing to the clocked total, and is absent on a day without one', () => {
    const late = { ...brk, id: idOf(7002), started_at: '2026-05-09T07:50:00.000Z', ended_at: '2026-05-09T08:10:00.000Z' }; // 03:50 EDT → the 8th
    const log = computeDayLog({ date: day, nodes: [p, t], blocks: [], timeEntries: [worked], breaks: [late, brk], ...settings })!;
    expect(log.breaks?.map((b) => b.break_id)).toEqual([brk.id, late.id]); // oldest first
    expect(log.clocked_minutes).toBe(60);
    const plain = computeDayLog({ date: day, nodes: [p, t], blocks: [], timeEntries: [worked], ...settings })!;
    expect('breaks' in plain).toBe(false);
    expect(computeDayLog({ date: '2026-05-09', nodes: [], blocks: [], breaks: [late, brk], ...settings })).toBeNull();
  });

  it('skips deleted and backwards rows, and the by-date path agrees', () => {
    const gone = { ...brk, id: idOf(7003), deleted_at: '2026-05-08T19:00:00.000Z' };
    const backwards = { ...brk, id: idOf(7004), ended_at: '2026-05-08T18:00:00.000Z' };
    const log = computeDayLog({ date: day, nodes: [], blocks: [], breaks: [gone, backwards, brk], ...settings })!;
    expect(log.breaks?.map((b) => b.break_id)).toEqual([brk.id]);
    expect(computeDayLogsByDate({ nodes: [], blocks: [], breaks: [gone, backwards, brk] }, settings).get(day)).toEqual(log);
  });

  it('is hidden when the log is narrowed to a project (it belongs to none)', () => {
    const log = computeDayLog({ date: day, nodes: [p, t], blocks: [], timeEntries: [worked], breaks: [brk], ...settings })!;
    const narrowed = filterDayLog(log, { project_id: p.id, vision_id: null })!;
    expect(narrowed.breaks).toBeUndefined();
    expect(narrowed.clocked).toHaveLength(1);
    const onlyBreak = computeDayLog({ date: day, nodes: [p], blocks: [], breaks: [brk], ...settings });
    expect(filterDayLog(onlyBreak, { project_id: p.id, vision_id: null })).toBeNull();
  });

  it('renders a Breaks section — times, length, how far over — with no emoji', () => {
    const md = renderDayLogMarkdown(computeDayLog({ date: day, nodes: [], blocks: [], breaks: [brk], ...settings })!, { timezone: NY });
    expect(md).toContain('**Breaks** — 14m');
    expect(md).toContain('- 14:26–14:40 (14m) Break · 4m over the 10m planned');
    expect(md).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
describe('timezone changes — a note beside the day, never time', () => {
  const day = '2026-05-08';
  const p = makeNode({ id: idOf(8100), node_type: 'project', title: 'Proj' });
  const t = makeNode({ id: idOf(8101), node_type: 'task', parent_id: p.id, title: 'Work' });
  // a session 13:00–15:00 EDT, and the device moved to Tokyo at 14:00 EDT, mid-session
  const worked = makeEntry({ id: idOf(8200), task_id: t.id, started_at: '2026-05-08T17:00:00.000Z', ended_at: '2026-05-08T19:00:00.000Z' });
  const moved = { id: idOf(8001), changed_at: '2026-05-08T18:00:00.000Z', from_timezone: NY, to_timezone: 'Asia/Tokyo', cause: 'device' as const, deleted_at: null };
  const picked = { ...moved, id: idOf(8002), changed_at: '2026-05-08T16:00:00.000Z', from_timezone: 'Europe/London', to_timezone: NY, cause: 'manual' as const };

  it('lists the day’s changes oldest first and leaves the clocked time exactly as logged', () => {
    const log = computeDayLog({ date: day, nodes: [p, t], blocks: [], timeEntries: [worked], timezoneChanges: [moved, picked], ...settings })!;
    expect(log.timezone_changes).toEqual([
      { change_id: picked.id, changed_at: picked.changed_at, from_timezone: 'Europe/London', to_timezone: NY, cause: 'manual' },
      { change_id: moved.id, changed_at: moved.changed_at, from_timezone: NY, to_timezone: 'Asia/Tokyo', cause: 'device' },
    ]);
    expect(log.clocked[0]!.minutes).toBe(120); // instants: the zone change adds or removes nothing
    expect(log.clocked_minutes).toBe(120);
    expect(dayLogEntriesSchema.safeParse(log).success).toBe(true);
    const plain = computeDayLog({ date: day, nodes: [p, t], blocks: [], timeEntries: [worked], ...settings })!;
    expect('timezone_changes' in plain).toBe(false);
    expect({ ...log, timezone_changes: undefined }).toEqual({ ...plain, timezone_changes: undefined });
  });

  it('alone does not make a day show a log, skips deleted rows, and the by-date path agrees', () => {
    expect(computeDayLog({ date: day, nodes: [], blocks: [], timezoneChanges: [moved], ...settings })).toBeNull();
    const gone = { ...moved, id: idOf(8003), deleted_at: '2026-05-08T20:00:00.000Z' };
    const log = computeDayLog({ date: day, nodes: [p, t], blocks: [], timeEntries: [worked], timezoneChanges: [gone, moved], ...settings })!;
    expect(log.timezone_changes?.map((c) => c.change_id)).toEqual([moved.id]);
    expect(computeDayLogsByDate({ nodes: [p, t], blocks: [], timeEntries: [worked], timezoneChanges: [gone, moved] }, settings).get(day)).toEqual(log);
  });

  it('is hidden when the log is narrowed to a project (it belongs to none)', () => {
    const log = computeDayLog({ date: day, nodes: [p, t], blocks: [], timeEntries: [worked], timezoneChanges: [moved], ...settings })!;
    expect(filterDayLog(log, { project_id: p.id, vision_id: null })!.timezone_changes).toBeUndefined();
  });

  it('renders a Timezone changes section in the .md, with no emoji', () => {
    const md = renderDayLogMarkdown(computeDayLog({ date: day, nodes: [p, t], blocks: [], timeEntries: [worked], timezoneChanges: [moved, picked], ...settings })!, { timezone: NY });
    expect(md).toContain('**Timezone changes**');
    expect(md).toContain('- 12:00 Europe/London → America/New_York (set by hand)');
    expect(md).toContain('- 14:00 America/New_York → Asia/Tokyo (device moved)');
    expect(md).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('unified timeblocks & breaks in day log', () => {
  const day = '2026-05-08';

  it('reads unified break timeblocks from schedule_blocks and deduplicates against legacy breaks rows', () => {
    const unifiedBreak = makeBlock({
      id: idOf(9001),
      task_id: null,
      block_kind: 'break',
      title: 'Break',
      planned_minutes: 10,
      starts_at: '2026-05-08T18:26:00.000Z',
      ends_at: '2026-05-08T18:40:00.000Z',
    });
    const legacyDuplicate = {
      id: idOf(9001),
      started_at: '2026-05-08T18:26:00.000Z',
      ended_at: '2026-05-08T18:40:00.000Z',
      planned_minutes: 10,
      deleted_at: null,
    };
    const log = computeDayLog({
      date: day,
      nodes: [],
      blocks: [unifiedBreak],
      breaks: [legacyDuplicate],
      ...settings,
    })!;
    expect(log.breaks).toHaveLength(1);
    expect(log.breaks![0]).toEqual({
      break_id: unifiedBreak.id,
      started_at: unifiedBreak.starts_at,
      ended_at: unifiedBreak.ends_at,
      minutes: 14,
      planned_minutes: 10,
    });
    expect(log.scheduled).toHaveLength(0);
    expect(dayLogEntriesSchema.safeParse(log).success).toBe(true);
  });

  it('includes non-task blocked-off timeblocks in scheduled log with task_id: null and renders cleanly in markdown', () => {
    const blocked = makeBlock({
      id: idOf(9002),
      task_id: null,
      block_kind: 'timeblock',
      title: 'Dentist appointment',
      blocks_others: true,
      starts_at: '2026-05-08T14:00:00.000Z',
      ends_at: '2026-05-08T15:00:00.000Z',
    });
    const log = computeDayLog({
      date: day,
      nodes: [],
      blocks: [blocked],
      ...settings,
    })!;
    expect(log.scheduled).toHaveLength(1);
    expect(log.scheduled[0]).toMatchObject({
      block_id: blocked.id,
      task_id: null,
      title: 'Dentist appointment',
      blocks_others: true,
      done: false,
    });
    expect(dayLogEntriesSchema.safeParse(log).success).toBe(true);
    const md = renderDayLogMarkdown(log, { timezone: NY });
    expect(md).toContain('- 10:00–11:00 Dentist appointment (blocked)');
  });

  it('files an all-day item under its calendar date despite the 4am reset, and prints it as All day', () => {
    const allDay = makeBlock({
      id: idOf(9003),
      task_id: null,
      block_kind: 'timeblock',
      title: 'Conference',
      // New York midnight → midnight: before the reset hour, so a timed block
      // here would read as the day before
      starts_at: '2026-05-08T04:00:00.000Z',
      ends_at: '2026-05-09T04:00:00.000Z',
      all_day: true,
    });
    const log = computeDayLog({ date: day, nodes: [], blocks: [allDay], ...settings })!;
    expect(log.scheduled).toHaveLength(1);
    expect(log.scheduled[0]).toMatchObject({ block_id: allDay.id, title: 'Conference', all_day: true });
    expect(dayLogEntriesSchema.safeParse(log).success).toBe(true);
    expect(renderDayLogMarkdown(log, { timezone: NY })).toContain('- All day Conference');
    expect(computeDayLog({ date: '2026-05-07', nodes: [], blocks: [allDay], ...settings })?.scheduled ?? []).toHaveLength(0);
  });

  it('files an all-day item under every day it runs over', () => {
    const trip = makeBlock({ id: idOf(9004), task_id: null, block_kind: 'timeblock', title: 'Trip', starts_at: '2026-05-08T04:00:00.000Z', ends_at: '2026-05-11T04:00:00.000Z', all_day: true });
    const on = (date: string) => (computeDayLog({ date, nodes: [], blocks: [trip], ...settings })?.scheduled ?? []).map((s) => s.title);
    expect(['2026-05-07', '2026-05-08', '2026-05-09', '2026-05-10', '2026-05-11'].map(on)).toEqual([[], ['Trip'], ['Trip'], ['Trip'], []]);
    expect([...computeDayLogsByDate({ nodes: [], blocks: [trip] }, settings).keys()].sort()).toEqual(['2026-05-08', '2026-05-09', '2026-05-10']);
  });
});