import { describe, expect, it } from 'vitest';

import { easeToward, lensField, lensWeight, mergeSpans, rowShares, withMinHeight } from '../src/legend-lens';

const sections = [
  { list: { top: 0, bottom: 400 }, row: { top: 0, bottom: 30 } },
  { list: { top: 400, bottom: 600 }, row: { top: 33, bottom: 63 } },
  { list: { top: 600, bottom: 1000 }, row: { top: 66, bottom: 96 } },
];

describe('rowShares', () => {
  it('lights each row as far as its section is on screen', () => {
    expect(rowShares({ top: 200, bottom: 500 }, sections)).toEqual([
      { top: 15, bottom: 30 },
      { top: 33, bottom: 48 },
      { top: 66, bottom: 66 }, // below the window: empty at its top
    ]);
  });
  it('a section above the window is empty at its row bottom', () => {
    expect(rowShares({ top: 700, bottom: 900 }, sections)[0]).toEqual({ top: 30, bottom: 30 });
  });
  it('slides continuously, not row by row', () => {
    const a = rowShares({ top: 300, bottom: 700 }, sections);
    const b = rowShares({ top: 310, bottom: 710 }, sections);
    expect(b[0]!.top - a[0]!.top).toBeCloseTo(0.75);
    expect(b[2]!.bottom - a[2]!.bottom).toBeCloseTo(0.75);
  });
  it('follows rows in any order (the card groups by vision, the list may not)', () => {
    const shuffled = [sections[0]!, { ...sections[1]!, row: { top: 66, bottom: 96 } }, { ...sections[2]!, row: { top: 33, bottom: 63 } }];
    const s = rowShares({ top: 450, bottom: 550 }, shuffled);
    expect(s[1]).toEqual({ top: 73.5, bottom: 88.5 });
  });
});

describe('mergeSpans', () => {
  it('merges neighbours, drops empties, keeps separate runs apart', () => {
    expect(mergeSpans([{ top: 15, bottom: 30 }, { top: 33, bottom: 63 }, { top: 66, bottom: 66 }, { top: 120, bottom: 140 }], 6)).toEqual([
      { top: 15, bottom: 63 },
      { top: 120, bottom: 140 },
    ]);
  });
});

describe('withMinHeight', () => {
  it('grows a thin strip around its middle, inside the bounds', () => {
    expect(withMinHeight({ top: 40, bottom: 44 }, 28, { top: 0, bottom: 200 })).toEqual({ top: 28, bottom: 56 });
    expect(withMinHeight({ top: 0, bottom: 2 }, 28, { top: 0, bottom: 200 })).toEqual({ top: 0, bottom: 28 });
  });
  it('leaves a tall enough strip alone', () => {
    expect(withMinHeight({ top: 10, bottom: 80 }, 28, { top: 0, bottom: 200 })).toEqual({ top: 10, bottom: 80 });
  });
});

describe('lensWeight', () => {
  it('is 1 inside, eases to 0 over the shoulder', () => {
    const lens = [{ top: 100, bottom: 150 }];
    expect(lensWeight(120, lens, 20)).toBe(1);
    expect(lensWeight(160, lens, 20)).toBeCloseTo(0.5);
    expect(lensWeight(171, lens, 20)).toBe(0);
    expect(lensWeight(90, lens, 20)).toBeCloseTo(0.5);
  });
  it('takes the nearest of several lenses', () => {
    expect(lensWeight(205, [{ top: 0, bottom: 10 }, { top: 200, bottom: 220 }], 20)).toBe(1);
  });
});

describe('lensField', () => {
  const f = lensField(300, [{ top: 100, bottom: 160 }], { gain: 0.1, edge: 16 });
  it('keeps both ends where they are', () => {
    expect(f.at(0)).toBeCloseTo(0);
    expect(f.at(300)).toBeCloseTo(300, 5);
  });
  it('magnifies under the lens and squeezes a little elsewhere', () => {
    expect(f.scale(130)).toBeGreaterThan(1.05);
    expect(f.stretch(130)).toBeGreaterThan(1.05);
    expect(f.scale(20)).toBe(1);
    expect(f.stretch(20)).toBeLessThan(1);
    expect(f.stretch(20)).toBeGreaterThan(0.97);
  });
  it('the rim refracts: a row crossing it is squeezed top to bottom, more than across', () => {
    const r = lensField(300, [{ top: 100, bottom: 160 }], { gain: 0.1, edge: 16, rim: 0.3 });
    expect(r.stretch(168)).toBeLessThan(0.85);
    expect(r.stretch(168)).toBeLessThan(r.scale(168));
    expect(r.stretch(130)).toBeGreaterThan(1.05);
    expect(r.at(0)).toBeCloseTo(0);
    expect(r.at(300)).toBeCloseTo(300, 5);
    let prev = -Infinity;
    for (let y = 0; y <= 300; y += 2) {
      expect(r.at(y)).toBeGreaterThan(prev);
      prev = r.at(y);
    }
  });
  it('spreads the lens: rows inside move apart', () => {
    expect(f.at(160) - f.at(100)).toBeGreaterThan(60 * 1.05);
  });
  it('never folds over: the map only goes forward', () => {
    let prev = -Infinity;
    for (let y = 0; y <= 300; y += 3) {
      expect(f.at(y)).toBeGreaterThan(prev);
      prev = f.at(y);
    }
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
