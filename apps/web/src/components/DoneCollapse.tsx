import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react';

import { MYDAY_RESIZE_EASE, MYDAY_RESIZE_MS } from '../myday-fit';

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const OPEN_STYLE: CSSProperties = {};
const CLOSED_STYLE: CSSProperties = {
  height: '0px',
  opacity: 0,
  visibility: 'hidden',
  overflow: 'hidden',
};

/**
 * Animated expand/collapse shell for My Day's "Done today" section.
 * Keeps its child list mounted and laid out inside an overflow-clipped zero-height
 * box while collapsed so ScrollRows / myday-fit can measure natural row heights
 * before opening, and sets `visibility: hidden` when shut so collapsed rows are
 * hidden from users, hit-testing, and accessibility queries.
 */
export function DoneCollapse({
  open,
  ready = true,
  testId,
  wrapRef: extWrapRef,
  children,
}: {
  open: boolean;
  /** False while My Day is waiting for its synchronous viewport-fit pass before animating open. */
  ready?: boolean;
  testId?: string;
  wrapRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const animRef = useRef<Animation | null>(null);
  const settledOpen = useRef(open);
  // Stable identity across renders so React never clobbers imperative animation styles on re-render.
  const initialStyle = useRef<CSSProperties>(open ? OPEN_STYLE : CLOSED_STYLE);

  const setClosedStyles = (el: HTMLElement) => {
    el.style.height = '0px';
    el.style.opacity = '0';
    el.style.visibility = 'hidden';
    el.style.overflow = 'hidden';
  };

  const setOpenStyles = (el: HTMLElement) => {
    el.style.height = '';
    el.style.opacity = '';
    el.style.visibility = '';
    el.style.overflow = '';
  };

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    if (open && !ready) return;
    if (open === settledOpen.current) return;
    settledOpen.current = open;

    const active = animRef.current;
    const isRunning = active !== null && active.playState !== 'finished' && active.playState !== 'idle';
    const currentH = isRunning ? el.getBoundingClientRect().height : el.offsetHeight;
    const currentOp = isRunning ? Number(getComputedStyle(el).opacity) || (open ? 0 : 1) : open ? 0 : 1;
    animRef.current = null;
    active?.cancel();

    if (reducedMotion() || typeof el.animate !== 'function') {
      if (open) setOpenStyles(el);
      else setClosedStyles(el);
      return;
    }

    if (open) {
      el.style.height = 'auto';
      el.style.visibility = 'visible';
      el.style.opacity = '1';
      el.style.overflow = 'hidden';
      const to = el.offsetHeight;
      if (!(to >= 1) || Math.abs(to - currentH) < 1) {
        setOpenStyles(el);
        return;
      }
      const anim = el.animate(
        [
          { height: `${currentH}px`, opacity: currentOp },
          { height: `${to}px`, opacity: 1 },
        ],
        { duration: MYDAY_RESIZE_MS, easing: MYDAY_RESIZE_EASE },
      );
      animRef.current = anim;
      const done = () => {
        if (animRef.current !== anim) return;
        animRef.current = null;
        setOpenStyles(el);
      };
      anim.onfinish = done;
      anim.oncancel = done;
    } else {
      if (!(currentH >= 1)) {
        setClosedStyles(el);
        return;
      }
      el.style.visibility = 'visible';
      el.style.overflow = 'hidden';
      const anim = el.animate(
        [
          { height: `${currentH}px`, opacity: currentOp },
          { height: '0px', opacity: 0 },
        ],
        { duration: MYDAY_RESIZE_MS, easing: MYDAY_RESIZE_EASE, fill: 'forwards' },
      );
      animRef.current = anim;
      anim.onfinish = () => {
        if (animRef.current !== anim) return;
        animRef.current = null;
        anim.cancel();
        setClosedStyles(el);
      };
      anim.oncancel = () => {
        if (animRef.current !== anim) return;
        animRef.current = null;
        setClosedStyles(el);
      };
    }
  }, [open, ready]);

  useEffect(() => () => animRef.current?.cancel(), []);

  return (
    <div
      ref={(el) => {
        wrap.current = el;
        if (extWrapRef) extWrapRef.current = el;
      }}
      className="px-day-collapse"
      data-testid={testId}
      data-open={open}
      style={initialStyle.current}
    >
      {children}
    </div>
  );
}
