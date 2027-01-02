/**
 * A small card that hangs under the control that opened it (a picker, a "more"
 * menu, a calendar under a date). Portalled to <body> so no scroller clips it,
 * placed under its anchor or over it when the window has no room below (side:
 * beside it, where that fits), and it follows the anchor as the page scrolls or the
 * window resizes.
 *
 * It closes on Escape (the dialog under it stays open), on a press anywhere
 * outside it and its anchor, and when the anchor leaves the window. The first
 * field in it (or `[data-first]`) takes the focus as it opens, unless `noFocus`.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

export function AnchorPop({
  anchor,
  onClose,
  width = 284,
  className,
  label,
  testId,
  noFocus,
  side,
  hex,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  /** The project's colour, as `--pj-c` (the card is portalled out of the dialog that sets it). */
  hex?: string;
  onClose: (refocus: boolean) => void;
  width?: number;
  className?: string;
  label: string;
  testId?: string;
  noFocus?: boolean;
  /** Beside the anchor, at its right or its left: what it is about stays in view. */
  side?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  /** It has hung from its anchor: until then the anchor may simply not be drawn yet. */
  const placed = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  /** Put the card by its anchor; false once the anchor is out of the window. */
  const place = (): boolean => {
    const a = anchor.current;
    if (!a) return false;
    const r = a.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return false;
    placed.current = true;
    const w = Math.min(width, window.innerWidth - 16);
    const h = box.current?.offsetHeight ?? 0;
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 10) top = r.top - h - 6 > 10 ? r.top - h - 6 : Math.max(10, window.innerHeight - h - 10);
    let x = r.width > w ? r.left : r.left - 8;
    if (side) {
      const right = r.right + 10 + w <= window.innerWidth - 8;
      if (right || r.left - w - 10 >= 8) {
        x = right ? r.right + 10 : r.left - w - 10;
        top = Math.max(8, Math.min(r.top - 8, window.innerHeight - h - 8));
      }
    }
    const left = Math.round(Math.min(Math.max(8, x), window.innerWidth - w - 8));
    setPos((p) => (p && p.left === left && p.top === Math.round(top) ? p : { left, top: Math.round(top) }));
    return true;
  };
  const placeRef = useRef(place);
  placeRef.current = place;

  // twice: once to measure, once to flip above the anchor if the card is too tall for below
  useLayoutEffect(() => {
    placeRef.current();
  });

  useEffect(() => {
    if (noFocus || !box.current) return;
    const first =
      box.current.querySelector<HTMLElement>('[data-first]') ??
      box.current.querySelector<HTMLElement>('input, textarea, [role="option"], button');
    first?.focus({ preventScroll: true });
    if (first instanceof HTMLInputElement && first.dataset.first === 'select') first.select();
  }, []); // only as it opens

  useEffect(() => {
    /** The cards opened from inside this one (they come after it in <body>): what happens there is not outside. */
    const inner = (): Element[] =>
      [...document.querySelectorAll('.px-apop')].filter((p) => box.current !== null && (box.current.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (inner().some((p) => p.contains(t))) return;
      if (box.current?.contains(t) || anchor.current?.contains(t)) return;
      closeRef.current(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || inner().length > 0) return;
      e.stopPropagation();
      closeRef.current(true);
    };
    const follow = (e: Event) => {
      if (e.type === 'scroll' && box.current?.contains(e.target as Node)) return;
      if (!placeRef.current() && placed.current) closeRef.current(false);
    };
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc, true);
    window.addEventListener('resize', follow);
    window.addEventListener('scroll', follow, true);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc, true);
      window.removeEventListener('resize', follow);
      window.removeEventListener('scroll', follow, true);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label={label}
      data-testid={testId}
      className={`px-apop${className ? ` ${className}` : ''}`}
      style={{
        width,
        left: pos?.left ?? -9999,
        top: pos?.top ?? 0,
        // not visibility: hidden — the first field has to take the focus before it is placed
        opacity: pos ? undefined : 0,
        ...(hex ? { ['--pj-c' as string]: hex } : null),
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
