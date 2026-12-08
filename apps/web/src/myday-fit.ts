/**
 * How My Day sizes its scrollable task lists (`worklist` and `done-list`) and
 * right rail so the entire screen fits the viewport without outer page
 * scrolling when side-by-side (`!stacked`).
 *
 * Pure layout math, testable without a browser (like `agenda-layout.ts` and
 * `agenda-fit.ts`).
 */

/** How long list height transitions and Done today fold/unfold take (matches ScrollRows SWAP_GROW_MS). */
export const MYDAY_RESIZE_MS = 280;
export const MYDAY_RESIZE_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

/** Share of remaining list room given to Available/main list when Done today is also open and both exceed their shares. */
export const MYDAY_WORK_SHARE = 0.6;

/** Minimum readable row counts when the viewport or remaining room is very tight. */
export const MYDAY_WORK_MIN_ROWS = 3;
export const MYDAY_DONE_MIN_ROWS = 2;

/** Minimum height (px) for the right rail so an absurdly short window never crushes it to zero. */
export const MYDAY_RAIL_MIN_PX = 220;

/** Fallback two-line row height (px) before DOM rows can be measured (or in jsdom). */
export const MYDAY_DEFAULT_ROW_PX = 54;

export interface MyDayFitInput {
  /**
   * Available height (px) from the top of `.px-day-cols` to the bottom of
   * `.px-content`'s inner area (`<= 0` means unmeasured / stacked → no fit).
   */
  availPx: number;
  /**
   * Height (px) of all non-list chrome in `.px-day-left` (run cards, split note,
   * break card, headers, capture bar, captured-today section, Done today header,
   * plus the 2px borders of open list cards).
   */
  chromePx: number;
  /** Natural unclamped height (px) of the main worklist `<ul>` (`scrollHeight`). */
  workNaturalPx: number;
  /** Minimum readable height (px) for the main worklist when enough rows exist. */
  workMinPx: number;
  /** Whether the "Done today" list is currently expanded. */
  doneOpen: boolean;
  /** Natural unclamped height (px) of the Done today `<ul>` (`scrollHeight`). */
  doneNaturalPx: number;
  /** Minimum readable height (px) for Done today when open and enough rows exist. */
  doneMinPx: number;
}

export interface MyDayFitResult {
  workMaxPx: number;
  doneMaxPx: number | null;
  railMaxPx: number;
}

/**
 * Budget remaining viewport height across `worklist` (and `done-list` when
 * expanded), plus the right rail's ceiling.
 *
 * When Done today is open, whichever list needs less than its share yields its
 * unused height to the other ("water-filling"), so short lists never waste space
 * and long lists split the room cleanly without outer page scrolling.
 */
export function fitMyDayLists(input: MyDayFitInput): MyDayFitResult | null {
  const { availPx, chromePx, workNaturalPx, workMinPx, doneOpen, doneNaturalPx, doneMinPx } = input;
  if (!(availPx > 0) || !Number.isFinite(availPx)) return null;

  const railMaxPx = Math.max(MYDAY_RAIL_MIN_PX, Math.floor(availPx));
  const room = Math.max(0, Math.floor(availPx - Math.max(0, chromePx)));
  const workNat = Math.max(0, Math.ceil(workNaturalPx));
  const workFloor = Math.min(workNat, Math.max(0, Math.round(workMinPx)));

  if (!doneOpen) {
    return {
      workMaxPx: Math.max(workFloor, room),
      doneMaxPx: null,
      railMaxPx,
    };
  }

  const doneNat = Math.max(0, Math.ceil(doneNaturalPx));
  const doneFloor = Math.min(doneNat, Math.max(0, Math.round(doneMinPx)));

  if (room <= workFloor + doneFloor) {
    return {
      workMaxPx: workFloor,
      doneMaxPx: doneFloor,
      railMaxPx,
    };
  }

  // Both lists fit completely inside `room`: leave room for a row to enter either
  // list smoothly without triggering a card-height clamp jump.
  if (workNat + doneNat <= room) {
    return {
      workMaxPx: Math.max(workFloor, room - doneNat),
      doneMaxPx: Math.max(doneFloor, room - workNat),
      railMaxPx,
    };
  }

  const idealWork = Math.round(room * MYDAY_WORK_SHARE);
  const idealDone = room - idealWork;

  if (workNat <= idealWork) {
    const workMaxPx = Math.max(workFloor, workNat);
    return {
      workMaxPx,
      doneMaxPx: Math.max(doneFloor, room - workMaxPx),
      railMaxPx,
    };
  }

  if (doneNat <= idealDone) {
    const doneMaxPx = Math.max(doneFloor, doneNat);
    return {
      workMaxPx: Math.max(workFloor, room - doneMaxPx),
      doneMaxPx,
      railMaxPx,
    };
  }

  let workMaxPx = Math.max(workFloor, idealWork);
  const doneMaxPx = Math.max(doneFloor, room - workMaxPx);
  if (doneMaxPx === doneFloor && workMaxPx + doneMaxPx > room) {
    workMaxPx = Math.max(workFloor, room - doneFloor);
  }
  return { workMaxPx, doneMaxPx, railMaxPx };
}
