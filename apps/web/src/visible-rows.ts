import { useEffect, useState } from 'react';

/**
 * How many rows a height-limited list has room for, from the window's height
 * (ScrollRows makes that room for rows of two lines each, on average).
 *
 * A maximised window shows `MAX_ROWS`; a shorter one shows proportionally fewer,
 * never below `MIN_ROWS` (the list scrolls for the rest). "Maximised" is read off
 * the screen: a maximised window's viewport is about `MAXIMISED_VIEWPORT` of the
 * screen's available height, the rest being the browser's own tabs and address bar.
 * Both numbers are CSS pixels, so browser zoom scales them together and the answer
 * does not move.
 */
export const MAX_ROWS = 10;
export const MIN_ROWS = 3;
export const MAXIMISED_VIEWPORT = 0.9;

export function visibleRows(viewportHeight: number, screenHeight: number, max: number = MAX_ROWS, min: number = MIN_ROWS): number {
  // no real screen to compare against (jsdom, a headless shell): show the most
  if (!(viewportHeight > 0) || !(screenHeight > 0)) return max;
  const maximised = screenHeight * MAXIMISED_VIEWPORT;
  return Math.min(max, Math.max(min, Math.round((max * viewportHeight) / maximised)));
}

const read = (): number => visibleRows(window.innerHeight, window.screen?.availHeight ?? 0);

/** The current row limit, following the window as it is resized. */
export function useVisibleRows(): number {
  const [rows, setRows] = useState(read);
  useEffect(() => {
    const onResize = () => setRows(read());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return rows;
}
