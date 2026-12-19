// @vitest-environment jsdom
/**
 * The Agenda's unfold into and out of the month (components/agendaUnfold.ts):
 * the band it opens from and shuts onto (the cells the grid's days take in the
 * month), and that with no motion to play (jsdom has no matchMedia) the view
 * still switches at once.
 */
import { describe, expect, it, vi } from 'vitest';

import { monthBand, unfoldSwap } from '../src/components/agendaUnfold';

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

/** A calendar 700 × 500 at (100, 50), with a month of 5 rows × 7 cells of 100 × 100. */
function month(): HTMLElement {
  const cal = document.createElement('div');
  cal.getBoundingClientRect = () => rect(100, 50, 700, 500);
  for (let i = 0; i < 35; i++) {
    const cell = document.createElement('div');
    cell.className = 'px-ag-mc';
    cell.dataset.date = `2026-12-${String(i + 1).padStart(2, '0')}`;
    const row = Math.floor(i / 7);
    const col = i % 7;
    cell.getBoundingClientRect = () => rect(100 + col * 100, 50 + row * 100, 100, 100);
    cal.appendChild(cell);
  }
  return cal;
}

describe('monthBand', () => {
  it('a whole week: its row, edge to edge', () => {
    const days = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'];
    expect(monthBand(month(), days)).toBe('40% 0% 40% 0%'); // the third of five rows
  });

  it('four days: their four cells, not the whole row', () => {
    // the 16th to the 19th: the third row, columns 2 to 5
    expect(monthBand(month(), ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'])).toBe('40% 28.6% 40% 14.3%');
  });

  it('four days over a week’s end: the row holding most of them', () => {
    // the 19th to the 22nd: three at the end of the third row, one at the start of the fourth
    expect(monthBand(month(), ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22'])).toBe('40% 0% 40% 57.1%');
  });

  it('a single day: its own cell', () => {
    expect(monthBand(month(), ['2026-12-09'])).toBe('20% 71.4% 60% 14.3%'); // second row, second column
  });

  it('uses only the days the month shows, and says so when it shows none', () => {
    expect(monthBand(month(), ['2027-01-09', '2026-12-01'])).toBe('0% 85.7% 80% 0%');
    expect(monthBand(month(), ['2027-01-09'])).toBeNull();
  });
});

describe('unfoldSwap', () => {
  it('switches at once where there is no motion to play', () => {
    const update = vi.fn();
    unfoldSwap(month(), 'out', ['2026-12-01'], update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement.className).toBe('');
  });

  it('switches at once with no calendar to unfold', () => {
    const update = vi.fn();
    unfoldSwap(null, 'in', [], update);
    expect(update).toHaveBeenCalledTimes(1);
  });
});
