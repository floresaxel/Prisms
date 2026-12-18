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

describe('monthFocus', () => {
  it('centres on a whole week: the middle of its row', () => {
    const days = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'];
    expect(monthFocus(month(), days)).toBe('50% 50%'); // the third of five rows
  });

  it('centres on a single day: its cell', () => {
    expect(monthFocus(month(), ['2026-12-01'])).toBe('7.1% 10%');
  });

  it('uses only the days the month shows, and says so when it shows none', () => {
    expect(monthFocus(month(), ['2027-01-09', '2026-12-01'])).toBe('7.1% 10%');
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
