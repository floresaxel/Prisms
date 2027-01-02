/**
 * Task details — click a task row to open a card that edits everything the task
 * carries; click a row's TITLE to rename it in place without opening anything.
 *
 * Every field rides an existing verb, so there is no new column and no migration:
 *   title → node.rename · details → node.set_description · start / expected
 *   completion → node.set_dates · hours budget → node.set_estimate (stored in
 *   minutes) · location → node.set_attributes (`attributes.location`; the verb
 *   REPLACES the bag, so the other keys are spread back in) · project →
 *   node.move for a task, activity.promote for an Inbox capture · steps → step.*
 *   · dependencies → edge.* (finish-to-start).
 *
 * The card reads as an open page, top to bottom: a quiet header (kind, where the
 * task lives, colour, pin, close), the title, and a writing area for its details that
 * takes about the top half. Under that, one line of borderless tokens carries the
 * project, dates, duration and location, then folded rows hold the steps and
 * dependencies. Opening one of those — or the time log, under the duration —
 * takes its room from the writing area, which has it back once they are all
 * closed: the card keeps its size. The text scrolls on its own when it is longer
 * than its room, and so does everything under it; neither has a scroll bar, the
 * end with more behind it fades out (Fading.tsx).
 *
 * A field shows only when the task has a value for it or once it is added from
 * the faint "+" tokens on that line (td-add-<start|due|hours|location|steps|deps>),
 * which focus the new field; a new start / expected-by date starts as today, and
 * a new steps / dependencies section opens. Start date, expected by, location,
 * steps and dependencies carry a remove button (td-<start|due|location>-remove,
 * td-<steps|deps>-remove) that clears the value and takes the field off the card;
 * steps and dependencies ask first when they hold items.
 *
 * Steps and dependencies start closed, each with a one-line summary; a click on
 * the row (td-steps-toggle / td-deps-toggle) opens it. A step left half-typed on
 * an earlier visit opens Steps by itself, so the text is not hidden.
 *
 * Fields save when they lose focus (Enter too, for one-line fields), and closing
 * the card blurs the focused field first so an edit in progress is kept. Escape
 * in a field with unsaved text puts the stored value back; Escape anywhere else
 * closes the card.
 *
 * One dialog serves every screen: `TaskDetailProvider` (mounted by the app
 * shell) owns it, and a row opts in with `useTaskDetail().rowProps(taskId)`.
 *
 * Testids: td-dialog, td-title, td-color (its palette: td-color-<auto|palette id>), td-project, td-start, td-due, td-hours,
 * td-logged (once time is logged, a button that opens the time log — TimeLog.tsx), td-location, td-details (the live markdown editor, or its plain stand-in), td-tool-<heading|bold|italic|list|checklist|quote> (while it is being written in), td-step-add, td-step-<id>, td-dep-add-before,
 * td-dep-add-after, td-dep-<edgeId>, td-delete, td-done, td-complete, td-clock-in, td-clock-out,
 * td-running; rows' titles are
 * title-<taskId> (button) / title-input-<taskId> (inline rename).
 */
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';

import {
  ancestorsOf,
  asEpochMillis,
  findEdgeBetween,
  incomingEdges,
  initialSortOrder,
  MAX_DESCRIPTION_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_OPEN_TIMERS,
  MAX_TITLE_LENGTH,
  outgoingEdges,
  sortOrderBetween,
  taskRef,
  taskStatus,
  wouldCreateCycle,
  type Edge,
  type FactContext,
  type Node,
  type TaskStep,
} from '@prisms/core';
import {
  Ic,
  Modal,
  useCommands,
  useFactContext,
  usePromoteTargets,
  useRunningTimers,
  useTaskProgress,
  useTaskSteps,
  type CommandContext,
  type IconName,
  type PrismsCommands,
  type PromoteTarget,
} from '@prisms/ui';

import { withAgendaColor } from '../agenda-color';
import { useSnapPref } from '../agenda-snap';
import { keepDraft, peekDraft, usePersistedText } from '../drafts';
import { formatElapsed, loggedAmount, rejectionMessage } from '../format';
import { isUniversallyPinned, withUniversalPin } from '../myday-lists';
import { useProjectPickGroups } from '../project-pick-groups';
import { markCompleted, markReopened } from '../row-exit';
import { NO_VISION_HEX, TaskColorCircle } from './AgendaTaskColor';
import { fitHeight, usePinnedTop } from './detailCard';
import { DetailsMark } from './DetailsMark';
import { Fading } from './Fading';
import { FoldSection } from './FoldSection';
import { ProjectDot, projectVisionHex } from './ProjectDot';
import { ProjectPicker } from './ProjectPicker';
import { RunMark } from './RunMark';
import { SlideOpen } from './SlideOpen';
import { ON_BREAK_TITLE } from '../break';
import { TimeLogSection } from './TimeLog';
import { useTimers } from './Timers';
import { useMinuteTick } from './useMinuteTick';
import { useSecondClock } from './useSecondClock';

import { loadMarkdownField, peekMarkdownField, type MarkdownFieldComponent } from './markdown-field-loader';
import { newProjectFor } from './useNewProject';
import { tr } from '../terms';
import { Select } from './Select';

// --- the shared controller ------------------------------------------------------

export interface TaskDetailApi {
  /** Open the details card on a task (or Inbox capture). `onClosed` runs once it closes: a field that lent it the keyboard takes it back. */
  open: (taskId: string, onClosed?: () => void) => void;
  /** Restore an edited time entry back to its original recorded timestamps. */
  restoreEntry?: (entryId: string) => Promise<void>;
  /**
   * Spread onto a list row: a click on the row — anywhere but its own controls
   * (check box, buttons, selects, the click-to-rename title) — opens the card,
   * and so does Enter/Space while the row itself has focus. A release that ends
   * a drag or a long press (selecting the row's text, say), or that leaves text
   * selected in the row, does not.
   */
  rowProps: (taskId: string) => {
    onMouseDown: (e: MouseEvent<HTMLElement>) => void;
    onClick: (e: MouseEvent<HTMLElement>) => void;
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
    tabIndex: number;
    'aria-haspopup': 'dialog';
    'data-opens-detail': string;
  };
}

const TaskDetailContext = createContext<TaskDetailApi | null>(null);

export function useTaskDetail(): TaskDetailApi {
  const api = useContext(TaskDetailContext);
  if (!api) throw new Error('useTaskDetail must be used inside <TaskDetailProvider>');
  return api;
}

/** The card's controller, or null outside a `TaskDetailProvider` (a bare render in a test). */
export function useOptionalTaskDetail(): TaskDetailApi | null {
  return useContext(TaskDetailContext);
}

/**
 * A task's name that opens its details card when clicked — for places that only
 * MENTION a task (a review item, the journal's day log). Outside a provider it is
 * plain text.
 */
export function TaskOpenLink({ taskId, className, testId, children }: { taskId: string; className?: string; testId?: string; children: ReactNode }) {
  const detail = useOptionalTaskDetail();
  if (!detail) return <span className={className}>{children}</span>;
  return (
    <button
      type="button"
      className={`px-task-open${className ? ` ${className}` : ''}`}
      data-testid={testId}
      aria-haspopup="dialog"
      title={tr('Open task details')}
      onClick={(e) => {
        e.stopPropagation();
        detail.open(taskId);
      }}
    >
      {children}
    </button>
  );
}

/** Elements inside a row that keep their own click (they never open the card). */
const ROW_CONTROLS = 'button, a, input, select, textarea, label, [role="button"]';

function fromRowControl(target: EventTarget, row: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest(ROW_CONTROLS);
  return control !== null && control !== row && row.contains(control);
}

/** How far (px) the pointer may travel between press and release and still count as a click. */
const CLICK_SLOP = 4;
/** How long (ms) a press may be held and still count as a click — longer is a hold (to select text, say). */
const HOLD_MS = 500;

/** Where and when a press landed. */
interface Press {
  x: number;
  y: number;
  at: number;
}

const pressAt = (e: MouseEvent<HTMLElement>): Press => ({ x: e.clientX, y: e.clientY, at: performance.now() });

/** True when the release that fired `e` ended a drag or a long hold, not a click. */
function dragOrHold(p: Press | null, e: MouseEvent<HTMLElement>): boolean {
  if (p === null) return false; // no press seen (a keyboard-made click): a click
  return Math.hypot(e.clientX - p.x, e.clientY - p.y) > CLICK_SLOP || performance.now() - p.at >= HOLD_MS;
}

/** True when the page has text selected inside `row` — the click ended a selection. */
function selectsTextIn(row: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return false;
  for (let i = 0; i < sel.rangeCount; i++) {
    const range = sel.getRangeAt(i);
    if (range.intersectsNode(row) && range.toString().trim() !== '') return true;
  }
  return false;
}

export function TaskDetailProvider({ ctx, children }: { ctx: CommandContext; children: ReactNode }) {
  const commands = useCommands(ctx);
  const [taskId, setTaskId] = useState<string | null>(null);
  const afterClose = useRef<(() => void) | null>(null);
  const open = useCallback((id: string, onClosed?: () => void) => {
    // (moving on to another task from inside the card keeps what the first opening asked for)
    if (onClosed) afterClose.current = onClosed;
    setTaskId(id);
  }, []);
  const restoreEntry = useCallback((entryId: string) => commands.restoreEntry(entryId), [commands]);
  /**
   * Where the last press on a row landed, and whether it was on one of the
   * row's controls. A press that starts on the title and is released elsewhere
   * on the row (a drag over its text) still fires `click` — on the row — so the
   * row checks the press before it opens anything.
   */
  const press = useRef<(Press & { onControl: boolean }) | null>(null);
  const close = useCallback(() => {
    // Keep an edit in progress: blurring runs the focused field's save before
    // the card (and the field) unmount — removing an element fires no blur.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('[data-testid="td-dialog"]')) active.blur();
    setTaskId(null);
    const after = afterClose.current;
    afterClose.current = null;
    after?.();
  }, []);

  const api = useMemo<TaskDetailApi>(
    () => ({
      open,
      restoreEntry,
      rowProps: (id: string) => ({
        onMouseDown: (e: MouseEvent<HTMLElement>) => {
          press.current = { ...pressAt(e), onControl: fromRowControl(e.target, e.currentTarget) };
        },
        onClick: (e: MouseEvent<HTMLElement>) => {
          const p = press.current;
          press.current = null;
          if (fromRowControl(e.target, e.currentTarget)) return;
          // not a click: it started on a control (the title), moved, or was held
          if (p && (p.onControl || dragOrHold(p, e))) return;
          if (selectsTextIn(e.currentTarget)) return;
          open(id);
        },
        onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open(id);
          }
        },
        tabIndex: 0,
        'aria-haspopup': 'dialog',
        'data-opens-detail': '',
      }),
    }),
    [open, restoreEntry],
  );

  return (
    <TaskDetailContext.Provider value={api}>
      {children}
      <TaskDetailDialog taskId={taskId} ctx={ctx} onOpenTask={open} onClose={close} />
    </TaskDetailContext.Provider>
  );
}

// --- click-to-rename title --------------------------------------------------------

/**
 * The character offset under a click inside `el`'s single text node — where the
 * caret should land when the text turns into an input — or null when the browser
 * can't say (then the caret goes to the end).
 */
function textOffsetAt(el: HTMLElement, x: number, y: number): number | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: unknown; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let hit: { node: unknown; offset: number } | null = null;
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) hit = { node: pos.offsetNode, offset: pos.offset };
  else {
    const range = doc.caretRangeFromPoint?.(x, y);
    if (range) hit = { node: range.startContainer, offset: range.startOffset };
  }
  // (`Node` here is the task-tree type, so the DOM check goes by `Text`)
  return hit !== null && hit.node instanceof Text && el.contains(hit.node) ? hit.offset : null;
}

/**
 * A row's title. The text reads as text — a text cursor, and it can be selected
 * by dragging (a drag or a long press neither renames nor opens the card). A
 * plain click turns it into an editor right there, wrapped over the same rows
 * as the title, with the caret where the click landed (nothing selected): Enter
 * or clicking away saves, Escape leaves the title as it was. The row's other
 * clicks still open the details card.
 */
export function EditableTitle({ node, commands }: { node: Node; commands: PrismsCommands }) {
  return (
    <EditableText
      value={node.title}
      onSave={(t) => void commands.rename(node.id, t)}
      label={tr('Task title')}
      testId={`title-${node.id}`}
      inputTestId={`title-input-${node.id}`}
      after={<DetailsMark node={node} />}
    />
  );
}

/**
 * The click-to-edit text behind a row's title and a step's title: reads as
 * text (selectable by dragging), a plain click opens a wrapping editor with the
 * caret at the click. Enter or blurring saves a changed, non-empty text through
 * `onSave`; Escape puts it back. `after` shows next to the text, not the editor.
 */
export function EditableText({
  value,
  onSave,
  label,
  testId,
  inputTestId,
  className = '',
  after = null,
}: {
  value: string;
  onSave: (text: string) => void;
  label: string;
  testId: string;
  inputTestId: string;
  className?: string;
  after?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  /** Where the click that started the edit landed in the title text. */
  const caretAt = useRef<number | null>(null);
  /** The press on the title text, to tell a click from a drag or a hold. */
  const press = useRef<Press | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  // the editor is as tall as its text wraps to — now, as it is typed in…
  useLayoutEffect(() => {
    if (editing && box.current) fitHeight(box.current);
  }, [editing, draft]);
  // …and when its width changes (the window is resized while editing)
  useEffect(() => {
    const el = box.current;
    if (!editing || !el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitHeight(el);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [editing]);

  function startEditing(at: number | null) {
    caretAt.current = at;
    setDraft(value);
    setEditing(true);
  }

  function commit() {
    setEditing(false);
    const t = draft.trim();
    if (t !== '' && t !== value) onSave(t);
  }

  if (editing) {
    return (
      <textarea
        ref={box}
        className={`px-title-input ${className}`.trim()}
        data-testid={inputTestId}
        aria-label={label}
        rows={1}
        value={draft}
        maxLength={MAX_TITLE_LENGTH}
        autoFocus
        onFocus={(e) => {
          // a bare caret, never a selection: at the click, else at the end
          const at = Math.min(caretAt.current ?? e.currentTarget.value.length, e.currentTarget.value.length);
          caretAt.current = null;
          e.currentTarget.setSelectionRange(at, at);
        }}
        // a title is one line of text that wraps: a pasted line break becomes a space
        onChange={(e) => setDraft(e.target.value.replace(/\s*[\r\n]+\s*/g, ' '))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            // a rename in progress is cancelled, not any dialog around it
            e.stopPropagation();
            setDraft(value);
            setEditing(false);
          }
        }}
      />
    );
  }
  // A span, not a <button>: a button's text can't be selected by dragging.
  // role="button" also keeps the row from treating a press here as its own.
  // The notebook mark follows the title, in every list that shows a task's title.
  // Title and mark sit in one no-wrap group: a long title wraps its own text inside
  // the space left, and the mark stays beside it — never dropped underneath.
  return (
    <span className="px-title-wrap">
      <span
        role="button"
        tabIndex={0}
        className={`px-title-btn ${className}`.trim()}
        data-testid={testId}
        onMouseDown={(e) => {
          press.current = pressAt(e);
        }}
        onClick={(e) => {
          const p = press.current;
          press.current = null;
          // selecting the text (a drag, a hold, or a selection it leaves) is not a rename
          if (dragOrHold(p, e) || selectsTextIn(e.currentTarget)) return;
          startEditing(textOffsetAt(e.currentTarget, e.clientX, e.clientY));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            startEditing(null);
          }
        }}
      >
        {value}
      </span>
      {after}
    </span>
  );
}

// --- the card -------------------------------------------------------------------------

/** The card's view of a task: the live node, or null once it is gone (deleted elsewhere). */
function TaskDetailDialog({ taskId, ctx, onOpenTask, onClose }: { taskId: string | null; ctx: CommandContext; onOpenTask: (id: string) => void; onClose: () => void }) {
  const facts = useFactContext();
  const node = taskId === null ? undefined : facts.tree.byId.get(taskId);
  const open = taskId !== null && node !== undefined;

  // The task vanished while open (deleted here or on another device): close.
  useEffect(() => {
    if (taskId !== null && node === undefined) onClose();
  }, [taskId, node, onClose]);

  return (
    <Modal open={open} size="card" label={node ? `${tr('Task details: ')}${node.title}` : tr('Task details')} onClose={onClose} className="px-td px-td--page">
      {/* keyed by task: every field's draft starts over when the card switches task */}
      {node && <TaskDetailBody key={node.id} node={node} facts={facts} ctx={ctx} onOpenTask={onOpenTask} onClose={onClose} />}
    </Modal>
  );
}

/**
 * A field's local draft. It follows the stored value while the field is not
 * being edited, so a change from another device (or this card's own save)
 * shows up, but never overwrites what the user is typing.
 *
 * With a `key`, text that differs from the stored value is also kept in
 * `drafts.ts`: close the card (or switch page) mid-sentence and it is back,
 * unsaved, the next time the field shows. Saving or reverting drops it. Such a
 * restored draft counts as "being edited", so it is not overwritten by the
 * stored value on the way in.
 */
function useDraft(stored: string, key?: string) {
  const [restored] = useState(() => {
    const kept = key === undefined ? undefined : peekDraft(key);
    return kept !== undefined && kept !== stored ? kept : undefined;
  });
  const [draft, setDraftState] = useState(restored ?? stored);
  const editing = useRef(restored !== undefined);
  const setDraft = useCallback(
    (text: string) => {
      setDraftState(text);
      if (key !== undefined) keepDraft(key, text, stored);
    },
    [key, stored],
  );
  useEffect(() => {
    if (!editing.current) setDraftState(stored);
    // the stored value caught up with the kept text (a save landed), or moved away
    // under it: whatever is kept no longer differs in a way worth restoring
    if (key !== undefined && !editing.current) keepDraft(key, stored, stored);
  }, [stored, key]);
  return {
    draft,
    setDraft,
    dirty: draft !== stored,
    onFocus: () => {
      editing.current = true;
    },
    /** Field left: stop protecting the draft; return it for the save. */
    release: () => {
      editing.current = false;
      return draft;
    },
    reset: () => setDraft(stored),
  };
}

/** Escape in a field with unsaved text: put the stored value back and keep the card open. */
function escapeReverts(e: KeyboardEvent<HTMLElement>, d: ReturnType<typeof useDraft>): void {
  if (e.key !== 'Escape' || !d.dirty) return;
  e.stopPropagation();
  d.reset();
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Minutes → the hours text the budget field shows (2 decimals at most, no trailing zeros). */
export function hoursText(minutes: number | null): string {
  if (minutes === null) return '';
  return String(Math.round((minutes / 60) * 100) / 100);
}

/**
 * The hours field's text → stored minutes. '' clears the budget (null); a
 * value that rounds to 0 minutes clears it too (an estimate must be positive).
 * `undefined` = not a number — the field reverts.
 */
export function parseHours(text: string): number | null | undefined {
  const raw = text.trim().replace(',', '.');
  if (raw === '') return null;
  const h = Number(raw);
  if (!Number.isFinite(h) || h < 0) return undefined;
  const minutes = Math.round(h * 60);
  return minutes === 0 ? null : minutes;
}

/**
 * The duration after one arrow press: up goes to the next multiple of `step` above
 * `current` (so 0 / empty → `step`), down to the next one below it. Going down to
 * 0 clears the duration (null) — an estimate must be positive. `null` in, `null`
 * out on down: nothing to lower.
 */
export function stepMinutes(current: number | null, dir: 1 | -1, step: number): number | null {
  const base = current ?? 0;
  if (dir === 1) return (Math.floor(base / step) + 1) * step;
  const next = (Math.ceil(base / step) - 1) * step;
  return next > 0 ? next : null;
}

/** `attributes.location`, or '' when the task has none. */
export function locationOf(node: Node): string {
  const v = node.attributes['location'];
  return typeof v === 'string' ? v : '';
}

function TaskDetailBody({ node, facts, ctx, onOpenTask, onClose }: { node: Node; facts: FactContext; ctx: CommandContext; onOpenTask: (id: string) => void; onClose: () => void }) {
  const commands = useCommands(ctx);
  const targets = usePromoteTargets(node.parent_id);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** The time log, under the row of the Duration token whose "… logged" note opens it. */
  const [logOpen, setLogOpen] = useState(false);
  const pinned = usePinnedTop();
  /**
   * Something is about to slide open, and nothing is yet: note how tall the card
   * is. It keeps that height until everything is closed again (theme.css), so the
   * room comes out of the page the details are on, not out of the window.
   */
  function holdHeight() {
    const card = pinned.current;
    if (card && !card.querySelector('.px-td-slide')) card.style.setProperty('--px-td-hold', `${card.offsetHeight}px`);
  }
  function toggleLog() {
    holdHeight();
    setLogOpen((o) => !o);
  }
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (line.current) placeLog(line.current);
  });
  useEffect(() => {
    const el = line.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      placeLog(el); // its tokens may have wrapped differently
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  /** Run a write; a refusal shows in the card instead of vanishing. */
  const run = useCallback(async (write: () => Promise<void>) => {
    setError(null);
    try {
      await write();
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      setError(typeof code === 'string' && code !== 'E_PARSE' ? rejectionMessage(code) : e instanceof Error ? e.message : String(e));
    }
  }, []);

  const isTask = node.node_type === 'task';
  const isCapture = node.node_type === 'activity';
  const done = node.completed_at !== null;
  const trail = ancestorsOf(facts.tree, node.id).reverse();
  const project = trail.find((n) => n.node_type === 'project') ?? null;
  useMinuteTick(); // what depends on the time alone: the status, a running session's length in the log
  const status = isTask ? taskStatus(node, facts, asEpochMillis(Date.now())) : null;
  const kind = isCapture ? 'Unassigned' : node.habit_id !== null ? tr('Habit task') : tr('Task');

  // ── title ──
  const title = useDraft(node.title);
  function saveTitle() {
    const t = title.release().trim();
    if (t === '' || t === node.title) {
      title.reset();
      return;
    }
    void run(() => commands.rename(node.id, t));
  }
  // the title box is as tall as the title wraps to: as it is typed in, and when the
  // card's width changes (the window is resized)
  const titleBox = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (titleBox.current) fitHeight(titleBox.current);
  }, [title.draft]);
  useEffect(() => {
    const el = titleBox.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitHeight(el);
    });
    watch.observe(el);
    // …and once its typeface has arrived (it is fetched the first time a card opens)
    let live = true;
    void document.fonts?.ready.then(() => live && fitHeight(el));
    return () => {
      live = false;
      watch.disconnect();
    };
  }, []);

  async function remove() {
    await run(() => commands.softDelete(node.id));
    onClose();
  }

  // ── which optional fields show: those with a value, plus the ones added here ──
  const steps = useTaskSteps(node.id);
  const progress = useTaskProgress(node.id);
  const frozen = done; // I8 spirit: a done task's checklist is frozen
  const has: Record<Extra, boolean> = {
    start: node.start_date !== null,
    due: node.due_date !== null,
    // the budget row also reports time logged, so it shows once any is
    // (a session running on it counts: the time is being logged as it goes)
    hours: node.estimate_minutes !== null || (progress?.consumedMinutes ?? 0) >= 1 || facts.openEntryFor(node.id) !== undefined,
    // a field with half-typed text kept from an earlier visit shows, so the text is not hidden
    location: locationOf(node) !== '' || peekDraft(`task.${node.id}.location`) !== undefined,
    steps: isTask && (steps.length > 0 || peekDraft(`step-draft.${node.id}`) !== undefined),
    deps: isTask && (incomingEdges(facts.edgeIndex, node.id).length > 0 || outgoingEdges(facts.edgeIndex, node.id).length > 0),
  };
  // A field that showed once stays while the card is open, so clearing its VALUE does
  // not yank it away mid-edit; only its own remove button takes it off the card.
  // (The body is keyed by task: a new task starts over.)
  const [added, setAdded] = useState<ReadonlySet<Extra>>(() => new Set(EXTRAS.filter((k) => has[k])));
  // A removed field is off the card at once, without waiting for its cleared value to sync back.
  const [removed, setRemoved] = useState<ReadonlySet<Extra>>(() => new Set());
  const shows = (k: Extra) => !removed.has(k) && (has[k] || added.has(k));
  const offer = EXTRAS.filter((k) => !shows(k) && (isTask || !TASK_ONLY.has(k)) && !(k === 'steps' && frozen));
  // ── the folded sections: closed until clicked — but a step left half-typed shows ──
  const [openSections, setOpenSections] = useState<ReadonlySet<Fold>>(() => new Set<Fold>(peekDraft(`step-draft.${node.id}`) !== undefined ? ['steps'] : []));
  /** The section the user opened last: the only one that slides in. */
  const [fresh, setFresh] = useState<Fold | null>(null);
  function setSection(k: Fold, open: boolean) {
    holdHeight();
    setOpenSections((s) => {
      const next = new Set(s);
      if (open) next.add(k);
      else next.delete(k);
      return next;
    });
    setFresh(open ? k : null);
  }
  /** The field just added: focused once it is on screen. */
  const [focusNext, setFocusNext] = useState<string | null>(null);
  useEffect(() => {
    if (focusNext === null) return;
    document.getElementById(focusNext)?.focus();
    setFocusNext(null);
  }, [focusNext]);
  function add(k: Extra) {
    setRemoved((s) => {
      const next = new Set(s);
      next.delete(k);
      return next;
    });
    setAdded((s) => new Set(s).add(k));
    if (k === 'steps' || k === 'deps') setSection(k, true);
    setFocusNext(EXTRA_UI[k].focus);
    // A date added from its chip starts as today rather than blank.
    if (k === 'start' || k === 'due') {
      const today = facts.today(asEpochMillis(Date.now()));
      void run(() => commands.setDates(node.id, k === 'start' ? { startDate: today } : { dueDate: today }));
    }
  }
  /**
   * Take a field off the card: its value is cleared (so it is gone from the task,
   * not just hidden) and its chip comes back.
   */
  function removeField(k: Extra) {
    setRemoved((s) => new Set(s).add(k));
    setAdded((s) => {
      const next = new Set(s);
      next.delete(k);
      return next;
    });
    if (k === 'start' && node.start_date !== null) void run(() => commands.setDates(node.id, { startDate: null }));
    else if (k === 'due' && node.due_date !== null) void run(() => commands.setDates(node.id, { dueDate: null }));
    else if (k === 'location' && locationOf(node) !== '') {
      // node.set_attributes REPLACES the bag: carry every other key over.
      const next: Record<string, unknown> = { ...node.attributes };
      delete next['location'];
      void run(() => commands.setNodeAttributes(node.id, next));
    } else if (k === 'steps') {
      setSection(k, false);
      for (const s of steps) void run(() => commands.removeStep(s.id));
    } else if (k === 'deps') {
      setSection(k, false);
      for (const e of [...incomingEdges(facts.edgeIndex, node.id), ...outgoingEdges(facts.edgeIndex, node.id)]) {
        void run(() => commands.deleteEdge(e.id));
      }
    }
  }

  const universallyPinned = isUniversallyPinned(node);
  function toggleUniversalPin() {
    const fresh = facts.tree.byId.get(node.id) ?? node;
    void run(() => commands.setNodeAttributes(node.id, withUniversalPin(fresh, !universallyPinned)));
  }

  const isHabitTask = isTask && node.habit_id !== null;
  const ref = taskRef(node);
  return (
    <div ref={pinned} className={`px-td-body${done ? ' px-td-body--done' : ''}`} data-testid="td-dialog" data-task={node.id}>
      <div className="px-td-kicker">
        <span className="px-td-kind">{kind}</span>
        {(trail.length > 0 || isHabitTask) && <span className="px-td-slash" aria-hidden="true">/</span>}
        {trail.length > 0 ? (
          <span className="px-td-crumb" title={trail.map((n) => n.title).join(' › ')}>
            {project && <ProjectDot tree={facts.tree} projectId={project.id} />}
            <span className="px-td-crumb-t">
              {trail.map((n, i) => (
                <Fragment key={n.id}>
                  {i > 0 && <span className="px-td-crumb-sep"> › </span>}
                  {n.title}
                </Fragment>
              ))}
            </span>
          </span>
        ) : (
          isHabitTask && (
            <span className="px-td-crumb">
              <Ic name="repeat" />
              <span className="px-td-crumb-t">Repeats with a habit</span>
            </span>
          )
        )}
        {done && <span className="px-tag px-tag--green" data-testid="td-status"><Ic name="check" />{node.completion_disposition === 'obsolete' ? 'obsolete' : 'done'}</span>}
        {status === 'blocked' && <span className="px-tag px-tag--red" data-testid="td-status"><Ic name="alert" />blocked</span>}
        <span className="px-td-kicker-acts">
          <span className="px-ref" data-testid="td-ref" title={ref ? tr('Task ID') : 'Numbered once it syncs'}>
            {ref ?? '#–'}
          </span>
          <TaskColorCircle
            task={node}
            autoHex={projectVisionHex(facts.tree, node.id) ?? NO_VISION_HEX}
            onPick={(color) => {
              const fresh = facts.tree.byId.get(node.id) ?? node;
              void run(() => commands.setNodeAttributes(node.id, withAgendaColor(fresh.attributes, color)));
            }}
          />
          <button
            type="button"
            className={universallyPinned ? 'px-td-pin px-td-pin--on' : 'px-td-pin'}
            data-testid="td-pin"
            aria-pressed={universallyPinned}
            aria-label={universallyPinned ? 'Unpin from top of lists' : 'Pin to top of lists'}
            title={universallyPinned ? 'Unpin from top of lists' : 'Pin to top of lists'}
            onClick={toggleUniversalPin}
          >
            <Ic name={universallyPinned ? 'pinned' : 'pentagon'} />
          </button>
          <button type="button" className="px-td-x" aria-label="Close" onClick={onClose}><Ic name="x" /></button>
        </span>
      </div>

      {/* a one-row textarea that grows to fit, so a long title shows in full over
          as many lines as it wraps to; it stays one line of text (Enter saves,
          a pasted line break becomes a space) */}
      <textarea
        ref={titleBox}
        className="px-td-title"
        data-testid="td-title"
        aria-label="Title"
        rows={1}
        value={title.draft}
        maxLength={MAX_TITLE_LENGTH}
        onFocus={title.onFocus}
        onChange={(e) => title.setDraft(e.target.value.replace(/\s*[\r\n]+\s*/g, ' '))}
        onBlur={saveTitle}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else escapeReverts(e, title);
        }}
      />

      {/* always there, even empty: the card is first of all a page to write on */}
      <DetailsField node={node} commands={commands} run={run} />

      <Fading className="px-td-lower">
        <div ref={line} className="px-td-line">
          <ProjectField node={node} facts={facts} targets={targets} commands={commands} run={run} />
          <DateTokens node={node} start={shows('start')} due={shows('due')} commands={commands} run={run} onRemove={removeField} />
          {shows('hours') && <BudgetField node={node} commands={commands} run={run} logOpen={logOpen} onToggleLog={toggleLog} />}
          <SlideOpen open={logOpen && shows('hours')} id="td-timelog" className="px-td-logw">
            <TimeLogSection taskId={node.id} timezone={facts.timezone} commands={commands} run={run} />
          </SlideOpen>
          {shows('location') && <LocationField node={node} commands={commands} run={run} onRemove={() => removeField('location')} />}
          {offer.length > 0 && (
            <div className="px-td-adds" data-testid="td-adds">
              {offer.map((k) => (
                <button key={k} type="button" className="px-td-add" data-testid={`td-add-${k}`} onClick={() => add(k)}>
                  <Ic name="plus" />
                  {EXTRA_UI[k].label}
                </button>
              ))}
            </div>
          )}
          {!isTask && (
            <p className="px-td-hint" data-testid="td-capture-hint">{tr('Assign this capture to a project to give it a start date, a duration, steps and dependencies.')}</p>
          )}
        </div>

        <div className="px-td-folds">
          {isTask && shows('steps') && (
            <StepsSection
              node={node}
              commands={commands}
              run={run}
              open={openSections.has('steps')}
              fresh={fresh === 'steps'}
              onToggle={() => setSection('steps', !openSections.has('steps'))}
              onRemove={() => removeField('steps')}
            />
          )}
          {isTask && shows('deps') && (
            <DependenciesSection
              node={node}
              facts={facts}
              blocked={status === 'blocked'}
              commands={commands}
              run={run}
              open={openSections.has('deps')}
              fresh={fresh === 'deps'}
              onToggle={() => setSection('deps', !openSections.has('deps'))}
              onOpenTask={onOpenTask}
              onRemove={() => removeField('deps')}
            />
          )}
        </div>
      </Fading>

      {error && (
        <p className="px-error px-td-err" role="alert" data-testid="td-error">
          <Ic name="alert" />
          <span>{error}</span>
        </p>
      )}

      <div className="px-td-foot">
        {confirmDelete ? (
          <span className="px-td-confirm">
            <span className="px-td-confirm-q">Delete “<span className="px-td-confirm-name">{node.title}</span>”?</span>
            <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid="td-delete-confirm" onClick={() => void remove()}>Delete</button>
            <button type="button" className="px-btn px-btn--sm" onClick={() => setConfirmDelete(false)}>Keep</button>
          </span>
        ) : (
          <button type="button" className="px-btn px-btn--sm px-td-del" data-testid="td-delete" onClick={() => setConfirmDelete(true)}>
            <Ic name="trash" /> Delete
          </button>
        )}
        <span className="px-grow" />
        {isTask && !done && <ClockControl taskId={node.id} blocked={status === 'blocked'} />}
        {/* Complete, like a row's tick: a blocked task waits for its blocker; an Inbox
            capture completes as it is (the Project field above files it first, if wanted) */}
        {!done && (
          <button
            type="button"
            className="px-btn"
            data-testid="td-complete"
            disabled={status === 'blocked'}
            title={status === 'blocked' ? 'Blocked — finish what it waits on first' : undefined}
            onClick={() => {
              markCompleted(node.id); // its row behind the dialog leaves with the glass; the ding plays
              void run(() => commands.checkOff(node.id));
            }}
          >
            <Ic name="check" /> Complete
          </button>
        )}
        {done && (
          <button
            type="button"
            className="px-btn"
            data-testid="td-reopen"
            onClick={() => {
              markReopened(node.id); // its done row behind the dialog drains, with the ding as it empties
              void run(() => commands.uncheck(node.id));
            }}
          >
            Reopen
          </button>
        )}
        <button type="button" className="px-btn px-btn--primary" data-testid="td-done" onClick={onClose}>Ok</button>
      </div>
    </div>
  );
}

/**
 * The time log opens under the ROW its "… logged" button is on: the tokens that
 * share that row stay beside the button, and only those wrapped below it move
 * down past the log. Which row a wrapped item landed on is not something CSS can
 * ask, so it is measured here — with the log out of the way — and said with
 * `order`. (Left as it is once the log closes: it then reads in the same order.)
 */
function placeLog(line: HTMLElement): void {
  const log = line.querySelector<HTMLElement>(':scope > .px-td-slide');
  const button = line.querySelector('[data-testid="td-logged"]');
  const items = Array.from(line.children)
    // the "+" tokens are items of the line themselves (their box is `display: contents`)
    .flatMap((el) => (el.classList.contains('px-td-adds') ? Array.from(el.children) : [el]))
    .filter((el): el is HTMLElement => el instanceof HTMLElement && el !== log);
  for (const el of items) el.style.order = '';
  const anchor = items.find((el) => el.contains(button));
  if (!log || !anchor) return;
  const middle = (el: HTMLElement) => el.offsetTop + el.offsetHeight / 2;
  log.style.position = 'absolute';
  const below = items.filter((el) => middle(el) > middle(anchor) + 10);
  log.style.position = '';
  log.style.order = '1';
  for (const el of below) el.style.order = '2';
}

/**
 * Clock in / out from the card, through the same `TimersProvider` the My Day rows
 * use — so a second timer still asks switch-or-split, a clock-out still opens the
 * focus review, and a blocked task needs the explicit force override. Shows the
 * running mark while this task's timer is live.
 */
function ClockControl({ taskId, blocked }: { taskId: string; blocked: boolean }) {
  const timersApi = useTimers();
  // only the running SET matters here (which entries exist), not their elapsed time
  const [at] = useState(() => asEpochMillis(Date.now()));
  const { timers } = useRunningTimers(at);
  const mine = timers.find((t) => t.entry.task_id === taskId);
  if (mine) {
    return (
      <>
        <span className="px-td-running" data-testid="td-running">
          <RunMark tone="blue" size={12} shape="pentagon" wave={false} />
          Clocked in <RunningFor taskId={taskId} />
        </span>
        <button type="button" className="px-btn px-clockin-btn" data-testid="td-clock-out" onClick={() => void timersApi.clockOut([mine])}>
          <Ic name="stop" className="px-ic px-ic--solid" /> Clock out
        </button>
      </>
    );
  }
  const atLimit = timers.length >= MAX_OPEN_TIMERS;
  const onBreak = Boolean(timersApi.activeBreak);
  return (
    <button
      type="button"
      className={`px-btn px-clockin-btn${blocked ? ' px-btn--danger' : ''}`}
      data-testid="td-clock-in"
      disabled={atLimit || onBreak}
      title={
        onBreak
          ? ON_BREAK_TITLE
          : atLimit
            ? `${MAX_OPEN_TIMERS} timers are already running — clock out of one first`
            : blocked
              ? tr('This task is blocked — override the blocker and start the timer')
              : undefined
      }
      onClick={() => timersApi.requestClockIn(taskId, blocked ? { force: true } : undefined)}
    >
      <Ic name="play" className="px-ic px-ic--solid" /> {blocked ? 'Force clock in' : 'Clock in'}
    </button>
  );
}

/** How long this task's timer has run, ticking. On its own so only it re-renders each second. */
function RunningFor({ taskId }: { taskId: string }) {
  const { timers } = useRunningTimers(useSecondClock());
  const mine = timers.find((t) => t.entry.task_id === taskId);
  return mine ? <span className="px-td-elapsed">{formatElapsed(mine.elapsedMs)}</span> : null;
}

/**
 * The card's optional fields. Each shows only once it has a value or is added
 * from the card's "+" tokens, so a bare task opens as a title, a page to write
 * on, its project, and a row of what can be added.
 */
const EXTRAS = ['start', 'due', 'hours', 'location', 'steps', 'deps'] as const;
type Extra = (typeof EXTRAS)[number];
/**
 * Only a task in a project has these; an Inbox capture (no project yet) gets them
 * once it is assigned one. (A capture that already carries a value keeps showing it.)
 */
const TASK_ONLY: ReadonlySet<Extra> = new Set(['start', 'hours', 'steps', 'deps']);
/** The folded sections (the time log opens and closes from the Duration token instead). */
type Fold = 'steps' | 'deps';
/** Each "+" token's label, and the element id focused when it is added. */
const EXTRA_UI: Record<Extra, { label: string; focus: string }> = {
  start: { label: 'Start date', focus: 'td-start' },
  due: { label: 'Expected by', focus: 'td-due' },
  hours: { label: 'Duration', focus: 'td-hours' },
  location: { label: 'Location', focus: 'td-location' },
  steps: { label: 'Steps', focus: 'td-step-add' },
  deps: { label: 'Dependencies', focus: 'td-dep-add-before' },
};

type Run = (write: () => Promise<void>) => Promise<void>;
interface FieldProps {
  node: Node;
  commands: PrismsCommands;
  run: Run;
}

/**
 * One token on the property line: an icon, a word where the value alone would not
 * say what it is ("Starts"), the value, and — for a field that can be taken off —
 * a × that shows on hover. No box around it: the value is the control.
 */
function Token({
  icon,
  name,
  word,
  variant,
  htmlFor,
  onRemove,
  removeId,
  children,
}: {
  icon: IconName;
  /** The field's name; hidden (but read out) when there is no `word`. */
  name: string;
  word?: string;
  variant?: 'project' | 'date' | 'hours' | 'location';
  htmlFor?: string;
  onRemove?: () => void;
  removeId?: string;
  children: ReactNode;
}) {
  return (
    <span className="px-td-tokw">
      <span className={`px-td-tok${variant ? ` px-td-tok--${variant}` : ''}`}>
        <label className="px-td-tok-k" htmlFor={htmlFor} title={word === undefined ? name : undefined}>
          <Ic name={icon} />
          {word ?? <span className="px-sr-only">{name}</span>}
        </label>
        {children}
      </span>
      {onRemove && (
        <button type="button" className="px-td-tok-x" aria-label={`Remove ${name.toLowerCase()}`} title={`Remove ${name.toLowerCase()}`} data-testid={removeId} onClick={onRemove}>
          <Ic name="x" />
        </button>
      )}
    </span>
  );
}

/**
 * The remove control in a Steps / Dependencies heading. With nothing in the
 * section it just takes it off the card; with items it asks first, since it
 * deletes all of them.
 */
function SectionRemove({ count, noun, plural, testId, onRemove }: { count: number; noun: string; plural: string; testId: string; onRemove: () => void }) {
  const [confirm, setConfirm] = useState(false);
  if (confirm) {
    return (
      <span className="px-td-rm-confirm">
        Remove {count} {count === 1 ? noun : plural}?
        <button type="button" className="px-btn px-btn--sm px-btn--danger" data-testid={`${testId}-confirm`} onClick={onRemove}>Remove</button>
        <button type="button" className="px-btn px-btn--sm" onClick={() => setConfirm(false)}>Keep</button>
      </span>
    );
  }
  return (
    <button type="button" className="px-td-ib px-td-ib--danger px-td-rm" aria-label={`Remove ${plural}`} title={`Remove ${plural}`} data-testid={testId} onClick={() => (count === 0 ? onRemove() : setConfirm(true))}>
      <Ic name="x" />
    </button>
  );
}

/**
 * Project: a task moves under the chosen project or milestone (to the end of its
 * list); an Inbox capture is promoted into it — it becomes a task there. A
 * habit's task has no project (I3: a habit OR a parent, never both).
 */
function ProjectField({ node, facts, targets, commands, run }: FieldProps & { facts: FactContext; targets: PromoteTarget[] }) {
  if (node.node_type === 'task' && node.habit_id !== null) {
    return (
      <span className="px-td-tok px-td-tok--static">
        <Ic name="repeat" />
        {tr('Repeats with a habit — not in a project')}
      </span>
    );
  }
  const isCapture = node.node_type === 'activity';
  const current = node.parent_id ?? '';
  // A milestone reads as "Project › Milestone" so two same-named milestones differ.
  const label = (t: PromoteTarget) => {
    if (t.type !== 'milestone') return t.title;
    const parent = facts.tree.byId.get(facts.tree.byId.get(t.id)?.parent_id ?? '');
    return parent ? `${parent.title} › ${t.title}` : `${t.title}${tr(' (task group)')}`;
  };
  const groups = useProjectPickGroups(targets);

  function choose(parentId: string) {
    if (parentId === '' || parentId === current) return;
    if (isCapture) {
      void run(() => commands.promoteActivity(node.id, { parentId }));
      return;
    }
    const last = facts.tree.childrenByParent.get(parentId)?.at(-1)?.sort_order ?? null;
    const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
    void run(() => commands.moveNode(node.id, parentId, sortOrder));
  }

  return (
    <Token icon="layers" name="Project" variant="project" htmlFor="td-project">
      <ProjectPicker
        variant="field"
        id="td-project"
        testId="td-project"
        groups={groups}
        value={current}
        onChange={choose}
        labelOf={label}
        placeholder={tr('Assign to project')}
        newProject={newProjectFor(facts.tree, commands)}
      />
    </Token>
  );
}

/** A stored date as the card shows it: "Sat, Dec 12", with the year when it is not this one. */
function dateText(iso: string): string {
  const day = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) return iso;
  const thisYear = iso.startsWith(`${new Date().getFullYear()}-`);
  return new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }) }).format(day);
}

/**
 * One date input that saves as soon as a whole date is picked, and a clear on
 * blur. At rest it reads as plain text; a click opens the date picker, and while
 * it has focus the input itself shows so a date can be typed.
 */
function DateInput({ id, testId, label, value, onSave }: { id: string; testId: string; label: string; value: string | null; onSave: (v: string | null) => void }) {
  const d = useDraft(value ?? '');
  function save(v: string) {
    if (v === (value ?? '')) return;
    if (v !== '' && !ISO_DATE.test(v)) return;
    onSave(v === '' ? null : v);
  }
  return (
    <span className="px-td-date">
      <span className={`px-td-date-txt${d.draft === '' ? ' px-td-date-txt--empty' : ''}`} aria-hidden="true">{d.draft === '' ? 'pick a date' : dateText(d.draft)}</span>
      <input
        id={id}
        type="date"
        className="px-td-date-in"
        data-testid={testId}
        aria-label={label}
        value={d.draft}
        onFocus={d.onFocus}
        onClick={(e) => {
          try {
            e.currentTarget.showPicker?.();
          } catch {
            // no picker here (an older browser, or a click a script made): the field still takes a typed date
          }
        }}
        onChange={(e) => {
          d.setDraft(e.target.value);
          // a picked date saves at once; a cleared/partial one waits for blur
          if (e.target.value !== '') save(e.target.value);
        }}
        onBlur={() => save(d.release())}
        onKeyDown={(e) => escapeReverts(e, d)}
      />
    </span>
  );
}

function DateTokens({ node, start, due, commands, run, onRemove }: FieldProps & { start: boolean; due: boolean; onRemove: (k: 'start' | 'due') => void }) {
  const backwards = node.start_date !== null && node.due_date !== null && node.start_date > node.due_date;
  return (
    <>
      {start && (
        <Token icon="play" name="Start date" word="Starts" variant="date" htmlFor="td-start" removeId="td-start-remove" onRemove={() => onRemove('start')}>
          <DateInput id="td-start" testId="td-start" label="Start date" value={node.start_date} onSave={(v) => void run(() => commands.setDates(node.id, { startDate: v }))} />
        </Token>
      )}
      {due && (
        <Token icon="cal" name="Expected by" word="Expected by" variant="date" htmlFor="td-due" removeId="td-due-remove" onRemove={() => onRemove('due')}>
          <DateInput id="td-due" testId="td-due" label="Expected by" value={node.due_date} onSave={(v) => void run(() => commands.setDates(node.id, { dueDate: v }))} />
          {backwards && <span className="px-td-tok-warn" data-testid="td-dates-warn">ends before it starts</span>}
        </Token>
      )}
    </>
  );
}

/**
 * Hours budget (the task's estimate) with the time logged against it so far; the
 * "… logged" note opens the time log (`TimeLogSection`).
 */
function BudgetField({ node, commands, run, logOpen, onToggleLog }: FieldProps & { logOpen: boolean; onToggleLog: () => void }) {
  const d = useDraft(hoursText(node.estimate_minutes), `task.${node.id}.hours`);
  function save() {
    const minutes = parseHours(d.release());
    if (minutes === undefined || minutes === node.estimate_minutes) {
      d.reset();
      return;
    }
    void run(() => commands.setEstimate(node.id, minutes));
  }
  // The arrows (and ↑/↓ in the field) move by the Agenda snap grid from Settings.
  const snap = useSnapPref();
  const current = parseHours(d.draft);
  const shown = current === undefined ? node.estimate_minutes : current;
  function step(dir: 1 | -1) {
    const next = stepMinutes(shown, dir, snap);
    d.setDraft(hoursText(next));
    // against what is SHOWN, not what is stored: a quick second press lands before the store catches up
    if (next !== shown) void run(() => commands.setEstimate(node.id, next));
  }
  return (
    <Token icon="clock" name="Duration" variant="hours" htmlFor="td-hours">
      <input
        id="td-hours"
        className="px-td-in px-td-hours"
        data-testid="td-hours"
        inputMode="decimal"
        placeholder="—"
        value={d.draft}
        onFocus={d.onFocus}
        onChange={(e) => d.setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            step(e.key === 'ArrowUp' ? 1 : -1);
          } else escapeReverts(e, d);
        }}
      />
      <span className="px-td-spin">
        <button type="button" tabIndex={-1} aria-label={`Add ${snap} minutes`} data-testid="td-hours-up" onClick={() => step(1)}>
          <Ic name="chevd" />
        </button>
        <button type="button" tabIndex={-1} aria-label={`Take off ${snap} minutes`} data-testid="td-hours-down" disabled={shown === null} onClick={() => step(-1)}>
          <Ic name="chevd" />
        </button>
      </span>
      <span className="px-td-unit">hours</span>
      <LoggedNote taskId={node.id} logOpen={logOpen} onToggleLog={onToggleLog} />
    </Token>
  );
}

/**
 * The time logged on the task, beside its duration. A session running on the
 * task counts as logged as it goes (ticking, so only this note re-renders each
 * second, and only while it runs), so a task you are clocked into never reads
 * "nothing logged yet".
 */
function LoggedNote({ taskId, logOpen, onToggleLog }: { taskId: string; logOpen: boolean; onToggleLog: () => void }) {
  // only the running SET matters here (is this task in it), not its elapsed time
  const [at] = useState(() => asEpochMillis(Date.now()));
  const { timers } = useRunningTimers(at);
  const ticking = timers.some((t) => t.entry.task_id === taskId);
  const progress = useTaskProgress(taskId, useSecondClock(ticking));
  const consumed = progress?.consumedMinutes ?? 0;
  const over = progress?.ratio != null && progress.ratio > 1;
  return consumed > 0 ? (
    // opens the task's time log below, where each session can be edited
    <button
      type="button"
      className={`px-td-note px-td-logged${logOpen ? ' px-td-logged--open' : ''}${over ? ' px-td-note--over' : ''}`}
      data-testid="td-logged"
      aria-expanded={logOpen}
      aria-controls="td-timelog"
      title={logOpen ? 'Collapse time log' : 'Show and edit the time log'}
      onClick={onToggleLog}
    >
      {loggedAmount(consumed)} logged
      {progress?.ratio != null && <span className="px-td-pct"> ({Math.round(progress.ratio * 100)}% of duration)</span>}
      <Ic name="chevd" className={logOpen ? 'px-ic px-td-logged-chev px-td-logged-chev--open' : 'px-ic px-td-logged-chev'} />
    </button>
  ) : (
    <span className="px-td-note" data-testid="td-logged">nothing logged yet</span>
  );
}

function LocationField({ node, commands, run, onRemove }: FieldProps & { onRemove: () => void }) {
  const stored = locationOf(node);
  const d = useDraft(stored, `task.${node.id}.location`);
  function save() {
    const t = d.release().trim();
    if (t === stored) {
      d.reset();
      return;
    }
    // node.set_attributes REPLACES the bag: carry every other key over.
    const next: Record<string, unknown> = { ...node.attributes };
    if (t === '') delete next['location'];
    else next['location'] = t;
    void run(() => commands.setNodeAttributes(node.id, next));
  }
  return (
    <Token icon="needle" name="Location" variant="location" htmlFor="td-location" removeId="td-location-remove" onRemove={onRemove}>
      <input
        id="td-location"
        className="px-td-in"
        data-testid="td-location"
        placeholder="Where it happens — an address, a room, “online”…"
        maxLength={MAX_LABEL_LENGTH}
        value={d.draft}
        onFocus={d.onFocus}
        onChange={(e) => d.setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else escapeReverts(e, d);
        }}
      />
    </Token>
  );
}

/** The live markdown field once it has loaded (it is fetched on demand), else null. */
function useMarkdownField(): MarkdownFieldComponent | null {
  const [Field, setField] = useState<MarkdownFieldComponent | null>(() => peekMarkdownField());
  useEffect(() => {
    if (Field) return;
    let live = true;
    loadMarkdownField().then(
      (F) => live && setField(() => F),
      () => {}, // offline before it was cached: the plain box keeps working
    );
    return () => {
      live = false;
    };
  }, [Field]);
  return Field;
}

/**
 * Details: the card's open writing area, with no label or box of its own. Notes
 * in markdown, rendered AS THEY ARE TYPED — closing `**bold**` or
 * `_italic_` formats it at once, and `# `, `- `, `1. `, `- [ ] `, `> ` start a
 * heading, list, task list or quote (the journal's editor). While it is being
 * written in, a small floating bar under the text does the same with a click
 * (MarkdownField's `EditTools`). The stored value is the markdown text, unchanged.
 *
 * The editor loads on demand; until it has, this is a plain text box bound to the
 * same draft. The swap never happens under the caret: while the plain box is
 * focused it stays, and the live field takes over once it is left.
 */
function DetailsField({ node, commands, run }: FieldProps) {
  const d = useDraft(node.description, `task.${node.id}.details`);
  const Field = useMarkdownField();
  const [plainFocused, setPlainFocused] = useState(false);
  /** Bumped when Escape reverts an edit, so the live field shows the stored text again. */
  const [revision, setRevision] = useState(0);
  function save() {
    const text = d.release().trimEnd();
    if (text === node.description) {
      d.reset();
      return;
    }
    void run(() => commands.setDescription(node.id, text));
  }
  /** Where the live field puts its editing tools: under the text, not scrolling with it. */
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const placeholder = tr('Describe the task: what done looks like, links, anything someone doing this needs to know.');
  const live = Field !== null && !plainFocused;
  return (
    <div
      className="px-td-write"
      // the page's margins are part of the page: a click there starts writing too
      onClick={(e) => {
        if (e.target instanceof Element && !e.target.closest('#td-details, .px-td-tools')) document.getElementById('td-details')?.focus();
      }}
    >
      <Fading className="px-td-page" fadePx={28}>
        {live ? (
          <Field
            id="td-details"
            testId="td-details"
            label="Details"
            placeholder={placeholder}
            value={d.draft}
            revision={revision}
            tools={tools}
            onChange={d.setDraft}
            onFocus={d.onFocus}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || !d.dirty) return;
              e.stopPropagation();
              d.reset();
              setRevision((r) => r + 1);
            }}
          />
        ) : (
          <textarea
            id="td-details"
            className="px-td-in px-td-desc"
            data-testid="td-details"
            aria-label="Details"
            placeholder={placeholder}
            maxLength={MAX_DESCRIPTION_LENGTH}
            rows={Math.min(14, Math.max(3, d.draft.split('\n').length + 1))}
            value={d.draft}
            onFocus={() => {
              d.onFocus();
              setPlainFocused(true);
            }}
            onChange={(e) => d.setDraft(e.target.value)}
            onBlur={() => {
              save();
              setPlainFocused(false);
            }}
            onKeyDown={(e) => escapeReverts(e, d)}
          />
        )}
      </Fading>
      <div ref={setTools} className="px-td-tools" />
    </div>
  );
}

// --- steps ----------------------------------------------------------------------------

/** What a folded section is told by the card, which keeps track of what is open. */
interface FoldProps {
  open: boolean;
  fresh: boolean;
  onToggle: () => void;
  onRemove: () => void;
}

function StepsSection({ node, commands, run, open, fresh, onToggle, onRemove }: FieldProps & FoldProps) {
  const steps = useTaskSteps(node.id);
  const frozen = node.completed_at !== null; // I8 spirit: a done task's checklist is frozen
  const [draft, setDraft] = usePersistedText(`step-draft.${node.id}`);
  const doneCount = steps.filter((s) => s.done).length;

  function add() {
    const t = draft.trim();
    if (t === '') return;
    const last = steps.at(-1)?.sort_order ?? null;
    const sortOrder = last === null ? initialSortOrder() : sortOrderBetween(last, null);
    setDraft('');
    void run(async () => {
      await commands.addStep({ taskId: node.id, title: t, sortOrder });
    });
  }
  /** Move step `i` one place up (-1) or down (+1): re-key it between its new neighbours. */
  function shift(i: number, dir: -1 | 1) {
    const step = steps[i];
    if (!step) return;
    const before = dir === -1 ? (steps[i - 2]?.sort_order ?? null) : (steps[i + 1]?.sort_order ?? null);
    const after = dir === -1 ? (steps[i - 1]?.sort_order ?? null) : (steps[i + 2]?.sort_order ?? null);
    if ((dir === -1 && i === 0) || (dir === 1 && i === steps.length - 1)) return;
    void run(() => commands.reorderStep(step.id, sortOrderBetween(before, after)));
  }

  return (
    <FoldSection
      icon="tasklist"
      label="Steps"
      testId="td-steps"
      open={open}
      fresh={fresh}
      onToggle={onToggle}
      summary={
        steps.length === 0 ? (
          <span className="px-td-fold-sum">none yet</span>
        ) : (
          <>
            <span className="px-td-fold-sum">{doneCount} of {steps.length}</span>
            <span className="px-td-bar" aria-hidden="true"><i style={{ width: `${(doneCount / steps.length) * 100}%` }} /></span>
          </>
        )
      }
      remove={!frozen && <SectionRemove count={steps.length} noun="step" plural="steps" testId="td-steps-remove" onRemove={onRemove} />}
    >
      {steps.length === 0 && frozen && <p className="px-td-hint">No steps.</p>}
      <div className="px-td-steps">
        {steps.map((s, i) => (
          <StepRow
            key={s.id}
            step={s}
            frozen={frozen}
            first={i === 0}
            last={i === steps.length - 1}
            commands={commands}
            run={run}
            onUp={() => shift(i, -1)}
            onDown={() => shift(i, 1)}
          />
        ))}
      </div>
      {frozen ? (
        steps.length > 0 && <p className="px-td-hint">{tr('The task is done, so its steps are frozen.')}</p>
      ) : (
        <div className="px-addstep px-td-addstep">
          <Ic name="plus" />
          <input
            id="td-step-add"
            data-testid="td-step-add"
            aria-label="Add a step"
            placeholder="Add a step — Enter to save"
            maxLength={MAX_TITLE_LENGTH}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              } else if (e.key === 'Escape' && draft !== '') {
                e.stopPropagation();
                setDraft('');
              }
            }}
          />
        </div>
      )}
    </FoldSection>
  );
}

/** The app's pentagon as a tick: an outline, filled blue with a check once done. */
function Tick({ done }: { done: boolean }) {
  return (
    <span className={`px-td-tick${done ? ' px-td-tick--done' : ''}`} aria-hidden="true">
      <Ic name="pentagon" className="px-td-tick-p" />
      <Ic name="check" className="px-td-tick-c" />
    </span>
  );
}

function StepRow({ step, frozen, first, last, commands, run, onUp, onDown }: { step: TaskStep; frozen: boolean; first: boolean; last: boolean; commands: PrismsCommands; run: Run; onUp: () => void; onDown: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(step.title);
  function commit() {
    setEditing(false);
    const t = draft.trim();
    if (t !== '' && t !== step.title) void run(() => commands.renameStep(step.id, t));
    else setDraft(step.title);
  }
  return (
    <div className={`px-sstep px-td-step${step.done ? ' px-sstep--done' : ''}`} data-testid={`td-step-${step.id}`}>
      <button
        type="button"
        className="px-td-ck"
        aria-label={step.done ? `Mark “${step.title}” not done` : `Mark “${step.title}” done`}
        disabled={frozen}
        onClick={() => void run(() => commands.toggleStep(step.id, !step.done))}
      >
        <Tick done={step.done} />
      </button>
      {editing ? (
        <input
          className="px-sstep-input"
          aria-label="Step title"
          value={draft}
          maxLength={MAX_TITLE_LENGTH}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              setDraft(step.title);
              setEditing(false);
            }
          }}
        />
      ) : frozen ? (
        <span className="px-sstep-txt">{step.title}</span>
      ) : (
        <button
          type="button"
          className="px-title-btn px-sstep-txt"
          onClick={() => {
            setDraft(step.title);
            setEditing(true);
          }}
        >
          {step.title}
        </button>
      )}
      {!frozen && !editing && (
        <span className="px-td-step-acts">
          {/* the sprite's up/down are upload/download trays; a chevron reads as "move" */}
          <button type="button" className="px-td-ib px-td-ib--flip" aria-label="Move step up" disabled={first} onClick={onUp}><Ic name="chevd" /></button>
          <button type="button" className="px-td-ib" aria-label="Move step down" disabled={last} onClick={onDown}><Ic name="chevd" /></button>
          <button type="button" className="px-td-ib px-td-ib--danger" aria-label={`Remove step “${step.title}”`} onClick={() => void run(() => commands.removeStep(step.id))}><Ic name="x" /></button>
        </span>
      )}
    </div>
  );
}

// --- dependencies -------------------------------------------------------------------------

interface DepCandidate {
  id: string;
  title: string;
  group: string;
}

/**
 * Tasks that can be linked on one side without breaking I4: another live, open
 * task, not already linked that way, and not one that would close a cycle.
 * Grouped by project for the picker.
 */
function dependencyCandidates(node: Node, facts: FactContext, side: 'before' | 'after'): Map<string, DepCandidate[]> {
  const groups = new Map<string, DepCandidate[]>();
  for (const t of facts.tree.byId.values()) {
    if (t.node_type !== 'task' || t.id === node.id || t.completed_at !== null) continue;
    const [pred, succ] = side === 'before' ? [t.id, node.id] : [node.id, t.id];
    if (findEdgeBetween(facts.edgeIndex, pred, succ) || wouldCreateCycle(facts.edgeIndex, pred, succ)) continue;
    const project = ancestorsOf(facts.tree, t.id).find((a) => a.node_type === 'project');
    const group = project?.title ?? (t.habit_id !== null ? tr('Habit tasks') : tr('Other tasks'));
    const list = groups.get(group) ?? [];
    list.push({ id: t.id, title: t.title, group });
    groups.set(group, list);
  }
  for (const list of groups.values()) list.sort((a, b) => a.title.localeCompare(b.title));
  return new Map([...groups.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/** What the task waits on that is holding it back: the predecessors not finished (or, start-to-start, not started). */
function holdingBack(node: Node, facts: FactContext): Node[] {
  return incomingEdges(facts.edgeIndex, node.id).flatMap((e) => {
    const t = facts.tree.byId.get(e.predecessor_id);
    if (t === undefined || t.completed_at !== null) return [];
    if (e.edge_type === 'SS') return facts.hasAnyEntry(t.id) ? [] : [t];
    return e.edge_type === 'FS' ? [t] : [];
  });
}

function DependenciesSection({ node, facts, blocked, commands, run, open, fresh, onToggle, onOpenTask, onRemove }: FieldProps & FoldProps & { facts: FactContext; blocked: boolean; onOpenTask: (id: string) => void }) {
  const waitsOn = incomingEdges(facts.edgeIndex, node.id);
  const blocks = outgoingEdges(facts.edgeIndex, node.id);
  const holding = blocked ? holdingBack(node, facts) : [];
  const first = holding[0];
  return (
    <FoldSection
      icon="net"
      label="Dependencies"
      testId="td-deps"
      open={open}
      fresh={fresh}
      onToggle={onToggle}
      summary={
        first ? (
          <span className="px-td-fold-sum px-td-fold-sum--warn">
            waiting on {first.title}
            {holding.length > 1 && ` and ${holding.length - 1} more`}
          </span>
        ) : (
          <span className="px-td-fold-sum">
            {waitsOn.length + blocks.length === 0 ? 'none yet' : `waits on ${waitsOn.length}, blocks ${blocks.length}`}
          </span>
        )
      }
      remove={<SectionRemove count={waitsOn.length + blocks.length} noun="dependency" plural="dependencies" testId="td-deps-remove" onRemove={onRemove} />}
    >
      <DependencyLists node={node} facts={facts} holding={holding} commands={commands} run={run} onOpenTask={onOpenTask} />
    </FoldSection>
  );
}

/** Both sides of the open section. On its own so the pickers' lists are only worked out while it shows. */
function DependencyLists({ node, facts, holding, commands, run, onOpenTask }: FieldProps & { facts: FactContext; holding: readonly Node[]; onOpenTask: (id: string) => void }) {
  const waitsOn = incomingEdges(facts.edgeIndex, node.id);
  const blocks = outgoingEdges(facts.edgeIndex, node.id);
  const before = useMemo(() => dependencyCandidates(node, facts, 'before'), [node, facts]);
  const after = useMemo(() => dependencyCandidates(node, facts, 'after'), [node, facts]);
  return (
    <div className="px-td-deps">
      <DepList
        heading="Waits on"
        hint="must finish before this can start"
        edges={waitsOn}
        other={(e) => e.predecessor_id}
        holding={holding}
        facts={facts}
        testId="td-dep-add-before"
        candidates={before}
        placeholder={tr('+ Add a task this waits on…')}
        onAdd={(id) => void run(async () => { await commands.createEdge({ predecessorId: id, successorId: node.id }); })}
        onRemove={(e) => void run(() => commands.deleteEdge(e.id))}
        onOpenTask={onOpenTask}
      />
      <DepList
        heading="Blocks"
        hint="can't start until this is done"
        edges={blocks}
        other={(e) => e.successor_id}
        facts={facts}
        testId="td-dep-add-after"
        candidates={after}
        placeholder={tr('+ Add a task this blocks…')}
        onAdd={(id) => void run(async () => { await commands.createEdge({ predecessorId: node.id, successorId: id }); })}
        onRemove={(e) => void run(() => commands.deleteEdge(e.id))}
        onOpenTask={onOpenTask}
      />
    </div>
  );
}

function DepList({
  heading,
  hint,
  edges,
  other,
  holding = [],
  facts,
  testId,
  candidates,
  placeholder,
  onAdd,
  onRemove,
  onOpenTask,
}: {
  heading: string;
  hint: string;
  edges: readonly Edge[];
  other: (e: Edge) => string;
  /** The linked tasks holding this one back: named in red. */
  holding?: readonly Node[];
  facts: FactContext;
  testId: string;
  candidates: Map<string, DepCandidate[]>;
  placeholder: string;
  onAdd: (taskId: string) => void;
  onRemove: (edge: Edge) => void;
  onOpenTask: (id: string) => void;
}) {
  const linked = edges.map((e) => ({ edge: e, task: facts.tree.byId.get(other(e)) })).filter((x): x is { edge: Edge; task: Node } => x.task !== undefined);
  return (
    <div className="px-td-dep">
      <div className="px-td-dep-h">{heading} <span className="px-td-note">— {hint}</span></div>
      {linked.length > 0 && (
        <ul className="px-td-dep-list">
          {linked.map(({ edge, task }) => {
            const taskDone = task.completed_at !== null;
            return (
              <li key={edge.id} className={`px-td-dep-row${taskDone ? ' px-td-dep-row--done' : ''}${holding.includes(task) ? ' px-td-dep-row--holding' : ''}`} data-testid={`td-dep-${edge.id}`}>
                <Tick done={taskDone} />
                <button type="button" className="px-td-dep-link" title={tr('Open this task')} onClick={() => onOpenTask(task.id)}>{task.title}</button>
                {edge.edge_type !== 'FS' && <span className="px-tag px-tag--grey" title="Dependency type">{edge.edge_type}</span>}
                <button type="button" className="px-td-ib px-td-ib--danger" aria-label={`Remove dependency on “${task.title}”`} onClick={() => onRemove(edge)}><Ic name="x" /></button>
              </li>
            );
          })}
        </ul>
      )}
      <Select
        id={testId}
        className="px-td-in px-td-dep-add"
        data-testid={testId}
        aria-label={placeholder.replace(/^\+ |…$/g, '')}
        value=""
        disabled={candidates.size === 0}
        onChange={(e) => {
          if (e.target.value !== '') onAdd(e.target.value);
        }}
      >
        <option value="">{candidates.size === 0 ? tr('No other open task to link') : placeholder}</option>
        {[...candidates.entries()].map(([group, list]) => (
          <optgroup key={group} label={group}>
            {list.map((c) => (
              <option key={c.id} value={c.id}>{c.title}</option>
            ))}
          </optgroup>
        ))}
      </Select>
    </div>
  );
}
