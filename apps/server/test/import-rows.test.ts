/**
 * What a row of an import file has to be (jobs/import-rows.ts), without a database: every
 * link between rows is known (V-02), and a column takes what the export writes and nothing
 * the database would choke on (V-11).
 */
import { tables } from '@prisms/db';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { columnProblem, pgTimestampToIso, prepareRow, REFERENCES, RESTORE_ORDER, rowProblem, columnsOf, type RestoredTable } from '../src/jobs/import-rows';
import { openMeteoFetcher } from '../src/jobs/weather-poll';

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const AT = '2026-06-30 16:00:00.123456+00';
const base = { id: uuid(1), created_at: AT, updated_at: AT, deleted_at: null, hlc: '000000000001-0000-dev', schema_version: 1 };
const node = { ...base, node_type: 'task', title: 'T', sort_order: 'a0', parent_id: uuid(2), attributes: {} };
const habit = { ...base, vision_id: uuid(2), title: 'Run', rrule: 'FREQ=DAILY', streak_mode: 'daily' };
const block = { ...base, task_id: uuid(2), starts_at: '2026-06-30 16:00:00+00', ends_at: '2026-06-30 17:00:00+00' };

describe('the links between restored rows', () => {
  it('are all known, foreign key or not', () => {
    // where a row came from: ids of commands and rules that are read out to nobody
    const provenance = ['id', 'user_id', 'source_id', 'created_by_command_id', 'last_modified_by_command_id', 'command_id'];
    for (const name of RESTORE_ORDER) {
      const { columns, foreignKeys } = getTableConfig((tables as Record<string, PgTable>)[name]!);
      const links = columns.filter((c) => c.columnType === 'PgUUID' && !provenance.includes(c.name)).map((c) => c.name);
      expect((REFERENCES[name] ?? []).map((r) => r.column).sort(), name).toEqual(links.sort());
      for (const key of foreignKeys) {
        const { columns: from, foreignTable } = key.reference();
        const ref = REFERENCES[name]!.find((r) => r.column === from[0]!.name)!;
        expect(ref.table, `${name}.${ref.column}`).toBe(getTableConfig(foreignTable).name);
      }
    }
  });
});

describe('a row', () => {
  it('as the export writes it is fine', () => {
    expect(rowProblem('nodes', node)).toBeNull();
    expect(rowProblem('habits', habit)).toBeNull();
    expect(rowProblem('schedule_blocks', block)).toBeNull();
    expect(rowProblem('journal_entries', { ...base, entry_date: '2026-06-30', month_key: '2026-06', content: 'x', tags: ['a'] })).toBeNull();
  });

  it.each<[string, RestoredTable, Record<string, unknown>, RegExp]>([
    ['a column of the wrong type', 'nodes', { ...node, title: 5 }, /^title:/],
    ['a type no node has', 'nodes', { ...node, node_type: 'admin' }, /^node_type:/],
    ['a number past the column', 'nodes', { ...node, estimate_minutes: 2 ** 31 }, /^estimate_minutes:/],
    ['a column it cannot do without', 'nodes', { ...node, title: undefined }, /^title:/],
    ['a time that is a word', 'nodes', { ...node, completed_at: 'now' }, /^completed_at:/],
    ['a time that is no time', 'nodes', { ...node, completed_at: '2026-02-30 10:00:00+00' }, /^completed_at:/],
    ['a clock from nowhere', 'nodes', { ...node, hlc: 'zzzz' }, /^hlc:/],
    ['a sub-daily habit', 'habits', { ...habit, rrule: 'FREQ=SECONDLY' }, /^rrule:/],
    ['half a quota', 'habits', { ...habit, quota_minutes: 60 }, /quota/],
    ['a sub-daily block', 'schedule_blocks', { ...block, rrule: 'FREQ=MINUTELY' }, /^rrule:/],
    ['a block that ends first', 'schedule_blocks', { ...block, ends_at: '2026-06-30 15:00:00+00' }, /^ends_at:/],
    ['a task block without a task', 'schedule_blocks', { ...block, task_id: null }, /^task_id:/],
    ['an item that waits on itself', 'edges', { ...base, predecessor_id: uuid(2), successor_id: uuid(2) }, /itself/],
    ['a regex that backtracks', 'blocker_rules', { ...base, scope: {}, predicate: { fact: 'node.title', op: 'matches', value: '(a+)+$' }, label: 'x' }, /pattern/],
    ['a zone nobody knows', 'timezone_changes', { ...base, changed_at: AT, from_timezone: 'UTC', to_timezone: 'Mars/Base', cause: 'manual' }, /^to_timezone:/],
  ])('with %s is refused', (_, table, row, reason) => {
    expect(rowProblem(table, row)).toMatch(reason);
  });

  it('gets lowercase ids, its own month, and text no longer than its field', () => {
    const upper = uuid(0xabc).toUpperCase();
    const { values } = prepareRow('nodes', { ...node, id: upper, parent_id: upper, user_id: uuid(9), made_up: 1 }, columnsOf('nodes'), uuid(7), { imported: true }, AT);
    expect(values).toMatchObject({ id: uuid(0xabc), parent_id: uuid(0xabc), user_id: uuid(7), source_kind: 'import' });
    expect(values).not.toHaveProperty('made_up');
    const note = prepareRow('journal_entries', { ...base, entry_date: '2026-06-30', month_key: '1999-01', title: 'x'.repeat(600), tags: ['Work', 'work '] }, columnsOf('journal_entries'), uuid(7), null, AT);
    expect(note.values).toMatchObject({ month_key: '2026-06', title: 'x'.repeat(500), tags: ['work'] });
    expect(note.cut).toEqual(['title']);
  });

  it('reads the timestamps Postgres writes', () => {
    expect(pgTimestampToIso('2026-06-30 16:00:00.123456+00')).toBe('2026-06-30T16:00:00.123456+00:00');
    expect(pgTimestampToIso('2026-06-30 16:00:00-03:30')).toBe('2026-06-30T16:00:00-03:30');
    expect(pgTimestampToIso('2026-06-30T16:00:00.000Z')).toBe('2026-06-30T16:00:00.000Z');
    expect(pgTimestampToIso('infinity')).toBe('infinity');
  });

  it('enforces #373 starts_on bounds, rejects year 0000, and normalizes/validates #384 focus_tasks', () => {
    const start = '2026-06-30T10:00:00.000Z';
    const end = '2026-06-30T11:00:00.000Z';
    expect(rowProblem('habits', { ...base, vision_id: uuid(1), title: 'H', rrule: 'FREQ=DAILY', streak_mode: 'daily', starts_on: '1969-12-31' })).toMatch(/starts_on/);
    expect(rowProblem('habits', { ...base, vision_id: uuid(1), title: 'H', rrule: 'FREQ=DAILY', streak_mode: 'daily', starts_on: '0000-01-01' })).toMatch(/0000|starts_on/);
    expect(rowProblem('schedule_blocks', { ...base, block_kind: 'break', task_id: null, starts_at: start, ends_at: end, focus_tasks: [] })).toMatch(/focus_tasks/);
    expect(rowProblem('schedule_blocks', { ...base, block_kind: 'task', task_id: uuid(2), starts_at: start, ends_at: end, focus_tasks: [uuid(2)] })).toMatch(/focus_tasks/);
    const upper = uuid(0xdef).toUpperCase();
    const { values } = prepareRow('schedule_blocks', { ...base, block_kind: 'timeblock', task_id: null, starts_at: start, ends_at: end, focus_tasks: [upper] }, columnsOf('schedule_blocks'), uuid(7), null, AT);
    expect(values['focus_tasks']).toEqual([uuid(0xdef)]);
  });
});

describe('a setting', () => {
  it('is checked on its own', () => {
    expect(columnProblem('user_settings', 'timezone', 'Europe/Lisbon')).toBeNull();
    expect(columnProblem('user_settings', 'timezone', 'Nowhere/Land')).toMatch(/timezone/);
    expect(columnProblem('user_settings', 'weather_location', { lat: 28.5, lon: -80.6, label: 'Cape' })).toBeNull();
    expect(columnProblem('user_settings', 'weather_location', { lat: '1&x=1', lon: 2, label: 'x' })).toMatch(/weather_location/);
    expect(columnProblem('user_settings', 'day_reset_hour', 99)).toMatch(/day_reset_hour/);
  });
});

describe('the forecast request (V-11)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is only made for a place on Earth, with each value in its own parameter', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ daily: { time: [], temperature_2m_max: [], temperature_2m_min: [], precipitation_probability_max: [], wind_speed_10m_max: [] } }));
    });
    for (const [lat, lon] of [['1&apikey=x', 2], [Number.NaN, 2], [91, 0], [0, Infinity], [null, 0]] as [number, number][]) {
      await expect(openMeteoFetcher(lat, lon)).rejects.toThrow(/not a place/);
    }
    expect(asked).toEqual([]);
    await openMeteoFetcher(28.5, -80.6);
    const query = new URL(asked[0]!).searchParams;
    expect([query.get('latitude'), query.get('longitude'), query.get('forecast_days')]).toEqual(['28.5', '-80.6', '7']);
    expect(query.get('daily')).toBe('temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max');
  });
});
