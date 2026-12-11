import { describe, expect, it } from 'vitest';

import { cardPoint, easeToward, lensAt, lensField, lensRange, lensWeight, rimShift, rimSoftness, rimWeight, rimWindow, springStep, viewPoint } from '../src/legend-lens';

const sections = [
  { list: { top: 0, bottom: 400 }, row: { top: 0, bottom: 30 } },
  { list: { top: 400, bottom: 600 }, row: { top: 33, bottom: 63 } },
  { list: { top: 600, bottom: 1000 }, row: { top: 66, bottom: 96 } },
];
const opts = { gain: 0.16, dome: 0.4, edge: 18, rim: 0.4, rimWidth: 16 };

describe('viewPoint', () => {
  it('runs from the window top at the start to its bottom at the end', () => {
    const view = { top: 100, bottom: 700 };
    expect(viewPoint(view, 0)).toBe(100);
    expect(viewPoint(view, 1)).toBe(700);
    expect(viewPoint(view, 0.5)).toBe(400);
    expect(viewPoint(view, 3)).toBe(700);
  });
});

describe('cardPoint', () => {
  it('lands as far through the row as the point is through its section', () => {
    expect(cardPoint(200, sections)).toBe(15);
    expect(cardPoint(500, sections)).toBe(48);
  });
  it('moves continuously as the list scrolls', () => {
    expect(cardPoint(210, sections)! - cardPoint(200, sections)!).toBeCloseTo(0.75);
  });
  it('outside every section: the nearest end', () => {
    expect(cardPoint(-5, sections)).toBe(0);
    expect(cardPoint(2000, sections)).toBe(96);
    expect(cardPoint(0, [])).toBeNull();
  });
});

describe('lensAt', () => {
  it('is always the same height, kept inside the rows', () => {
    const b = { top: 0, bottom: 300 };
    expect(lensAt(150, 80, b)).toEqual({ top: 110, bottom: 190 });
    expect(lensAt(10, 80, b)).toEqual({ top: 0, bottom: 80 });
    expect(lensAt(295, 80, b)).toEqual({ top: 220, bottom: 300 });
  });
});

describe('lensWeight / rimWeight', () => {
  const lens = { top: 100, bottom: 180 };
  it('a dome: most at the middle, less at the rims, easing off outside', () => {
    expect(lensWeight(140, lens, opts)).toBe(1);
    expect(lensWeight(100, lens, opts)).toBeCloseTo(0.6);
    expect(lensWeight(190, lens, opts)).toBeGreaterThan(0);
    expect(lensWeight(190, lens, opts)).toBeLessThan(0.6);
    expect(lensWeight(200, lens, opts)).toBe(0);
  });
  it('the rim bands are centred on the rims', () => {
    expect(rimWeight(100, lens, 16)).toBe(1);
    expect(rimWeight(104, lens, 16)).toBeCloseTo(0.5);
    expect(rimWeight(140, lens, 16)).toBe(0);
    expect(rimWeight(188, lens, 16)).toBe(0);
  });
});

describe('lensField', () => {
  const f = lensField(300, { top: 100, bottom: 180 }, opts);
  it('keeps both ends where they are', () => {
    expect(f.at(0)).toBeCloseTo(0);
    expect(f.at(300)).toBeCloseTo(300, 5);
  });
  it('magnifies most at the middle', () => {
    expect(f.scale(140)).toBeCloseTo(1.16);
    expect(f.stretch(140)).toBeGreaterThan(1.12);
    expect(f.scale(20)).toBe(1);
  });
  it('refracts at the rims: squeezed top to bottom, well under its width', () => {
    expect(f.stretch(100)).toBeLessThan(0.8);
    expect(f.stretch(180)).toBeLessThan(f.scale(180) - 0.2);
  });
  it('never folds over: the map only goes forward', () => {
    let prev = -Infinity;
    for (let y = 0; y <= 300; y += 1) {
      expect(f.at(y)).toBeGreaterThan(prev);
      prev = f.at(y);
    }
  });
});

describe('lensField with wide rims (as the card uses)', () => {
  const f = lensField(400, { top: 150, bottom: 200 }, { gain: 0.16, dome: 0.4, edge: 26, rim: 0.4, rimWidth: 24 });
  it('still never folds over and keeps both ends', () => {
    let prev = -Infinity;
    for (let y = 0; y <= 400; y += 1) {
      expect(f.at(y)).toBeGreaterThan(prev);
      prev = f.at(y);
    }
    expect(f.at(400)).toBeCloseTo(400, 5);
  });
  it('refracts over a wider band', () => {
    // 5 px either side of a rim is still squeezed (a 14 px band no longer reached that far in strongly)
    expect(f.stretch(150 + 5)).toBeLessThan(0.95);
    expect(f.stretch(150 - 5)).toBeLessThan(0.95);
    expect(f.stretch(200 + 5)).toBeLessThan(0.95);
    const narrow = lensField(400, { top: 150, bottom: 200 }, { gain: 0.16, dome: 0.4, edge: 16, rim: 0.42, rimWidth: 14 });
    expect(f.stretch(150 + 5)).toBeLessThan(narrow.stretch(150 + 5));
  });
});

describe('lensRange', () => {
  it('reaches past the end rows so the lens can sit centred on them', () => {
    const r = lensRange({ top: 3, bottom: 300 }, 49, 28, 26, 26);
    // centred on the first row (middle 16): the lens's top is 16 - 24.5
    expect(r.top).toBeLessThanOrEqual(16 - 49 / 2);
    expect(r.bottom).toBeGreaterThanOrEqual(287 + 49 / 2);
  });
  it('keeps a rim off an end row even when the lens is short', () => {
    const r = lensRange({ top: 3, bottom: 300 }, 20, 28, 26, 26);
    expect(r.top).toBe(3 - 14);
    expect(r.bottom).toBe(300 + 14);
  });
  it('lands a lens centred on the first row', () => {
    const r = lensRange({ top: 3, bottom: 300 }, 49, 28, 26, 26);
    const l = lensAt(16, 49, r);
    expect((l.top + l.bottom) / 2).toBeCloseTo(16, 6);
  });
});

describe('rim profiles', () => {
  it('start and end at nothing (no seam) and peak at the rim', () => {
    expect(rimShift(0)).toBeCloseTo(0, 6);
    expect(rimShift(1)).toBeCloseTo(0, 6);
    expect(rimShift(0.5)).toBeCloseTo(1, 6);
    expect(rimSoftness(0)).toBeCloseTo(0, 6);
    expect(rimSoftness(0.5)).toBeCloseTo(1, 6);
    expect(rimSoftness(0.25)).toBeLessThan(rimShift(0.25));
  });
  it("leave the band's outer rows as they are", () => {
    expect(rimWindow(0.03)).toBe(0);
    expect(rimWindow(0.97)).toBe(0);
    expect(rimWindow(0.5)).toBe(1);
    // where the window closes, the warp is already all but gone
    expect(rimShift(0.16)).toBeLessThan(0.25);
  });
});

describe('springStep', () => {
  it('glides to the target without overshooting', () => {
    let s = { pos: 0, vel: 0 };
    let max = 0;
    for (let i = 0; i < 120; i++) {
      s = springStep(s.pos, s.vel, 100, 16, 0.02);
      max = Math.max(max, s.pos);
    }
    expect(s.pos).toBeCloseTo(100, 1);
    expect(max).toBeLessThanOrEqual(100.0001);
  });
  it('a new target bends the path: the speed carries on, no kick', () => {
    let s = { pos: 0, vel: 0 };
    for (let i = 0; i < 5; i++) s = springStep(s.pos, s.vel, 100, 16, 0.02);
    const before = s.vel;
    const next = springStep(s.pos, s.vel, 140, 1, 0.02);
    expect(Math.abs(next.vel - before)).toBeLessThan(Math.abs(before) * 0.2);
  });
  it('stiffness 0 jumps there', () => {
    expect(springStep(0, 3, 50, 16, 0)).toEqual({ pos: 50, vel: 0 });
  });
});

describe('easeToward', () => {
  it('moves part of the way per frame, all the way with no time constant', () => {
    const v = easeToward(0, 100, 16, 60);
    expect(v).toBeGreaterThan(0);
    expect(v).toBeLessThan(100);
    expect(easeToward(0, 100, 16, 0)).toBe(100);
  });
});
