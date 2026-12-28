import { describe, expect, it } from 'vitest';

import { Coast, monthStrip, monthView, pagesPast, restOf, wheelNotches, wheelTravel } from './agenda-pan';

const wheel = (o: Partial<WheelEvent> & { wheelDeltaX?: number; wheelDeltaY?: number }) => ({ deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, ...o });
const weeks = (first: number, n: number) => Array.from({ length: n }, (_, i) => [`w${String(first + i).padStart(2, '0')}`]);

describe('reading the wheel', () => {
  it('tells a mouse notch from a trackpad', () => {
    expect(wheelNotches(wheel({ deltaY: 100, wheelDeltaY: -120 }))).toBe(1);
    expect(wheelNotches(wheel({ deltaX: -200, wheelDeltaX: 240 }))).toBe(-2);
    expect(wheelNotches(wheel({ deltaY: 3, deltaMode: 1 }))).toBe(1);
    expect(wheelNotches(wheel({ deltaX: 7, wheelDeltaX: -8 }))).toBe(0);
  });
  it('reads Shift + wheel as sideways', () => {
    expect(wheelTravel(wheel({ deltaY: 100, shiftKey: true }))).toEqual({ x: 100, y: 0 });
    expect(wheelTravel(wheel({ deltaY: 3, deltaMode: 1 }))).toEqual({ x: 0, y: 48 });
  });
});

describe('coming to rest', () => {
  it('goes on to the next page only when it was on its way there', () => {
    expect(restOf(0.2, 1)).toBe(1);
    expect(restOf(0.2, -1)).toBe(0);
    expect(restOf(0.03, 1)).toBe(0);
    expect(restOf(-0.4, 1)).toBeCloseTo(0);
    expect(restOf(-0.4, -1)).toBe(-1);
  });
  it('turns the page past half way', () => {
    expect(pagesPast(0.4)).toBe(0);
    expect(pagesPast(0.6)).toBe(1);
    expect(pagesPast(-2.7)).toBe(-3);
  });
  it('lets go of a flick once it only coasts, not of a slow drag', () => {
    const flick = new Coast();
    expect([10, 40, 60, 45, 34, 26, 19].map((d) => flick.step(d)).at(-1)).toBe(true);
    expect(flick.pushed(18)).toBe(false);
    expect(flick.pushed(50)).toBe(true);
    const slow = new Coast();
    expect([6, 5, 5, 4, 3, 2, 1].some((d) => slow.step(d))).toBe(false);
  });
});

describe('the month strip', () => {
  it('holds a week two months share once', () => {
    const s = monthStrip(weeks(1, 5), weeks(5, 6), weeks(11, 5));
    expect(s.weeks.map((w) => w[0])).toEqual(weeks(1, 15).map((w) => w[0]));
    expect(s.spans).toEqual([{ from: 0, count: 5 }, { from: 4, count: 6 }, { from: 10, count: 5 }]);
  });
  it('is the same view half way from either side', () => {
    const [a, b, c] = [weeks(1, 5), weeks(5, 6), weeks(10, 5)];
    const fromB = monthView(monthStrip(a, b, c).spans, 0.5);
    const s = monthStrip(b, c, weeks(14, 5)).spans;
    const fromC = monthView(s, -0.5);
    expect(fromB.count).toBe(fromC.count);
    expect(fromB.from - 4).toBeCloseTo(fromC.from);
  });
});