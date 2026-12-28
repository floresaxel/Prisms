/**
 * Where the running-timer tab sits in the top bar: in the MIDDLE of the window when
 * there is room, and otherwise as close to the middle as it can get without
 * touching what is either side of it — the page's title row on the left, the
 * page's controls + clock + sync on the right. It never sits on top of either.
 *
 * When even the gap between the page title and the controls is too narrow for
 * the whole tab, the tab gives up width in steps (`fitTab`): first the task's
 * name shortens (down to nothing), then "Clock out" becomes just its icon.
 *
 * Pure, so the rules can be tested on their own; Layout's `useTabPlacement`
 * feeds them measurements and writes the result as CSS variables (the tab
 * glides between positions on a transition).
 */
export interface TabFit {
  /** The bar's inner box: its left padding edge and its right padding edge, px from the bar's left. */
  start: number;
  end: number;
  /** Where the left content ends at its natural width, px from the bar's left. */
  leftEnd: number;
  /** Where the part of the left content that always stays (the page's title) ends. */
  leftMin: number;
  /** Where the right-hand group starts, px from the bar's left. */
  rightStart: number;
  /** The tab's width. */
  tab: number;
  /** The space kept clear either side of the tab. */
  gap: number;
  /**
   * The point the tab centres on, px from the bar's left: the window's middle (Layout passes it;
   * the bar starts after the sidebar, so its own middle sits right of where the eye puts the centre).
   * Defaults to the middle of `start`..`end`.
   */
  middle?: number;
}

export interface TabPlace {
  /** The tab's left edge, px from the bar's left. */
  x: number;
  /** The widest the left content may be (px, from `start`) so it stops short of the tab; it truncates past this. */
  leftMax: number;
}

export function placeTab({ start, end, leftEnd, leftMin, rightStart, tab, gap, middle = (start + end) / 2 }: TabFit): TabPlace {
  const centre = middle - tab / 2;
  const lo = leftEnd + gap; // clear of the whole title row
  const hi = rightStart - gap - tab; // clear of the controls
  // room on both sides: as near the middle as the two limits allow. No room: the
  // controls are fixed, so the tab keeps clear of them and the title row's
  // information gives way — but never the page's title itself.
  const x = lo <= hi ? Math.min(Math.max(centre, lo), hi) : Math.max(hi, leftMin + gap, start);
  return { x, leftMax: Math.max(0, x - gap - start) };
}

export interface TabParts {
  /** The room there is for the tab: between the page's title and the controls, less a gap each side. */
  room: number;
  /** The tab's width with everything showing. */
  natural: number;
  /** The task name's width with nothing cut. */
  task: number;
  /** How much narrower "Clock out" is as just its icon. */
  stopSaving: number;
}

export interface TabSize {
  /** How wide the task's name may be, px; `null` = no limit. */
  taskMax: number | null;
  /** "Clock out" shows only its icon. */
  tight: boolean;
  /** The tab's width once so cut. */
  width: number;
}

/** Less of the task's name than this says nothing ("D"), so it goes altogether. */
const NAME_MIN_PX = 30;

export function fitTab({ room, natural, task, stopSaving }: TabParts): TabSize {
  if (natural <= room) return { taskMax: null, tight: false, width: natural };
  const over = natural - room;
  if (task - over >= NAME_MIN_PX) return { taskMax: Math.floor(task - over), tight: false, width: room };
  return { taskMax: 0, tight: true, width: natural - task - stopSaving };
}
