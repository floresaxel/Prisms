/**
 * Scrolling the Agenda through its pages, with nothing on screen that says so.
 *
 * Days travel sideways: a trackpad swiped left or right anywhere on the sheet,
 * Shift + wheel, or a plain wheel over the day headers (over the hours it
 * scrolls the hours). The month travels up and down, on any wheel or swipe. The
 * left and right arrow keys move either by a page, as a notch does; up and down
 * do what the wheel does: the hours, an hour at a time, or the month.
 *
 * A trackpad moves the sheet with the fingers, across as many pages as they go,
 * and it comes to rest on a whole page: the next one when the swipe was on its
 * way there, else back where it was. A mouse wheel has no in-between, so one
 * notch is one page, eased.
 *
 * While it moves the screen renders the page before and the page after beside
 * the one shown (`panning`), and `at` says how far off it the sheet is, in
 * pages. Past half way the neighbour becomes the page shown and `at` starts
 * again from the other side, so there is always a page to come either way.
 * The runner writes only inline styles React does not own (`paint`).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';

import { prefersReducedMotion } from './agenda-motion';
import { GLASS_CLASS, GLASS_NOW } from './glass-edges';
import { keysTaken } from './type-to-capture';

/** No wheel event for this long: the fingers are off (or the notch is done). */
export const PAN_REST_MS = 140;
/** A swipe gets this far (share of a page) before letting go carries it to the next page. */
export const PAN_COMMIT = 0.08;
/** Notches spun faster than the sheet travels queue up to this many pages. */
const MAX_AHEAD = 3;
/** An arrow key held down turns the next page once the last is this close (share of a page): steady, not a blur. */
const HELD_NEAR = 0.3;
/** How fast the sheet eases to where it will rest. */
const EASE_MS = 85;

type WheelLike = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey'> & { wheelDeltaX?: number; wheelDeltaY?: number };

/** The wheel's travel in px, Shift + wheel read as sideways everywhere (some browsers already do). */
export function wheelTravel(e: WheelLike): { x: number; y: number } {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  const x = e.deltaX * unit;
  const y = e.deltaY * unit;
  return e.shiftKey && x === 0 ? { x: y, y: 0 } : { x, y };
}

/** How many notches of a mouse wheel this event is (signed), or 0 for a trackpad's smooth travel. */
export function wheelNotches(e: WheelLike): number {
  const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (d === 0) return 0;
  if (e.deltaMode !== 0) return Math.sign(d);
  const raw = Math.abs((d === e.deltaX ? e.wheelDeltaX : e.wheelDeltaY) ?? 0);
  return Math.abs(d) >= 50 && raw >= 120 && raw % 120 === 0 ? Math.sign(d) * (raw / 120) : 0;
}

/** Where a swipe let go at `at` pages comes to rest, `dir` being the way it was last going. */
export function restOf(at: number, dir: number): number {
  const base = Math.trunc(at);
  const part = at - base;
  return Math.abs(part) >= PAN_COMMIT && Math.sign(part) === Math.sign(dir) ? base + Math.sign(part) : base;
}

/** Whole pages to turn so `at` is back within half a page of the one shown. */
export function pagesPast(at: number): number {
  return Math.abs(at) > 0.5 ? Math.sign(at) * Math.ceil(Math.abs(at) - 0.5) : 0;
}

/**
 * Tells a trackpad's coasting (the events that carry on after the fingers are
 * off) from the fingers: from a real flick, ever smaller steps. Its long tail
 * would hold the sheet between two pages, so it is let go of early.
 */
export class Coast {
  private peak = 0;
  private prev = 0;
  private falling = 0;
  /** One more step of `d` px; true once the flick is only coasting. */
  step(d: number): boolean {
    const a = Math.abs(d);
    this.falling = a <= this.prev ? this.falling + 1 : 0;
    this.prev = a;
    this.peak = Math.max(this.peak, a);
    return this.peak >= 20 && this.falling >= 4 && a <= this.peak * 0.35;
  }
  /** Whether a step of `d` px is a new push, not more of the tail. */
  pushed(d: number): boolean {
    return Math.abs(d) > this.prev * 1.6 + 3;
  }
}

export interface PagePanOptions {
  /** The month travels up and down; days travel sideways. */
  vertical: boolean;
  /** Whether the sheet may be moved right now (nothing carried, named or in motion). */
  ready: () => boolean;
  /** One page's length on screen, px. */
  pageSize: () => number;
  /** An hour's height, px, or 0 while there are no hours to scroll. */
  hourSize: () => number;
  onStart: () => void;
  /** Turn `by` pages: the page shown is now another. */
  onTurn: (by: number) => void;
  /** Place the rendered strip `at` pages from the page shown; null: take every style off again. */
  paint: (at: number | null) => void;
}

/** Whether a plain up/down wheel over `target` is free to move the days: over their headers, where nothing else would scroll. */
function overHeaders(target: Element, root: HTMLElement): boolean {
  if (!target.closest('.px-cal-days--head, .px-cal-corner--head')) return false;
  const lane = target.closest('.px-cal-allday');
  return !(lane && lane.scrollHeight > lane.clientHeight + 1) && !pageScrolls(root);
}

/** A window too short for the sheet scrolls the page itself: an up/down wheel is for that. */
function pageScrolls(root: HTMLElement): boolean {
  const content = root.closest<HTMLElement>('.px-content');
  return content !== null && content.scrollHeight > content.clientHeight + 1;
}

/** `[panning, stop]`: whether the neighbours are to be rendered, and a way to land at once (before a button moves the sheet). */
export function usePagePan(rootRef: RefObject<HTMLElement | null>, page: number, options: PagePanOptions): [boolean, () => void] {
  const [panning, setPanning] = useState(false);
  const opts = useRef(options);
  opts.current = options;
  const run = useRef({ on: false, at: 0, to: 0, follow: false, dir: 0, last: 0, raf: 0 });

  /** Turn to whichever page `at` is nearest, then rest there. */
  const land = useCallback((at: number) => {
    const s = run.current;
    if (!s.on) return;
    cancelAnimationFrame(s.raf);
    s.on = false;
    s.at = s.to = 0;
    const by = Math.round(at);
    flushSync(() => {
      if (by !== 0) opts.current.onTurn(by);
      setPanning(false);
    });
    opts.current.paint(null);
  }, []);
  const stop = useCallback(() => {
    const s = run.current;
    land(s.follow ? restOf(s.to, s.dir) : s.to);
  }, [land]);

  // the strip is in the page (or a turn has just changed it): place it before it is seen
  useLayoutEffect(() => {
    if (panning && run.current.on) opts.current.paint(run.current.at);
  }, [panning, page]);

  useEffect(() => {
    if (!panning) return undefined;
    const s = run.current;
    let before = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(64, Math.max(0, now - before));
      before = now;
      if (s.follow && performance.now() - s.last > PAN_REST_MS) {
        s.follow = false;
        s.to = restOf(s.to, s.dir);
      }
      if (s.follow || prefersReducedMotion()) s.at = s.to;
      else s.at += (s.to - s.at) * (1 - Math.exp(-dt / EASE_MS));
      if (!s.follow && Math.abs(s.to - s.at) * opts.current.pageSize() < 0.5) {
        land(s.to);
        return;
      }
      s.raf = requestAnimationFrame(frame);
      const by = pagesPast(s.at);
      if (by !== 0) {
        s.at -= by;
        s.to -= by;
        flushSync(() => opts.current.onTurn(by));
      }
      opts.current.paint(s.at);
    };
    s.raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(s.raf);
  }, [panning, land]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const s = run.current;
    /** What this run of wheel events turned out to be. */
    let gesture: 'pages' | 'notches' | 'other' | null = null;
    let last = -Infinity;
    let coast = new Coast();
    /** The flick has been let go of: the rest of its tail moves nothing. */
    let spent = false;
    let sumX = 0;
    let sumY = 0;

    /** The wheel now coming through is a key's own (scrollHours), not a hand's. */
    let keyed = false;

    const onWheel = (e: WheelEvent) => {
      if (keyed) return;
      if (e.ctrlKey || e.metaKey || !(e.target instanceof Element)) return; // (a pinch: the plans)
      const { x, y } = wheelTravel(e);
      if (x === 0 && y === 0) return;
      const now = performance.now();
      // by when it was sent, not when a busy page got to it: a stall is not the fingers lifting
      if (e.timeStamp - last > PAN_REST_MS) {
        gesture = null;
        coast = new Coast();
        spent = false;
        sumX = sumY = 0;
      }
      last = e.timeStamp;
      sumX += Math.abs(x);
      sumY += Math.abs(y);
      const { vertical } = opts.current;
      const sideways = Math.abs(x) > Math.abs(y);
      // one that set off up or down over the hours may still turn out to be a swipe
      if (gesture === null || (gesture === 'other' && sumX > 24 && sumX > 2 * sumY)) {
        const own = e.target.closest('.px-tb-card, .px-ag-mo-more, [role="dialog"], input, textarea, select') === null;
        const free = sideways || (vertical ? !pageScrolls(root) : overHeaders(e.target, root));
        gesture = !own || !free ? 'other' : wheelNotches(e) !== 0 ? 'notches' : 'pages';
      }
      if (gesture === 'other') return;
      // ours: the hours, the page and the browser's back swipe all leave it alone
      e.preventDefault();
      e.stopPropagation();
      if (!s.on && !opts.current.ready()) return;
      const d = sideways ? x : y;

      if (gesture === 'pages') {
        if (spent && coast.pushed(d)) {
          spent = false;
          coast = new Coast();
        }
        const coasting = coast.step(d);
        if (spent) return;
        const size = opts.current.pageSize();
        if (!(size > 0)) return;
        if (!s.follow) s.to = s.at; // taken up from wherever it is on its way
        s.to += d / size;
        s.dir = Math.sign(d);
        s.follow = !coasting;
        if (coasting) {
          spent = true;
          s.to = restOf(s.to, s.dir);
        }
      } else ahead(wheelNotches(e) || Math.sign(d));
      s.last = now;
      begin();
    };
    /** Send it y whole pages on from where it is already going. */
    const ahead = (by: number) => {
      s.follow = false;
      s.to = Math.max(-MAX_AHEAD, Math.min(MAX_AHEAD, Math.round(s.to) + by));
    };
    const begin = () => {
      if (s.on) return;
      s.on = true;
      opts.current.onStart();
      setPanning(true);
    };
    const onKey = (e: KeyboardEvent) => {
      const by = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (by === 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented || keysTaken(e.target)) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (!opts.current.vertical) {
          const hour = opts.current.hourSize();
          if (!(hour > 0)) return;
          e.preventDefault();
          keyed = true;
          scrollHours(root, by * (e.repeat ? hour / 2 : hour));
          keyed = false;
          return;
        }
        if (pageScrolls(root)) return; // the page's own, as the wheel is there
      }
      if (!s.on && !opts.current.ready()) return;
      e.preventDefault();
      if (e.repeat && s.on && Math.abs(s.to - s.at) > HELD_NEAR) return;
      ahead(by);
      begin();
    };
    // a press lands it first: what is under the pointer holds still from here on
    const onPress = () => stop();
    root.addEventListener('wheel', onWheel, { passive: false, capture: true });
    document.addEventListener('pointerdown', onPress, true);
    window.addEventListener('keydown', onKey);
    return () => {
      root.removeEventListener('wheel', onWheel, { capture: true });
      document.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('keydown', onKey);
      cancelAnimationFrame(s.raf);
      s.on = false;
    };
  }, [rootRef, stop]);

  return [panning, stop];
}

/** About how long the browser takes to scroll the hours smoothly. */
const SENT_MS = 250;
/** Where the browser was last sent to scroll the hours. */
let sent: { list: HTMLElement | null; top: number; at: number } = { list: null, top: 0, at: 0 };

/** Scroll the hours by `px` as a wheel over them would: the glass eases them there, and they count as moved by hand. */
function scrollHours(root: HTMLElement, px: number): void {
  const list = root.querySelector<HTMLElement>('.px-cal-scroll');
  if (!list) return;
  const free = list.dispatchEvent(new WheelEvent('wheel', { deltaY: px, bubbles: true, cancelable: true }));
  if (!free || list.parentElement?.classList.contains(GLASS_CLASS)) return;
  // without the glass the browser scrolls them, which a wheel sent from here does not set off. A press
  // while they are still on their way adds to where they are going, not to where they have got to.
  const now = performance.now();
  const from = sent.list === list && now - sent.at < SENT_MS ? sent.top : list.scrollTop;
  const top = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, from + px));
  sent = { list, top, at: now };
  list.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

/** Place the days: every row's strip holds the page before, the one shown and the one after. */
export function paintDays(root: HTMLElement | null, at: number | null, perRow: number): void {
  const move = at === null ? '' : `translateX(${(-(1 + at) * perRow * 100).toFixed(3)}%)`;
  for (const col of root?.querySelectorAll<HTMLElement>('.px-cal-days > .px-cal-col') ?? []) col.style.transform = move;
  // the glass at the hours' ends is a picture of them: redrawn with them, in this same frame
  for (const list of root?.querySelectorAll('.px-cal-scroll') ?? []) list.dispatchEvent(new Event(GLASS_NOW));
}

export interface MonthStrip {
  /** Every week from the month before to the month after, each once (two months share the week they meet in). */
  weeks: string[][];
  /** The first week and the number of weeks of the month before, the one shown and the one after. */
  spans: [MonthSpan, MonthSpan, MonthSpan];
}
export interface MonthSpan {
  from: number;
  count: number;
}

export function monthStrip(before: string[][], shown: string[][], after: string[][]): MonthStrip {
  const weeks: string[][] = [];
  const spans = [before, shown, after].map((month) => {
    const first = month[0]![0]!;
    const met = weeks.findIndex((w) => w[0] === first);
    const from = met < 0 ? weeks.length : met;
    weeks.push(...month.slice(weeks.length - from));
    return { from, count: month.length };
  });
  return { weeks, spans: spans as MonthStrip['spans'] };
}

/** The weeks in view `at` pages from the month shown: a month of six weeks closes up as one of five comes in. */
export function monthView(spans: MonthStrip['spans'], at: number): { from: number; count: number } {
  const [before, shown, after] = spans;
  const to = at < 0 ? before : after;
  const t = Math.min(1, Math.abs(at));
  return { from: shown.from + (to.from - shown.from) * t, count: shown.count + (to.count - shown.count) * t };
}

export function paintMonth(root: HTMLElement | null, at: number | null, spans: MonthStrip['spans'] | null): void {
  const rows = root?.querySelector<HTMLElement>('.px-ag-mo-rows');
  if (!rows) return;
  if (at === null || !spans) {
    rows.style.removeProperty('--px-mo-row');
    for (const row of rows.children) (row as HTMLElement).style.transform = '';
    return;
  }
  const { from, count } = monthView(spans, at);
  const h = rows.clientHeight / count;
  rows.style.setProperty('--px-mo-row', `${h.toFixed(3)}px`);
  const move = `translateY(${(-from * h).toFixed(3)}px)`;
  for (const row of rows.children) (row as HTMLElement).style.transform = move;
}