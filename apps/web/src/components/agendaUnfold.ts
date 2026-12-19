/**
 * The Agenda's switch between its time grid (Day · 4 days · Week) and the month:
 * an unfold, not a zoom. Nothing is scaled — everything stays the size it is
 * drawn at — and what changes is how much of each view shows.
 *
 * Into the month the month UNFOLDS out of the cells the grid's days take in it —
 * a week's row, four days' cells (the row holding most of them when they run
 * over two), one day's cell — opening up and down (and sideways) to the whole
 * sheet, while the grid folds shut onto that same band and fades. Out of the
 * month it is the other way round: the month folds shut onto the days about to
 * open, and the grid unfolds out of them.
 *
 * The days' numbers travel on their own: each day number in the grid's header
 * and the same day's number in the month cell share a view-transition name for
 * the length of the swap, so the browser carries the header's row of numbers
 * down to the month's row (into the month) and back up into the header (out of
 * it), each number to its own cell.
 *
 * The weekday names stay in the header. Each name over the grid's days and the
 * same name in the month's weekday row share a name too, so the header never
 * goes blank while the sheet folds: the names glide from the grid's centred
 * column heads to the month's row and back, both along the top of the sheet.
 *
 * The calendar's sheet holds still through it all: its white, its outline and
 * its corners stay where they are (`--frame`), and only what is drawn on it
 * folds and unfolds — so the calendar never looks as if it shrank to the band.
 * A view drawn as two sheets (the stacked two-row grid of a narrow window) has
 * no one frame to hold, and folds as it is.
 *
 * Built on the View Transitions API, as the tab swap is (tabSwap.ts): only the
 * calendar (`px-ag-cal`), those numbers and the weekday names are captured, the rest of the page
 * stays live, and `.px-vt-unfold` in theme.css plays them from the band set here
 * (`--px-fold-inset`). Without View Transitions only the incoming view unfolds
 * (`.px-ag-unfold` on the calendar). Reduced motion, or no `matchMedia` (jsdom),
 * switches at once.
 */
import { flushSync } from 'react-dom';

import { skipMotion } from './pageSwap';

type DocWithVT = Document & {
  startViewTransition?: (cb: () => void | Promise<void>) => { finished: Promise<void>; ready?: Promise<void> };
};

/** Into the month (`out`, the wider view) or out of it (`in`). */
export type UnfoldDir = 'out' | 'in';

const NAME = 'px-ag-cal';
const ROOT_CLASS = 'px-vt-unfold';
/** The day numbers' shared transition class (theme.css times their flight). */
const NUMBER_CLASS = 'px-ag-n';
/** The weekday names' shared transition class (theme.css times their glide). */
const WEEKDAY_CLASS = 'px-ag-w';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const INSET_VAR = '--px-fold-inset';
/** Matches the incoming unfold in theme.css (plus slack), for when animationend never comes. */
const UNFOLD_MS = 460;
/** With no cells to go by: a band across the middle. */
const DEFAULT_INSET = '40% 0% 40% 0%';

let seq = 0;

/** Whether the view in `cal` is drawn as one sheet (the month, or a one-row grid): one frame to hold still. */
function oneSheet(cal: HTMLElement): boolean {
  return cal.querySelectorAll('.px-cal-grid').length <= 1;
}

/**
 * The band `dates` take in the month drawn inside `cal` — the box their cells
 * cover, in the month row holding most of them when they run over two — as the
 * insets of a CSS `inset()` from the calendar's edges ("40% 0% 40% 0%"). Null
 * when none of the days is in the month on screen.
 */
export function monthBand(cal: HTMLElement, dates: readonly string[]): string | null {
  const box = cal.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  // the days' cells, by the month row they sit in: four days can run over a
  // week's end (Fri–Mon), and the band is the row holding most of them, not
  // the whole width of both rows
  const rows = new Map<number, DOMRect[]>();
  for (const d of dates) {
    const cell = cal.querySelector<HTMLElement>(`.px-ag-mc[data-date="${d}"]`);
    if (!cell) continue;
    const c = cell.getBoundingClientRect();
    const key = Math.round(c.top);
    const row = rows.get(key);
    if (row) row.push(c);
    else rows.set(key, [c]);
  }
  let cells: DOMRect[] = [];
  for (const row of rows.values()) if (row.length > cells.length) cells = row;
  if (cells.length === 0) return null;
  const pct = (v: number, whole: number) => `${Math.max(0, Math.round((v / whole) * 1000) / 10)}%`;
  const top = pct(Math.min(...cells.map((c) => c.top)) - box.top, box.height);
  const right = pct(box.right - Math.max(...cells.map((c) => c.right)), box.width);
  const bottom = pct(box.bottom - Math.max(...cells.map((c) => c.bottom)), box.height);
  const left = pct(Math.min(...cells.map((c) => c.left)) - box.left, box.width);
  return `${top} ${right} ${bottom} ${left}`;
}

/** What travels on its own through a swap: the element, the name it wears, its class. */
interface Flyer {
  el: HTMLElement;
  name: string;
  cls: string;
}

/**
 * What flies, in whichever view `cal` holds now: each day's number (the grid's
 * header, or the month's cell) and each of its weekday names (over the grid's
 * column, or in the month's weekday row).
 */
function flyers(cal: HTMLElement, dates: readonly string[]): Flyer[] {
  const out: Flyer[] = [];
  const weekdays = new Set<string>();
  for (const d of dates) {
    // the first only: a name may be worn once (a page mid-slide can show a day twice)
    const n = cal.querySelector<HTMLElement>(`.px-cal-col-head[data-date="${d}"] .px-cal-dn, .px-ag-mc[data-date="${d}"] .px-ag-mc-n`);
    if (n) out.push({ el: n, name: `px-ag-n-${d}`, cls: NUMBER_CLASS });
    const wd = WEEKDAYS[new Date(`${d}T00:00:00Z`).getUTCDay()];
    if (!wd || weekdays.has(wd)) continue;
    const w = cal.querySelector<HTMLElement>(`.px-cal-col-head[data-date="${d}"] .px-cal-wd-t, .px-ag-mo-h [data-wd="${wd}"]`);
    if (!w) continue;
    weekdays.add(wd);
    out.push({ el: w, name: `px-ag-w-${wd}`, cls: WEEKDAY_CLASS });
  }
  return out;
}

/**
 * Which switch named each number (or weekday name) last. A switch that ends — finished, or cut
 * short by the next one — takes back only the names it still owns: the next
 * switch may already have named the same numbers (the month's 18th, say, after
 * a week ending on it), and stripping those would leave them out of its flight.
 */
const namedBy = new WeakMap<HTMLElement, number>();

/** Name the days' numbers and weekday names so the transition carries each to its counterpart; returns the undo. */
function nameFlyers(cal: HTMLElement, dates: readonly string[], owner: number): () => void {
  const fly = flyers(cal, dates);
  for (const { el, name, cls } of fly) {
    el.style.setProperty('view-transition-name', name);
    el.style.setProperty('view-transition-class', cls);
    namedBy.set(el, owner);
  }
  return () =>
    fly.forEach(({ el }) => {
      if (namedBy.get(el) !== owner) return;
      namedBy.delete(el);
      el.style.removeProperty('view-transition-name');
      el.style.removeProperty('view-transition-class');
    });
}

/**
 * Run `update` (the view change) as an unfold on `cal`. `dates` are the grid's
 * days: the ones shown now when going into the month, the ones about to show
 * when leaving it — the month is measured for them while it is on screen.
 */
export function unfoldSwap(cal: HTMLElement | null, dir: UnfoldDir, dates: readonly string[], update: () => void): void {
  if (!cal || skipMotion()) {
    update();
    return;
  }
  const mine = ++seq;
  const isCurrent = () => mine === seq;
  const root = document.documentElement;
  // leaving the month: measure it while it is still here
  const before = dir === 'in' ? monthBand(cal, dates) : null;
  const doc = document as DocWithVT;

  if (typeof doc.startViewTransition === 'function') {
    let unnameOld = nameFlyers(cal, dates, mine);
    let unnameNew = () => {};
    const done = () => {
      unnameOld();
      unnameNew();
      if (!isCurrent()) return;
      cal.style.removeProperty('view-transition-name');
      root.classList.remove(ROOT_CLASS, `${ROOT_CLASS}--out`, `${ROOT_CLASS}--in`, `${ROOT_CLASS}--frame`);
      root.style.removeProperty(INSET_VAR);
    };
    cal.style.setProperty('view-transition-name', NAME);
    root.classList.remove(`${ROOT_CLASS}--out`, `${ROOT_CLASS}--in`, `${ROOT_CLASS}--frame`);
    root.classList.add(ROOT_CLASS, `${ROOT_CLASS}--${dir}`);
    if (oneSheet(cal)) root.classList.add(`${ROOT_CLASS}--frame`);
    try {
      const transition = doc.startViewTransition(async () => {
        flushSync(update);
        // the frame holds only if the new view is one sheet as well
        if (!oneSheet(cal)) root.classList.remove(`${ROOT_CLASS}--frame`);
        // the old numbers are gone with the old view; the new view's take their names
        unnameOld();
        unnameOld = () => {};
        unnameNew = nameFlyers(cal, dates, mine);
        // going into the month: measure it now it is drawn
        root.style.setProperty(INSET_VAR, (dir === 'out' ? monthBand(cal, dates) : before) ?? DEFAULT_INSET);
        await new Promise<void>((r) => window.setTimeout(r, 0));
      });
      transition.ready?.catch(() => undefined);
      transition.finished.then(done, done);
    } catch {
      done();
      update();
    }
    return;
  }

  // no View Transitions: the incoming view unfolds alone
  flushSync(update);
  cal.style.setProperty(INSET_VAR, (dir === 'out' ? monthBand(cal, dates) : before) ?? DEFAULT_INSET);
  cal.classList.remove('px-ag-unfold', 'px-ag-unfold--frame');
  void cal.offsetWidth; // restart the animation on a quick second switch
  cal.classList.add('px-ag-unfold');
  if (oneSheet(cal)) cal.classList.add('px-ag-unfold--frame');
  window.setTimeout(() => {
    if (!isCurrent()) return;
    cal.classList.remove('px-ag-unfold', 'px-ag-unfold--frame');
    cal.style.removeProperty(INSET_VAR);
  }, UNFOLD_MS);
}
