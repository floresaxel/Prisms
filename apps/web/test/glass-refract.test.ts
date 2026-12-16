import { describe, expect, it } from 'vitest';

import { bevelPull, refractionMap, roundedRectSdf } from '../src/glass-refract';

const at = (m: Uint8ClampedArray, w: number, x: number, y: number) => [m[(y * w + x) * 4]! - 128, m[(y * w + x) * 4 + 1]! - 128];

describe('glass refraction map', () => {
  it('measures a rounded rectangle', () => {
    expect(roundedRectSdf(50, 20, 100, 40, 10)).toBeCloseTo(-20);
    expect(roundedRectSdf(0, 20, 100, 40, 10)).toBeCloseTo(0);
    expect(roundedRectSdf(-5, 20, 100, 40, 10)).toBeCloseTo(5);
  });

  it('pulls hardest at the rim and not at all past the bevel', () => {
    expect(bevelPull(0)).toBe(1);
    expect(bevelPull(1)).toBe(0);
    expect(bevelPull(0.5)).toBeCloseTo(0.125);
  });

  it('leaves the flat middle alone and bends the rims inwards', () => {
    const w = 200, h = 60;
    const m = refractionMap(w, h, 20, 14);
    expect(at(m, w, 100, 30)).toEqual([0, 0]);
    // left rim samples from the right, right rim from the left
    expect(at(m, w, 0, 30)[0]).toBeGreaterThan(100);
    expect(at(m, w, w - 1, 30)[0]).toBeLessThan(-100);
    // top rim samples from below, bottom rim from above
    expect(at(m, w, 100, 0)[1]).toBeGreaterThan(100);
    expect(at(m, w, 100, h - 1)[1]).toBeLessThan(-100);
  });
});
