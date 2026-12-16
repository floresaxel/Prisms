/** Free flow drops (roadmap-flow): how much of a card a dropped group covers, and how it moves clear of the rest. */
import { describe, expect, it } from 'vitest';

import { ABSORB_SHARE, clearOf, coverShare, F, O, slotNear } from '../src/roadmap-flow';

const box = { x: 100, y: 100, w: 300, h: 200 };

describe('coverShare', () => {
  it('is the share of the card under the box', () => {
    expect(coverShare(box, { x: 150, y: 150 })).toBe(1);
    expect(coverShare(box, { x: 400, y: 150 })).toBe(0);
    // half the card's width past the right edge
    expect(coverShare(box, { x: 400 - F.W / 2, y: 150 })).toBeCloseTo(0.5);
  });

  it('takes in a card mostly under it, not one it clips', () => {
    expect(coverShare(box, { x: 120, y: 120 }) >= ABSORB_SHARE).toBe(true);
    expect(coverShare(box, { x: 380, y: 280 }) >= ABSORB_SHARE).toBe(false);
  });
});

describe('clearOf', () => {
  it('stays put with nothing in the way', () => {
    expect(clearOf(box, [{ x: 600, y: 600 }])).toEqual({ x: 0, y: 0 });
  });

  it('slides the shortest way out of a clipped card, on the grid, with a gap', () => {
    // the card pokes 20px into the right edge: the group backs off left
    const card = { x: 380, y: 150 };
    const push = clearOf(box, [card]);
    expect(push.y).toBe(0);
    expect(push.x).toBeLessThan(0);
    expect(Math.abs(push.x) % 8).toBe(0);
    expect(box.x + push.x + box.w + 12).toBeLessThanOrEqual(card.x);
  });

  it('never pushes off the top or left of the board', () => {
    const corner = { x: 0, y: 0, w: 300, h: 200 };
    const push = clearOf(corner, [{ x: 10, y: 150 }]);
    expect(corner.x + push.x).toBeGreaterThanOrEqual(0);
    expect(corner.y + push.y).toBeGreaterThanOrEqual(0);
  });

  it('works through several cards in turn', () => {
    const push = clearOf(box, [{ x: 380, y: 150 }, { x: 150, y: 290 }]);
    const b = { x: box.x + push.x, y: box.y + push.y };
    for (const c of [{ x: 380, y: 150 }, { x: 150, y: 290 }]) expect(coverShare({ ...box, ...b }, c)).toBe(0);
  });
});

describe('slotNear', () => {
  const card = { x: 200, y: 200 };
  it('keeps a card where it lies, on the grid, when nothing is there', () => {
    expect(slotNear({ x: 603, y: 405 }, [card], [card])).toEqual({ x: 600, y: 408 });
  });
  it('moves a card off one of the group’s to the nearest clear spot beside it', () => {
    const s = slotNear({ x: 230, y: 210 }, [card], [card]);
    expect(Math.abs(s.x - card.x) >= F.W + 8 || Math.abs(s.y - card.y) >= F.H + 8).toBe(true);
    // a row below (nearest to where it was dropped), not a far column
    expect(s).toEqual({ x: 200, y: 200 + F.ROW });
  });
});
describe('outcome pentagons in the way', () => {
  it('a milestone glides off a pentagon it lands on, by its full size', () => {
    const pent = { x: 380, y: 120, w: O.W, h: O.H };
    const push = clearOf(box, [pent]);
    const b = { x: box.x + push.x, y: box.y + push.y };
    const apart = b.x + box.w + 12 <= pent.x || pent.x + pent.w + 12 <= b.x || b.y + box.h + 12 <= pent.y || pent.y + pent.h + 12 <= b.y;
    expect(apart).toBe(true);
  });
  it('a card taken in never settles on a pentagon', () => {
    const card = { x: 200, y: 200 };
    const pent = { x: 200, y: 200 + F.ROW, w: O.W, h: O.H };
    const s = slotNear({ x: 230, y: 210 }, [card, pent], [card]);
    expect(s.y === 200 + F.ROW && s.x === 200).toBe(false);
  });
});

describe('clearOf never trades one overlap for another', () => {
  it('wedged between a pentagon and cards, it finds the nearest spot clear of all of them', () => {
    const box = { x: 240, y: 600, w: 440, h: 280 };
    const spots = [
      { x: 480, y: 470, w: O.W, h: O.H }, // a pentagon over its top edge
      { x: 250, y: 720 }, // a card inside its left side
      { x: 40, y: 720 }, // and another beside that one
      { x: 700, y: 640 }, // and one just past its right edge
    ];
    const push = clearOf(box, spots);
    const b = { x: box.x + push.x, y: box.y + push.y };
    for (const s of spots) {
      const w = s.w ?? F.W, h = s.h ?? F.H;
      const apart = b.x + box.w + 12 <= s.x || s.x + w + 12 <= b.x || b.y + box.h + 12 <= s.y || s.y + h + 12 <= b.y;
      expect(apart).toBe(true);
    }
    expect(push.x % 8 === 0 && push.y % 8 === 0).toBe(true);
  });
});