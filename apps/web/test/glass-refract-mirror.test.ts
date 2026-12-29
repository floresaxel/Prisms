import { describe, expect, it } from 'vitest';

import { refractionMap, roundedRectSdf, shapeRefractionMap } from '../src/glass-refract';

/** Every pixel worked out on its own: what the mirrored one has to equal, byte for byte. */
const plain = (w: number, h: number, radius: number, bevel: number) => {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  return shapeRefractionMap(w, h, (x, y) => roundedRectSdf(x, y, w, h, r), bevel);
};

describe('refractionMap', () => {
  it('is byte for byte the map worked out pixel by pixel, whatever the size, radius and bevel', () => {
    const cases: [number, number, number, number][] = [
      [1, 1, 0, 11], [1, 1, 5, 11], [2, 3, 1, 11], [3, 2, 9, 5.5], [1, 40, 4, 11], [41, 1, 4, 11],
      [22, 22, 11, 11], [23, 23, 11.5, 11], [24, 25, 40, 11], [200, 44, 22, 11], [201, 45, 12, 11], [300, 200, 16, 5.5],
    ];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 200; i++) cases.push([1 + next(140), 1 + next(110), next(45) + next(4) / 4, [11, 5.5, 3, 20][next(4)]!]);
    for (const [w, h, r, bevel] of cases) {
      const a = refractionMap(w, h, r, bevel);
      const b = plain(w, h, r, bevel);
      const off = a.findIndex((v, i) => v !== b[i]);
      expect({ w, h, r, bevel, off, length: a.length }).toEqual({ w, h, r, bevel, off: -1, length: b.length });
    }
  });
});