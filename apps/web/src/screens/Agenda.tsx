/**
 * Agenda (§12.2, §10 client mode): the day's note on the LEFT, the week calendar
 * in the middle, a task panel on the RIGHT (components/AgendaTaskList.tsx): one
 * limited, scrolling list whose title is a dropdown of which tasks it shows — To
 * schedule (unplaced tasks, the default), Available now, All tasks, Unassigned or
 * one project's. Hairline-separated rows, each with a three-dot grip at its
 * trailing edge to say it picks up. Every row drags onto the week: while dragging,
 * the valid time windows (core `validWindowsFor`, greedy mode) light up and
 * everything else dims; dropping in a valid slot creates a committed block.
 * Committed blocks drag to move; anchored blocks show a lock and refuse the drag
 * (I7). Suggested blocks render dashed with accept/reject (§2.6); blocks whose
 * ancestry reaches no vision render dark grey (§12.2); past time_entries are a
 * faint history layer.
 *
 * Drag is pointer-based (mousedown→mouseup) rather than HTML5 DnD so the live
 * window-hint state is observable mid-drag and it drives reliably in tests.
 *
 * While a drag is live the calendar shows exactly where the drop would land: a
 * dashed outline at the pointer's snapped position (its real duration, its real
 * start/end times) and the containing hour cell lit. The snap grid is the
 * Settings preference — 15 minutes unless changed — so the pointer places
 * things at a minute, not at an o'clock.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';

import {
  addDays,
  asEpochMillis,
  bucketDate,
  epochMillisToIso,
  expandWindows,
  localInstant,
  validWindowsFor,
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
  useTagCatalog,
  type AgendaBlock,
  type AgendaTask,
  type BlockTagView,
  type CommandContext,
} from '@prisms/ui';

import { conflictMessage, fitProblems, laneLayout, regionsInDay, type FitProblem } from '../agenda-fit';
import { agendaLayout, DAY_SPANS, DEFAULT_SPAN, isDaySpan } from '../agenda-layout';
import { planSize, planSlide, useCalMotion } from '../agenda-motion';
import { formatAgendaRange, useRangeFormatPref } from '../agenda-range';
import { fmtGridClock, pointerMinutes, snapMinutes, useSnapPref } from '../agenda-snap';
import { AgendaTaskList } from '../components/AgendaTaskList';
import { DayJournalPanel } from '../components/DayJournal';
import { useRunningTaskIds } from '../components/RunningDot';
import { NoteSwap } from '../components/NoteSwap';
import { WhyButton } from '../components/Why';
import { usePersistedText } from '../drafts';
import { useMeasuredWidth } from '../use-measured-width';

const GRID_START_HOUR = 6;
const GRID_END_HOUR = 22;
const HOUR_PX = 44;
const MS_PER_MIN = 60_000;
const BODY_HEIGHT = (GRID_END_HOUR - GRID_START_HOUR) * HOUR_PX;
const BODY_MINUTES = (GRID_END_HOUR - GRID_START_HOUR) * 60;
const DAY_LABEL = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const SPAN_KEY = 'prisms.agenda.span';

interface DragState {
  taskId: string;
  durationMs: number;
  /** Set when moving an existing block rather than placing a new one. */
  blockId?: string;
  valid: Interval[];
  /** Shown on the card that follows the cursor. */
  title: string;
  /** Where the grab started, so the card appears under the cursor immediately. */
  originX: number;
  originY: number;
  /**
   * How far into the item the pointer grabbed it, in minutes. A block held by
   * its middle keeps that hold: the outline stays under the hand rather than
   * snapping its top up to the cursor. Always 0 for a fresh task, which has no
   * shape on the grid yet to hold.
   */
  grabOffsetMin: number;
}

/** Offset from the cursor so the card never sits under the pointer itself. */
const GHOST_DX = 14;
const GHOST_DY = 12;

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
 * Confirmable tags on a selected event (§ tags): each placed tag shows a
 * Yes/No/pending tri-state; tags come from a reusable catalog (add an existing
 * one or create a new one inline). Pending is a real state — it persists even
 * after the event/task is completed.
 */
function BlockTagsPanel({ blockId, title, ctx }: { blockId: string; title: string; ctx: CommandContext }) {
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
    <div className="px-block-tags" data-testid={`block-tags-${blockId}`} style={{ marginTop: 16 }}>
      <h2 style={{ marginBottom: 4 }}>Tags</h2>
      <p className="px-muted" style={{ marginTop: 0 }}>{title}</p>
      {tags.length === 0 && <p className="px-muted">No tags on this event yet.</p>}
      {tags.map((t) => (
        <div
          key={t.placementId}
          data-testid={`tag-${blockId}-${t.tag.id}`}
          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}
        >
          <span style={{ flex: 1 }}>{t.tag.label}</span>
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
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
          {available.map((t) => (
            <button key={t.id} className="px-btn" data-testid={`place-tag-${t.id}`} onClick={() => void commands.placeTag({ blockId, tagId: t.id })}>
              + {t.label}
            </button>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <input
          placeholder="New tag (e.g. on time?)"
          data-testid="new-tag-label"
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          style={{ flex: 1 }}
        />
        <button className="px-btn px-btn--primary" data-testid="create-tag" onClick={() => void createAndPlace()}>Add</button>
      </div>
    </div>
  );
}

export function Agenda({ ctx }: { ctx: CommandContext }) {
  const [now, setNow] = useState<Instant>(asEpochMillis(Date.now()));
  useEffect(() => {
    const t = setInterval(() => setNow(asEpochMillis(Date.now())), 60_000);
    return () => clearInterval(t);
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

  const [viewRef, width] = useMeasuredWidth();
  const { stacked, narrow, perRow, rowCount, shownDays } = agendaLayout(width, span);
  const agenda = useAgenda(now);
  const commands = useCommands(ctx);
  const hydrated = useIsHydrated();
  const running = useRunningTaskIds(); // tasks with a live timer: a pulsing dot before the title in the lists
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

  // resize: drag a committed block's bottom edge to change its end (block.move),
  // snapped to 15-minute steps. Independent of the move/create drag above.
  const [resize, setResize] = useState<{ blockId: string; startInstant: Instant; originEnd: Instant; startY: number } | null>(null);
  const [resizeEnd, setResizeEnd] = useState<Instant | null>(null);
  const resizeEndRef = useRef<Instant | null>(null);
  resizeEndRef.current = resizeEnd;

  useEffect(() => {
    if (!resize) return;
    const onMove = (e: MouseEvent) => {
      const deltaMin = Math.round((((e.clientY - resize.startY) / HOUR_PX) * 60) / 15) * 15;
      const minEnd = resize.startInstant + 15 * MS_PER_MIN;
      setResizeEnd(asEpochMillis(Math.max(minEnd, resize.originEnd + deltaMin * MS_PER_MIN)));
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
  }, [resize, commands]);

  const days = useMemo(() => {
    const base = addDays(bucketDate(now, 0, tz), pageOffset * shownDays);
    return Array.from({ length: shownDays }, (_, i) => addDays(base, i));
  }, [now, tz, pageOffset, shownDays]);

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

  const chooseSpan = (value: number) => {
    if (value === span) return;
    const next = agendaLayout(width, value);
    // pages are span-sized, so the old offset means something else: back to today
    startMotion(planSize(dayRows, rowsAt(0, next.shownDays, next.perRow, next.rowCount)));
    setRangeDir(null);
    setSpan(value);
    setPageOffset(0);
    try {
      localStorage.setItem(SPAN_KEY, String(value));
    } catch {
      /* preference is best-effort */
    }
  };

  /** What each row renders right now: its resting days, or a motion's strip. */
  const shownRows: string[][] =
    motion?.kind === 'slide' ? motion.rows : motion?.kind === 'size' ? motion.rows.map((r) => r.cols.map((c) => c.date)) : dayRows;

  // The journal panel shows today's note by default; a day-header click swaps it
  // to that day and a block click swaps it to the block's tags. todayDate is
  // fixed — independent of the browsed week.
  const todayDate = useMemo(() => bucketDate(now, 0, tz), [now, tz]);
  const journalDay = selectedDay ?? todayDate;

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

  /**
   * Where an item sits in the column for `date`, CLIPPED to the visible hours —
   * null when it is not on that day. Unclipped, anything that starts before
   * GRID_START_HOUR (a timer running since the night before) got a negative `top`
   * and drew up over the day header. `clipPx` is how much was cut off the top, so
   * a drag can still grab the item where it really is.
   */
  function place(start: Instant, end: Instant, date: string): { top: number; height: number; clipPx: number } | null {
    if (bucketDate(start, 0, tz) !== date) return null;
    const base = localInstant(date, GRID_START_HOUR, tz);
    const rawTop = ((start - base) / MS_PER_MIN / 60) * HOUR_PX;
    const rawBottom = rawTop + Math.max(16, ((end - start) / MS_PER_MIN / 60) * HOUR_PX);
    if (rawBottom <= 0 || rawTop >= BODY_HEIGHT) return null; // wholly outside the shown hours
    const top = Math.min(Math.max(0, rawTop), BODY_HEIGHT - 16);
    const height = Math.max(16, Math.min(BODY_HEIGHT, rawBottom) - top);
    return { top, height, clipPx: top - rawTop };
  }

  function startTaskDrag(task: SchedulableTask, title: string, e: ReactMouseEvent) {
    setDrag({
      taskId: task.id,
      durationMs: task.estimateMinutes * MS_PER_MIN,
      valid: validWindowsFor(task, agenda.input),
      title,
      originX: e.clientX,
      originY: e.clientY,
      grabOffsetMin: 0, // a list row has no height on the grid to hold on to
    });
  }
  // The side list is memoised (a drag re-renders this screen once per snap line):
  // hand it a grab handler that never changes, calling the latest one.
  const grabLatest = useRef(startTaskDrag);
  grabLatest.current = startTaskDrag;
  const grabRow = useCallback((t: AgendaTask, e: ReactMouseEvent) => grabLatest.current(t.schedulable, t.task.title, e), []);

  /** Drag lookup over EVERYTHING listed, not just `tasksById` — that map is the
   *  scheduler's view (estimated tasks only), so a block on an estimate-less task
   *  or an Inbox item would otherwise be un-draggable once placed. */
  const schedulableById = useMemo(
    () => new Map(agenda.allTasks.map((t) => [t.task.id, t.schedulable])),
    [agenda.allTasks],
  );

  function startBlockDrag(block: AgendaBlock, e: ReactMouseEvent) {
    if (block.anchored) return; // I7: anchored blocks refuse the drag
    const task = schedulableById.get(block.taskId);
    if (!task) return;
    // the block's TRUE top: a block clipped at the grid's first hour reports how much was cut
    const el = e.currentTarget as HTMLElement;
    const top = el.getBoundingClientRect().top - Number(el.dataset.clipPx ?? 0);
    setDrag({
      taskId: block.taskId,
      blockId: block.id,
      durationMs: task.estimateMinutes * MS_PER_MIN,
      valid: validWindowsFor(task, agenda.input),
      title: block.title,
      originX: e.clientX,
      originY: e.clientY,
      grabOffsetMin: ((e.clientY - top) / HOUR_PX) * 60,
    });
  }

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
      if (el) el.style.transform = `translate3d(${e.clientX + GHOST_DX}px, ${e.clientY + GHOST_DY}px, 0)`;
    };
    window.addEventListener('mousemove', onMove);
    return () => window.removeEventListener('mousemove', onMove);
  }, [drag]);

  /**
   * The hours work may land in, over the DISPLAYED days rather than the
   * scheduler's horizon — otherwise paging back a week would leave every block
   * on it with no window to be inside of, and the whole page would wear a
   * caution.
   */
  const dayHours = useMemo(
    () =>
      expandWindows(agenda.input.windows, tz, {
        from: localInstant(days[0]!, 0, tz),
        to: localInstant(days.at(-1)!, 24, tz),
      }),
    [agenda.input.windows, tz, days],
  );

  /** Committed blocks are what a placement can collide with. */
  const committedSpans = useMemo(
    () =>
      agenda.blocks
        .filter((b) => b.status === 'committed')
        .map((b) => ({ id: b.id, start: b.startsAt, end: b.endsAt })),
    [agenda.blocks],
  );

  /**
   * §I7-adjacent: a drop is no longer refused, so what used to be an invalid
   * region is now merely a clash — computed once per block and worn as a
   * caution glyph. Excludes the block itself; a block cannot clash with itself.
   */
  const problemsByBlock = useMemo(() => {
    const map = new Map<string, FitProblem[]>();
    for (const b of agenda.blocks) {
      const others = committedSpans.filter((s) => s.id !== b.id);
      map.set(b.id, fitProblems({ start: b.startsAt, end: b.endsAt }, others, dayHours));
    }
    return map;
  }, [agenda.blocks, committedSpans, dayHours]);

  /** Overlapping blocks share the column instead of hiding one another. */
  const lanes = useMemo(
    () => laneLayout(agenda.blocks.map((b) => ({ id: b.id, start: b.startsAt, end: b.endsAt }))),
    [agenda.blocks],
  );

  /**
   * Where the dragged item actually fits, per day column, as one merged shape
   * per continuous stretch. Recomputed once per drag (the drag object's
   * identity is stable through the pointer's travel), not per pointer sample.
   */
  const fitRegions = useMemo(
    () => (drag ? days.map((d) => regionsInDay(drag.valid, localInstant(d, GRID_START_HOUR, tz), BODY_MINUTES)) : null),
    [drag, days, tz],
  );

  /**
   * Pointer → the snapped start it means, as minutes from the top of the grid.
   * The last snap line is left clear of the grid's end so the last slot of the
   * day is always reachable; an item longer than the room left simply overhangs
   * the bottom, exactly as an equivalent block would.
   */
  const minutesAt = (clientY: number, rectTop: number, d: DragState): number =>
    snapMinutes(pointerMinutes(clientY, rectTop, HOUR_PX, d.grabOffsetMin), snap, BODY_MINUTES - snap);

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
      committedSpans.filter((s) => s.id !== d.blockId),
      dayHours,
    );

  /** A drop is never refused (§12.2): anywhere is allowed, a clash is flagged. */
  async function dropAt(cellStart: Instant) {
    const d = dragRef.current;
    if (!d) return;
    const startsAt = epochMillisToIso(cellStart);
    const endsAt = epochMillisToIso(asEpochMillis(cellStart + d.durationMs));
    if (d.blockId) await commands.moveBlock(d.blockId, startsAt, endsAt);
    else await commands.createBlock({ taskId: d.taskId, startsAt, endsAt });
    setDrag(null);
    clearPreview();
  }

  return (
    <section className="px-agenda-view" ref={viewRef as RefObject<HTMLElement>}>
      <div className="px-page-head">
        <h1>Agenda</h1>
        {/* The label's shape is a Settings preference; the days it names are not. */}
        {(() => {
          const range = formatAgendaRange(days[0] ?? '', days.at(-1) ?? '', rangeFormat);
          return (
            <span key={range} className={`px-page-sub px-ag-range${rangeDir ? ` px-ag-range--${rangeDir}` : ''}`} data-testid="week-range">
              {range}
            </span>
          );
        })()}
        {shownDays < span && (
          <span className="px-page-sub" data-testid="span-capped">showing {shownDays} of {span} — widen the window for more</span>
        )}
        <div className="px-head-actions">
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
          <button className="px-btn px-btn--icon" data-testid="week-prev" aria-label="previous period" onClick={() => goToPage(pageOffset - 1)}><Ic name="chevl" /></button>
          <button className="px-btn" data-testid="week-today" onClick={() => goToPage(0)}>Today</button>
          <button className="px-btn px-btn--icon" data-testid="week-next" aria-label="next period" onClick={() => goToPage(pageOffset + 1)}><Ic name="chevr" /></button>
        </div>
      </div>

      <div className="px-ag-bar">
        <span className="px-page-sub">Drag any task onto the week — the free stretches glow. Drop anywhere; a clash is flagged, not refused.</span>
        <div className="px-ag-legend">
          <span className="px-lg"><span className="px-ag-sw px-ag-sw--committed" />Committed</span>
          <span className="px-lg"><span className="px-ag-sw px-ag-sw--anchored" />Anchored 🔒</span>
          <span className="px-lg"><span className="px-ag-sw px-ag-sw--suggested" />Suggested</span>
          <span className="px-lg"><span className="px-ag-sw px-ag-sw--novision" />No vision</span>
          <span className="px-lg"><span className="px-ag-sw px-ag-sw--history" />History</span>
          <span className="px-lg"><Ic name="alert" className="px-ag-sw-ic" />Clash</span>
        </div>
      </div>

      <div
        className={`px-agenda${stacked ? ' px-agenda--stack' : ''}${narrow ? ' px-agenda--narrow' : ''}`}
        data-testid="agenda-layout"
        data-layout={stacked ? (narrow ? 'narrow' : 'stack') : 'cols'}
        style={drag || resize ? { userSelect: 'none' } : undefined}
      >
        {/* journal / event-tags panel (left) */}
        <div className="px-agenda-journal">
          {selectedBlock ? (
            <>
              <div className="px-why-inline" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="px-muted">{selectedBlock.status === 'suggested' ? 'Suggested event' : 'Event'}</span>
                <WhyButton row={selectedBlock.provenance} suggestionReason={selectedBlock.suggestionReason} testId={`why-block-${selectedBlock.id}`} />
              </div>
              <BlockTagsPanel blockId={selectedBlock.id} title={selectedBlock.title} ctx={ctx} />
            </>
          ) : (
            // key by day so the editor re-initializes per day (J4/D3); defaults to today.
            // `lock`: just the lock/pencil toggle here — managing the note
            // (export, delete) belongs to the Journal screen. NoteSwap holds the
            // outgoing day on screen long enough to fade it out.
            <NoteSwap swapKey={journalDay}>
              <DayJournalPanel key={journalDay} date={journalDay} ctx={ctx} actions="lock" />
            </NoteSwap>
          )}
        </div>

        <div className="px-agenda-cal" ref={calRef}>
        {/* one grid per row — a span over a week wraps, and a narrow window
            simply gets fewer columns rather than a sideways scrollbar. */}
        <div className="px-cal-rows">
        {shownRows.map((rowDays, r) => (
        <div key={r} className="px-cal-grid" data-testid={`cal-row-${r}`}>
          <div className="px-cal-gutter" style={{ height: BODY_HEIGHT }}>
            {Array.from({ length: GRID_END_HOUR - GRID_START_HOUR }, (_, i) => (
              <div key={i} className="px-cal-hour-label" style={{ top: i * HOUR_PX }}>{fmtHour(GRID_START_HOUR + i)}</div>
            ))}
          </div>

          <div
            className={`px-cal-days${motion?.kind === 'slide' ? ' px-cal-days--moving' : ''}`}
            style={{ '--px-days': rowDays.length, '--px-per': motion?.kind === 'slide' ? motion.perRow : rowDays.length } as CSSProperties}
          >
          {rowDays.map((date) => {
            // A day of the resting page has its index; a day only passing
            // through a motion has none — it wears no test ids and takes no drop.
            const col = days.indexOf(date);
            const live = col >= 0;
            const tid = (id: string) => (live ? id : undefined);
            // The drop preview belongs to whichever column the pointer is over:
            // minutes from the top of the grid, and the hour that contains them.
            const preview = drag && previewCol === col && previewMin !== null ? previewMin : null;
            const previewHour = preview === null ? -1 : GRID_START_HOUR + Math.floor(preview / 60);
            return (
            <div
              key={date}
              className={`px-cal-col${selectedDay === date ? ' px-cal-col--sel' : ''}${date === todayDate ? ' px-cal-col--today' : ''}`}
              data-testid={tid(`day-${col}`)}
              data-selected={selectedDay === date ? 'true' : undefined}
              data-today={date === todayDate ? 'true' : undefined}
            >
              <div
                className={`px-cal-col-head${selectedDay === date ? ' px-cal-col-head--sel' : ''}${date === todayDate ? ' px-cal-col-head--today' : ''}`}
                aria-current={date === todayDate ? 'date' : undefined}
                data-testid={tid(`day-head-${col}`)}
                role="button"
                tabIndex={0}
                title={noteByDate.has(date) ? truncatePlain(noteByDate.get(date)!, 80) : 'Add a note for this day'}
                onClick={() => {
                  setSelectedDay(date);
                  setSelectedBlockId(null);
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
              <div className="px-cal-col-body" style={{ height: BODY_HEIGHT }}>
                {/* hour grid lines */}
                {Array.from({ length: GRID_END_HOUR - GRID_START_HOUR }, (_, i) => (
                  <div key={i} className="px-cal-line" style={{ top: i * HOUR_PX }} />
                ))}

                {/* history layer: past time entries */}
                {agenda.entries.map((e) => {
                  const p = place(e.startsAt, e.endsAt, date);
                  if (p === null) return null;
                  return (
                    <div key={e.id} className="px-cal-entry" style={{ top: p.top, height: p.height }} title={`${e.title} (logged)`}>
                      {e.title}
                    </div>
                  );
                })}

                {/* blocks */}
                {agenda.blocks.map((b) => {
                  const resizing = resize?.blockId === b.id && resizeEnd !== null;
                  const endForDisplay = resizing ? (resizeEnd as Instant) : b.endsAt;
                  const p = place(b.startsAt, endForDisplay, date);
                  if (p === null) return null;
                  const problems = problemsByBlock.get(b.id) ?? [];
                  const clash = conflictMessage(problems);
                  const { lane, lanes: laneCount } = lanes.get(b.id) ?? { lane: 0, lanes: 1 };
                  const cls = [
                    'px-cal-block',
                    b.status === 'suggested' ? 'px-cal-block--suggested' : '',
                    b.superseded ? 'px-cal-block--superseded' : '',
                    !b.justified ? 'px-cal-block--unjustified' : '',
                    b.anchored ? 'px-cal-block--anchored' : '',
                    clash ? 'px-cal-block--clash' : '',
                  ].filter(Boolean).join(' ');
                  return (
                    <div
                      key={b.id}
                      className={cls}
                      data-testid={tid(`block-${b.id}`)}
                      data-duration-min={Math.round((endForDisplay - b.startsAt) / MS_PER_MIN)}
                      data-conflict={clash ? 'true' : 'false'}
                      data-clip-px={p.clipPx > 0 ? p.clipPx : undefined}
                      style={{
                        top: p.top,
                        height: p.height,
                        // lanes, so a clashing block sits BESIDE what it clashes
                        // with rather than under it — hiding its own caution.
                        left: `${(lane / laneCount) * 100}%`,
                        right: `${((laneCount - lane - 1) / laneCount) * 100}%`,
                        cursor: b.anchored ? 'not-allowed' : 'grab',
                        outline: b.id === selectedBlockId ? '2px solid var(--px-accent, #4c8bf5)' : undefined,
                      }}
                      onMouseDown={(e) => {
                        if (b.status !== 'committed') return;
                        e.preventDefault();
                        startBlockDrag(b, e);
                      }}
                      onClick={() => {
                        setSelectedBlockId(b.id);
                        setSelectedDay(null);
                      }}
                    >
                      {clash && (
                        <span className="px-cal-warn" data-testid={tid(`conflict-${b.id}`)} data-problems={problems.join(' ')}>
                          {/* `title` is both the hover text and the icon's accessible name */}
                          <Ic name="alert" title={clash} />
                        </span>
                      )}
                      <span className="px-cal-block-title">{b.anchored && <span aria-label="anchored">🔒 </span>}{b.title}</span>
                      {b.superseded && (
                        <span className="px-cal-block-stale" data-testid={tid(`superseded-${b.id}`)}>superseded</span>
                      )}
                      {b.status === 'suggested' && (
                        <span className="px-cal-block-actions">
                          <button className="px-btn px-btn--primary" data-testid={tid(`accept-${b.id}`)} onMouseDown={(e) => e.stopPropagation()} onClick={() => void commands.acceptSuggestion(b.id)}>✓</button>
                          <button className="px-btn px-btn--danger" data-testid={tid(`reject-${b.id}`)} onMouseDown={(e) => e.stopPropagation()} onClick={() => void commands.rejectSuggestion(b.id)}>✕</button>
                        </span>
                      )}
                      {b.status === 'committed' && !b.anchored && (
                        <div
                          className="px-cal-resize"
                          data-testid={tid(`resize-${b.id}`)}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            setResize({ blockId: b.id, startInstant: b.startsAt, originEnd: b.endsAt, startY: e.clientY });
                            setResizeEnd(b.endsAt);
                          }}
                        />
                      )}
                    </div>
                  );
                })}

                {/* drop overlay — only live during a drag. The pointer is read
                    on the overlay rather than per cell, because a snapped drop
                    can start anywhere inside an hour (or, once grabbed
                    mid-block, inside the one above it). */}
                {drag && live && (
                  <div
                    className="px-cal-drop"
                    data-testid={`drop-col-${col}`}
                    onMouseMove={(e) => {
                      const min = minutesAt(e.clientY, e.currentTarget.getBoundingClientRect().top, drag);
                      setPreviewCol(col);
                      setPreviewMin(min);
                    }}
                    // guarded: the pointer enters the next column before this
                    // fires, so an unguarded clear would blank that fresh preview
                    onMouseLeave={() => setPreviewCol((c) => (c === col ? null : c))}
                    onMouseUp={(e) => {
                      const min = minutesAt(e.clientY, e.currentTarget.getBoundingClientRect().top, drag);
                      void dropAt(instantAt(date, min));
                    }}
                  >
                    {/* where it fits: ONE glowing outline per continuous free
                        stretch, not a stack of hour-sized rectangles. */}
                    {(fitRegions?.[col] ?? []).map((r) => (
                      <div
                        key={r.startMin}
                        className="px-cal-free"
                        data-testid={`free-${col}-${r.startMin}`}
                        data-span-min={r.endMin - r.startMin}
                        aria-hidden="true"
                        style={{ top: (r.startMin / 60) * HOUR_PX, height: ((r.endMin - r.startMin) / 60) * HOUR_PX }}
                      />
                    ))}

                    {/* the hour the drop would fall in */}
                    {previewHour >= 0 && (
                      <div
                        className="px-cal-hot"
                        data-testid={`hot-hour-${col}`}
                        data-hour={previewHour}
                        aria-hidden="true"
                        style={{ top: (previewHour - GRID_START_HOUR) * HOUR_PX, height: HOUR_PX }}
                      />
                    )}

                    {/* what the drop would make, drawn where it would go */}
                    {preview !== null && (() => {
                      const durMin = drag.durationMs / MS_PER_MIN;
                      const problems = problemsAt(instantAt(date, preview), drag);
                      const clash = conflictMessage(problems);
                      return (
                        <div
                          className={`px-cal-preview${clash ? ' px-cal-preview--clash' : ''}`}
                          data-testid={`drop-preview-${col}`}
                          data-start-min={preview}
                          data-conflict={clash ? 'true' : 'false'}
                          data-problems={problems.join(' ')}
                          aria-hidden="true"
                          style={{ top: (preview / 60) * HOUR_PX, height: Math.max(16, (durMin / 60) * HOUR_PX) }}
                        >
                          <span className="px-cal-preview-time">
                            {clash && <Ic name="alert" className="px-cal-preview-warn" />}
                            {fmtGridClock(GRID_START_HOUR, preview)} – {fmtGridClock(GRID_START_HOUR, preview + durMin)}
                          </span>
                          <span className="px-cal-preview-title">{drag.title}</span>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            </div>
            );
          })}
          </div>
        </div>
        ))}
        </div>
      </div>

        {/* the task list (right): its title picks which list — every row drags onto the week */}
        <div className="px-agenda-todo">
          <AgendaTaskList
            todo={agenda.todo}
            all={agenda.allTasks}
            now={now}
            hydrated={hydrated}
            running={running}
            draggingId={drag?.taskId}
            onGrab={grabRow}
          />
        </div>
      </div>

      {/* The grabbed item, following the cursor until it is dropped. `pointer-events:
          none` is load-bearing: without it the card sits under the pointer and eats
          the mouseup that the calendar cell needs to receive the drop. */}
      {drag && (
        <div
          ref={ghostRef}
          className="px-drag-ghost"
          data-testid="drag-ghost"
          aria-hidden="true"
          style={{ transform: `translate3d(${drag.originX + GHOST_DX}px, ${drag.originY + GHOST_DY}px, 0)` }}
        >
          <span className="px-drag-ghost-title">{drag.title}</span>
          <span className="px-drag-ghost-dur">{Math.round(drag.durationMs / MS_PER_MIN)}m</span>
        </div>
      )}
    </section>
  );
}
