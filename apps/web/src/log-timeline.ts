/**
 * Review › Timeline, the arithmetic: which track a session lies on, how far the
 * ruler is zoomed, and where a session ends up while it is dragged or trimmed.
 *
 * PURE: no clock, no DOM. The component feeds it pointer distances and "now".
 *
 * A track is a task; a clip is one of its sessions. Sessions of one task that
 * overlap (two devices, offline) go into lanes under each other, so neither hides.
 */
import type { TimelineSession } from '@prisms/ui';

import type { DayBounds } from './clocked-day';

const MINUTE = 60_000;
export const HOUR = 3_600_000;

export interface TimelineClip {
  session: TimelineSession;
  startMs: number;
  /** A running session ends "now". */
  endMs: number;
  running: boolean;
  lane: number;
}

export interface TimelineTrack {
  taskId: string;
  title: string;
  projectTitle: string | null;
  visionId: string | null;
  clips: TimelineClip[];
  lanes: number;
  running: boolean;
  /** Counted minutes of the sessions that STARTED this day, which is the day they are logged on. */
  minutes: number;
  /** False when all it shows is the rest of a session from the day before. */
  startedHere: boolean;
}

/** A session's times as they are on screen before the store has them (a drag, or one just let go). */
export interface ClipTimes {
  id: string;
  startMs: number;
  endMs: number;
}

/**
 * The day's sessions as tracks. `order` is the order the tracks were in: a task in
 * it keeps its place (moving a session must not shuffle the rows under the
 * pointer), the others follow in the order they were first clocked. `shown` stands
 * in for one session's stored times; lanes go by the stored ones, so a session
 * carried across another of its task passes over it instead of hopping rows.
 */
export function buildTracks(sessions: readonly TimelineSession[], bounds: DayBounds, nowMs: number, order: readonly string[] = [], shown: ClipTimes | null = null): TimelineTrack[] {
  const byTask = new Map<string, TimelineTrack>();
  const laneEnds = new Map<string, number[]>();
  for (const s of [...sessions].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))) {
    const running = s.ended_at === null;
    const startMs = Date.parse(s.started_at);
    const endMs = Math.max(startMs, running ? nowMs : Date.parse(s.ended_at!));
    let track = byTask.get(s.task_id);
    if (!track) {
      track = { taskId: s.task_id, title: s.taskTitle, projectTitle: s.projectTitle, visionId: s.visionId, clips: [], lanes: 1, running: false, minutes: 0, startedHere: false };
      byTask.set(s.task_id, track);
      laneEnds.set(s.task_id, []);
    }
    const ends = laneEnds.get(s.task_id)!;
    const free = ends.findIndex((end) => end <= startMs);
    const lane = free === -1 ? ends.length : free;
    ends[lane] = endMs;
    track.lanes = ends.length;
    const times = shown?.id === s.id ? { startMs: shown.startMs, endMs: running ? endMs : shown.endMs } : { startMs, endMs };
    track.clips.push({ session: s, ...times, running, lane });
    if (running) track.running = true;
    if (startMs >= bounds.startMs) {
      track.startedHere = true;
      track.minutes += s.countedMinutes ?? (endMs - startMs) / MINUTE;
    }
  }

  const place = new Map(order.map((id, i) => [id, i]));
  return [...byTask.values()]
    .map((track, i) => ({ track, at: place.get(track.taskId) ?? order.length + i }))
    .sort((a, b) => a.at - b.at)
    .map((x) => x.track);
}

// --- zoom -----------------------------------------------------------------

/** The closest the ruler goes: 8 px a minute. */
export const MAX_HOUR_PX = 480;
/** The least a fitted view covers, so one short session does not fill the whole width. */
const FIT_MIN = 6 * HOUR;
/** Room on either side, to carry the first and the last session into. */
const FIT_PAD = HOUR;

/** The widest zoom that still makes sense for a view `viewPx` wide: the whole day in it. */
export const minHourPx = (bounds: DayBounds, viewPx: number): number => Math.max(8, viewPx / ((bounds.endMs - bounds.startMs) / HOUR));

export const clampHourPx = (px: number, bounds: DayBounds, viewPx: number): number => Math.min(MAX_HOUR_PX, Math.max(minHourPx(bounds, viewPx), px));

/** What "Fit" shows: the day's sessions with an hour of room, at least six hours; a day with none shows whole. */
export function fitRange(clips: readonly { startMs: number; endMs: number }[], bounds: DayBounds): DayBounds {
  if (clips.length === 0) return bounds;
  let from = Math.max(bounds.startMs, Math.min(...clips.map((c) => c.startMs)) - FIT_PAD);
  let to = Math.min(bounds.endMs, Math.max(...clips.map((c) => c.endMs)) + FIT_PAD);
  const short = FIT_MIN - (to - from);
  if (short > 0) {
    from = Math.max(bounds.startMs, from - short / 2);
    to = Math.min(bounds.endMs, from + FIT_MIN);
    from = Math.max(bounds.startMs, to - FIT_MIN);
  }
  return { startMs: from, endMs: to };
}

const LABEL_STEPS = [5, 10, 15, 30, 60, 120, 180, 240, 360];
const LINE_STEPS = [1, 5, 15, 30, 60];

export interface RulerTick {
  ms: number;
  /** Carries the time; the rest are only lines. */
  label: boolean;
  /** On the hour. */
  hour: boolean;
}

/** The ruler's marks for a zoom: as many labels as fit without touching, finer lines between them. */
export function rulerTicks(bounds: DayBounds, hourPx: number, labelPx = 66): RulerTick[] {
  const pxPerMin = hourPx / 60;
  const label = LABEL_STEPS.find((m) => m * pxPerMin >= labelPx) ?? LABEL_STEPS.at(-1)!;
  // a line step has to land on every label
  const line = Math.min(label, LINE_STEPS.find((m) => m * pxPerMin >= 9 && label % m === 0) ?? label);
  const ticks: RulerTick[] = [];
  const total = (bounds.endMs - bounds.startMs) / MINUTE;
  for (let m = 0; m < total; m += line) ticks.push({ ms: bounds.startMs + m * MINUTE, label: m % label === 0, hour: m % 60 === 0 });
  return ticks;
}

// --- dragging -------------------------------------------------------------

/** What is held: the whole session, or one of its ends. */
export type Grip = 'move' | 'start' | 'end';

export interface DragLimits {
  bounds: DayBounds;
  nowMs: number;
  /** Times an edge sticks to: the other sessions' starts and ends, and now. */
  magnets: readonly number[];
  /** How near an edge has to come to stick. */
  reachMs: number;
  /** False: to the minute, and nothing sticks. */
  snap: boolean;
}

export interface DragResult {
  startMs: number;
  endMs: number;
  /** The time an edge has stuck to, for the guide line. */
  stuckAt: number | null;
}

const SNAP_MIN = 5;

function nearest(ms: number, magnets: readonly number[], reachMs: number): number | null {
  let best: number | null = null;
  for (const m of magnets) {
    const d = Math.abs(m - ms);
    if (d <= reachMs && (best === null || d < Math.abs(best - ms))) best = m;
  }
  return best;
}

/**
 * Where a session is after its grip has been pulled `deltaMs`. It stays inside the
 * day on show (an end already outside it may stay where it is), never reaches past
 * now, and never gets shorter than a minute. Moved, it keeps its exact length. Its
 * own old place is a magnet too, so it can be put back exactly.
 */
export function dragClip(grip: Grip, was: { startMs: number; endMs: number }, deltaMs: number, lim: DragLimits): DragResult {
  const grid = (lim.snap ? SNAP_MIN : 1) * MINUTE;
  const round = (ms: number) => Math.round(ms / grid) * grid;
  const first = Math.min(was.startMs, lim.bounds.startMs);
  const last = Math.min(lim.nowMs, Math.max(was.endMs, lim.bounds.endMs));
  const length = was.endMs - was.startMs;
  /** Held between two times; given up where there is no room between them. */
  const hold = (ms: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, ms));
  const stick = (ms: number, own: number) => (lim.snap ? nearest(ms, [...lim.magnets, own], lim.reachMs) : null);

  if (grip === 'move') {
    const raw = was.startMs + deltaMs;
    const atStart = stick(raw, was.startMs);
    const atEnd = stick(raw + length, was.endMs);
    const byEnd = atEnd !== null && (atStart === null || Math.abs(atEnd - raw - length) < Math.abs(atStart - raw));
    const wanted = byEnd ? atEnd - length : (atStart ?? round(raw));
    const startMs = hold(wanted, first, Math.max(first, last - length));
    const stuck = byEnd ? atEnd : atStart;
    return { startMs, endMs: startMs + length, stuckAt: startMs === wanted && startMs !== was.startMs ? stuck : null };
  }
  if (grip === 'start') {
    const raw = was.startMs + deltaMs;
    const at = stick(raw, was.startMs);
    const wanted = at ?? round(raw);
    const startMs = hold(wanted, first, Math.max(first, was.endMs - MINUTE));
    return { startMs, endMs: was.endMs, stuckAt: startMs === wanted && startMs !== was.startMs ? at : null };
  }
  const raw = was.endMs + deltaMs;
  const at = stick(raw, was.endMs);
  const wanted = at ?? round(raw);
  const endMs = hold(wanted, was.startMs + MINUTE, Math.max(last, was.startMs + MINUTE));
  return { startMs: was.startMs, endMs, stuckAt: endMs === wanted && endMs !== was.endMs ? at : null };
}

const SLIDE_ZONE = 44;

/**
 * The speed (px a second, + is right) the tracks slide at with the pointer held at
 * `x`, near an end of `view`. A session picked up (`from`) already near an end has
 * to be carried nearer to it first: the tracks must not run off under a bar that
 * has only just been pressed.
 */
export function slideSpeed(view: { left: number; right: number }, x: number, from: number): number {
  if (view.right - view.left < 3 * SLIDE_ZONE) return 0;
  const into = (d: number) => 60 + 640 * Math.min(1, d / SLIDE_ZONE) ** 2;
  const low = view.left + Math.min(SLIDE_ZONE, Math.max(0, from - view.left - 8));
  const high = view.right - Math.min(SLIDE_ZONE, Math.max(0, view.right - from - 8));
  if (x < low) return -into(low - x);
  if (x > high) return into(x - high);
  return 0;
}
