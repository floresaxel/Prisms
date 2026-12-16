/**
 * Agenda (§12.2, §10 client mode): the day's note on the LEFT, the week calendar
 * in the middle, a task panel on the RIGHT (components/AgendaTaskList.tsx): one
 * limited, scrolling list whose title is a dropdown of which tasks it shows — To
 * schedule (unplaced tasks, the default), Available now, All tasks, Unassigned or
 * one project's. In the week views (7 days, 2 weeks) both panels share ONE
 * column on the left instead — the list on top, the note under it. The note is
 * the writing field alone in every view; its day log belongs to the Journal tab. The hour height shrinks as needed so the whole page fits the window.
 * Hairline-separated rows, each with a three-dot grip at its
 * trailing edge to say it picks up. Every row drags onto the week: while dragging,
 * the valid time windows (core `validWindowsFor`, greedy mode) light up and
 * everything else dims; dropping in a valid slot creates a committed block.
 * Committed blocks drag to move; anchored blocks show a lock and refuse the drag
 * (I7). Suggested blocks render dashed with accept/reject (§2.6); blocks whose
 * ancestry reaches no vision render dark grey (§12.2); past time_entries are a
 * faint history layer, and each running timer is a blue entry growing down to
 * the now line, led by the pulsing live dot — as is today's block of its task.
 *
 * Drag is pointer-based (mousedown→mouseup) rather than HTML5 DnD so the live
 * window-hint state is observable mid-drag and it drives reliably in tests.
 *
 * The grid also takes direct input, calendar-style: a click on an empty slot
 * (or a press-and-drag down it to size the stretch) opens a title field right
 * there, and Enter makes an Inbox task already scheduled at that time. A placed
 * task moves by its top grip (or anywhere on its body) and resizes by its
 * bottom edge, both on the Settings snap grid. These are scheduled TASKS —
 * the UI never calls them events.
 *
 * While a drag is live the calendar shows exactly where the drop would land: a
 * dashed outline at the pointer's snapped position (its real duration, its real
 * start/end times) and the containing hour cell lit. The snap grid is the
 * Settings preference — 15 minutes unless changed — so the pointer places
 * things at a minute, not at an o'clock.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';

import {
  addDays,
  asEpochMillis,
  bucketDate,
  daysBetween,
  epochMillisToIso,
  expandWindows,
  initialSortOrder,
  isoToEpochMillis,
  localInstant,
  sortOrderBetween,
  validWindowsFor,
  type BlockKind,
  type Instant,
  type Interval,
  type SchedulableTask,
} from '@prisms/core';
import {
  Ic,
  isJournalContentEmpty,
  truncatePlain,
  useAgenda,
  useBlockTags,
  useCommands,
  useIsHydrated,
  useJournalMonths,
  useRunningTimers,
  useTagCatalog,
  type AgendaBlock,
  type AgendaEntry,
  type AgendaTask,
  type BlockTagView,
  type CommandContext,
  type PrismsCommands,
} from '@prisms/ui';
import { PageActions, PageHead } from '../components/PageHead';

import { blockedInDay, conflictMessage, fitProblems, laneLayout, mergeIntervals, regionsInDay, type DayRegion, type FitProblem, type Lane } from '../agenda-fit';
import { agendaLayout, DAY_SPANS, DEFAULT_SPAN, fitViewportPx, HOUR_PX, isDaySpan, itemTextFit } from '../agenda-layout';
import { EASE as CAL_EASE, planSize, planSlide, SIZE_MS, useCalMotion } from '../agenda-motion';
import { formatAgendaRange, useRangeFormatPref } from '../agenda-range';
import { fmtGridClock, pointerMinutes, snapMinutes, useSnapPref } from '../agenda-snap';
import { formatWeekRange, useWeekFormatPref } from '../week-format';
import { breakTakenText } from '../break';
import { AgendaTaskList } from '../components/AgendaTaskList';
import { DayJournalPanel } from '../components/DayJournal';
import { RunningDot, useRunningTaskIds } from '../components/RunningDot';
import { NoteSwap } from '../components/NoteSwap';
import { PENTAGON_INRADIUS, PENTAGON_VERTICES, PENTAGON_WIDTH } from '../components/pentagon';
import { useOptionalTaskDetail } from '../components/TaskDetail';
import { TimeblockCreateCard, TimeblockEditCard, type CreateDraftFields } from '../components/TimeblockCard';
import { useScrollFade } from '../components/useScrollFade';
import { usePersistedText } from '../drafts';
import { attachGlassEdges } from '../glass-edges';
import { useMeasuredLayout } from '../use-measured-width';
import { tr } from '../terms';

// The whole day: the grid scrolls (CalScroll) rather than leaving hours out.
const GRID_START_HOUR = 0;
const GRID_END_HOUR = 24;
const HOURS = GRID_END_HOUR - GRID_START_HOUR;
const HOUR_INDICES = Array.from({ length: HOURS }, (_, i) => i);
const GUTTER_HOURS = Array.from({ length: HOURS - 1 }, (_, i) => i);
const EMPTY_ENTRIES: readonly AgendaEntry[] = [];
const EMPTY_BLOCKS: readonly AgendaBlock[] = [];
const EMPTY_PROBLEMS: readonly FitProblem[] = [];
const EMPTY_REGIONS: readonly DayRegion[] = [];
const DEFAULT_LANE: Lane = { lane: 0, lanes: 1 };
const MS_PER_MIN = 60_000;
const BODY_MINUTES = (GRID_END_HOUR - GRID_START_HOUR) * 60;
const DAY_LABEL = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const SPAN_KEY = 'prisms.agenda.span';

/**
 * The now line's leading mark: the app's pentagon turned on its side — a point
 * to the LEFT, a flat vertical face to the right (the point-up pentagon mirrored
 * across its diagonal). The line starts at its CENTRE (the path's origin; CSS
 * puts that on the column edge). Corners are rounded by a round-joined stroke of
 * the same red; the viewBox carries the stroke's half-width all round and its
 * vertical middle IS the line.
 */
const NOW_MARK_ROUND = 0.28; // corner radius, in circumradius units
const NOW_MARK_PATH = `M${PENTAGON_VERTICES.map(([x, y]) => `${y.toFixed(4)} ${x.toFixed(4)}`).join('L')}Z`;
const NOW_MARK_VIEWBOX = [
  -1 - NOW_MARK_ROUND,
  -PENTAGON_WIDTH / 2 - NOW_MARK_ROUND,
  1 + PENTAGON_INRADIUS + 2 * NOW_MARK_ROUND,
  PENTAGON_WIDTH + 2 * NOW_MARK_ROUND,
].join(' ');

interface DragState {
  taskId: string | null;
  blockKind: BlockKind;
  durationMs: number;
  /** Set when moving an existing block rather than placing a new one. */
  blockId?: string;
  /** The calendar date of the all-day item being moved (absent for a timed one or a new one). */
  allDayDate?: string;
  valid: Interval[];
  /** Shown on the card that follows the cursor. */
  title: string;
  /** Where the grab started, so the card appears under the cursor immediately. */
  originX: number;
  originY: number;
  /**
   * How far below the item's top the pointer holds it, in minutes: always half
   * its length, because the held item is centred on the cursor (as a calendar
   * does). The outline of where it would land is worked out from the same
   * offset, so the slot outlined is the one centred under the hand.
   */
  grabOffsetMin: number;
  /** The floating copy's width: the block it will become is a day column wide. */
  ghostW: number;
  /** Grey like a placed block whose task reaches no vision (§12.2). */
  grey: boolean;
}

/** A day column's width when none can be measured (tests, first frame). */
const GHOST_FALLBACK_W = 140;

/** "45m", "1h", "1h 30m" — the length a floating block will take on the grid. */
function fmtGhostLength(ms: number): string {
  const min = Math.max(0, Math.round(ms / MS_PER_MIN));
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** Height of a block of `ms` at `hourPx` an hour, as the grid draws it (never under 16px, never past the day). */
const blockPx = (ms: number, hourPx: number) => Math.min(HOURS * hourPx, Math.max(16, (ms / MS_PER_MIN / 60) * hourPx));

/** How far (px) a press has to travel before it counts as a drag, not a click. */
const CLICK_SLOP = 4;
/**
 * A press on a placed block or a list row picks the item up only once it is
 * HELD this long (ms) — a plain click opens it instead (the block's card, the
 * task's details) and never moves it.
 */
const HOLD_MS = 250;
/** …or once it has clearly travelled this far (px) first: a quick, deliberate drag still carries it. */
const LIFT_SLOP = 8;
/** What a press outside the block card may land on and still leave the card open. */
const KEEPS_BLOCK_CARD = '.px-tb-card, .px-cal-block, .px-scrim, [role="dialog"], [role="menu"], [role="listbox"]';
/** Shortest an item is drawn, so it can still be seen and clicked. */
const MIN_ITEM_PX = 16;
/**
 * …but a break is a record of time actually taken, so it is drawn at its true
 * length: only a sliver this thin is added for one ended within moments (a 16px
 * floor drew a 2-minute break as ~20 minutes, the planned length's size).
 */
const MIN_BREAK_PX = 6;
/** A plain click on an empty slot proposes this long a stretch (a calendar's usual hour). */
const CLICK_MINUTES = 60;
/** A resize may stretch a block to the end of its day, past the last shown hour. */
const DAY_END_MINUTES = (24 - GRID_START_HOUR) * 60;

/**
 * A new scheduled task being drawn on an empty slot: `sizing` while the press
 * is held (dragging stretches it), `naming` once released (a title field sits
 * in it). Minutes are from the top of the grid.
 */
interface DraftSlot {
  col: number;
  date: string;
  startMin: number;
  endMin: number;
  phase: 'sizing' | 'naming';
}

/**
 * How tall each row's window onto the day is, so the whole calendar — every
 * row of it — ends at the bottom of the window rather than below it
 * (agenda-layout `fitViewportPx`); the rest of the day is a scroll away.
 * Measured off the page: how far down the scrolling content the calendar
 * starts, and what a grid holds besides its scrolling hours (day header,
 * borders, the gap between rows). Remeasured when the window or the layout
 * changes; outside the app shell (unit tests) it shows the whole day.
 */
function useFitViewport(calRef: RefObject<HTMLDivElement | null>, rows: number, layoutKey: string, full: number, allDayPx: number): number {
  const [viewport, setViewport] = useState(full);
  useLayoutEffect(() => {
    let raf = 0;
    const fit = () => {
      raf = 0;
      const cal = calRef.current;
      const content = cal?.closest<HTMLElement>('.px-content');
      const grid = cal?.querySelector<HTMLElement>('.px-cal-grid');
      const scroll = grid?.querySelector<HTMLElement>('.px-cal-scroll');
      if (!cal || !content || !grid || !scroll) return;
      const perRow = grid.offsetHeight - scroll.offsetHeight; // header + borders
      const gap = parseFloat(getComputedStyle(grid.parentElement ?? grid).rowGap) || 0;
      const top = cal.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
      const avail = content.clientHeight - top - (parseFloat(getComputedStyle(content).paddingBottom) || 0);
      setViewport(fitViewportPx(avail, rows, rows * perRow + (rows - 1) * gap, full));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(fit);
    };
    fit();
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
    };
  }, [calRef, rows, layoutKey, full, allDayPx]); // the all-day lane's height is part of each row's header
  return viewport;
}

/** What the scrolling rows share: each other (they scroll together), and where a new one starts. */
interface CalScrollSync {
  all: Set<HTMLElement>;
  /** The scrollTop a row opens at when no other row is there to match. */
  top: () => number;
  /** Whether a row scrolled to `scrollTop` still shows what `top` opens on (now, or the morning). */
  shows: (scrollTop: number) => boolean;
  /** The user has scrolled the hours themselves: stop re-opening them. */
  touched: boolean;
}

/** Where a row was last set by another row it follows (see levelWith). */
const pushedTop = new WeakMap<HTMLElement, number>();

/** Bring every other row to `lead`'s scrollTop, remembering each push so its echo is ignored. */
function levelWith(sync: CalScrollSync, lead: HTMLElement): void {
  const top = lead.scrollTop;
  for (const o of sync.all) {
    if (o === lead || Math.abs(o.scrollTop - top) <= 0.5) continue;
    o.scrollTop = top;
    pushedTop.set(o, o.scrollTop);
  }
}

/**
 * One row's hours, scrolled inside a window `height` tall — with no scroll bar,
 * the same ends as the task list (ScrollRows): the edge with more of the day
 * behind it is drawn as glass, magnified and softened (glass-edges.ts), or,
 * without WebGL, fades and blurs (useScrollFade + `.px-rows--scroll`). The two
 * rows of the two-week view scroll as one, so an hour is level across both.
 */
function CalScroll({ height, sync, spanChange, testId, children }: { height: number; sync: CalScrollSync; spanChange: boolean; testId: string; children: ReactNode }) {
  const card = useRef<HTMLDivElement | null>(null);
  const list = useScrollFade<HTMLDivElement>(72, card, { handoff: true });
  // join the others (or open where the day is), and keep them level
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return undefined;
    const other = [...sync.all][0];
    el.scrollTop = other ? other.scrollTop : sync.top();
    sync.all.add(el);
    const level = () => {
      // the scroll this row's own push caused: an echo, not the user — pushing
      // it back would drag the leading row a frame behind and stall its glide
      const p = pushedTop.get(el);
      pushedTop.delete(el);
      if (p !== undefined && Math.abs(el.scrollTop - p) <= 1) return;
      levelWith(sync, el);
    };
    el.addEventListener('scroll', level, { passive: true });
    return () => {
      el.removeEventListener('scroll', level);
      sync.all.delete(el);
    };
  }, [list, sync]);
  // the window settles its size over the first frames (the page measures):
  // until the user takes over, keep opening where the day is. A span change is
  // gentler — the hours stay where they are while they still show the day, so
  // nothing jumps under the moving calendar; a row arriving with it just joins
  // the others (above).
  const spanRef = useRef(spanChange);
  spanRef.current = spanChange;
  const mounted = useRef(false);
  useLayoutEffect(() => {
    const el = list.current;
    const first = !mounted.current;
    mounted.current = true;
    if (!el || sync.touched) return;
    if (spanRef.current && (first || sync.shows(el.scrollTop))) return;
    el.scrollTop = sync.top();
  }, [list, sync, height]);
  useEffect(() => {
    const c = card.current;
    if (!c) return undefined;
    const take = () => {
      sync.touched = true;
    };
    const kinds = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const k of kinds) c.addEventListener(k, take, { passive: true, capture: true });
    return () => {
      for (const k of kinds) c.removeEventListener(k, take, { capture: true });
    };
  }, [sync]);
  // glass ends where WebGL is there (the CSS fade otherwise) — after the line
  // above, so the glass starts from where the row opened
  useLayoutEffect(() => {
    const c = card.current;
    const l = list.current;
    if (!c || !l) return undefined;
    // the other rows follow in the same frame the glass moves this one
    return attachGlassEdges(c, l, { onMove: () => levelWith(sync, l) });
  }, [list, sync]);
  return (
    <div ref={card} className="px-rows--scroll px-cal-scroll-card">
      <div ref={list} className="px-rows-scroll px-cal-scroll" data-testid={testId} style={{ height }}>
        {children}
      </div>
    </div>
  );
}

/** Where the day opens when today is not in view, or now is already on screen there. */
const OPEN_AT_HOUR = 6;
/** A grid's day header plus its borders, and the gap between two grids (theme.css). */
const COL_CHROME_PX = 30;
/**
 * The all-day lane under each day's name (theme.css): a thin item and the gap
 * under it, the lane's bottom padding and border, the "n+" line, how many
 * items a day shows before it, and how many the opened lane shows before it scrolls.
 */
const ALL_DAY_ROW_PX = 16;
const ALL_DAY_PAD_PX = 1;
const ALL_DAY_MORE_PX = 14;
const ALL_DAY_MAX_ROWS = 3;
const ALL_DAY_OPEN_ROWS = 8;
/**
 * The all-day lane's height (its bottom border included) when the fullest shown
 * day holds `n` items: nothing but the border with none, room for up to three
 * thin items, and a line for the "n+" (or "less") when a day holds more.
 */
const allDayLanePx = (n: number, open: boolean): number =>
  n === 0 ? 1 : ALL_DAY_PAD_PX + Math.min(n, open ? ALL_DAY_OPEN_ROWS : ALL_DAY_MAX_ROWS) * ALL_DAY_ROW_PX + (n > ALL_DAY_MAX_ROWS ? ALL_DAY_MORE_PX : 0);
const ROW_GAP_PX = 12;
/** What the note under the list keeps at the least (week views), with the gap above it. */
const SIDE_NOTE_MIN_PX = 230 + 18;
/** The list card's own header and padding, and roughly one (two-line) row. */
const LIST_CHROME_PX = 52;
const LIST_ROW_PX = 52;

/**
 * How many rows the list may show beside a calendar `calHeight` tall, so it
 * never runs past the calendar's end (and so below the window): all of that
 * height in the three-column views, what the note under it leaves in the left
 * column of the week views. At least three rows; the list scrolls for the rest.
 */
function listRowsBeside(calHeight: number, side: boolean): number {
  const room = calHeight - (side ? SIDE_NOTE_MIN_PX : 0) - LIST_CHROME_PX;
  return Math.max(3, Math.floor(room / LIST_ROW_PX));
}

/**
 * The side cards change places without travelling: switching between the
 * five-day arrangement (list | week | note) and the week views (list over note
 * on the left), each card SHRINKS AWAY where it was and GROWS IN where it now
 * is. Only opacity and transform are animated — both run on the compositor, so
 * nothing is laid out again frame by frame and the switch costs no lag.
 *
 * The card that leaves is a still copy (`cloneNode`) laid over the spot the
 * real one just left, inert, removed when it has faded; the real card is
 * already in its new place and plays the arrival. The two overlap a little,
 * so the change reads as one gesture rather than out-then-in.
 */
const PANEL_OUT_MS = 140;
const PANEL_IN_MS = 220;
const PANEL_IN_DELAY_MS = 60;
const PANEL_SCALE = 0.94;

/** A still copy of `el` laid over `box`, inert, ready to animate away. */
function ghostOf(el: HTMLElement, box: DOMRect, host: HTMLElement): HTMLElement {
  const ghost = el.cloneNode(true) as HTMLElement;
  ghost.removeAttribute('id');
  for (const n of ghost.querySelectorAll('[id],[data-testid]')) {
    n.removeAttribute('id');
    n.removeAttribute('data-testid');
  }
  ghost.removeAttribute('data-testid');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.classList.add('px-panel-ghost');
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    margin: '0',
  });
  host.appendChild(ghost);
  return ghost;
}

/** A still copy of `el` laid over `box`, fading out as it shrinks, then removed. */
function shrinkAway(el: HTMLElement, box: DOMRect, host: HTMLElement): HTMLElement {
  const ghost = ghostOf(el, box, host);
  const a = ghost.animate(
    [
      { opacity: 1, transform: 'scale(1)' },
      { opacity: 0, transform: `scale(${PANEL_SCALE})` },
    ],
    { duration: PANEL_OUT_MS, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
  );
  a.onfinish = a.oncancel = () => ghost.remove();
  return ghost;
}

/** The real card, in its new place, growing in from a little smaller and clear. */
function growIn(el: HTMLElement): void {
  for (const a of el.getAnimations()) a.cancel();
  el.animate(
    [
      { opacity: 0, transform: `scale(${PANEL_SCALE})` },
      { opacity: 1, transform: 'scale(1)' },
    ],
    { duration: PANEL_IN_MS, delay: PANEL_IN_DELAY_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'backwards' },
  );
}

/**
 * The note in the right-hand column (one to five days) doesn't shrink or grow:
 * it slides straight off the right of the screen, or in from there, whole and
 * unfaded — in step with the week's columns growing and shrinking beside it
 * (the same length and easing as their `SIZE_MS` motion).
 */
const offRight = (box: DOMRect) => `translateX(${Math.max(0, window.innerWidth - box.left)}px)`;
function slideAwayRight(el: HTMLElement, box: DOMRect, host: HTMLElement): HTMLElement {
  const ghost = ghostOf(el, box, host);
  const a = ghost.animate([{ transform: 'translateX(0)' }, { transform: offRight(box) }], { duration: SIZE_MS, easing: CAL_EASE, fill: 'forwards' });
  a.onfinish = a.oncancel = () => ghost.remove();
  return ghost;
}
function slideInRight(el: HTMLElement): void {
  for (const a of el.getAnimations()) a.cancel();
  // while it is still past the window's edge the page's scroller would scroll
  // sideways to it (a scroll bar flashing up on Windows): none for the slide
  const page = el.closest<HTMLElement>('.px-content');
  if (page) page.style.overflowX = 'hidden';
  const a = el.animate([{ transform: offRight(el.getBoundingClientRect()) }, { transform: 'translateX(0)' }], { duration: SIZE_MS, easing: CAL_EASE, fill: 'backwards' });
  a.onfinish = a.oncancel = () => {
    if (page) page.style.overflowX = '';
  };
}
function fmtHour(h: number): string {
  const ampm = h < 12 || h === 24 ? 'am' : 'pm';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${ampm}`;
}

const ANSWER_COLOR: Record<BlockTagView['answer'], string> = {
  yes: 'var(--px-ok, #2e7d32)',
  no: 'var(--px-danger, #c62828)',
  pending: 'var(--px-dim, #888)',
};

/**
 * Confirmable tags on a selected scheduled task (§ tags): each placed tag shows a
 * Yes/No/pending tri-state; tags come from a reusable catalog (add an existing
 * one or create a new one inline). Pending is a real state — it persists even
 * after the task is completed.
 */
function BlockTagsPanel({ blockId, ctx }: { blockId: string; ctx: CommandContext }) {
  const tags = useBlockTags(blockId);
  const catalog = useTagCatalog();
  const commands = useCommands(ctx);
  const [newLabel, setNewLabel] = usePersistedText(`agenda.new-tag.${blockId}`);

  const placed = new Set(tags.map((t) => t.tag.id));
  const available = catalog.filter((t) => !placed.has(t.id));

  async function setAnswer(view: BlockTagView, value: 'yes' | 'no') {
    // tapping the current answer again clears it back to pending
    if (view.answer === value) {
      if (view.answerId) await commands.clearTagAnswer(view.answerId);
      return;
    }
    await commands.answerTag({ existingId: view.answerId ?? undefined, placementId: view.placementId, value });
  }

  async function createAndPlace() {
    const label = newLabel.trim();
    if (!label) return;
    const tagId = await commands.createTag({ label });
    await commands.placeTag({ blockId, tagId });
    setNewLabel('');
  }

  return (
    <div className="px-block-tags" data-testid={`block-tags-${blockId}`}>
      <span className="px-tb-lbl">Tags</span>
      {tags.length === 0 && <p className="px-block-tags-none">None yet</p>}
      {tags.map((t) => (
        <div key={t.placementId} className="px-block-tag" data-testid={`tag-${blockId}-${t.tag.id}`}>
          <span className="px-block-tag-label">{t.tag.label}</span>
          <span data-testid={`tag-state-${t.placementId}`} style={{ color: ANSWER_COLOR[t.answer], fontSize: 12 }}>
            {t.answer}
          </span>
          <button
            className="px-btn"
            data-testid={`tag-yes-${t.placementId}`}
            aria-pressed={t.answer === 'yes'}
            style={t.answer === 'yes' ? { borderColor: ANSWER_COLOR.yes } : undefined}
            onClick={() => void setAnswer(t, 'yes')}
          >
            Yes
          </button>
          <button
            className="px-btn"
            data-testid={`tag-no-${t.placementId}`}
            aria-pressed={t.answer === 'no'}
            style={t.answer === 'no' ? { borderColor: ANSWER_COLOR.no } : undefined}
            onClick={() => void setAnswer(t, 'no')}
          >
            No
          </button>
          <button className="px-btn px-btn--danger" aria-label="remove tag" onClick={() => void commands.unplaceTag(t.placementId)}>×</button>
        </div>
      ))}

      {available.length > 0 && (
        <div className="px-tb-chips">
          {available.map((t) => (
            <button key={t.id} type="button" className="px-tb-chip" data-testid={`place-tag-${t.id}`} onClick={() => void commands.placeTag({ blockId, tagId: t.id })}>
              + {t.label}
            </button>
          ))}
        </div>
      )}
      <div className="px-block-tags-new">
        <input
          className="px-input"
          placeholder="New tag (e.g. on time?)"
          aria-label="New tag"
          data-testid="new-tag-label"
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void createAndPlace();
            }
          }}
        />
        <button type="button" className="px-btn px-btn--primary" data-testid="create-tag" disabled={!newLabel.trim()} onClick={() => void createAndPlace()}>Add</button>
      </div>
    </div>
  );
}

interface LiveSessionItem {
  id: string;
  taskId: string;
  title: string;
  startsAt: Instant;
  endsAt: Instant;
}

interface HeldPreview {
  problems: FitProblem[];
  clash: string | null;
  label: string;
}

interface DayColActions {
  startDraft: (e: ReactMouseEvent<HTMLDivElement>, col: number, date: string) => void;
  settleDraft: () => void;
  canCarry: (block: AgendaBlock) => boolean;
  armPress: (e: ReactMouseEvent, lift: (x: number, y: number) => void) => void;
  startBlockDrag: (block: AgendaBlock, x: number, y: number, blockW: number) => void;
  selectBlock: (blockId: string) => void;
  openTask: (taskId: string) => void;
  commands: PrismsCommands;
  startResize: (block: AgendaBlock, date: string, bodyTop: number, originY: number) => void;
  patchDraftFields: (patch: Partial<CreateDraftFields>) => void;
  updateDraftTimes: (draft: DraftSlot, nextStart: number, nextEnd: number) => void;
  commitDraft: () => void;
  cancelDraft: () => void;
  onDropMove: (col: number, clientY: number, rectTop: number) => void;
  onDropLeave: (col: number) => void;
  onDropUp: (date: string, clientX: number, clientY: number, rectTop: number) => void;
  carried: RefObject<boolean>;
}

function placeInDay(
  start: Instant,
  end: Instant,
  date: string,
  tz: string,
  hourPx: number,
  bodyHeight: number,
  minPx = MIN_ITEM_PX,
): { top: number; height: number; clipPx: number } | null {
  if (bucketDate(start, 0, tz) !== date) return null;
  const base = localInstant(date, GRID_START_HOUR, tz);
  const rawTop = ((start - base) / MS_PER_MIN / 60) * hourPx;
  const rawBottom = rawTop + Math.max(minPx, ((end - start) / MS_PER_MIN / 60) * hourPx);
  if (rawBottom <= 0 || rawTop >= bodyHeight) return null;
  const top = Math.min(Math.max(0, rawTop), bodyHeight - minPx);
  const height = Math.max(minPx, Math.min(bodyHeight, rawBottom) - top);
  return { top, height, clipPx: top - rawTop };
}

function placeLiveInDay(
  start: Instant,
  end: Instant,
  date: string,
  tz: string,
  hourPx: number,
  bodyHeight: number,
) {
  const dayStart = localInstant(date, GRID_START_HOUR, tz);
  if (end < dayStart) return null;
  return placeInDay(asEpochMillis(Math.max(start, dayStart)), end, date, tz, hourPx, bodyHeight);
}

const AgendaDayBody = memo(function AgendaDayBody({
  date,
  col,
  live,
  selected,
  isToday,
  nowMin,
  tz,
  hourPx,
  bodyHeight,
  daysCount,
  entries,
  blocks,
  liveSessions,
  problemsByBlock,
  lanes,
  running,
  selectedBlockId,
  resizingBlockId,
  resizeEnd,
  draft,
  draftFields,
  todo,
  createCardRef,
  dragActive,
  dragDurationMs,
  blockedRegions,
  previewMin,
  held,
  busyTitle,
  actionsRef,
}: {
  date: string;
  col: number;
  live: boolean;
  selected: boolean;
  isToday: boolean;
  nowMin: number | null;
  tz: string;
  hourPx: number;
  bodyHeight: number;
  daysCount: number;
  entries: readonly AgendaEntry[];
  blocks: readonly AgendaBlock[];
  liveSessions: readonly LiveSessionItem[];
  problemsByBlock: ReadonlyMap<string, readonly FitProblem[]>;
  lanes: ReadonlyMap<string, Lane>;
  running: ReadonlySet<string>;
  selectedBlockId: string | null;
  resizingBlockId: string | null;
  resizeEnd: Instant | null;
  draft: DraftSlot | null;
  draftFields: CreateDraftFields | null;
  todo: readonly AgendaTask[];
  createCardRef: RefObject<HTMLDivElement | null>;
  dragActive: boolean;
  dragDurationMs: number;
  blockedRegions: readonly DayRegion[];
  previewMin: number | null;
  held: HeldPreview | null;
  busyTitle: boolean;
  actionsRef: RefObject<DayColActions>;
}) {
  const tid = (id: string) => (live ? id : undefined);
  const colCls = `px-cal-col${selected ? ' px-cal-col--sel' : ''}${isToday ? ' px-cal-col--today' : ''}`;
  const entrySides = (id: string): CSSProperties => {
    const { lane, lanes: laneCount } = lanes.get(id) ?? DEFAULT_LANE;
    return {
      left: `calc(${(lane / laneCount) * 100}% + 3px)`,
      right: `calc(${((laneCount - lane - 1) / laneCount) * 100}% + 3px)`,
    };
  };
  return (
    <div
      className={colCls}
      data-testid={tid(`day-${col}`)}
      data-selected={selected ? 'true' : undefined}
      data-today={isToday ? 'true' : undefined}
    >
      <div
        className="px-cal-col-body"
        data-testid={tid(`day-body-${col}`)}
        style={{ height: bodyHeight }}
        title={busyTitle ? undefined : tr('Click or drag to add a task here')}
        onMouseDown={live ? (e) => actionsRef.current.startDraft(e, col, date) : undefined}
      >
        {/* hour grid lines */}
        {HOUR_INDICES.map((i) => (
          <div key={i} className="px-cal-line" style={{ top: i * hourPx }} />
        ))}

        {/* the current time, calendar-style */}
        {isToday && nowMin !== null && (
          <div
            className="px-cal-now"
            data-testid={tid('now-line')}
            data-now-min={Math.floor(nowMin)}
            role="img"
            aria-label={`Now, ${fmtGridClock(GRID_START_HOUR, Math.floor(nowMin))}`}
            style={{ top: (nowMin / 60) * hourPx }}
          >
            <svg className="px-cal-now-mark" data-testid={tid('now-mark')} viewBox={NOW_MARK_VIEWBOX} aria-hidden="true">
              <path d={NOW_MARK_PATH} strokeWidth={2 * NOW_MARK_ROUND} strokeLinejoin="round" />
            </svg>
          </div>
        )}

        {/* history layer: past time entries (pre-bucketed to this day) */}
        {entries.map((e) => {
          const p = placeInDay(e.startsAt, e.endsAt, date, tz, hourPx, bodyHeight);
          if (p === null) return null;
          return (
            <div
              key={e.id}
              className={`px-cal-entry${itemTextFit(p.height, 1, false) === 'full' ? '' : ' px-cal-entry--compact'}`}
              style={{ top: p.top, height: p.height, ...entrySides(e.id) }}
              title={`${e.title} (logged${e.split ? ', split' : ''}${e.edited ? ', edited' : ''})`}
            >
              {itemTextFit(p.height, 1, false) !== 'none' && <span className="px-cal-entry-title">{e.title}</span>}
            </div>
          );
        })}

        {/* the sessions being logged now: clocked in, growing to the now line */}
        {liveSessions.map((s) => {
          const p = placeLiveInDay(s.startsAt, s.endsAt, date, tz, hourPx, bodyHeight);
          if (p === null) return null;
          return (
            <div
              key={s.id}
              className={`px-cal-entry px-cal-entry--live${itemTextFit(p.height, 1, false) === 'full' ? '' : ' px-cal-entry--compact'}`}
              data-testid={tid(`live-session-${s.id}`)}
              role="button"
              tabIndex={0}
              title={`${s.title} (clocked in)`}
              style={{ top: p.top, height: p.height, ...entrySides(s.id) }}
              onMouseDown={(e) => {
                if (e.button === 0) actionsRef.current.settleDraft();
              }}
              onClick={() => actionsRef.current.openTask(s.taskId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  actionsRef.current.openTask(s.taskId);
                }
              }}
            >
              <span className="px-cal-entry-title">
                <RunningDot running />
                {s.title}
              </span>
            </div>
          );
        })}

        {/* blocks (pre-bucketed to this day) */}
        {blocks.map((b) => {
          const resizing = resizingBlockId === b.id && resizeEnd !== null;
          const endForDisplay = resizing ? (resizeEnd as Instant) : b.endsAt;
          const isBreak = b.blockKind === 'break';
          const movable = b.status === 'committed' && !b.anchored && !isBreak;
          const p = placeInDay(b.startsAt, endForDisplay, date, tz, hourPx, bodyHeight, isBreak ? MIN_BREAK_PX : MIN_ITEM_PX);
          if (p === null) return null;
          const problems = problemsByBlock.get(b.id) ?? EMPTY_PROBLEMS;
          const clash = conflictMessage(problems);
          const { lane, lanes: laneCount } = lanes.get(b.id) ?? DEFAULT_LANE;
          const fit = itemTextFit(p.height, 1 + (resizing ? 1 : 0) + (b.superseded ? 1 : 0), b.status === 'suggested');
          const blockLive = isToday && b.status === 'committed' && b.taskId !== null && running.has(b.taskId);
          const cls = [
            'px-cal-block',
            b.status === 'suggested' ? 'px-cal-block--suggested' : '',
            b.superseded ? 'px-cal-block--superseded' : '',
            !b.justified ? 'px-cal-block--unjustified' : '',
            b.blockKind === 'task' && b.blocksOthers ? 'px-cal-block--blocking' : '',
            b.blockKind === 'timeblock' && !b.blocksOthers ? 'px-cal-block--timeblock' : '',
            b.blockKind === 'timeblock' && b.blocksOthers ? 'px-cal-block--blocked-off' : '',
            b.blockKind === 'break' ? 'px-cal-block--break' : '',
            b.anchored ? 'px-cal-block--anchored' : '',
            clash ? 'px-cal-block--clash' : '',
            fit !== 'full' ? 'px-cal-block--compact' : '',
          ].filter(Boolean).join(' ');
          return (
            <div
              key={b.id}
              className={cls}
              data-testid={tid(`block-${b.id}`)}
              data-block-kind={b.blockKind}
              data-blocking={b.blocksOthers ? 'true' : 'false'}
              data-duration-min={Math.round((endForDisplay - b.startsAt) / MS_PER_MIN)}
              data-conflict={clash ? 'true' : 'false'}
              data-text-fit={fit}
              data-clip-px={p.clipPx > 0 ? p.clipPx : undefined}
              title={isBreak ? `${b.title} · ${breakTakenText(b.endsAt - b.startsAt)} taken` : undefined}
              style={{
                top: p.top,
                height: p.height,
                left: `${(lane / laneCount) * 100}%`,
                right: `${((laneCount - lane - 1) / laneCount) * 100}%`,
                cursor: isBreak ? 'pointer' : b.anchored ? 'not-allowed' : 'grab',
                outline: b.id === selectedBlockId ? '2px solid var(--px-accent, #4c8bf5)' : undefined,
              }}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                const a = actionsRef.current;
                a.settleDraft();
                if (b.status !== 'committed' || isBreak || !a.canCarry(b)) return;
                e.preventDefault();
                const w = e.currentTarget.getBoundingClientRect().width;
                a.armPress(e, (x, y) => a.startBlockDrag(b, x, y, w));
              }}
              onClick={() => {
                const a = actionsRef.current;
                if (a.carried.current) return;
                a.selectBlock(b.id);
              }}
            >
              {movable && (
                <div className="px-cal-grip" data-testid={tid(`move-${b.id}`)} title="Drag to move" aria-hidden="true" />
              )}
              {resizing && fit !== 'none' && (
                <span className="px-cal-block-time" data-testid={tid(`resize-time-${b.id}`)}>
                  {fmtGridClock(GRID_START_HOUR, (b.startsAt - localInstant(date, GRID_START_HOUR, tz)) / MS_PER_MIN)}
                  {' – '}
                  {fmtGridClock(GRID_START_HOUR, (endForDisplay - localInstant(date, GRID_START_HOUR, tz)) / MS_PER_MIN)}
                </span>
              )}
              {clash && (
                <span className="px-cal-warn" data-testid={tid(`conflict-${b.id}`)} data-problems={problems.join(' ')}>
                  <Ic name="alert" title={clash} />
                </span>
              )}
              {fit !== 'none' && (
                <span className="px-cal-block-title">
                  {b.blockKind === 'break' && (
                    <span className="px-cal-block-kind-ic" aria-hidden="true">
                      <Ic name="coffee" />
                    </span>
                  )}
                  {b.anchored && <span aria-label="anchored">🔒 </span>}
                  <RunningDot running={blockLive} />
                  {b.title}
                </span>
              )}
              {b.superseded && fit !== 'none' && (
                <span className="px-cal-block-stale" data-testid={tid(`superseded-${b.id}`)}>superseded</span>
              )}
              {b.status === 'suggested' && (
                <span className="px-cal-block-actions">
                  <button className="px-btn px-btn--primary" data-testid={tid(`accept-${b.id}`)} onMouseDown={(e) => e.stopPropagation()} onClick={() => void actionsRef.current.commands.acceptSuggestion(b.id)}>✓</button>
                  <button className="px-btn px-btn--danger" data-testid={tid(`reject-${b.id}`)} onMouseDown={(e) => e.stopPropagation()} onClick={() => void actionsRef.current.commands.rejectSuggestion(b.id)}>✕</button>
                </span>
              )}
              {movable && (
                <div
                  className="px-cal-resize"
                  data-testid={tid(`resize-${b.id}`)}
                  title="Drag to change how long"
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    e.preventDefault();
                    const body = e.currentTarget.closest('.px-cal-col-body');
                    const bodyTop = body ? body.getBoundingClientRect().top : 0;
                    actionsRef.current.startResize(b, date, bodyTop, e.clientY);
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              )}
            </div>
          );
        })}

        {/* a new timeblock being drawn here */}
        {draft && draftFields && (
          <div
            className={`px-cal-draft${draft.phase === 'naming' ? ' px-cal-draft--naming' : ''}${!draftFields.isTask && draftFields.blocksOthers ? ' px-cal-draft--blocked' : ''}`}
            data-testid="slot-draft"
            data-start-min={draft.startMin}
            data-end-min={draft.endMin}
            style={{
              top: (draft.startMin / 60) * hourPx,
              height: Math.max(draft.phase === 'naming' ? 32 : 16, ((draft.endMin - draft.startMin) / 60) * hourPx),
            }}
          >
            <span className="px-cal-draft-time">
              {fmtGridClock(GRID_START_HOUR, draft.startMin)} – {fmtGridClock(GRID_START_HOUR, draft.endMin)}
            </span>
            {draft.phase === 'naming' && (
              <TimeblockCreateCard
                startMinOfDay={GRID_START_HOUR * 60 + draft.startMin}
                endMinOfDay={GRID_START_HOUR * 60 + draft.endMin}
                fields={draftFields}
                availableTasks={todo}
                cardRef={createCardRef}
                placement={col >= daysCount - 1 && daysCount > 1 ? 'left' : 'right'}
                onChangeFields={(patch) => actionsRef.current.patchDraftFields(patch)}
                onChangeTimes={(nextStart, nextEnd) => actionsRef.current.updateDraftTimes(draft, nextStart, nextEnd)}
                onCommit={() => actionsRef.current.commitDraft()}
                onCancel={() => actionsRef.current.cancelDraft()}
              />
            )}
          </div>
        )}

        {/* drop overlay — only live during a drag */}
        {dragActive && live && (
          <div
            className="px-cal-drop"
            data-testid={`drop-col-${col}`}
            onMouseMove={(e) => actionsRef.current.onDropMove(col, e.clientY, e.currentTarget.getBoundingClientRect().top)}
            onMouseLeave={() => actionsRef.current.onDropLeave(col)}
            onMouseUp={(e) => actionsRef.current.onDropUp(date, e.clientX, e.clientY, e.currentTarget.getBoundingClientRect().top)}
          >
            {blockedRegions.map((r) => (
              <div
                key={r.startMin}
                className="px-cal-blocked"
                data-testid={`blocked-${col}-${r.startMin}`}
                data-span-min={r.endMin - r.startMin}
                aria-hidden="true"
                style={{ top: (r.startMin / 60) * hourPx, height: ((r.endMin - r.startMin) / 60) * hourPx }}
              />
            ))}

            {previewMin !== null && held && (
              <div
                className={`px-cal-preview${held.clash ? ' px-cal-preview--clash' : ''}`}
                data-testid={`drop-preview-${col}`}
                data-start-min={previewMin}
                data-conflict={held.clash ? 'true' : 'false'}
                data-problems={held.problems.join(' ')}
                aria-hidden="true"
                style={{ top: (previewMin / 60) * hourPx, height: blockPx(dragDurationMs, hourPx) }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
});

const AgendaJournal = memo(function AgendaJournal({ date, ctx }: { date: string; ctx: CommandContext }) {
  return (
    <NoteSwap swapKey={date}>
      <DayJournalPanel key={date} date={date} ctx={ctx} actions="lock" showDayLog={false} typeAnywhere />
    </NoteSwap>
  );
});

export function Agenda({ ctx }: { ctx: CommandContext }) {
  const [now, setNow] = useState<Instant>(asEpochMillis(Date.now()));
  // Ticks ON the minute (first tick at the next :00 seconds, then every 60 s),
  // so the now line steps when the clock's minute does rather than up to a
  // minute late.
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    const tick = () => setNow(asEpochMillis(Date.now()));
    const first = setTimeout(() => {
      tick();
      interval = setInterval(tick, 60_000);
    }, 60_000 - (Date.now() % 60_000));
    return () => {
      clearTimeout(first);
      if (interval !== undefined) clearInterval(interval);
    };
  }, []);

  const [pageOffset, setPageOffset] = useState(0);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [span, setSpan] = useState<number>(() => {
    try {
      const stored = Number(localStorage.getItem(SPAN_KEY));
      return isDaySpan(stored) ? stored : DEFAULT_SPAN;
    } catch {
      return DEFAULT_SPAN;
    }
  });
  // Paging scrolls the days by; a span change grows and shrinks the columns
  // (agenda-motion.ts). The range label drifts in from the side paged towards.
  const calRef = useRef<HTMLDivElement | null>(null);
  const [motion, startMotion] = useCalMotion(calRef);
  const [rangeDir, setRangeDir] = useState<'next' | 'prev' | null>(null);

  const [viewRef, layout] = useMeasuredLayout((w) => agendaLayout(w, span));
  const { stacked, narrow, perRow, rowCount, shownDays, side } = layout;
  const layoutKey = `${stacked ? 1 : 0}|${narrow ? 1 : 0}|${perRow}|${side ? 1 : 0}`;
  const hourPx = HOUR_PX;
  const bodyHeight = HOURS * hourPx;
  const agenda = useAgenda(now);
  const commands = useCommands(ctx);
  const detail = useOptionalTaskDetail();
  const hydrated = useIsHydrated();
  const running = useRunningTaskIds(); // tasks with a live timer: a pulsing dot before the title in the lists
  const { timers } = useRunningTimers(now);
  /** The sessions being logged right now: each runs from its clock-in to the now line. */
  const liveSessions = useMemo(
    () =>
      timers.map(({ entry, task }) => {
        const startsAt = isoToEpochMillis(entry.started_at);
        return {
          id: entry.id,
          taskId: entry.task_id,
          title: task?.title ?? tr('Task'),
          startsAt,
          // `now` steps once a minute: a timer started since the last step has no length yet
          endsAt: asEpochMillis(Math.max(now, startsAt)),
        };
      }),
    [timers, now],
  );
  const tz = agenda.input.timezone;
  const selectedBlock = agenda.blocks.find((b) => b.id === selectedBlockId) ?? null;

  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;

  /**
   * Where the drop would land right now: the day column under the pointer and
   * the snapped start, as minutes from the top of the grid. Two primitives
   * rather than one object on purpose — React bails out of the re-render when a
   * `useState` setter is handed the value it already holds, so the (heavy)
   * Agenda re-renders once per crossed snap line rather than once per pointer
   * sample. The same trick keeps the resize drag below cheap.
   */
  const snap = useSnapPref();
  const rangeFormat = useRangeFormatPref();
  const weekFormat = useWeekFormatPref();
  const [previewCol, setPreviewCol] = useState<number | null>(null);
  const [previewMin, setPreviewMin] = useState<number | null>(null);
  const clearPreview = () => {
    setPreviewCol(null);
    setPreviewMin(null);
  };

  // cancel a drag that ends anywhere other than a valid cell
  useEffect(() => {
    const onUp = () => {
      setDrag(null);
      clearPreview();
    };
    window.addEventListener('mouseup', onUp);
    return () => window.removeEventListener('mouseup', onUp);
  }, []);

  // resize: drag a committed block's bottom edge to change its end (block.move).
  // The end follows the pointer and lands on the Settings snap grid — the same
  // lines a drop lands on — never shorter than one snap step, never past the
  // end of the day. Independent of the move/create drag above. A press that never
  // travels past CLICK_SLOP is a click on the edge and changes nothing: a jitter
  // used to snap a short block out to a whole snap step.
  const [resize, setResize] = useState<{ blockId: string; startInstant: Instant; originEnd: Instant; date: string; bodyTop: number; originY: number } | null>(null);
  const [resizeEnd, setResizeEnd] = useState<Instant | null>(null);
  const resizeEndRef = useRef<Instant | null>(null);
  resizeEndRef.current = resizeEnd;

  useEffect(() => {
    if (!resize) return;
    let moved = false;
    const onMove = (e: MouseEvent) => {
      if (!moved && Math.abs(e.clientY - resize.originY) <= CLICK_SLOP) return;
      moved = true;
      const endMin = Math.min(DAY_END_MINUTES, Math.round((((e.clientY - resize.bodyTop) / hourPx) * 60) / snap) * snap);
      const minEnd = resize.startInstant + snap * MS_PER_MIN;
      setResizeEnd(asEpochMillis(Math.max(minEnd, localInstant(resize.date, GRID_START_HOUR, tz, endMin))));
    };
    const onUp = () => {
      const end = resizeEndRef.current;
      setResize(null);
      setResizeEnd(null);
      if (end !== null && end !== resize.originEnd) {
        void commands.moveBlock(resize.blockId, epochMillisToIso(resize.startInstant), epochMillisToIso(end));
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resize, commands, snap, tz, hourPx]);

  const days = useMemo(() => {
    const base = addDays(bucketDate(now, 0, tz), pageOffset * shownDays);
    return Array.from({ length: shownDays }, (_, i) => addDays(base, i));
  }, [now, tz, pageOffset, shownDays]);

  /**
   * All-day items by the calendar date they sit on (an item starts at its day's
   * local midnight), each day's in title order — the header's all-day lane.
   */
  const allDayByDate = useMemo(() => {
    const map = new Map<string, AgendaBlock[]>();
    for (const b of agenda.blocks) {
      if (!b.allDay || b.superseded) continue;
      const date = bucketDate(b.startsAt, 0, tz);
      const list = map.get(date);
      if (list) list.push(b);
      else map.set(date, [b]);
    }
    for (const list of map.values()) list.sort((a, b) => a.title.localeCompare(b.title));
    return map;
  }, [agenda.blocks, tz]);
  /** The timed blocks: everything the hour grid draws, clashes and lanes. */
  const timedBlocks = useMemo(() => agenda.blocks.filter((b) => !b.allDay), [agenda.blocks]);
  /** Past logged entries pre-bucketed by calendar date — O(E) once instead of O(days * E). */
  const entriesByDate = useMemo(() => {
    const map = new Map<string, AgendaEntry[]>();
    for (const e of agenda.entries) {
      const date = bucketDate(e.startsAt, 0, tz);
      const list = map.get(date);
      if (list) list.push(e);
      else map.set(date, [e]);
    }
    return map;
  }, [agenda.entries, tz]);
  /** Timed blocks pre-bucketed by calendar date — O(B) once instead of O(days * B). */
  const blocksByDate = useMemo(() => {
    const map = new Map<string, AgendaBlock[]>();
    for (const b of timedBlocks) {
      const date = bucketDate(b.startsAt, 0, tz);
      const list = map.get(date);
      if (list) list.push(b);
      else map.set(date, [b]);
    }
    return map;
  }, [timedBlocks, tz]);
  /** Every day's all-day items shown, not just the first three: opened by a day's "n+". */
  const [allDayOpen, setAllDayOpen] = useState(false);
  /** The all-day lane's height: as many thin rows as the fullest shown day needs (none at all, three at most until opened). */
  const allDayPx = allDayLanePx(Math.max(0, ...days.map((d) => allDayByDate.get(d)?.length ?? 0)), allDayOpen);
  /** How tall each row's scrolling window onto the day is: what fits the screen. */
  const viewportPx = useFitViewport(calRef, rowCount, layoutKey, bodyHeight, allDayPx);
  /** The whole calendar's height: what the panels beside it are held to. */
  const calHeight = rowCount * (viewportPx + COL_CHROME_PX + allDayPx) + (rowCount - 1) * ROW_GAP_PX;

  /** `days` split into the rendered rows (one grid each). */
  const dayRows = useMemo(
    () => Array.from({ length: rowCount }, (_, r) => days.slice(r * perRow, (r + 1) * perRow)),
    [days, rowCount, perRow],
  );

  /** The rows a page would show, for a given layout: what the motion plans run between. */
  const rowsAt = (offset: number, shown: number, per: number, rows: number): string[][] => {
    const base = addDays(bucketDate(now, 0, tz), offset * shown);
    return Array.from({ length: rows }, (_, r) => Array.from({ length: per }, (_, i) => addDays(base, r * per + i)));
  };

  const goToPage = (target: number) => {
    if (target === pageOffset) return;
    const dir = target > pageOffset ? 1 : -1;
    // two pages or more: pass the page beside the destination on the way in
    const near = Math.abs(target - pageOffset) >= 2 ? rowsAt(target - dir, shownDays, perRow, rowCount) : null;
    startMotion(planSlide(dayRows, rowsAt(target, shownDays, perRow, rowCount), dir, near));
    setRangeDir(dir > 0 ? 'next' : 'prev');
    setPageOffset(target);
  };

  // The two side cards change places with a span change by shrinking away
  // where they were and growing in where they land (see `shrinkAway`). Where
  // each one IS is read in `chooseSpan`, before the change; the swap plays
  // once React has laid the new arrangement out, before it is painted.
  const journalRef = useRef<HTMLDivElement | null>(null);
  const todoRef = useRef<HTMLDivElement | null>(null);
  // a block's card lies over the list: what it covers is out of reach (Tab,
  // screen readers) until it closes
  const covering = selectedBlock !== null;
  useEffect(() => {
    const host = todoRef.current;
    if (!host || !covering) return;
    const under = Array.from(host.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && !el.classList.contains('px-tb-card'),
    );
    for (const el of under) el.inert = true;
    return () => {
      for (const el of under) el.inert = false;
    };
  }, [covering]);
  // …and a press anywhere else closes it: not on the card, not on a block (a
  // click there picks that block instead), not in a dialog or menu it opened
  useEffect(() => {
    if (!covering) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Element) || !t.isConnected || t.closest(KEEPS_BLOCK_CARD)) return;
      setSelectedBlockId(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [covering]);
  const panelsFrom = useRef<Array<[HTMLElement, DOMRect]> | null>(null);
  const panelGhosts = useRef<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const from = panelsFrom.current;
    panelsFrom.current = null;
    if (!from) return;
    const host = viewRef.current as HTMLElement | null;
    if (!host || typeof host.animate !== 'function') return;
    for (const g of panelGhosts.current) g.remove(); // a switch still playing gives way
    // right of the layout's middle = the five-day note column
    const layout = journalRef.current?.parentElement?.getBoundingClientRect();
    const onRight = (box: DOMRect) => !!layout && box.left > layout.left + layout.width / 2;
    panelGhosts.current = from.map(([el, box]) => (el === journalRef.current && onRight(box) ? slideAwayRight : shrinkAway)(el, box, host));
    for (const [el] of from) {
      if (el === journalRef.current && onRight(el.getBoundingClientRect())) slideInRight(el);
      else growIn(el);
    }
  }, [span]);
  /**
   * Switch to `value` days. Pages are span-sized, so the old offset means
   * something else: it lands on `toPage` of the new span — today's page unless
   * told otherwise (a double-clicked day opens the 1-day view ON that day).
   */
  const chooseSpan = (value: number, toPage = 0) => {
    if (value === span) return;
    const curW = viewRef.current?.clientWidth ?? 0;
    const next = agendaLayout(curW, value);
    // only when the cards change places — 7 days ↔ 2 weeks keeps them where they are
    const moves = next.side !== side || next.stacked !== stacked || next.narrow !== narrow;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    panelsFrom.current =
      moves && !calm
        ? [journalRef.current, todoRef.current].filter((el): el is HTMLDivElement => el !== null).map((el) => [el, el.getBoundingClientRect()])
        : null;
    startMotion(planSize(dayRows, rowsAt(toPage, next.shownDays, next.perRow, next.rowCount), viewportPx));
    setRangeDir(null);
    setSpan(value);
    setPageOffset(toPage);
    try {
      localStorage.setItem(SPAN_KEY, String(value));
    } catch {
      /* preference is best-effort */
    }
  };

  /** What each row renders right now: its resting days, or a motion's strip. */
  const shownRows: string[][] = useMemo(
    () => (motion?.kind === 'slide' ? motion.rows : motion?.kind === 'size' ? motion.rows.map((r) => r.cols.map((c) => c.date)) : dayRows),
    [motion, dayRows],
  );
  const dayIndex = useMemo(() => new Map(days.map((d, i) => [d, i])), [days]);
  const [visFrom, visTo] = useMemo(() => {
    let lo = days[0]!;
    let hi = days.at(-1)!;
    for (const row of shownRows) {
      for (const d of row) {
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
    }
    return [lo, hi] as const;
  }, [days, shownRows]);

  // The journal panel shows today's note by default; a day-header click swaps it
  // to that day and a block click swaps it to the block's tags. todayDate is
  // fixed — independent of the browsed week.
  const todayDate = useMemo(() => bucketDate(now, 0, tz), [now, tz]);
  const journalDay = selectedDay ?? todayDate;

  /**
   * The current time as minutes from the top of the grid, for the now line on
   * today's column — null outside the hours the grid shows.
   */
  const nowMin = useMemo(() => {
    const min = (now - localInstant(todayDate, GRID_START_HOUR, tz)) / MS_PER_MIN;
    return min >= 0 && min <= BODY_MINUTES ? min : null;
  }, [now, todayDate, tz]);

  /**
   * Where the hours open: at OPEN_AT_HOUR, unless today is in view with now off
   * that screen — then with now a third of the way down. Read only when a row
   * first appears with no other to match; after that the scroll is the user's.
   */
  const openTop = useRef<() => number>(() => 0);
  openTop.current = () => {
    const shownHours = viewportPx / hourPx;
    let at = OPEN_AT_HOUR;
    if (nowMin !== null && days.includes(todayDate)) {
      const nowH = nowMin / 60;
      if (nowH < at + 0.5 || nowH > at + shownHours - 1) at = nowH - shownHours / 3;
    }
    return Math.max(0, Math.min(HOURS - shownHours, at)) * hourPx;
  };
  /** …and whether a row at `scrollTop` already shows it: now (today in view), else the morning, with the same margins. */
  const showsDay = useRef<(scrollTop: number) => boolean>(() => false);
  showsDay.current = (scrollTop) => {
    const from = scrollTop / hourPx;
    const shownHours = viewportPx / hourPx;
    const at = nowMin !== null && days.includes(todayDate) ? nowMin / 60 : OPEN_AT_HOUR;
    return at >= from + (at < 0.5 ? 0 : 0.5) && at <= from + shownHours - 1;
  };
  const calSync = useMemo<CalScrollSync>(
    () => ({ all: new Set(), top: () => openTop.current(), shows: (t) => showsDay.current(t), touched: false }),
    [],
  );

  // §7.3/D3: hold the visible week's month(s) — a week can span two, so subscribe
  // BOTH — so the day-header note dots reflect synced notes. Lazy: nothing outside
  // the viewed months ever syncs.
  const months = useMemo(() => [...new Set(days.map((d) => d.slice(0, 7)))], [days]);
  const journal = useJournalMonths(months);
  // Keyed on TEXT, not on row presence: a day whose note is empty is not a day
  // with a note, so it must not wear the marker. (New writes never store a blank
  // note, but rows predating that rule — and a not-yet-synced delete — can be.)
  const noteByDate = useMemo(
    () => new Map(journal.entries.filter((e) => !isJournalContentEmpty(e.content)).map((e) => [e.entry_date, e.content])),
    [journal.entries],
  );

  /** Today's block of a task whose timer is running wears the live dot; its blocks on other days do not. */
  const isLive = (b: AgendaBlock, date: string) =>
    date === todayDate && b.status === 'committed' && b.taskId !== null && running.has(b.taskId);

  /** A day column's width right now, less the block's side margins. */
  function dayColumnWidth(): number {
    const col = calRef.current?.querySelector<HTMLElement>('.px-cal-days > .px-cal-col');
    const w = col ? col.getBoundingClientRect().width - 6 : 0;
    return w >= 40 ? w : GHOST_FALLBACK_W;
  }

  /**
   * A press on something that can be carried onto the week (a placed block, a
   * list row) is held here until it is really a drag: held for HOLD_MS, or
   * moved past LIFT_SLOP. Released before either, it was a click — the item's
   * own onClick opens it, and nothing is picked up or written.
   */
  const press = useRef<{ x: number; y: number; lift: (x: number, y: number) => void } | null>(null);
  const pressTimer = useRef<number | undefined>(undefined);
  /** The latest press became a drag: the click its release may still fire is not a click. */
  const carried = useRef(false);
  const dropPress = () => {
    window.clearTimeout(pressTimer.current);
    press.current = null;
  };
  const liftPress = () => {
    const p = press.current;
    if (!p) return;
    dropPress();
    carried.current = true;
    // from where the press began: the next pointer move brings the ghost to the hand
    p.lift(p.x, p.y);
  };
  const armPress = (e: ReactMouseEvent, lift: (x: number, y: number) => void) => {
    dropPress();
    press.current = { x: e.clientX, y: e.clientY, lift };
    pressTimer.current = window.setTimeout(liftPress, HOLD_MS);
  };
  useEffect(() => {
    const onDown = () => {
      carried.current = false;
    };
    const onMove = (e: MouseEvent) => {
      const p = press.current;
      if (!p) return;
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > LIFT_SLOP) liftPress();
    };
    // capture: a new press forgets the last drag before any handler reads it
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', dropPress);
    return () => {
      dropPress();
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', dropPress);
    };
  }, []); // the handlers only touch refs

  function startTaskDrag(task: SchedulableTask, title: string, x: number, y: number, grey: boolean) {
    const ghostW = dayColumnWidth();
    setDrag({
      taskId: task.id,
      blockKind: 'task',
      durationMs: task.estimateMinutes * MS_PER_MIN,
      valid: validWindowsFor(task, agenda.input),
      title,
      originX: x,
      originY: y,
      grabOffsetMin: task.estimateMinutes / 2, // held by its middle
      ghostW,
      grey,
    });
  }
  // The side list is memoised (a drag re-renders this screen once per snap line):
  // hand it handlers that never change, calling the latest ones.
  const grabLatest = useRef(startTaskDrag);
  grabLatest.current = startTaskDrag;
  const detailLatest = useRef(detail);
  detailLatest.current = detail;
  // an Inbox item has no vision yet, so its block will land grey
  const grabRow = useCallback(
    (t: AgendaTask, e: ReactMouseEvent) =>
      armPress(e, (x, y) => grabLatest.current(t.schedulable, t.task.title, x, y, t.kind === 'activity')),
    [], // armPress only touches refs
  );
  /** A row clicked rather than carried opens the task's details. */
  const openRow = useCallback((t: AgendaTask) => {
    if (carried.current) return;
    detailLatest.current?.open(t.task.id);
  }, []);

  /** Drag lookup over EVERYTHING listed, not just `tasksById` — that map is the
   *  scheduler's view (estimated tasks only), so a block on an estimate-less task
   *  or an Inbox item would otherwise be un-draggable once placed. */
  const schedulableById = useMemo(
    () => new Map(agenda.allTasks.map((t) => [t.task.id, t.schedulable])),
    [agenda.allTasks],
  );

  /** A committed block can be picked up (anchored ones refuse — I7). */
  function canCarry(block: AgendaBlock): boolean {
    if (block.anchored) return false;
    return !(block.blockKind === 'task' && block.taskId !== null && !schedulableById.has(block.taskId));
  }

  function startBlockDrag(block: AgendaBlock, x: number, y: number, blockW: number) {
    const task = block.taskId ? schedulableById.get(block.taskId) : undefined;
    // the block's OWN length: a block resized to 2h stays 2h when moved,
    // rather than snapping back to the task's estimate. An all-day item has no
    // length of its own — carried into the hours it takes the task's estimate.
    const durationMs = block.allDay ? (task?.estimateMinutes ?? 60) * MS_PER_MIN : block.endsAt - block.startsAt;
    setDrag({
      taskId: block.taskId,
      blockKind: block.blockKind,
      blockId: block.id,
      ...(block.allDay ? { allDayDate: bucketDate(block.startsAt, 0, tz) } : {}),
      durationMs,
      valid: task ? validWindowsFor(task, agenda.input) : [],
      title: block.title,
      originX: x,
      originY: y,
      grabOffsetMin: durationMs / MS_PER_MIN / 2, // held by its middle, like a fresh one
      ghostW: blockW >= 40 && !block.allDay ? blockW : dayColumnWidth(),
      grey: !block.justified,
    });
  }

  /** Where the floating block's top-left sits for a pointer at (x, y): centred on it. */
  const ghostAt = (d: DragState, x: number, y: number) =>
    `translate3d(${Math.round(x - d.ghostW / 2)}px, ${Math.round(y - blockPx(d.durationMs, hourPx) / 2)}px, 0)`;

  /**
   * The card that follows the cursor. Positioned IMPERATIVELY on mousemove: the
   * Agenda re-render is heavy (a week of blocks plus two task lists), and doing
   * it per pointer sample would make the drag stutter. React owns whether the
   * card exists; the mouse owns where it is.
   */
  const ghostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: MouseEvent) => {
      const el = ghostRef.current;
      if (!el) return;
      el.style.transform = ghostAt(drag, e.clientX, e.clientY);
    };
    window.addEventListener('mousemove', onMove);
    return () => window.removeEventListener('mousemove', onMove);
  }, [drag, hourPx]);

  /**
   * The hours work may land in, over the DISPLAYED days (pre-merged once so
   * `fitProblems` skips re-sorting/re-merging per block).
   */
  const dayHours = useMemo(
    () =>
      mergeIntervals(
        expandWindows(agenda.input.windows, tz, {
          from: localInstant(visFrom, 0, tz),
          to: localInstant(visTo, 24, tz),
        }),
      ),
    [agenda.input.windows, tz, visFrom, visTo],
  );

  /** Only timed blocks overlapping the currently displayed date range need clash + lane layout. */
  const visibleTimedBlocks = useMemo(() => {
    const rangeStart = localInstant(visFrom, 0, tz);
    const rangeEnd = localInstant(visTo, 24, tz);
    return timedBlocks.filter((b) => b.endsAt > rangeStart && b.startsAt < rangeEnd);
  }, [timedBlocks, visFrom, visTo, tz]);

  /** Only committed timeblocks marked as blocking (`blocksOthers`) count as busy/occupied. */
  const blockingSpans = useMemo(
    () =>
      visibleTimedBlocks
        .filter((b) => b.status === 'committed' && b.blocksOthers)
        .map((b) => ({ id: b.id, start: b.startsAt, end: b.endsAt })),
    [visibleTimedBlocks],
  );

  /**
   * §I7-adjacent: a drop is no longer refused, so what used to be an invalid
   * region is now merely a clash — computed once per visible block and worn as a
   * caution glyph. Only timeblocks with `blocksOthers` create overlap clashes;
   * non-task timeblocks and breaks are not restricted to task scheduling hours.
   */
  const problemsByBlock = useMemo(() => {
    const map = new Map<string, FitProblem[]>();
    const committedSpans = visibleTimedBlocks
      .filter((b) => b.status === 'committed')
      .map((b) => ({ id: b.id, start: b.startsAt, end: b.endsAt }));
    for (const b of visibleTimedBlocks) {
      const others = (b.blocksOthers ? committedSpans : blockingSpans).filter((s) => s.id !== b.id);
      const hours = b.blockKind === 'task' ? dayHours : [];
      map.set(b.id, fitProblems({ start: b.startsAt, end: b.endsAt }, others, hours, true));
    }
    return map;
  }, [visibleTimedBlocks, blockingSpans, dayHours]);

  /**
   * Overlapping blocks share the column instead of hiding one another. So do the
   * running sessions, and any logged entry that ran alongside one (split focus),
   * which the session would otherwise cover.
   */
  const lanes = useMemo(() => {
    const beside = liveSessions.length > 0
      ? agenda.entries.filter((e) => liveSessions.some((s) => e.startsAt < s.endsAt && s.startsAt < e.endsAt))
      : EMPTY_ENTRIES;
    return laneLayout([...visibleTimedBlocks, ...liveSessions, ...beside].map((b) => ({ id: b.id, start: b.startsAt, end: b.endsAt })));
  }, [visibleTimedBlocks, liveSessions, agenda.entries]);

  /**
   * Where the dragged item actually fits, per day column, as one merged shape
   * per continuous stretch. Recomputed once per drag (the drag object's
   * identity is stable through the pointer's travel), not per pointer sample.
   */
  const fitRegions = useMemo(
    () => (drag ? days.map((d) => regionsInDay(drag.valid, localInstant(d, GRID_START_HOUR, tz), BODY_MINUTES)) : null),
    [drag, days, tz],
  );
  /** …and the rest of each day: where it does not fit, drawn as stripes. */
  const blockedRegions = useMemo(() => fitRegions?.map((r) => blockedInDay(r, BODY_MINUTES)) ?? null, [fitRegions]);

  /**
   * Pointer → the snapped start it means, as minutes from the top of the grid.
   * The last snap line is left clear of the grid's end so the last slot of the
   * day is always reachable; an item longer than the room left simply overhangs
   * the bottom, exactly as an equivalent block would.
   */
  const minutesAt = (clientY: number, rectTop: number, d: DragState): number =>
    snapMinutes(pointerMinutes(clientY, rectTop, hourPx, d.grabOffsetMin), snap, BODY_MINUTES - snap);

  /** Minutes from the top of the grid → the instant that reads as on `date`. */
  const instantAt = (date: string, minutes: number): Instant => localInstant(date, GRID_START_HOUR, tz, minutes);

  /**
   * What would be wrong with dropping the held item at `start` — the same
   * question `problemsByBlock` asks of a block that has already landed, so the
   * outline's warning and the block's caution always agree. A block being MOVED
   * does not collide with the copy of itself it is about to leave behind.
   */
  const problemsAt = (start: Instant, d: DragState): FitProblem[] =>
    fitProblems(
      { start, end: start + d.durationMs },
      blockingSpans.filter((s) => s.id !== d.blockId),
      d.blockKind === 'task' ? dayHours : [],
      true,
    );

  /** A drop is never refused (§12.2): anywhere is allowed, a clash is flagged. */
  async function dropAt(cellStart: Instant, clientX: number, clientY: number) {
    const d = dragRef.current;
    if (!d) return;
    // A placed block picked up and let go where it was lifted has not moved:
    // nothing is written. (A plain click never gets this far — see armPress.)
    if (d.blockId && Math.abs(clientX - d.originX) <= CLICK_SLOP && Math.abs(clientY - d.originY) <= CLICK_SLOP) {
      setDrag(null);
      clearPreview();
      return;
    }
    const startsAt = epochMillisToIso(cellStart);
    const endsAt = epochMillisToIso(asEpochMillis(cellStart + d.durationMs));
    // an all-day item carried into the hours becomes a timed block
    if (d.blockId && d.allDayDate !== undefined) await commands.moveBlock(d.blockId, startsAt, endsAt, false);
    else if (d.blockId) await commands.moveBlock(d.blockId, startsAt, endsAt);
    else if (d.taskId) await commands.createBlock({ taskId: d.taskId, startsAt, endsAt });
    setDrag(null);
    clearPreview();
  }

  /**
   * A drop on a day's header: the task (or block) is scheduled for that whole
   * day, as a calendar's all-day item — its day's local midnight to the next.
   */
  async function dropAllDay(date: string) {
    const d = dragRef.current;
    if (!d) return;
    setDrag(null);
    clearPreview();
    if (d.blockId && d.allDayDate === date) return; // let go where it already was
    const startsAt = epochMillisToIso(localInstant(date, 0, tz));
    const endsAt = epochMillisToIso(localInstant(addDays(date, 1), 0, tz));
    if (d.blockId) await commands.moveBlock(d.blockId, startsAt, endsAt, true);
    else if (d.taskId) await commands.createBlock({ taskId: d.taskId, startsAt, endsAt, allDay: true });
  }

  // --- a new timeblock, drawn straight onto an empty slot or opened via toolbar -
  const INITIAL_DRAFT_FIELDS: CreateDraftFields = {
    title: '',
    isTask: true,
    blocksOthers: false,
    anchored: false,
    note: '',
    linkedTaskId: null,
    allDay: false,
  };
  const [draft, setDraftState] = useState<DraftSlot | null>(null);
  const [draftFields, setDraftFieldsState] = useState<CreateDraftFields>(INITIAL_DRAFT_FIELDS);
  // Refs mirror the state so commit/cancel are idempotent: Enter commits, and
  // the field's blur as it unmounts must not commit a second time.
  const draftRef = useRef<DraftSlot | null>(null);
  const draftFieldsRef = useRef<CreateDraftFields>(INITIAL_DRAFT_FIELDS);
  const createCardRef = useRef<HTMLDivElement | null>(null);
  const setDraft = (next: DraftSlot | null) => {
    draftRef.current = next;
    setDraftState(next);
  };
  const setDraftFields = (next: CreateDraftFields) => {
    draftFieldsRef.current = next;
    setDraftFieldsState(next);
  };
  const patchDraftFields = (patch: Partial<CreateDraftFields>) => {
    setDraftFields({ ...draftFieldsRef.current, ...patch });
  };
  /** Where the press began, for the sizing drag. */
  const draftPress = useRef<{ anchorMin: number; bodyTop: number; startY: number; moved: boolean } | null>(null);

  /** Inbox order: a task made on the calendar goes to the end of the Inbox. */
  const lastInboxSort = useMemo(() => {
    let last: string | null = null;
    for (const t of agenda.allTasks) {
      const s = t.kind === 'activity' ? t.task.sort_order : undefined;
      if (typeof s === 'string' && (last === null || s > last)) last = s;
    }
    return last;
  }, [agenda.allTasks]);

  /** Make the drafted timeblock (scheduled task or non-task timeblock / blocked-off time). */
  async function commitDraft() {
    const d = draftRef.current;
    const f = draftFieldsRef.current;
    setDraft(null);
    setDraftFields(INITIAL_DRAFT_FIELDS);
    if (!d || d.phase !== 'naming') return;
    // all day: the drafted day's local midnight → the next, in the header lane
    const startsAt = epochMillisToIso(f.allDay ? localInstant(d.date, 0, tz) : instantAt(d.date, d.startMin));
    const endsAt = epochMillisToIso(f.allDay ? localInstant(addDays(d.date, 1), 0, tz) : instantAt(d.date, d.endMin));
    const allDay = f.allDay ? { allDay: true } : {};
    const anchorType = f.anchored ? ('both' as const) : undefined;
    const trimmedNote = f.note.trim();

    if (f.isTask) {
      if (f.linkedTaskId) {
        await commands.createBlock({
          taskId: f.linkedTaskId,
          startsAt,
          endsAt,
          ...(anchorType ? { anchorType } : {}),
          ...(f.blocksOthers ? { blocksOthers: true } : {}),
          ...(trimmedNote ? { note: trimmedNote } : {}),
          ...allDay,
        });
        return;
      }
      const title = f.title.trim();
      if (title === '') return;
      const sortOrder = lastInboxSort === null ? initialSortOrder() : sortOrderBetween(lastInboxSort, null);
      const taskId = await commands.createActivity({ title, sortOrder });
      await commands.createBlock({
        taskId,
        startsAt,
        endsAt,
        ...(anchorType ? { anchorType } : {}),
        ...(f.blocksOthers ? { blocksOthers: true } : {}),
        ...(trimmedNote ? { note: trimmedNote } : {}),
        ...allDay,
      });
      return;
    }

    const title = f.title.trim();
    if (title === '') return;
    await commands.createBlock({
      taskId: null,
      blockKind: 'timeblock',
      title,
      startsAt,
      endsAt,
      ...(anchorType ? { anchorType } : {}),
      blocksOthers: f.blocksOthers,
      ...(trimmedNote ? { note: trimmedNote } : {}),
      ...allDay,
    });
  }

  function cancelDraft() {
    setDraft(null);
    setDraftFields(INITIAL_DRAFT_FIELDS);
  }

  /**
   * One thing on the grid is selected at a time: picking a placed block closes
   * a new item still being named — kept if it was given a title (as a fresh
   * press on the grid keeps it), dropped if it is still empty.
   */
  function settleDraft() {
    if (draftRef.current?.phase === 'naming') void commitDraft();
  }

  function selectBlock(blockId: string) {
    settleDraft();
    setSelectedBlockId(blockId);
    setSelectedDay(null);
  }

  /** One-click shortcut in the toolbar to create Blocked-off time with a reason. */
  function openBlockOffDraft() {
    const todayDate = bucketDate(now, 0, tz);
    const col = Math.max(0, days.indexOf(todayDate));
    const date = days[col] ?? todayDate;
    const nowMin = Math.round((now - localInstant(date, GRID_START_HOUR, tz)) / MS_PER_MIN);
    const startMin = Math.max(8 * 60, Math.min(BODY_MINUTES - 60, Math.ceil(Math.max(0, nowMin) / snap) * snap));
    setSelectedBlockId(null);
    setDraftFields({ ...INITIAL_DRAFT_FIELDS, isTask: false, blocksOthers: true });
    setDraft({ col, date, startMin, endMin: startMin + 60, phase: 'naming' });
  }

  /**
   * A press on EMPTY grid (the column itself, an hour line, or the faint logged
   * history) starts a draft at the snap line above the pointer. Anything placed
   * there — a block, its grips, the draft's own field — keeps its own press.
   */
  function startDraft(e: ReactMouseEvent<HTMLDivElement>, col: number, date: string) {
    if (e.button !== 0 || drag || resize) return;
    const t = e.target as HTMLElement;
    const empty = t === e.currentTarget || t.classList.contains('px-cal-line') || t.closest('.px-cal-entry:not(.px-cal-entry--live)') !== null;
    if (!empty) return;
    e.preventDefault(); // no text selection while sizing — and focus stays put, so…
    settleDraft(); // …a draft being named is kept, not dropped
    const bodyTop = e.currentTarget.getBoundingClientRect().top;
    const raw = ((e.clientY - bodyTop) / hourPx) * 60;
    const startMin = Math.min(BODY_MINUTES - snap, Math.max(0, Math.floor(raw / snap) * snap));
    draftPress.current = { anchorMin: startMin, bodyTop, startY: e.clientY, moved: false };
    setSelectedBlockId(null);
    setDraft({ col, date, startMin, endMin: startMin + snap, phase: 'sizing' });
  }

  // While the press is held, dragging stretches the draft (up or down from where
  // it began); letting go opens the title field. A plain click proposes an hour.
  const sizing = draft?.phase === 'sizing';
  useEffect(() => {
    if (!sizing) return;
    const onMove = (e: MouseEvent) => {
      const p = draftPress.current;
      const d = draftRef.current;
      if (!p || !d) return;
      if (!p.moved && Math.abs(e.clientY - p.startY) <= CLICK_SLOP) return;
      p.moved = true;
      const raw = ((e.clientY - p.bodyTop) / hourPx) * 60;
      const [startMin, endMin] =
        raw >= p.anchorMin
          ? [p.anchorMin, Math.min(BODY_MINUTES, Math.max(p.anchorMin + snap, Math.ceil(raw / snap) * snap))]
          : [Math.max(0, Math.floor(raw / snap) * snap), p.anchorMin + snap];
      if (startMin !== d.startMin || endMin !== d.endMin) setDraft({ ...d, startMin, endMin });
    };
    const onUp = () => {
      const p = draftPress.current;
      const d = draftRef.current;
      draftPress.current = null;
      if (!d) return;
      const endMin = p?.moved ? d.endMin : Math.min(BODY_MINUTES, d.startMin + CLICK_MINUTES);
      setDraft({ ...d, endMin, phase: 'naming' });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [sizing, snap, hourPx]);

  /**
   * The slot the held item would snap onto right now (null while the pointer is
   * off the week): its times and any clash, shown on the floating block and the
   * outline alike, so the two always agree.
   */
  const held = useMemo<HeldPreview | null>(() => {
    const date = previewCol === null ? undefined : days[previewCol];
    if (!drag || date === undefined || previewMin === null) return null;
    const problems = problemsAt(instantAt(date, previewMin), drag);
    const durMin = drag.durationMs / MS_PER_MIN;
    return {
      problems,
      clash: conflictMessage(problems),
      label: `${fmtGridClock(GRID_START_HOUR, previewMin)} – ${fmtGridClock(GRID_START_HOUR, previewMin + durMin)}`,
    };
  }, [drag, previewCol, previewMin, days, blockingSpans, dayHours, tz]);

  const colActionsRef = useRef<DayColActions>(null as unknown as DayColActions);
  colActionsRef.current = {
    startDraft,
    settleDraft,
    canCarry,
    armPress,
    startBlockDrag,
    selectBlock,
    openTask: (taskId: string) => detail?.open(taskId),
    commands,
    startResize: (b, date, bodyTop, originY) => {
      setResize({ blockId: b.id, startInstant: b.startsAt, originEnd: b.endsAt, date, bodyTop, originY });
      setResizeEnd(b.endsAt);
    },
    patchDraftFields,
    updateDraftTimes: (d, nextStart, nextEnd) => {
      setDraft({
        ...d,
        startMin: Math.max(0, nextStart - GRID_START_HOUR * 60),
        endMin: Math.min(DAY_END_MINUTES, nextEnd - GRID_START_HOUR * 60),
      });
    },
    commitDraft: () => void commitDraft(),
    cancelDraft,
    onDropMove: (col, clientY, rectTop) => {
      const d = dragRef.current;
      if (!d) return;
      const min = minutesAt(clientY, rectTop, d);
      setPreviewCol(col);
      setPreviewMin(min);
    },
    onDropLeave: (col) => setPreviewCol((c) => (c === col ? null : c)),
    onDropUp: (date, clientX, clientY, rectTop) => {
      const d = dragRef.current;
      if (!d) return;
      const min = minutesAt(clientY, rectTop, d);
      void dropAt(instantAt(date, min), clientX, clientY);
    },
    carried,
  };

  return (
    <section className="px-agenda-view" ref={viewRef as RefObject<HTMLElement>}>
      <PageHead>
        <h1>{tr('Agenda')}</h1>
        {/* The label's shape is a Settings preference; the days it names are not. */}
        {(() => {
          const from = days[0] ?? '';
          const to = days.at(-1) ?? '';
          const range = formatAgendaRange(from, to, rangeFormat, weekFormat);
          const weekRange = formatWeekRange(from, to, weekFormat);
          return (
            <>
              <span key={range} className={`px-page-sub px-ag-range${rangeDir ? ` px-ag-range--${rangeDir}` : ''}`} data-testid="week-range">
                {range}
              </span>
              {weekRange && rangeFormat !== 'week' && (
                <span key={weekRange} className={`px-tag px-tag--grey px-ag-week${rangeDir ? ` px-ag-range--${rangeDir}` : ''}`} data-testid="agenda-week">
                  {weekRange}
                </span>
              )}
            </>
          );
        })()}
        {shownDays < span && (
          <span className="px-page-sub" data-testid="span-capped">showing {shownDays} of {span} — widen the window for more</span>
        )}
        <PageActions>
          <div className="px-seg" role="group" aria-label="days shown" data-testid="span-picker">
            {DAY_SPANS.map((s) => (
              <button
                key={s.value}
                className={`px-seg-btn${span === s.value ? ' px-seg-btn--on' : ''}`}
                data-testid={`span-${s.value}`}
                aria-pressed={span === s.value}
                title={s.label}
                onClick={() => chooseSpan(s.value)}
              >
                {s.short}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="px-btn"
            data-testid="agenda-block-time"
            title="Block off time with a reason"
            onClick={openBlockOffDraft}
          >
            <Ic name="plus" /> Block off time
          </button>
          <button className="px-btn px-btn--icon" data-testid="week-prev" aria-label="previous period" onClick={() => goToPage(pageOffset - 1)}><Ic name="chevl" /></button>
          <button className="px-btn" data-testid="week-today" onClick={() => goToPage(0)}>Today</button>
          <button className="px-btn px-btn--icon" data-testid="week-next" aria-label="next period" onClick={() => goToPage(pageOffset + 1)}><Ic name="chevr" /></button>
        </PageActions>
      </PageHead>

      <div
        className={`px-agenda${stacked ? ' px-agenda--stack' : ''}${narrow ? ' px-agenda--narrow' : ''}${side ? ' px-agenda--side' : ''}`}
        data-testid="agenda-layout"
        data-layout={stacked ? (narrow ? 'narrow' : 'stack') : side ? 'side' : 'cols'}
        data-hour-px={hourPx}
        style={{ '--px-cal-h': `${calHeight}px`, ...(drag || resize || sizing ? { userSelect: 'none' } : null) } as CSSProperties}
      >
        {/* the task list (left; top-left in the week views): its title picks which list — every row drags onto the week */}
        <div className="px-agenda-todo" ref={todoRef}>
          <AgendaTaskList
            rowCap={stacked ? undefined : listRowsBeside(calHeight, side)}
            todo={agenda.todo}
            all={agenda.allTasks}
            now={now}
            hydrated={hydrated}
            running={running}
            draggingId={drag?.taskId ?? undefined}
            onGrab={grabRow}
            onOpen={openRow}
          />
          {/* a clicked block's details lie over the list, not the note: the
              day's note stays readable beside the block being looked at */}
          {selectedBlock && (
            <TimeblockEditCard
              block={selectedBlock}
              allTasks={agenda.allTasks}
              commands={commands}
              dateOf={(inst) => bucketDate(inst, 0, tz)}
              minutesOf={(inst) => Math.round((inst - localInstant(bucketDate(inst, 0, tz), 0, tz)) / MS_PER_MIN)}
              toIso={(date, mins) => epochMillisToIso(localInstant(date, 0, tz, mins))}
              dayBounds={(date) => ({ startsAt: epochMillisToIso(localInstant(date, 0, tz)), endsAt: epochMillisToIso(localInstant(addDays(date, 1), 0, tz)) })}
              onOpenTask={(taskId) => detail?.open(taskId)}
              onClose={() => setSelectedBlockId(null)}
            >
              <BlockTagsPanel blockId={selectedBlock.id} ctx={ctx} />
            </TimeblockEditCard>
          )}
        </div>

        <div className="px-agenda-cal" ref={calRef}>
        {/* one grid per row — a span over a week wraps, and a narrow window
            simply gets fewer columns rather than a sideways scrollbar. */}
        <div className="px-cal-rows" style={{ '--px-view': `${viewportPx}px` } as CSSProperties}>
        {shownRows.map((rowDays, r) => {
        // A day of the resting page has its index; a day only passing through a
        // motion has none — it wears no test ids and takes no drop.
        const stripStyle = { '--px-days': rowDays.length, '--px-per': motion?.kind === 'slide' ? motion.perRow : rowDays.length } as CSSProperties;
        const stripClass = `px-cal-days${motion?.kind === 'slide' ? ' px-cal-days--moving' : ''}`;
        const colClass = (date: string) => `px-cal-col${selectedDay === date ? ' px-cal-col--sel' : ''}${date === todayDate ? ' px-cal-col--today' : ''}`;
        return (
        <div key={r} className="px-cal-grid" data-testid={`cal-row-${r}`}>
          {/* the day headers stay put; only the hours under them scroll */}
          <div className="px-cal-corner px-cal-corner--head" />
          <div className={`${stripClass} px-cal-days--head${drag ? ' px-cal-days--dropping' : ''}`} data-row={r} style={stripStyle}>
          {rowDays.map((date) => {
            const col = dayIndex.get(date) ?? -1;
            const tid = (id: string) => (col >= 0 ? id : undefined);
            const allDay = allDayByDate.get(date) ?? [];
            // three thin items at most, then how many more there are; opened, all of them
            const allDayShown = allDayOpen ? allDay : allDay.slice(0, ALL_DAY_MAX_ROWS);
            const allDayHidden = allDay.length - allDayShown.length;
            return (
            <div
              key={date}
              className={colClass(date)}
              // the whole header takes a drop: the task becomes the day's all-day item
              onMouseUp={drag && col >= 0 ? () => void dropAllDay(date) : undefined}
            >
              <div
                className={`px-cal-col-head${selectedDay === date ? ' px-cal-col-head--sel' : ''}${date === todayDate ? ' px-cal-col-head--today' : ''}`}
                aria-current={date === todayDate ? 'date' : undefined}
                data-testid={tid(`day-head-${col}`)}
                role="button"
                tabIndex={0}
                title={`${noteByDate.has(date) ? truncatePlain(noteByDate.get(date)!, 80) : 'Add a note for this day'}${span > 1 ? '\nDouble-click to open this day on its own' : ''}`}
                onClick={() => {
                  setSelectedDay(date);
                  setSelectedBlockId(null);
                }}
                // …and a double-click opens that day on its own (the 1-day view,
                // paged to it); its first click has already picked its note
                onDoubleClick={() => {
                  if (col >= 0) chooseSpan(1, daysBetween(todayDate, date));
                }}
              >
                {date === todayDate && <span className="px-cal-today-dot" data-testid={tid('today-dot')} aria-label="today" role="img" />}
                {DAY_LABEL[new Date(`${date}T00:00:00Z`).getUTCDay()]} {date.slice(8)}
                {/* testid keeps the `note-dot-` name the specs already address it by. */}
                {noteByDate.has(date) && (
                  <span className="px-note-ic" data-testid={tid(`note-dot-${date}`)} role="img" aria-label="has note">
                    <Ic name="note" />
                  </span>
                )}
              </div>
              {/* the day's all-day items, a calendar's all-day lane */}
              <div className="px-cal-allday" data-testid={tid(`allday-${col}`)} style={{ height: allDayPx }}>
                {allDayShown.map((b) => (
                  <div
                    key={b.id}
                    className={[
                      'px-cal-allday-item',
                      !b.justified ? 'px-cal-allday-item--unjustified' : '',
                      b.blockKind === 'timeblock' ? 'px-cal-allday-item--timeblock' : '',
                      b.status === 'suggested' ? 'px-cal-allday-item--suggested' : '',
                      b.id === selectedBlockId ? 'px-cal-allday-item--sel' : '',
                    ].filter(Boolean).join(' ')}
                    data-testid={tid(`allday-block-${b.id}`)}
                    role="button"
                    tabIndex={0}
                    title={`${b.title} · all day`}
                    style={{ cursor: b.anchored ? 'pointer' : 'grab' }}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      settleDraft();
                      if (b.status !== 'committed' || !canCarry(b)) return;
                      e.preventDefault();
                      // held (or clearly dragged) to carry it; a click opens it
                      armPress(e, (x, y) => startBlockDrag(b, x, y, 0));
                    }}
                    onClick={() => {
                      if (carried.current) return;
                      selectBlock(b.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectBlock(b.id);
                      }
                    }}
                  >
                    {b.anchored && <span aria-label="anchored">🔒 </span>}
                    <RunningDot running={isLive(b, date)} />
                    {b.title}
                  </div>
                ))}
                {allDay.length > ALL_DAY_MAX_ROWS && (
                  <button
                    type="button"
                    className="px-cal-allday-more"
                    data-testid={tid(`allday-more-${col}`)}
                    aria-expanded={allDayOpen}
                    title={allDayOpen ? 'Show three all-day items a day' : `Show this day's other ${allDayHidden} all-day item${allDayHidden === 1 ? '' : 's'}`}
                    onClick={() => setAllDayOpen((o) => !o)}
                  >
                    {allDayOpen ? 'less' : `${allDayHidden}+`}
                  </button>
                )}
              </div>
            </div>
            );
          })}
          </div>

          <CalScroll height={viewportPx} sync={calSync} spanChange={motion?.kind === 'size'} testId={`cal-scroll-${r}`}>
          <div className="px-cal-body-row">
          <div className="px-cal-gutter" style={{ height: bodyHeight }}>
            {/* from 1am: midnight's label would sit on the very top edge */}
            {GUTTER_HOURS.map((i) => (
              <div key={i} className="px-cal-hour-label" style={{ top: (i + 1) * hourPx }}>{fmtHour(GRID_START_HOUR + i + 1)}</div>
            ))}
          </div>

          <div className={stripClass} data-row={r} style={stripStyle}>
          {rowDays.map((date) => {
            const col = dayIndex.get(date) ?? -1;
            const live = col >= 0;
            const colBlocks = blocksByDate.get(date) ?? EMPTY_BLOCKS;
            const colEntries = entriesByDate.get(date) ?? EMPTY_ENTRIES;
            const hasPreview = drag !== null && previewCol === col && previewMin !== null;
            const colSelectedBlock = selectedBlockId !== null && colBlocks.some((b) => b.id === selectedBlockId) ? selectedBlockId : null;
            const colResizingBlock = resize !== null && resize.date === date ? resize.blockId : null;
            const colDraft = draft !== null && draft.col === col ? draft : null;
            return (
              <AgendaDayBody
                key={date}
                date={date}
                col={col}
                live={live}
                selected={selectedDay === date}
                isToday={date === todayDate}
                nowMin={date === todayDate ? nowMin : null}
                tz={tz}
                hourPx={hourPx}
                bodyHeight={bodyHeight}
                daysCount={days.length}
                entries={colEntries}
                blocks={colBlocks}
                liveSessions={liveSessions}
                problemsByBlock={problemsByBlock}
                lanes={lanes}
                running={running}
                selectedBlockId={colSelectedBlock}
                resizingBlockId={colResizingBlock}
                resizeEnd={colResizingBlock ? resizeEnd : null}
                draft={colDraft}
                draftFields={colDraft ? draftFields : null}
                todo={agenda.todo}
                createCardRef={createCardRef}
                dragActive={drag !== null}
                dragDurationMs={drag?.durationMs ?? 0}
                blockedRegions={(live && blockedRegions?.[col]) || EMPTY_REGIONS}
                previewMin={hasPreview ? previewMin : null}
                held={hasPreview ? held : null}
                busyTitle={!live || drag !== null || resize !== null || draft !== null}
                actionsRef={colActionsRef}
              />
            );
          })}
          </div>
          </div>
          </CalScroll>
        </div>
        );
        })}
        </div>
      </div>

        {/* the day's note (right). The note alone — the day's clocked log is
            the Journal tab's; a clicked block's details lie over the LIST — and
            in the week views it is the lower half of the left column, under the
            list, scrolling in its card. */}
        <div className="px-agenda-journal" ref={journalRef}>
          {/* key by day so the editor re-initializes per day (J4/D3); defaults to today.
              `lock`: just the lock/pencil toggle here — managing the note
              (export, delete) belongs to the Journal screen. NoteSwap holds the
              outgoing day on screen long enough to fade it out.
              The formatting buttons and the lock show only while the card is
              hovered or written in (theme.css, "the Agenda's note at rest"). */}
          <AgendaJournal date={journalDay} ctx={ctx} />
        </div>
      </div>

      {/* The grabbed item as the block it will become — a day column wide, its
          length tall, drawn a little larger and see-through — centred on the
          cursor until it is dropped; over the week it says when it would land.
          `pointer-events: none` is load-bearing: without it the block sits under
          the pointer and eats the mouseup the calendar needs to receive the drop. */}
      {drag && (
        <div
          ref={ghostRef}
          className={`px-drag-ghost${drag.grey ? ' px-drag-ghost--grey' : ''}${held?.clash ? ' px-drag-ghost--clash' : ''}`}
          data-testid="drag-ghost"
          aria-hidden="true"
          style={{
            width: drag.ghostW,
            height: blockPx(drag.durationMs, hourPx),
            transform: ghostAt(drag, drag.originX, drag.originY),
          }}
        >
          <div className="px-drag-ghost-block">
            {held && (
              <span className="px-drag-ghost-time" data-testid="drag-ghost-time">
                {held.clash && <Ic name="alert" className="px-drag-ghost-warn" title={held.clash} />}
                {held.label}
              </span>
            )}
            <span className="px-drag-ghost-title">{drag.title}</span>
            {!held && <span className="px-drag-ghost-dur">{fmtGhostLength(drag.durationMs)}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
