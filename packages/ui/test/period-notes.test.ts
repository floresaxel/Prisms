/** Week, month and quarter notes on the client: what a command shows at once, their names, their files. */
import { computeDayLogsByDate, computePeriodLog } from '@prisms/core';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { buildJournalArchive, periodNoteFilename } from '../src/index';
import { periodCaption, periodGroupLabel, periodName } from '../src/model/journal-periods';
import { buildOptimisticEffects } from '../src/powersync/effects';
import { toPeriodNote } from '../src/powersync/rows';

const ctx = { userId: 'u1', deviceId: 'd', now: '2026-12-30T10:00:00.000Z' };

describe('optimistic effects', () => {
  it('a write is an upsert of the row, an update patches the named fields only', () => {
    const [ins] = buildOptimisticEffects('period_note.write', { id: 'n1', period: 'week', starts_on: '2026-12-28', content: 'hi' }, ctx);
    expect(ins).toMatchObject({ table: 'period_notes', row_id: 'n1', op: 'insert', fields: { period: 'week', starts_on: '2026-12-28', content: 'hi' } });
    expect(buildOptimisticEffects('period_note.update', { id: 'n1', tags: ['#Work', 'work'], locked: true }, ctx)).toEqual([{ table: 'period_notes', row_id: 'n1', op: 'update', fields: { locked: 1, tags: '["work"]' } }]);
    expect(buildOptimisticEffects('period_note.delete', { id: 'n1' }, ctx)).toEqual([{ table: 'period_notes', row_id: 'n1', op: 'delete', fields: {} }]);
    // and a row that has only what the write gave it reads as a whole note
    expect(toPeriodNote(ins!.fields)).toMatchObject({ period: 'week', title: '', tags: [], locked: false });
  });
});

describe('names', () => {
  it('number the week as the setting does, and say a year only when it is another one', () => {
    expect(periodName('week', '2026-12-28', 'iso')).toBe('Week 53');
    expect(periodName('week', '2026-12-28', 'us')).toBe('Week 1');
    expect(periodCaption('week', '2026-12-28', 'iso', '2026-12-30')).toBe('Week 53, 28 December to 3 January');
    expect(periodCaption('week', '2026-12-28', 'us', '2026-12-30')).toBe('Week 1, 27 December to 2 January');
    expect(periodCaption('week', '2025-06-09', 'iso', '2026-12-30')).toBe('Week 24, 9 to 15 June 2025');
    expect(periodCaption('month', '2026-12-01', 'iso', '2026-12-30')).toBe('December 2026');
    expect(periodCaption('quarter', '2026-10-01', 'iso', '2026-12-30')).toBe('Q4 2026, October to December');
  });
});

describe('files', () => {
  it('each kind has a name of its own, and only a date makes one', () => {
    expect([periodNoteFilename('week', '2026-12-28'), periodNoteFilename('month', '2026-12-01'), periodNoteFilename('quarter', '2026-10-01')]).toEqual(['2026-12-28-week.md', '2026-12.md', '2026-Q4.md']);
    expect(() => periodNoteFilename('week', '../../x')).toThrow(/not a day/);
  });

  it('the archive holds them beside the days, each with what was completed in it', () => {
    const logs = computeDayLogsByDate(
      { nodes: [{ id: '00000000-0000-4000-8000-000000000001', node_type: 'task', title: 'Ship it', parent_id: null, deleted_at: null, completed_at: '2026-12-29T09:05:00.000Z', completion_disposition: 'completed' }], blocks: [] },
      { dayResetHour: 0, timezone: 'UTC' },
    );
    expect(periodGroupLabel(computePeriodLog(logs, 'month', '2026-12-01')!.groups[0]!, 'iso')).toBe('Week 53, Mon 28 – Thu 31');
    const files = unzipSync(
      buildJournalArchive([{ entry_date: '2026-12-29', content: 'day', day_log: logs.get('2026-12-29') }], {
        timezone: 'UTC',
        periods: [{ period: 'week', starts_on: '2026-12-28', content: 'A good week 🎉' }, { period: 'month', starts_on: '2026-11-01', content: 'quiet' }],
      }),
    );
    expect(Object.keys(files).sort()).toEqual(['journal/2026/2026-11.md', 'journal/2026/2026-12-28-week.md', 'journal/2026/2026-12-29.md']);
    expect(strFromU8(files['journal/2026/2026-12-28-week.md']!)).toBe('A good week 🎉\n\n---\n\n### Completed\n\n**Tuesday 29 December**\n\n- 09:05 Ship it (unplanned)\n');
    expect(strFromU8(files['journal/2026/2026-11.md']!)).toBe('quiet');
  });
});
