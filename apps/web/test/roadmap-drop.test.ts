/** Free flow drops (roadmap-flow): how much of a card a dropped group covers, and how it moves clear of the rest. */
import { describe, expect, it } from 'vitest';

import { ABSORB_SHARE, blankMilestone, boardObstacles, clearNear, clearOf, closeRoom, coverShare, DOOR_GAP, doorPush, F, growBy, msGlass, O, slotNear } from '../src/roadmap-flow';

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
describe('clearNear (nothing lands on anything once dropped)', () => {
  const meet = (a: { x: number; y: number }, aw: number, ah: number, b: { x: number; y: number; w?: number; h?: number }) =>
    a.x < b.x + (b.w ?? F.W) && a.x + aw > b.x && a.y < b.y + (b.h ?? F.H) && a.y + ah > b.y;

  it('keeps a clear spot, on the grid', () => {
    expect(clearNear({ x: 101, y: 205 }, [{ x: 600, y: 600 }])).toEqual({ x: 104, y: 208 });
  });

  it('moves a card let go on another to the nearest clear spot', () => {
    const other = { x: 200, y: 200 };
    const at = clearNear({ x: 210, y: 210 }, [other]);
    expect(meet(at, F.W, F.H, other)).toBe(false);
    expect(Math.hypot(at.x - 210, at.y - 210)).toBeLessThan(F.H * 2 + 40);
  });

  it('clears a crowd and an outcome pentagon, by the size of what is dropped', () => {
    const taken = [{ x: 200, y: 200 }, { x: 200, y: 200 + F.H + 8 }, { x: 200, y: 200 - F.H - 8 }, { x: 420, y: 200, w: O.W, h: O.H }];
    const card = clearNear({ x: 200, y: 200 }, taken);
    expect(taken.some((t) => meet(card, F.W, F.H, t))).toBe(false);
    const pent = clearNear({ x: 420, y: 200 }, taken.slice(0, 3), { w: O.W, h: O.H });
    expect(taken.slice(0, 3).some((t) => meet(pent, O.W, O.H, t))).toBe(false);
  });
});

describe('boardObstacles', () => {
  it('is every card, diamond and pentagon but the ones left out, each with its size', () => {
    const free = { proj: new Map([['p1', { x: 1, y: 1 }], ['p2', { x: 2, y: 2 }]]), dec: new Map([['d1', { x: 3, y: 3 }]]), out: new Map([['o1', { x: 4, y: 4 }]]) };
    expect(boardObstacles(free, ['p2'])).toEqual([{ x: 1, y: 1 }, { x: 3, y: 3 }, { x: 4, y: 4, w: O.W, h: O.H }]);
  });
});

describe('milestone glass: decisions inside it, edges stretched', () => {
  it('reaches round diamonds as round cards, and past them by its stretch', () => {
    const plain = msGlass([{ x: 100, y: 100 }, { x: 400, y: 300 }])!;
    expect(msGlass([{ x: 100, y: 100 }, { x: 400, y: 300 }], { l: 16, t: 0, r: 40, b: 8 })).toEqual({ x: plain.x - 16, y: plain.y, w: plain.w + 56, h: plain.h + 8 });
  });

  it('stretches by the edge pulled, on the grid, never in past its members', () => {
    expect(growBy(null, 'r', 43, 99)).toEqual({ l: 0, t: 0, r: 40, b: 0 });
    expect(growBy({ l: 0, t: 0, r: 40, b: 0 }, 'tl', -30, -18)).toEqual({ l: 32, t: 16, r: 40, b: 0 });
    // pulled back in past where its members end: it stops at them
    expect(growBy({ l: 32, t: 0, r: 0, b: 0 }, 'l', 200, 0).l).toBe(0);
  });
});

describe('doorPush', () => {
  it('leaves the door where it is while the outline is well short of it', () => {
    expect(doorPush(1000, 600)).toBe(0);
    expect(doorPush(1000, 1000 - DOOR_GAP)).toBe(0);
  });

  it('keeps the same gap however far right the outline goes', () => {
    for (const right of [980, 1100, 1500, 9000]) expect(1000 + doorPush(1000, right) - right).toBe(DOOR_GAP);
  });
});

describe('closeRoom', () => {
  it('keeps the room anywhere in the right half, and at the middle', () => {
    for (const at of [1.2, 1, 0.75, 0.5]) expect(closeRoom(3000, 1200, at, 16)).toBe(3000);
  });

  it('gives it back in the left half, faster further left, in steps of a few px', () => {
    const near = 3000 - closeRoom(3000, 1200, 0.45, 16);
    const far = 3000 - closeRoom(3000, 1200, 0.1, 16);
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(near);
    expect(far).toBeLessThan(20);
  });

  it('eases to what is needed and stops there', () => {
    let kept = 1600;
    let last = Infinity;
    for (let i = 0; i < 400 && kept > 1200; i++) {
      const next = closeRoom(kept, 1200, 0.1, 16);
      expect(next).toBeLessThan(kept);
      expect(kept - next).toBeLessThanOrEqual(last + 0.5) // the last half px goes in one;
      last = kept - next;
      kept = next;
    }
    expect(kept).toBe(1200);
  });

  it('grows at once when more is needed', () => {
    expect(closeRoom(1200, 1500, 0.1, 16)).toBe(1500);
  });
});

describe('blankMilestone', () => {
  it('is not blank once it holds a decision, even unnamed and with no project', () => {
    const m = { name: '', projectIds: [], afterIds: [] };
    expect(blankMilestone(m)).toBe(true);
    expect(blankMilestone({ ...m, decisionIds: [] })).toBe(true);
    expect(blankMilestone({ ...m, decisionIds: ['d'] })).toBe(false);
  });
});
