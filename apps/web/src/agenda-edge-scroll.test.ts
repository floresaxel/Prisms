import { describe, expect, it } from 'vitest';

import { EDGE_ZONE, edgeScrollDelta, MAX_SPEED } from './agenda-edge-scroll';

const view = { top: 100, bottom: 700 };
/** A card under the pointer at y, 40px tall, as the floating card sits just below it. */
const card = (y: number) => ({ top: y + 6, bottom: y + 46 });

describe('edgeScrollDelta', () => {
  it('leaves the hours alone in the middle of the grid', () => {
    expect(edgeScrollDelta(view, 400, card(400), 16)).toBe(0);
  });

  it('scrolls up near the top, faster the closer to the edge', () => {
    const near = edgeScrollDelta(view, view.top + EDGE_ZONE - 10, card(view.top + EDGE_ZONE - 10), 16);
    const edge = edgeScrollDelta(view, view.top + 1, card(view.top + 1), 16);
    expect(near).toBeLessThan(0);
    expect(edge).toBeLessThan(near);
    expect(edge).toBeGreaterThanOrEqual((-MAX_SPEED * 16) / 1000);
  });

  it('scrolls down once the card’s bottom nears the bottom, before the pointer does', () => {
    const y = view.bottom - EDGE_ZONE - 20; // the pointer is clear of the zone, the card below it is not
    expect(edgeScrollDelta(view, y, card(y), 16)).toBeGreaterThan(0);
  });

  it('does nothing with the pointer off the grid (over a day’s header, where an all-day drop lands)', () => {
    expect(edgeScrollDelta(view, view.top - 5, card(view.top - 5), 16)).toBe(0);
    expect(edgeScrollDelta(view, view.bottom + 5, card(view.bottom + 5), 16)).toBe(0);
  });

  it('scales with the frame time and caps at MAX_SPEED', () => {
    const one = edgeScrollDelta(view, view.bottom - 1, card(view.bottom - 1), 16);
    const two = edgeScrollDelta(view, view.bottom - 1, card(view.bottom - 1), 32);
    expect(two).toBeCloseTo(one * 2);
    expect(one).toBeCloseTo((MAX_SPEED * 16) / 1000);
  });

  it('does nothing on a grid too short to have a middle', () => {
    expect(edgeScrollDelta({ top: 0, bottom: 2 * EDGE_ZONE }, 5, card(5), 16)).toBe(0);
  });
});
