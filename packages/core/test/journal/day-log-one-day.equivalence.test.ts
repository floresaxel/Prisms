/**
 * One day's log passes over the rest of the history without reading it. It must be
 * exactly the day the log of every day holds, which reads everything: sessions over
 * several days, shares taken by a session of another day, timestamps written in any
 * offset, and rows that make no sense.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { computeDayLog, computeDayLogsByDate, type DayLogFacts } from '../../src/journal/day-log';
import { addDays } from '../../src/time/dates';
import { idOf, makeBlock, makeEntry, makeNode } from '../helpers/fixtures';

const T0 = Date.UTC(2026, 9, 1);
const HOUR = 3_600_000;

/** The same instant, written as UTC or in the offset of some other place. */
const written = fc.constantFrom(0, 0, -11, -4, 5.75, 14).map((offset) => (ms: number) => {
  if (offset === 0) return new Date(ms).toISOString();
  const sign = offset < 0 ? '-' : '+';
  const minutes = Math.abs(offset) * 60;
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
  return `${new Date(ms + offset * HOUR).toISOString().slice(0, -1)}${sign}${two(minutes / 60)}:${two(minutes % 60)}`;
});
const instant = fc.integer({ min: 0, max: 12 * 24 * 4 }).map((quarter) => T0 + quarter * (HOUR / 4));
const length = fc.constantFrom(0, 0.25, 1, 3, 20, 60, 24 * 7, 24 * 14, -1).map((h) => h * HOUR);
const NOISE = ['', 'junk', '2026-99-99T00:00:00Z', '2026-10-05'];

const entryArb = fc
  .record({
    id: fc.integer({ min: 0, max: 40 }), task: fc.integer({ min: 0, max: 4 }), start: instant, long: length, open: fc.integer({ min: 0, max: 9 }), write: written,
    focus: fc.constantFrom(null, 0.5, 0.3, 7), noise: fc.integer({ min: 0, max: 30 }),
  })
  .map((r) =>
    makeEntry({
      id: idOf(500 + r.id), task_id: idOf(100 + r.task), started_at: r.noise < NOISE.length ? NOISE[r.noise]! : r.write(r.start),
      ended_at: r.open === 0 ? null : r.write(r.start + r.long), focus_factor: r.focus, deleted_at: r.open === 1 ? 'gone' : null,
    }),
  );
const blockArb = fc
  .record({ id: fc.integer({ min: 0, max: 40 }), task: fc.option(fc.integer({ min: 0, max: 4 }), { nil: null }), start: instant, long: length, allDay: fc.boolean(), write: written })
  .map((r) => makeBlock({ id: idOf(700 + r.id), task_id: r.task === null ? null : idOf(100 + r.task), starts_at: r.write(r.start), ends_at: r.write(r.start + r.long), all_day: r.allDay }));
const doneArb = fc.array(fc.option(fc.tuple(instant, written).map(([ms, write]) => write(ms)), { nil: null }), { minLength: 4, maxLength: 4 });

const settingsArb = fc.record({
  dayResetHour: fc.constantFrom(0, 4, 23),
  timezone: fc.constantFrom('America/New_York', 'Australia/Lord_Howe', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kathmandu', 'Not/AZone'),
});

describe('computeDayLog', () => {
  it('is the day of the whole log, for every day', () => {
    fc.assert(
      fc.property(fc.uniqueArray(entryArb, { maxLength: 16, selector: (e) => e.id }), fc.array(blockArb, { maxLength: 6 }), doneArb, settingsArb, (timeEntries, blocks, done, settings) => {
        const facts: DayLogFacts = {
          nodes: done.map((completed_at, i) => makeNode({ id: idOf(100 + i), node_type: 'task', completed_at })), // (task 104 is not live)
          blocks,
          timeEntries,
        };
        const all = computeDayLogsByDate(facts, settings);
        for (let d = -3; d < 18; d += 1) {
          const date = addDays('2026-10-01', d);
          expect(computeDayLog({ ...facts, ...settings, date })).toEqual(all.get(date) ?? null);
        }
        // lists that can be read only once
        const date = '2026-10-04';
        expect(computeDayLog({ nodes: new Set(facts.nodes).values(), blocks: blocks.values(), timeEntries: timeEntries.values(), ...settings, date })).toEqual(all.get(date) ?? null);
      }),
      { numRuns: 250 },
    );
  });

  it('rows that share an id count as one session, wherever the other one is', () => {
    const hours = (day: string, long: number) =>
      makeEntry({ id: idOf(500), task_id: idOf(100), started_at: `2026-${day}T10:00:00.000Z`, ended_at: `2026-${day}T${10 + long}:00:00.000Z` });
    const facts = { nodes: [makeNode({ id: idOf(100), node_type: 'task' })], blocks: [], timeEntries: [hours('10-01', 1), hours('10-09', 2)], timezone: 'UTC' };
    for (const date of ['2026-10-01', '2026-10-09']) {
      const log = computeDayLog({ ...facts, date })!;
      expect([log.clocked_minutes, log.clocked.map((c) => c.minutes)]).toEqual([180, [180]]);
    }
  });

  it('a date nobody writes is no day, and does not throw', () => {
    const facts = { nodes: [], blocks: [], timeEntries: [makeEntry({ id: idOf(1), task_id: idOf(2), started_at: '2026-10-01T00:00:00Z' })] };
    for (const date of ['', 'soon', '2026-10', '0000-01-01']) expect(computeDayLog({ ...facts, date })).toBeNull();
  });
});
