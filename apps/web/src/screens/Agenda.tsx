/**
 * Agenda (§12.2, §10 client mode): a day rail on the LEFT and one calendar sheet
 * beside it, running to the foot of the page. Day · Next 4 · Week · Month pick
 * what the sheet shows; the arrows page through them (Next 4: from today, four
 * at a time).
 *
 * The rail (components/AgendaRail.tsx) is the selected day — today unless a day
 * was picked: its load as a filling pentagon, what is on now or next, the day in
 * order with its free gaps (each with a Fill), and the day's note (the writing
 * field alone; its day log belongs to the Journal tab).
 *
 * The tasks to schedule are no column of their own: a To schedule button at
 * the foot of the rail slides the list (components/AgendaTaskList.tsx) up OVER
 * the rail — one limited, scrolling list whose title is a dropdown of which tasks
 * it shows (To schedule, Available now, All tasks, Unassigned or one project's).
 * It stays up while tasks are carried onto the calendar, so several can be
 * placed in a row. A gap's Fill brings it up with only the tasks that fit lit;
 * a click on one puts it in the gap, and the list slides away to the day again.
 *
 * The week sheet keeps the grid it always had: the hours scroll in a window with
 * glass ends (CalScroll), the now line is led by the pentagon mark, blocks wear
 * their vision's colour. The month (components/AgendaMonth.tsx) tints each day
 * by how full it is.
 *
 * List rows are hairline-separated, each with a three-dot grip at its
 * trailing edge to say it picks up. Every row drags onto the week: while dragging,
 * the valid time windows (core `validWindowsFor`, greedy mode) light up and
 * everything else dims; dropping in a valid slot creates a committed block.
 * Committed blocks drag to move; anchored blocks show a lock and refuse the drag
 * (I7). Suggested blocks render dashed with accept/reject (§2.6); blocks whose
 * ancestry reaches no vision render dark grey (§12.2); past time_entries are a
 * faint history layer, and each running timer is a blue entry growing down to
 * the now line, led by the pulsing live dot — as is today's block of its task.
 * A task's block wears its check in the corner (components/BlockCheck.tsx), shown as
 * the pointer comes near (near-block.ts): one click completes it where it stands,
 * faded and with its pentagon green.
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
 *
 * Focus time (the header's button) is one timeblock that holds up to five tasks
 * (components/FocusPool.tsx): it goes in the first free hour, its card opens on the
 * search for its tasks, and they count as scheduled for as long as it holds them.
 *
 * Saved plans are one step behind the calendar (agenda-planner.tsx): the Plan
 * button, P or a pinch out shrinks the sheet to a card among its alternates.
 * Inside one of those the sheet draws the plan's times instead of the calendar's,
 * and what is dragged there changes the plan, not the calendar.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';

import {
  addDays,
  allDayDates,
  ancestorsOf,
  asEpochMillis,
  bucketDate,
  daysBetween,
  epochMillisToIso,
  expandWindows,
  initialSortOrder,
  isoToEpochMillis,
  localInstant,
  reservedSpans,
  sortOrderBetween,
  validWindowsFor,
  type BlockKind,
  type Instant,
  type Interval,
  type Node,
  type SchedulerInput,
} from '@prisms/core';
import {
  Ic,
  isJournalContentEmpty,
  useAgenda,
  useBlockedTasks,
  useBlockTags,
  useCommands,
  useIsHydrated,
  useJournalMonths,
  useNodeTree,
  usePromoteTargets,
  useRunningTimers,
  useTagCatalog,
  useUserSettings,
  type AgendaBlock,
  type AgendaEntry,
  type AgendaTask,
  type BlockTagView,
  type CommandContext,
  type PrismsCommands,
  visionHex,
} from '@prisms/ui';
import { PageActions, PageHead } from '../components/PageHead';

import { addMonths, allDayRows, allDayRun, allDaySlot, dayLoad, daySpanText, firstFreeStart, fmtDuration, freeAllDayRow, freeGaps, isBlockedOff, MONTHS_SHORT, monthWeeks, weekdayLabels, weekdayOf, weekStartOf, type AllDaySlot, type DayLoad } from '../agenda-days';
import { edgeScroller } from '../agenda-edge-scroll';
import { useAgendaPlanner, type PlanMarks } from '../agenda-planner';
import { blockAgain } from '../block-again';
import { blockedInDay, conflictMessage, fitProblems, laneLayout, mergeIntervals, regionsInDay, type DayRegion, type FitProblem, type Lane } from '../agenda-fit';
import { AGENDA_VIEWS, agendaLayout, fitHourPx, fitViewportPx, focusLines, HOUR_PX, itemTextFit, MAX_HOUR_PX, viewDays, viewFromStored, type AgendaView } from '../agenda-layout';
import { planSize, planSlide, useCalMotion } from '../agenda-motion';
import { monthStrip, paintDays, paintMonth, usePagePan } from '../agenda-pan';
import { formatAgendaRange, useRangeFormatPref } from '../agenda-range';
import { fmtGridClock, pointerMinutes, snapMinutes, useSnapPref } from '../agenda-snap';
import { AGENDA_VIEW_KEY } from '../agenda-view-key';
import { useClockFormatPref, type ClockFormat } from '../clock-format';
import { formatWeekRange, useWeekFormatPref } from '../week-format';
import { breakTakenText } from '../break';
import { focusCount, FOCUS_TITLE, isFocus, MAX_FOCUS_TASKS, runsIn } from '../focus-session';
import { AgendaMonth, type MonthDay } from '../components/AgendaMonth';
import { BehindButton, PlanBar, PlanBlockCard, PlanButton, PlanChanges, PlansOverview } from '../components/AgendaPlans';
import { unfoldSwap } from '../components/agendaUnfold';
import { AgendaRail, LoadPentagon, loadText, makeClockOf, type RailGap } from '../components/AgendaRail';
import { AgendaTaskList } from '../components/AgendaTaskList';
import { BlockCheck } from '../components/BlockCheck';
import { CheckFace } from '../components/CheckFace';
import { CompleteInboxDialog } from '../components/CompleteInbox';
import { DayJournalPanel } from '../components/DayJournal';
import { FocusBlockPool } from '../components/FocusPool';
import { projectVisionHex } from '../components/ProjectDot';
import { AgendaEventColor, AgendaTaskColor, NO_VISION_HEX } from '../components/AgendaTaskColor';
import { agendaHexOf, blockColorOf, blockHexOf } from '../agenda-color';
import { RunningDot, useRunningTaskIds } from '../components/RunningDot';
import { NoteSwap } from '../components/NoteSwap';
import { PENTAGON_INRADIUS, PENTAGON_VERTICES, PENTAGON_WIDTH } from '../components/pentagon';
import { useOptionalTaskDetail } from '../components/TaskDetail';
import { useOptionalTimers } from '../components/Timers';
import { TimeblockCreateCard, TimeblockEditCard, type CreateDraftFields } from '../components/TimeblockCard';
import { GlassToast, type GlassToastAction } from '../components/GlassToast';
import { useNewProject } from '../components/useNewProject';
import { Unfold } from '../components/Unfold';
import { useScrollFade } from '../components/useScrollFade';
import { usePersistedText } from '../drafts';
import { attachGlassEdges } from '../glass-edges';
import { useProjectPickGroups } from '../project-pick-groups';
import { useMeasuredLayout } from '../use-measured-width';
import { trackNear } from '../near-block';
import { tr } from '../terms';

// The whole day: the grid scrolls (CalScroll) rather than leaving hours out.
const GRID_START_HOUR = 0;
const GRID_END_HOUR = 24;
const HOURS = GRID_END_HOUR - GRID_START_HOUR;
const HOUR_INDICES = Array.from({ length: HOURS }, (_, i) => i);
const GUTTER_HOURS = Array.from({ length: HOURS - 1 }, (_, i) => i);
const EMPTY_ENTRIES: readonly AgendaEntry[] = [];
const EMPTY_BLOCKS: readonly AgendaBlock[] = [];
const EMPTY_SLOTS: never[] = [];
const EMPTY_ROWS: readonly (AllDaySlot | null)[] = [];
const EMPTY_PROBLEMS: readonly FitProblem[] = [];
const EMPTY_REGIONS: readonly DayRegion[] = [];
const DEFAULT_LANE: Lane = { lane: 0, lanes: 1 };
const MS_PER_MIN = 60_000;
const BODY_MINUTES = (GRID_END_HOUR - GRID_START_HOUR) * 60;
const DAY_LABEL = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Day · Week · Month, remembered on this device. */
const VIEW_KEY = AGENDA_VIEW_KEY;
/** What the page offered before: 1, 3, 5, 7 or 14 days (read once, to pick the view). */
const LEGACY_SPAN_KEY = 'prisms.agenda.span';

function readView(): AgendaView {
  try {
    return viewFromStored(localStorage.getItem(VIEW_KEY), localStorage.getItem(LEGACY_SPAN_KEY));
  } catch {
    return viewFromStored(null, null);
  }
}

/** A gap of the day being filled from the To schedule list (the rail's Fill). */
interface FillGap {
  date: string;
  start: number;
  end: number;
}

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
  /** How many days that item runs over, and which of them (0: its first) it is held by. */
  allDayDays?: number;
  allDayGrab?: number;
  /** Where the timed block being moved started (a drop on a month day keeps its time). */
  fromStart?: Instant;
  /** Where the block being moved was, for the toast's Undo. */
  was?: { startsAt: Instant; endsAt: Instant; allDay: boolean };
  valid: Interval[];
  /** Shown on the card that follows the cursor. */
  title: string;
  /** Where the grab started, so the card appears under the cursor immediately. */
  originX: number;
  originY: number;
  /**
   * How far below the item's top the pointer holds it, in minutes. A block
   * picked up off the grid is held exactly where it was pressed — grabbed by
   * its top, its top stays under the hand. Anything else (a list row, an item
   * from the rail, the month or the all-day lane) has no such point on the
   * hours, and is held by its middle. The outline of where it would land is
   * worked out from the same offset, so it always sits where the hand holds it.
   */
  grabOffsetMin: number;
  /** The floating copy's width: the block it will become is a day column wide. */
  ghostW: number;
  /** Grey like a placed block whose task reaches no vision (§12.2). */
  grey: boolean;
  /** Its vision's colour, down the carried card's edge (null: the grey or the accent). */
  hex: string | null;
}

/** A day column's width when none can be measured (tests, first frame). */
const GHOST_FALLBACK_W = 140;
/** Where the carried card rides, from the cursor: hugging it, just below and right of the hand. */
const GHOST_DX = 6;
const GHOST_DY = 6;
/** How long a toast stays (mockup B). */
const TOAST_MS = 4200;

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
/** …or once it has travelled this far (px) first, as the mockup lifts it: a quick drag still carries it. */
const LIFT_SLOP = 5;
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
  /** While naming: held and being carried to another time or day. */
  moving?: boolean;
  /** While naming: its bottom edge held, changing how long it is. */
  resizing?: boolean;
}

/**
 * How tall each row's window onto the day is, so the whole calendar — every
 * row of it — ends at the bottom of the window rather than below it
 * (agenda-layout `fitViewportPx`); the rest of the day is a scroll away.
 * Measured off the page: how far down the scrolling content the calendar
 * starts, and what a grid holds besides its scrolling hours (day header,
 * borders, the gap between rows). Remeasured when the window or the layout
 * changes; outside the app shell (unit tests) it shows the whole day. Also
 * says how tall the window would be were the all-day lane empty (`bare`), which
 * is what the hour's height is sized from, so the hours hold still as all-day
 * items come and go.
 */
function useFitViewport(calRef: RefObject<HTMLDivElement | null>, rows: number, layoutKey: string, full: number, allDayPx: number): { px: number; bare: number } | null {
  // null until measured (and in unit tests, which have no app shell)
  const [viewport, setViewport] = useState<{ px: number; bare: number } | null>(null);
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
      const lane = grid.querySelector<HTMLElement>('.px-cal-allday')?.offsetHeight ?? 0;
      const px = fitViewportPx(avail, rows, rows * perRow + (rows - 1) * gap, full);
      const bare = fitViewportPx(avail, rows, rows * (perRow - lane) + (rows - 1) * gap, full);
      setViewport((v) => (v && v.px === px && v.bare === bare ? v : { px, bare }));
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
function CalScroll({ height, hourPx, sync, spanChange, testId, children }: { height: number; hourPx: number; sync: CalScrollSync; spanChange: boolean; testId: string; children: ReactNode }) {
  const card = useRef<HTMLDivElement | null>(null);
  const list = useScrollFade<HTMLDivElement>(72, card, { handoff: true });
  // the hour grows or shrinks with the window (16 hours fill it): once the
  // hours are the user's, keep the same hour at the top rather than the same pixel
  const lastHourPx = useRef(hourPx);
  useLayoutEffect(() => {
    const el = list.current;
    const was = lastHourPx.current;
    lastHourPx.current = hourPx;
    if (!el || was === hourPx || !sync.touched) return;
    el.scrollTop = (el.scrollTop * hourPx) / was;
  }, [list, sync, hourPx]);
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
/** A grid's day header (40px: the weekday over the date) plus its borders (theme.css). */
const COL_CHROME_PX = 42;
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
 * day fills `n` rows: one free row with none (a click there drafts an all-day
 * item), room for up to three thin items, and a line for the "n+" (or "less")
 * when a day holds more. `draftRow`: the row of an item being named (null: none),
 * which is always shown, under the three when they are full.
 */
const allDayLanePx = (n: number, open: boolean, draftRow: number | null): number => {
  const rows = Math.max(n, draftRow === null ? 0 : draftRow + 1);
  const shown = open ? Math.min(rows, ALL_DAY_OPEN_ROWS) : Math.min(rows, ALL_DAY_MAX_ROWS) + (draftRow !== null && draftRow >= ALL_DAY_MAX_ROWS ? 1 : 0);
  return ALL_DAY_PAD_PX + Math.max(1, shown) * ALL_DAY_ROW_PX + (n > ALL_DAY_MAX_ROWS ? ALL_DAY_MORE_PX : 0);
};
const ROW_GAP_PX = 12;
/**
 * A list card (two lines, and the gap under it), and what the To schedule
 * overlay holds besides its cards: its head, the hint or the Fill banner, the
 * list's padding.
 */
const LIST_ROW_PX = 62;
const SCHED_CHROME_PX = 132;

/** How many rows the To schedule list may show in a card `height` tall: at least three; it scrolls for the rest. */
function schedRows(height: number): number {
  return Math.max(3, Math.floor((height - SCHED_CHROME_PX) / LIST_ROW_PX));
}
/** A fresh create card's fields: a flexible scheduled task. */
const INITIAL_DRAFT_FIELDS: CreateDraftFields = {
  title: '',
  isTask: true,
  blocksOthers: false,
  anchored: false,
  note: '',
  linkedTaskId: null,
  allDay: false,
  allDayDays: 1,
  color: null,
  focusTasks: null,
};
/** How long the header's Focus time proposes, until its card (or its edge) says otherwise. */
const FOCUS_MINUTES = 60;
/** Focus time nobody has touched: a press elsewhere drops it, as it does an empty title. */
const isBareFocus = (f: CreateDraftFields): boolean =>
  f.focusTasks !== null && f.focusTasks.length === 0 && f.note.trim() === '' && (f.title.trim() === '' || f.title.trim() === FOCUS_TITLE);
/**
 * A day's head splits along a U under its name and number: inside the U picks
 * the day, the corners below it (and the all-day lane under the head) draft a
 * new all-day item. The U's line sits this far down the head at its two ends
 * (its top corners) and at its middle (just under the number), as fractions of
 * the head's height; between them it is a parabola.
 */
const DAY_U_EDGE = 0.4;
const DAY_U_DEPTH = 0.93;

/** Which part of a day's head a press fell on: inside the U (the day) or outside it (a new all-day item). */
function headZone(e: ReactMouseEvent<HTMLElement>): 'day' | 'allday' {
  const r = e.currentTarget.getBoundingClientRect();
  // no layout to measure (a test's DOM): the head's bare surface is outside, its name and number inside
  if (r.width <= 0 || r.height <= 0) return e.target === e.currentTarget ? 'allday' : 'day';
  const nx = Math.min(1, Math.abs(e.clientX - (r.left + r.width / 2)) / (r.width / 2));
  const y = (e.clientY - r.top) / r.height;
  return y <= DAY_U_EDGE + (DAY_U_DEPTH - DAY_U_EDGE) * (1 - nx * nx) ? 'day' : 'allday';
}

/** What focus time wears until it is given a colour: its tasks may be of several visions. */
const FOCUS_HEX = 'var(--px-blue)';

/** An hour label in the gutter, in the Settings clock format: `9am` or `09:00` (the mockup's 24-hour face). */
function fmtHour(h: number, format: ClockFormat): string {
  if (format === '24h') return `${String(h % 24).padStart(2, '0')}:00`;
  const ampm = h < 12 || h === 24 ? 'am' : 'pm';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${ampm}`;
}

/**
 * Confirmable tags on a selected scheduled task (§ tags): each placed tag shows a
 * Yes and No, neither pressed while it is pending; tags come from a reusable catalog
 * (add an existing one or create a new one, under the "Add a tag" line). Pending is a
 * real state — it persists even after the task is completed.
 */
function BlockTagsPanel({ blockId, ctx }: { blockId: string; ctx: CommandContext }) {
  const tags = useBlockTags(blockId);
  const catalog = useTagCatalog();
  const commands = useCommands(ctx);
  const [newLabel, setNewLabel] = usePersistedText(`agenda.new-tag.${blockId}`);
  /** Opened or shut by hand; until then, open when a tag was left half typed. */
  const [asked, setOpen] = useState<boolean | null>(null);
  const open = asked ?? newLabel.trim() !== '';
  const field = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (asked) field.current?.focus({ preventScroll: true });
  }, [asked]);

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
      {tags.map((t) => (
        <div key={t.placementId} className="px-block-tag" data-testid={`tag-${blockId}-${t.tag.id}`}>
          <Ic name="tag" />
          <span className="px-block-tag-label">{t.tag.label}</span>
          {(['yes', 'no'] as const).map((value) => (
            <button
              key={value}
              type="button"
              className="px-block-tag-a"
              data-testid={`tag-${value}-${t.placementId}`}
              data-answer={value}
              aria-pressed={t.answer === value}
              onClick={() => void setAnswer(t, value)}
            >
              {value === 'yes' ? 'Yes' : 'No'}
            </button>
          ))}
          <button type="button" className="px-block-tag-x" aria-label="remove tag" title="Remove tag" onClick={() => void commands.unplaceTag(t.placementId)}><Ic name="x" /></button>
        </div>
      ))}
      <button type="button" className="px-tb-row" data-testid="tags-open" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Ic name={tags.length > 0 ? 'plus' : 'tag'} />
        <span>{tags.length > 0 ? 'Add another tag' : 'Add a tag'}</span>
        <Ic name="chevd" />
      </button>
      <Unfold open={open}>
        <div className="px-block-tags-new">
          {available.length > 0 && (
            <div className="px-tb-chips">
              {available.map((t) => (
                <button key={t.id} type="button" className="px-tb-chip" data-testid={`place-tag-${t.id}`} onClick={() => void commands.placeTag({ blockId, tagId: t.id })}>
                  {t.label}
                </button>
              ))}
            </div>
          )}
          <input
            ref={field}
            className="px-input"
            placeholder="New tag, like “on time?”"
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
          {newLabel.trim() !== '' && (
            <button type="button" className="px-btn px-btn--primary" data-testid="create-tag" onClick={() => void createAndPlace()}>Add</button>
          )}
        </div>
      </Unfold>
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
  /** A press on the draft being named: held, it carries it to another time or day. */
  startDraftMove: (e: ReactMouseEvent<HTMLDivElement>) => void;
  /** A press on the bottom edge of the draft being named: held, it changes its end. */
  startDraftResize: (e: ReactMouseEvent<HTMLDivElement>) => void;
  settleDraft: () => void;
  canCarry: (block: AgendaBlock) => boolean;
  armPress: (e: ReactMouseEvent, lift: (x: number, y: number) => void) => void;
  /** `grabMin`: how far into the block (minutes from its start) it was pressed; absent, it is held by its middle. */
  startBlockDrag: (block: AgendaBlock, x: number, y: number, blockW: number, grabMin?: number) => void;
  selectBlock: (blockId: string) => void;
  /** Complete a block's task, or reopen it; false when that asks something first. `today`: it is one of today's blocks. */
  toggleDone: (block: AgendaBlock, today: boolean) => boolean;
  openTask: (taskId: string) => void;
  commands: PrismsCommands;
  /** `body`: the day's hour grid, read live while the edge is held (the hours may scroll under it). */
  startResize: (block: AgendaBlock, date: string, body: Element | null, originY: number) => void;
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
  waiting,
  selectedBlockId,
  resizingBlockId,
  resizeEnd,
  draft,
  draftFields,
  todo,
  allTasks,
  createCardRef,
  dragActive,
  dragDurationMs,
  blockedRegions,
  previewMin,
  held,
  actionsRef,
  colorOf,
  fillGap,
  plan,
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
  /** Tasks blocked by something unfinished: their check waits too. */
  waiting: ReadonlySet<string>;
  selectedBlockId: string | null;
  resizingBlockId: string | null;
  resizeEnd: Instant | null;
  draft: DraftSlot | null;
  draftFields: CreateDraftFields | null;
  todo: readonly AgendaTask[];
  allTasks: readonly AgendaTask[];
  createCardRef: RefObject<HTMLDivElement | null>;
  dragActive: boolean;
  dragDurationMs: number;
  blockedRegions: readonly DayRegion[];
  previewMin: number | null;
  held: HeldPreview | null;
  actionsRef: RefObject<DayColActions>;
  /** What a task block wears: its picked colour, else its vision's when it counts toward one (null: the no-vision grey). */
  colorOf: (b: AgendaBlock) => string | null;
  /** The free gap being filled on this day, in minutes from the top of the grid. */
  fillGap: { startMin: number; endMin: number } | null;
  /** A saved plan drawn in place of the calendar: what moves in it, and what may be dragged. */
  plan: PlanMarks | null;
}) {
  const tid = (id: string) => (live ? id : undefined);
  // times in the Settings clock format (12- or 24-hour), as the gutter's hours are
  const clockFormat = useClockFormatPref();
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
      data-date={date}
      data-selected={selected ? 'true' : undefined}
      data-today={isToday ? 'true' : undefined}
    >
      <div
        className="px-cal-col-body"
        data-testid={tid(`day-body-${col}`)}
        style={{ height: bodyHeight }}
        data-draft-col={live ? col : undefined}
        onMouseDown={live ? (e) => actionsRef.current.startDraft(e, col, date) : undefined}
      >
        {/* hour grid lines */}
        {HOUR_INDICES.map((i) => (
          <div key={i} className="px-cal-line" style={{ top: i * hourPx }} />
        ))}

        {/* the free time being filled from the To schedule list (the rail's Fill) */}
        {fillGap && (
          <div
            className="px-cal-gap"
            data-testid={tid('fill-gap')}
            aria-hidden="true"
            style={{ top: (fillGap.startMin / 60) * hourPx, height: ((fillGap.endMin - fillGap.startMin) / 60) * hourPx }}
          >
            <span>Free {fmtDuration(fillGap.endMin - fillGap.startMin)}</span>
          </div>
        )}

        {/* the current time, calendar-style */}
        {isToday && nowMin !== null && (
          <div
            className="px-cal-now"
            data-testid={tid('now-line')}
            data-now-min={Math.floor(nowMin)}
            role="img"
            aria-label={`Now, ${fmtGridClock(GRID_START_HOUR, Math.floor(nowMin), clockFormat)}`}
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
              data-session={s.id}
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

        {/* in a plan: where what it moves is on the calendar now */}
        {plan?.was.get(date)?.map((b) => {
          const p = placeInDay(b.startsAt, b.endsAt, date, tz, hourPx, bodyHeight);
          return p && <div key={`was-${b.id}`} className="px-cal-was" data-testid={tid(`was-${b.id}`)} aria-hidden="true" style={{ top: p.top, height: p.height, '--px-vc': colorOf(b) ?? NO_VISION_HEX } as CSSProperties} />;
        })}

        {/* blocks (pre-bucketed to this day) */}
        {blocks.map((b) => {
          const resizing = resizingBlockId === b.id && resizeEnd !== null;
          const endForDisplay = resizing ? (resizeEnd as Instant) : b.endsAt;
          const isBreak = b.blockKind === 'break';
          const movable = b.status === 'committed' && !b.anchored && !isBreak && (!plan || plan.free.has(b.id));
          const p = placeInDay(b.startsAt, endForDisplay, date, tz, hourPx, bodyHeight, isBreak ? MIN_BREAK_PX : MIN_ITEM_PX);
          if (p === null) return null;
          const problems = problemsByBlock.get(b.id) ?? EMPTY_PROBLEMS;
          const clash = conflictMessage(problems);
          const { lane, lanes: laneCount } = lanes.get(b.id) ?? DEFAULT_LANE;
          // the title over its time (the mockup's block), and the "superseded" line when there is one
          const fit = itemTextFit(p.height, 2 + (b.superseded ? 1 : 0), b.status === 'suggested');
          const blockLive = isToday && b.status === 'committed' && runsIn(b, running);
          // focus time lists the tasks it holds, as many as it has the height for
          const focus = isFocus(b) ? b.focusTasks : null;
          const listed = focus && fit === 'full' ? focusLines(p.height, focus.length) : null;
          // a short task's one line in a week's narrow column: when it starts, and the rest of the room is its name's
          const startOnly = fit === 'compact' && b.blockKind === 'task' && daysCount > 4 && !resizing;
          // …and side by side with another there is only room for the name and the check
          const tight = laneCount > 1 && daysCount > 4;
          const done = b.done === true;
          // the calendar's own blocks take a check; in a plan it only says what is done already
          const check = b.done != null && b.status === 'committed' && !b.superseded && (plan === null || done);
          // a task block wears its picked colour or its vision's, as the mockup's do — the
          // mockup's grey for a task under no vision (an event wears the one picked for it, if any; a break keeps its own look)
          const vc = b.blockKind === 'task' ? (colorOf(b) ?? NO_VISION_HEX) : colorOf(b);
          const cls = [
            'px-cal-block',
            vc ? 'px-cal-block--vc' : '',
            b.status === 'suggested' ? 'px-cal-block--suggested' : '',
            b.superseded ? 'px-cal-block--superseded' : '',
            !b.justified ? 'px-cal-block--unjustified' : '',
            (b.blockKind === 'task' || focus) && b.blocksOthers ? 'px-cal-block--blocking' : '',
            b.blockKind === 'timeblock' && !b.blocksOthers && !focus ? 'px-cal-block--timeblock' : '',
            isBlockedOff(b) ? 'px-cal-block--blocked-off' : '',
            focus ? 'px-cal-block--focus' : '',
            b.blockKind === 'break' ? 'px-cal-block--break' : '',
            b.anchored ? 'px-cal-block--anchored' : '',
            clash ? 'px-cal-block--clash' : '',
            fit !== 'full' ? 'px-cal-block--compact' : '',
            blockLive ? 'px-cal-block--live' : '',
            check ? 'px-cal-block--check' : '',
            check && tight ? 'px-cal-block--tight' : '',
            check && done ? 'px-cal-block--done' : '',
          ].filter(Boolean).join(' ');
          return (
            <div
              key={b.id}
              className={cls}
              data-testid={tid(`block-${b.id}`)}
              data-bid={b.id}
              data-block-kind={b.blockKind}
              data-focus={focus ? focus.length : undefined}
              data-blocking={b.blocksOthers ? 'true' : 'false'}
              data-duration-min={Math.round((endForDisplay - b.startsAt) / MS_PER_MIN)}
              data-conflict={clash ? 'true' : 'false'}
              data-text-fit={fit}
              data-plan={plan ? (plan.moved.has(b.id) ? 'moved' : plan.done.has(b.id) ? 'done' : 'same') : undefined}
              data-clip-px={p.clipPx > 0 ? p.clipPx : undefined}
              title={isBreak ? `${b.title} · ${breakTakenText(b.endsAt - b.startsAt)} taken` : focus ? [`${b.title} · ${tr(focusCount(focus))}`, ...focus.map((t) => `${t.done ? '✓' : '•'} ${t.title}`)].join('\n') : undefined}
              style={{
                top: p.top,
                height: p.height,
                left: `${(lane / laneCount) * 100}%`,
                right: `${((laneCount - lane - 1) / laneCount) * 100}%`,
                cursor: isBreak || done || (plan && !movable) ? 'pointer' : b.anchored ? 'not-allowed' : 'grab',
                outline: b.id === selectedBlockId ? '2px solid var(--px-accent, #4c8bf5)' : undefined,
                ...(vc ? { '--px-vc': vc } : null),
              } as CSSProperties}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                const a = actionsRef.current;
                a.settleDraft();
                if (b.status !== 'committed' || isBreak || !a.canCarry(b)) return;
                e.preventDefault();
                const w = e.currentTarget.getBoundingClientRect().width;
                // the minute of the block under the pointer, measured on the day's
                // body (minute 0 at its top) rather than on the block, whose top is
                // clipped at the day's start and floored at its smallest size
                const bodyTop = e.currentTarget.parentElement?.getBoundingClientRect().top ?? 0;
                const grabMin = ((e.clientY - bodyTop) / hourPx) * 60 - (b.startsAt - localInstant(date, GRID_START_HOUR, tz)) / MS_PER_MIN;
                a.armPress(e, (x, y) => a.startBlockDrag(b, x, y, w, grabMin));
              }}
              onClick={() => {
                const a = actionsRef.current;
                if (a.carried.current) return;
                a.selectBlock(b.id);
              }}
            >
              {movable && (
                <div className="px-cal-grip" data-testid={tid(`move-${b.id}`)} aria-hidden="true" />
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
                  {focus && (
                    <span className="px-cal-block-kind-ic" aria-hidden="true">
                      <Ic name="target" />
                    </span>
                  )}
                  {b.anchored && <span aria-label="anchored">🔒 </span>}
                  <RunningDot running={blockLive} />
                  {b.title}
                  {/* no room for a line a task: how many there are */}
                  {focus && focus.length > 0 && !(listed && listed.shown + listed.more > 0) && ` · ${focus.length}`}
                </span>
              )}
              {/* its time, under the title (before it, on one line, when the block is short);
                  live while a resize drags its end */}
              {fit !== 'none' && !(startOnly && tight) && (
                <span className="px-cal-block-time" data-testid={resizing ? tid(`resize-time-${b.id}`) : undefined}>
                  {fmtGridClock(GRID_START_HOUR, (b.startsAt - localInstant(date, GRID_START_HOUR, tz)) / MS_PER_MIN, clockFormat)}
                  {!startOnly && ` – ${fmtGridClock(GRID_START_HOUR, (endForDisplay - localInstant(date, GRID_START_HOUR, tz)) / MS_PER_MIN, clockFormat)}`}
                </span>
              )}
              {focus && listed && listed.shown + listed.more > 0 && (
                <ul className="px-cal-focus" data-testid={tid(`focus-list-${b.id}`)}>
                  {focus.slice(0, listed.shown).map((t) => (
                    <li key={t.id} className={t.done ? 'px-cal-focus--done' : undefined}>
                      <i aria-hidden="true" />
                      <span>{t.title}</span>
                    </li>
                  ))}
                  {listed.more > 0 && <li className="px-cal-focus-more">{listed.shown === 0 ? tr(focusCount(focus)) : `${listed.more} more`}</li>}
                </ul>
              )}
              {b.superseded && fit !== 'none' && (
                <span className="px-cal-block-stale" data-testid={tid(`superseded-${b.id}`)}>superseded</span>
              )}
              {check && fit !== 'none' && (plan ? (
                <span className="px-ckb px-ckb--done px-cal-check" role="img" aria-label="Done"><CheckFace /></span>
              ) : (
                <BlockCheck
                  title={b.title}
                  done={done}
                  blocked={waiting.has(b.taskId!)}
                  testId={tid(`block-check-${b.id}`)}
                  tabIndex={live ? undefined : -1}
                  onPress={() => actionsRef.current.settleDraft()}
                  onToggle={() => actionsRef.current.toggleDone(b, isToday)}
                />
              ))}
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
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    e.preventDefault();
                    // as a press on the block does: a draft being named is settled first
                    actionsRef.current.settleDraft();
                    actionsRef.current.startResize(b, date, e.currentTarget.closest('.px-cal-col-body'), e.clientY);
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
            className={`px-cal-draft${draft.phase === 'naming' ? ' px-cal-draft--naming' : ''}${draft.moving ? ' px-cal-draft--moving' : ''}${draft.resizing ? ' px-cal-draft--resizing' : ''}${!draftFields.isTask && draftFields.blocksOthers ? ' px-cal-draft--blocked' : ''}${draftFields.focusTasks ? ' px-cal-draft--focus' : ''}`}
            data-testid="slot-draft"
            data-start-min={draft.startMin}
            data-end-min={draft.endMin}
            // being named, it can be carried to another time or day (the card follows it)
            onMouseDown={draft.phase === 'naming' && live ? (e) => actionsRef.current.startDraftMove(e) : undefined}
            style={{
              top: (draft.startMin / 60) * hourPx,
              height: Math.max(draft.phase === 'naming' ? 32 : 16, ((draft.endMin - draft.startMin) / 60) * hourPx),
            }}
          >
            <span className="px-cal-draft-time">
              {fmtGridClock(GRID_START_HOUR, draft.startMin, clockFormat)} – {fmtGridClock(GRID_START_HOUR, draft.endMin, clockFormat)}
            </span>
            {draft.phase === 'naming' && (
              <TimeblockCreateCard
                date={draft.date}
                startMinOfDay={GRID_START_HOUR * 60 + draft.startMin}
                endMinOfDay={GRID_START_HOUR * 60 + draft.endMin}
                fields={draftFields}
                availableTasks={todo}
                allTasks={allTasks}
                cardRef={createCardRef}
                placement={col >= daysCount - 1 && daysCount > 1 ? 'left' : 'right'}
                onChangeFields={(patch) => actionsRef.current.patchDraftFields(patch)}
                onChangeTimes={(nextStart, nextEnd) => actionsRef.current.updateDraftTimes(draft, nextStart, nextEnd)}
                onCommit={() => actionsRef.current.commitDraft()}
                onCancel={() => actionsRef.current.cancelDraft()}
              />
            )}
            {/* being named, its bottom edge stretches or shortens it, as a placed block's does */}
            {draft.phase === 'naming' && live && (
              <div
                className="px-cal-resize"
                data-testid="slot-draft-resize"
                onMouseDown={(e) => actionsRef.current.startDraftResize(e)}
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
              >
                <span className="px-cal-preview-t">{held.label}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

/** What the day rail, the To schedule list and the month call back. */
interface SideActions {
  /** `date`: the day an item over several days is held by. */
  pressBlock: (b: AgendaBlock, e: ReactMouseEvent, date: string) => void;
  /** The same from the day rail, which shows one day. */
  pressRail: (b: AgendaBlock, e: ReactMouseEvent) => void;
  clickBlock: (b: AgendaBlock) => void;
  fillGap: (g: RailGap) => void;
  openDay: (date: string) => void;
  dropOnDay: (date: string) => void;
  openNewTask: () => void;
  closeSched: () => void;
  clockIn: (taskId: string) => void;
  clockOut: () => void;
}

/**
 * The dialog a scheduled capture's check opens: it has no project yet, so it asks for
 * one or completes it as it is, as its row on Tasks does. A component of its own, so
 * the projects are listed only once one is asked for.
 */
function CompleteCapture({ activity, commands, onClose }: { activity: Node | null; commands: PrismsCommands; onClose: () => void }) {
  const groups = useProjectPickGroups(usePromoteTargets());
  const newProject = useNewProject(commands);
  return <CompleteInboxDialog activity={activity} groups={groups} newProject={newProject} commands={commands} onClose={onClose} />;
}

const AgendaJournal = memo(function AgendaJournal({ date, glide, ctx }: { date: string; glide: boolean; ctx: CommandContext }) {
  return (
    <NoteSwap swapKey={date} glide={glide}>
      <DayJournalPanel key={date} date={date} ctx={ctx} actions="lock" showDayLog={false} typeAnywhere />
    </NoteSwap>
  );
});

export function Agenda({ ctx, onNavigate }: { ctx: CommandContext; onNavigate?: (href: string) => void }) {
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
  const [view, setView] = useState<AgendaView>(readView);
  /** Day columns the grid views ask for (the month has none). */
  const span = viewDays(view);
  const isMonth = view === 'month';
  /** The To schedule list, up over the rail. */
  const [schedOpen, setSchedOpen] = useState(false);
  /** A free gap being filled from that list (the rail's Fill). */
  const [fill, setFill] = useState<FillGap | null>(null);
  const fillRef = useRef<FillGap | null>(null);
  fillRef.current = fill;
  // Paging scrolls the days by; a view change grows and shrinks the columns
  // (agenda-motion.ts). The range label drifts in from the side paged towards.
  const calRef = useRef<HTMLDivElement | null>(null);
  const [motion, startMotion] = useCalMotion(calRef);
  // the check on a task shows as the pointer comes up to it
  useEffect(() => (calRef.current ? trackNear(calRef.current) : undefined), []);
  const [rangeDir, setRangeDir] = useState<'next' | 'prev' | null>(null);
  /** The month's last page turn by a button: its rows slide in (one scrolled to is already there). */
  const [monthTurn, setMonthTurn] = useState<{ n: number; dir: 'next' | 'prev' | null }>({ n: 0, dir: null });
  /** A view to switch to once the slide to today running now has landed (see openFourDays). */
  const [viewAfterSlide, setViewAfterSlide] = useState<AgendaView | null>(null);

  const [viewRef, layout] = useMeasuredLayout((w) => agendaLayout(w, span));
  const { stacked, narrow, perRow, rowCount, shownDays, side } = layout;
  const layoutKey = `${stacked ? 1 : 0}|${narrow ? 1 : 0}|${perRow}|${side ? 1 : 0}`;
  /** An hour's height: 16 hours fill the window (set once the window is measured, below). */
  const [hourPx, setHourPx] = useState(HOUR_PX);
  const bodyHeight = HOURS * hourPx;
  const agenda = useAgenda(now);
  const commands = useCommands(ctx);
  const timersApi = useOptionalTimers();
  const detail = useOptionalTaskDetail();
  /** Tasks that wait on something unfinished. The same set until that changes: the days are drawn again when it does. */
  const blockedKey = useBlockedTasks(now).map((t) => t.task.id).join(' ');
  const blockedIds = useMemo<ReadonlySet<string>>(() => new Set(blockedKey.split(' ')), [blockedKey]);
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
  /** Reserved hours (Settings), shaded in the hours column: the same stretches every day. */
  const { reservedHours } = useUserSettings();
  const reservedBands = useMemo(() => reservedSpans(reservedHours), [reservedHours]);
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
  const [resize, setResize] = useState<{ blockId: string; startInstant: Instant; originEnd: Instant; date: string; body: Element | null; bodyTop: number; originY: number } | null>(null);
  const [resizeEnd, setResizeEnd] = useState<Instant | null>(null);
  const resizeEndRef = useRef<Instant | null>(null);
  resizeEndRef.current = resizeEnd;
  /** Opens a block's card (its latest: the resize's listeners outlive a render). */
  const selectLatest = useRef<(blockId: string) => void>(() => undefined);

  useEffect(() => {
    if (!resize) return;
    let moved = false;
    const onMove = (e: MouseEvent) => {
      if (!moved && Math.abs(e.clientY - resize.originY) <= CLICK_SLOP) return;
      moved = true;
      // the day's top read live: the hours may have scrolled under the edge (edgeHeld below)
      const bodyTop = resize.body?.isConnected ? resize.body.getBoundingClientRect().top : resize.bodyTop;
      const endMin = Math.min(DAY_END_MINUTES, Math.round((((e.clientY - bodyTop) / hourPx) * 60) / snap) * snap);
      const minEnd = resize.startInstant + snap * MS_PER_MIN;
      setResizeEnd(asEpochMillis(Math.max(minEnd, localInstant(resize.date, GRID_START_HOUR, tz, endMin))));
    };
    const onUp = () => {
      const end = resizeEndRef.current;
      setResize(null);
      setResizeEnd(null);
      // a press on the edge that never dragged is a click on the block: it selects it
      if (!moved) {
        selectLatest.current(resize.blockId);
        return;
      }
      const inPlan = plannerRef.current;
      if (inPlan.look) {
        const b = inPlan.blocks?.find((x) => x.id === resize.blockId);
        if (b && end !== null && end !== resize.originEnd) inPlan.put({ key: b.id, taskId: b.taskId, title: b.title }, resize.startInstant, end - resize.startInstant);
        return;
      }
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

  const today0 = useMemo(() => bucketDate(now, 0, tz), [now, tz]);
  /**
   * The first day a grid page shows: the day itself (Day), today and the three
   * after it (Next 4), or the first day of the week (Week, by the Settings week
   * format) — paged by what is shown. A
   * window too narrow for the whole week shows fewer days, from today.
   */
  const pageStart = (v: AgendaView, offset: number, shown: number): string =>
    v === 'week' && shown === 7 ? addDays(weekStartOf(today0, weekFormat), offset * 7) : addDays(today0, offset * shown);
  /** The month shown (its first day), and its whole weeks. */
  const monthFirst = isMonth ? addMonths(today0, pageOffset) : null;
  const monthGrid = useMemo(() => (monthFirst ? monthWeeks(monthFirst, weekFormat) : null), [monthFirst, weekFormat]);

  /** Every day on the page: the grid's columns, or all of the month's weeks. */
  const days = useMemo(() => {
    if (monthGrid) return monthGrid.flat();
    const base = pageStart(view, pageOffset, shownDays);
    return Array.from({ length: shownDays }, (_, i) => addDays(base, i));
    // (pageStart reads today0 and weekFormat, both listed)
  }, [monthGrid, view, pageOffset, shownDays, today0, weekFormat]);

  /** Saved plans, one step behind the calendar (agenda-planner.tsx). */
  const planner = useAgendaPlanner({
    agenda,
    now,
    tz,
    view,
    from: isMonth ? today0 : days[0]!,
    weekFormat,
    snap,
    running,
    commands,
    calRef,
    openWeek: () => chooseView('week', pageFor('week', railDay)),
    ui: () => ({ toast: showToast, clock: clockOf, range: (from, to) => formatAgendaRange(from, to, rangeFormat, weekFormat), recreate: recreateBlock }),
    onStep: () => {
      window.clearTimeout(toastTimer.current);
      setToast(null); // (it would lie over a card's Use)
      settleDraft();
      setFill(null);
      setSchedOpen(false);
      setSelectedBlockId(null);
      setPlanBlock(null);
    },
  });
  const plannerRef = useRef(planner);
  plannerRef.current = planner;
  /** While a plan is open: the block whose card is up, and what the bar and the rail point at. */
  const [planBlock, setPlanBlock] = useState<string | null>(null);
  const [planPoint, setPlanPoint] = useState<string | null>(null);
  /** What the sheet draws: the calendar, or the plan being looked at. */
  const shownBlocks = planner.blocks ?? planner.calendar;
  const shownTodo = planner.todo ?? agenda.todo;

  /** An all-day item whose right end is being dragged, and the last day it is dragged to. */
  const [allDaySize, setAllDaySize] = useState<{ blockId: string; last: string } | null>(null);
  /** `days` split into the rendered rows (one grid each; none in the month). */
  const dayRows = useMemo(
    () => (isMonth ? [] : Array.from({ length: rowCount }, (_, r) => days.slice(r * perRow, (r + 1) * perRow))),
    [isMonth, days, rowCount, perRow],
  );
  const allDayItems = useMemo(() => {
    const items = shownBlocks.filter((b) => b.allDay && !b.superseded);
    return allDaySize ? items.map((b) => (b.id === allDaySize.blockId ? { ...b, endsAt: localInstant(addDays(allDaySize.last, 1), 0, tz) } : b)) : items;
  }, [shownBlocks, allDaySize, tz]);
  /** All-day items by every calendar date they run over. */
  const allDaySlotsByDate = useMemo(() => new Map([...allDayRows(allDayItems, tz)].map(([date, rows]) => [date, rows.filter((s) => s !== null)])), [allDayItems, tz]);
  /**
   * …and as the lane under the header (or a month's week) draws them: each in the
   * row it keeps from day to day (agenda-days.ts allDayRows), one week at a time.
   */
  const allDayRowsByDate = useMemo(
    () => new Map((monthGrid ?? dayRows).flatMap((shown) => [...allDayRows(allDayItems, tz, shown)])),
    [allDayItems, tz, monthGrid, dayRows],
  );
  const allDayByDate = useMemo(() => new Map([...allDaySlotsByDate].map(([date, slots]) => [date, slots.map((s) => s.block)])), [allDaySlotsByDate]);
  /** The timed blocks: everything the hour grid draws, clashes and lanes. */
  const timedBlocks = useMemo(() => shownBlocks.filter((b) => !b.allDay), [shownBlocks]);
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
  /** A new timeblock being drawn on an empty slot (or named in a day's all-day lane), and its card's fields. */
  const [draft, setDraftState] = useState<DraftSlot | null>(null);
  const [draftFields, setDraftFieldsState] = useState<CreateDraftFields>(INITIAL_DRAFT_FIELDS);
  /** A new all-day item being named: it sits in its day's lane, not on the hours. */
  const allDayDraft = draft?.phase === 'naming' && draftFields.allDay ? draft : null;
  const allDayDraftDates = allDayDraft ? Array.from({ length: draftFields.allDayDays }, (_, i) => addDays(allDayDraft.date, i)) : [];
  /** …in the first row free on all its days. */
  const allDayDraftRow = allDayDraft ? freeAllDayRow(allDayRowsByDate, allDayDraftDates) : null;
  /** The all-day lane's height: as many thin rows as the fullest shown day needs (one free row at least, three at most until opened). */
  const allDayDepth = Math.max(0, ...days.map((d) => allDayRowsByDate.get(d)?.length ?? 0));
  const allDayPx = allDayLanePx(allDayDepth, allDayOpen, allDayDraftRow);
  const allDayScrolls = allDayOpen && Math.max(allDayDepth, (allDayDraftRow ?? -1) + 1) > ALL_DAY_OPEN_ROWS;
  /** How tall each row's scrolling window onto the day is: what fits the screen. */
  const fitView = useFitViewport(calRef, rowCount, layoutKey, HOURS * MAX_HOUR_PX, allDayPx);
  // …and the hour's height that puts 16 hours of the day in it (agenda-layout
  // fitHourPx), settled before the frame is painted. Sized as if the all-day
  // lane were empty, so the hours hold still as all-day items come and go (a
  // full lane just leaves a little less of the day showing).
  const fitBare = fitView?.bare ?? null;
  useLayoutEffect(() => setHourPx(fitHourPx(fitBare)), [fitBare]);
  const viewportPx = fitView === null ? bodyHeight : Math.min(fitView.px, bodyHeight);
  /** The whole calendar's height: what the panels beside it are held to. */
  const calHeight = rowCount * (viewportPx + COL_CHROME_PX + allDayPx) + (rowCount - 1) * ROW_GAP_PX;


  /** The rows a page of view `v` would show, for a given layout: what the motion plans run between. */
  const rowsAt = (v: AgendaView, offset: number, shown: number, per: number, rows: number): string[][] => {
    const base = pageStart(v, offset, shown);
    return Array.from({ length: rows }, (_, r) => Array.from({ length: per }, (_, i) => addDays(base, r * per + i)));
  };

  const goToPage = (target: number) => {
    if (target === pageOffset) return;
    stopPan();
    const dir = target > pageOffset ? 1 : -1;
    if (planner.look) planner.leave(); // a plan is its own week's
    setFill(null);
    setViewAfterSlide(null);
    // the Day view's rail follows the day shown
    if (view === 'day') setSelectedDay(null);
    if (!isMonth) {
      // two pages or more: pass the page beside the destination on the way in
      const near = Math.abs(target - pageOffset) >= 2 ? rowsAt(view, target - dir, shownDays, perRow, rowCount) : null;
      startMotion(planSlide(dayRows, rowsAt(view, target, shownDays, perRow, rowCount), dir, near));
    }
    setRangeDir(dir > 0 ? 'next' : 'prev');
    setMonthTurn((t) => ({ n: t.n + 1, dir: dir > 0 ? 'next' : 'prev' }));
    setPageOffset(target);
  };

  /** The Day view's rail stays on the day it was on until a scroll through the days comes to rest. */
  const [railHold, setRailHold] = useState<string | null>(null);
  // Scrolling through the pages (agenda-pan.ts), days sideways and months up and down
  const [panning, stopPan] = usePagePan(calRef, pageOffset, {
    vertical: isMonth,
    // not from under something carried or being named, and a plan is its own week's
    ready: () => !motion && !drag && !resize && !sizing && !allDaySize && draftRef.current === null && !planner.open && planner.look === null,
    pageSize: () => {
      const box = calRef.current?.querySelector<HTMLElement>(isMonth ? '.px-ag-mo-rows' : '.px-cal-days');
      return (isMonth ? box?.clientHeight : box?.clientWidth) ?? 0;
    },
    hourSize: () => (planner.open ? 0 : hourPx),
    onStart: () => {
      setMonthTurn((t) => (t.dir ? { ...t, dir: null } : t));
      setRailHold(railDay);
    },
    onTurn: (by) => {
      setFill(null);
      setViewAfterSlide(null);
      if (view === 'day') setSelectedDay(null);
      setRangeDir(by > 0 ? 'next' : 'prev');
      setPageOffset((p) => p + by);
    },
    paint: (at) => {
      if (at === null) setRailHold(null);
      if (isMonth) paintMonth(calRef.current, at, monthPan?.spans ?? null);
      else paintDays(calRef.current, at, perRow);
    },
  });
  /** The month's weeks with the months either side of it, while it is scrolled. */
  const monthPan = useMemo(() => {
    if (!panning || !monthFirst || !monthGrid) return null;
    return monthStrip(monthWeeks(addMonths(monthFirst, -1), weekFormat), monthGrid, monthWeeks(addMonths(monthFirst, 1), weekFormat));
  }, [panning, monthFirst, monthGrid, weekFormat]);
  /** The month's all-day rows, those of the weeks scrolled in from the months beside it too. */
  const monthAllDayRows = useMemo(
    () => (monthPan ? new Map(monthPan.weeks.flatMap((week) => [...allDayRows(allDayItems, tz, week)])) : allDayRowsByDate),
    [monthPan, allDayItems, tz, allDayRowsByDate],
  );

  const journalRef = useRef<HTMLDivElement | null>(null);
  /** The rail's column: the rail, the To schedule button and list, and a block's card over them. */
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
    // as each was: the To schedule list is inert of its own while it is down
    const was = under.map((el) => el.inert);
    for (const el of under) el.inert = true;
    return () => {
      under.forEach((el, i) => {
        el.inert = was[i] ?? false;
      });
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
  /**
   * Switch to `next` (Day · Next 4 · Week · Month). Pages are view-sized, so the
   * old offset means something else: it lands on `toPage` of the new view —
   * today's page unless told otherwise (a double-clicked day opens the Day view
   * ON that day). Between the grid views the columns grow and shrink
   * (agenda-motion.ts); into and out of the month it unfolds from the
   * days' cells and folds back into them (agendaUnfold.ts).
   */
  const chooseView = (next: AgendaView, toPage = 0) => {
    setViewAfterSlide(null);
    if (next === view && toPage === pageOffset) return;
    stopPan();
    if (next === 'month') planner.leave();
    setFill(null);
    const curW = viewRef.current?.clientWidth ?? 0;
    const nl = next === 'month' ? null : agendaLayout(curW, viewDays(next));
    if (nl && !isMonth) startMotion(planSize(dayRows, rowsAt(next, toPage, nl.shownDays, nl.perRow, nl.rowCount), viewportPx));
    const apply = () => {
      setRangeDir(null);
      setMonthTurn((t) => (t.dir ? { ...t, dir: null } : t));
      setView(next);
      setPageOffset(toPage);
    };
    // into the month it unfolds from the days on show; out of it, folds into the days to open
    if (isMonth !== (next === 'month')) {
      const focus = nl ? rowsAt(next, toPage, nl.shownDays, nl.perRow, nl.rowCount).flat() : days;
      unfoldSwap(calRef.current, isMonth ? 'in' : 'out', focus, apply);
    } else {
      apply();
    }
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* preference is best-effort */
    }
  };
  /** A day opened on its own: the Day view, paged to it (its rail follows). */
  const openDay = (date: string) => {
    setSelectedDay(null);
    setSelectedBlockId(null);
    chooseView('day', daysBetween(today0, date));
  };

  /** What each row renders right now: its resting days, or a motion's strip. */
  const shownRows: string[][] = useMemo(() => {
    if (motion?.kind === 'slide') return motion.rows;
    if (motion?.kind === 'size') return motion.rows.map((r) => r.cols.map((c) => c.date));
    if (!panning || isMonth) return dayRows;
    const before = rowsAt(view, pageOffset - 1, shownDays, perRow, rowCount);
    const after = rowsAt(view, pageOffset + 1, shownDays, perRow, rowCount);
    return dayRows.map((row, r) => [...before[r]!, ...row, ...after[r]!]);
    // (rowsAt reads today0 and weekFormat, which dayRows follows)
  }, [motion, dayRows, panning, isMonth, view, pageOffset, shownDays, perRow, rowCount]);
  /** The days are a strip on the move, longer than what shows of it. */
  const stripMoving = motion?.kind === 'slide' || (panning && !isMonth && !motion);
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

  // The rail (and the note at its foot) is the picked day: a day header or a
  // month day picks one. With none picked it is the Day view's day, or today —
  // independent of the browsed week.
  const todayDate = today0;
  const railDay = railHold ?? selectedDay ?? (view === 'day' ? (days[0] ?? todayDate) : todayDate);

  /**
   * Next 4 always opens on today and the three after it, the rail back on
   * today, and the motion goes there the way the sheet moves anyway. Days that
   * hold today grow and shrink into the four in place. Days that leave today
   * out (another day, another week) first slide to today as the Today button
   * does, then grow into the four. A Next 4 page elsewhere just slides back.
   */
  const openFourDays = () => {
    setSelectedDay(null);
    if (view === '4day') {
      goToPage(0);
      return;
    }
    if (!isMonth && !days.includes(todayDate) && pageOffset !== 0) {
      goToPage(0);
      setViewAfterSlide('4day'); // after goToPage, which clears it
      return;
    }
    chooseView('4day', 0);
  };
  useEffect(() => {
    if (!viewAfterSlide || motion) return;
    setViewAfterSlide(null);
    chooseView(viewAfterSlide, 0);
    // (once the slide to today has landed, from today's page)
  }, [viewAfterSlide, motion]);
  const journalDay = railDay;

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
    date === todayDate && b.status === 'committed' && runsIn(b, running);

  // --- the day rail, the loads, the colours ---------------------------------
  const tree = useNodeTree();
  const isStartableTask = useCallback(
    (taskId: string) => {
      const n = tree.byId.get(taskId);
      if (n) return n.node_type === 'task';
      const a = agenda.allTasks.find((t) => t.task.id === taskId);
      return a ? a.kind === 'task' : true;
    },
    [tree, agenda.allTasks],
  );
  /** The colour picked for a block on the Agenda (its card's Colour row), or null: a task's own, or an event's. */
  const pickedHexOf = useCallback(
    (b: AgendaBlock): string | null => (b.blockKind === 'task' && b.taskId !== null ? agendaHexOf(tree.byId.get(b.taskId)) : (blockHexOf(b) ?? (isFocus(b) ? FOCUS_HEX : null))),
    [tree],
  );
  /**
   * A block's colour: the one picked for its task on the Agenda, else its task's
   * vision (null for a break, an event with none picked, or a task under no vision).
   */
  const colorOf = useCallback(
    (b: AgendaBlock): string | null =>
      b.blockKind === 'task' && b.taskId !== null ? (pickedHexOf(b) ?? projectVisionHex(tree, b.taskId)) : pickedHexOf(b),
    [tree, pickedHexOf],
  );
  /**
   * What a task block wears on the sheet: its picked colour, else its vision's
   * when it counts toward one, else the no-vision grey; an event, the one picked for it (null for none, and for a break).
   */
  const shownHexOf = useCallback(
    (b: AgendaBlock): string | null =>
      b.blockKind === 'task' ? (pickedHexOf(b) ?? (b.justified ? colorOf(b) : null) ?? NO_VISION_HEX) : pickedHexOf(b),
    [pickedHexOf, colorOf],
  );
  /** The colour picked for a new event being named. */
  const draftHex = !draftFields.isTask && draftFields.color ? visionHex(draftFields.color) : null;
  /** The task behind the clicked block, for its card's Colour row. */
  const selectedTask =
    selectedBlock?.blockKind === 'task' && selectedBlock.taskId !== null ? (tree.byId.get(selectedBlock.taskId) ?? null) : null;
  /** The project a task sits under, by name (null for an Unassigned item). */
  const projectOf = useCallback(
    (taskId: string | null): string | null => {
      if (taskId === null) return null;
      return ancestorsOf(tree, taskId).find((a) => a.node_type === 'project')?.title ?? null;
    },
    [tree],
  );
  /** A task's colour in the plans' cards and lists: as its block wears it. */
  const taskHexOf = useCallback((taskId: string): string => agendaHexOf(tree.byId.get(taskId)) ?? projectVisionHex(tree, taskId) ?? NO_VISION_HEX, [tree]);
  const dayStartOf = useCallback((inst: number) => localInstant(bucketDate(asEpochMillis(inst), 0, tz), 0, tz), [tz]);
  const clockFormat = useClockFormatPref();
  const clockOf = useMemo(() => makeClockOf(dayStartOf, clockFormat), [dayStartOf, clockFormat]);
  const windows = agenda.input.windows;
  /** How full each day on the page is (and the rail's day): one pass per day, memoised on the blocks. */
  const loads = useMemo(() => {
    const map = new Map<string, DayLoad>();
    for (const d of new Set([...days, railDay])) {
      map.set(d, dayLoad(d, blocksByDate.get(d) ?? EMPTY_BLOCKS, allDayByDate.get(d) ?? EMPTY_BLOCKS, windows, tz));
    }
    return map;
  }, [days, railDay, blocksByDate, allDayByDate, windows, tz]);
  const loadOf = useCallback(
    (d: string): DayLoad => loads.get(d) ?? dayLoad(d, blocksByDate.get(d) ?? EMPTY_BLOCKS, allDayByDate.get(d) ?? EMPTY_BLOCKS, windows, tz),
    [loads, blocksByDate, allDayByDate, windows, tz],
  );
  /** The rail's day: its blocks by start (superseded suggestions left out), its all-day items, its free gaps. */
  const railTimed = useMemo(
    () => [...(blocksByDate.get(railDay) ?? EMPTY_BLOCKS)].filter((b) => !b.superseded).sort((a, b) => a.startsAt - b.startsAt),
    [blocksByDate, railDay],
  );
  const railAllDay = allDaySlotsByDate.get(railDay) ?? EMPTY_SLOTS;
  const railGaps = useMemo<RailGap[]>(
    () => (railDay < todayDate ? [] : freeGaps(railDay, railTimed, windows, tz, { from: railDay === todayDate ? now : undefined, snapMin: snap })),
    [railDay, todayDate, railTimed, windows, tz, now, snap],
  );
  const railLive = useMemo(
    () => (liveSessions[0] ? { taskId: liveSessions[0].taskId, title: liveSessions[0].title, startsAt: liveSessions[0].startsAt } : null),
    [liveSessions],
  );
  const railNext = useMemo(
    () =>
      railDay === todayDate
        ? (railTimed.find(
            (b) =>
              b.status === 'committed' &&
              b.startsAt > now &&
              ((b.blockKind === 'task' && b.taskId !== null && !b.done && !blockedIds.has(b.taskId) && isStartableTask(b.taskId)) ||
                (isFocus(b) && b.focusTasks.some((t) => !t.done && !blockedIds.has(t.id) && isStartableTask(t.id)))),
          ) ?? null)
        : null,
    [railDay, todayDate, railTimed, now, blockedIds, isStartableTask],
  );
  /** The colours of the first few tasks to schedule (their own, else their vision's), for the dots on the To schedule button. */
  const dockDots = useMemo(
    () => shownTodo.slice(0, 6).map((t) => ({ id: t.task.id, hex: agendaHexOf(t.task) ?? (t.kind === 'task' ? projectVisionHex(tree, t.task.id) : null) })),
    [shownTodo, tree],
  );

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

  /**
   * The scheduler's input, its horizon stretched over every day on screen. The
   * hook plans from now to a week ahead, but a drop is allowed anywhere (§12.2),
   * the past included: a horizon starting now striped every earlier hour whole,
   * as if it were reserved. Back to the first day's midnight, the stripes are
   * only what really is in the way (reserved hours, blocking items). Forward,
   * the Week view is the calendar week, and next week's last days sit past the
   * hook's week.
   */
  function dragInput(): SchedulerInput {
    const { horizon } = agenda.input;
    const from = Math.min(horizon.from, localInstant(visFrom, 0, tz));
    const to = Math.max(horizon.to, localInstant(visTo, 24, tz));
    return from === horizon.from && to === horizon.to ? agenda.input : { ...agenda.input, horizon: { from: asEpochMillis(from), to: asEpochMillis(to) } };
  }

  function startTaskDrag({ task: item, schedulable: task, kind }: AgendaTask, x: number, y: number) {
    const ghostW = dayColumnWidth();
    const picked = agendaHexOf(item);
    // an Inbox item has no vision yet, so its block will land grey (unless a colour was picked for it)
    const grey = kind === 'activity' && picked === null;
    setDrag({
      hex: picked ?? (grey ? null : projectVisionHex(tree, task.id)),
      taskId: task.id,
      blockKind: 'task',
      durationMs: task.estimateMinutes * MS_PER_MIN,
      valid: validWindowsFor(task, dragInput()),
      title: item.title,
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
  const grabRow = useCallback(
    (t: AgendaTask, e: ReactMouseEvent) =>
      armPress(e, (x, y) => grabLatest.current(t, x, y)),
    [], // armPress only touches refs
  );
  /**
   * A row clicked rather than carried opens the task's details — or, while a
   * free gap is being filled, puts the task in it (when it fits) and slides the
   * list away to the day again.
   */
  const fillLatest = useRef<(t: AgendaTask) => boolean>(() => false);
  const openRow = useCallback((t: AgendaTask) => {
    if (carried.current) return;
    if (fillLatest.current(t)) return;
    detailLatest.current?.open(t.task.id);
  }, []);

  /** Drag lookup over EVERYTHING listed, not just `tasksById` — that map is the
   *  scheduler's view (estimated tasks only), so a block on an estimate-less task
   *  or an Inbox item would otherwise be un-draggable once placed. */
  const schedulableById = useMemo(
    () => new Map(agenda.allTasks.map((t) => [t.task.id, t.schedulable])),
    [agenda.allTasks],
  );

  /** A committed block can be pressed to carry (an anchored one then says it can't move — I7). */
  function canCarry(block: AgendaBlock): boolean {
    // in a plan only the tasks still to come move
    if (planner.marks) return planner.marks.free.has(block.id);
    return !(block.blockKind === 'task' && block.taskId !== null && !schedulableById.has(block.taskId));
  }

  /** `grabDate`: which day of an all-day item was pressed (its first when not said). */
  function startBlockDrag(block: AgendaBlock, x: number, y: number, blockW: number, grabMin?: number, grabDate?: string) {
    if (block.anchored) {
      // the mockup's answer to lifting an anchored item: it stays, and says why
      showToast(<><b>{block.title}</b> is anchored — it can't be moved</>);
      return;
    }
    const task = block.taskId ? schedulableById.get(block.taskId) : undefined;
    // the block's OWN length: a block resized to 2h stays 2h when moved,
    // rather than snapping back to the task's estimate. An all-day item has no
    // length of its own — carried into the hours it takes the task's estimate.
    const durationMs = block.allDay ? (task?.estimateMinutes ?? 60) * MS_PER_MIN : block.endsAt - block.startsAt;
    const slot = block.allDay ? allDaySlot(block, tz) : null;
    setDrag({
      taskId: block.taskId,
      blockKind: block.blockKind,
      blockId: block.id,
      ...(slot
        ? { allDayDate: slot.first, allDayDays: slot.days, allDayGrab: grabDate ? Math.min(slot.days - 1, Math.max(0, daysBetween(slot.first, grabDate))) : 0 }
        : { fromStart: block.startsAt }),
      was: { startsAt: block.startsAt, endsAt: block.endsAt, allDay: block.allDay },
      durationMs,
      valid: task ? validWindowsFor(task, dragInput()) : [],
      title: block.title,
      originX: x,
      originY: y,
      // held where it was pressed (within it: a short block is drawn taller
      // than it lasts); off the grid there is no such point — by its middle
      grabOffsetMin:
        grabMin !== undefined && !block.allDay && Number.isFinite(grabMin)
          ? Math.min(Math.max(0, grabMin), durationMs / MS_PER_MIN)
          : durationMs / MS_PER_MIN / 2,
      ghostW: blockW >= 40 && !block.allDay ? blockW : dayColumnWidth(),
      grey: !block.justified && pickedHexOf(block) === null,
      hex: colorOf(block),
    });
  }

  /** Where the carried card's top-left sits for a pointer at (x, y): just below and right of it. */
  const ghostAt = (x: number, y: number) => `translate3d(${Math.round(x + GHOST_DX)}px, ${Math.round(y + GHOST_DY)}px, 0)`;

  /**
   * The day under the carried card that is not an hour of the grid — a day's
   * header (its all-day lane) or a day of the month — as `kind:date`, so the
   * card can say where a drop there lands. A string, so React skips the render
   * while it stays the same day.
   */
  const [overDay, setOverDay] = useState<string | null>(null);

  /**
   * The card that follows the cursor. Positioned IMPERATIVELY on mousemove: the
   * Agenda re-render is heavy (a week of blocks plus two task lists), and doing
   * it per pointer sample would make the drag stutter. React owns whether the
   * card exists; the mouse owns where it is.
   */
  const ghostRef = useRef<HTMLDivElement | null>(null);
  /** The hours scrolled under a still pointer: say where it is again, so what is held follows them. */
  const replayPointer = useCallback(
    (x: number, y: number) => {
      calSync.touched = true; // the hours are where the user took them now
      document.elementFromPoint?.(x, y)?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1 }));
    },
    [calSync],
  );
  useEffect(() => {
    if (!drag) return;
    /**
     * Near the top or bottom of the hours, the card scrolls them (agenda-edge-scroll.ts),
     * one step a frame for as long as it stays there. Each step replays the pointer
     * where it is, so the outline and the card's time follow the hours moving under it.
     */
    const scroller = edgeScroller(
      () => calSync.all,
      (y) => {
        const g = ghostRef.current?.getBoundingClientRect();
        return g ? { top: g.top, bottom: g.bottom } : { top: y, bottom: y };
      },
      replayPointer,
    );
    const onMove = (e: MouseEvent) => {
      const el = ghostRef.current;
      if (el) el.style.transform = ghostAt(e.clientX, e.clientY);
      const over = document.elementFromPoint?.(e.clientX, e.clientY)?.closest<HTMLElement>('[data-drop-day]');
      setOverDay(over ? `${over.dataset.dropKind}:${over.dataset.dropDay}` : null);
      scroller.move(e.clientX, e.clientY);
    };
    // Escape puts it back where it was: nothing moves
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDrag(null);
      clearPreview();
    };
    // the hand stays closed while it carries
    document.body.classList.add('px-carrying');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('keydown', onKey);
    return () => {
      scroller.stop();
      document.body.classList.remove('px-carrying');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('keydown', onKey);
      setOverDay(null);
    };
  }, [drag, calSync, replayPointer]);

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

  /** "Thu 17 at 9:15am" / "Thu 17, all day": where a drop landed, as its toast says it. */
  const dayText = (date: string) => `${weekdayOf(date)} ${Number(date.slice(8))}`;
  const whenText = (date: string, start: Instant | null, allDayDays = 1) =>
    start === null ? `${daySpanText(date, addDays(date, allDayDays - 1))}, all day` : `${dayText(date)} at ${clockOf(start)}`;
  /** The first day an all-day item let go over `date` starts on: the day it is held by lands there. */
  const allDayFirst = (date: string, d: DragState): string => addDays(date, -(d.allDayGrab ?? 0));

  /**
   * Put the held item down on `date` — at `start`, or as the day's all-day item
   * when `start` is null — and say so in a toast with an Undo, as the mockup
   * does: a moved block goes back where it was, a new one is taken off again.
   * `full`: a task that found no free hour on the day and went in all-day.
   */
  async function place(d: DragState, date: string, start: Instant | null, full = false) {
    // in a plan the drop arranges the plan: nothing on the calendar moves
    if (planner.look) {
      if (start === null) showToast('Drop it on an hour: a plan holds times');
      else planner.put({ key: d.blockId ?? null, taskId: d.taskId, title: d.title }, start, d.durationMs);
      return;
    }
    const allDay = start === null;
    const from = allDay ? localInstant(date, 0, tz) : start;
    // an all-day item stays as many days long
    const allDayDays = d.allDayDays ?? 1;
    const to = allDay ? localInstant(addDays(date, allDayDays), 0, tz) : asEpochMillis(start + d.durationMs);
    const when = whenText(date, start, allDayDays);
    if (d.blockId && d.was) {
      const id = d.blockId;
      const was = d.was;
      const crossed = was.allDay !== allDay;
      // `allDay` given = the move lands in (or crosses to or from) the all-day row
      const move = (s: Instant, e: Instant, toAllDay: boolean) =>
        toAllDay || crossed
          ? commands.moveBlock(id, epochMillisToIso(s), epochMillisToIso(e), toAllDay)
          : commands.moveBlock(id, epochMillisToIso(s), epochMillisToIso(e));
      await move(from, to, allDay);
      showToast(<>Moved <b>{d.title}</b> to {when}</>, () => void move(was.startsAt, was.endsAt, was.allDay));
    } else if (d.taskId) {
      const id = await commands.createBlock({ taskId: d.taskId, startsAt: epochMillisToIso(from), endsAt: epochMillisToIso(to), ...(allDay ? { allDay: true } : null) });
      showToast(
        full ? <>No free hour on {dayText(date)} — <b>{d.title}</b> went in as all-day</> : <>Scheduled <b>{d.title}</b> · {when}</>,
        () => void commands.deleteBlock(id),
      );
    }
  }

  /** A drop is never refused (§12.2): anywhere is allowed, a clash is flagged. */
  async function dropAt(date: string, cellStart: Instant, clientX: number, clientY: number) {
    const d = dragRef.current;
    if (!d) return;
    // A placed block picked up and let go where it was lifted has not moved:
    // nothing is written. (A plain click never gets this far — see armPress.)
    if (d.blockId && Math.abs(clientX - d.originX) <= CLICK_SLOP && Math.abs(clientY - d.originY) <= CLICK_SLOP) {
      setDrag(null);
      clearPreview();
      return;
    }
    // an all-day item carried into the hours becomes a timed block
    await place(d, date, cellStart);
    setDrag(null);
    clearPreview();
  }

  /**
   * A drop on a day's header: the task (or block) is scheduled for that whole
   * day, as a calendar's all-day item — its day's local midnight to the next.
   * One that was all-day already keeps its length.
   */
  async function dropAllDay(date: string, full = false) {
    const d = dragRef.current;
    if (!d) return;
    setDrag(null);
    clearPreview();
    const first = allDayFirst(date, d);
    if (d.blockId && d.allDayDate === first) return; // let go where it already was
    await place(d, first, null, full);
  }

  /**
   * Where a drop on a day of the month puts the held item: a block keeps its
   * time of day; a task takes the day's first free slot that holds it (from now
   * on, today); null — the day's all-day item — for an all-day item, a day
   * gone by, or a day with no room. `full` says it was for want of room.
   */
  function monthDropAt(date: string, d: DragState): { start: Instant | null; full: boolean } {
    if (d.allDayDate !== undefined) return { start: null, full: false };
    if (d.blockId && d.fromStart !== undefined) {
      return { start: asEpochMillis(localInstant(date, 0, tz) + (d.fromStart - dayStartOf(d.fromStart))), full: false };
    }
    if (date < todayDate) return { start: null, full: false }; // no free time left in the past
    const at = firstFreeStart(date, d.durationMs / MS_PER_MIN, blocksByDate.get(date) ?? EMPTY_BLOCKS, windows, tz, {
      from: date === todayDate ? now : undefined,
      snapMin: snap,
    });
    return at === null ? { start: null, full: true } : { start: asEpochMillis(at), full: false };
  }

  /**
   * A drop on a day of the month: a block moved there keeps its time of day; a
   * task goes in the day's first free slot that holds it (from now on, today),
   * or is that day's all-day item when there is none; an all-day item becomes
   * that day's.
   */
  async function dropOnDay(date: string) {
    const d = dragRef.current;
    if (!d) return;
    if (d.blockId === undefined && d.taskId === null) return;
    const { start, full } = monthDropAt(date, d);
    if (start === null) return dropAllDay(date, full);
    setDrag(null);
    clearPreview();
    if (d.blockId && start === d.fromStart) return; // let go on the day it was on
    await place(d, date, start);
  }
  // Filling a free gap: a click on a task that fits puts it at the gap's start,
  // its estimate long; the list slides away and the day is back.
  fillLatest.current = (t: AgendaTask) => {
    const f = fillRef.current;
    if (!f) return false;
    const minutes = t.schedulable.estimateMinutes;
    if (minutes * MS_PER_MIN > f.end - f.start) return true; // too long: nothing happens (it is dimmed)
    setFill(null);
    setSchedOpen(false);
    const title = t.task.title;
    void commands
      .createBlock({
        taskId: t.task.id,
        startsAt: epochMillisToIso(asEpochMillis(f.start)),
        endsAt: epochMillisToIso(asEpochMillis(f.start + minutes * MS_PER_MIN)),
      })
      .then((id) => showToast(<>Scheduled <b>{title}</b> · {whenText(f.date, asEpochMillis(f.start))}</>, () => void commands.deleteBlock(id)));
    return true;
  };

  /**
   * The toast at the window's foot (mockup B's, in the Roadmap's glass): what
   * was just done, and an Undo when it can be taken back. A new one replaces the
   * last; each stays TOAST_MS.
   */
  const [toast, setToast] = useState<{ message: ReactNode; action?: GlassToastAction } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  function showToast(message: ReactNode, undo?: () => void) {
    window.clearTimeout(toastTimer.current);
    const action = undo
      ? {
          label: 'Undo',
          testId: 'agenda-toast-undo',
          onClick: () => {
            window.clearTimeout(toastTimer.current);
            setToast(null);
            undo();
          },
        }
      : undefined;
    setToast({ message, action });
    toastTimer.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  /**
   * Unschedule / delete from a block's card, with an Undo that puts it back —
   * a new block with everything the old one had (the scheduler's ids are its own).
   */
  const deleteWithUndo = (b: AgendaBlock) => {
    setSelectedBlockId(null);
    void commands.deleteBlock(b.id);
    const isTask = b.blockKind === 'task' && b.taskId !== null;
    showToast(isTask ? <><b>{b.title}</b> is back on the list</> : <>Deleted <b>{b.title}</b></>, () => recreateBlock(b));
  };
  function recreateBlock(b: AgendaBlock, id?: string) {
    void commands.createBlock({ ...blockAgain(b), ...(id ? { id } : null) });
  }

  // --- a new timeblock, drawn straight onto an empty slot or opened via toolbar -
  // (its state, `draft` / `draftFields`, is declared above: the all-day lane's height reads it)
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
  /**
   * Whether something was selected (a block's card open, or a new item being
   * named) as the current press began — read before the press closes it: the
   * card's outside press and the title field's blur both clear it before an
   * all-day lane's click arrives.
   */
  const selectedAtPress = useRef(false);
  const selectedBlockIdRef = useRef(selectedBlockId);
  selectedBlockIdRef.current = selectedBlockId;
  useEffect(() => {
    const onDown = () => {
      selectedAtPress.current = selectedBlockIdRef.current !== null || draftRef.current?.phase === 'naming';
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, []);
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
    // all day: the drafted day's local midnight → the one after its last day, in the header lane
    const startsAt = epochMillisToIso(f.allDay ? localInstant(d.date, 0, tz) : instantAt(d.date, d.startMin));
    const endsAt = epochMillisToIso(f.allDay ? localInstant(addDays(d.date, f.allDayDays), 0, tz) : instantAt(d.date, d.endMin));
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

    const title = f.title.trim() || (f.focusTasks ? FOCUS_TITLE : '');
    if (title === '') return;
    await commands.createBlock({
      taskId: null,
      blockKind: 'timeblock',
      title,
      startsAt,
      endsAt,
      ...(anchorType ? { anchorType } : {}),
      blocksOthers: f.blocksOthers,
      ...(f.color ? { color: f.color } : {}),
      ...(f.focusTasks ? { focusTasks: f.focusTasks } : {}),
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
    if (draftRef.current?.phase !== 'naming') return;
    if (isBareFocus(draftFieldsRef.current)) cancelDraft();
    else void commitDraft();
  }
  /**
   * Focus time is filled in over several clicks, so its title losing the focus does
   * not save it, as it does the others: a press outside its card and its slot does.
   */
  const settleLatest = useRef(settleDraft);
  settleLatest.current = settleDraft;
  const namingFocus = draft?.phase === 'naming' && draftFields.focusTasks !== null;
  useEffect(() => {
    if (!namingFocus) return undefined;
    const onDown = (e: MouseEvent) => {
      if (e.target instanceof Element && !e.target.closest('.px-tb-popover, .px-cal-draft, .px-cal-allday-item--draft')) settleLatest.current();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [namingFocus]);

  /**
   * A press on empty grid while something is selected — a placed block's card
   * open, or a new item being named — only closes it (the new item kept if it
   * has a title, as settleDraft does); the next press there starts a new one.
   * True when there was something to close.
   */
  function closeSelection(): boolean {
    if (!selectedAtPress.current) return false;
    selectedAtPress.current = false;
    settleDraft();
    setSelectedBlockId(null);
    return true;
  }

  function selectBlock(blockId: string) {
    if (planner.look) {
      setPlanBlock(blockId);
      return;
    }
    settleDraft();
    setSelectedBlockId(blockId);
    setSelectedDay(null);
  }

  selectLatest.current = selectBlock;

  /** A scheduled capture whose check was clicked, in its dialog (null: closed again; undefined: never asked for). */
  const [completing, setCompleting] = useState<Node | null | undefined>(undefined);
  /** A block's check. Done on its own day, the task is logged to the block, as My Day does. */
  function toggleDone(b: AgendaBlock, today: boolean): boolean {
    const node = b.taskId === null ? undefined : tree.byId.get(b.taskId);
    if (!node) return false;
    if (b.done) {
      void commands.uncheck(node.id);
      return true;
    }
    if (node.node_type === 'activity') {
      setCompleting(node);
      return false;
    }
    void commands.checkOff(node.id, today ? { completedInBlockId: b.id } : undefined);
    return true;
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
   * The header's Focus time: a session drafted in the first free hour of the day
   * picked, else of the days shown from today on; with none free, now (or 9 am on
   * a page without today).
   */
  function openFocusDraft() {
    const minuteOf = (at: number, date: string) => Math.round((at - localInstant(date, GRID_START_HOUR, tz)) / MS_PER_MIN);
    let date = days.includes(todayDate) ? todayDate : days[0]!;
    let startMin = date === todayDate ? Math.min(BODY_MINUTES - FOCUS_MINUTES, Math.ceil(Math.max(0, minuteOf(now, date)) / snap) * snap) : 9 * 60;
    for (const d of [railDay, ...days]) {
      if (d < todayDate || !days.includes(d)) continue;
      const free = firstFreeStart(d, FOCUS_MINUTES, blocksByDate.get(d) ?? EMPTY_BLOCKS, windows, tz, { from: d === todayDate ? now : undefined, snapMin: snap });
      if (free === null) continue;
      date = d;
      startMin = minuteOf(free, d);
      break;
    }
    setSelectedBlockId(null);
    setDraftFields({ ...INITIAL_DRAFT_FIELDS, isTask: false, title: FOCUS_TITLE, focusTasks: [] });
    setDraft({ col: days.indexOf(date), date, startMin, endMin: startMin + FOCUS_MINUTES, phase: 'naming' });
  }

  /**
   * A click on the free part of a day's all-day lane (under its number): the
   * create card, as for an hour slot, but for an all-day scheduled task. Turning
   * All day off in it puts the draft on the hours at 9 am, an hour long.
   */
  function openAllDayDraft(e: ReactMouseEvent<HTMLDivElement>, col: number, date: string) {
    if (e.target !== e.currentTarget) return; // an item, the "n+" or the draft itself keeps its own click
    draftAllDay(e, col, date);
  }
  /** The all-day create card for `date` (from its lane, or its head outside the U). */
  function draftAllDay(e: ReactMouseEvent<HTMLDivElement>, col: number, date: string) {
    if (e.button !== 0 || drag || resize || carried.current || planner.look) return;
    if (closeSelection()) return;
    const startMin = 9 * 60 - GRID_START_HOUR * 60;
    setSelectedBlockId(null);
    setDraftFields({ ...INITIAL_DRAFT_FIELDS, allDay: true });
    setDraft({ col, date, startMin, endMin: startMin + 60, phase: 'naming' });
  }

  /**
   * The right end of an all-day bar, held: it follows the pointer over the days
   * of its row, never short of its first. `onLast` hears each new last day,
   * `onDone` the one it was let go on (not when it never moved: that is a click).
   */
  const allDaySizing = useRef<(() => void) | null>(null);
  useEffect(() => () => allDaySizing.current?.(), []);
  function startAllDaySize(e: ReactMouseEvent<HTMLElement>, slot: Pick<AllDaySlot, 'first' | 'last'>, onLast: (last: string) => void, onDone?: (last: string) => void) {
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection; an item being named keeps its field's focus
    e.stopPropagation(); // it is not being carried
    const cols = [...(e.currentTarget.closest('.px-cal-days--head')?.querySelectorAll<HTMLElement>('[data-drop-day]') ?? [])];
    let last = slot.last;
    const onMove = (ev: MouseEvent) => {
      const over = (cols.find((c) => ev.clientX < c.getBoundingClientRect().right) ?? cols.at(-1))?.dataset.dropDay;
      if (over === undefined) return;
      const next = over < slot.first ? slot.first : over;
      if (next === last) return;
      last = next;
      carried.current = true; // the click this press ends in opens nothing
      onLast(next);
    };
    const stop = () => {
      allDaySizing.current = null;
      document.body.classList.remove('px-allday-sizing');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    const onUp = () => {
      stop();
      onDone?.(last);
    };
    allDaySizing.current?.();
    allDaySizing.current = stop;
    document.body.classList.add('px-allday-sizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }
  /** …of a placed item: saved when let go, with an Undo. */
  function sizeAllDayBlock(e: ReactMouseEvent<HTMLElement>, slot: AllDaySlot) {
    settleDraft();
    const { block: b, first } = slot;
    startAllDaySize(
      e,
      slot,
      (last) => setAllDaySize({ blockId: b.id, last }),
      (last) => {
        if (last === slot.last) {
          setAllDaySize(null);
          return;
        }
        const startsAt = epochMillisToIso(localInstant(first, 0, tz));
        // the bar stays as dragged until the move is in
        void commands.moveBlock(b.id, startsAt, epochMillisToIso(localInstant(addDays(last, 1), 0, tz)), true).finally(() => setAllDaySize(null));
        showToast(<><b>{b.title}</b> · {whenText(first, null, daysBetween(first, last) + 1)}</>, () => void commands.moveBlock(b.id, epochMillisToIso(b.startsAt), epochMillisToIso(b.endsAt), true));
      },
    );
  }

  /**
   * A press on EMPTY grid (the column itself, an hour line, or the faint logged
   * history) starts a draft at the snap line above the pointer. Anything placed
   * there — a block, its grips, the draft's own field — keeps its own press.
   */
  function startDraft(e: ReactMouseEvent<HTMLDivElement>, col: number, date: string) {
    if (e.button !== 0 || drag || resize || planner.look) return; // a plan arranges the tasks there are
    const t = e.target as HTMLElement;
    const empty = t === e.currentTarget || t.classList.contains('px-cal-line') || t.closest('.px-cal-entry:not(.px-cal-entry--live)') !== null;
    if (!empty) return;
    e.preventDefault(); // no text selection while sizing — and focus stays put, so…
    if (closeSelection()) return;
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

  /** Where the draft being named was pressed, for carrying it: the minute into it under the pointer. */
  const draftMove = useRef<{ startX: number; startY: number; grabMin: number; moved: boolean } | null>(null);

  /**
   * A press on the draft while it is being named. Held and moved, it carries the
   * draft to another time (or another day of the week) at the minute it was
   * grabbed, keeping its length; the create card follows and keeps what was typed.
   * The press keeps focus in the card, whose title field saves on blur.
   */
  function startDraftMove(e: ReactMouseEvent<HTMLDivElement>) {
    const d = draftRef.current;
    if (e.button !== 0 || !d || d.phase !== 'naming' || drag || resize) return;
    e.preventDefault();
    e.stopPropagation();
    const bodyTop = e.currentTarget.parentElement?.getBoundingClientRect().top ?? 0;
    const grabMin = ((e.clientY - bodyTop) / hourPx) * 60 - d.startMin;
    draftMove.current = { startX: e.clientX, startY: e.clientY, grabMin, moved: false };
    setDraft({ ...d, moving: true });
  }

  const draftMoving = draft?.moving === true;
  useEffect(() => {
    if (!draftMoving) return;
    const onMove = (e: MouseEvent) => {
      const p = draftMove.current;
      const d = draftRef.current;
      if (!p || !d) return;
      if (!p.moved && Math.abs(e.clientY - p.startY) <= CLICK_SLOP && Math.abs(e.clientX - p.startX) <= CLICK_SLOP) return;
      p.moved = true;
      // the day under the pointer (its own day while the pointer is off the week)
      let body: HTMLElement | null = null;
      for (const el of document.querySelectorAll<HTMLElement>('.px-cal-col-body[data-draft-col]')) {
        const r = el.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX < r.right) body = el;
      }
      body ??= document.querySelector<HTMLElement>(`.px-cal-col-body[data-draft-col="${d.col}"]`);
      if (!body) return;
      const col = Number(body.dataset.draftCol);
      const date = days[col];
      if (date === undefined) return;
      const len = d.endMin - d.startMin;
      const raw = ((e.clientY - body.getBoundingClientRect().top) / hourPx) * 60 - p.grabMin;
      const startMin = Math.max(0, Math.min(BODY_MINUTES - len, Math.round(raw / snap) * snap));
      if (col !== d.col || startMin !== d.startMin) setDraft({ ...d, col, date, startMin, endMin: startMin + len });
    };
    const onUp = () => {
      draftMove.current = null;
      const d = draftRef.current;
      if (d) setDraft({ ...d, moving: false });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draftMoving, snap, hourPx, days]);

  /** While the draft's bottom edge is held: the day's hour grid, and how far (minutes) the end lay below the press. */
  const draftResizePress = useRef<{ body: Element | null; offsetMin: number }>({ body: null, offsetMin: 0 });

  /**
   * A press on the bottom edge of the draft being named: held, the end follows
   * the pointer in snap steps (never shorter than one, never past the day's
   * last shown hour); the card's End and length follow. Focus stays in the card.
   */
  function startDraftResize(e: ReactMouseEvent<HTMLDivElement>) {
    const d = draftRef.current;
    if (e.button !== 0 || !d || d.phase !== 'naming' || drag || resize) return;
    e.preventDefault();
    e.stopPropagation(); // not a move of the whole draft
    const body = e.currentTarget.closest('.px-cal-col-body');
    const bodyTop = body?.getBoundingClientRect().top ?? 0;
    // the end stays where it is relative to the pointer, wherever on the grip it was pressed
    draftResizePress.current = { body, offsetMin: d.endMin - ((e.clientY - bodyTop) / hourPx) * 60 };
    setDraft({ ...d, resizing: true });
  }

  const draftResizing = draft?.resizing === true;
  useEffect(() => {
    if (!draftResizing) return;
    const onMove = (e: MouseEvent) => {
      const d = draftRef.current;
      if (!d) return;
      const p = draftResizePress.current;
      if (!p.body?.isConnected) return;
      // the day's top read live: the hours may have scrolled under the edge (edgeHeld below)
      const raw = ((e.clientY - p.body.getBoundingClientRect().top) / hourPx) * 60 + p.offsetMin;
      const endMin = Math.min(BODY_MINUTES, Math.max(d.startMin + snap, Math.round(raw / snap) * snap));
      if (endMin !== d.endMin) setDraft({ ...d, endMin });
    };
    const onUp = () => {
      const d = draftRef.current;
      if (d) setDraft({ ...d, resizing: false });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draftResizing, snap, hourPx]);

  /**
   * Near the top or bottom of the hours, a held new item (moved or stretched)
   * and a placed block's bottom edge scroll them, as a carried block does
   * (agenda-edge-scroll.ts); each step replays the pointer, so the item or its
   * end follows the hours moving under it.
   */
  const edgeHeld = draftMoving || draftResizing || resize !== null;
  useEffect(() => {
    if (!edgeHeld) return;
    const scroller = edgeScroller(() => calSync.all, (y) => ({ top: y, bottom: y }), replayPointer);
    const onMove = (e: MouseEvent) => scroller.move(e.clientX, e.clientY);
    window.addEventListener('mousemove', onMove);
    return () => {
      scroller.stop();
      window.removeEventListener('mousemove', onMove);
    };
  }, [edgeHeld, calSync, replayPointer]);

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
      label: `${fmtGridClock(GRID_START_HOUR, previewMin, clockFormat)} – ${fmtGridClock(GRID_START_HOUR, previewMin + durMin, clockFormat)}`,
    };
  }, [drag, previewCol, previewMin, days, blockingSpans, dayHours, tz]);

  /** Where the carried card says the item would land, or null while it is over no day. */
  let ghostWhere: string | null = null;
  if (drag) {
    const heldDate = previewCol === null ? undefined : days[previewCol];
    if (held && heldDate !== undefined) ghostWhere = planner.look && instantAt(heldDate, previewMin!) < now ? 'Already past' : `${dayText(heldDate)} · ${held.label}`;
    else if (overDay) {
      const [kind, date] = overDay.split(':') as [string, string];
      const start = kind === 'month' ? monthDropAt(date, drag).start : null;
      if (start === null) {
        const first = allDayFirst(date, drag);
        ghostWhere = `${daySpanText(first, addDays(first, (drag.allDayDays ?? 1) - 1))} · all day`;
      } else ghostWhere = `${dayText(date)} · ${clockOf(start)}`;
    }
  }

  const colActionsRef = useRef<DayColActions>(null as unknown as DayColActions);
  colActionsRef.current = {
    startDraft,
    startDraftMove,
    startDraftResize,
    settleDraft,
    canCarry,
    armPress,
    startBlockDrag,
    selectBlock,
    toggleDone,
    openTask: (taskId: string) => detail?.open(taskId),
    commands,
    startResize: (b, date, body, originY) => {
      setResize({ blockId: b.id, startInstant: b.startsAt, originEnd: b.endsAt, date, body, bodyTop: body?.getBoundingClientRect().top ?? 0, originY });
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
    // carried to another day, the card remounts there: the old title field's blur
    // as it goes must not save the draft mid-move
    commitDraft: () => {
      if (draftRef.current?.moving) return;
      void commitDraft();
    },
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
      void dropAt(date, instantAt(date, min), clientX, clientY);
    },
    carried,
  };

  // --- the rail column's actions --------------------------------------------
  /** A day picked (a header, a month day): the rail and its note show it. */
  const pickDay = useCallback((date: string) => {
    setSelectedDay(date);
    setSelectedBlockId(null);
  }, []);
  /** A press on a placed item outside the grid (the rail, a month day): held, it carries the block; a click opens it. */
  const pressBlock = (b: AgendaBlock, e: ReactMouseEvent, date?: string) => {
    settleDraft();
    if (b.status !== 'committed' || b.blockKind === 'break' || !canCarry(b)) return;
    e.preventDefault();
    armPress(e, (x, y) => startBlockDrag(b, x, y, 0, undefined, date));
  };
  const clickBlock = (b: AgendaBlock) => {
    if (carried.current) return;
    selectBlock(b.id);
  };
  /** A month day's items. Breaks stay off the month: they are a record of time taken, shown in the day and week only. */
  const monthDayOf = useCallback(
    (date: string): MonthDay => ({
      allDay: monthAllDayRows.get(date) ?? EMPTY_ROWS,
      timed: (blocksByDate.get(date) ?? EMPTY_BLOCKS)
        .filter((b) => !b.superseded && b.blockKind !== 'break')
        .sort((a, b) => a.startsAt - b.startsAt),
    }),
    [monthAllDayRows, blocksByDate],
  );
  const hasNote = useCallback((date: string) => noteByDate.has(date), [noteByDate]);
  /** A gap's Fill: the list comes up with only what fits it lit (again: stop filling). */
  const fillGap = (g: RailGap) => {
    if (fill && fill.date === railDay && fill.start === g.start) {
      setFill(null);
      return;
    }
    setFill({ date: railDay, start: g.start, end: g.end });
    setSchedOpen(true);
  };
  const closeSched = () => {
    setSchedOpen(false);
    setFill(null);
  };
  // Escape stops filling
  useEffect(() => {
    if (!fill) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFill(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [fill]);

  /** The rail column's height, so the To schedule list shows as many rows as fit in it. */
  const [sideH, setSideH] = useState(0);
  useLayoutEffect(() => {
    const el = todoRef.current;
    if (!el) return undefined;
    const measure = () => setSideH(el.clientHeight);
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /**
   * New task: a title field at the top of the To schedule list; Enter makes an
   * Unassigned task there. It shows once the list's + is pressed (or while it
   * holds a title); otherwise the list's hint has the place.
   */
  const [newTitle, setNewTitle] = usePersistedText('agenda.new-task');
  const [newOpen, setNewOpen] = useState(false);
  const newRef = useRef<HTMLInputElement | null>(null);
  /** Bumped by New task: once the field is drawn (and the list no longer inert), it takes the typing. */
  const [focusNew, setFocusNew] = useState(0);
  useLayoutEffect(() => {
    if (focusNew > 0) newRef.current?.focus({ preventScroll: true });
  }, [focusNew]);
  const openNewTask = () => {
    setFill(null);
    setNewOpen(true);
    setSchedOpen(true);
    setFocusNew((n) => n + 1);
  };
  // The rail, the To schedule list and the month are memoised (a drag re-renders this
  // screen once per snap line): the same handlers always, each calling the latest one.
  const sideRef = useRef<SideActions>(null as unknown as SideActions);
  sideRef.current = {
    pressBlock,
    pressRail: (b, e) => pressBlock(b, e, railDay),
    clickBlock,
    fillGap,
    openDay,
    dropOnDay: (date) => void dropOnDay(date),
    openNewTask,
    closeSched,
    clockIn: (taskId) => {
      if (timersApi) timersApi.requestClockIn(taskId);
      else void commands.clockIn(taskId);
    },
    clockOut: () => {
      const s = liveSessions[0];
      if (s) void commands.clockOut(s.id);
    },
  };
  const [sideActions] = useState<SideActions>(() => ({
    pressBlock: (b, e, date) => sideRef.current.pressBlock(b, e, date),
    pressRail: (b, e) => sideRef.current.pressRail(b, e),
    clickBlock: (b) => sideRef.current.clickBlock(b),
    fillGap: (g) => sideRef.current.fillGap(g),
    openDay: (date) => sideRef.current.openDay(date),
    dropOnDay: (date) => sideRef.current.dropOnDay(date),
    openNewTask: () => sideRef.current.openNewTask(),
    closeSched: () => sideRef.current.closeSched(),
    clockIn: (taskId) => sideRef.current.clockIn(taskId),
    clockOut: () => sideRef.current.clockOut(),
  }));
  const railNote = useMemo(
    () => (
      /* key by day so the editor re-initializes per day (J4/D3); defaults to today.
         `lock`: just the lock/pencil toggle here — managing the note
         (export, delete) belongs to the Journal screen. NoteSwap holds the
         outgoing day on screen long enough to fade it out. The formatting
         buttons and the lock show only while the note is hovered or written
         in (theme.css, "the Agenda's note at rest"). */
      <div className="px-agenda-journal" ref={journalRef}>
        {/* in the month the card changes size at once: days are clicked through there */}
        <AgendaJournal date={journalDay} glide={!isMonth} ctx={ctx} />
      </div>
    ),
    [journalDay, isMonth, ctx],
  );
  const schedHeadEnd = useMemo(
    () => (
      <>
        {/* a new task: a title field at the top of this list (it was the header's New task) */}
        <button type="button" className="px-ag-ib" data-testid="agenda-new-task" aria-label="New task" title="New task" onClick={sideActions.openNewTask}>
          <Ic name="plus" />
        </button>
        <button type="button" className="px-ag-ib" data-testid="agenda-sched-close" aria-label="Back to the day" title="Back to the day" onClick={sideActions.closeSched}>
          <Ic name="chevd" />
        </button>
      </>
    ),
    [sideActions],
  );
  const weekdays = useMemo(() => weekdayLabels(weekFormat), [weekFormat]);
  /** The gap being filled, as minutes of its day's grid. */
  const filling = useMemo(() => {
    if (!fill) return null;
    const from = localInstant(fill.date, GRID_START_HOUR, tz);
    return { date: fill.date, gap: { startMin: (fill.start - from) / MS_PER_MIN, endMin: (fill.end - from) / MS_PER_MIN } };
  }, [fill, tz]);
  const addNewTask = () => {
    const title = newTitle.trim();
    if (!title) return;
    setNewTitle('');
    const sortOrder = lastInboxSort === null ? initialSortOrder() : sortOrderBetween(lastInboxSort, null);
    void commands.createActivity({ title, sortOrder });
  };

  /** Focus time and Block time: a draft on the grid — from the month, the week opens first. */
  const [draftNext, setDraftNext] = useState<'focus' | 'block' | null>(null);
  const openHeaderDraft = (kind: 'focus' | 'block') => (kind === 'focus' ? openFocusDraft() : openBlockOffDraft());
  useEffect(() => {
    if (!draftNext || isMonth) return;
    setDraftNext(null);
    openHeaderDraft(draftNext);
    // (once the grid is back)
  }, [draftNext, isMonth]);
  const draftFromHeader = (kind: 'focus' | 'block') => {
    if (!isMonth) {
      openHeaderDraft(kind);
      return;
    }
    setDraftNext(kind);
    chooseView('week', pageFor('week', railDay));
  };

  /**
   * The page a view would show `date` on: what Day · Week · Month open at.
   * Next 4 always opens on today and the three after it, whatever day is picked.
   */
  const pageFor = (v: AgendaView, date: string): number => {
    if (v === 'day') return daysBetween(todayDate, date);
    if (v === '4day') return 0;
    if (v === 'month') {
      const months = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
      return months(date) - months(todayDate);
    }
    return Math.floor(daysBetween(weekStartOf(todayDate, weekFormat), weekStartOf(date, weekFormat)) / 7);
  };

  // --- the header's label ---------------------------------------------------
  const inView = isMonth ? days.filter((d) => d.slice(0, 7) === (monthFirst ?? '').slice(0, 7)) : days;
  const plannedInView = inView.reduce((sum, d) => sum + loadOf(d).planned, 0);
  const overInView = inView.filter((d) => loadOf(d).over).length;
  const atToday = isMonth ? (monthFirst ?? '').slice(0, 7) === todayDate.slice(0, 7) : days.includes(todayDate);
  /** Today is on show and is the day picked: the Today button has nowhere left to go, and leads to My Day. */
  const toMyDay = atToday && railDay === todayDate && onNavigate;
  /** The view picked: the one on show, or the one a slide to today is on its way to (the pill moves at once). */
  const pickedView = viewAfterSlide ?? view;
  const viewIndex = AGENDA_VIEWS.findIndex((o) => o.value === pickedView);

  return (
    <section className="px-agenda-view" ref={viewRef as RefObject<HTMLElement>}>
      <PageHead className="px-ag-head">
        <h1>{tr('Agenda')}</h1>
        <button
          className="px-btn px-ag-today"
          data-testid={toMyDay ? 'agenda-my-day' : 'week-today'}
          title={toMyDay ? 'Open My Day' : undefined}
          onClick={(e) => {
            // (the second press of a double click on Today is not for My Day)
            if (toMyDay) return void (e.detail < 2 && toMyDay('/'));
            setSelectedDay(null);
            goToPage(0);
          }}
        >
          {toMyDay ? 'My Day' : 'Today'}
        </button>
        <span className="px-ag-nav">
          <button className="px-btn px-btn--icon" data-testid="week-prev" aria-label="previous period" onClick={() => goToPage(pageOffset - 1)}><Ic name="chevl" /></button>
          <button className="px-btn px-btn--icon" data-testid="week-next" aria-label="next period" onClick={() => goToPage(pageOffset + 1)}><Ic name="chevr" /></button>
        </span>
        {/* The label's shape is a Settings preference; the days it names are not. */}
        {(() => {
          if (isMonth && monthFirst) {
            const label = `${MONTHS_SHORT[Number(monthFirst.slice(5, 7)) - 1]} ${monthFirst.slice(0, 4)}`;
            return (
              <span key={label} className={`px-page-sub px-ag-range${rangeDir ? ` px-ag-range--${rangeDir}` : ''}`} data-testid="week-range">
                {label}
              </span>
            );
          }
          const from = days[0] ?? '';
          const to = days.at(-1) ?? '';
          const range = formatAgendaRange(from, to, rangeFormat, weekFormat);
          const weekRange = formatWeekRange(from, to, weekFormat);
          return (
            <>
              <span key={range} className={`px-page-sub px-ag-range${rangeDir ? ` px-ag-range--${rangeDir}` : ''}`} data-testid="week-range">
                {view === 'day' && from ? `${weekdayOf(from)}, ${range}` : range}
              </span>
              {weekRange && rangeFormat !== 'week' && (
                <span key={weekRange} className={`px-tag px-tag--grey px-ag-week${rangeDir ? ` px-ag-range--${rangeDir}` : ''}`} data-testid="agenda-week">
                  {weekRange}
                </span>
              )}
            </>
          );
        })()}
        <PlanButton planner={planner} />
        <span className="px-page-sub px-ag-planned" data-testid="agenda-planned">
          <b>{fmtDuration(plannedInView)}</b> planned
          {overInView > 0 && <span className="px-ag-over"> · {overInView} day{overInView === 1 ? '' : 's'} over</span>}
        </span>
        {!isMonth && planner.world.days.includes(todayDate) && <BehindButton planner={planner} />}
        {!isMonth && shownDays < span && (
          <span className="px-page-sub" data-testid="span-capped">showing {shownDays} of {span} — widen the window for more</span>
        )}
        <PageActions>
          <div className="px-ag-vseg" role="group" aria-label="view" data-testid="view-picker" style={{ '--i': viewIndex, '--n': AGENDA_VIEWS.length } as CSSProperties}>
            <span className="px-ag-vseg-pill" aria-hidden="true" />
            {AGENDA_VIEWS.map((o) => (
              <button
                key={o.value}
                type="button"
                className={`px-ag-vseg-btn${pickedView === o.value ? ' px-ag-vseg-btn--on' : ''}`}
                data-testid={`view-${o.value}`}
                aria-pressed={pickedView === o.value}
                // opens on the day the rail is showing, and the rail stays on it
                // (Next 4: on today, see openFourDays)
                onClick={() => {
                  if (o.value === '4day') {
                    openFourDays();
                    return;
                  }
                  const d = railDay;
                  chooseView(o.value, pageFor(o.value, d));
                  setSelectedDay(d === todayDate ? null : d);
                }}
              >
                {o.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="px-btn"
            data-testid="agenda-focus-time"
            aria-label="Focus time"
            title={tr(`Focus time: one session for up to ${MAX_FOCUS_TASKS} tasks`)}
            disabled={planner.open || planner.look !== null}
            onClick={() => draftFromHeader('focus')}
          >
            <Ic name="target" /> <span className="px-ag-hb-t">Focus time</span>
          </button>
          <button
            type="button"
            className="px-btn"
            data-testid="agenda-block-time"
            aria-label="Block time"
            title="Block time with a reason"
            // (a plan arranges tasks; blocked time is the calendar's, the same in every plan)
            disabled={planner.open || planner.look !== null}
            onClick={() => draftFromHeader('block')}
          >
            <Ic name="lock" /> <span className="px-ag-hb-t px-ag-hb-t--first">Block time</span>
          </button>
        </PageActions>
      </PageHead>

      <div
        className={`px-agenda${stacked ? ' px-agenda--stack' : ''}${narrow ? ' px-agenda--narrow' : ''}${isMonth ? ' px-agenda--month' : ''}`}
        data-testid="agenda-layout"
        data-layout={stacked ? (narrow ? 'narrow' : 'stack') : 'side'}
        data-view={view}
        data-hour-px={hourPx}
        style={{ '--px-cal-h': `${calHeight}px`, ...(drag || resize || sizing ? { userSelect: 'none' } : null) } as CSSProperties}
      >
        {/* the day rail (left), the To schedule button at its foot, and the
            list that button brings up over it — every row drags onto the calendar */}
        <div className={`px-ag-side${schedOpen ? ' px-ag-side--sched' : ''}`} ref={todoRef} data-testid="agenda-side">
          <div className="px-ag-rail-wrap" aria-hidden={schedOpen || undefined} inert={schedOpen}>
            {planner.look ? (
              <PlanChanges planner={planner} hexOf={taskHexOf} clockOf={clockOf} dateOf={(at) => bucketDate(asEpochMillis(at), 0, tz)} onPoint={setPlanPoint} />
            ) : (
            <AgendaRail
              date={railDay}
              isToday={railDay === todayDate}
              now={now}
              load={loadOf(railDay)}
              timed={railTimed}
              allDay={railAllDay}
              gaps={railGaps}
              fillStart={fill && fill.date === railDay ? fill.start : null}
              live={railDay === todayDate ? railLive : null}
              next={railNext}
              selectedBlockId={selectedBlockId}
              running={running}
              blocked={blockedIds}
              isTask={isStartableTask}
              clockOf={clockOf}
              projectOf={projectOf}
              colorOf={colorOf}
              onPressBlock={sideActions.pressRail}
              onClickBlock={sideActions.clickBlock}
              onFill={sideActions.fillGap}
              onClockIn={sideActions.clockIn}
              onClockOut={sideActions.clockOut}
              note={railNote}
            />
            )}
          </div>

          <button
            type="button"
            className="px-ag-dock"
            data-testid="agenda-sched-open"
            aria-expanded={schedOpen}
            title="Show the tasks to schedule"
            tabIndex={schedOpen ? -1 : 0}
            onClick={() => setSchedOpen(true)}
          >
            <Ic name="inbox" />
            <b>To schedule</b>
            <span className="px-ag-dock-dots" aria-hidden="true">
              {dockDots.map((d) => (
                <i key={d.id} style={d.hex ? ({ '--px-vc': d.hex } as CSSProperties) : undefined} />
              ))}
            </span>
            <span className="px-ag-dock-c" data-testid="agenda-sched-count">{shownTodo.length}</span>
            <Ic name="chevd" className="px-ag-dock-chev" />
          </button>

          <div
            className={`px-ag-sched${fill ? ' px-ag-sched--fill' : ''}`}
            data-testid="agenda-sched"
            data-open={schedOpen ? 'true' : 'false'}
            aria-hidden={!schedOpen || undefined}
            inert={!schedOpen}
          >
            {fill ? (
              <div className="px-ag-sched-fit" data-testid="agenda-fill">
                <Ic name="clock" />
                <span className="px-ag-sched-fit-tx">
                  <span>
                    Filling <b>{fmtDuration((fill.end - fill.start) / MS_PER_MIN)}</b> · {weekdayOf(fill.date)} {Number(fill.date.slice(8))} at {clockOf(fill.start)}
                  </span>
                  <small>Click a task that fits</small>
                </span>
                <button type="button" className="px-ag-ib" data-testid="agenda-fill-stop" aria-label="Stop filling" onClick={() => setFill(null)}>
                  <Ic name="x" />
                </button>
              </div>
            ) : newOpen || newTitle ? (
              <form
                className="px-ag-sched-new"
                onSubmit={(e) => {
                  e.preventDefault();
                  addNewTask();
                }}
              >
                <Ic name="plus" />
                <input
                  ref={newRef}
                  className="px-ag-sched-input"
                  data-testid="agenda-new-task-title"
                  placeholder="New task…"
                  aria-label="New task"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  // left empty, the field gives its place back to the hint
                  onBlur={(e) => {
                    if (!e.currentTarget.value.trim()) setNewOpen(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setNewTitle('');
                      setNewOpen(false);
                      e.currentTarget.blur();
                    }
                  }}
                />
              </form>
            ) : (
              <p className="px-ag-sched-hint" data-testid="agenda-sched-hint">
                Drag a task onto the calendar, or press <b>Fill</b> on a free gap in the day.
              </p>
            )}
            <AgendaTaskList
              rowCap={schedRows(sideH)}
              todo={shownTodo}
              all={agenda.allTasks}
              now={now}
              hydrated={hydrated}
              running={running}
              draggingId={drag?.taskId ?? undefined}
              onGrab={grabRow}
              onOpen={openRow}
              fitMinutes={fill ? (fill.end - fill.start) / MS_PER_MIN : null}
              headEnd={schedHeadEnd}
            />
          </div>

          {/* a clicked block's details lie over the rail: the calendar stays in view beside it */}
          {selectedBlock && (
            <TimeblockEditCard
              block={selectedBlock}
              todayDate={todayDate}
              allTasks={agenda.allTasks}
              commands={commands}
              dateOf={(inst) => bucketDate(inst, 0, tz)}
              minutesOf={(inst) => Math.round((inst - localInstant(bucketDate(inst, 0, tz), 0, tz)) / MS_PER_MIN)}
              toIso={(date, mins) => epochMillisToIso(localInstant(date, 0, tz, mins))}
              dayBounds={(date, count) => ({ startsAt: epochMillisToIso(localInstant(date, 0, tz)), endsAt: epochMillisToIso(localInstant(addDays(date, count), 0, tz)) })}
              onOpenTask={(taskId) => detail?.open(taskId)}
              onClose={() => setSelectedBlockId(null)}
              onDelete={deleteWithUndo}
              pool={
                isFocus(selectedBlock) && (
                  <FocusBlockPool
                    key={selectedBlock.id}
                    block={selectedBlock}
                    tasks={selectedBlock.focusTasks}
                    all={agenda.allTasks}
                    now={now}
                    isToday={
                      selectedBlock.allDay
                        ? allDayDates(asEpochMillis(selectedBlock.startsAt), asEpochMillis(selectedBlock.endsAt), tz).includes(todayDate)
                        : bucketDate(selectedBlock.startsAt, 0, tz) === todayDate
                    }
                    commands={commands}
                    onOpen={(taskId) => detail?.open(taskId)}
                  />
                )
              }
            >
              {selectedTask && (
                <AgendaTaskColor
                  key={`color-${selectedBlock.id}`}
                  task={selectedTask}
                  autoHex={(selectedBlock.justified ? projectVisionHex(tree, selectedTask.id) : null) ?? NO_VISION_HEX}
                  commands={commands}
                />
              )}
              {selectedBlock.blockKind === 'timeblock' && (
                <AgendaEventColor key={`color-${selectedBlock.id}`} picked={blockColorOf(selectedBlock)} onPick={(color) => void commands.updateBlock({ id: selectedBlock.id, color })} />
              )}
              <BlockTagsPanel key={`tags-${selectedBlock.id}`} blockId={selectedBlock.id} ctx={ctx} />
            </TimeblockEditCard>
          )}
        </div>

        <div
          className={`px-agenda-cal${planner.open ? ' px-agenda-cal--back' : ''}${planner.look ? ' px-agenda-cal--plan' : ''}${planner.look && planPoint === 'moved' ? ' px-agenda-cal--moved' : ''}`}
          ref={calRef}
          data-testid="agenda-cal"
        >
        {isMonth && monthGrid ? (
          <AgendaMonth
            weeks={monthGrid}
            month={(monthFirst ?? todayDate).slice(0, 7)}
            weekdays={weekdays}
            weekFormat={weekFormat}
            todayDate={todayDate}
            selectedDay={selectedDay}
            selectedBlockId={selectedBlockId}
            dragActive={drag !== null}
            slide={monthTurn.dir}
            turn={monthTurn.n}
            strip={monthPan?.weeks ?? null}
            running={running}
            now={now}
            dayOf={monthDayOf}
            loadOf={loadOf}
            hasNote={hasNote}
            colorOf={shownHexOf}
            clockOf={clockOf}
            onSelectDay={pickDay}
            onOpenDay={sideActions.openDay}
            onDropDay={sideActions.dropOnDay}
            onPressBlock={sideActions.pressBlock}
            onClickBlock={sideActions.clickBlock}
          />
        ) : (
        /* one grid per row; a narrow window simply gets fewer columns rather
           than a sideways scrollbar. */
        <div className="px-cal-rows" style={{ '--px-view': `${viewportPx}px` } as CSSProperties} inert={planner.open} aria-hidden={planner.open || undefined}>
        {shownRows.map((rowDays, r) => {
        // A day of the resting page has its index; a day only passing through a
        // motion has none — it wears no test ids and takes no drop.
        const stripStyle = { '--px-days': rowDays.length, '--px-per': motion?.kind === 'slide' ? motion.perRow : stripMoving ? perRow : rowDays.length } as CSSProperties;
        const stripClass = `px-cal-days${stripMoving ? ' px-cal-days--moving' : ''}`;
        /**
         * The page's days, and the days only passing through before and after them
         * (a slide, a scroll): an all-day bar runs across one such stretch, and
         * each packs its rows for itself, as it does at rest.
         */
        const stretches: string[][] = [];
        rowDays.forEach((d, i) => {
          if (i > 0 && dayIndex.has(d) === dayIndex.has(rowDays[i - 1]!)) stretches.at(-1)!.push(d);
          else stretches.push([d]);
        });
        const passingAllDay = new Map(stretches.filter((s) => !dayIndex.has(s[0]!)).flatMap((s) => [...allDayRows(allDayItems, tz, s)]));
        const colClass = (date: string) => `px-cal-col${selectedDay === date ? ' px-cal-col--sel' : ''}${date === todayDate ? ' px-cal-col--today' : ''}`;
        return (
        <div key={r} className="px-cal-grid" data-testid={`cal-row-${r}`}>
          {/* the day headers stay put; only the hours under them scroll */}
          <div className="px-cal-corner px-cal-corner--head" />
          <div className={`${stripClass} px-cal-days--head${drag ? ' px-cal-days--dropping' : ''}`} data-row={r} style={stripStyle}>
          {rowDays.map((date) => {
            const col = dayIndex.get(date) ?? -1;
            const tid = (id: string) => (col >= 0 ? id : undefined);
            const allDay = (col >= 0 ? allDayRowsByDate : passingAllDay).get(date) ?? EMPTY_ROWS;
            // three thin rows at most, then how many more there are; opened, all of them
            const allDayShown: (AllDaySlot | 'draft' | null)[] = allDayOpen ? [...allDay] : allDay.slice(0, ALL_DAY_MAX_ROWS);
            const allDayHidden = allDay.slice(ALL_DAY_MAX_ROWS).filter((s) => s !== null).length;
            // an item being named, in its own row (under the three when they are full)
            if (allDayDraftRow !== null && col >= 0 && allDayDraftDates.includes(date)) {
              const at = allDayOpen ? allDayDraftRow : Math.min(allDayDraftRow, ALL_DAY_MAX_ROWS);
              while (allDayShown.length < at) allDayShown.push(null);
              allDayShown[at] = 'draft';
            }
            const beside = stretches.find((s) => s.includes(date)) ?? [date];
            /** What the day's name and number say on hover: its load and the double-click — never the note's words. */
            const dayTitle = `${loadText(loadOf(date))}${span > 1 ? '\nDouble-click to open this day on its own' : ''}`;
            return (
            <div
              key={date}
              className={colClass(date)}
              // the whole header takes a drop: the task becomes the day's all-day item
              onMouseUp={drag && col >= 0 ? () => void dropAllDay(date) : undefined}
              // the carried card reads "all day" over it
              data-drop-day={col >= 0 ? date : undefined}
              data-drop-kind="allday"
            >
              <div
                className={`px-cal-col-head${selectedDay === date ? ' px-cal-col-head--sel' : ''}${date === todayDate ? ' px-cal-col-head--today' : ''}${col >= 0 ? ' px-cal-col-head--open' : ''}`}
                aria-current={date === todayDate ? 'date' : undefined}
                data-testid={tid(`day-head-${col}`)}
                data-date={date}
                role="button"
                tabIndex={0}
                // inside the U under the day's name and number (its pentagon too) a
                // click picks the day: the rail beside the sheet shows it; the
                // corners below the U are a new all-day item, as the lane under them is
                onClick={(e) => (col >= 0 && headZone(e) === 'allday' ? draftAllDay(e, col, date) : pickDay(date))}
                // …and a double-click inside the U opens that day on its own (the
                // Day view, paged to it); its first click has already picked it
                onDoubleClick={(e) => {
                  if (col >= 0 && span > 1 && headZone(e) === 'day') openDay(date);
                }}
                // the day's tooltip shows inside the U only, not over the empty corners (set on the node: no re-render per move)
                onMouseMove={(e) => {
                  if (col < 0) return;
                  const tip = headZone(e) === 'day' ? dayTitle : '';
                  if (e.currentTarget.title !== tip) e.currentTarget.title = tip;
                }}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    pickDay(date);
                  }
                }}
              >
                <span className="px-cal-wd">
                  {/* today's dot: just left of the day's name, level with the gap between it and the number */}
                  {date === todayDate && <span className="px-cal-today-dot" data-testid={tid('today-dot')} aria-label="today" role="img" />}
                  {/* its own box: the name glides to the month's weekday row and back (agendaUnfold.ts) */}
                  <span className="px-cal-wd-t">{DAY_LABEL[new Date(`${date}T00:00:00Z`).getUTCDay()]}</span>
                  {/* the plan it follows, in a week that follows more than one */}
                  {planner.letterOn(date) && <span className="px-cal-wd-plan" data-testid={tid(`day-plan-${col}`)}>{planner.letterOn(date)}</span>}
                  {/* testid keeps the `note-dot-` name the specs already address it by. */}
                  {noteByDate.has(date) && (
                    <span className="px-note-ic" data-testid={tid(`note-dot-${date}`)} role="img" aria-label="has note">
                      <Ic name="note" />
                    </span>
                  )}
                </span>
                <span className="px-cal-dn"> {date.slice(8)}</span>
                <LoadPentagon load={loadOf(date)} size={12} testId={tid(`day-load-${col}`)} />
              </div>
              {/* the day's all-day items, a calendar's all-day lane */}
              <div
                className={`px-cal-allday${col >= 0 ? ' px-cal-allday--open' : ''}${allDayScrolls ? ' px-cal-allday--scroll' : ''}`}
                data-testid={tid(`allday-${col}`)}
                style={{ height: allDayPx }}
                // the free part of the lane, under the day's number: a new all-day item
                onClick={col >= 0 ? (e) => openAllDayDraft(e, col, date) : undefined}
              >
                {allDayShown.map((slot, row) => {
                  if (slot === null) return <div key={`gap-${row}`} className="px-run" />;
                  /** This day's piece of a bar drawn across all its days (theme.css `.px-run`). */
                  const run = allDayRun(slot === 'draft' ? { first: date, last: date, ...(allDayDraft && { first: allDayDraft.date, last: allDayDraftDates.at(-1)! }) } : slot, date, beside);
                  const runClass = `px-run${run.before ? ' px-run--before' : ''}${run.after ? ' px-run--after' : ''}`;
                  const runStyle = { '--px-at': run.at, '--px-of': run.of } as CSSProperties;
                  /** The item's first piece here: the one with its test id, and a stop for the keyboard. */
                  const lead = run.at === 0;
                  const end = !run.after && run.at === run.of - 1;
                  if (slot === 'draft') {
                    if (!allDayDraft) return null;
                    // a new all-day item being named: its bar, with the create card by its first day
                    return (
                      <div key="draft" className={runClass} style={runStyle}>
                        <div
                          className={`px-cal-allday-item px-cal-allday-item--draft${draftHex ? ' px-cal-allday-item--colored' : ''}`}
                          data-testid={lead ? 'allday-draft' : `allday-draft-${date}`}
                          style={draftHex ? ({ '--px-vc': draftHex } as CSSProperties) : undefined}
                        >
                          {draftFields.title.trim() || tr('New all-day task')}
                          {end && (
                            <span
                              className="px-cal-allday-grip"
                              data-testid="allday-draft-grip"
                              onMouseDown={(e) =>
                                startAllDaySize(e, { first: allDayDraft.date, last: allDayDraftDates.at(-1)! }, (last) => patchDraftFields({ allDayDays: daysBetween(allDayDraft.date, last) + 1 }))
                              }
                            />
                          )}
                        </div>
                        {date === allDayDraft.date && (
                          <TimeblockCreateCard
                            date={allDayDraft.date}
                            todayDate={todayDate}
                            startMinOfDay={GRID_START_HOUR * 60 + allDayDraft.startMin}
                            endMinOfDay={GRID_START_HOUR * 60 + allDayDraft.endMin}
                            fields={draftFields}
                            availableTasks={agenda.todo}
                            allTasks={agenda.allTasks}
                            cardRef={createCardRef}
                            placement={col >= days.length - 1 && days.length > 1 ? 'left' : 'right'}
                            onChangeFields={patchDraftFields}
                            onChangeTimes={(nextStart, nextEnd) => colActionsRef.current.updateDraftTimes(allDayDraft, nextStart, nextEnd)}
                            onCommit={() => void commitDraft()}
                            onCancel={cancelDraft}
                          />
                        )}
                      </div>
                    );
                  }
                  const b = slot.block;
                  // a task is a solid bar in its colour, as in the month (picked, else its vision's, else the no-vision grey); so is an event with one
                  const fill = shownHexOf(b);
                  return (
                  <div key={b.id} className={runClass} style={runStyle}>
                  <div
                    className={[
                      'px-cal-allday-item',
                      fill ? 'px-cal-allday-item--fill' : '',
                      !b.justified && !fill ? 'px-cal-allday-item--unjustified' : '',
                      b.blockKind === 'timeblock' ? 'px-cal-allday-item--timeblock' : '',
                      b.status === 'suggested' ? 'px-cal-allday-item--suggested' : '',
                      b.done === true ? 'px-cal-allday-item--done' : '',
                      b.id === selectedBlockId ? 'px-cal-allday-item--sel' : '',
                    ].filter(Boolean).join(' ')}
                    data-testid={tid(lead ? `allday-block-${b.id}` : `allday-block-${b.id}-${date}`)}
                    data-bid={b.id}
                    role="button"
                    tabIndex={lead ? 0 : -1}
                    aria-hidden={!lead || undefined}
                    title={`${b.title} · ${slot.days > 1 ? `${daySpanText(slot.first, slot.last)}, ` : ''}all day`}
                    style={{ cursor: b.anchored ? 'pointer' : 'grab', ...(fill ? { '--px-vc': fill } : null) } as CSSProperties}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      settleDraft();
                      if (b.status !== 'committed' || !canCarry(b)) return;
                      e.preventDefault();
                      // held (or clearly dragged) to carry it; a click opens it
                      armPress(e, (x, y) => startBlockDrag(b, x, y, 0, undefined, date));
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
                    {b.done != null && b.status === 'committed' && !b.superseded && !planner.look && (
                      <BlockCheck
                        bar
                        title={b.title}
                        done={b.done}
                        blocked={blockedIds.has(b.taskId!)}
                        testId={tid(lead ? `allday-check-${b.id}` : `allday-check-${b.id}-${date}`)}
                        tabIndex={lead ? undefined : -1}
                        onPress={settleDraft}
                        onToggle={() => toggleDone(b, slot.first <= todayDate && todayDate <= slot.last)}
                      />
                    )}
                    {b.anchored && <span aria-label="anchored">🔒 </span>}
                    {/* every piece says the same, or the title would not meet itself across the days */}
                    <RunningDot running={slot.first <= todayDate && todayDate <= slot.last && isLive(b, todayDate)} />
                    {b.title}
                    {end && col >= 0 && b.status === 'committed' && !b.anchored && !planner.look && canCarry(b) && (
                      <span className="px-cal-allday-grip" data-testid={`allday-grip-${b.id}`} onMouseDown={(e) => sizeAllDayBlock(e, slot)} />
                    )}
                  </div>
                  </div>
                  );
                })}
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

          <CalScroll height={viewportPx} hourPx={hourPx} sync={calSync} spanChange={motion?.kind === 'size'} testId={`cal-scroll-${r}`}>
          <div className="px-cal-body-row">
          <div className="px-cal-gutter" style={{ height: bodyHeight }}>
            {/* reserved hours, a light grey under the labels */}
            {reservedBands.map((s) => (
              <div
                key={s.start}
                className="px-cal-gutter-reserved"
                data-testid={`gutter-reserved-${s.start}`}
                title={tr('Reserved hours (Settings)')}
                style={{ top: ((s.start - GRID_START_HOUR * 60) / 60) * hourPx, height: ((s.end - s.start) / 60) * hourPx }}
              />
            ))}
            {/* from 1am: midnight's label would sit on the very top edge */}
            {GUTTER_HOURS.map((i) => (
              <div key={i} className="px-cal-hour-label" style={{ top: (i + 1) * hourPx }}>{fmtHour(GRID_START_HOUR + i + 1, clockFormat)}</div>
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
            // an all-day draft is named in the day's lane, not on its hours
            const colDraft = draft !== null && draft.col === col && draft !== allDayDraft ? draft : null;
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
                waiting={blockedIds}
                selectedBlockId={colSelectedBlock}
                resizingBlockId={colResizingBlock}
                resizeEnd={colResizingBlock ? resizeEnd : null}
                draft={colDraft}
                draftFields={colDraft ? draftFields : null}
                todo={agenda.todo}
                allTasks={agenda.allTasks}
                createCardRef={createCardRef}
                dragActive={drag !== null}
                dragDurationMs={drag?.durationMs ?? 0}
                blockedRegions={(live && blockedRegions?.[col]) || EMPTY_REGIONS}
                previewMin={hasPreview ? previewMin : null}
                held={hasPreview ? held : null}
                actionsRef={colActionsRef}
                colorOf={shownHexOf}
                plan={planner.marks}
                fillGap={filling?.date === date ? filling.gap : null}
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
        )}
        {planner.open && (
          <PlansOverview
            planner={planner}
            blocks={planner.calendar}
            weekText={planner.world.days.includes(todayDate) ? null : formatAgendaRange(planner.world.days[0]!, planner.world.days.at(-1)!, rangeFormat, weekFormat)}
            hexOf={taskHexOf}
            clockOf={clockOf}
          />
        )}
        <PlanBar planner={planner} onShowMoved={(on) => setPlanPoint(on ? 'moved' : null)} onShowOut={() => setSchedOpen(true)} />
      </div>
      </div>

      {/* The carried item, as mockup B carries it: a small card just below and
          right of the cursor, its title over where it would land — the day and
          its times over the hours, "all day" over a day's header, the day's
          slot over a day of the month — and its length while over none.
          `pointer-events: none` is load-bearing: without it the card sits under
          the pointer and eats the mouseup the calendar needs to receive the drop. */}
      {drag && (
        <div
          ref={ghostRef}
          className={`px-drag-ghost${drag.grey ? ' px-drag-ghost--grey' : ''}${held?.clash ? ' px-drag-ghost--clash' : ''}`}
          data-testid="drag-ghost"
          aria-hidden="true"
          style={{
            transform: ghostAt(drag.originX, drag.originY),
            ...(drag.blockKind === 'task' ? { '--px-vc': drag.hex ?? NO_VISION_HEX } : null),
          } as CSSProperties}
        >
          <b className="px-drag-ghost-title">{drag.title}</b>
          {ghostWhere !== null ? (
            <span className="px-drag-ghost-m" data-testid="drag-ghost-time">
              {held?.clash && <Ic name="alert" className="px-drag-ghost-warn" title={held.clash} />}
              {ghostWhere}
            </span>
          ) : (
            <span className="px-drag-ghost-m">{fmtGhostLength(drag.durationMs)}</span>
          )}
        </div>
      )}
      {/* a change pointed at in a plan's list is lit on the sheet */}
      {planner.look && planPoint !== null && planPoint !== 'moved' && <style>{`[data-bid="${planPoint}"] { box-shadow: 0 0 0 2px var(--px-vc), var(--px-shadow-pop); z-index: 5; }`}</style>}
      {planner.look && planBlock !== null && (() => {
        const el = calRef.current?.querySelector<HTMLElement>(`[data-bid="${planBlock}"]`);
        return el && <PlanBlockCard key={planBlock} planner={planner} blockKey={planBlock} anchor={el} projectOf={projectOf} whenOf={(at) => `${weekdayOf(bucketDate(asEpochMillis(at), 0, tz))} ${clockOf(at)}`} onClose={() => setPlanBlock(null)} />;
      })()}
      {/* the placed item it was lifted from stays where it was, faded (mockup B) */}
      {drag?.blockId && <style>{`[data-bid="${drag.blockId}"] { opacity: .35; }`}</style>}

      {completing !== undefined && <CompleteCapture activity={completing} commands={commands} onClose={() => setCompleting(null)} />}

      <GlassToast
        message={toast?.message ?? null}
        action={toast?.action}
        className={`px-rf-toast px-ag-toast${planner.look ? ' px-ag-toast--up' : ''}`}
        role="status"
        data-testid="agenda-toast"
      />
    </section>
  );
}
