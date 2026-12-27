/**
 * A habit's sheet opening and closing beside the board, as ONE movement.
 *
 * The sheet takes its room from the board, and the board reflows for it: fewer
 * columns, a smaller map, other rows. Easing the sheet's real width re-laid the
 * whole page out on every frame of the slide, with tiles and cards hopping between
 * columns on the way. So the layout changes once, unseen, and the browser glides
 * between the two states (View Transitions, as the Agenda's month unfold does):
 * every tile, card and heading travels from its old box to its new one while the
 * sheet slides in from, or out to, the right. Nothing is stretched — a box shows
 * more or less of what is in it (theme.css `.px-vt-habit`).
 *
 * Without View Transitions, or with reduced motion, it switches at once.
 */
import { flushSync } from 'react-dom';

import { remeasureMaps } from './HabitMap';
import { skipMotion } from './pageSwap';
import { visibleBounds } from './steadySwap';

type DocWithVT = Document & {
  startViewTransition?: (cb: () => void | Promise<void>) => { finished: Promise<void>; ready?: Promise<void> };
};

const ROOT_CLASS = 'px-vt-habit';
/** Once laid out anew: the cards leave drawing their edges to the gliding boxes. */
const GLIDE_CLASS = 'px-vt-habit--glide';
const CLIP_VAR = '--px-habit-clip';
/** What travels: the tiles, the consistency card, the section heads and every card. */
const PARTS = '.px-hb-tile, .px-hb-cons-card, .px-hb-sec, .px-hb-grid > li';

let seq = 0;

/** Is any of `el` in the window (or just outside it)? What is far off is not worth a snapshot. */
function near(el: HTMLElement): boolean {
  const b = el.getBoundingClientRect();
  return b.bottom > -200 && b.top < window.innerHeight + 200;
}

/** `update` changes whether the sheet is open; `settle` runs once it is laid out, before anything is seen. */
export function habitSheetSwap(body: HTMLElement | null, update: () => void, settle: () => void): void {
  const doc = document as DocWithVT;
  if (!body || skipMotion() || typeof doc.startViewTransition !== 'function') {
    flushSync(update);
    settle();
    return;
  }
  const mine = ++seq;
  const root = document.documentElement;
  const parts = () => Array.from(body.querySelectorAll<HTMLElement>(PARTS));
  const sheet = body.querySelector<HTMLElement>('.px-hb-sheet-in');
  const name = (el: HTMLElement, i: number) => {
    el.style.setProperty('view-transition-name', `px-hb-${i}`);
    el.style.setProperty('view-transition-class', el.matches('.px-hb-card--sel') ? 'px-hb-box px-hb-box-sel' : el.matches('.px-card') ? 'px-hb-box' : 'px-hb-part');
  };
  const nameSheet = () => {
    // closed, it has no room of its own and is not there to be pictured
    if (sheet && sheet.parentElement!.offsetWidth > 0) sheet.style.setProperty('view-transition-name', 'px-hb-sheet');
    else sheet?.style.removeProperty('view-transition-name');
  };
  const done = () => {
    if (mine !== seq) return; // cut short by the next one, which has named them again
    for (const el of parts()) {
      el.style.removeProperty('view-transition-name');
      el.style.removeProperty('view-transition-class');
    }
    sheet?.style.removeProperty('view-transition-name');
    root.classList.remove(ROOT_CLASS, GLIDE_CLASS);
    root.style.removeProperty(CLIP_VAR);
  };

  parts().forEach((el, i) => {
    if (near(el)) name(el, i);
  });
  nameSheet();
  // the pictures are drawn over the whole window: keep them inside the page's own scroll box
  const b = visibleBounds(body);
  if (Number.isFinite(b.top)) root.style.setProperty(CLIP_VAR, `inset(${b.top}px ${window.innerWidth - b.right}px ${window.innerHeight - b.bottom}px ${b.left}px)`);
  root.classList.remove(GLIDE_CLASS);
  root.classList.add(ROOT_CLASS);
  try {
    const transition = doc.startViewTransition(() => {
      flushSync(update);
      remeasureMaps();
      settle();
      parts().forEach((el, i) => {
        if (near(el)) name(el, i);
      });
      nameSheet();
      root.classList.add(GLIDE_CLASS);
    });
    transition.ready?.catch(() => undefined);
    transition.finished.then(done, done);
  } catch {
    done();
    flushSync(update);
    settle();
  }
}