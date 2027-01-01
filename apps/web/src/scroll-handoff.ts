/**
 * Boundary scroll handoff for scrollable page lists (ScrollRows, Agenda's
 * CalScroll). Once a list reaches its top (`scrollTop === 0`, scrolling up) or
 * bottom (`scrollTop + clientHeight >= scrollHeight`, scrolling down), further
 * wheel or touch scrolling hands off to scroll the enclosing page container
 * (`.px-content`, or the window) instead of getting trapped by browser scroll
 * latching or subpixel rounding.
 *
 * Dropdown popovers (ProjectPicker) intentionally do NOT attach this — they
 * keep `overscroll-behavior: contain` and trap scroll at their ends.
 */

const EDGE_EPS = 1;

/** Convert a WheelEvent's vertical delta into CSS pixels. */
export function wheelDeltaPx(e: WheelEvent, el: HTMLElement): number {
  if (e.deltaMode === 1) return e.deltaY * 16;
  if (e.deltaMode === 2) return e.deltaY * (el.clientHeight || window.innerHeight || 0);
  return e.deltaY;
}

function isVerticallyScrollable(el: HTMLElement): boolean {
  const oy = getComputedStyle(el).overflowY;
  if (oy === 'hidden' || oy === 'clip') return false;
  return (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + EDGE_EPS;
}

/**
 * Scroll the nearest scrollable ancestor of `el` (typically `.px-content`, or
 * the document root / window) by `dy` pixels. Returns true if an ancestor moved.
 */
export function scrollPageFrom(el: HTMLElement, dy: number): boolean {
  if (dy === 0) return false;
  let p = el.parentElement;
  while (p) {
    if (isVerticallyScrollable(p)) {
      const max = p.scrollHeight - p.clientHeight;
      const next = Math.max(0, Math.min(max, p.scrollTop + dy));
      if (Math.abs(next - p.scrollTop) > 0.01) {
        p.scrollTop = next;
        return true;
      }
    }
    p = p.parentElement;
  }
  const root = (document.scrollingElement ?? document.documentElement) as HTMLElement | null;
  if (root && root !== el && root.scrollHeight > root.clientHeight + EDGE_EPS) {
    const max = root.scrollHeight - root.clientHeight;
    const next = Math.max(0, Math.min(max, root.scrollTop + dy));
    if (Math.abs(next - root.scrollTop) > 0.01) {
      root.scrollTop = next;
      return true;
    }
  }
  if (typeof window.scrollBy === 'function') {
    window.scrollBy(0, dy);
    return true;
  }
  return false;
}

/** About how long the browser takes to scroll a list smoothly. */
const SENT_MS = 250;
/** Where the browser was last sent to scroll a list. */
let sent: { list: HTMLElement | null; top: number; at: number; clear?: () => void } = { list: null, top: 0, at: 0 };

function clearSent(list?: HTMLElement): void {
  if (list && sent.list !== list) return;
  sent.clear?.();
  sent = { list: null, top: 0, at: 0 };
}

/** Have the browser scroll `list` to `top`, smoothly unless `jump`. */
export function sendList(list: HTMLElement, top: number, jump = false): void {
  clearSent();
  const to = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, top));
  const onUserInput = (e: Event) => {
    if (e.isTrusted) clearSent(list);
  };
  const timer = window.setTimeout(() => clearSent(list), SENT_MS);
  list.addEventListener('wheel', onUserInput, { passive: true });
  list.addEventListener('touchstart', onUserInput, { passive: true });
  sent = {
    list,
    top: to,
    at: performance.now(),
    clear: () => {
      window.clearTimeout(timer);
      list.removeEventListener('wheel', onUserInput);
      list.removeEventListener('touchstart', onUserInput);
    },
  };
  list.scrollTo?.({ top: to, behavior: jump ? 'auto' : 'smooth' });
}

/** Where `list` is going, while the browser is still taking it there (`sendList`), else where it is. */
export const headingOf = (list: HTMLElement): number => (sent.list === list && performance.now() - sent.at < SENT_MS ? sent.top : list.scrollTop);

/**
 * Attach wheel and touch boundary handoff to a CSS-scrolled list `el`.
 * When `isSelfManaged()` returns true (WebGL glass mode, where `glass-edges.ts`
 * owns wheel and touch input), this listener steps aside.
 */
export function attachScrollHandoff(el: HTMLElement, isSelfManaged?: () => boolean): () => void {
  const onWheel = (e: WheelEvent) => {
    if (isSelfManaged?.() || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const d = wheelDeltaPx(e, el);
    if (d === 0) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    if (max <= EDGE_EPS) return; // nothing to scroll here: let browser scroll the page
    const atTop = el.scrollTop <= EDGE_EPS;
    const atBot = el.scrollTop + el.clientHeight >= el.scrollHeight - EDGE_EPS;
    if ((d < 0 && atTop) || (d > 0 && atBot)) {
      if (d < 0 && el.scrollTop > 0) el.scrollTop = 0;
      else if (d > 0 && el.scrollTop < max) el.scrollTop = max;
      e.preventDefault();
      scrollPageFrom(el, d);
      return;
    }
    // Single wheel tick crossing the top or bottom boundary: finish the list's
    // remaining pixels and carry the excess straight into the page.
    if ((d < 0 && el.scrollTop + d < 0) || (d > 0 && el.scrollTop + d > max)) {
      const next = Math.max(0, Math.min(max, el.scrollTop + d));
      const leftover = el.scrollTop + d - next;
      el.scrollTop = next;
      e.preventDefault();
      scrollPageFrom(el, leftover);
    }
  };

  let lastY: number | null = null;
  const onTouchStart = (e: TouchEvent) => {
    lastY = e.touches.length === 1 ? e.touches[0]!.clientY : null;
  };
  const onTouchMove = (e: TouchEvent) => {
    if (isSelfManaged?.() || e.touches.length !== 1 || lastY === null) return;
    const y = e.touches[0]!.clientY;
    const dy = lastY - y;
    lastY = y;
    if (dy === 0) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    if (max <= EDGE_EPS) return;
    const atTop = el.scrollTop <= EDGE_EPS;
    const atBot = el.scrollTop + el.clientHeight >= el.scrollHeight - EDGE_EPS;
    if ((dy < 0 && atTop) || (dy > 0 && atBot)) {
      if (e.cancelable) e.preventDefault();
      scrollPageFrom(el, dy);
    }
  };
  const onTouchEnd = () => {
    lastY = null;
  };

  el.addEventListener('wheel', onWheel, { passive: false });
  el.addEventListener('touchstart', onTouchStart, { passive: true });
  el.addEventListener('touchmove', onTouchMove, { passive: false });
  el.addEventListener('touchend', onTouchEnd, { passive: true });
  el.addEventListener('touchcancel', onTouchEnd, { passive: true });
  return () => {
    el.removeEventListener('wheel', onWheel);
    el.removeEventListener('touchstart', onTouchStart);
    el.removeEventListener('touchmove', onTouchMove);
    el.removeEventListener('touchend', onTouchEnd);
    el.removeEventListener('touchcancel', onTouchEnd);
  };
}
