/**
 * The Agenda's zoom between its time grid (Day · 4 days · Week) and the month.
 *
 * Into the month it zooms OUT: the grid shrinks onto the very cells its days
 * take in the month — a week onto its row, four days onto their four cells, a
 * day onto its own — while the month settles in from larger around them. Out of
 * the month it zooms IN, the other way round: the month swells around the days
 * about to open and the grid grows out of their cells to the whole sheet.
 *
 * The days' numbers travel on their own: each day number in the grid's header
 * and the same day's number in the month cell share a view-transition name for
 * the length of the swap, so the browser carries the header's row of numbers
 * down to the month's row (into the month) and back up into the header (out of
 * it), each number to its own cell.
 *
 * Built on the View Transitions API, as the tab swap is (tabSwap.ts): only the
 * calendar (`px-ag-cal`) and those numbers are captured, the rest of the page
 * stays live, and `.px-vt-zoom` in theme.css plays them, from the geometry set
 * here (`--px-zoom-*`). Without View Transitions only the incoming view zooms
 * in (`.px-ag-zoom--out` / `--in` on the calendar). Reduced motion, or no
 * `matchMedia` (jsdom), switches at once.
 */
import { flushSync } from 'react-dom';

import { skipMotion } from './pageSwap';

type DocWithVT = Document & {
  startViewTransition?: (cb: () => void | Promise<void>) => { finished: Promise<void>; ready?: Promise<void> };
};

export type ZoomDir = 'out' | 'in';

const NAME = 'px-ag-cal';
const ROOT_CLASS = 'px-vt-zoom';
/** The day numbers' shared transition class (theme.css times their flight). */
const NUMBER_CLASS = 'px-ag-n';
/** Matches the incoming zoom in theme.css (plus slack), for when animationend never comes. */
const ZOOM_IN_MS = 380;
/** The most the month is scaled by at the start (in) or end (out) of the zoom: past this it only blurs by. */
const MAX_MONTH_SCALE = 1.9;

let seq = 0;

/** The zoom's geometry, as the CSS custom properties theme.css reads. */
export interface ZoomGeometry {
  /** The point that stays put: where the days' cells and the whole sheet line up ("40% 63%"). */
  origin: string;
  /** The grid's scale onto the days' cells (horizontal, vertical). */
  sx: number;
  sy: number;
  /** The month's scale at the far end of the zoom: uniform, held to `MAX_MONTH_SCALE`. */
  k: number;
}

const DEFAULT_GEOMETRY: ZoomGeometry = { origin: '50% 50%', sx: 0.62, sy: 0.62, k: 1.32 };

/**
 * Where `dates` sit in the month drawn inside `cal`: the box their cells cover
 * (in the month row holding most of them, when they run over two), as the
 * zoom onto it. The grid maps onto that box by scaling about one fixed
 * point — per axis, where the box and the sheet divide the same way — and the
 * month scales about the same point, so both move toward the same place. Null
 * when none of the days is in the month on screen.
 */
export function monthFocus(cal: HTMLElement, dates: readonly string[]): ZoomGeometry | null {
  const box = cal.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  // the days' cells, by the month row they sit in: four days can run over a
  // week's end (Fri–Mon), and the zoom goes for the row holding most of them,
  // not the whole width of both rows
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
  const l = Math.min(...cells.map((c) => c.left));
  const t = Math.min(...cells.map((c) => c.top));
  const r = Math.max(...cells.map((c) => c.right));
  const b = Math.max(...cells.map((c) => c.bottom));
  const axis = (start: number, size: number, from: number, whole: number) => {
    const s = Math.min(1, size / whole);
    const offset = start - from;
    // the fixed point of x -> offset + s * x; a box as wide as the sheet has none: its middle
    const fixed = s > 0.99 ? offset + size / 2 : offset / (1 - s);
    return { s, at: Math.round((fixed / whole) * 1000) / 10 };
  };
  const x = axis(l, r - l, box.left, box.width);
  const y = axis(t, b - t, box.top, box.height);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return {
    origin: `${x.at}% ${y.at}%`,
    sx: round(x.s),
    sy: round(y.s),
    k: round(Math.min(MAX_MONTH_SCALE, 1 / Math.min(x.s, y.s))),
  };
}

function setGeometry(el: HTMLElement, g: ZoomGeometry | null): void {
  const v = g ?? DEFAULT_GEOMETRY;
  el.style.setProperty('--px-zoom-o', v.origin);
  el.style.setProperty('--px-zoom-sx', String(v.sx));
  el.style.setProperty('--px-zoom-sy', String(v.sy));
  el.style.setProperty('--px-zoom-k', String(v.k));
}
function clearGeometry(el: HTMLElement): void {
  for (const p of ['--px-zoom-o', '--px-zoom-sx', '--px-zoom-sy', '--px-zoom-k']) el.style.removeProperty(p);
}

/** Each day's number, in whichever view `cal` holds now: the grid's header, or the month's cell. */
function dayNumbers(cal: HTMLElement, dates: readonly string[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const d of dates) {
    // the first only: a name may be worn once (a page mid-slide can show a day twice)
    const el = cal.querySelector<HTMLElement>(`.px-cal-col-head[data-date="${d}"] .px-cal-dn, .px-ag-mc[data-date="${d}"] .px-ag-mc-n`);
    if (el) out.push(el);
  }
  return out;
}

/** Name the days' numbers so the transition carries each to its counterpart; returns the undo. */
function nameNumbers(cal: HTMLElement, dates: readonly string[]): () => void {
  const els = dayNumbers(cal, dates);
  els.forEach((el) => {
    const date = el.closest<HTMLElement>('[data-date]')?.dataset.date ?? '';
    el.style.setProperty('view-transition-name', `px-ag-n-${date}`);
    el.style.setProperty('view-transition-class', NUMBER_CLASS);
  });
  return () =>
    els.forEach((el) => {
      el.style.removeProperty('view-transition-name');
      el.style.removeProperty('view-transition-class');
    });
}

/**
 * Run `update` (the view change) as a zoom on `cal`. `dates` are the grid's days:
 * the ones shown now when zooming out, the ones about to show when zooming in —
 * the month is measured for them while it is on screen.
 */
export function zoomSwap(cal: HTMLElement | null, dir: ZoomDir, dates: readonly string[], update: () => void): void {
  if (!cal || skipMotion()) {
    update();
    return;
  }
  const mine = ++seq;
  const isCurrent = () => mine === seq;
  const root = document.documentElement;
  // zooming in leaves the month: measure it while it is still here
  const before = dir === 'in' ? monthFocus(cal, dates) : null;
  const doc = document as DocWithVT;

  if (typeof doc.startViewTransition === 'function') {
    let unnameOld = nameNumbers(cal, dates);
    let unnameNew = () => {};
    const done = () => {
      unnameOld();
      unnameNew();
      if (!isCurrent()) return;
      cal.style.removeProperty('view-transition-name');
      root.classList.remove(ROOT_CLASS, `${ROOT_CLASS}--out`, `${ROOT_CLASS}--in`);
      clearGeometry(root);
    };
    cal.style.setProperty('view-transition-name', NAME);
    root.classList.remove(`${ROOT_CLASS}--out`, `${ROOT_CLASS}--in`);
    root.classList.add(ROOT_CLASS, `${ROOT_CLASS}--${dir}`);
    try {
      const transition = doc.startViewTransition(async () => {
        flushSync(update);
        // the old numbers are gone with the old view; the new view's take their names
        unnameOld();
        unnameOld = () => {};
        unnameNew = nameNumbers(cal, dates);
        // zooming out arrives at the month: measure it now it is drawn
        setGeometry(root, dir === 'out' ? monthFocus(cal, dates) : before);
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

  // no View Transitions: the incoming view zooms in alone
  flushSync(update);
  setGeometry(cal, dir === 'out' ? monthFocus(cal, dates) : before);
  cal.classList.remove('px-ag-zoom--out', 'px-ag-zoom--in');
  void cal.offsetWidth; // restart the animation on a quick second switch
  cal.classList.add(`px-ag-zoom--${dir}`);
  window.setTimeout(() => {
    if (!isCurrent()) return;
    cal.classList.remove('px-ag-zoom--out', 'px-ag-zoom--in');
    clearGeometry(cal);
  }, ZOOM_IN_MS);
}
