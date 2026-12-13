/**
 * The roadmap canvas's minimap (components/RoadmapFlow): the board drawn small, with a
 * rectangle for what the canvas is showing. Click it to move there.
 *
 * It fades in while you move the map yourself (a wheel, a drag, a touch) and out again a
 * moment after you stop, unless the pointer is on it; `pinned` (the Minimap switch) keeps it
 * up. It follows the board's scroll on its own, so moving around redraws only this, never
 * the whole roadmap.
 *
 * The view rectangle takes the minimap's own corner radius at whichever corners it reaches,
 * so the minimap's rounded edge never clips its outline.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

import { prefersReducedMotion } from '../agenda-motion';

/** The minimap's corner radius (theme.css `.px-cv-mm`), and the view rectangle's own. */
const MM_R = 9;
const VP_R = 3;
/** How long a wheel or touch counts as you moving the map (smooth scrolling runs on after it). */
const INTENT_MS = 450;
/** How long it stays up once the map stops. */
const LINGER_MS = 1000;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A view-rectangle corner `dx`, `dy` in from the minimap's corner: round enough to stay inside its curve. */
const cornerR = (dx: number, dy: number) => clamp(MM_R - Math.max(dx, dy), VP_R, MM_R);

export function RoadmapMinimap({
  scrollRef,
  zoom,
  w,
  h,
  scale,
  pinned,
  watch,
  children,
}: {
  /** The board's scroller. */
  scrollRef: RefObject<HTMLDivElement | null>;
  zoom: number;
  /** The roadmap's size on the board, and how much smaller the minimap draws it. */
  w: number;
  h: number;
  scale: number;
  /** Always showing (the Minimap switch), rather than only while you move around. */
  pinned: boolean;
  /** Changes whenever the canvas's room may have (layout, the details sheet). */
  watch: string;
  /** The board drawn small: SVG shapes, already scaled. */
  children: ReactNode;
}) {
  const [box, setBox] = useState({ l: 0, t: 0, w: 0, h: 0 });
  const [peek, setPeek] = useState(false);
  const hover = useRef(false);
  const hideT = useRef(0);

  const hideSoon = (ms: number) => {
    window.clearTimeout(hideT.current);
    hideT.current = window.setTimeout(() => {
      if (!hover.current) setPeek(false);
    }, ms);
  };
  const hideSoonRef = useRef(hideSoon);
  hideSoonRef.current = hideSoon;

  useEffect(() => {
    const vp = scrollRef.current;
    if (!vp) return;
    let raf = 0;
    const read = () => {
      raf = 0;
      const cs = getComputedStyle(vp);
      setBox({ l: vp.scrollLeft - (parseFloat(cs.paddingLeft) || 0), t: vp.scrollTop - (parseFloat(cs.paddingTop) || 0), w: vp.clientWidth, h: vp.clientHeight });
    };
    const later = () => {
      if (!raf) raf = requestAnimationFrame(read);
    };
    // Only your own moving shows it: a scroll that follows a wheel, touch or drag on the board
    // (not one the canvas makes, like coming back to where you were or revealing a card).
    let intentUntil = 0;
    let down = false;
    const intend = () => {
      intentUntil = performance.now() + INTENT_MS;
    };
    const onDown = () => {
      down = true;
      intend();
    };
    const onUp = () => {
      if (!down) return;
      down = false;
      intend();
    };
    const onScroll = () => {
      later();
      if (!down && performance.now() > intentUntil) return;
      setPeek(true);
      hideSoonRef.current(LINGER_MS);
    };
    read();
    vp.addEventListener('scroll', onScroll, { passive: true });
    vp.addEventListener('wheel', intend, { passive: true, capture: true });
    vp.addEventListener('touchstart', intend, { passive: true, capture: true });
    vp.addEventListener('pointerdown', onDown, { capture: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', later);
    return () => {
      vp.removeEventListener('scroll', onScroll);
      vp.removeEventListener('wheel', intend, { capture: true });
      vp.removeEventListener('touchstart', intend, { capture: true });
      vp.removeEventListener('pointerdown', onDown, { capture: true });
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('resize', later);
      cancelAnimationFrame(raf);
    };
  }, [scrollRef, zoom, watch]);

  useEffect(() => () => window.clearTimeout(hideT.current), []);

  const mw = w * scale;
  const mh = h * scale;
  if (mw <= 0 || mh <= 0) return null;
  const shown = pinned || peek;

  // The view rectangle, kept inside the minimap.
  const x1 = clamp((box.l / zoom) * scale, 0, mw);
  const x2 = clamp(((box.l + box.w) / zoom) * scale, 0, mw);
  const y1 = clamp((box.t / zoom) * scale, 0, mh);
  const y2 = clamp(((box.t + box.h) / zoom) * scale, 0, mh);
  const radius = `${cornerR(x1, y1)}px ${cornerR(mw - x2, y1)}px ${cornerR(mw - x2, mh - y2)}px ${cornerR(x1, mh - y2)}px`;

  const jump = (e: { clientX: number; clientY: number; currentTarget: Element }) => {
    const vp = scrollRef.current;
    if (!vp) return;
    const r = e.currentTarget.getBoundingClientRect();
    const bx = (e.clientX - r.left) / scale;
    const by = (e.clientY - r.top) / scale;
    const cs = getComputedStyle(vp);
    const left = (parseFloat(cs.paddingLeft) || 0) + bx * zoom - vp.clientWidth / 2;
    const top = (parseFloat(cs.paddingTop) || 0) + by * zoom - vp.clientHeight / 2;
    if (typeof vp.scrollTo === 'function') vp.scrollTo({ left, top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };

  return (
    <div
      className="px-cv-isl px-cv-mmisl"
      data-testid="rf-mmisl"
      data-shown={shown}
      aria-hidden={!shown}
      onPointerEnter={() => {
        hover.current = true;
        window.clearTimeout(hideT.current);
      }}
      onPointerLeave={() => {
        hover.current = false;
        if (peek) hideSoon(LINGER_MS / 2);
      }}
    >
      <div className="px-cv-mm" data-testid="rf-mm" onClick={jump} title="Click to move there">
        <svg width={mw} height={mh} aria-hidden="true">
          {children}
        </svg>
        <div className="px-cv-mm-vp" style={{ left: x1, top: y1, width: x2 - x1, height: y2 - y1, borderRadius: radius }} />
      </div>
    </div>
  );
}
