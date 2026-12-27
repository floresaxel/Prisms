/**
 * Long sessions: the pure scan decision (> 6 h flag, > 12 h auto clock-out) and
 * the timer.adjust check the client and server both run.
 */
import { describe, expect, it } from 'vitest';

import {
  autoClockOutAt,
  checkAdjustEntry,
  checkDeleteEntry,
  COMMAND_SCHEMAS,
  isTimeEntryEdited,
  isoToEpochMillis,
  longSessionHeadline,
  parseLongSessionDetail,
  planLongSessionScan,
  resolveAdjustFields,
  type LongSessionDetail,
  type ScanEntry,
  type ScanItem,
} from '../../src/index';

const H = 3_600_000;
const NOW = isoToEpochMillis('2026-11-17T12:00:00.000Z');
const at = (hoursAgo: number): string => new Date(NOW - hoursAgo * H).toISOString();

const entry = (id: string, startedHoursAgo: number, endedHoursAgo: number | null = null): ScanEntry => ({
  id,
  task_id: `task-${id}`,
  started_at: at(startedHoursAgo),
  ended_at: endedHoursAgo === null ? null : at(endedHoursAgo),
});
const item = (id: string, e: ScanEntry, kind: LongSessionDetail['kind'], status: ScanItem['status'] = 'open'): ScanItem => ({
  id,
  status,
  detail: { kind, entry_id: e.id, task_id: e.task_id, started_at: e.started_at, ended_at: e.ended_at },
});

describe('planLongSessionScan', () => {
  it('leaves a session at or under 6 h alone', () => {
    const plan = planLongSessionScan([entry('a', 5.9), entry('b', 6)], [], NOW);
    expect(plan).toEqual({ autoClose: [], flag: [], supersede: [] });
  });

  it('flags a running session past 6 h once, and never re-asks after it is confirmed', () => {
    const e = entry('a', 6.5);
    const first = planLongSessionScan([e], [], NOW);
    expect(first.flag).toEqual([{ kind: 'over_6h', entry_id: 'a', task_id: 'task-a', started_at: e.started_at, ended_at: null }]);
    expect(first.autoClose).toEqual([]);
    expect(planLongSessionScan([e], [item('i1', e, 'over_6h')], NOW).flag).toEqual([]);
    expect(planLongSessionScan([e], [item('i1', e, 'over_6h', 'resolved')], NOW).flag).toEqual([]);
  });

  it('flags a CLOSED session that ran past 6 h (clocked out between scans / offline)', () => {
    const e = entry('a', 10, 3); // ran 7 h
    expect(planLongSessionScan([e], [], NOW).flag.map((f) => f.kind)).toEqual(['over_6h']);
    // outside the lookback window: ignored
    expect(planLongSessionScan([entry('old', 80, 72)], [], NOW).flag).toEqual([]);
  });

  it('warns a session between 6 h and 12 h, but does not clock it out yet', () => {
    const plan = planLongSessionScan([entry('a', 11.9)], [], NOW);
    expect(plan.autoClose).toEqual([]);
    expect(plan.flag.map((f) => f.kind)).toEqual(['over_6h']);
  });

  it('auto clocks out a session at 13 h (past 12 h) — the case that used to run on to 24 h', () => {
    const e = entry('a', 13);
    const plan = planLongSessionScan([e], [], NOW);
    expect(plan.autoClose).toEqual([{ entryId: 'a', endedAt: at(1) }]);
    expect(plan.flag.map((f) => f.kind)).toEqual(['auto_clock_out']);
  });

  it('auto clocks out a session past 12 h at exactly start + 12 h, flags it, and supersedes the open 6 h item', () => {
    const e = entry('a', 30);
    const plan = planLongSessionScan([e], [item('i6', e, 'over_6h')], NOW);
    expect(plan.autoClose).toEqual([{ entryId: 'a', endedAt: autoClockOutAt(e.started_at) }]);
    expect(isoToEpochMillis(plan.autoClose[0]!.endedAt) - isoToEpochMillis(e.started_at)).toBe(12 * H);
    expect(plan.flag).toEqual([{ kind: 'auto_clock_out', entry_id: 'a', task_id: 'task-a', started_at: e.started_at, ended_at: plan.autoClose[0]!.endedAt }]);
    expect(plan.supersede).toEqual(['i6']);
  });

  it('does not supersede a 6 h item the user already confirmed, and does not double-flag the auto clock-out', () => {
    const e = entry('a', 30);
    const plan = planLongSessionScan([e], [item('i6', e, 'over_6h', 'resolved'), item('i24', e, 'auto_clock_out')], NOW);
    expect(plan.supersede).toEqual([]);
    expect(plan.flag).toEqual([]);
  });

  it('an auto-closed session (now closed at 12 h) is not flagged again as over_6h', () => {
    const e = entry('a', 14, 2); // closed by a previous scan at start + 12 h
    expect(planLongSessionScan([e], [item('i24', e, 'auto_clock_out')], NOW).flag).toEqual([]);
  });
});

describe('longSessionHeadline', () => {
  const view = (flagged: ScanEntry, live: ScanEntry | null, kind: LongSessionDetail['kind'] = 'over_6h') => ({
    detail: item('i', flagged, kind).detail,
    entry: live,
    taskTitle: 'Write report',
  });

  it('says how long a running session has been going, up to now', () => {
    const e = entry('a', 7.2);
    expect(longSessionHeadline(view(e, e), NOW)).toBe('Clocked in to "Write report" for 7h 12m — was that intentional?');
    expect(longSessionHeadline(view(e, e), NOW + H)).toBe('Clocked in to "Write report" for 8h 12m — was that intentional?');
  });

  it('goes by the live entry: a clock-out that synced after the flag', () => {
    const flagged = entry('a', 10);
    expect(longSessionHeadline(view(flagged, entry('a', 10, 1)), NOW)).toBe('Clocked in to "Write report" for 9h 00m — was that intentional?');
    expect(longSessionHeadline(view(flagged, entry('a', 10, 9.5)), NOW)).toBe('Clocked in to "Write report" for 30m — is that right?');
  });

  it('without the entry, uses the end the server saw, and claims nothing when there was none', () => {
    expect(longSessionHeadline(view(entry('a', 10, 3), null), NOW)).toBe('Clocked in to "Write report" for 7h 00m — was that intentional?');
    expect(longSessionHeadline(view(entry('a', 10), null), NOW)).toBeNull();
  });

  it('leaves an automatic clock-out to its stored title', () => {
    const e = entry('a', 20, 8);
    expect(longSessionHeadline(view(e, e, 'auto_clock_out'), NOW)).toBeNull();
  });
});

describe('parseLongSessionDetail', () => {
  it('reads a JSON string or object and rejects anything else', () => {
    const d = { kind: 'over_6h', entry_id: 'e', task_id: 't', started_at: at(7), ended_at: null };
    expect(parseLongSessionDetail(JSON.stringify(d))).toEqual(d);
    expect(parseLongSessionDetail(d)).toEqual(d);
    expect(parseLongSessionDetail({ ...d, kind: 'nope' })).toBeNull();
    expect(parseLongSessionDetail('not json')).toBeNull();
    expect(parseLongSessionDetail(null)).toBeNull();
  });
});

describe('checkAdjustEntry (timer.adjust)', () => {
  const closed = { started_at: at(10), ended_at: at(1) };

  it('accepts an end after the start and not in the future', () => {
    expect(checkAdjustEntry(closed, 'e', { ended_at: at(8) }, NOW).ok).toBe(true);
  });

  it('rejects a missing entry, a running one, an end before the start (I6), and a future end', () => {
    const code = (r: ReturnType<typeof checkAdjustEntry>) => (r.ok ? null : r.error.code);
    expect(code(checkAdjustEntry(undefined, 'e', { ended_at: at(8) }, NOW))).toBe('E_NOT_FOUND');
    expect(code(checkAdjustEntry({ started_at: at(10), ended_at: null }, 'e', { ended_at: at(8) }, NOW))).toBe('E_TIMER_ALREADY_RUNNING');
    expect(code(checkAdjustEntry(closed, 'e', { ended_at: at(11) }, NOW))).toBe('E_INVALID_INTERVAL');
    expect(checkAdjustEntry(closed, 'e', { ended_at: at(10) }, NOW).ok).toBe(true); // = the start: trimmed to nothing
    expect(code(checkAdjustEntry(closed, 'e', { ended_at: at(-1) }, NOW))).toBe('E_INVALID_INTERVAL');
    expect(code(checkAdjustEntry({ ...closed, deleted_at: at(0) }, 'e', { ended_at: at(8) }, NOW))).toBe('E_NOT_FOUND');
  });

  it('moves a start (task time log): before the end, or before now for a running session', () => {
    const code = (r: ReturnType<typeof checkAdjustEntry>) => (r.ok ? null : r.error.code);
    const running = { started_at: at(3), ended_at: null };
    expect(checkAdjustEntry(closed, 'e', { started_at: at(12) }, NOW).ok).toBe(true);
    expect(checkAdjustEntry(closed, 'e', { started_at: at(9), ended_at: at(2) }, NOW).ok).toBe(true);
    expect(checkAdjustEntry(running, 'e', { started_at: at(4) }, NOW).ok).toBe(true);
    expect(code(checkAdjustEntry(closed, 'e', { started_at: at(1) }, NOW))).toBe('E_INVALID_INTERVAL'); // = the end
    expect(code(checkAdjustEntry(closed, 'e', { started_at: at(0.5) }, NOW))).toBe('E_INVALID_INTERVAL'); // after the end
    expect(code(checkAdjustEntry(running, 'e', { started_at: at(-1) }, NOW))).toBe('E_INVALID_INTERVAL'); // in the future
    // the end is still the clock-out's to set on a running session
    expect(code(checkAdjustEntry(running, 'e', { started_at: at(4), ended_at: at(1) }, NOW))).toBe('E_TIMER_ALREADY_RUNNING');
  });

  it('validates restore: true against original timestamps', () => {
    const code = (r: ReturnType<typeof checkAdjustEntry>) => (r.ok ? null : r.error.code);
    const edited = { started_at: at(8), ended_at: at(2), original_started_at: at(10), original_ended_at: at(1) };
    expect(checkAdjustEntry(edited, 'e', { restore: true }, NOW).ok).toBe(true);
    // Unedited entry is an idempotent no-op
    expect(checkAdjustEntry(closed, 'e', { restore: true }, NOW).ok).toBe(true);
    // Corrupted original interval where end <= start is rejected
    const badOrig = { started_at: at(8), ended_at: at(2), original_started_at: at(1), original_ended_at: at(2) };
    expect(code(checkAdjustEntry(badOrig, 'e', { restore: true }, NOW))).toBe('E_INVALID_INTERVAL');
    // Running entry whose original start was edited can restore
    const editedRunning = { started_at: at(4), ended_at: null, original_started_at: at(3), original_ended_at: null };
    expect(checkAdjustEntry(editedRunning, 'e', { restore: true }, NOW).ok).toBe(true);
    // Missing entry rejects
    expect(code(checkAdjustEntry(undefined, 'e', { restore: true }, NOW))).toBe('E_NOT_FOUND');
  });
});

describe('isTimeEntryEdited & resolveAdjustFields', () => {
  type Row = { started_at: string; ended_at: string | null; original_started_at: string | null; original_ended_at: string | null; edited: boolean };
  const apply = (row: Row, patch: ReturnType<typeof resolveAdjustFields>): Row => ({
    started_at: patch.started_at ?? row.started_at,
    ended_at: patch.ended_at !== undefined ? patch.ended_at : row.ended_at,
    original_started_at: patch.original_started_at !== undefined ? patch.original_started_at : row.original_started_at,
    original_ended_at: patch.original_ended_at !== undefined ? patch.original_ended_at : row.original_ended_at,
    edited: patch.edited,
  });

  it('reads the stored flag only', () => {
    expect(isTimeEntryEdited({ edited: true })).toBe(true);
    expect(isTimeEntryEdited({ edited: false })).toBe(false);
    expect(isTimeEntryEdited({})).toBe(false);
  });

  it('captures originals on first edit, preserves them on subsequent edits, and clears on revert or restore', () => {
    const orig: Row = { started_at: at(10), ended_at: at(2), original_started_at: null, original_ended_at: null, edited: false };
    expect(isTimeEntryEdited(orig)).toBe(false);

    // First edit captures only the changed side's original timestamp, and flags the entry
    const firstPatch = resolveAdjustFields(orig, { ended_at: at(3) });
    expect(firstPatch).toEqual({ ended_at: at(3), original_ended_at: at(2), edited: true });
    const first = apply(orig, firstPatch);
    expect(isTimeEntryEdited(first)).toBe(true);

    // Second edit on start captures original_started_at; third edit on end preserves the very first original_ended_at
    const second = apply(first, resolveAdjustFields(first, { started_at: at(9) }));
    expect(second).toEqual({ started_at: at(9), ended_at: at(3), original_started_at: at(10), original_ended_at: at(2), edited: true });
    const third = apply(second, resolveAdjustFields(second, { ended_at: at(4) }));
    expect(third.original_ended_at).toBe(at(2));
    expect(isTimeEntryEdited(third)).toBe(true);

    // Editing one side back keeps the flag while the other side still differs
    const half = apply(third, resolveAdjustFields(third, { started_at: at(10) }));
    expect(half.original_started_at).toBeNull();
    expect(isTimeEntryEdited(half)).toBe(true);

    // Manually editing back to the original timestamps clears the markers and the flag
    const manualRevert = apply(third, resolveAdjustFields(third, { started_at: at(10), ended_at: at(2) }));
    expect(manualRevert).toEqual({ started_at: at(10), ended_at: at(2), original_started_at: null, original_ended_at: null, edited: false });
    expect(isTimeEntryEdited(manualRevert)).toBe(false);

    // Restore puts back original timestamps and clears markers and the flag
    const restored = apply(third, resolveAdjustFields(third, { restore: true }));
    expect(restored).toEqual({ started_at: at(10), ended_at: at(2), original_started_at: null, original_ended_at: null, edited: false });
    expect(isTimeEntryEdited(restored)).toBe(false);
  });

  it('an adjust to the same instant does not flag the entry', () => {
    const row: Row = { started_at: at(10), ended_at: at(2), original_started_at: null, original_ended_at: null, edited: false };
    expect(resolveAdjustFields(row, { started_at: at(10) })).toEqual({ started_at: at(10), edited: false });
  });

  it('tracks start-only edits on a running session and restores cleanly', () => {
    const running: Row = { started_at: at(3), ended_at: null, original_started_at: null, original_ended_at: null, edited: false };
    const editPatch = resolveAdjustFields(running, { started_at: at(4) });
    expect(editPatch).toEqual({ started_at: at(4), original_started_at: at(3), edited: true });
    const edited = apply(running, editPatch);
    expect(isTimeEntryEdited(edited)).toBe(true);

    const restored = apply(edited, resolveAdjustFields(edited, { restore: true }));
    expect(restored).toEqual({ started_at: at(3), ended_at: null, original_started_at: null, original_ended_at: null, edited: false });
    expect(isTimeEntryEdited(restored)).toBe(false);
  });
});

describe('checkDeleteEntry (timer.delete)', () => {
  it('deletes a closed session; a running one is clocked out first', () => {
    const code = (r: ReturnType<typeof checkDeleteEntry>) => (r.ok ? null : r.error.code);
    expect(checkDeleteEntry({ started_at: at(10), ended_at: at(1) }, 'e').ok).toBe(true);
    expect(code(checkDeleteEntry(undefined, 'e'))).toBe('E_NOT_FOUND');
    expect(code(checkDeleteEntry({ started_at: at(10), ended_at: null }, 'e'))).toBe('E_TIMER_ALREADY_RUNNING');
  });
});

describe('timer.adjust / timer.delete payloads', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  it('timer.adjust needs a start or an end; the old end-only payload still parses', () => {
    expect(COMMAND_SCHEMAS['timer.adjust'].safeParse({ entry_id: id, ended_at: at(1) }).success).toBe(true);
    expect(COMMAND_SCHEMAS['timer.adjust'].safeParse({ entry_id: id, started_at: at(2) }).success).toBe(true);
    expect(COMMAND_SCHEMAS['timer.adjust'].safeParse({ entry_id: id, restore: true }).success).toBe(true);
    expect(COMMAND_SCHEMAS['timer.adjust'].safeParse({ entry_id: id, restore: true, ended_at: at(1) }).success).toBe(false);
    expect(COMMAND_SCHEMAS['timer.adjust'].safeParse({ entry_id: id }).success).toBe(false);
    expect(COMMAND_SCHEMAS['timer.delete'].safeParse({ entry_id: id }).success).toBe(true);
  });
});
