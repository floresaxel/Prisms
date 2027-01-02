// @vitest-environment jsdom
/**
 * J4 web UI: the sanitized markdown renderer (hostile input inert), the day
 * editor (toolbar wraps a ZWJ-emoji selection; Export .md downloads the content),
 * and the Agenda integration (note dot + day-header → journal-panel swap).
 *
 * `@prisms/ui` hooks are mocked so the components render without a PowerSync
 * runtime; the pure helpers (applyMarkdownEdit / journalDayFilename / truncatePlain)
 * stay REAL. `createElement` (no JSX in the test) matches the repo's screen-test setup.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';

import { addDays, asEpochMillis, bucketDate, daysBetween } from '@prisms/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = {
  entry: null as null | { id: string; content: string; deleted_at: null; locked?: boolean; title?: string },
  months: [] as { entry_date: string; content: string }[],
  loading: false,
  /** Has the day's row actually been READ (vs. cached/in-flight rows standing in)? */
  settled: true,
  /** The generated day log for the open day; null = nothing was scheduled, completed or clocked. */
  dayLog: null as null | { scheduled: unknown[]; clocked: unknown[]; completed: unknown[] },
};
/** A day on which one task was completed — activity with no text written. */
const ACTIVE_DAY = { scheduled: [], clocked: [], completed: [{ title: 'Ship it' }] };
const commandFns = new Map<string, ReturnType<typeof vi.fn>>();
const command = (name: string) => {
  if (!commandFns.has(name)) commandFns.set(name, vi.fn(async () => undefined));
  return commandFns.get(name)!;
};
const commands = new Proxy({} as Record<string, unknown>, { get: (_t, p: string) => command(p) });

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const emptyTree = (await import('@prisms/core')).buildTreeIndex([]);
  return {
    ...actual,
    useRunningTimers: () => ({ timers: [], splitWays: 0 }), // the lists' running dot reads the open timers
    useCommands: () => commands,
    useJournalDay: () => ({ entry: state.entry, isLoading: state.loading, isSettled: state.settled }),
    useJournalMonths: () => ({ entries: state.months, isLoading: false, isSettled: true }),
    useAgendaPlans: () => [],
    useAgenda: () => ({
      input: { tasks: [], committed: [], windows: [], timezone: 'UTC', horizon: { from: 0, to: 0 }, mode: 'greedy' },
      tasksById: new Map(),
      blocks: [],
      entries: [],
      todo: [],
      allTasks: [],
    }),
    useIsHydrated: () => true,
    useBlockTags: () => [],
    useTagCatalog: () => [],
    // the Agenda's side list (its Available now and project choices)
    useBlockedTasks: () => [],
    useTaskLoggedMinutes: () => new Map(),
    useMyDayAvailable: () => [],
    useNodeTree: () => emptyTree,
    // Annex L: the panel now also reads the derived day log + the timezone. Off
    // here, so these cases stay about the editor — the footer has its own suite
    // (test/daylog-ui.test.ts).
    useDayLog: () => state.dayLog,
    useUserSettings: () => ({ hasRow: true, dayResetHour: 0, timezone: 'UTC', weatherLocation: null, journalDayLog: false, reservedHours: [], reservedHoursSet: false }),
  };
});

// TipTap needs a real browser DOM; jsdom can't run ProseMirror. Mock the rich
// editor as a controlled textarea so the SHELL (save/flush/export/delete/preview)
// stays unit-testable here — the real WYSIWYG is covered by Playwright e2e.
/**
 * The last `onBlur` the editor was handed. The real one fires a blur as its
 * ProseMirror view is torn down — after a lock has already unmounted it — and
 * there is no element left to blur by then, so a test reaches it through here.
 */
const editorProps: { onBlur?: (markdown: string) => void } = {};

vi.mock('../src/components/RichJournalEditor', async () => {
  const { createElement: h } = await import('react');
  return {
    // Mirrors the real component's contract: it owns BOTH bodies now (locking no
    // longer swaps it out from above), and renders the injected read-only one
    // when locked.
    RichJournalEditor: ({
      value,
      onChange,
      onBlur,
      locked,
      renderLocked,
    }: {
      value: string;
      onChange: (m: string) => void;
      onBlur?: (m: string) => void;
      locked?: boolean;
      renderLocked?: (m: string) => unknown;
    }) => {
      editorProps.onBlur = onBlur;
      return locked
        ? renderLocked?.(value)
        : h('textarea', {
            'data-testid': 'journal-rich',
            value,
            onChange: (e: { target: { value: string } }) => onChange(e.target.value),
            onBlur: (e: { target: { value: string } }) => onBlur?.(e.target.value),
          });
    },
  };
});

// Imported AFTER the mock (vitest hoists vi.mock).
import { DayJournalPanel, MarkdownView } from '../src/components/DayJournal';
import { weekStartOf } from '../src/agenda-days';
import { setRangeFormatPref } from '../src/agenda-range';
import { Agenda } from '../src/screens/Agenda';
import { downloadJournalArchive } from '../src/portability';
import { setWeekFormatPref } from '../src/week-format';
import { installMemoryStorage } from './util/memory-storage';

const store = installMemoryStorage();

const CTX = { userId: 'u1', deviceId: 'web-1', now: () => '2026-06-27T00:00:00.000Z' };
const ZWJ = '👨‍👩‍👧‍👦';

/** Lock-edit / Export / Delete live behind the corner "⋯" menu — open it first. */
const openNoteMenu = () => fireEvent.click(screen.getByTestId('journal-menu'));

afterEach(() => {
  cleanup();
  state.entry = null;
  state.months = [];
  state.loading = false;
  state.settled = true;
  state.dayLog = null;
  commandFns.clear();
  store.clear(); // per-day lock state persists across mounts by design
});

describe('MarkdownView — sanitized rendering (D2)', () => {
  it('renders bold, lists, and an allowed link', () => {
    render(createElement(MarkdownView, { markdown: '**bold** x\n\n- one\n- two\n\n[ok](https://ok.test)' }));
    const view = screen.getByTestId('journal-preview');
    expect(view.querySelector('strong')?.textContent).toBe('bold');
    expect(view.querySelectorAll('li')).toHaveLength(2);
    expect(view.querySelector('a')?.getAttribute('href')).toBe('https://ok.test');
  });

  it('renders hostile markdown INERT: no raw HTML, no onerror img, javascript: href dropped', () => {
    (window as unknown as { __pwned?: number }).__pwned = undefined;
    const hostile = '<script>window.__pwned=1</script>\n\n[x](javascript:alert(1))\n\n<img src=x onerror="window.__pwned=1">';
    render(createElement(MarkdownView, { markdown: hostile }));
    const view = screen.getByTestId('journal-preview');
    expect(view.querySelector('script')).toBeNull(); // raw HTML is escaped text, not an element
    expect(view.querySelector('img')).toBeNull();
    const href = view.querySelector('a')?.getAttribute('href') ?? '';
    expect(href).not.toMatch(/javascript:/i); // urlTransform stripped it
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });
});

describe('MarkdownView — words that are a task', () => {
  const ID = '0190c0de-0000-7000-8000-000000000001';
  it('open it, and are never an address to follow', () => {
    const onOpenTask = vi.fn();
    render(createElement(MarkdownView, { markdown: `[call Ana](prisms://task/${ID}) [x](prisms://clock-out)`, onOpenTask }));
    fireEvent.click(screen.getByRole('button', { name: 'call Ana' }));
    expect(onOpenTask).toHaveBeenCalledWith(ID);
    expect(document.querySelector('a[href^="prisms:"]')).toBeNull();
  });
});

describe('DayJournalPanel — editor', () => {
  it('adopts the synced content into the editor (ZWJ emoji intact)', () => {
    // J7: the edit surface is the TipTap WYSIWYG (mocked here to a textarea). Its
    // markdown formatting (bold/task toggle/…) is covered by e2e; the pure
    // `applyMarkdownEdit` transform keeps its unit tests in @prisms/ui.
    state.entry = { id: 'j1', content: `${ZWJ} family`, deleted_at: null };
    render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    expect((screen.getByTestId('journal-rich') as HTMLTextAreaElement).value).toBe(`${ZWJ} family`);
  });

  it('the menu offers "Lock edit" while editable and "Edit" once the row is locked', () => {
    state.entry = { id: 'j1', content: '# Title', deleted_at: null, locked: false };
    const editable = render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    openNoteMenu();
    expect(screen.getByTestId('journal-preview-toggle').textContent).toBe('Lock edit');
    fireEvent.click(screen.getByTestId('journal-preview-toggle'));
    expect(screen.queryByTestId('journal-menu-pop')).toBeNull(); // acting closes it
    editable.unmount();

    state.entry = { id: 'j1', content: '# Title', deleted_at: null, locked: true };
    render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    expect(screen.getByTestId('journal-preview').querySelector('h1')?.textContent).toBe('Title');
    openNoteMenu();
    expect(screen.getByTestId('journal-preview-toggle').textContent).toBe('Edit');
  });

  it('Export .md downloads the current content as YYYY-MM-DD.md', async () => {
    state.entry = { id: 'j1', content: 'my note 🚀', deleted_at: null };
    render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    let captured: { name: string; blob: Blob } | null = null;
    const createURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      captured = { name: '', blob: b as Blob };
      return 'blob:mock';
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      if (captured) captured.name = this.download;
    });

    openNoteMenu();
    fireEvent.click(screen.getByTestId('journal-export'));

    expect(captured).not.toBeNull();
    expect(captured!.name).toBe('2026-06-11.md');
    expect(await captured!.blob.text()).toBe('my note 🚀');
    createURL.mockRestore();
    revoke.mockRestore();
    click.mockRestore();
  });

  it('Delete calls journal.delete for the live row', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null };
    render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    openNoteMenu();
    fireEvent.click(screen.getByTestId('journal-delete'));
    expect(command('deleteJournal')).toHaveBeenCalledWith('j1');
  });

  it('tags: offered only for a note that exists, written through setJournalTags, read-only when locked', () => {
    // a day with nothing written has no row to tag: the tag row stays mounted
    // (so it can unfold as the first words arrive) but folded shut and inert —
    // not reachable by Tab or click
    render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    const folded = screen.getByTestId('journal-tags-clip');
    expect(folded.classList.contains('px-jn-tags-clip--open')).toBe(false);
    expect(folded.hasAttribute('inert')).toBe(true);
    cleanup();

    state.entry = { id: 'j1', content: 'x', deleted_at: null, tags: ['work'] } as never;
    const editable = render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    expect(screen.getByTestId('journal-tag-work')).toBeTruthy();
    fireEvent.change(screen.getByTestId('journal-tag-input'), { target: { value: 'Health' } });
    fireEvent.keyDown(screen.getByTestId('journal-tag-input'), { key: 'Enter' });
    expect(command('setJournalTags')).toHaveBeenCalledWith('j1', ['work', 'health']);
    fireEvent.click(screen.getByTestId('journal-tag-remove-work'));
    // composes on what was just asked for (work, health), not the lagging row
    expect(command('setJournalTags')).toHaveBeenLastCalledWith('j1', ['health']);
    editable.unmount();

    // locked: the chips stay (it still shows how the note is filed), the controls go
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: true, tags: ['work'] } as never;
    render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    expect(screen.getByTestId('journal-tag-work')).toBeTruthy();
    expect(screen.queryByTestId('journal-tag-input')).toBeNull();
    expect(screen.queryByTestId('journal-tag-remove-work')).toBeNull();
  });

  it('the note actions are ONLY reachable through the corner menu', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null };
    render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    for (const id of ['journal-preview-toggle', 'journal-export', 'journal-delete']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    openNoteMenu();
    for (const id of ['journal-preview-toggle', 'journal-export', 'journal-delete']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });

  it('actions="lock" (the Agenda) shows ONE control and no menu at all', () => {
    state.entry = { id: 'j1', content: '# Title', deleted_at: null, locked: false };
    const editable = render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX, actions: 'lock' }));
    for (const id of ['journal-menu', 'journal-export', 'journal-delete']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    // The icon shows the note's STATE: the shackle stands open while the note is
    // editable and drops shut once locked. It is ONE padlock drawn as two parts —
    // a static body and a shackle that swings — so `data-state` is what says which
    // way it is hanging; the parts in the DOM never change.
    const toggle = screen.getByTestId('journal-preview-toggle');
    const hrefs = (el: Element) => [...el.querySelectorAll('use')].map((u) => u.getAttribute('href'));
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.getAttribute('data-state')).toBe('unlocked');
    expect(hrefs(toggle)).toEqual(['#i-lockbody', '#i-lockshackle']);
    expect(toggle.getAttribute('title')).toBe('Lock edit');
    editable.unmount();

    state.entry = { id: 'j1', content: '# Title', deleted_at: null, locked: true };
    render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX, actions: 'lock' }));
    expect(screen.getByTestId('journal-preview').querySelector('h1')?.textContent).toBe('Title');
    const locked = screen.getByTestId('journal-preview-toggle');
    expect(locked.getAttribute('aria-pressed')).toBe('true');
    expect(locked.getAttribute('data-state')).toBe('locked');
    expect(hrefs(locked)).toEqual(['#i-lockbody', '#i-lockshackle']); // same parts, swung shut
    expect(locked.getAttribute('title')).toBe('Edit');
  });

  it('the lock is hidden — but still holds its slot — until the day has a note', () => {
    // `data-ready` drives opacity, NOT display: the button occupies its space the
    // whole time, so the title does not resize the instant a note becomes
    // lockable. It is also off the a11y tree while inoperable.
    state.entry = null;
    const empty = render(createElement(DayJournalPanel, { date: '2026-08-09', ctx: CTX, actions: 'lock' }));
    const hidden = screen.getByTestId('journal-preview-toggle');
    expect(hidden.getAttribute('data-ready')).toBe('false');
    expect(hidden.getAttribute('aria-hidden')).toBe('true');
    expect((hidden as HTMLButtonElement).disabled).toBe(true);
    empty.unmount();

    state.entry = { id: 'j1', content: 'something', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-09', ctx: CTX, actions: 'lock' }));
    const shown = screen.getByTestId('journal-preview-toggle');
    expect(shown.getAttribute('data-ready')).toBe('true');
    expect(shown.getAttribute('aria-hidden')).toBeNull();
    expect((shown as HTMLButtonElement).disabled).toBe(false);
  });

  it('the shackle only swings once the lock has been WORKED, never on arrival', () => {
    // The keyframes key off `data-state`, and CSS cannot tell a state that just
    // changed from one that was rendered that way — so opening a locked note
    // would swing the shackle open as if someone had just unlocked it. The flag
    // is set on the click, so the animation belongs to the act, not the arrival.
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: true };
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    const toggle = screen.getByTestId('journal-preview-toggle');
    expect(toggle.getAttribute('data-state')).toBe('locked');
    expect(toggle.getAttribute('data-animate')).toBeNull(); // arrived locked — no swing

    fireEvent.click(toggle);
    expect(toggle.getAttribute('data-animate')).toBe('true');
  });

  it('the lock sits on the title row, not above it', () => {
    // Alignment is CSS, but the STRUCTURE it needs is pinned here: the button has
    // to be a sibling of the title inside the title row. Top-aligning it against
    // the title+date block is what left it floating above the title.
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    const row = screen.getByTestId('journal-title').closest('.px-jn-titlerow');
    expect(row).not.toBeNull();
    expect(row!.contains(screen.getByTestId('journal-preview-toggle'))).toBe(true);
    // the date is a caption BELOW the row, not part of it
    expect(row!.contains(screen.getByTestId('journal-date'))).toBe(false);
  });

  it('renders the lock state from the SYNCED row, not local state', () => {
    // `locked` is a field on the day's own row, so it arrives with the entry and
    // is per-day by construction — the panel holds no lock state of its own.
    state.entry = { id: 'j1', content: '# Mon', deleted_at: null, locked: true };
    const locked = render(createElement(DayJournalPanel, { date: '2026-08-03', ctx: CTX, actions: 'lock' }));
    expect(screen.getByTestId('journal-preview')).toBeTruthy();
    expect(screen.getByTestId('journal-preview-toggle').getAttribute('aria-pressed')).toBe('true');
    locked.unmount();

    state.entry = { id: 'j2', content: '# Tue', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-04', ctx: CTX, actions: 'lock' }));
    expect(screen.getByTestId('journal-rich')).toBeTruthy();
    expect(screen.queryByTestId('journal-preview')).toBeNull();
  });

  it('a day with no row yet is editable', () => {
    state.entry = null;
    render(createElement(DayJournalPanel, { date: '2026-08-09', ctx: CTX, actions: 'lock' }));
    expect(screen.getByTestId('journal-rich')).toBeTruthy();
    expect(screen.getByTestId('journal-preview-toggle').getAttribute('aria-pressed')).toBe('false');
  });

  it('the lock toggle uploads journal.set_locked for THAT note', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    fireEvent.click(screen.getByTestId('journal-preview-toggle'));
    expect(command('setJournalLocked')).toHaveBeenCalledWith('j1', true);
  });

  it('locking never writes — the editor tearing down must not delete the note', () => {
    // Unmounting the editor fires a blur carrying empty content, and that handler
    // is the save path: locking a note used to soft-delete it. Caught by the e2e
    // (lock, unlock, editor blank), pinned here.
    state.entry = { id: 'j1', content: 'real words', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    fireEvent.click(screen.getByTestId('journal-preview-toggle'));
    // …and now the editor's own teardown blur arrives, carrying nothing. There is
    // no element left to blur by this point — which is the whole difficulty — so
    // it comes through the handler the editor was given.
    editorProps.onBlur?.('');
    expect(command('deleteJournal')).not.toHaveBeenCalled();
    expect(command('writeJournal')).not.toHaveBeenCalled();
  });

  it('flushes a pending edit BEFORE locking, so the lock cannot strand it', () => {
    // The other side of the rule above: writes stop at the lock, so whatever is
    // still in the debounce has to go first or it is lost.
    state.entry = { id: 'j1', content: 'start', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    fireEvent.change(screen.getByTestId('journal-rich'), { target: { value: 'start + more' } });
    expect(command('writeJournal')).not.toHaveBeenCalled(); // still inside the debounce

    fireEvent.click(screen.getByTestId('journal-preview-toggle'));
    expect(command('writeJournal')).toHaveBeenCalledWith({ existingId: 'j1', entryDate: '2026-08-07', content: 'start + more' });
  });

  it('a double click locks once, not lock-then-unlock', () => {
    // Two commands for one gesture is the visible half; the real hazard is that
    // they race each other to the server on a field with no ordering of its own.
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    const toggle = screen.getByTestId('journal-preview-toggle');
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(command('setJournalLocked')).toHaveBeenCalledTimes(1);
    expect(command('setJournalLocked')).toHaveBeenCalledWith('j1', true);
  });

  it('answers again once the fold has finished', async () => {
    // The deafness is bounded by the animation, not by the command completing —
    // a control that stayed dead until the server replied would feel broken
    // offline, where the write is queued and there is nothing to wait for.
    vi.useFakeTimers();
    try {
      state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
      render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
      const toggle = screen.getByTestId('journal-preview-toggle');
      fireEvent.click(toggle);
      fireEvent.click(toggle);
      expect(command('setJournalLocked')).toHaveBeenCalledTimes(1);

      await act(async () => { vi.advanceTimersByTime(400); });
      fireEvent.click(toggle);
      expect(command('setJournalLocked')).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('paints the lock on the CLICK, without waiting for the row to come back', () => {
    // The command is queued, not awaited. `state.entry` is deliberately left
    // unlocked here — this is exactly the window the panel used to sit dead in,
    // waiting on a write transaction and a query invalidation across a worker.
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    const toggle = screen.getByTestId('journal-preview-toggle');
    expect(toggle.getAttribute('data-state')).toBe('unlocked');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('data-state')).toBe('locked'); // same tick, row unchanged
    expect(screen.getByTestId('journal-preview')).toBeTruthy(); // and the body has folded
  });

  it('puts the lock back if the command is rejected', async () => {
    // An optimistic paint that survives a rejection is a lie on screen. The queue
    // itself is durable, so nothing is lost by reverting the picture.
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    command('setJournalLocked').mockImplementationOnce(async () => {
      throw new Error('rejected');
    });
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    const toggle = screen.getByTestId('journal-preview-toggle');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('data-state')).toBe('locked'); // optimistic

    await act(async () => undefined); // let the rejection settle and React re-render
    expect(toggle.getAttribute('data-state')).toBe('unlocked'); // reverted to the row
  });

  it('marks the panel ready only once the day has been read', () => {
    // The Agenda hangs its fade-in on this. While the day is still loading the
    // panel must NOT be ready, or the fade plays over the blurred note and the
    // note itself then appears with no transition at all.
    state.entry = null;
    state.loading = true;
    state.settled = false;
    const loading = render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    expect(screen.getByTestId('journal-2026-08-07').className).not.toContain('px-journal--ready');
    loading.unmount();

    state.loading = false;
    state.settled = true;
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    expect(screen.getByTestId('journal-2026-08-07').className).toContain('px-journal--ready');
  });

  it('shows the note blurred and inert while the day loads — never a "Loading…" line', () => {
    state.entry = null;
    state.loading = true;
    state.settled = false;
    const view = render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    const panel = screen.getByTestId('journal-2026-08-07');
    expect(panel.className).toContain('px-journal--loading');
    expect(panel.hasAttribute('inert')).toBe(true); // nothing to type into a note that is about to land
    expect(panel.textContent).not.toContain('Loading');
    expect(screen.getByTestId('journal-rich')).toBeTruthy(); // the note itself, under the blur

    // …and when the day lands it grows into place
    state.loading = false;
    state.settled = true;
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    view.rerender(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    expect(panel.className).toContain('px-journal--arrived');
    expect(panel.className).not.toContain('px-journal--loading');
    expect(panel.hasAttribute('inert')).toBe(false);
  });

  it('does not play the arrival for a day already read when it mounts', () => {
    state.loading = false;
    state.settled = true;
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    expect(screen.getByTestId('journal-2026-08-07').className).not.toContain('px-journal--arrived');
  });
  it('a day with no note cannot be locked — there is nothing to lock', () => {
    state.entry = null;
    render(createElement(DayJournalPanel, { date: '2026-08-09', ctx: CTX, actions: 'lock' }));
    const toggle = screen.getByTestId('journal-preview-toggle') as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(command('setJournalLocked')).not.toHaveBeenCalled();
  });

  it('the menu variant issues the same command', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: true };
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX }));
    openNoteMenu();
    fireEvent.click(screen.getByTestId('journal-preview-toggle'));
    expect(command('setJournalLocked')).toHaveBeenCalledWith('j1', false);
  });

  it('Delete is absent for a day with no saved note', () => {
    state.entry = null;
    render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    openNoteMenu();
    expect(screen.queryByTestId('journal-delete')).toBeNull();
    expect(screen.getByTestId('journal-export')).toBeTruthy();
  });

  it('quick keystrokes into a NEW note all go to ONE row — the id it minted — not one each', () => {
    // 2026-11-24: "c" minted the day's row and "cd", 150 ms later, minted another
    // before the first came back — the server then reported the user's own
    // keystroke as an edit conflict. The panel now reuses the id it minted.
    state.entry = null;
    render(createElement(DayJournalPanel, { date: '2026-11-24', ctx: CTX }));
    const editor = screen.getByTestId('journal-rich');
    fireEvent.change(editor, { target: { value: 'c' } });
    fireEvent.blur(editor, { target: { value: 'c' } });
    fireEvent.change(editor, { target: { value: 'cd' } });
    fireEvent.blur(editor, { target: { value: 'cd' } });
    const calls = command('writeJournal').mock.calls.map((c) => c[0] as { existingId?: string; content: string });
    expect(calls.map((c) => c.content)).toEqual(['c', 'cd']);
    expect(calls[0]!.existingId).toBeTruthy();
    expect(calls[1]!.existingId).toBe(calls[0]!.existingId);

    // clearing it deletes THAT row; typing again then starts a fresh one
    fireEvent.change(editor, { target: { value: '' } });
    fireEvent.blur(editor, { target: { value: '' } });
    expect(command('deleteJournal')).toHaveBeenCalledWith(calls[0]!.existingId);
    fireEvent.change(editor, { target: { value: 'again' } });
    fireEvent.blur(editor, { target: { value: 'again' } });
    const last = command('writeJournal').mock.calls.at(-1)![0] as { existingId?: string };
    expect(last.existingId).toBeTruthy();
    expect(last.existingId).not.toBe(calls[0]!.existingId);
  });

  // --- an empty note is not a note -----------------------------------------

  it('typing nothing on a blank day stores NOTHING', () => {
    state.entry = null;
    const { unmount } = render(createElement(DayJournalPanel, { date: '2026-08-11', ctx: CTX }));
    fireEvent.change(screen.getByTestId('journal-rich'), { target: { value: '   \n\n' } });
    unmount(); // flush
    expect(command('writeJournal')).not.toHaveBeenCalled();
    expect(command('deleteJournal')).not.toHaveBeenCalled();
  });

  it('clearing all the text DELETES the entry rather than storing a blank one', () => {
    state.entry = { id: 'j1', content: 'had words', deleted_at: null, locked: false };
    const { unmount } = render(createElement(DayJournalPanel, { date: '2026-08-11', ctx: CTX }));
    fireEvent.change(screen.getByTestId('journal-rich'), { target: { value: '' } });
    unmount();
    expect(command('deleteJournal')).toHaveBeenCalledWith('j1');
    expect(command('writeJournal')).not.toHaveBeenCalled();
  });

  it('a leftover bullet or heading marker still counts as empty', () => {
    state.entry = { id: 'j1', content: 'had words', deleted_at: null, locked: false };
    const { unmount } = render(createElement(DayJournalPanel, { date: '2026-08-11', ctx: CTX }));
    fireEvent.change(screen.getByTestId('journal-rich'), { target: { value: '- \n\n#' } });
    unmount();
    expect(command('deleteJournal')).toHaveBeenCalledWith('j1');
    expect(command('writeJournal')).not.toHaveBeenCalled();
  });

  // --- a day with activity is a note, written or not -----------------------

  it('a day with activity but no text can be titled; the title mints its row first', async () => {
    state.entry = null;
    state.dayLog = ACTIVE_DAY;
    render(createElement(DayJournalPanel, { date: '2026-08-11', ctx: CTX, actions: 'lock' }));
    const input = screen.getByTestId('journal-title') as HTMLInputElement;
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: 'Launch day' } });
    fireEvent.blur(input);
    const write = command('writeJournal');
    expect(write).toHaveBeenCalledTimes(1);
    const arg = write.mock.calls[0]![0] as { existingId: string; entryDate: string; content: string };
    expect(arg).toMatchObject({ entryDate: '2026-08-11', content: '' });
    await new Promise((r) => setTimeout(r)); // the title is queued behind the write
    expect(command('setJournalTitle')).toHaveBeenCalledWith(arg.existingId, 'Launch day');
  });

  it("today's title is editable even before anything happens or is written", async () => {
    const today = new Date().toISOString().slice(0, 10); // the mocked zone is UTC, day-reset 0
    state.entry = null;
    render(createElement(DayJournalPanel, { date: today, ctx: CTX, actions: 'lock' }));
    const input = screen.getByTestId('journal-title') as HTMLInputElement;
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: 'Fresh start' } });
    fireEvent.blur(input);
    expect(command('writeJournal')).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r)); // the title is queued behind the write
    expect(command('setJournalTitle')).toHaveBeenCalledWith(expect.any(String), 'Fresh start');
  });

  it('clearing the text of an activity day keeps the note (blank) instead of deleting it', () => {
    state.entry = { id: 'j1', content: 'had words', deleted_at: null, locked: false };
    state.dayLog = ACTIVE_DAY;
    const { unmount } = render(createElement(DayJournalPanel, { date: '2026-08-11', ctx: CTX }));
    fireEvent.change(screen.getByTestId('journal-rich'), { target: { value: '' } });
    unmount();
    expect(command('deleteJournal')).not.toHaveBeenCalled();
    expect(command('writeJournal')).toHaveBeenCalledWith({ existingId: 'j1', entryDate: '2026-08-11', content: '' });
  });

  it('clearing the text of a TITLED note keeps the note too — the title is not thrown away', () => {
    state.entry = { id: 'j1', content: 'had words', deleted_at: null, locked: false, title: 'Trip planning' };
    const { unmount } = render(createElement(DayJournalPanel, { date: '2026-08-11', ctx: CTX }));
    fireEvent.change(screen.getByTestId('journal-rich'), { target: { value: '' } });
    unmount();
    expect(command('deleteJournal')).not.toHaveBeenCalled();
    expect(command('writeJournal')).toHaveBeenCalledWith({ existingId: 'j1', entryDate: '2026-08-11', content: '' });
  });

  it('an already-blank activity day writes nothing on blur', () => {
    state.entry = { id: 'j1', content: '', deleted_at: null, locked: false };
    state.dayLog = ACTIVE_DAY;
    render(createElement(DayJournalPanel, { date: '2026-08-11', ctx: CTX }));
    fireEvent.blur(screen.getByTestId('journal-rich'), { target: { value: '' } });
    expect(command('writeJournal')).not.toHaveBeenCalled();
    expect(command('deleteJournal')).not.toHaveBeenCalled();
  });

  // --- the editable title ---------------------------------------------------

  it('shows "Untitled" as ghost text on an untitled note once it has loaded — never as the value', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    const input = screen.getByTestId('journal-title') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('Untitled');
    expect(screen.getByTestId('journal-date').textContent).toBe('Wed 5 Aug 2026');
  });

  it('typing a title records only what was typed; leaving the ghost alone records nothing', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    const input = screen.getByTestId('journal-title') as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(command('setJournalTitle')).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'T' } });
    expect(input.value).toBe('T');
    fireEvent.change(input, { target: { value: '' } });
    expect(input.value).toBe(''); // emptied: the ghost shows again, nothing is filled back in
    fireEvent.change(input, { target: { value: 'Trip' } });
    fireEvent.blur(input);
    expect(command('setJournalTitle')).toHaveBeenCalledWith('j1', 'Trip');
  });
  it('is BLANK while the day is still loading — the default must not flash first', () => {
    state.entry = null;
    state.loading = true;
    state.settled = false; // loading is, by definition, not yet settled
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    const input = screen.getByTestId('journal-title') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe(''); // nothing claimed about a note we do not have
    expect(screen.getByTestId('journal-date').textContent).toBe('Wed 5 Aug 2026'); // the day IS known
  });

  it('is BLANK for an unsettled read — the default must not be assumed from stale rows', () => {
    // The gap `isLoading` cannot express: rows ARE on screen (ROWS_CACHE standing
    // in for a mount that has not re-produced), so nothing reads as "loading", yet
    // their `title` has not been confirmed. Painting "Untitled" here is the
    // flash — it is overwritten the moment the live row lands.
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    state.loading = false;
    state.settled = false;
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    expect((screen.getByTestId('journal-title') as HTMLInputElement).value).toBe('');
  });

  it('shows a stored title even before the read settles — a real title is never wrong', () => {
    // The other side of the gate: only the DEFAULT is a claim about absence. A
    // title the row already carries cannot be contradicted by a later read, so
    // waiting on it would be a needless blank.
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false, title: 'Trip planning' };
    state.settled = false;
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    expect((screen.getByTestId('journal-title') as HTMLInputElement).value).toBe('Trip planning');
  });

  it('an EMPTY row that is locked is still editable — not a dead end', () => {
    // Rows predating the empty-note rule can be both empty and locked. Honouring
    // the lock there would leave the day unusable: no title and no unlock
    // (it is not a note), and no editor to type into (it is locked).
    state.entry = { id: 'j1', content: '', deleted_at: null, locked: true };
    render(createElement(DayJournalPanel, { date: '2026-08-07', ctx: CTX, actions: 'lock' }));
    expect(screen.getByTestId('journal-rich')).toBeTruthy(); // the editor, not the read-only render
    expect(screen.queryByTestId('journal-preview')).toBeNull();
  });

  it('names a day that has no note yet, but leaves it uneditable', () => {
    // Both screens open on TODAY, which usually holds nothing — blanking here
    // left the Agenda's note panel headerless in its most common state.
    // `disabled` keeps it a heading rather than a value that has been filled in for you.
    state.entry = null;
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    const input = screen.getByTestId('journal-title') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('Untitled');
    expect(input.disabled).toBe(true);
  });

  it('shows a stored title, with the date still visible', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false, title: 'Trip planning' };
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    expect((screen.getByTestId('journal-title') as HTMLInputElement).value).toBe('Trip planning');
    expect(screen.getByTestId('journal-date').textContent).toBe('Wed 5 Aug 2026');
  });

  it('the caption has its own per-device format (Settings)', () => {
    const prefs: Record<string, string> = { 'prisms.noteDate.format': 'dd-mmm-yyyy' };
    vi.stubGlobal('localStorage', { getItem: (k: string) => prefs[k] ?? null, setItem() {}, removeItem() {} });
    try {
      state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
      render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
      expect(screen.getByTestId('journal-date').textContent).toBe('05/Aug/2026');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renaming uploads journal.set_title on blur', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false };
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    const input = screen.getByTestId('journal-title');
    fireEvent.change(input, { target: { value: 'Trip planning' } });
    fireEvent.blur(input);
    expect(command('setJournalTitle')).toHaveBeenCalledWith('j1', 'Trip planning');
  });

  it('typing the default back clears the title', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false, title: 'Trip planning' };
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    const input = screen.getByTestId('journal-title');
    fireEvent.change(input, { target: { value: 'Untitled' } });
    fireEvent.blur(input);
    expect(command('setJournalTitle')).toHaveBeenCalledWith('j1', '');
  });

  it('a day with no note cannot be titled', () => {
    state.entry = null;
    render(createElement(DayJournalPanel, { date: '2026-08-11', ctx: CTX, actions: 'lock' }));
    expect((screen.getByTestId('journal-title') as HTMLInputElement).disabled).toBe(true);
  });

  it('a loaded note with a title shows the TITLE, never the default', () => {
    state.entry = { id: 'j1', content: 'x', deleted_at: null, locked: false, title: 'Trip planning' };
    render(createElement(DayJournalPanel, { date: '2026-08-05', ctx: CTX, actions: 'lock' }));
    expect((screen.getByTestId('journal-title') as HTMLInputElement).value).toBe('Trip planning');
  });

  it('flushes a pending debounced save on unmount (day switch, no blur) — last edit not lost', () => {
    state.entry = { id: 'j1', content: 'start', deleted_at: null };
    const { unmount } = render(createElement(DayJournalPanel, { date: '2026-06-11', ctx: CTX }));
    fireEvent.change(screen.getByTestId('journal-rich'), { target: { value: 'start + more' } });
    expect(command('writeJournal')).not.toHaveBeenCalled(); // still inside the debounce window

    unmount(); // switch day before the debounce fires AND without an onBlur flush
    expect(command('writeJournal')).toHaveBeenCalledWith({ existingId: 'j1', entryDate: '2026-06-11', content: 'start + more' });
    expect(command('writeJournal')).toHaveBeenCalledTimes(1); // exactly once — no double-write
  });
  it('the title shows no edit bubble — not on hover, not on focus', () => {
    const css = readFileSync(resolve(__dirname, '../../../packages/ui/src/theme.css'), 'utf8');
    expect(css).not.toMatch(/\.px-jn-title:hover/);
    // borderless, so the global text-field focus rule has no border to colour
    expect(css).toMatch(/\.px-jn-title\s*\{[^}]*border:\s*0;/);
    expect(css).not.toMatch(/\.px-jn-title:focus[^{]*\{[^}]*var\(--px-focus\)/);
  });
});

describe('Agenda — journal integration', () => {
  const today = bucketDate(asEpochMillis(Date.now()), 0, 'UTC');
  // the Week view is the calendar week holding today (ISO: from its Monday)
  const weekStart = weekStartOf(today, 'iso');
  const col = daysBetween(weekStart, today); // today's column
  const other = (col + 1) % 7; // another day of the same week
  const otherDate = addDays(weekStart, other);

  it('shows a note dot on a day with a note; the rail’s note defaults to today and swaps on a day-header click', () => {
    state.months = [{ entry_date: today, content: 'has a note' }];
    state.entry = { id: 'j1', content: 'has a note', deleted_at: null };
    render(createElement(Agenda, { ctx: CTX }));

    // dot present for today's column
    expect(screen.getByTestId(`note-dot-${today}`)).toBeTruthy();
    // W6: the note shows today's by DEFAULT (no click needed)
    expect(screen.getByTestId(`journal-${today}`)).toBeTruthy();
    expect((screen.getByTestId('journal-rich') as HTMLTextAreaElement).value).toBe('has a note');

    // clicking another day's number swaps the rail (and its note) to that day
    fireEvent.click(screen.getByTestId(`day-head-${other}`).querySelector('.px-cal-dn')!);
    expect(screen.getByTestId(`journal-${otherDate}`)).toBeTruthy();
    expect(screen.getByTestId('agenda-rail').getAttribute('data-date')).toBe(otherDate);
    expect(screen.queryByTestId('allday-draft')).toBeNull(); // it picked the day, nothing more
  });

  it('a click on the free space beside a day’s name and number drafts an all-day task there', () => {
    render(createElement(Agenda, { ctx: CTX }));
    fireEvent.click(screen.getByTestId(`day-head-${other}`)); // the header itself: the space either side
    expect(screen.getByTestId(`allday-${other}`).querySelector('[data-testid="allday-draft"]')).toBeTruthy();
    expect(screen.getByTestId('tb-toggle-allday').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('tb-cancel'));
    expect(screen.queryByTestId('allday-draft')).toBeNull();
  });

  it('splits a measured day head along a U: inside picks the day, the corners below it draft an all-day task', () => {
    render(createElement(Agenda, { ctx: CTX }));
    const head = screen.getByTestId(`day-head-${other}`);
    // a 100 × 40 head at the page's origin
    head.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40, x: 0, y: 0, toJSON: () => ({}) });

    fireEvent.click(head, { clientX: 4, clientY: 6 }); // top-left corner: above the U's end, the day
    expect(screen.queryByTestId('allday-draft')).toBeNull();
    expect(screen.getByTestId('agenda-rail').getAttribute('data-date')).toBe(otherDate);
    fireEvent.click(head, { clientX: 50, clientY: 34 }); // under the number, still inside the U
    expect(screen.queryByTestId('allday-draft')).toBeNull();

    fireEvent.click(head, { clientX: 6, clientY: 34 }); // bottom-left corner: below the U
    expect(screen.getByTestId(`allday-${other}`).querySelector('[data-testid="allday-draft"]')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tb-cancel'));
    fireEvent.click(head, { clientX: 95, clientY: 30 }); // bottom-right corner
    expect(screen.getByTestId(`allday-${other}`).querySelector('[data-testid="allday-draft"]')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tb-cancel'));
  });

  it('double-clicking a day header opens that day on its own: the Day view, paged to it', () => {
    render(createElement(Agenda, { ctx: CTX }));
    expect(screen.getByTestId('day-head-6')).toBeTruthy(); // a week is showing
    // the day's number (its name too) picks it, and the head says so while the pointer is on it
    const head = screen.getByTestId(`day-head-${other}`);
    const num = head.querySelector<HTMLElement>('.px-cal-dn')!;
    fireEvent.mouseMove(num);
    expect(head.title).toContain('Double-click to open this day on its own');

    // a real double-click: two clicks (the first picks the day), then dblclick
    fireEvent.click(num);
    fireEvent.click(num);
    fireEvent.doubleClick(num);

    expect(screen.getByTestId('view-day').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('day-head-1')).toBeNull(); // one day only…
    expect(screen.getByTestId('day-head-0').textContent).toContain(otherDate.slice(8)); // …and it is that day
    expect(screen.getByTestId(`journal-${otherDate}`)).toBeTruthy(); // its note in the rail
    const dayHead = screen.getByTestId('day-head-0');
    fireEvent.mouseMove(dayHead.querySelector('.px-cal-dn')!);
    expect(dayHead.title).not.toContain('Double-click'); // nothing more to open

    fireEvent.click(screen.getByTestId('view-week')); // leave the stored view as the other tests expect it
  });

  it('displays the week number identifier across views and updates with the week format setting', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Sun 2026-12-06: W49 in ISO (Mon–Sun), W50 in US (Sun–Sat)
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));
    try {
      render(createElement(Agenda, { ctx: CTX }));

      // the Week view is the ISO week holding the day: Mon 2026-11-30..Sun 2026-12-06, W49
      expect(screen.getByTestId('week-range').textContent).toBe('Nov 30 – Dec 6');
      expect(screen.getByTestId('agenda-week').textContent).toBe('W49');

      // the Day view: the one day, its week
      fireEvent.click(screen.getByTestId('view-day'));
      expect(screen.getByTestId('agenda-week').textContent).toBe('W49');

      // the Month view names the month, with no week badge
      fireEvent.click(screen.getByTestId('view-month'));
      expect(screen.getByTestId('week-range').textContent).toBe('Dec 2026');
      expect(screen.queryByTestId('agenda-week')).toBeNull();
      expect(screen.getByTestId('agenda-month')).toBeTruthy();

      // Switching to US (Sun–Sat): the week holding Sun Dec 6 is Dec 6..12, W50
      act(() => setWeekFormatPref('us'));
      fireEvent.click(screen.getByTestId('view-week'));
      expect(screen.getByTestId('agenda-week').textContent).toBe('W50');

      // When Agenda range format is already 'week', avoid duplicating the week badge
      act(() => setRangeFormatPref('week'));
      expect(screen.getByTestId('week-range').textContent).toBe('Week 50');
      expect(screen.queryByTestId('agenda-week')).toBeNull();
    } finally {
      act(() => {
        setWeekFormatPref('iso');
        setRangeFormatPref('month-days');
      });
      vi.useRealTimers();
    }
  });
});

describe('downloadJournalArchive (Settings .md archive, D7)', () => {
  it('fetches the notes and downloads a zip whose entries match the days (emoji byte-exact)', async () => {
    const days = [
      { entry_date: '2026-03-09', content: `hi ${ZWJ}`, updated_at: 't' },
      { entry_date: '2026-05-02', content: 'may', updated_at: 't' },
    ];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ entries: days }), { status: 200, headers: { 'content-type': 'application/json' } }));
    let captured: Blob | null = null;
    const createURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      captured = b as Blob;
      return 'blob:mock';
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const name = await downloadJournalArchive();

    expect(name).toMatch(/^prisms-journal_.*\.zip$/);
    expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/sync/journal/export'), expect.objectContaining({ credentials: 'include' }));
    const files = unzipSync(new Uint8Array(await captured!.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(['journal/2026/2026-03-09.md', 'journal/2026/2026-05-02.md']);
    expect(strFromU8(files['journal/2026/2026-03-09.md']!)).toBe(`hi ${ZWJ}`);
    fetchSpy.mockRestore();
    createURL.mockRestore();
    revoke.mockRestore();
    click.mockRestore();
  });
});
