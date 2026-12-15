/**
 * Tasks › By project › Columns: the board is as tall as the room left down to
 * the page's foot, so its sideways scrollbar stays put at the bottom of the
 * window however long the columns are, instead of trailing under the tallest
 * one (often far below the fold). Each column's card is capped to what is left
 * under its header and scrolls (fading) inside itself. The board ends on the
 * same line as By date's fitted list.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';

/** Shortest the board gets; a window shorter than that scrolls the page instead. */
export const COLUMNS_MIN_BOARD_PX = 260;
/** Shortest a column's card gets (about two rows). */
export const COLUMNS_MIN_ROWS_PX = 96;

export interface ColumnsFit {
  /** The board's height, px. */
  boardPx: number;
  /** The cap on each column's card list, px. */
  rowsPx: number;
}

/**
 * The fit, from measured lengths: `availPx` from the board's top to the page's
 * foot; `aboveRowsPx` from the board's top to the top of a column's rows (its
 * header, the gap, the card's top border); `belowRowsPx` under the rows inside
 * the board (the card's bottom border, the board's bottom padding and its
 * scrollbar). Undefined when there is nothing to measure by.
 */
export function columnsFit(availPx: number, aboveRowsPx: number, belowRowsPx: number): ColumnsFit | undefined {
  if (!(availPx > 0) || !Number.isFinite(availPx)) return undefined;
  const boardPx = Math.max(COLUMNS_MIN_BOARD_PX, Math.floor(availPx));
  const above = Number.isFinite(aboveRowsPx) && aboveRowsPx > 0 ? aboveRowsPx : 0;
  const below = Number.isFinite(belowRowsPx) && belowRowsPx > 0 ? belowRowsPx : 0;
  return { boardPx, rowsPx: Math.max(COLUMNS_MIN_ROWS_PX, Math.floor(boardPx - above - below)) };
}

/** Measure `boardRef` (the `.px-proj-cols` scroller) and keep it fitted while `active`. */
export function useColumnsFit(boardRef: RefObject<HTMLElement | null>, active: boolean): ColumnsFit | undefined {
  const [fit, setFit] = useState<ColumnsFit | undefined>(undefined);
  useLayoutEffect(() => {
    if (!active) {
      setFit(undefined);
      return undefined;
    }
    const board = boardRef.current;
    if (!board) return undefined;
    const content = board.closest<HTMLElement>('.px-content');
    const measure = () => {
      const boardBox = board.getBoundingClientRect();
      let avail: number;
      if (content && content.clientHeight > 0) {
        const padBottom = parseFloat(getComputedStyle(content).paddingBottom) || 0;
        const top = boardBox.top - content.getBoundingClientRect().top + content.scrollTop;
        avail = content.clientHeight - top - padBottom;
      } else {
        avail = window.innerHeight - boardBox.top - 24;
      }
      // a column's rows: where they start under the board's top, and what sits under them
      const card = board.querySelector<HTMLElement>('.px-proj-col-rows');
      const list = card?.querySelector<HTMLElement>('.px-rows-scroll');
      const bs = getComputedStyle(board);
      const scrollbar = Math.max(0, board.offsetHeight - board.clientHeight - (parseFloat(bs.borderTopWidth) || 0) - (parseFloat(bs.borderBottomWidth) || 0));
      const above = list ? list.getBoundingClientRect().top - boardBox.top + board.scrollTop : 0;
      const below = (card ? parseFloat(getComputedStyle(card).borderBottomWidth) || 0 : 0) + (parseFloat(bs.paddingBottom) || 0) + scrollbar;
      const next = columnsFit(avail, above, below);
      setFit((prev) => (prev?.boardPx === next?.boardPx && prev?.rowsPx === next?.rowsPx ? prev : next));
    };
    let raf = 0;
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    if (ro) {
      if (content) ro.observe(content);
      ro.observe(board);
      // the Projects bar above can wrap onto more lines, moving the board down
      if (board.parentElement) ro.observe(board.parentElement);
    }
    window.addEventListener('resize', schedule, { passive: true });
    // a web font arriving changes the header's height
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) measure();
    });
    return () => {
      live = false;
      if (raf) cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [boardRef, active]);
  return fit;
}
