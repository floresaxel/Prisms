/**
 * Sideways scrolling for a chart wider than its card, with no scrollbar
 * (Analytics › Hours by project): the chart moves itself, so whatever is drawn
 * over its ends (the glass) is placed from the very position it is drawn at.
 *
 *  - Grab anywhere and drag it left or right; let go mid-swipe and it coasts.
 *  - Rest the pointer near either end and it scrolls that way on its own,
 *    faster the closer to the edge.
 *  - A sideways wheel or trackpad swipe (or Shift + wheel) scrolls it; an
 *    up/down wheel is left to the page.
 *
 * `onMove` hears every position, in the frame it is set.
 */
import { stepScroll, type ScrollState } from './glass-edges';

/** How close to an end the pointer has to be for the chart to scroll that way. */
export const EDGE_ZONE = 56;
/** The fastest the edge scroll goes, px per ms (right at the edge). */
const EDGE_MAX_SPEED = 0.9;
/** A press has to move this far before it is a drag rather than a click. */
const SLOP = 5;

export interface ChartPan {
  /** Scroll to `pos` (clamped), eased unless `instant`. */
  scrollTo(pos: number, instant?: boolean): void;
  /** Where it is now. */
  pos(): number;
  /** Re-read the furthest it goes (the chart or its card changed width) and re-apply. */
  refresh(): void;
  destroy(): void;
}

export function attachChartPan(
  el: HTMLElement | SVGElement,
  opts: {
    /** The furthest it scrolls (0: nothing to scroll). */
    max: () => number;
    onMove: (pos: number) => void;
    /** A drag took over (true) or ended (false). */
    onDrag?: (dragging: boolean) => void;
  },
): ChartPan {
  const s: ScrollState = { pos: 0, target: 0, vel: 0 };
  let raf = 0;
  let last = 0;
  /** The pointer's x inside `el` while it is over it and not dragging (null: elsewhere). */
  let hoverX: number | null = null;
  let press: { id: number; x: number; lastX: number; t: number; from: number; live: boolean } | null = null;
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const clamp = (v: number) => Math.max(0, Math.min(opts.max(), v));
  let applied = -1;
  const apply = () => {
    const p = Math.round(s.pos * 2) / 2;
    if (p === applied) return;
    applied = p;
    opts.onMove(p);
  };

  /** The edge scroll's speed for where the pointer rests, px per ms (signed). */
  const edgeSpeed = (): number => {
    if (hoverX === null || press) return 0;
    const w = el.getBoundingClientRect().width;
    const max = opts.max();
    if (max <= 0 || w <= 0) return 0;
    const zone = Math.min(EDGE_ZONE, w * 0.2);
    if (hoverX < zone && s.pos > 0) return -EDGE_MAX_SPEED * ((zone - hoverX) / zone) ** 1.6;
    if (hoverX > w - zone && s.pos < max) return EDGE_MAX_SPEED * ((hoverX - (w - zone)) / zone) ** 1.6;
    return 0;
  };

  const frame = (now: number) => {
    raf = 0;
    const dt = Math.min(last ? now - last : 16, 64);
    last = now;
    const max = opts.max();
    let moving: boolean;
    const edge = edgeSpeed();
    if (press?.live) {
      moving = true;
    } else if (edge !== 0) {
      s.vel = 0;
      s.pos = s.target = clamp(s.pos + edge * dt);
      moving = true;
    } else {
      moving = stepScroll(s, dt, max);
    }
    apply();
    if (moving) kick();
    else last = 0;
  };
  const kick = () => {
    if (!raf) raf = requestAnimationFrame(frame);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || opts.max() <= 0) return;
    s.vel = 0;
    s.target = s.pos;
    press = { id: e.pointerId, x: e.clientX, lastX: e.clientX, t: e.timeStamp, from: s.pos, live: false };
  };
  const onPointerMove = (e: PointerEvent) => {
    const box = el.getBoundingClientRect();
    if (!press || e.pointerId !== press.id) {
      if (e.pointerType === 'mouse') {
        hoverX = e.clientX - box.left;
        if (edgeSpeed() !== 0) kick();
      }
      return;
    }
    if (!press.live) {
      // a click until it has moved: the bars still get their clicks
      if (Math.abs(e.clientX - press.x) < SLOP) return;
      press.live = true;
      press.lastX = e.clientX;
      press.t = e.timeStamp;
      press.from = s.pos;
      hoverX = null;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone */
      }
      el.classList.add('is-grabbing');
      opts.onDrag?.(true);
    }
    const dt = Math.max(1, e.timeStamp - press.t);
    const step = -(e.clientX - press.lastX);
    s.vel = 0.8 * (step / dt) + 0.2 * s.vel;
    press.lastX = e.clientX;
    press.t = e.timeStamp;
    s.pos = s.target = clamp(s.pos + step);
    kick();
  };
  const swallowClick = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  const endPress = (e: PointerEvent, cancelled: boolean) => {
    if (!press || e.pointerId !== press.id) return;
    if (press.live) {
      if (cancelled || reduced || e.timeStamp - press.t > 80) s.vel = 0; // held still before letting go: no flick
      // the drag isn't a click on whatever it started or ended over
      el.addEventListener('click', swallowClick, { capture: true, once: true });
      setTimeout(() => el.removeEventListener('click', swallowClick, { capture: true }), 0);
      el.classList.remove('is-grabbing');
      opts.onDrag?.(false);
    } else s.vel = 0;
    press = null;
    kick();
  };
  const onPointerUp = (e: PointerEvent) => endPress(e, false);
  const onPointerCancel = (e: PointerEvent) => endPress(e, true);
  const onPointerLeave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') hoverX = null;
  };
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) return;
    const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
    if (dx === 0) return;
    const max = opts.max();
    const d = e.deltaMode === 1 ? dx * 16 : e.deltaMode === 2 ? dx * el.getBoundingClientRect().width : dx;
    if (max <= 0 || (d < 0 && s.target <= 0.5) || (d > 0 && s.target >= max - 0.5)) return;
    e.preventDefault();
    s.vel = 0;
    s.target = clamp(s.target + d);
    if (reduced) s.pos = s.target;
    kick();
  };

  el.addEventListener('pointerdown', onPointerDown as EventListener);
  el.addEventListener('pointermove', onPointerMove as EventListener);
  el.addEventListener('pointerup', onPointerUp as EventListener);
  el.addEventListener('pointercancel', onPointerCancel as EventListener);
  el.addEventListener('pointerleave', onPointerLeave as EventListener);
  el.addEventListener('wheel', onWheel as EventListener, { passive: false });
  apply();

  return {
    scrollTo(pos, instant) {
      s.vel = 0;
      s.target = clamp(pos);
      if (instant || reduced) s.pos = s.target;
      kick();
      if (instant || reduced) apply();
    },
    pos: () => s.pos,
    refresh() {
      s.pos = clamp(s.pos);
      s.target = clamp(s.target);
      applied = -1;
      apply();
    },
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      el.removeEventListener('pointerdown', onPointerDown as EventListener);
      el.removeEventListener('pointermove', onPointerMove as EventListener);
      el.removeEventListener('pointerup', onPointerUp as EventListener);
      el.removeEventListener('pointercancel', onPointerCancel as EventListener);
      el.removeEventListener('pointerleave', onPointerLeave as EventListener);
      el.removeEventListener('wheel', onWheel as EventListener);
      el.classList.remove('is-grabbing');
    },
  };
}
