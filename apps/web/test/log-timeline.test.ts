/** Review › Timeline's arithmetic: tracks and lanes, the fit and the ruler, and where a dragged session lands. */
import type { TimelineSession } from '@prisms/ui';
import { describe, expect, it } from 'vitest';

import { dayBounds } from '../src/clocked-day';
import { buildTracks, clampHourPx, dragClip, fitRange, HOUR, MAX_HOUR_PX, minHourPx, rulerTicks, slideSpeed, type DragLimits } from '../src/log-timeline';

const MIN = 60_000;
const DAY = '2026-11-17';
const bounds = dayBounds(DAY, 4, 'UTC');
const at = (hh: number, mm = 0, ss = 0) => Date.parse(`${DAY}T00:00:00Z`) + hh * HOUR + mm * MIN + ss * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

function session(id: string, task: string, startMs: number, endMs: number | null, extra: Partial<TimelineSession> = {}): TimelineSession {
  const minutes = endMs === null ? null : (endMs - startMs) / MIN;
  return {
    id, task_id: task, started_at: iso(startMs), ended_at: endMs === null ? null : iso(endMs), focus_factor: null, deleted_at: null,
    loggedMinutes: minutes, countedMinutes: minutes, split: false, edited: false,
    taskTitle: `Task ${task}`, projectTitle: 'Launch', visionId: 'v1', ...extra,
  } as unknown as TimelineSession;
}

describe('buildTracks', () => {
  it('gives each task one track, in the order they were first clocked', () => {
    const tracks = buildTracks([session('e3', 'a', at(13), at(14)), session('e2', 'b', at(10), at(11)), session('e1', 'a', at(9), at(10))], bounds, at(18));
    expect(tracks.map((t) => [t.taskId, t.clips.map((c) => c.session.id), t.minutes])).toEqual([['a', ['e1', 'e3'], 120], ['b', ['e2'], 60]]);
  });

  it('keeps the order it is given, so that an edit does not move the rows', () => {
    const sessions = [session('e1', 'a', at(12), at(13)), session('e2', 'b', at(10), at(11)), session('e3', 'c', at(8), at(9))];
    expect(buildTracks(sessions, bounds, at(18), ['a', 'b']).map((t) => t.taskId)).toEqual(['a', 'b', 'c']);
  });

  it('puts overlapping sessions of one task in lanes, and those that only touch in one', () => {
    const [track] = buildTracks([session('e1', 'a', at(9), at(11)), session('e2', 'a', at(10), at(12)), session('e3', 'a', at(11), at(12))], bounds, at(18));
    expect(track!.lanes).toBe(2);
    expect(track!.clips.map((c) => c.lane)).toEqual([0, 1, 0]);
  });

  it('draws a dragged session where it is held, in the lane it was in', () => {
    const sessions = [session('e1', 'a', at(9), at(10)), session('e2', 'a', at(11), at(12))];
    const [track] = buildTracks(sessions, bounds, at(18), [], { id: 'e2', startMs: at(9, 30), endMs: at(10, 30) });
    expect(track!.lanes).toBe(1);
    expect(track!.clips[1]).toMatchObject({ startMs: at(9, 30), endMs: at(10, 30), lane: 0 });
  });

  it('runs a running session to now, and counts a session on the day it started', () => {
    const [carried, running] = buildTracks([session('e0', 'z', at(3), at(5)), session('e1', 'a', at(9), null)], bounds, at(10, 30));
    expect(carried).toMatchObject({ startedHere: false, minutes: 0 });
    expect(running).toMatchObject({ running: true, startedHere: true, minutes: 90 });
    expect(running!.clips[0]!.endMs).toBe(at(10, 30));
  });
});

describe('fitRange, rulerTicks and the zoom', () => {
  it('fits the sessions with some room, and never less than six hours', () => {
    expect(fitRange([{ startMs: at(8), endMs: at(20) }], bounds)).toEqual({ startMs: at(7), endMs: at(21) });
    const short = fitRange([{ startMs: at(12), endMs: at(13) }], bounds);
    expect(short.endMs - short.startMs).toBe(6 * HOUR);
    // against the end of the day it grows the other way
    expect(fitRange([{ startMs: at(27), endMs: at(28) }], bounds)).toEqual({ startMs: at(22), endMs: at(28) });
    expect(fitRange([], bounds)).toEqual(bounds);
  });

  it('labels as finely as there is room for, with lines that land on every label', () => {
    const labels = (px: number) => rulerTicks(bounds, px).filter((t) => t.label).map((t) => (t.ms - bounds.startMs) / MIN);
    expect(labels(30).slice(0, 3)).toEqual([0, 180, 360]);
    expect(labels(80).slice(0, 3)).toEqual([0, 60, 120]);
    expect(labels(300).slice(0, 3)).toEqual([0, 15, 30]);
    for (const px of [10, 30, 45, 80, 150, 300, 480]) {
      const ticks = rulerTicks(bounds, px).map((t) => t.ms);
      const gap = ticks[1]! - ticks[0]!;
      expect((gap / HOUR) * px).toBeGreaterThanOrEqual(8);
      expect(new Set(ticks).size).toBe(ticks.length);
    }
  });

  it('spans a 23-hour and a 25-hour day as what they are', () => {
    const hours = (date: string) => rulerTicks(dayBounds(date, 0, 'America/New_York'), 80).filter((t) => t.hour).length;
    expect([hours('2026-03-08'), hours('2026-03-09'), hours('2026-11-01')]).toEqual([23, 24, 25]);
  });

  it('zooms out to the whole day and in to the minute', () => {
    expect(minHourPx(bounds, 960)).toBe(40);
    expect(clampHourPx(5, bounds, 960)).toBe(40);
    expect(clampHourPx(9999, bounds, 960)).toBe(MAX_HOUR_PX);
  });
});

describe('dragClip', () => {
  const was = { startMs: at(9, 0, 20), endMs: at(10, 0, 50) };
  const lim = (over: Partial<DragLimits> = {}): DragLimits => ({ bounds, nowMs: at(18), magnets: [], reachMs: 4 * MIN, snap: true, ...over });

  it('moves a session onto five minutes and keeps its exact length', () => {
    const to = dragClip('move', was, 62 * MIN, lim());
    expect(to.startMs).toBe(at(10));
    expect(to.endMs - to.startMs).toBe(was.endMs - was.startMs);
  });

  it('goes by the minute with Snap off', () => {
    expect(dragClip('move', was, 62 * MIN, lim({ snap: false, magnets: [at(10, 3)] })).startMs).toBe(at(10, 2));
    expect(dragClip('end', was, 7 * MIN, lim({ snap: false })).endMs).toBe(at(10, 8));
  });

  it('sticks to another session, by whichever end is nearer, and says where', () => {
    const byStart = dragClip('move', was, 3 * HOUR - 2 * MIN, lim({ magnets: [at(12, 1, 7)] }));
    expect(byStart).toMatchObject({ startMs: at(12, 1, 7), stuckAt: at(12, 1, 7) });
    const byEnd = dragClip('move', was, 3 * HOUR - 2 * MIN, lim({ magnets: [at(13, 0, 7)] }));
    expect(byEnd).toMatchObject({ endMs: at(13, 0, 7), stuckAt: at(13, 0, 7) });
    expect(byEnd.endMs - byEnd.startMs).toBe(was.endMs - was.startMs);
  });

  it('put back near where it was, it is exactly where it was', () => {
    for (const grip of ['move', 'start', 'end'] as const) expect(dragClip(grip, was, 2 * MIN, lim())).toEqual({ ...was, stuckAt: null });
  });

  it('trims one end and leaves the other alone', () => {
    expect(dragClip('start', was, -31 * MIN, lim())).toMatchObject({ startMs: at(8, 30), endMs: was.endMs });
    expect(dragClip('end', was, -31 * MIN, lim())).toMatchObject({ startMs: was.startMs, endMs: at(9, 30) });
  });

  it('never ends up shorter than a minute', () => {
    expect(dragClip('start', was, 5 * HOUR, lim()).startMs).toBe(was.endMs - MIN);
    expect(dragClip('end', was, -5 * HOUR, lim()).endMs).toBe(was.startMs + MIN);
  });

  it('never reaches past now or out of the day', () => {
    expect(dragClip('end', was, 20 * HOUR, lim()).endMs).toBe(at(18));
    expect(dragClip('move', was, 20 * HOUR, lim()).endMs).toBe(at(18));
    expect(dragClip('move', was, -20 * HOUR, lim()).startMs).toBe(bounds.startMs);
    expect(dragClip('end', was, 40 * HOUR, lim({ nowMs: at(80) })).endMs).toBe(bounds.endMs);
  });

  it('leaves an end that is already outside the day where it is', () => {
    const over = { startMs: at(3), endMs: at(5) };
    expect(dragClip('end', over, HOUR, lim())).toMatchObject({ startMs: at(3), endMs: at(6) });
    expect(dragClip('move', over, -HOUR, lim()).startMs).toBe(at(3));
  });
});

describe('slideSpeed', () => {
  const view = { left: 200, right: 1000 };
  it('slides the tracks only near an end, faster the nearer', () => {
    expect(slideSpeed(view, 600, 500)).toBe(0);
    expect(slideSpeed(view, 980, 500)).toBeGreaterThan(slideSpeed(view, 965, 500));
    expect(slideSpeed(view, 205, 500)).toBeLessThan(0);
    expect(slideSpeed({ left: 0, right: 60 }, 5, 30)).toBe(0);
  });

  it('a bar picked up near an end stays put until it is carried nearer', () => {
    expect(slideSpeed(view, 220, 220)).toBe(0);
    expect(slideSpeed(view, 240, 220)).toBe(0);
    expect(slideSpeed(view, 205, 220)).toBeLessThan(0);
    expect(slideSpeed(view, 985, 985)).toBe(0);
    expect(slideSpeed(view, 998, 985)).toBeGreaterThan(0);
  });
});
