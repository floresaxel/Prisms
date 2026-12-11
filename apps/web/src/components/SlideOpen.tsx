/**
 * Something on the task card that slides open and slides shut — a folded
 * section's contents, the time log. What it holds is mounted only while it is
 * open, or on its way shut.
 *
 * Its HEIGHT is what moves, so whatever shares the card moves with it: the page
 * the details are written on gives up exactly the room this takes, frame by
 * frame, and has it back as this closes (`.px-td-slide` in theme.css). Turned
 * round halfway, it carries on from where it had got to.
 *
 * It slides only when `open` changes, never on a re-render, and one that is open
 * from the start (`fresh={false}`) is simply there. With reduced motion, or
 * where nothing can animate (jsdom), it opens and closes at once.
 *
 * (`Unfold` is the app's other way to grow something open: it keeps what it holds
 * mounted while shut, and eases its own box only.)
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const SLIDE_MS = 260;
const SLIDE_EASE = 'cubic-bezier(0.2, 0, 0, 1)';

const calm = (): boolean =>
  typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function SlideOpen({ open, fresh = true, id, className = '', children }: { open: boolean; fresh?: boolean; id?: string; className?: string; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const root = useRef<HTMLDivElement>(null);
  /** Open from the start: there is nothing to slide until it has been closed once. */
  const settled = useRef(open && !fresh);
  /** The height a slide had reached when it was turned round. */
  const reached = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el || (open && settled.current)) return undefined;
    if (!open) settled.current = false;
    const still = calm() || typeof el.animate !== 'function';
    const arrived = () => {
      if (!open) setMounted(false);
      else if (typeof el.scrollIntoView === 'function') {
        // only now is it its full height: bring what does not fit into view
        (el.closest('.px-td-fold') ?? el).scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
      }
    };
    const full = el.offsetHeight;
    const from = reached.current ?? (open ? 0 : full);
    reached.current = null;
    if (still) {
      arrived();
      return undefined;
    }
    el.dataset['sliding'] = '';
    const slide = el.animate(
      { height: [`${from}px`, `${open ? full : 0}px`], opacity: [full > 0 ? from / full : 0, open ? 1 : 0] },
      { duration: SLIDE_MS, easing: SLIDE_EASE, fill: open ? 'none' : 'forwards' }, // shut, it stays at 0 until it unmounts
    );
    let over = false;
    slide.onfinish = () => {
      over = true;
      if (open) delete el.dataset['sliding'];
      arrived();
    };
    return () => {
      if (over) return;
      reached.current = el.offsetHeight;
      slide.cancel();
      delete el.dataset['sliding'];
    };
  }, [open, mounted]);

  if (!mounted) return null;
  return (
    <div ref={root} id={id} className={`px-td-slide ${className}`.trim()} inert={!open}>
      {children}
    </div>
  );
}
