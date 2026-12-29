// @vitest-environment jsdom
/**
 * A note is saved a moment after the last key. A tab put away or closed inside that
 * moment may never run again: what was typed is written as it goes, once.
 */
import { createElement } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { commands } = vi.hoisted(() => ({ commands: { writeJournal: vi.fn(async () => undefined), deleteJournal: vi.fn(async () => undefined) } }));
const entry = { id: 'j1', content: 'start', deleted_at: null, locked: false };

const tree = vi.hoisted(() => ({ byId: new Map(), childrenByParent: new Map() }));
vi.mock('@prisms/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@prisms/ui')>()),
  useRunningTimers: () => ({ timers: [], splitWays: 0 }),
  useNodeTree: () => tree,
  useBlockTags: () => [],
  useTagCatalog: () => [],
  useCommands: () => commands,
  useJournalDay: () => ({ entry, isLoading: false, isSettled: true }),
  useJournalMonths: () => ({ entries: [], isLoading: false, isSettled: true }),
  useIsHydrated: () => true,
  useDayLog: () => null,
  useUserSettings: () => ({ hasRow: true, dayResetHour: 0, timezone: 'UTC', weatherLocation: null, journalDayLog: false, reservedHours: [], reservedHoursSet: false }),
}));
vi.mock('../src/components/RichJournalEditor', async () => {
  const { createElement: h } = await import('react');
  return {
    RichJournalEditor: ({ value, onChange }: { value: string; onChange: (m: string) => void }) =>
      h('textarea', { 'data-testid': 'journal-rich', value, onChange: (e: { target: { value: string } }) => onChange(e.target.value) }),
  };
});

import { DayJournalPanel } from '../src/components/DayJournal';
import { installMemoryStorage } from './util/memory-storage';

installMemoryStorage();
const CTX = { userId: 'u1', deviceId: 'web-1' };
const setVisibility = (v: string) => Object.defineProperty(document, 'visibilityState', { configurable: true, value: v });
const open = () => render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX }));
const type = (value: string) => fireEvent.change(screen.getByTestId('journal-rich'), { target: { value } });

afterEach(() => {
  cleanup();
  setVisibility('visible');
  vi.clearAllMocks();
});

describe('a note still waiting to be saved', () => {
  it('is written as the tab is hidden, once', () => {
    open();
    type('start + more');
    expect(commands.writeJournal).not.toHaveBeenCalled();
    document.dispatchEvent(new Event('visibilitychange')); // still in front: nothing to hurry for
    expect(commands.writeJournal).not.toHaveBeenCalled();
    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));
    expect(commands.writeJournal).toHaveBeenCalledTimes(1);
    expect(commands.writeJournal).toHaveBeenCalledWith({ existingId: 'j1', entryDate: '2026-08-07', content: 'start + more' });
  });

  it('is written as the page is closed, and nothing is when nothing waits', () => {
    open();
    window.dispatchEvent(new Event('pagehide'));
    expect(commands.writeJournal).not.toHaveBeenCalled();
    type('start again');
    window.dispatchEvent(new Event('pagehide'));
    expect(commands.writeJournal).toHaveBeenCalledTimes(1);
  });
});