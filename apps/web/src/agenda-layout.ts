/**
 * How the Agenda arranges itself at a given width — extracted as a pure function
 * so the reflow rules are testable without a browser (they are otherwise only
 * observable through a live ResizeObserver).
 *
 * The page is a day rail on the left and one calendar sheet beside it. Two
 * independent decisions:
 *  - WHERE the rail goes. Above `STACK_W` it sits beside the sheet; below it the
 *    rail moves underneath, full width.
 *  - HOW MANY day columns fit. A column thinner than `MIN_DAY_W` is unreadable,
 *    so days are dropped rather than squeezed — that is what keeps the page from
 *    ever scrolling sideways.
 */

/** Narrower than this and the day rail moves BELOW the calendar. */
export const STACK_W = 900;
/** Narrower still: the page's own paddings shrink (theme.css), nothing else moves. */
export const NARROW_W = 720;
/** A day column thinner than this is unreadable, so days are dropped instead. */
export const MIN_DAY_W = 96;
/** The hour-label gutter, present once per row. */
export const GUTTER_W = 48;
/** The day rail on the left, plus the inset before it and the gap after it (theme.css `.px-agenda`). */
export const RAIL_W = 8 + 300 + 10;

/** What the calendar shows: one day, four days from today, a calendar week, or a month of weeks. */
export type AgendaView = 'day' | '4day' | 'week' | 'month';

export const AGENDA_VIEWS: readonly { value: AgendaView; label: string }[] = [
  { value: 'day', label: 'Day' },
  { value: '4day', label: 'Next 4' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
];

export const DEFAULT_VIEW: AgendaView = 'week';

export const isAgendaView = (v: unknown): v is AgendaView => AGENDA_VIEWS.some((o) => o.value === v);

/** Day columns the time grid shows for a view (the month has no time grid). */
export const viewDays = (view: AgendaView): number => (view === 'day' ? 1 : view === '4day' ? 4 : 7);

/**
 * The view a stored preference means. The page used to offer 1, 3, 5, 7 and 14
 * days (`prisms.agenda.span`): one day stays a day, the rest were all ways of
 * looking at the week.
 */
export function viewFromStored(view: string | null, legacySpan: string | null): AgendaView {
  if (isAgendaView(view)) return view;
  if (legacySpan === '1') return 'day';
  return DEFAULT_VIEW;
}

export interface AgendaLayout {
  /** The rail sits under the calendar rather than beside it. */
  stacked: boolean;
  /** A small window: the page's paddings shrink. */
  narrow: boolean;
  /** Day columns per row. */
  perRow: number;
  /** Rows of days: always one (kept so the motion code reads the same). */
  rowCount: number;
  /** Days actually rendered — below `days` when the width cannot hold them. */
  shownDays: number;
  /** The rail beside the calendar (the usual case); never set together with `stacked`. */
  side: boolean;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Day columns that fit in `outer`, once the hour gutter has taken its cut. */
const daysThatFit = (outer: number, rowLength: number) =>
  clamp(Math.floor(Math.max(0, outer - GUTTER_W) / MIN_DAY_W), 1, rowLength);

/**
 * `width` is the Agenda section's own measured width; 0 means "not measured yet"
 * (first paint), which assumes the roomy layout so the common case does not
 * flash the narrow one. `days` is what the view asks for (1, 4 or 7).
 */
export function agendaLayout(width: number, days: number): AgendaLayout {
  const rowLength = Math.max(1, Math.min(7, days));
  if (width <= 0) {
    return { stacked: false, narrow: false, perRow: rowLength, rowCount: 1, shownDays: rowLength, side: true };
  }
  const beside = daysThatFit(width - RAIL_W, rowLength); // rail beside the calendar
  const below = daysThatFit(width, rowLength); // rail underneath it
  // Stack when the window is plainly too narrow for the rail, and ALSO when
  // keeping it beside the calendar would cost days the full width could show.
  const stacked = width < STACK_W || (beside < rowLength && below > beside);
  const narrow = width < NARROW_W;
  const perRow = stacked ? below : beside;
  return { stacked, narrow, perRow, rowCount: 1, shownDays: perRow, side: !stacked };
}

/** An hour's height on the grid before the window is measured (and in tests). The day scrolls. */
export const HOUR_PX = 44;
/** How many hours of the day the Day / Next 4 / Week window shows at once. */
export const HOURS_IN_VIEW = 16;
/** However short or tall the window, an hour is no shorter than this (a 30-minute block keeps a line of text)… */
export const MIN_HOUR_PX = 28;
/** …and no taller than this. */
export const MAX_HOUR_PX = 96;

/**
 * An hour's height so that `HOURS_IN_VIEW` hours fill the calendar's window
 * (`viewport` px tall; null before it is measured): whole pixels, within
 * `MIN_HOUR_PX`–`MAX_HOUR_PX`. A window too short for 16 hours at the least
 * height shows fewer; the rest of the day is a scroll away either way.
 */
export function fitHourPx(viewport: number | null): number {
  if (viewport === null || !(viewport > 0)) return HOUR_PX;
  return clamp(Math.floor(viewport / HOURS_IN_VIEW), MIN_HOUR_PX, MAX_HOUR_PX);
}
/** The least a row's scrolling window onto the day is, however short the screen. */
export const MIN_VIEW_PX = 220;

/**
 * How tall each row's window onto the day is, so the whole calendar fits the
 * screen without the page scrolling: `avail` px from the calendar's top to the
 * bottom of the screen, `rows` grids, `chrome` px of everything in them that
 * does not scroll (day headers, borders, the gaps between rows). Never taller
 * than the whole day (`full`), never shorter than `MIN_VIEW_PX`; whole pixels.
 */
export function fitViewportPx(avail: number, rows: number, chrome: number, full: number): number {
  if (!(avail > 0) || rows < 1) return full;
  return clamp(Math.floor((avail - chrome) / rows), Math.min(MIN_VIEW_PX, full), full);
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

/**
 * How much of a focus session's pool fits in a block `height` px tall, a line a
 * task under its title and its time: `shown` names, then a line for the `more`
 * there are. Both 0 when there is no room for a line at all.
 */
export function focusLines(height: number, count: number): { shown: number; more: number } {
  const room = Math.floor((height - ITEM_CHROME_PX - 2 * ITEM_LINE_PX - ITEM_GAP_PX) / (ITEM_LINE_PX + ITEM_GAP_PX));
  if (room <= 0 || count <= 0) return { shown: 0, more: 0 };
  return count <= room ? { shown: count, more: 0 } : { shown: room - 1, more: count - room + 1 };
}