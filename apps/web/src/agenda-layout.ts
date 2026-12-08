/**
 * How the Agenda arranges itself at a given width — extracted as a pure function
 * so the reflow rules are testable without a browser (they are otherwise only
 * observable through a live ResizeObserver).
 *
 * Two independent decisions:
 *  - WHERE the side panels go. Above `STACK_W` they flank the calendar; below it
 *    they move underneath it, and below `NARROW_W` they stop sharing a row.
 *  - HOW MANY day columns fit. A column thinner than `MIN_DAY_W` is unreadable,
 *    so days are dropped rather than squeezed — that is what keeps the page from
 *    ever scrolling sideways.
 */

/** Narrower than this and the side panels move BELOW the calendar. */
export const STACK_W = 1040;
/** Narrower still and those two panels stop sitting side by side. */
export const NARROW_W = 720;
/** A day column thinner than this is unreadable, so days are dropped instead. */
export const MIN_DAY_W = 96;
/** The hour-label gutter, present once per row. */
export const GUTTER_W = 48;
/** to-schedule + note + the two grid gaps, only claimed in the 3-column layout. */
export const PANEL_W = 248 + 286 + 36;
/** The single left column (list over note) of the week views, plus its gap. */
export const SIDE_W = 280 + 18;
/** From this many days up, both panels share one column on the LEFT. */
export const SIDE_FROM_SPAN = 7;

/** How many days the user asked for. 14 renders as two rows of 7. */
export const DAY_SPANS = [
  { value: 1, label: '1 day', short: '1' },
  { value: 3, label: '3 days', short: '3' },
  { value: 5, label: '5 days', short: '5' },
  { value: 7, label: '1 week', short: '7' },
  { value: 14, label: '2 weeks', short: '2w' },
] as const;

export const DEFAULT_SPAN = 7;

export const isDaySpan = (n: number): boolean => DAY_SPANS.some((s) => s.value === n);

/** What the panels beside the calendar take from its width at a given span. */
export const panelWidthFor = (span: number): number => (span >= SIDE_FROM_SPAN ? SIDE_W : PANEL_W);

/** Days per row before any width pressure: a span over a week wraps at 7. */
export const rowLengthOf = (span: number): number => (span > 7 ? 7 : span);

export interface AgendaLayout {
  /** Side panels sit under the calendar rather than beside it. */
  stacked: boolean;
  /** …and no longer share a row with each other. */
  narrow: boolean;
  /** Day columns per row. */
  perRow: number;
  /** Rows of days (2 only for the two-week span). */
  rowCount: number;
  /** Days actually rendered — below `span` when the width cannot hold them. */
  shownDays: number;
  /**
   * The week views (`SIDE_FROM_SPAN` and up) beside the calendar: the list and
   * the note share ONE column on the left, list on top, so the week gets the
   * rest of the width. Never set together with `stacked`.
   */
  side: boolean;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * `width` is the Agenda section's own measured width; 0 means "not measured yet"
 * (first paint), which assumes the roomy layout so the common case does not
 * flash the narrow one.
 */
/** Day columns that fit in `outer`, once the hour gutter has taken its cut. */
const daysThatFit = (outer: number, rowLength: number) =>
  clamp(Math.floor(Math.max(0, outer - GUTTER_W) / MIN_DAY_W), 1, rowLength);

export function agendaLayout(width: number, span: number): AgendaLayout {
  const rowLength = rowLengthOf(span);
  const rowCount = Math.ceil(span / rowLength);
  const sideMode = span >= SIDE_FROM_SPAN;
  if (width <= 0) {
    return { stacked: false, narrow: false, perRow: rowLength, rowCount, shownDays: rowLength * rowCount, side: sideMode };
  }
  const beside = daysThatFit(width - panelWidthFor(span), rowLength); // panels beside the calendar
  const below = daysThatFit(width, rowLength); // panels underneath it
  // Stack when the window is plainly too narrow for three columns, and ALSO when
  // keeping the panels beside the calendar would cost days the full width could
  // have shown — a squeezed week is worse than a week under a full-width grid.
  const stacked = width < STACK_W || (beside < rowLength && below > beside);
  const narrow = width < NARROW_W;
  const perRow = stacked ? below : beside;
  return { stacked, narrow, perRow, rowCount, shownDays: perRow * rowCount, side: sideMode && !stacked };
}

/** An hour's height on the grid when there is room: the grid's natural size. */
export const MAX_HOUR_PX = 44;
/** …and the least it shrinks to; below this the page scrolls instead. */
export const MIN_HOUR_PX = 20;

/**
 * The hour height that lets the whole calendar fit the window without the page
 * scrolling: `avail` px from the calendar's top to the bottom of the screen,
 * `rows` grids of `hours` hours each, `chrome` px of everything in them that
 * is not hours (day headers, borders, the gaps between rows). Whole pixels, so
 * the hour lines stay crisp; never above `MAX_HOUR_PX`, never below `MIN_HOUR_PX`.
 */
export function fitHourPx(avail: number, rows: number, hours: number, chrome: number): number {
  if (!(avail > 0) || rows < 1 || hours < 1) return MAX_HOUR_PX;
  return clamp(Math.floor((avail - chrome) / (rows * hours)), MIN_HOUR_PX, MAX_HOUR_PX);
}
/**
 * Text metrics of an item on the grid (theme.css `.px-cal-block`): its padding
 * and border top + bottom, one line of text, one row of buttons, the gap
 * between stacked rows, and the single small line of the compact form.
 */
export const ITEM_CHROME_PX = 8;
export const ITEM_LINE_PX = 15;
export const ITEM_ACTIONS_PX = 17;
export const ITEM_GAP_PX = 2;
export const ITEM_SMALL_LINE_PX = 12;
/** The compact form drops the vertical padding: only the border is left. */
export const ITEM_BORDER_PX = 2;

/**
 * How an item's text fits a height of `height` px, so a line is never cut
 * through: `full` when every row (`lines` of text, plus a row of buttons when
 * `actions`) fits stacked; `compact` when only one small line does, which then
 * holds all of it side by side; `none` when not even that fits.
 */
export type ItemTextFit = 'full' | 'compact' | 'none';
export function itemTextFit(height: number, lines: number, actions: boolean): ItemTextFit {
  const rows = lines + (actions ? 1 : 0);
  const full = ITEM_CHROME_PX + lines * ITEM_LINE_PX + (actions ? ITEM_ACTIONS_PX : 0) + Math.max(0, rows - 1) * ITEM_GAP_PX;
  if (height >= full) return 'full';
  return height >= ITEM_BORDER_PX + ITEM_SMALL_LINE_PX ? 'compact' : 'none';
}