/**
 * Zoom and pan for the Plan › Roadmap views (Flow, Order, Mind map, Outline, List).
 *
 * Every view draws into a scroll box (the viewport) around one scaled element (the
 * board: `transform: scale(zoom)` from its top-left corner, inside a wrapper sized to
 * the scaled box). On that viewport:
 *
 *   Ctrl / ⌘ + wheel, or a trackpad pinch   zoom around the pointer
 *   two-finger pinch on a touch screen      zoom around the fingers, and pan with them
 *   wheel / Shift + wheel                    scroll (the box's own scrolling)
 *   drag empty space                         pan (where the view gives that drag no other job)
 *   hold Space and drag, or middle-drag      pan from anywhere, over cards too
 *
 * The toolbar's − / % / + / Fit call the same zoom, anchored on the viewport's middle.
 * A pan that moved swallows the click it ends in, so a drag that starts on a card
 * never picks it.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

export const ZOOM_MIN = 0.3;
export const ZOOM_MAX = 2;
/** The stops − and + step through. */
export const ZOOM_STOPS = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number.isFinite(z) ? z : 1));

/** The next stop above (dir 1) or below (dir -1) `z`, so − / + land on round numbers after a wheel zoom. */
export function stepZoom(z: number, dir: 1 | -1): number {
  const eps = 0.001;
  if (dir > 0) return ZOOM_STOPS.find((s) => s > z + eps) ?? ZOOM_MAX;
  return [...ZOOM_STOPS].reverse().find((s) => s < z - eps) ?? ZOOM_MIN;
}

/** Zoom after one wheel event: smooth for a trackpad's small deltas, a step for a mouse notch. */
export function wheelZoom(z: number, deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  // a mouse notch (~100px) is about ×1.16; cap one event's change so a fast flick stays sane
  const f = Math.exp(-Math.max(-160, Math.min(160, px)) * 0.0015);
  return clampZoom(z * f);
}

/** The zoom that shows a whole board in the room there is, on a 5% step, never past 125%. */
export function fitZoom(room: { w: number; h: number }, board: { w: number; h: number }): number {
  if (board.w <= 0 || board.h <= 0 || room.w <= 0) return 1;
  const k = Math.min(room.w / board.w, room.h > 0 ? room.h / board.h : Infinity, 1.25);
  return clampZoom(Math.floor(k * 20) / 20);
}

/** Where to scroll so board point (bx, by) at zoom `z` sits under the client point (cx, cy). */
export function anchorScroll(
  scroll: { left: number; top: number },
  boardRect: { left: number; top: number },
  a: { bx: number; by: number; cx: number; cy: number },
  z: number,
): { left: number; top: number } {
  return {
    left: scroll.left + (boardRect.left + a.bx * z - a.cx),
    top: scroll.top + (boardRect.top + a.by * z - a.cy),
  };
}

/** How close to an edge (px) a drag starts panning, and the most it pans per frame. */
export const EDGE_PAN = { ZONE: 56, MAX: 18 } as const;

/**
 * How far to pan this frame while dragging with the pointer at `p` (client px) inside the
 * visible box `edges`: nothing in the middle, easing in across the last `ZONE` px before an
 * edge, full speed on it or past it. Negative is left / up.
 */
export function edgePan(p: { x: number; y: number }, edges: { left: number; right: number; top: number; bottom: number }): { x: number; y: number } {
  const axis = (v: number, lo: number, hi: number) => {
    const zone = Math.min(EDGE_PAN.ZONE, Math.max(0, (hi - lo) / 3));
    if (zone <= 0) return 0;
    const speed = (d: number) => Math.round(EDGE_PAN.MAX * Math.min(1, (zone - d) / zone) ** 2);
    if (v < lo + zone) return -speed(Math.max(0, v - lo));
    if (v > hi - zone) return speed(Math.max(0, hi - v));
    return 0;
  };
  return { x: axis(p.x, edges.left, edges.right), y: axis(p.y, edges.top, edges.bottom) };
}

const EDITABLE ='input, textarea, select, [contenteditable=""], [contenteditable="true"]';
const isEditable = (t: EventTarget | null) => t instanceof Element && !!t.closest(EDITABLE);

interface Anchor {
  bx: number;
  by: number;
  cx: number;
  cy: number;
}

export interface ZoomPan {
  /** Zoom to `z`, keeping what is under the client point (default: the viewport's middle) where it is. */
  zoomAt: (z: number, cx?: number, cy?: number) => void;
  /** One stop in or out. */
  zoomBy: (dir: 1 | -1) => void;
  /** Show the whole board. */
  fit: () => void;
  /** Back to 100%. */
  reset: () => void;
}

export function useZoomPan({
  viewport,
  board,
  zoom,
  setZoom,
  canPanFrom,
}: {
  viewport: RefObject<HTMLElement | null>;
  /** The scaled element (transform-origin at its top-left). */
  board: RefObject<HTMLElement | null>;
  zoom: number;
  setZoom: (z: number) => void;
  /** May a plain left-drag (or one finger) that starts on `target` pan? */
  canPanFrom: (target: Element) => boolean;
}): ZoomPan {
  /** The zoom the DOM is laid out at (what the board's rect reflects). */
  const shown = useRef(zoom);
  /** The zoom last asked for (wheel events can outrun renders). */
  const wanted = useRef(zoom);
  const pending = useRef<Anchor | null>(null);
  const opts = useRef({ setZoom, canPanFrom });
  opts.current = { setZoom, canPanFrom };

  // After each layout: put the anchored point back under the pointer.
  useLayoutEffect(() => {
    shown.current = zoom;
    if (wanted.current !== zoom && !pending.current) wanted.current = zoom;
    const a = pending.current;
    const vp = viewport.current;
    const b = board.current;
    if (!a || !vp || !b) return;
    pending.current = null;
    const next = anchorScroll({ left: vp.scrollLeft, top: vp.scrollTop }, b.getBoundingClientRect(), a, zoom);
    vp.scrollLeft = next.left;
    vp.scrollTop = next.top;
  });

  const middle = () => {
    const r = viewport.current?.getBoundingClientRect();
    return r ? { cx: r.left + r.width / 2, cy: r.top + Math.min(r.height, window.innerHeight - r.top) / 2 } : { cx: 0, cy: 0 };
  };

  const zoomAt = (target: number, cx?: number, cy?: number) => {
    const b = board.current;
    const vp = viewport.current;
    if (cx === undefined || cy === undefined) ({ cx, cy } = middle());
    const z = clampZoom(target);
    if (!b || !vp) {
      wanted.current = z;
      opts.current.setZoom(z);
      return;
    }
    if (pending.current) {
      pending.current.cx = cx;
      pending.current.cy = cy;
    } else {
      const r = b.getBoundingClientRect();
      pending.current = { bx: (cx - r.left) / shown.current, by: (cy - r.top) / shown.current, cx, cy };
    }
    if (z === shown.current) {
      // no re-render coming: move now (a pinch pans while the zoom holds)
      const a = pending.current;
      pending.current = null;
      wanted.current = z;
      const next = anchorScroll({ left: vp.scrollLeft, top: vp.scrollTop }, b.getBoundingClientRect(), a, z);
      vp.scrollLeft = next.left;
      vp.scrollTop = next.top;
      opts.current.setZoom(z);
      return;
    }
    wanted.current = z;
    opts.current.setZoom(z);
  };

  // Wheel, pinch and drag-to-pan, bound to whichever viewport is mounted now.
  const bound = useRef<HTMLElement | null>(null);
  const unbind = useRef<(() => void) | null>(null);
  const zoomAtRef = useRef(zoomAt);
  zoomAtRef.current = zoomAt;
  useEffect(() => {
    const vp = viewport.current;
    if (vp === bound.current) return;
    unbind.current?.();
    unbind.current = null;
    bound.current = vp;
    if (!vp) return;
    unbind.current = bind(vp, {
      zoomAt: (z, cx, cy) => zoomAtRef.current(z, cx, cy),
      wanted: () => wanted.current,
      shown: () => shown.current,
      board: () => board.current,
      canPanFrom: (t) => opts.current.canPanFrom(t),
    });
  });
  useEffect(
    () => () => {
      unbind.current?.();
      unbind.current = null;
      bound.current = null;
    },
    [],
  );

  return {
    zoomAt,
    zoomBy: (dir) => zoomAt(stepZoom(wanted.current, dir)),
    reset: () => zoomAt(1),
    fit: () => {
      const vp = viewport.current;
      const b = board.current;
      if (!vp || !b) return;
      const cs = getComputedStyle(vp);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      const vr = vp.getBoundingClientRect();
      const z = fitZoom(
        { w: vp.clientWidth - padX - 4, h: Math.min(vp.clientHeight, window.innerHeight - Math.max(0, vr.top)) - padY - 4 },
        // a board that stretches to fill the canvas says how big its content is (data-fit-w/h)
        {
          w: Number(b.dataset.fitW) || Math.max(b.offsetWidth, b.scrollWidth),
          h: Number(b.dataset.fitH) || Math.max(b.offsetHeight, b.scrollHeight),
        },
      );
      // the board's top-left corner to the viewport's top-left corner
      pending.current = { bx: 0, by: 0, cx: vr.left, cy: vr.top };
      if (z === shown.current) {
        vp.scrollLeft = 0;
        vp.scrollTop = 0;
        pending.current = null;
        return;
      }
      wanted.current = z;
      setZoom(z);
    },
  };
}

interface Bindings {
  zoomAt: (z: number, cx: number, cy: number) => void;
  wanted: () => number;
  shown: () => number;
  board: () => HTMLElement | null;
  canPanFrom: (t: Element) => boolean;
}

/** Native listeners: wheel needs `passive: false`, and pans must run before React's handlers. */
function bind(vp: HTMLElement, b: Bindings): () => void {
  let hover = false;
  let space = false;
  let pan: { id: number; x0: number; y0: number; sl: number; st: number; live: boolean } | null = null;
  const touches = new Map<number, { x: number; y: number }>();
  let pinch: { d0: number; z0: number } | null = null;

  const setClass = () => {
    vp.classList.toggle('px-zp--grab', space && !pan);
    vp.classList.toggle('px-zp--panning', !!pan?.live || !!pinch);
  };

  const swallowClick = () => {
    const stop = (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
  };

  const onWheel = (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return; // plain wheel scrolls the box
    e.preventDefault();
    b.zoomAt(wheelZoom(b.wanted(), e.deltaY, e.deltaMode), e.clientX, e.clientY);
  };

  const mid = () => {
    const [p, q] = [...touches.values()];
    return { x: (p!.x + q!.x) / 2, y: (p!.y + q!.y) / 2, d: Math.hypot(p!.x - q!.x, p!.y - q!.y) };
  };

  const onDown = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        // two fingers: whatever the first one started (a card drag, a box select) gives way to the pinch
        const first = pan?.id ?? [...touches.keys()][0]!;
        pan = null;
        const board = b.board();
        if (board && typeof PointerEvent === 'function') {
          board.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: first }));
        }
        const m = mid();
        pinch = { d0: Math.max(1, m.d), z0: b.wanted() };
        e.stopPropagation();
        e.preventDefault();
        setClass();
        return;
      }
      if (touches.size > 2) return;
    }
    const forced = e.button === 1 || (e.button === 0 && space);
    if (!forced && !(e.button === 0 && e.target instanceof Element && !isEditable(e.target) && b.canPanFrom(e.target))) return;
    pan = { id: e.pointerId, x0: e.clientX, y0: e.clientY, sl: vp.scrollLeft, st: vp.scrollTop, live: forced };
    if (forced) {
      // the board's own handlers (card drags, box select) never see this press
      e.stopPropagation();
      e.preventDefault();
    }
    setClass();
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && touches.size === 2) {
        const m = mid();
        b.zoomAt(pinch.z0 * (m.d / pinch.d0), m.x, m.y);
        return;
      }
    }
    if (!pan || e.pointerId !== pan.id) return;
    const dx = e.clientX - pan.x0;
    const dy = e.clientY - pan.y0;
    if (!pan.live) {
      if (Math.hypot(dx, dy) < 4) return;
      pan.live = true;
      window.getSelection()?.removeAllRanges();
      setClass();
    }
    vp.scrollLeft = pan.sl - dx;
    vp.scrollTop = pan.st - dy;
  };

  const onUp = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      touches.delete(e.pointerId);
      if (pinch && touches.size < 2) {
        pinch = null;
        swallowClick();
        setClass();
        return;
      }
    }
    if (!pan || e.pointerId !== pan.id) return;
    if (pan.live && e.type === 'pointerup') swallowClick();
    pan = null;
    setClass();
  };

  // a middle press would start the browser's autoscroll
  const onMouseDown = (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  };
  const onEnter = () => (hover = true);
  const onLeave = () => (hover = false);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || !hover || isEditable(e.target)) return;
    // a focused button would click on Space; the page would scroll
    e.preventDefault();
    if (!space) {
      space = true;
      setClass();
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || !space) return;
    space = false;
    setClass();
  };
  const onBlur = () => {
    space = false;
    pan = null;
    pinch = null;
    touches.clear();
    setClass();
  };

  vp.addEventListener('wheel', onWheel, { passive: false });
  vp.addEventListener('pointerdown', onDown, true);
  vp.addEventListener('mousedown', onMouseDown);
  vp.addEventListener('pointerenter', onEnter);
  vp.addEventListener('pointerleave', onLeave);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  return () => {
    vp.removeEventListener('wheel', onWheel);
    vp.removeEventListener('pointerdown', onDown, true);
    vp.removeEventListener('mousedown', onMouseDown);
    vp.removeEventListener('pointerenter', onEnter);
    vp.removeEventListener('pointerleave', onLeave);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    vp.classList.remove('px-zp--grab', 'px-zp--panning');
  };
}
