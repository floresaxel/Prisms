/**
 * DayJournal (J4/J7, D2/D3/D7): the left-panel editor for a calendar day's note.
 * The panel itself (`NotePanel`) is any note's: a day's here, a week's, a month's or
 * a quarter's in PeriodJournal.tsx. Each says where its text is kept (`NoteSource`).
 * The edit surface is the TipTap WYSIWYG (`RichJournalEditor`, J7) bound to the
 * markdown `content` field; locking renders the same markdown read-only via
 * `react-markdown`+`remark-gfm` (the exact sanitized output shared with the `.md`
 * export and other clients). The chrome around it depends on where the panel is
 * mounted — see the `actions` prop. Mobile keeps the J4 toolbar/textarea editor
 * and its own Preview/Export/Delete buttons.
 *
 * Rendering is SANITIZED (D2): raw HTML in the markdown is NEVER rendered
 * (react-markdown default — we deliberately do NOT add rehype-raw), link hrefs are
 * allowlisted to http/https/mailto (anything else, e.g. `javascript:`, is dropped; a
 * `prisms://task/…` link is a button that opens the task, never an address),
 * and task-list checkboxes render disabled. Saves debounce (SAVE_DEBOUNCE_MS) + flush on blur
 * (and on unmount) via `journal.write`; an explicit Delete soft-deletes; empty
 * saves are allowed.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { addDays, asEpochMillis, bucketDate, composeDayMarkdown, isDayLogEmpty, type JournalEntry, type NotePeriod } from '@prisms/core';
import {
  Ic,
  isJournalContentEmpty,
  journalDayFilename,
  newId,
  useCommands,
  useDayLog,
  useJournalDay,
  useUserSettings,
  type CommandContext,
} from '@prisms/ui';

import { sheetDate } from '../journal-dates';
import { readJournalLocked, writeJournalLocked } from '../journal-lock-cache';
import type { NoteDates } from '../journal-tasks';
import { formatNoteDate, UNTITLED_NOTE, useNoteDateFormatPref } from '../note-date-format';
import { taskIdOfLink, taskIdsIn } from '../task-links';
import { tr } from '../terms';

import { DayLogSection } from './DayLogSection';
import { JournalDayLog } from './JournalDayLog';
import { useNoteTasks, type NoteTaskCommands } from './note-tasks';
import { NoteTags } from './NoteTags';
import { RichJournalEditor } from './RichJournalEditor';
import { useOptionalTaskDetail } from './TaskDetail';

/**
 * How long after the last keystroke a note is written. Deliberately short: the
 * debounce exists to coalesce a typing burst into one command, and a shorter
 * window trades command volume for a note that reaches the server (and the
 * user's other devices) sooner. A blur still flushes immediately regardless.
 */
const SAVE_DEBOUNCE_MS = 100;

/**
 * How long the lock's fold runs, and therefore how long the lock ignores further
 * clicks. It is the LONGEST duration in theme.css's lock set — the toolbar
 * collapse and the field's min-height, both 194ms; the padlock's own turn (154ms
 * shutting, 184ms opening) finishes inside it. Keep this in step with those: too
 * short and a double click still gets through, too long and the control feels
 * stuck after it has visibly settled.
 */
const LOCK_ANIM_MS = 194;

/**
 * How long the remembered lock state stands in for a day's row while that row is
 * still on its way. Comfortably longer than the arrival it covers (~80ms
 * measured, worst case a few hundred), and short enough that a day whose note
 * has gone missing settles into the truth quickly rather than sitting on a
 * memory. A slower arrival than this shows the note blurred until it lands.
 */
const LOCK_HINT_MS = 600;

/** Allow only these link schemes; everything else (javascript:, data:, …) is dropped. */
const SAFE_URL = /^(https?:|mailto:)/i;
const urlTransform = (url: string): string => (SAFE_URL.test(url) || taskIdOfLink(url) !== null ? url : '');

/**
 * Sanitized markdown renderer (D2). No raw-HTML path (no rehype-raw), href scheme
 * allowlist, task checkboxes disabled. Exported so tests can assert inertness.
 */
export const MarkdownView = memo(function MarkdownView({ markdown, onOpenTask }: { markdown: string; onOpenTask?: (taskId: string) => void }) {
  const components = useMemo<Components>(
    () => ({
      a: ({ node, href, children, ...rest }) => {
        void node; // (not an attribute)
        const taskId = taskIdOfLink(href);
        if (taskId === null) return <a href={href} {...rest}>{children}</a>;
        if (!onOpenTask) return <span>{children}</span>;
        return (
          <button type="button" className="px-task-open px-md-task" data-task-link={taskId} aria-haspopup="dialog" title={tr('Open task details')} onClick={() => onOpenTask(taskId)}>
            {children}
          </button>
        );
      },
    }),
    [onOpenTask],
  );
  return (
    <div className="px-md" data-testid="journal-preview">
      <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={urlTransform} components={components}>
        {markdown}
      </ReactMarkdown>
    </div>
  );
});

/** What an open note is about: a day, or the week, month or quarter around it. */
export type NoteScale = 'day' | NotePeriod;
const SCALES: readonly (readonly [NoteScale, string])[] = [
  ['day', 'Day'],
  ['week', 'Week'],
  ['month', 'Month'],
  ['quarter', 'Quarter'],
];

/** What the Journal screen gives the panel when it is the open sheet. */
export interface JournalSheet {
  /** Tags used on other notes, for the tag picker. */
  suggestions: readonly string[];
  /** Open the note of a day, or of the week, month or quarter a day is in. */
  onOpen: (scale: NoteScale, date: string) => void;
  /** The same dates at another scale: a day's week, a month's quarter. */
  onScale: (scale: NoteScale) => void;
  /** Filter the journal by a tag (pressing one on a locked note). */
  onTag: (tag: string) => void;
  onToast: (message: ReactNode, undo?: () => void) => void;
  /**
   * "Make a task" from a line of the note of those dates ('' when the caret is on none).
   * Answers with the task's id, which the line then links to; `unlink` makes it plain again.
   */
  onMakeTask: (text: string, of: NoteDates, unlink: (taskId: string) => void) => string | null;
  /** Whether a task the note names is still there to open. */
  hasTask: (taskId: string) => boolean;
}

/** Where a note is read from and written to, and what is known about it. */
export interface NoteSource {
  /** Names the note on this device (a day's date, 'week:2026-12-28'): its remembered lock, its test id. */
  key: string;
  /** The dates it is about: where a line of it made a task is filed. */
  of: NoteDates;
  entry: Pick<JournalEntry, 'id' | 'content' | 'title' | 'tags' | 'locked'> | null;
  isLoading: boolean;
  isSettled: boolean;
  /** Something is recorded for it, so it is a note even with no text written. */
  active: boolean;
  /** It is about now (today, this week): it can be titled before anything is written. */
  current: boolean;
  write: (id: string, content: string) => Promise<void>;
  setTitle: (id: string, title: string) => Promise<void>;
  setTags: (id: string, tags: readonly string[]) => Promise<void>;
  setLocked: (id: string, locked: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Its `.md` file, with `content` as its text. */
  file: (content: string) => { name: string; text: string };
}

/** The line over the title on the Journal screen: what the note is about, and the way to its neighbours. */
export interface NoteLine {
  scale: NoteScale;
  text: string;
  /** What the title asks while the note is about now and has none. */
  ask: string;
  before: string;
  after: string;
  onStep: (n: 1 | -1) => void;
  /** The way back to now, when the open note is not about it. */
  now: { label: string; go: () => void } | null;
}

/**
 * Editor for one day. Mounted with `key={date}` by the Agenda so it re-initializes
 * per day.
 */
export function DayJournalPanel({
  date,
  ctx,
  showDayLog = true,
  sheet,
  ...panel
}: {
  date: string;
  ctx: CommandContext;
  /**
   * Whether the day's clocked log follows the note. The Agenda's compact left
   * column (week and two-week views) drops it — there the panel is just the note.
   */
  showDayLog?: boolean;
  typeAnywhere?: boolean;
  actions?: 'menu' | 'lock';
  sheet?: JournalSheet;
}) {
  const { entry, isLoading, isSettled } = useJournalDay(date);
  const commands = useCommands(ctx);
  // Annex L: derived at render from the warm provider — null when the built-in
  // automation is off or the day holds nothing.
  const dayLog = useDayLog(date);
  const { timezone, dayResetHour, journalDayLog } = useUserSettings();
  const dateFormat = useNoteDateFormatPref();
  const today = useMemo(() => bucketDate(asEpochMillis(Date.now()), dayResetHour, timezone), [dayResetHour, timezone]);
  const note: NoteSource = {
    key: date,
    of: { scale: 'day', start: date },
    entry,
    isLoading,
    isSettled,
    active: !isDayLogEmpty(dayLog),
    current: date === today,
    write: (id, content) => commands.writeJournal({ existingId: id, entryDate: date, content }),
    setTitle: (id, title) => commands.setJournalTitle(id, title),
    setTags: (id, tags) => commands.setJournalTags(id, tags),
    setLocked: (id, locked) => commands.setJournalLocked(id, locked),
    remove: (id) => commands.deleteJournal(id),
    // The note VERBATIM, then the day-log section (D7) — the same core compose
    // the archive zip and mobile Share use, so no two surfaces can disagree.
    file: (content) => ({ name: journalDayFilename(date), text: composeDayMarkdown(content, dayLog, { timezone }) }),
  };
  const line: NoteLine | undefined = sheet && {
    scale: 'day',
    text: sheetDate(date, dateFormat, today),
    ask: 'How is today going?',
    before: 'The day before',
    after: 'The day after',
    onStep: (n) => sheet.onOpen('day', addDays(date, n)),
    now: date === today ? null : { label: 'Today', go: () => sheet.onOpen('day', today) },
  };
  return (
    <NotePanel {...panel} note={note} commands={commands} sheet={sheet} line={line} caption={formatNoteDate(date, dateFormat)}>
      {sheet
        ? journalDayLog && <JournalDayLog entries={dayLog} timezone={timezone} date={date} dayResetHour={dayResetHour} ctx={ctx} onToast={sheet.onToast} />
        : showDayLog && <DayLogSection entries={dayLog} timezone={timezone} date={date} dayResetHour={dayResetHour} />}
    </NotePanel>
  );
}

/**
 * One note: its title, tags, text and lock. Mounted with a `key` per note, so it
 * starts over for each; the draft adopts the synced content when it first loads but
 * never clobbers an in-progress edit (`dirty`). The live row's id goes with every
 * write so edits patch that row — a new note mints one. `children` is what Prisms
 * recorded for the same dates, shown under the note once it is read.
 */
export function NotePanel({
  note,
  commands,
  caption,
  line,
  actions = 'menu',
  typeAnywhere = false,
  sheet,
  children,
}: {
  note: NoteSource;
  /** For the tasks its text names. */
  commands: NoteTaskCommands;
  /** The date under the title, where there is no line over it. */
  caption?: string;
  /** With `sheet`: the line over the title. */
  line?: NoteLine;
  children?: ReactNode;
  /** Typing on the screen with no field focused goes into this note (the Agenda). */
  typeAnywhere?: boolean;
  /**
   * Which chrome the panel carries.
   * - `menu` (default, the Journal screen): the "⋯" menu — lock/edit, Export .md,
   *   Delete. That screen is where a note is managed, so it keeps the full set.
   * - `lock`: a single lock/pencil toggle and nothing else. The Agenda uses this
   *   — there the note is a side panel next to the week, and export/delete are a
   *   click away on the Journal screen.
   */
  actions?: 'menu' | 'lock';
  /**
   * The Journal screen's own layout: the day over the title with a way to the days
   * around it, the menu on that line, "Make a task" among the tools, and the day log
   * with its habits and actions. Without it the panel is the Agenda's.
   */
  sheet?: JournalSheet;
}) {
  const { entry, isLoading, isSettled } = note;
  const tasks = useNoteTasks(commands, sheet?.onToast);
  /**
   * The day was NOT yet read when this panel mounted (a cold start: the local
   * database is still opening). It then shows blurred and inert, and sharpens and
   * grows into place when the day lands — rather than a "Loading…" line that the
   * note replaces with a jump. A day already read mounts sharp and only fades.
   */
  const [arrives] = useState(isLoading);
  const [draft, setDraft] = useState(entry?.content ?? '');
  const [menuOpen, setMenuOpen] = useState(false);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const existingId = entry?.id;
  /**
   * The id this panel minted for a day that had no note yet, reused by every
   * write until that row is back in `entry`.
   *
   * Without it, each keystroke into a NEW note minted its own id: the first one
   * ("c") created the row, and the next one ("cd", ~150 ms later, before the row
   * had come back to the panel) asked for the same day under a second id. The
   * server merged them onto one row — and reported the user's own first keystroke
   * as an edit conflict that "your older value was not applied". Cleared when the
   * note is deleted, so typing again starts a fresh row rather than writing into
   * a deleted one.
   */
  const mintedId = useRef<string | null>(null);
  /** The row this day's writes go to: the live one, or the one this panel minted. */
  const rowIdForWrite = (): string => {
    if (entry?.id) return entry.id;
    mintedId.current ??= newId();
    return mintedId.current;
  };
  /** The row to delete / title: the live one, or a just-minted one not back yet. */
  const knownRowId = (): string | undefined => entry?.id ?? mintedId.current ?? undefined;
  const menuRef = useRef<HTMLDivElement | null>(null);

  /** Title and lock belong to a note that EXISTS; a blank day has neither. */
  const hasNote = existingId !== undefined && !isJournalContentEmpty(draft);
  const storedTitle = (entry?.title ?? '').trim();
  /**
   * A day that recorded something — work scheduled, completed or clocked — is a
   * note even with no text written, so it can be titled (and a title keeps its row
   * when the text is cleared). Today is titleable too: it is the note you open
   * first, whether or not anything has happened yet. A day with none of these
   * stays an empty day, which is not saved.
   */
  const titleable = hasNote || note.active || storedTitle !== '' || note.current;
  /**
   * The heading: the stored title, else "Untitled" — but the two are NOT
   * equally safe to render early, so they are gated differently.
   *
   * A stored title is shown the instant it arrives: it is the note's own value,
   * so it can never be contradicted by a later read.
   *
   * The default is the opposite — it asserts that this note has NO title, which
   * is only true once the row has actually been read. Deriving it from
   * `entry?.title` alone assumes the absence: `entry` also carries an empty
   * `title` while the read is unsettled (a cold load, or `ROWS_CACHE` standing in
   * with rows this mount has not re-produced), so the default would paint for a
   * frame and then be overwritten by the real title. It waits for `isSettled`.
   *
   * A day with NO note yet gets the default too (the date under it says which day
   * the note WILL be filed under). The panel used to blank there on the reasoning that a title
   * belongs to a note that exists, but both screens open on TODAY, which usually
   * has nothing written yet: the common view of the Agenda's note panel was a
   * headerless box. The input stays disabled, so this reads as a heading rather
   * than an editable value that has been filled in for you.
   */
  const ghostTitle = isSettled ? UNTITLED_NOTE : '';
  /**
   * The LOCKED (read-only) state of THIS day, surfaced as "Lock edit" ⇄ "Edit".
   * It is a SYNCED field on the day's row (`journal_entries.locked`), not local
   * UI state, so a day locked here opens locked on every other device.
   *
   * Gated on `hasNote`: a row with no text is not a note, and a row that is BOTH
   * empty and locked would otherwise be a dead end — the empty-note rule denies
   * it a title or an unlock, while the lock denies it an editor to type into.
   * Such rows cannot be created any more, but they exist in databases that
   * predate that rule, so an empty one is simply editable.
   */
  /**
   * The lock the user has ASKED for but the row has not caught up to yet, or null
   * when there is nothing outstanding.
   *
   * The panel used to render straight off the synced field, which meant a click
   * moved nothing until the command had been through zod, the overlay store's
   * write transaction, the query invalidation and a re-render — all of it across
   * a web worker. That whole round trip was dead air before the fold so much as
   * began, and it does not shrink when the animation is shortened, so it grew
   * more obvious with every speed-up.
   *
   * The intent paints immediately and is dropped the moment the synced value
   * agrees with it — or the moment the command fails, which puts the note back
   * where the server thinks it is rather than leaving a lie on screen.
   */
  const [lockIntent, setLockIntent] = useState<boolean | null>(null);
  const syncedLocked = entry?.locked ?? false;
  useEffect(() => {
    if (lockIntent !== null && syncedLocked === lockIntent) setLockIntent(null);
  }, [lockIntent, syncedLocked]);

  /**
   * The lock reads the ROW, not `draft`.
   *
   * `hasNote` is derived from the draft, which is seeded from the entry at mount
   * and re-synced by an effect — so on the first render of a day it is false even
   * when the row is right there, fully read. Gating the lock on it made a locked
   * note mount as `false && true` — unlocked, toolbar out — and correct itself
   * once the draft caught up. Measured on the Agenda: the panel mounts at +76ms
   * with `hasNote=false`, and the draft lands at +125ms. ~50ms of editing chrome
   * on a note that cannot be edited.
   *
   * The row has no such lag, and it is the field's own source anyway.
   */
  const entryHasNote = existingId !== undefined && !isJournalContentEmpty(entry?.content ?? '');
  const settledLocked = entryHasNote && syncedLocked;
  /**
   * The day's remembered state, which is what this panel opens on while the read
   * is unsettled. Without it, switching to a locked note drew the editor and its
   * toolbar for ~36ms and then folded them away — measured on the Agenda, where
   * the incoming panel mounts at +24ms and the row lands at +60ms.
   *
   * Read once per mounted day: the point is the FIRST frame, and re-reading a
   * hint after the truth is available would only fight it.
   */
  const remembered = useMemo(() => readJournalLocked(note.key), [note.key]);
  /**
   * The hint covers ARRIVAL and nothing else: the gap between mounting a day and
   * its row turning up. `isSettled` is not that signal — it belongs to the MONTH
   * subscription, and a just-written day can still be missing from it (measured:
   * settled at +172ms, the row itself at +250ms).
   *
   * It expires so it can never become the answer. Without that, a note deleted on
   * another device would leave `entry` null here for good, and a remembered
   * `true` would keep drawing a locked note that no longer exists.
   */
  const [hintLive, setHintLive] = useState(true);
  useEffect(() => {
    setHintLive(true);
    const t = setTimeout(() => setHintLive(false), LOCK_HINT_MS);
    return () => clearTimeout(t);
  }, [note.key]);

  const useHint = entry === null && hintLive && remembered !== undefined;
  const preview = lockIntent ?? (useHint ? remembered : settledLocked);

  // Remember it for next time — an explicit intent the moment it is expressed,
  // and otherwise only what the ROW has actually shown. Never the hint itself,
  // which would let one guess teach itself to the next mount, and never the
  // absence of a row, which is routinely just "not here yet".
  useEffect(() => {
    if (lockIntent !== null) writeJournalLocked(note.key, lockIntent);
    else if (entry !== null) writeJournalLocked(note.key, settledLocked);
  }, [note.key, lockIntent, entry, settledLocked]);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);

  function commitTitle() {
    if (titleDraft === null) return; // nothing typed
    // typing the default back is the same as clearing it
    const typed = titleDraft.trim();
    const next = typed === UNTITLED_NOTE ? '' : typed;
    setTitleDraft(null);
    if (next === (entry?.title ?? '')) return;
    const known = knownRowId();
    if (known) {
      void note.setTitle(known, next);
      return;
    }
    if (next === '') return;
    // A day with no row yet (today before anything is written, or a day that only
    // has activity): a title needs a row to belong to, so mint it — with whatever
    // text is already drafted, usually none — and title it. Queued in order.
    const id = rowIdForWrite();
    void (async () => {
      await note.write(id, draft);
      await note.setTitle(id, next);
    })();
  }

  /**
   * Has the lock been WORKED yet, this mounting of this day?
   *
   * Gates the swing animation. The keyframes are keyed off `data-state`, and CSS
   * cannot tell "this attribute just changed" from "this attribute was rendered
   * with that value" — so without a gate the shackle would swing itself open
   * every time a locked day is opened, as if someone had just unlocked it. Set on
   * the click, so the animation belongs to the act of locking rather than to
   * arriving at a note that happens to be locked. Resets per day: the panel is
   * mounted with `key={date}`.
   */
  const [lockWorked, setLockWorked] = useState(false);
  /**
   * Has the note been TYPED in, this mounting of this day? Gates the tag row's
   * unfold the same way `lockWorked` gates the padlock: a day that arrives with a
   * note draws its tag row already open, while the first words written on an
   * empty day unfold it downward under the date.
   */
  const [typed, setTyped] = useState(false);
  /** Mid-transition: the lock is deaf until the fold it started has finished. */
  const [lockBusy, setLockBusy] = useState(false);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (lockTimer.current) clearTimeout(lockTimer.current); }, []);

  /**
   * Toggling is IGNORED while the fold it starts is still running. A double click
   * would otherwise lock and immediately unlock — two commands and two half-played
   * animations for what reads as one gesture — and, worse, the second command
   * races the first to the server on a field that has no ordering of its own.
   *
   * Deliberately not `disabled`: the button greying out for a fifth of a second
   * mid-animation looks like a fault. It simply stops answering.
   */
  function toggleLock() {
    if (!existingId || lockBusy) return;
    const next = !preview;
    // A locked note refuses to write, so anything still sitting in the debounce
    // has to go NOW or it goes nowhere. Runs before the lock is set, while writes
    // are still allowed.
    if (next) flushPending.current();
    setLockWorked(true);
    setLockBusy(true);
    setLockIntent(next); // paints THIS frame; the command catches up behind it
    if (lockTimer.current) clearTimeout(lockTimer.current);
    lockTimer.current = setTimeout(() => {
      lockTimer.current = null;
      setLockBusy(false);
    }, LOCK_ANIM_MS);
    // The write is queued, not awaited — the sync indicator is what reports it as
    // outstanding. A rejection puts the note back rather than stranding the
    // optimistic state; the queue survives a reload either way.
    void note.setLocked(existingId, next).catch(() => setLockIntent(null));
  }

  // Dismiss the overflow menu on an outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as HTMLElement)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // Adopt synced content when it arrives, unless the user has already edited.
  useEffect(() => {
    if (!dirty.current) setDraft(entry?.content ?? '');
  }, [entry?.content]);

  /**
   * An empty note is not a note. Writing blank content used to store a row that
   * showed up as a note everywhere (the day marker, the month list, the export),
   * so:
   *   - blank + no row  → nothing happens; the day stays untouched.
   *   - blank + a row   → the row is soft-deleted, taking its title and lock with
   *                       it. Typing again re-creates it (the §7.7 partial unique
   *                       permits re-creating a soft-deleted day).
   */
  /**
   * A LOCKED note never writes, and the ref is what makes that true at the only
   * moment it matters.
   *
   * Locking unmounts the editor, and tearing a ProseMirror view down fires a
   * BLUR — whose handler is this save path. The content it reports as it goes is
   * empty, which lands on the branch below and soft-deletes the row: lock a note,
   * and it was gone. (Found by the e2e, which locked, unlocked, and then found
   * the editor blank.) The teardown happens during React's commit, so a ref
   * assigned in render is already true by then where a state value or an effect
   * would not be.
   */
  const lockedRef = useRef(preview);
  lockedRef.current = preview;

  const write = (content: string) => {
    if (lockedRef.current) return;
    if (isJournalContentEmpty(content)) {
      const rowId = knownRowId();
      if (!rowId) return;
      // A day with activity, or a title of its own, is still a note: keep its row
      // (text cleared) instead of deleting it. Nothing to write if it is already blank.
      if (note.active || storedTitle !== '') {
        if (!isJournalContentEmpty(entry?.content ?? '') || entry === null) void note.write(rowId, '');
      } else {
        void note.remove(rowId);
        mintedId.current = null; // typing again makes a new note, not a write into this deleted one
      }
      return;
    }
    void note.write(rowIdForWrite(), content);
  };

  // Flush a pending debounced save if the panel unmounts (day switch) before the
  // debounce fires and without an onBlur — otherwise the last edit is dropped.
  // Guarded on `timer` so a clean unmount (already saved on blur) doesn't re-write.
  const flushPending = useRef<() => void>(() => undefined);
  flushPending.current = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      void write(draft);
    }
  };
  useEffect(() => () => flushPending.current(), []);
  // …and when the tab is put away or closed: it may never run again, and what was
  // typed in the last moment is only here.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushPending.current();
    };
    const onLeave = () => flushPending.current();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
    };
  }, []);

  function scheduleSave(next: string) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void write(next), SAVE_DEBOUNCE_MS);
  }
  function flush(next: string) {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    void write(next);
  }
  function change(next: string) {
    dirty.current = true;
    setTyped(true);
    setDraft(next);
    scheduleSave(next);
  }

  function exportNote() {
    const { name, text } = note.file(draft);
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function copyText() {
    void navigator.clipboard?.writeText([storedTitle, draft.trim()].filter(Boolean).join('\n\n')).then(
      () => sheet?.onToast('Copied'),
      () => sheet?.onToast("Couldn't copy the note"),
    );
  }

  /** Write a deleted note again, as it was: text, title, tags and lock. */
  function putBack(was: { content: string; title: string; tags: readonly string[]; locked: boolean }) {
    const id = newId();
    void (async () => {
      await note.write(id, was.content);
      if (was.title !== '') await note.setTitle(id, was.title);
      if (was.tags.length > 0) await note.setTags(id, was.tags);
      if (was.locked) await note.setLocked(id, true);
    })();
  }

  function remove() {
    const rowId = knownRowId();
    if (!rowId) return;
    const was = { content: draft, title: storedTitle, tags: entry?.tags ?? [], locked: syncedLocked };
    // its tasks are asked about first, so that the way back is offered after the answer
    tasks.ask(taskIdsIn(draft), (deleted) =>
      sheet?.onToast(deleted.length === 0 ? 'Note deleted' : tr(deleted.length === 1 ? 'Note and task deleted' : `Note and ${deleted.length} tasks deleted`), () => {
        tasks.restore(deleted);
        putBack(was);
      }),
    );
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    void note.remove(rowId);
    mintedId.current = null;
    dirty.current = false;
    setDraft('');
  }

  /** A task named in the note opens its details, over the page. False: it is gone. */
  const detail = useOptionalTaskDetail();
  const openTask = useCallback(
    (taskId: string): boolean => {
      if (sheet && !sheet.hasTask(taskId)) {
        sheet.onToast(tr('That task is not here any more'));
        return false;
      }
      detail?.open(taskId);
      return true;
    },
    [sheet, detail],
  );
  const { scale, start } = note.of;
  const makeTask = useMemo(() => sheet && ((text: string, unlink: (taskId: string) => void) => sheet.onMakeTask(text, { scale, start }, unlink)), [sheet, scale, start]);
  const renderLocked = useCallback((markdown: string) => <MarkdownView markdown={markdown} onOpenTask={openTask} />, [openTask]);

  /* Lock/edit, export and delete all live in this corner menu so the note itself is
     the only thing competing for the panel. */
  const menu = (
    <div className="px-menu" ref={menuRef}>
      <button
        className="px-btn px-menu-btn"
        data-testid="journal-menu"
        aria-label="note options"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((o) => !o)}
      >
        <Ic name="dots" />
      </button>
      {menuOpen && (
        <div className="px-menu-pop" role="menu" data-testid="journal-menu-pop">
          <button
            className="px-menu-item"
            role="menuitem"
            data-testid="journal-preview-toggle"
            aria-pressed={preview}
            disabled={!hasNote}
            onClick={() => {
              toggleLock();
              setMenuOpen(false);
            }}
          >
            <Ic name={preview ? 'pen' : 'lock'} />
            {preview ? 'Edit' : 'Lock edit'}
          </button>
          {sheet && (
            <button
              className="px-menu-item"
              role="menuitem"
              data-testid="journal-copy"
              disabled={isJournalContentEmpty(draft)}
              onClick={() => {
                copyText();
                setMenuOpen(false);
              }}
            >
              <Ic name="layers" />
              Copy the text
            </button>
          )}
          <button
            className="px-menu-item"
            role="menuitem"
            data-testid="journal-export"
            // Exporting mid-load wrote the file from an empty `draft` — a
            // silently blank .md for a note that has text. A day-log-only day
            // exports fine; it is the LOADING window that must be refused.
            disabled={isLoading}
            title={isLoading ? 'Still loading this day' : undefined}
            onClick={() => {
              exportNote();
              setMenuOpen(false);
            }}
          >
            <Ic name="down" />
            Export .md
          </button>
          {existingId && (
            <>
              <div className="px-menu-sep" />
              <button
                className="px-menu-item px-menu-item--danger"
                role="menuitem"
                data-testid="journal-delete"
                onClick={() => {
                  remove();
                  setMenuOpen(false);
                }}
              >
                <Ic name="trash" />
                Delete
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
  const step = (n: 1 | -1, name: string) => (
    <button type="button" className="px-jn-ib" data-testid={n < 0 ? 'journal-prev' : 'journal-next'} aria-label={name} title={name} onClick={() => line?.onStep(n)}>
      <Ic name={n < 0 ? 'chevl' : 'chevr'} />
    </button>
  );

  return (
    /* `--ready` marks the day as READ, not merely mounted — the Agenda fades the
       panel in on it. Keyed off loading rather than mount so the fade belongs to
       the note arriving; fading a panel in while it is still blurred would
       animate the wrong moment, and the day's real content would then pop in
       afterwards with no transition at all. */
    /* No margin of its own: the gap above the note belongs to `.px-note-swap`
       (theme.css). A margin here COLLAPSES out of an in-flow layer but not out of
       the absolutely-positioned outgoing one, so the two cross-fade layers landed
       16px apart — the note visibly jumped as you moved between days. */
    <div
      className={`px-journal${isLoading ? ' px-journal--loading' : ' px-journal--ready'}${arrives && !isLoading ? ' px-journal--arrived' : ''}`}
      data-testid={`journal-${note.key}`}
      // not a field to type into until the day is known: a keystroke now would be
      // overwritten by the note arriving
      inert={isLoading || undefined}
      aria-busy={isLoading || undefined}
    >
      {/* The title is editable; the DATE moves below it, so renaming a note
          never costs you the day it belongs to. The action sits ON the title's
          line (not the block's top edge) — the date underneath is a caption, and
          top-aligning against it left the button floating above the title. */}
      <div className="px-jn-head">
        {sheet && line && (
          <div className="px-jn-dateline">
            <span className="px-jn-date" data-testid="journal-date">{line.text}</span>
            {step(-1, line.before)}
            {step(1, line.after)}
            {line.now && (
              <button type="button" className="px-jn-btn" data-testid="journal-to-today" onClick={line.now.go}>{line.now.label}</button>
            )}
            <span className="px-jn-gap" />
            <div className="px-jn-scale" role="group" aria-label="Note of the">
              {SCALES.map(([s, name]) => (
                <button key={s} type="button" data-testid={`journal-scale-${s}`} aria-pressed={s === line.scale} onClick={() => sheet.onScale(s)}>{name}</button>
              ))}
            </div>
            {menu}
          </div>
        )}
        <div className="px-jn-titlerow">
          {/* Blank until we KNOW what to put here (see `ghostTitle`): an untitled
              note — or a day with nothing written yet — reads "Untitled",
              but only once the row has been read. An unsettled read carries an
              empty title too, and painting the default from that would flash it
              for a frame before the real title lands. */}
          <input
            className="px-jn-title"
            data-testid="journal-title"
            aria-label="note title"
            // "Untitled" is GHOST TEXT, never the field's value: it
            // vanishes at the first keystroke and only what the user types is
            // recorded. Emptying the field brings it back.
            value={titleDraft ?? storedTitle}
            placeholder={line && note.current && ghostTitle !== '' ? line.ask : ghostTitle}
            disabled={!titleable || preview}
            title={titleable ? storedTitle || undefined : 'Write something first — an empty day is not saved'}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') setTitleDraft(null);
            }}
          />
          {/* `lock`: one button, nothing else. The icon shows the note's STATE —
              the shackle stands open while the note can be edited and drops shut
              once it is locked. Body and shackle are drawn as separate parts so
              the shackle can actually swing on its hinge; the body never moves,
              which is what keeps the icon centred in the button while it animates.

              It is INVISIBLE until there is something to lock, but keeps its slot
              (opacity, not display), so becoming lockable never nudges the title
              sideways — the button fades in exactly where it already was. */}
          {actions === 'lock' ? (
            <button
              className="px-btn px-btn--icon px-jn-lock"
              data-testid="journal-preview-toggle"
              data-state={preview ? 'locked' : 'unlocked'}
              data-ready={hasNote ? 'true' : 'false'}
              data-animate={lockWorked ? 'true' : undefined}
              aria-pressed={preview}
              disabled={!hasNote}
              // Hidden from assistive tech too while it does nothing — a control
              // announced but inoperable is worse than one that is not there.
              aria-hidden={hasNote ? undefined : true}
              aria-label={preview ? 'Edit this note' : 'Lock this note from editing'}
              title={hasNote ? (preview ? 'Edit' : 'Lock edit') : 'Nothing to lock — this day has no note'}
              onClick={toggleLock}
            >
              <span className="px-jn-lock-ic" aria-hidden="true">
                <Ic name="lockbody" className="px-ic px-jn-lk" />
                <Ic name="lockshackle" className="px-ic px-jn-lk px-jn-shackle" />
              </span>
            </button>
          ) : (
            !sheet && menu
          )}
        </div>
        {!sheet && <span className="px-jn-date" data-testid="journal-date">{caption}</span>}
        {/* Tags belong to a note that exists (an empty day has no row to tag), and
            go read-only with the lock like everything else about the note.
            The row appears as you START writing, i.e. above the line you are
            typing on — so it UNFOLDS (0fr → 1fr) and pushes the note down, rather
            than popping in. It stays mounted while folded so it can animate both
            ways, and is `inert` then so its field is not a hidden tab stop. */}
        <div
          className={`px-jn-tags-clip${hasNote ? ' px-jn-tags-clip--open' : ''}${typed ? ' px-jn-tags-clip--anim' : ''}`}
          data-testid="journal-tags-clip"
          inert={!hasNote || undefined}
        >
          <div>
            <NoteTags
              tags={entry?.tags ?? []}
              readOnly={preview}
              suggestions={sheet?.suggestions}
              picker={sheet !== undefined}
              onTag={sheet?.onTag}
              onChange={(next) => (existingId ? note.setTags(existingId, next) : undefined)}
            />
          </div>
        </div>
      </div>

      {sheet && preview && (
        <button type="button" className="px-jn-unlock" data-testid="journal-unlock" onClick={toggleLock}>
          <Ic name="lock" />
          Locked. Edit again
        </button>
      )}

      {/* One body in both states, rather than swapping the editor out for the
          read-only render: locking now FOLDS the editing chrome away — the
          toolbar rides up under the title block and the field's bottom edge draws
          up to the last line of text — and none of that can be animated by an
          element that unmounts. The sanitized renderer is handed down rather than
          imported there, so D2 stays this file's business. */}
      <RichJournalEditor
        value={draft}
        onChange={change}
        onBlur={flush}
        locked={preview}
        animate={lockWorked}
        typeAnywhere={typeAnywhere}
        renderLocked={renderLocked}
        onMakeTask={makeTask}
        onOpenTask={openTask}
        hasTask={sheet?.hasTask}
        onTaskText={tasks.onText}
        onTaskSettle={tasks.settle}
      />
      {tasks.dialog}

      {/* OUTSIDE the editor and the preview, in both modes — never part of the
          document the user types into. */}
      {!isLoading && children}
    </div>
  );
}
