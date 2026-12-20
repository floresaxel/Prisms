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
