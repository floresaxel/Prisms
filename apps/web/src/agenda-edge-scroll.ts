/**
 * Scrolling the Agenda's hours while an item is carried: brought near the top
 * or bottom of the hour grid, the floating card scrolls the grid that way, so
 * a drop can reach hours that were out of view. The closer to the edge, the
 * faster, up to MAX_SPEED. Over the day headers (above the grid) nothing
 * scrolls: that is where an all-day drop lands.
 */

/** How far in from an edge of the grid the scrolling starts (px): about the glass strip at its ends. */
export const EDGE_ZONE = 56;
/** The fastest it scrolls (px per second), with the card right at the edge or past it. */
export const MAX_SPEED = 900;
/** The slowest, just inside the zone. */
const MIN_SPEED = 60;

export interface Span {
  top: number;
  bottom: number;
}

/**
 * How far to scroll the grid (`view`, its visible box in client px) this frame
 * of `dt` ms, for a pointer at `y` carrying a card that spans `card`: negative
 * is up, positive down, 0 none. Up goes by the pointer (the card's top sits on
 * it); down by the card's bottom, so the card itself never slides out of view
 * under the edge. Only while the pointer is over the grid.
 */
export function edgeScrollDelta(view: Span, y: number, card: Span, dt: number): number {
  if (!(view.bottom - view.top > 2 * EDGE_ZONE) || y < view.top || y > view.bottom) return 0;
  const zone = EDGE_ZONE;
  const speed = (depth: number) => {
    const f = Math.min(1, Math.max(0, depth / zone));
    return MIN_SPEED + (MAX_SPEED - MIN_SPEED) * f * f;
  };
  const up = view.top + zone - Math.min(y, card.top);
  const down = Math.max(y, card.bottom) - (view.bottom - zone);
  if (up > 0 && up >= down) return (-speed(up) * dt) / 1000;
  if (down > 0) return (speed(down) * dt) / 1000;
  return 0;
}

export interface EdgeScroller {
  /** The pointer is at (x, y): scroll the grid under it while that is near an edge. */
  move: (x: number, y: number) => void;
  stop: () => void;
}

/**
 * The frame loop behind the scrolling: once `move` puts the pointer near an
 * edge of one of `lists` (the hour grids), it scrolls that grid a step a frame
 * for as long as the pointer stays there, then calls `scrolled` with the
 * pointer (to replay it, so what is held follows the hours moving under it).
 * `card` is the span the held thing covers for a pointer at `y`.
 */
export function edgeScroller(
  lists: () => Iterable<HTMLElement>,
  card: (y: number) => Span,
  scrolled: (x: number, y: number) => void,
): EdgeScroller {
  let pointer: { x: number; y: number } | null = null;
  let raf = 0;
  let last = 0;
  let carry = 0; // the part of a pixel not scrolled yet: slow speeds still move
  const rest = () => {
    last = 0;
    carry = 0;
  };
  const tick = (now: number) => {
    raf = 0;
    const p = pointer;
    if (!p) return;
    const dt = last ? Math.min(now - last, 50) : 16;
    last = now;
    const list = [...lists()].find((el) => {
      const r = el.getBoundingClientRect();
      return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
    });
    const r = list?.getBoundingClientRect();
    const d = list && r ? edgeScrollDelta({ top: r.top, bottom: r.bottom }, p.y, card(p.y), dt) : 0;
    if (!list || d === 0) return rest();
    carry += d;
    const step = Math.trunc(carry);
    if (step !== 0) {
      carry -= step;
      const before = list.scrollTop;
      list.scrollTop = before + step;
      if (list.scrollTop === before) return rest(); // at the end of the day: nothing more to show
      scrolled(p.x, p.y);
    }
    if (!raf) raf = requestAnimationFrame(tick);
  };
  return {
    move: (x, y) => {
      pointer = { x, y };
      if (!raf) raf = requestAnimationFrame(tick);
    },
    stop: () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      pointer = null;
      rest();
    },
  };
}
