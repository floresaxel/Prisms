/**
 * Pure viewport-budget math for My Day (apps/web/src/myday-fit.ts):
 * keeps the entire My Day screen inside the viewport without outer page
 * scrolling when side-by-side, water-filling space between worklist and
 * Done today and shrinking dynamically as running-timer cards or banners open.
 */
import { describe, expect, it } from 'vitest';

import {
  fitMyDayLists,
  MYDAY_RAIL_MIN_PX,
  MYDAY_WORK_SHARE,
  type MyDayFitInput,
} from '../src/myday-fit';

const base: MyDayFitInput = {
  availPx: 750,
  chromePx: 100,
  workNaturalPx: 825,
  workMinPx: 162,
  doneOpen: false,
  doneNaturalPx: 0,
  doneMinPx: 108,
};

describe('fitMyDayLists', () => {
  it('returns null when available height is unmeasured or non-positive', () => {
    expect(fitMyDayLists({ ...base, availPx: 0 })).toBeNull();
    expect(fitMyDayLists({ ...base, availPx: -50 })).toBeNull();
    expect(fitMyDayLists({ ...base, availPx: Number.NaN })).toBeNull();
  });

  it('gives the main worklist all remaining room when Done today is collapsed', () => {
    const res = fitMyDayLists(base);
    expect(res).toEqual({
      workMaxPx: 650,
      doneMaxPx: null,
      railMaxPx: 750,
    });
  });

  it('shrinks the worklist by the exact height of opened running-timer cards', () => {
    const closed = fitMyDayLists(base)!;
    const oneTimer = fitMyDayLists({ ...base, chromePx: base.chromePx + 74 })!;
    const twoTimers = fitMyDayLists({ ...base, chromePx: base.chromePx + 184 })!;
    expect(oneTimer.workMaxPx).toBe(closed.workMaxPx - 74);
    expect(twoTimers.workMaxPx).toBe(closed.workMaxPx - 184);
  });

  it('splits remaining room between worklist and Done today when both are long', () => {
    const res = fitMyDayLists({
      ...base,
      chromePx: 150, // includes Done today header + 2px border
      doneOpen: true,
      doneNaturalPx: 660,
    })!;
    const room = 750 - 150;
    expect(res.workMaxPx).toBe(Math.round(room * MYDAY_WORK_SHARE));
    expect(res.doneMaxPx).toBe(room - res.workMaxPx);
    expect(res.workMaxPx + res.doneMaxPx!).toBe(room);
  });

  it('water-fills unused Done today space back into the worklist', () => {
    const res = fitMyDayLists({
      ...base,
      chromePx: 150,
      doneOpen: true,
      doneNaturalPx: 110, // only 2 done rows
    })!;
    expect(res.doneMaxPx).toBe(110);
    expect(res.workMaxPx).toBe(600 - 110);
    expect(res.workMaxPx + res.doneMaxPx!).toBe(600);
  });

  it('water-fills unused worklist space back into Done today', () => {
    const res = fitMyDayLists({
      ...base,
      chromePx: 150,
      workNaturalPx: 110, // only 2 available rows
      doneOpen: true,
      doneNaturalPx: 660,
    })!;
    expect(res.workMaxPx).toBe(110);
    expect(res.doneMaxPx).toBe(600 - 110);
    expect(res.workMaxPx + res.doneMaxPx!).toBe(600);
  });

  it('leaves breathing room when both lists fit completely inside the viewport', () => {
    const res = fitMyDayLists({
      ...base,
      chromePx: 150,
      workNaturalPx: 110,
      doneOpen: true,
      doneNaturalPx: 110,
    })!;
    expect(res.workMaxPx).toBe(600 - 110);
    expect(res.doneMaxPx).toBe(600 - 110);
  });

  it('enforces readable floors on tight viewports and keeps the sum within room when possible', () => {
    // Tight room just above workFloor (162) + doneFloor (162) = 324:
    const res = fitMyDayLists({
      ...base,
      availPx: 500,
      chromePx: 150, // room = 350; 40% = 140 < doneMinPx (162)
      doneOpen: true,
      doneNaturalPx: 660,
      doneMinPx: 162,
    })!;
    expect(res.doneMaxPx).toBe(162);
    expect(res.workMaxPx).toBe(350 - 162);
    expect(res.workMaxPx + res.doneMaxPx!).toBe(350);
  });

  it('never collapses lists or the right rail below their readable minimums on tiny windows', () => {
    const collapsed = fitMyDayLists({ ...base, availPx: 120, chromePx: 100 })!;
    expect(collapsed.workMaxPx).toBe(base.workMinPx);
    expect(collapsed.railMaxPx).toBe(MYDAY_RAIL_MIN_PX);

    const expanded = fitMyDayLists({
      ...base,
      availPx: 180,
      chromePx: 150,
      doneOpen: true,
      doneNaturalPx: 500,
    })!;
    expect(expanded.workMaxPx).toBe(base.workMinPx);
    expect(expanded.doneMaxPx).toBe(base.doneMinPx);
    expect(expanded.railMaxPx).toBe(MYDAY_RAIL_MIN_PX);
  });

  it('caps floors to natural content height when a list has fewer rows than the minimum', () => {
    const res = fitMyDayLists({ ...base, availPx: 150, chromePx: 140, workNaturalPx: 54 })!;
    expect(res.workMaxPx).toBe(54);
  });
});
