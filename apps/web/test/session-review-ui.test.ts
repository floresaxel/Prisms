// @vitest-environment jsdom
/**
 * Session review rows (`useRecentSessions` + `SessionReviewRow`) and task time
 * logs (`useTaskTimeEntries` + `TimeLogSection`): split-focus sessions report
 * their split-credited minutes (never using focus_factor for the split), note
 * that they were split, and multiply that calculated session time by the focus
 * multiple for `counted`.
 */
import { createElement } from 'react';

import { asEpochMillis } from '@prisms/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const T = '2026-01-01T00:00:00Z';
const NOW = asEpochMillis(Date.parse('2026-01-02T15:00:00Z'));
const day = (hh: number, mm = 0) => `2026-01-02T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`;
const node = (id: string, title: string): Row => ({
  id, user_id: 'u1', node_type: 'task', parent_id: null, title, sort_order: id, attributes: '{}', deleted_at: null, created_at: T, updated_at: T,
});
const entry = (id: string, task_id: string, started_at: string, ended_at: string, focus_factor: number | null = null): Row => ({
  id, user_id: 'u1', task_id, started_at, ended_at, focus_factor, completed_session: null, planned: 0, device_id: 'd1', deleted_at: null, created_at: started_at, updated_at: ended_at,
});

const NODES: Row[] = [node('tA', 'Task A'), node('tB', 'Task B'), node('tC', 'Task C'), node('tSolo', 'Solo Task')];
// User scenario: A&B 09–10 (1h), A alone 10–11 (1h), B&C 11–12 (1h), plus an unsplit solo 13–14 (1h)
const ENTRIES: Row[] = [
  entry('eA', 'tA', day(9), day(11)),   // 90m (30m split + 60m solo), split
  entry('eB1', 'tB', day(9), day(10)),  // 30m, split
  entry('eB2', 'tB', day(11), day(12)), // 30m, split
  entry('eC', 'tC', day(11), day(12)),  // 30m, split
  entry('eSolo', 'tSolo', day(13), day(14)), // 60m, not split
];
const EMPTY: Row[] = [];

vi.mock('@powersync/react', () => ({
  useQuery: (sql: string) => {
    if (/from\s+nodes\b/i.test(sql)) return { data: NODES, isLoading: false, isFetching: false };
    if (/from\s+time_entries\b/i.test(sql)) return { data: ENTRIES, isLoading: false, isFetching: false };
    return { data: EMPTY, isLoading: false, isFetching: false };
  },
  useStatus: () => ({ hasSynced: true }),
  usePowerSync: () => ({}),
}));

import { __resetReadCacheForTests, PrismsDataProvider, useRecentSessions, type PrismsCommands } from '@prisms/ui';
import { SessionReviewRow } from '../src/components/SessionReviewRow';
import { TimeLogSection } from '../src/components/TimeLog';

const CTX = { userId: 'u1', deviceId: 'web-1', now: () => '2026-01-02T15:00:00Z' };
const NOOP_COMMANDS = {} as PrismsCommands;
const NOOP_RUN = async () => undefined;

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
});

describe('useRecentSessions + SessionReviewRow (split focus)', () => {
  it('shows split-credited minutes with a split note and applies focus_factor separately', () => {
    render(createElement(PrismsDataProvider, null, createElement(ReviewList)));

    expect(screen.getByTestId('sr-logged-eA').textContent).toBe('1h 30m logged (split)');
    expect(screen.getByTestId('sr-logged-eB1').textContent).toBe('30m logged (split)');
    expect(screen.getByTestId('sr-logged-eB2').textContent).toBe('30m logged (split)');
    expect(screen.getByTestId('sr-logged-eC').textContent).toBe('30m logged (split)');
    expect(screen.getByTestId('sr-logged-eSolo').textContent).toBe('1h 0m logged');

    // Focus multiple multiplies the split-calculated session time (90m * 0.5 = 45m)
    expect(screen.getByTestId('sr-counted-eA').textContent).toBe('1h 30m counted');
    const focusInput = screen.getByTestId('sr-focus-eA');
    fireEvent.change(focusInput, { target: { value: '0.5' } });
    fireEvent.blur(focusInput);
    expect(screen.getByTestId('sr-counted-eA').textContent).toBe('45m counted');
  });
});

describe('useTaskTimeEntries + TimeLogSection (split focus)', () => {
  it('shows split-credited duration and split badge on split sessions, and omits badge on unsplit sessions', () => {
    render(
      createElement(
        PrismsDataProvider,
        null,
        createElement(TimeLogSection, { taskId: 'tA', timezone: 'UTC', commands: NOOP_COMMANDS, run: NOOP_RUN }),
        createElement(TimeLogSection, { taskId: 'tSolo', timezone: 'UTC', commands: NOOP_COMMANDS, run: NOOP_RUN }),
      ),
    );

    expect(screen.getByTestId('td-log-dur-eA').textContent).toContain('1h 30m');
    expect(screen.getByTestId('td-log-split-eA').textContent).toBe('split');
    expect(screen.getByTestId('td-log-dur-eSolo').textContent).toBe('1h 0m');
    expect(screen.queryByTestId('td-log-split-eSolo')).toBeNull();
  });
});
