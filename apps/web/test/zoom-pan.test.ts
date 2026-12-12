import { describe, expect, it } from 'vitest';

import { anchorScroll, clampZoom, EDGE_PAN, edgePan, fitZoom, stepZoom, wheelZoom, ZOOM_MAX, ZOOM_MIN } from '../src/components/zoomPan';

describe('roadmap zoom math', () => {
  it('clamps to the range, and a broken number to 100%', () => {
    expect(clampZoom(0.01)).toBe(ZOOM_MIN);
    expect(clampZoom(9)).toBe(ZOOM_MAX);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(1.37)).toBe(1.37);
  });

  it('steps − / + through round stops, even from an odd wheel zoom', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1.03, 1)).toBe(1.1);
    expect(stepZoom(1.03, -1)).toBe(1);
    expect(stepZoom(1.1, 1)).toBe(1.25);
    expect(stepZoom(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
    expect(stepZoom(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
  });

  it('zooms in on a wheel up, out on a wheel down, and caps a flick', () => {
    expect(wheelZoom(1, -100)).toBeGreaterThan(1.1);
    expect(wheelZoom(1, 100)).toBeLessThan(0.9);
    expect(wheelZoom(1, -100)).toBeCloseTo(1 / wheelZoom(1, 100), 6);
    // one line-mode notch is like 16px lines
    expect(wheelZoom(1, -3, 1)).toBeCloseTo(wheelZoom(1, -48), 6);
    // a 5000px flick moves no further than 160px would
    expect(wheelZoom(1, -5000)).toBeCloseTo(wheelZoom(1, -160), 6);
    expect(wheelZoom(1.95, -100)).toBe(ZOOM_MAX);
  });

  it('fits the whole board in the room, never past 125%', () => {
    expect(fitZoom({ w: 1000, h: 600 }, { w: 2000, h: 400 })).toBe(0.5);
    expect(fitZoom({ w: 1000, h: 300 }, { w: 1000, h: 600 })).toBe(0.5);
    expect(fitZoom({ w: 1000, h: 1000 }, { w: 200, h: 200 })).toBe(1.25);
    expect(fitZoom({ w: 1000, h: 600 }, { w: 1100, h: 100 })).toBe(0.9);
    expect(fitZoom({ w: 1000, h: 600 }, { w: 0, h: 0 })).toBe(1);
  });

  it('keeps the point under the pointer still while zooming', () => {
    // board at client (100, 50), pointer at (300, 250) on board point (200, 200) at 100%
    const a = { bx: 200, by: 200, cx: 300, cy: 250 };
    // at 200% the board has not moved yet, so the point would sit at 100 + 400 = 500
    const next = anchorScroll({ left: 0, top: 0 }, { left: 100, top: 50 }, a, 2);
    expect(next).toEqual({ left: 200, top: 200 });
    // after that scroll the board's corner is at (-100, -150): the point is back under the pointer
    expect(-100 + a.bx * 2).toBe(a.cx);
    expect(-150 + a.by * 2).toBe(a.cy);
  });
});

describe('panning at the edges while dragging', () => {
  const box = { left: 0, right: 1000, top: 64, bottom: 700 };
  it('stays still in the middle', () => {
    expect(edgePan({ x: 500, y: 400 }, box)).toEqual({ x: 0, y: 0 });
  });
  it('pans toward the edge the pointer is near, faster the closer it gets', () => {
    const near = edgePan({ x: 1000 - 40, y: 400 }, box);
    const nearer = edgePan({ x: 1000 - 8, y: 400 }, box);
    expect(near.x).toBeGreaterThan(0);
    expect(nearer.x).toBeGreaterThan(near.x);
    expect(edgePan({ x: 8, y: 400 }, box).x).toBeLessThan(0);
    expect(edgePan({ x: 500, y: 70 }, box).y).toBeLessThan(0); // under the top islands
    expect(edgePan({ x: 500, y: 690 }, box).y).toBeGreaterThan(0);
  });
  it('goes full speed on or past an edge, both ways at a corner', () => {
    expect(edgePan({ x: 1300, y: 900 }, box)).toEqual({ x: EDGE_PAN.MAX, y: EDGE_PAN.MAX });
    expect(edgePan({ x: -50, y: 0 }, box)).toEqual({ x: -EDGE_PAN.MAX, y: -EDGE_PAN.MAX });
  });
});
