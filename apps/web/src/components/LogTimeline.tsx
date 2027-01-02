/**
 * Review › Timeline: one day's clocked sessions laid out like a video editor's
 * tracks. Tasks run down the left, the time of day along the top, and every session
 * is a bar on its task's track.
 *
 *  - Drag a bar to move the session, drag either end to change when it started or
 *    ended. It saves when let go (`timer.adjust`), with an Undo; Escape while
 *    dragging puts it back. With Snap on, ends land on 5 minutes and stick to the
 *    other sessions' ends and to now; off (or with Alt held) they go by the minute.
 *  - A running session has no end to drag: its start moves, clocking out ends it.
 *  - Click a bar and its times open right under its track, in the same row the task
 *    details' time log uses (`LogRow`): type them, delete the session, or restore
 *    what was recorded.
 *  - The week strip goes from day to day; zoom with the slider, Fit, or Ctrl + wheel,
 *    and pull the empty track (or Shift + wheel) to go along the day.
 *
 * The day is the logical one (reset hour to reset hour), as everywhere time is
 * logged. A session that runs over either end of it is drawn up to there, and only
 * the end that is in view can be dragged. The arithmetic is in log-timeline.ts.
 *
 * Testids: log-timeline, timeline-day-<date>, timeline-week-prev, timeline-week-next,
 * timeline-today, timeline-date, timeline-total, timeline-undo, timeline-snap,
 * timeline-zoom-out, timeline-zoom, timeline-zoom-in, timeline-fit, timeline-scroll,
 * timeline-track-<taskId>, timeline-open-<taskId>, timeline-track-total-<taskId>,
 * timeline-clip-<entryId>, timeline-clip-start-<entryId>, timeline-clip-end-<entryId>,
 * timeline-tip, timeline-now, timeline-edit-<taskId>, timeline-empty,
 * timeline-nearest, timeline-toast, timeline-toast-undo.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { addDays, asEpochMillis, epochMillisToIso, formatDayLogDuration } from '@prisms/core';
import { Ic, ListSkeleton, useCommands, useIsHydrated, useLoggedTimeByDay, useTimelineSessions, useUserSettings, type CommandContext, type PrismsCommands, type TimelineSession } from '@prisms/ui';
import { useTodayDate } from '@prisms/ui/model/use-today-date';

import { weekStartOf } from '../agenda-days';
import { formatClock, useClockFormatPref } from '../clock-format';
import { CLOCK_TONES, dayBounds, usableZone } from '../clocked-day';
import { dateText } from '../date-text';
import { buildTracks, clampHourPx, dragClip, fitRange, HOUR, MAX_HOUR_PX, minHourPx, rulerTicks, slideSpeed, type ClipTimes, type DragResult, type Grip, type TimelineClip, type TimelineTrack } from '../log-timeline';
import { plural, tr } from '../terms';
import { clockTimeOf } from '../time-log-edit';
import { useVisionHex } from '../vision-colour';
import { useWeekFormatPref } from '../week-format';
import { GlassToast, type GlassToastAction } from './GlassToast';
import { RestoreLogModal, type RestoreTarget } from './RestoreLogModal';
import { RunMark } from './RunMark';
import { TaskOpenLink } from './TaskDetail';
import { LogRow } from './TimeLog';

/** How long a toast stays: the Agenda's. */
const TOAST_MS = 4200;
/** How far the pointer goes before a press is a drag (px). */
const DRAG_PX = 4;
/** How near an edge has to come to stick (px). */
const REACH_PX = 7;
/** A bar narrower than this has no room for its ends inside it: they stand beside it once it is picked. */
const THIN_PX = 30;
/** One session's height, and the air around a track's (px). */
const LANE_PX = 30;
const TRACK_PAD_PX = 7;

/** One edit that can be taken back: where the session was before it. */
interface UndoStep {
  id: string;
  title: string;
  date: string;
  startedAt: string;
  endedAt: string | null;
}

const utcDay = (date: string, options: Intl.DateTimeFormatOptions): string => dateText(new Date(`${date}T00:00:00Z`), undefined, { ...options, timeZone: 'UTC' });

const isoOf = (ms: number): string => epochMillisToIso(asEpochMillis(ms));

/** The time, each minute, and read again whenever `deps` change (a session that has just begun). */
function useNowMs(...deps: readonly unknown[]): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  return useMemo(() => Date.now(), [tick, ...deps]);
}

const inText = (t: EventTarget | null): boolean => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export function LogTimeline({ ctx, day, onDay }: { ctx: CommandContext; /** The day on show; null is today. */ day: string | null; onDay: (date: string | null) => void }) {
  const commands = useCommands(ctx);
  const hydrated = useIsHydrated();
  const { dayResetHour, timezone } = useUserSettings();
  const clock = useClockFormatPref();
  const weekFormat = useWeekFormatPref();
  const visionHex = useVisionHex();
  const zone = useMemo(() => usableZone(timezone), [timezone]);
  const today = useTodayDate();
  const date = day ?? today;
  const bounds = useMemo(() => dayBounds(date, dayResetHour, zone), [date, dayResetHour, zone]);
  const sessions = useTimelineSessions(bounds.startMs, bounds.endMs);
  const nowMs = useNowMs(sessions, bounds);
  const { days: loggedDays } = useLoggedTimeByDay(asEpochMillis(nowMs));
  const loggedOn = useMemo(() => new Map(loggedDays.map((d) => [d.date, d.totalMinutes])), [loggedDays]);

  // --- what is on the tracks ------------------------------------------------
  const [drag, setDrag] = useState<(ClipTimes & { grip: Grip; stuckAt: number | null }) | null>(null);
  /** Let go and on its way to the store: drawn where it was dropped until the store says so too. */
  const [held, setHeld] = useState<ClipTimes | null>(null);
  /** The tracks' order from the first edit on, so that an edit never moves the rows. */
  const [order, setOrder] = useState<readonly string[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const shown = drag ?? held;
  const tracks = useMemo(() => buildTracks(sessions, bounds, nowMs, order, shown), [sessions, bounds, nowMs, order, shown]);

  useEffect(() => {
    if (!held) return undefined;
    const s = sessions.find((x) => x.id === held.id);
    if (!s || (Date.parse(s.started_at) === held.startMs && (s.ended_at === null || Date.parse(s.ended_at) === held.endMs))) {
      setHeld(null);
      return undefined;
    }
    const t = window.setTimeout(() => setHeld(null), 4000); // refused, or overtaken by another device
    return () => window.clearTimeout(t);
  }, [held, sessions]);

  // --- the view: how far zoomed, how far along --------------------------------
  const scroller = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** The pointer's hairline over the tracks, and the time it stands on, up in the ruler. */
  const cursor = useRef<HTMLElement>(null);
  const cursorTime = useRef<HTMLSpanElement>(null);
  const [boxPx, setBoxPx] = useState(0);
  /** null: fitted to the day's sessions. */
  const [zoomPx, setZoomPx] = useState<number | null>(null);
  const [fitSeq, setFitSeq] = useState(0);
  const [snap, setSnap] = useState(true);
  const headPx = boxPx > 0 && boxPx < 640 ? 124 : 236;
  const viewPx = Math.max(240, boxPx - headPx);
  const empty = sessions.length === 0;
  // what Fit shows, as of the day opening (or Fit being pressed): an edit must not zoom the ruler
  const range = useMemo(() => fitRange(tracks.flatMap((t) => t.clips), bounds), [bounds, empty, fitSeq]);
  const hourPx = clampHourPx(zoomPx ?? viewPx / ((range.endMs - range.startMs) / HOUR), bounds, viewPx);
  const lanesPx = ((bounds.endMs - bounds.startMs) / HOUR) * hourPx;
  const xOf = (ms: number): number => ((ms - bounds.startMs) / HOUR) * hourPx;
  const ticks = useMemo(() => rulerTicks(bounds, hourPx), [bounds, hourPx]);
  const at = (ms: number): string => formatClock(clockTimeOf(ms, zone), clock);
  const rangeText = (c: { startMs: number; endMs: number }, running = false): string => `${at(c.startMs)} – ${running ? 'now' : at(c.endMs)}`;
  const lengthText = (c: { startMs: number; endMs: number }): string => formatDayLogDuration((c.endMs - c.startMs) / 60_000);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    setBoxPx(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => setBoxPx(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [date, empty, hydrated]);

  /** Which edges have more behind them: those fade (theme.css), as there is no scroll bar to say so. */
  function markEdges() {
    const el = scroller.current;
    const host = panel.current;
    if (!el || !host) return;
    host.toggleAttribute('data-more-left', el.scrollLeft > 1);
    host.toggleAttribute('data-more-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    host.toggleAttribute('data-more-down', el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }

  /** The moment to keep under the same point of the view while the zoom changes. */
  const anchor = useRef<{ ms: number; x: number } | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const keep = anchor.current;
    anchor.current = null;
    if (zoomPx === null) el.scrollLeft = xOf(range.startMs);
    else if (keep) el.scrollLeft = xOf(keep.ms) - keep.x;
    markEdges();
  }, [hourPx, zoomPx, range, viewPx]);
  useLayoutEffect(markEdges, [tracks, picked]);

  function zoomTo(px: number, x = viewPx / 2) {
    const el = scroller.current;
    if (!el) return;
    anchor.current = { ms: bounds.startMs + ((el.scrollLeft + x) / hourPx) * HOUR, x };
    setZoomPx(clampHourPx(px, bounds, viewPx));
  }
  // the slider goes by ratio: each step zooms by the same factor
  const lowPx = minHourPx(bounds, viewPx);
  const zoomSpan = Math.log(MAX_HOUR_PX / lowPx);
  const zoomAt = zoomSpan > 0 ? Math.round((Math.log(hourPx / lowPx) / zoomSpan) * 100) : 0;

  /** What the listeners below read: they are attached once, and the page draws again under them. */
  const live = useRef({ hourPx, snap, headPx, zoomTo, undo });
  live.current = { hourPx, snap, headPx, zoomTo, undo };

  useEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    // not React's onWheel, which cannot stop the browser from zooming the page
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const x = e.clientX - el.getBoundingClientRect().left - live.current.headPx;
      live.current.zoomTo(live.current.hourPx * Math.exp(-e.deltaY * 0.0022), Math.max(0, x));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [date, empty, hydrated]);

  // --- saving, and taking back -------------------------------------------------
  const undos = useRef<UndoStep[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [toast, setToast] = useState<{ message: ReactNode; action?: GlassToastAction } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  function say(message: ReactNode, withUndo = false) {
    window.clearTimeout(toastTimer.current);
    setToast({ message, action: withUndo ? { label: 'Undo', testId: 'timeline-toast-undo', onClick: () => live.current.undo() } : undefined });
    toastTimer.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }
  const refused = (e: unknown) => {
    setHeld(null);
    say(e instanceof Error && e.message ? e.message : 'Could not save that change.');
  };

  /**
   * One change to a session's times, kept so that it can be taken back. `was` is where
   * a dragged session was picked up: just let go, it can be ahead of the store.
   */
  async function change(s: TimelineSession, write: () => Promise<void>, done: ReactNode, was?: { startMs: number; endMs: number }) {
    setOrder(tracks.map((t) => t.taskId));
    try {
      await write();
    } catch (e) {
      refused(e);
      return;
    }
    undos.current.push({
      id: s.id,
      title: s.taskTitle,
      date,
      startedAt: was ? isoOf(was.startMs) : s.started_at,
      endedAt: s.ended_at === null ? null : was ? isoOf(was.endMs) : s.ended_at,
    });
    setCanUndo(true);
    say(done, true);
  }

  function undo() {
    const step = undos.current.pop();
    setCanUndo(undos.current.length > 0);
    if (!step) return;
    if (step.date !== date) goTo(step.date);
    commands
      .adjustEntry(step.id, { startedAt: step.startedAt, ...(step.endedAt === null ? {} : { endedAt: step.endedAt }) })
      .then(() => say(<>Put <b>{step.title}</b> back</>), refused);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || inText(e.target)) return;
      if (undos.current.length === 0 || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      live.current.undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** The commands the opened row is given: the same writes, with the Undo and the toast. */
  const rowCommands: Pick<PrismsCommands, 'adjustEntry' | 'deleteEntry'> = {
    adjustEntry: async (id, to) => {
      const s = sessions.find((x) => x.id === id);
      if (!s) return;
      const next = { startMs: Date.parse(to.startedAt ?? s.started_at), endMs: Date.parse(to.endedAt ?? s.ended_at ?? '') };
      await change(s, () => commands.adjustEntry(id, to), <><b>{s.taskTitle}</b> · {rangeText(next, s.ended_at === null)}</>);
    },
    deleteEntry: async (id) => {
      const s = sessions.find((x) => x.id === id);
      try {
        await commands.deleteEntry(id);
      } catch (e) {
        refused(e);
        return;
      }
      undos.current = undos.current.filter((u) => u.id !== id);
      setCanUndo(undos.current.length > 0);
      setPicked(null);
      say(<>Deleted a session of <b>{s?.taskTitle}</b></>);
    },
  };
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null);
  const askRestore = (s: TimelineSession) =>
    setRestoreTarget({
      entryId: s.id,
      startedAt: s.started_at,
      endedAt: s.ended_at,
      originalStartedAt: s.original_started_at ?? null,
      originalEndedAt: s.original_ended_at ?? null,
      timezone: zone,
      onRestore: () => change(s, () => commands.restoreEntry(s.id), <><b>{s.taskTitle}</b> is back to what was recorded</>),
    });

  // --- the hand ---------------------------------------------------------------
  /** Lets go of whatever is held, without saving (the page is left mid-drag). */
  const drop = useRef<(() => void) | null>(null);
  useEffect(() => () => drop.current?.(), []);
  /** The click that ends a drag is not a click. */
  const dragged = useRef(false);

  function grab(e: ReactPointerEvent, clip: TimelineClip, grip: Grip) {
    const el = scroller.current;
    if (e.button !== 0 || !el) return;
    e.stopPropagation();
    dragged.current = false;
    if (clip.running && grip !== 'start') return; // it can be picked, not carried
    const was = { startMs: clip.startMs, endMs: clip.endMs };
    const from = { x: e.clientX, scroll: el.scrollLeft };
    const magnets = tracks.flatMap((t) => t.clips.filter((c) => c !== clip).flatMap((c) => (c.running ? [c.startMs] : [c.startMs, c.endMs])));
    let x = e.clientX;
    let byMinute = e.altKey;
    let moving = false;
    let result: DragResult | null = null;
    let raf = 0;
    let last = 0;

    const place = () => {
      const px = live.current.hourPx;
      const now = Date.now();
      result = dragClip(grip, was, ((x - from.x + el.scrollLeft - from.scroll) / px) * HOUR, {
        bounds,
        nowMs: now,
        magnets: [...magnets, now],
        reachMs: (REACH_PX / px) * HOUR,
        snap: live.current.snap && !byMinute,
      });
      setDrag({ id: clip.session.id, grip, ...result });
    };
    /** Held near an end of the view, the tracks slide that way under the bar. */
    const slide = (t: number) => {
      raf = 0;
      const box = el.getBoundingClientRect();
      const speed = slideSpeed({ left: box.left + live.current.headPx, right: box.right }, x, from.x);
      const dt = last ? Math.min(50, t - last) : 16;
      last = speed === 0 ? 0 : t;
      if (speed === 0) return;
      const before = el.scrollLeft;
      el.scrollLeft = before + (speed * dt) / 1000;
      if (el.scrollLeft === before) return;
      place();
      raf = requestAnimationFrame(slide);
    };
    const onMove = (ev: PointerEvent) => {
      x = ev.clientX;
      byMinute = ev.altKey;
      if (!moving) {
        if (Math.abs(x - from.x) < DRAG_PX) return;
        moving = true;
        dragged.current = true;
        document.body.classList.add(grip === 'move' ? 'px-carrying' : 'px-logtl-trimming');
      }
      place();
      if (!raf) raf = requestAnimationFrame(slide);
    };
    const letGo = () => {
      if (raf) cancelAnimationFrame(raf);
      document.body.classList.remove('px-carrying', 'px-logtl-trimming');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', letGo);
      window.removeEventListener('keydown', onKey, true);
      drop.current = null;
      setDrag(null);
    };
    const onUp = () => {
      letGo();
      if (!result || (result.startMs === was.startMs && result.endMs === was.endMs)) return;
      const to = result;
      const s = clip.session;
      setHeld({ id: s.id, startMs: to.startMs, endMs: to.endMs });
      void change(
        s,
        () =>
          commands.adjustEntry(s.id, {
            ...(to.startMs === was.startMs ? {} : { startedAt: isoOf(to.startMs) }),
            ...(to.endMs === was.endMs ? {} : { endedAt: isoOf(to.endMs) }),
          }),
        <><b>{s.taskTitle}</b> · {rangeText(to, clip.running)}</>,
        was,
      );
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      letGo();
    };
    drop.current?.();
    drop.current = letGo;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', letGo);
    window.addEventListener('keydown', onKey, true);
  }

  /** The empty track, pulled: goes along the day. A plain click on it puts the picked session down. */
  function pull(e: ReactPointerEvent) {
    const el = scroller.current;
    if (e.button !== 0 || !el || (e.target as Element).closest('[data-still]')) return;
    const from = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    let moving = false;
    const onMove = (ev: PointerEvent) => {
      if (!moving && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_PX) return;
      moving = true;
      if (e.pointerType === 'touch') return; // a finger scrolls by itself
      document.body.classList.add('px-carrying');
      el.scrollLeft = from.left - (ev.clientX - from.x);
      el.scrollTop = from.top - (ev.clientY - from.y);
    };
    const letGo = () => {
      document.body.classList.remove('px-carrying');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', letGo);
      drop.current = null;
    };
    const onUp = () => {
      letGo();
      if (!moving) setPicked(null);
    };
    drop.current?.();
    drop.current = letGo;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', letGo);
  }

  /** The hairline under the pointer and the time it stands on. Straight on the element: it follows every move. */
  function skim(e: ReactPointerEvent | null) {
    const el = scroller.current;
    const line = cursor.current;
    const time = cursorTime.current;
    if (!el || !line || !time) return;
    const x = e ? e.clientX - el.getBoundingClientRect().left - headPx : -1;
    const still = e !== null && (e.target as Element).closest('[data-still="all"]') !== null;
    const on = e !== null && x >= 0 && !still && !drag;
    line.style.opacity = time.style.opacity = on ? '1' : '0';
    if (!on) return;
    const along = x + el.scrollLeft;
    line.style.transform = time.style.transform = `translateX(${along}px)`;
    time.textContent = at(bounds.startMs + (along / hourPx) * HOUR);
  }

  // --- from day to day ---------------------------------------------------------
  function goTo(next: string) {
    if (next === date) return;
    drop.current?.();
    setPicked(null);
    setOrder([]);
    setHeld(null);
    setZoomPx(null);
    onDay(next === today ? null : next);
  }
  const weekStart = weekStartOf(date, weekFormat);
  const week = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const weekMost = Math.max(8 * 60, ...week.map((d) => loggedOn.get(d) ?? 0));
  /** The nearest day with something on it: back from here, or else the next one after. */
  const nearest = loggedDays.find((d) => d.date < date)?.date ?? [...loggedDays].reverse().find((d) => d.date > date)?.date;

  const nowX = nowMs >= bounds.startMs && nowMs < bounds.endMs ? xOf(nowMs) : null;
  const total = loggedOn.get(date) ?? 0;
  const dragClipNow = drag ? tracks.flatMap((t) => t.clips).find((c) => c.session.id === drag.id) : undefined;
  const tipAt = (c: TimelineClip): number => {
    const left = scroller.current?.scrollLeft ?? 0;
    const mid = xOf((Math.max(c.startMs, bounds.startMs) + Math.min(c.endMs, bounds.endMs)) / 2);
    return Math.max(left + 96, Math.min(left + viewPx - 96, mid));
  };

  /** The fades at the two ends of the view (theme.css): over the bars, under the one in hand. */
  const edges = <div className="px-logtl-edges" aria-hidden="true"><div style={{ width: boxPx || undefined }} /></div>;

  function clipOf(c: TimelineClip) {
    const s = c.session;
    const left = xOf(Math.max(c.startMs, bounds.startMs));
    const width = Math.max(4, xOf(Math.min(c.endMs, bounds.endMs)) - left);
    const thin = width < THIN_PX;
    const on = picked === s.id;
    const times = rangeText(c, c.running);
    const length = lengthText(c);
    /** Words that would be cut short are left out: they are in the tooltip, and in the row a click opens. */
    const fits = (words: string) => width >= words.length * 6.5 + 28;
    const marks = `${s.split ? ' · split' : ''}${s.edited ? ' · edited' : ''}`;
    const label = `${s.taskTitle}, ${times}, ${length}${c.running ? ' · running' : marks}`;
    return (
      <div
        key={s.id}
        role="button"
        tabIndex={0}
        data-still=""
        data-testid={`timeline-clip-${s.id}`}
        className={`px-logtl-clip${c.running ? ' px-logtl-clip--live' : ''}${thin ? ' px-logtl-clip--thin' : ''}${drag?.id === s.id ? ' px-logtl-clip--held' : ''}`}
        aria-pressed={on}
        aria-label={label}
        title={drag ? undefined : label}
        data-cut-start={c.startMs < bounds.startMs || undefined}
        data-cut-end={c.endMs > bounds.endMs || undefined}
        style={{ left, width, top: TRACK_PAD_PX + c.lane * LANE_PX, height: LANE_PX - 4 }}
        onPointerDown={(e) => grab(e, c, 'move')}
        onClick={() => {
          if (dragged.current) dragged.current = false;
          else setPicked(on ? null : s.id);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          setPicked(on ? null : s.id);
        }}
      >
        <span className="px-logtl-clip-t px-num">{fits(times) ? times : fits(length) ? length : ''}</span>
        {fits(`${times}   ${length}`) && <span className="px-logtl-clip-len px-num">{length}</span>}
        {c.startMs >= bounds.startMs && <span className="px-logtl-grip px-logtl-grip--start" data-testid={`timeline-clip-start-${s.id}`} onPointerDown={(e) => grab(e, c, 'start')} />}
        {!c.running && c.endMs <= bounds.endMs && <span className="px-logtl-grip px-logtl-grip--end" data-testid={`timeline-clip-end-${s.id}`} onPointerDown={(e) => grab(e, c, 'end')} />}
      </div>
    );
  }

  const trackOf = (t: TimelineTrack, i: number) => {
    const hex = visionHex(t.visionId);
    return (
      <div key={t.taskId} className={`px-logtl-track px-ctone-${CLOCK_TONES[i % CLOCK_TONES.length]}`} style={hex ? ({ '--ct': hex } as CSSProperties) : undefined} data-testid={`timeline-track-${t.taskId}`} role="group" aria-label={t.title}>
        <div className="px-logtl-row">
          <div className="px-logtl-head" style={{ width: headPx }} data-still="all">
            <span className="px-clk-sw" aria-hidden="true" />
            <span className="px-logtl-names">
              <TaskOpenLink taskId={t.taskId} className="px-logtl-name" testId={`timeline-open-${t.taskId}`}>{t.title || '(untitled)'}</TaskOpenLink>
              {t.projectTitle && <span className="px-logtl-proj">{t.projectTitle}</span>}
            </span>
            {t.running && <RunMark tone="blue" size={10} shape="pentagon" wave={false} />}
            <span
              className="px-logtl-sum px-num"
              data-testid={`timeline-track-total-${t.taskId}`}
              title={t.startedHere ? undefined : `Logged on ${utcDay(addDays(date, -1), { weekday: 'long' })}, when it started`}
            >
              {t.startedHere ? formatDayLogDuration(t.minutes) : '–'}
            </span>
          </div>
          <div className="px-logtl-lanes" style={{ width: lanesPx, height: t.lanes * LANE_PX + 2 * TRACK_PAD_PX - 4 }}>
            {t.clips.map(clipOf)}
            {dragClipNow && dragClipNow.session.task_id === t.taskId && (
              <span className="px-logtl-tip px-num" data-testid="timeline-tip" style={{ left: tipAt(dragClipNow), top: TRACK_PAD_PX + dragClipNow.lane * LANE_PX - 28 }}>
                {rangeText(dragClipNow, dragClipNow.running)} <b>{lengthText(dragClipNow)}</b>
              </span>
            )}
          </div>
        </div>
        <PickedRow
          session={t.clips.find((c) => c.session.id === picked)?.session ?? null}
          taskId={t.taskId}
          widthPx={boxPx}
          indentPx={headPx}
          timezone={zone}
          commands={rowCommands}
          onRestore={askRestore}
        />
      </div>
    );
  };

  return (
    <div
      className="px-logtl"
      data-testid="log-timeline"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && picked !== null && !drag) setPicked(null);
      }}
    >
      <nav className="px-logtl-week" aria-label="Day">
        <button type="button" className="px-btn px-btn--icon" aria-label="Previous week" data-testid="timeline-week-prev" onClick={() => goTo(addDays(date, -7))}><Ic name="chevl" /></button>
        <div className="px-logtl-days">
          {week.map((d) => {
            const minutes = loggedOn.get(d) ?? 0;
            return (
              <button
                key={d}
                type="button"
                className={`px-logtl-day${d === today ? ' px-logtl-day--today' : ''}`}
                aria-current={d === date ? 'date' : undefined}
                data-testid={`timeline-day-${d}`}
                disabled={d > today}
                onClick={() => goTo(d)}
              >
                <span className="px-logtl-day-n">{utcDay(d, { weekday: 'short' })} <b>{Number(d.slice(8))}</b></span>
                <span className="px-logtl-day-t px-num">{minutes >= 0.5 ? formatDayLogDuration(minutes) : '–'}</span>
                <span className="px-logtl-day-bar" aria-hidden="true"><span style={{ width: `${(minutes / weekMost) * 100}%` }} /></span>
              </button>
            );
          })}
        </div>
        <button type="button" className="px-btn px-btn--icon" aria-label="Next week" data-testid="timeline-week-next" disabled={week.includes(today)} onClick={() => goTo(addDays(date, 7) > today ? today : addDays(date, 7))}><Ic name="chevr" /></button>
        <button type="button" className="px-btn px-logtl-today" data-testid="timeline-today" disabled={date === today} onClick={() => goTo(today)}>Today</button>
      </nav>

      {/* each day fades in afresh; not the tabs' swap (tabSwap.ts), which takes no presses while it plays: days are gone through quickly */}
      <div key={date} className="px-logtl-body">
        <div className="px-logtl-bar">
          <h2 data-testid="timeline-date">{utcDay(date, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
          <span className="px-muted px-num" data-testid="timeline-total">
            {formatDayLogDuration(total)} logged{tracks.length > 0 && ` · ${plural(tracks.length, 'task')}`}
          </span>
          {!empty && (
            <div className="px-logtl-tools">
              <button type="button" className="px-btn" data-testid="timeline-undo" disabled={!canUndo} title="Take back the last change (Ctrl+Z)" onClick={undo}>Undo</button>
              <button type="button" className="px-btn px-logtl-snap" data-testid="timeline-snap" aria-pressed={snap} title="Land on 5 minutes, and stick to the other sessions' ends. Hold Alt while dragging to go by the minute." onClick={() => setSnap((v) => !v)}>Snap</button>
              <span className="px-logtl-zoom" role="group" aria-label="Zoom">
                <button type="button" className="px-btn px-btn--icon" aria-label="Zoom out" data-testid="timeline-zoom-out" disabled={hourPx <= lowPx + 0.01} onClick={() => zoomTo(hourPx / 1.5)}><Ic name="zout" /></button>
                <input type="range" min={0} max={100} value={zoomAt} aria-label="Zoom" data-testid="timeline-zoom" onChange={(e) => zoomTo(lowPx * Math.exp((Number(e.target.value) / 100) * zoomSpan))} />
                <button type="button" className="px-btn px-btn--icon" aria-label="Zoom in" data-testid="timeline-zoom-in" disabled={hourPx >= MAX_HOUR_PX} onClick={() => zoomTo(hourPx * 1.5)}><Ic name="zin" /></button>
              </span>
              <button
                type="button"
                className="px-btn"
                data-testid="timeline-fit"
                title="Show everything logged this day"
                onClick={() => {
                  setZoomPx(null);
                  setFitSeq((n) => n + 1);
                }}
              >
                <Ic name="fit" /> Fit
              </button>
            </div>
          )}
        </div>

        {empty ? (
          hydrated ? (
            <div className="px-list-empty px-logtl-empty" data-testid="timeline-empty">
              Nothing logged on this day.
              {nearest && (
                <button type="button" className="px-btn px-btn--sm" data-testid="timeline-nearest" onClick={() => goTo(nearest)}>
                  Go to {utcDay(nearest, { weekday: 'short', month: 'short', day: 'numeric' })}
                </button>
              )}
            </div>
          ) : (
            <ListSkeleton />
          )
        ) : (
          <div ref={panel} className="px-logtl-panel" style={{ '--head': `${headPx}px` } as CSSProperties}>
            <div ref={scroller} className="px-logtl-scroll" data-testid="timeline-scroll" onScroll={markEdges} onPointerDown={pull} onPointerMove={skim} onPointerLeave={() => skim(null)}>
              <div className="px-logtl-canvas" style={{ width: headPx + lanesPx }}>
                <div className="px-logtl-ruler">
                  <div className="px-logtl-corner" style={{ width: headPx }} data-still="all">{tr('Task')}</div>
                  <div className="px-logtl-times" style={{ width: lanesPx }}>
                    {ticks.filter((t) => t.label).map((t) => (
                      <span key={t.ms} className="px-num" data-hour={t.hour || undefined} style={{ left: xOf(t.ms) }}>
                        {t.hour && clock === '12h' ? at(t.ms).replace(':00', '') : at(t.ms)}
                      </span>
                    ))}
                    {nowX !== null && <i className="px-logtl-now-dot" style={{ left: nowX }} />}
                    <span ref={cursorTime} className="px-logtl-cursor-t px-num" style={{ opacity: 0 }} aria-hidden="true" />
                  </div>
                  {edges}
                </div>
                <div className="px-logtl-under" style={{ left: headPx, width: lanesPx }} aria-hidden="true">
                  {ticks.map((t) => <i key={t.ms} className={t.hour ? 'px-logtl-line px-logtl-line--hour' : 'px-logtl-line'} style={{ left: xOf(t.ms) }} />)}
                  {nowX !== null && <i className="px-logtl-later" style={{ left: nowX }} />}
                </div>
                {edges}
                {tracks.map(trackOf)}
                <div className="px-logtl-rest"><div className="px-logtl-head" style={{ width: headPx }} /></div>
                <div className="px-logtl-over" style={{ left: headPx, width: lanesPx }} aria-hidden="true">
                  {nowX !== null && <i className="px-logtl-now" data-testid="timeline-now" style={{ left: nowX }} />}
                  {drag && drag.stuckAt !== null && <i className="px-logtl-stuck" style={{ left: xOf(drag.stuckAt) }} />}
                  <i ref={cursor} className="px-logtl-cursor" style={{ opacity: 0 }} />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      <RestoreLogModal target={restoreTarget} onClose={() => setRestoreTarget(null)} />
      {createPortal(<GlassToast message={toast?.message ?? null} action={toast?.action} className="px-rf-toast px-ag-toast" role="status" data-testid="timeline-toast" />, document.body)}
    </div>
  );
}

/** The picked session's times, unfolding right under its track; folded, it keeps its words until it is shut. */
function PickedRow({
  session,
  taskId,
  widthPx,
  indentPx,
  timezone,
  commands,
  onRestore,
}: {
  session: TimelineSession | null;
  taskId: string;
  widthPx: number;
  indentPx: number;
  timezone: string;
  commands: Pick<PrismsCommands, 'adjustEntry' | 'deleteEntry'>;
  onRestore: (s: TimelineSession) => void;
}) {
  const [kept, setKept] = useState(session);
  if (session && session !== kept) setKept(session);
  const s = session ?? kept;
  const box = useRef<HTMLDivElement>(null);
  const openId = session?.id;
  useEffect(() => {
    if (openId === undefined) return undefined;
    // once it has unfolded: under the last track in view it opens below the fold
    const t = window.setTimeout(() => box.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }), 210);
    return () => window.clearTimeout(t);
  }, [openId]);
  return (
    <div
      ref={box}
      className={`px-unfold px-logtl-edit${session ? ' px-unfold--open' : ''}`}
      style={{ width: widthPx || undefined }}
      data-still="all"
      data-testid={`timeline-edit-${taskId}`}
      onTransitionEnd={(e) => {
        if (!session && e.target === e.currentTarget) setKept(null);
      }}
    >
      <div>
        {s && (
          <ul className="px-logtl-form" style={{ paddingLeft: indentPx < 200 ? 12 : indentPx }}>
            <LogRow key={s.id} entry={s} timezone={timezone} commands={commands} run={(write) => write()} onRequestRestore={() => onRestore(s)} />
          </ul>
        )}
      </div>
    </div>
  );
}
