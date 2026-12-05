/**
 * The project pentagon's outline thickens with the project's completion: a thin
 * line at 0 %, solid at 100 %, the outer pentagon never changing size.
 */
import { describe, expect, it } from 'vitest';

import { pentagonPath } from '../src/components/ProjectDot';

/** The path's rings, each as its list of [x, y] vertices. */
function rings(d: string): number[][][] {
  return d
    .split('M')
    .filter(Boolean)
    .map((ring) =>
      ring
        .replace('Z', '')
        .split('L')
        .map((pt) => pt.split(' ').map(Number)),
    );
}

/** Distance from the centre to the inner ring's top vertex (1 = the outer one). */
const innerScale = (percent: number) => {
  const r = rings(pentagonPath(percent));
  return r.length === 1 ? 0 : -r[1]![0]![1]!;
};

describe('pentagonPath', () => {
  it('is a thin ring at 0 % and a solid pentagon at 100 %', () => {
    expect(rings(pentagonPath(0))).toHaveLength(2);
    // a 1.25px band on a ~4.5px inradius (the chip is 10px tall): the hole is ~0.72 of it
    expect(innerScale(0)).toBeCloseTo(0.72, 2);
    expect(rings(pentagonPath(100))).toHaveLength(1);
  });

  it('keeps the outer pentagon the same at every completion', () => {
    const outer = rings(pentagonPath(0))[0];
    for (const p of [10, 50, 99, 100]) expect(rings(pentagonPath(p))[0]).toEqual(outer);
  });

  it('thickens linearly with completion', () => {
    const band = (p: number) => 1 - innerScale(p);
    expect(band(25)).toBeGreaterThan(band(0));
    expect(band(50)).toBeGreaterThan(band(25));
    expect(band(50) - band(25)).toBeCloseTo(band(75) - band(50), 3);
  });

  it('clamps out-of-range and non-numbers', () => {
    expect(pentagonPath(-20)).toBe(pentagonPath(0));
    expect(pentagonPath(140)).toBe(pentagonPath(100));
    expect(pentagonPath(Number.NaN)).toBe(pentagonPath(0));
  });
});
