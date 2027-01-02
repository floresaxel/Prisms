// @vitest-environment jsdom
/**
 * Session review rows (`useRecentSessions` + `SessionReviewRow`) and task time
 * logs (`useTaskTimeEntries` + `TimeLogSection`):
 * - split-focus sessions report split-credited minutes and note `split`,
 * - counted time applies focus_factor as a separate multiplier,
 * - with the focus factor off in Settings, every session counts in full and no focus is asked for or shown,
 * - edited sessions show `*` and open a "Restore original?" dialog on click.
 */
import { createElement } from 'react';

import { asEpochMillis } from '@prisms/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const T = '2026-01-01T00:00:00Z';
const NOW = asEpochMillis(Date.parse('2026-01-02T15:00:00Z'));
const day = (hh: number, mm = 0) => `2026-01-02T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`;
const node = (id: string, title: string): Row => ({
  id, user_id: 'u1', node_type: 'task', parent_id: null, title, sort_order: id, attributes: '{}', deleted_at: null, created_at: T, updated_at: T,
});
const entry = (
  id: string,
  task_id: string,
  started_at: string,
  ended_at: string,
  extra: Row = {},
): Row => ({
  id,
  user_id: 'u1',
  task_id,
  started_at,
  ended_at,
  original_started_at: null,
  original_ended_at: null,
  edited: 0,
  focus_factor: null,
  completed_session: null,
  planned: 0,
  device_id: 'd1',
  deleted_at: null,
  created_at: started_at,
  updated_at: ended_at,
  ...extra,
});

const NODES: Row[] = [node('tA', 'Task A'), node('tB', 'Task B'), node('tC', 'Task C'), node('tSolo', 'Solo Task')];
// User scenario: A&B 09–10 (1h), A alone 10–11 (1h), B&C 11–12 (1h), plus an edited solo 13–14 (1h, focus 0.5)
const ENTRIES: Row[] = [
  entry('eA', 'tA', day(9), day(11)),   // 90m (30m split + 60m solo), split
  entry('eB1', 'tB', day(9), day(10)),  // 30m, split
  entry('eB2', 'tB', day(11), day(12)), // 30m, split
  entry('eC', 'tC', day(11), day(12)),  // 30m, split
  entry('eSolo', 'tSolo', day(13), day(14), { focus_factor: 0.5, original_started_at: day(13, 15), edited: 1 }), // 60m * 0.5 = 30m counted, edited
];
const EMPTY: Row[] = [];
const FOCUS_OFF: Row[] = [{ id: 'u1', focus_factor_enabled: 0 }];
const review = vi.fn(async () => undefined);
let settings: Row[] = EMPTY;

vi.mock('@powersync/react', () => ({
  useQuery: (sql: string) => {
    if (/from\s+nodes\b/i.test(sql)) return { data: NODES, isLoading: false, isFetching: false };
    if (/from\s+time_entries\b/i.test(sql)) return { data: ENTRIES, isLoading: false, isFetching: false };
    if (/from\s+user_settings\b/i.test(sql)) return { data: settings, isLoading: false, isFetching: false };
    return { data: EMPTY, isLoading: false, isFetching: false };
  },
  useStatus: () => ({ hasSynced: true }),
  usePowerSync: () => ({}),
}));

vi.mock('@prisms/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@prisms/ui')>()),
  useCommands: () => ({ review }),
}));

import { __resetReadCacheForTests, PrismsDataProvider, useRecentSessions, type PrismsCommands } from '@prisms/ui';
import { SessionReviewRow } from '../src/components/SessionReviewRow';
import { TimeLogSection } from '../src/components/TimeLog';

const CTX = { userId: 'u1', deviceId: 'web-1', now: () => '2026-01-02T15:00:00Z' };

function ReviewList() {
  const sessions = useRecentSessions(NOW);
  return createElement(
    'ul',
    null,
    sessions.map((s) => createElement(SessionReviewRow, { key: s.entry.id, s, timezone: 'UTC', ctx: CTX })),
  );
}

afterEach(() => {
  cleanup();
  __resetReadCacheForTests();
  settings = EMPTY;
  review.mockClear();
});

describe('useRecentSessions + SessionReviewRow (split focus)', () => {
  it('shows split-credited minutes with a split note and applies focus_factor separately', () => {
    render(createElement(PrismsDataProvider, null, createElement(ReviewList)));

    expect(screen.getByTestId('sr-logged-eA').textContent).toBe('1h 30m logged (split)');
    expect(screen.getByTestId('sr-logged-eB1').textContent).toBe('30m logged (split)');
    expect(screen.getByTestId('sr-logged-eB2').textContent).toBe('30m logged (split)');
    expect(screen.getByTestId('sr-logged-eC').textContent).toBe('30m logged (split)');
    expect(screen.getByTestId('sr-logged-eSolo').textContent).toBe('1h 0m logged*');
    expect(screen.getByTestId('sr-edited-eSolo').textContent).toBe('*');

    // Focus multiple multiplies the split-calculated session time (90m * 0.5 = 45m)
    expect(screen.getByTestId('sr-counted-eA').textContent).toBe('1h 30m counted');
    const focusInput = screen.getByTestId('sr-focus-eA');
    fireEvent.change(focusInput, { target: { value: '0.5' } });
    fireEvent.blur(focusInput);
    expect(screen.getByTestId('sr-counted-eA').textContent).toBe('45m counted');
  });
});

describe('with the focus factor switched off in Settings', () => {
  it('a session waiting for review asks for its clock-out only, and is saved in full', async () => {
    settings = FOCUS_OFF;
    render(createElement(PrismsDataProvider, null, createElement(ReviewList)));
    expect(screen.queryByTestId('sr-focus-eA')).toBeNull();
    expect(screen.queryByTestId('sr-counted-eA')).toBeNull();
    expect(screen.getByTestId('sr-end-eA')).toBeTruthy();
    expect(screen.getByTestId('sr-logged-eA').textContent).toBe('1h 30m logged (split)'); // timers side by side still share
    await act(async () => fireEvent.click(screen.getByTestId('sr-clear-eA')));
    expect(review).toHaveBeenCalledWith({ entryId: 'eA', focusFactor: 1, completedSession: false });
  });

  it('a session given ×0.5 before counts in full, and does not say ×0.5', () => {
    settings = FOCUS_OFF;
    const run = async (fn: () => Promise<void>) => fn();
    render(createElement(PrismsDataProvider, null, createElement(TimeLogSection, { taskId: 'tSolo', timezone: 'UTC', commands: {} as PrismsCommands, run })));
    expect(screen.getByTestId('td-log-dur-eSolo').textContent).toContain('1h 0m');
    expect(screen.getByTestId('td-log-dur-eSolo').textContent).not.toContain('×');
  });

  it('leaves a session nobody reviewed waiting for its review', () => {
    settings = FOCUS_OFF;
    function Waiting() {
      const waiting = useRecentSessions(NOW).filter((s) => !s.reviewed);
      return createElement('p', { 'data-testid': 'waiting' }, waiting.map((s) => s.entry.id).sort().join(' '));
    }
    render(createElement(PrismsDataProvider, null, createElement(Waiting)));
    expect(screen.getByTestId('waiting').textContent).toBe('eA eB1 eB2 eC');
  });
});

describe('useTaskTimeEntries + TimeLogSection (split focus, focus_factor, edit asterisk + restore)', () => {
  it('shows counted duration, split badge, and opens "Restore original?" when clicking *', async () => {
    const restoreEntry = vi.fn(async () => undefined);
    const commands = { restoreEntry } as unknown as PrismsCommands;
    const run = async (fn: () => Promise<void>) => fn();

    render(
      createElement(
        PrismsDataProvider,
        null,
        createElement(TimeLogSection, { taskId: 'tA', timezone: 'UTC', commands, run }),
        createElement(TimeLogSection, { taskId: 'tSolo', timezone: 'UTC', commands, run }),
      ),
    );

    expect(screen.getByTestId('td-log-dur-eA').textContent).toContain('1h 30m');
    expect(screen.getByTestId('td-log-split-eA').textContent).toBe('split');
    expect(screen.queryByTestId('td-log-edited-eA')).toBeNull();

    // eSolo: 60m * 0.5 focus = 30m counted, edited (marked with *), not split
    expect(screen.getByTestId('td-log-dur-eSolo').textContent).toContain('30m');
    expect(screen.getByTestId('td-log-dur-eSolo').textContent).toContain('×0.5');
    expect(screen.queryByTestId('td-log-split-eSolo')).toBeNull();

    const star = screen.getByTestId('td-log-edited-eSolo');
    expect(star.textContent).toBe('*');
    fireEvent.click(star);
    expect(screen.getByTestId('restore-original-dialog')).toBeTruthy();
    expect(screen.getByTestId('restore-original-range').textContent).toContain('1:15');
    fireEvent.click(screen.getByTestId('restore-original-confirm'));
    expect(restoreEntry).toHaveBeenCalledWith('eSolo');
  });
});
