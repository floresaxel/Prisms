import { describe, expect, it } from 'vitest';

import { easeInOut, planSize, planSlide, SLIDE_FAR_MS, SLIDE_MS } from './agenda-motion';

const week = (start: number) => Array.from({ length: 3 }, (_, i) => `2026-12-${String(start + i).padStart(2, '0')}`);

describe('planSlide', () => {
  it('forward: the strip runs from the old page to the new one and travels one page', () => {
    const m = planSlide([week(1)], [week(4)], 1, null);
    expect(m.rows[0]).toEqual([...week(1), ...week(4)]);
    expect(m.perRow).toBe(3);
    expect(m.travel).toBe(3);
    expect(m.ms).toBe(SLIDE_MS);
  });

  it('backward: the destination sits on the left, the strip travels back to it', () => {
    const m = planSlide([week(4)], [week(1)], -1, null);
    expect(m.rows[0]).toEqual([...week(1), ...week(4)]);
    expect(m.dir).toBe(-1);
  });

  it('a far jump passes the page beside the destination and takes longer', () => {
    // from 10-12 back to 1-3: the near page (4-6) sits between them
    const m = planSlide([week(10)], [week(1)], -1, [week(4)]);
    expect(m.rows[0]).toEqual([...week(1), ...week(4), ...week(10)]);
    expect(m.travel).toBe(6);
    expect(m.ms).toBe(SLIDE_FAR_MS);
  });

  it('builds one strip per row', () => {
    const m = planSlide([week(1), week(4)], [week(7), week(10)], 1, null);
    expect(m.rows).toEqual([
      [...week(1), ...week(7)],
      [...week(4), ...week(10)],
    ]);
  });
});

describe('planSize', () => {
  it('growing: kept days stay, new days open from nothing', () => {
    const m = planSize([['2026-12-05']], [['2026-12-05', '2026-12-06', '2026-12-07']]);
    expect(m.rows[0]!.cols).toEqual([
      { date: '2026-12-05', from: 1, to: 1 },
      { date: '2026-12-06', from: 0, to: 1 },
      { date: '2026-12-07', from: 0, to: 1 },
    ]);
    expect(m.rows[0]).toMatchObject({ from: 1, to: 1 });
  });

  it('a second row arriving unfolds; one leaving folds', () => {
    const a = [week(1)];
    const b = [week(1), week(4)];
    expect(planSize(a, b).rows[1]).toMatchObject({ from: 0, to: 1 });
    expect(planSize(b, a).rows[1]).toMatchObject({ from: 1, to: 0 });
  });

  it('disjoint sets merge in date order', () => {
    const m = planSize([week(8)], [week(1)]);
    expect(m.rows[0]!.cols.map((c) => c.date)).toEqual([...week(1), ...week(8)]);
    expect(m.rows[0]!.cols[0]).toMatchObject({ from: 0, to: 1 });
    expect(m.rows[0]!.cols[5]).toMatchObject({ from: 1, to: 0 });
  });
});

describe('easeInOut', () => {
  it('runs 0 → 1, clamped', () => {
    expect(easeInOut(-1)).toBe(0);
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(2)).toBe(1);
  });
});
