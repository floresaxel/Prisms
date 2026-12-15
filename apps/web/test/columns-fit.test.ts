/** Tasks › By project › Columns: the board fitted down to the page's foot (useColumnsFit.ts). */
import { describe, expect, it } from 'vitest';

import { COLUMNS_MIN_BOARD_PX, COLUMNS_MIN_ROWS_PX, columnsFit } from '../src/components/useColumnsFit';

describe('columnsFit', () => {
  it('fills the room left, and caps each column under its header and over the bar', () => {
    // 519 px to the foot; rows start 61 px down; 2 border + 14 padding + 10 scrollbar under them
    expect(columnsFit(519.4, 61, 26)).toEqual({ boardPx: 519, rowsPx: 432 });
  });

  it('never gets shorter than its floors (the page scrolls instead)', () => {
    expect(columnsFit(120, 61, 26)).toEqual({ boardPx: COLUMNS_MIN_BOARD_PX, rowsPx: COLUMNS_MIN_BOARD_PX - 87 });
    expect(columnsFit(300, 250, 26).rowsPx).toBe(COLUMNS_MIN_ROWS_PX);
  });

  it('ignores lengths it could not measure', () => {
    expect(columnsFit(400, Number.NaN, -3)).toEqual({ boardPx: 400, rowsPx: 400 });
    expect(columnsFit(0, 61, 26)).toBeUndefined();
    expect(columnsFit(Number.NaN, 61, 26)).toBeUndefined();
  });
});
