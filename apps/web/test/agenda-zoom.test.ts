// @vitest-environment jsdom
/**
 * The Agenda's zoom into and out of the month (components/agendaZoom.ts): where
 * it centres (the cells the grid's days sit in), and that with no motion to
 * play (jsdom has no matchMedia) the view still switches at once.
 */
import { describe, expect, it, vi } from 'vitest';

import { monthFocus, zoomSwap } from '../src/components/agendaZoom';

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

/** A calendar 700 × 500 at (100, 50), with a month of 5 rows × 7 cells of 100 × 100. */
function month(first = 0): HTMLElement {
  const cal = document.createElement('div');
  cal.getBoundingClientRect = () => rect(100, 50, 700, 500);
  for (let i = 0; i < 35; i++) {
    const cell = document.createElement('div');
    cell.className = 'px-ag-mc';
    cell.dataset.date = `2026-12-${String(first + i + 1).padStart(2, '0')}`;
    const row = Math.floor(i / 7);
    const col = i % 7;
    cell.getBoundingClientRect = () => rect(100 + col * 100, 50 + row * 100, 100, 100);
    cal.appendChild(cell);
  }
  return cal;
}

/** Where `p` (0..1 of the sheet) lands when the grid is scaled by `s` about `o` (0..1): the map the zoom draws. */
const lands = (p: number, o: number, s: number) => o + (p - o) * s;

describe('monthFocus', () => {
  it('maps a whole week onto its row: full width, a fifth of the height', () => {
    const days = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'];
    const g = monthFocus(month(), days)!; // the third of five rows
    expect(g).toEqual({ origin: '50% 50%', sx: 1, sy: 0.2, k: 1.9 });
  });

  it('maps four days onto their four cells, not the whole row', () => {
    // the 16th to the 19th: the third row, columns 2 to 5
    const g = monthFocus(month(), ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'])!;
    expect(g.sx).toBeCloseTo(4 / 7, 3);
    expect(g.sy).toBe(0.2);
    const [ox, oy] = g.origin.split(' ').map((v) => parseFloat(v) / 100) as [number, number];
    // the sheet's edges land on the cells' edges
    expect(lands(0, ox, g.sx)).toBeCloseTo(1 / 7, 2);
    expect(lands(1, ox, g.sx)).toBeCloseTo(5 / 7, 2);
    expect(lands(0, oy, g.sy)).toBeCloseTo(0.4, 2);
    expect(lands(1, oy, g.sy)).toBeCloseTo(0.6, 2);
  });

  it('four days over a week’s end go for the row holding most of them', () => {
    // the 19th to the 22nd: three at the end of the third row, one at the start of the fourth
    const g = monthFocus(month(), ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22'])!;
    const [ox, oy] = g.origin.split(' ').map((v) => parseFloat(v) / 100) as [number, number];
    expect(lands(0, ox, g.sx)).toBeCloseTo(4 / 7, 2);
    expect(lands(1, ox, g.sx)).toBeCloseTo(1, 2);
    expect(lands(0, oy, g.sy)).toBeCloseTo(0.4, 2);
    expect(lands(1, oy, g.sy)).toBeCloseTo(0.6, 2);
  });

  it('maps a single day onto its own cell', () => {
    const g = monthFocus(month(), ['2026-12-09'])!; // second row, second column
    const [ox, oy] = g.origin.split(' ').map((v) => parseFloat(v) / 100) as [number, number];
    expect(lands(0, ox, g.sx)).toBeCloseTo(1 / 7, 2);
    expect(lands(1, ox, g.sx)).toBeCloseTo(2 / 7, 2);
    expect(lands(0, oy, g.sy)).toBeCloseTo(0.2, 2);
    expect(lands(1, oy, g.sy)).toBeCloseTo(0.4, 2);
    expect(g.k).toBe(1.9); // the month itself is never scaled past this
  });

  it('uses only the days the month shows, and says so when it shows none', () => {
    expect(monthFocus(month(), ['2027-01-09', '2026-12-01'])?.origin).toBe('0% 0%');
    expect(monthFocus(month(), ['2027-01-09'])).toBeNull();
  });
});

describe('zoomSwap', () => {
  it('switches at once where there is no motion to play', () => {
    const update = vi.fn();
    zoomSwap(month(), 'out', ['2026-12-01'], update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement.className).toBe('');
  });

  it('switches at once with no calendar to zoom', () => {
    const update = vi.fn();
    zoomSwap(null, 'in', [], update);
    expect(update).toHaveBeenCalledTimes(1);
  });
});
