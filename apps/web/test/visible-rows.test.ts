/**
 * How many rows the height-limited lists show: 10 in a maximised window, fewer in
 * proportion as it shrinks, never under 3 (apps/web/src/visible-rows.ts).
 */
import { describe, expect, it } from 'vitest';

import { MAXIMISED_VIEWPORT, MAX_ROWS, MIN_ROWS, visibleRows } from '../src/visible-rows';

const SCREEN = 1040; // a 1080p screen minus the taskbar
const MAXIMISED = SCREEN * MAXIMISED_VIEWPORT; // its viewport once the browser's own chrome is taken off

describe('visibleRows', () => {
  it('shows the maximum in a maximised window, and never more', () => {
    expect(visibleRows(MAXIMISED, SCREEN)).toBe(MAX_ROWS);
    expect(visibleRows(SCREEN, SCREEN)).toBe(MAX_ROWS); // a fullscreen window is no taller a list
    expect(visibleRows(5000, SCREEN)).toBe(MAX_ROWS);
  });

  it('shrinks in proportion with the window', () => {
    expect(visibleRows(MAXIMISED / 2, SCREEN)).toBe(5);
    expect(visibleRows(MAXIMISED * 0.75, SCREEN)).toBe(8); // 7.5 rounds up
    expect(visibleRows(MAXIMISED / 3, SCREEN)).toBe(3);
  });

  it('never goes under the minimum, however short the window', () => {
    expect(visibleRows(MAXIMISED / 4, SCREEN)).toBe(MIN_ROWS);
    expect(visibleRows(100, SCREEN)).toBe(MIN_ROWS);
    expect(visibleRows(1, SCREEN)).toBe(MIN_ROWS);
  });

  it('only ever grows as the window grows', () => {
    let last = 0;
    for (let h = 50; h <= 1400; h += 10) {
      const rows = visibleRows(h, SCREEN);
      expect(rows).toBeGreaterThanOrEqual(last);
      expect(rows).toBeGreaterThanOrEqual(MIN_ROWS);
      expect(rows).toBeLessThanOrEqual(MAX_ROWS);
      last = rows;
    }
  });

  it('is the same on a bigger screen when the window is maximised there too', () => {
    expect(visibleRows(1440 * MAXIMISED_VIEWPORT, 1440)).toBe(MAX_ROWS);
    expect(visibleRows((1440 * MAXIMISED_VIEWPORT) / 2, 1440)).toBe(5);
  });

  it('shows the most when there is no screen to compare against (jsdom, a headless shell)', () => {
    expect(visibleRows(700, 0)).toBe(MAX_ROWS);
    expect(visibleRows(0, 1040)).toBe(MAX_ROWS);
    expect(visibleRows(Number.NaN, 1040)).toBe(MAX_ROWS);
  });
});
