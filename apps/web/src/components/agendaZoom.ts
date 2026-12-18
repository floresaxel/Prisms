/**
 * The Agenda's zoom between its time grid (Day · 4 days · Week) and the month.
 *
 * Into the month it zooms OUT: the grid shrinks away toward the row of the month
 * its days sit in, while the month settles in from a little larger around that
 * same row — so the week reads as having become one line of the month. Out of the
 * month it zooms IN, the other way round: the month swells around the days about
 * to open (a week's row, a single day's cell) and the grid grows into place.
 *
 * Built on the View Transitions API, as the tab swap is (tabSwap.ts): only the
 * calendar is captured (`px-ag-cal`), the rest of the page stays live, and
 * `.px-vt-zoom` in theme.css plays the two snapshots about the focus point set
 * here (`--px-zoom-o`). Without View Transitions only the incoming view zooms in
 * (`.px-ag-zoom--out` / `--in` on the calendar). Reduced motion, or no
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
const ORIGIN_VAR = '--px-zoom-o';
/** Matches the incoming zoom in theme.css (plus slack), for when animationend never comes. */
const ZOOM_IN_MS = 380;

let seq = 0;

/**
 * Where `dates` sit in the month drawn inside `cal`, as a transform origin for
 * the calendar's box ("40% 63%"): the middle of the cells they cover. Null when
 * none of them is in the month on screen.
 */
export function monthFocus(cal: HTMLElement, dates: readonly string[]): string | null {
  const box = cal.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  for (const d of dates) {
    const cell = cal.querySelector<HTMLElement>(`.px-ag-mc[data-date="${d}"]`);
    if (!cell) continue;
    const c = cell.getBoundingClientRect();
    l = Math.min(l, c.left);
    t = Math.min(t, c.top);
    r = Math.max(r, c.right);
    b = Math.max(b, c.bottom);
  }
  if (!Number.isFinite(l)) return null;
  const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
  return `${pct(((l + r) / 2 - box.left) / box.width)} ${pct(((t + b) / 2 - box.top) / box.height)}`;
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
    const done = () => {
      if (!isCurrent()) return;
      cal.style.removeProperty('view-transition-name');
      root.classList.remove(ROOT_CLASS, `${ROOT_CLASS}--out`, `${ROOT_CLASS}--in`);
      root.style.removeProperty(ORIGIN_VAR);
    };
    cal.style.setProperty('view-transition-name', NAME);
    root.classList.remove(`${ROOT_CLASS}--out`, `${ROOT_CLASS}--in`);
    root.classList.add(ROOT_CLASS, `${ROOT_CLASS}--${dir}`);
    try {
      const transition = doc.startViewTransition(async () => {
        flushSync(update);
        // zooming out arrives at the month: measure it now it is drawn
        const focus = dir === 'out' ? monthFocus(cal, dates) : before;
        root.style.setProperty(ORIGIN_VAR, focus ?? '50% 50%');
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
  const focus = dir === 'out' ? monthFocus(cal, dates) : before;
  cal.style.setProperty(ORIGIN_VAR, focus ?? '50% 50%');
  cal.classList.remove('px-ag-zoom--out', 'px-ag-zoom--in');
  void cal.offsetWidth; // restart the animation on a quick second switch
  cal.classList.add(`px-ag-zoom--${dir}`);
  window.setTimeout(() => {
    if (!isCurrent()) return;
    cal.classList.remove('px-ag-zoom--out', 'px-ag-zoom--in');
    cal.style.removeProperty(ORIGIN_VAR);
  }, ZOOM_IN_MS);
}
