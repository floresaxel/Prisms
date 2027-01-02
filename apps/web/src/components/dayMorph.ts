/**
 * Between My Day and the Agenda, either way: today's side and the Agenda's sheet are the
 * same hours, so one grows or shrinks into the other instead of going out and coming back
 * with the page, and each task clocked in travels on its own from its tile on one to its
 * tile on the other.
 *
 * It rides on the page switch (pageSwap.ts), which runs as a View Transition. What travels
 * is named only for its length. A tile's ground and dashed edge are drawn by its box in the
 * transition (theme.css `.px-vt-day`), and its two snapshots, at their own size, carry only
 * the dot and the title: the tile changes size without its text being stretched. A snapshot
 * is cut by nothing, so a session longer than the hours on show is cut here to what of it
 * can be seen on either side.
 *
 * Into or out of a month there is no sheet of hours, and the page switches as any other.
 */
import type { Route } from '../screens';
import type { PageMorph } from './pageSwap';
import { visibleBounds } from './steadySwap';

/** theme.css `.px-vt-day`. */
const ROOT_CLASS = 'px-vt-day';
const SHEET = 'px-day-sheet';
const TILE = 'px-day-tile';
/** As in theme.css. */
const MOVE = { duration: 400, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'both' } as const;
const GONE = { duration: 112, easing: 'ease-in', fill: 'both' } as const;

interface Look {
  /** What of it can be seen, as a clip of its own box. */
  clipPath: string;
  backgroundColor: string;
  outlineColor: string;
}
interface Side {
  sheet: HTMLElement;
  /** The sessions on show, by id. */
  tiles: Map<string, { el: HTMLElement; look: Look }>;
}

/** The tile as it stands, or null when none of it can be seen. */
function lookOf(el: HTMLElement): Look | null {
  const r = el.getBoundingClientRect();
  const b = visibleBounds(el);
  const cut = [Math.max(b.top, 0) - r.top, r.right - Math.min(b.right, window.innerWidth), r.bottom - Math.min(b.bottom, window.innerHeight), Math.max(b.left, 0) - r.left].map((n) => Math.max(0, n));
  if (r.width - cut[1]! - cut[3]! < 1 || r.height - cut[0]! - cut[2]! < 1) return null;
  const cs = getComputedStyle(el);
  return { clipPath: `inset(${cut.map((n) => `${n}px`).join(' ')})`, backgroundColor: cs.backgroundColor, outlineColor: cs.borderTopColor };
}

/** Today's side of My Day or the Agenda's hours, whichever `page` holds. */
function sideOf(page: HTMLElement): Side | null {
  const pane = page.querySelector<HTMLElement>('.px-dy-pane--day');
  const cal = page.querySelector<HTMLElement>('.px-agenda-cal');
  const sheet = pane ?? (cal?.querySelector('.px-cal-days') ? cal : null);
  if (!sheet) return null;
  const tiles: Side['tiles'] = new Map();
  // folded, the side has its strip on show, not its hours
  const root = pane ? pane.querySelector(pane.hasAttribute('data-shut') ? '.px-dy-rail' : '.px-dy-pane-in') : sheet;
  root?.querySelectorAll<HTMLElement>('[data-session]').forEach((el) => {
    const id = el.dataset.session!;
    const look = tiles.has(id) ? null : lookOf(el);
    if (look) tiles.set(id, { el, look });
  });
  return { sheet, tiles };
}

const nameOf = (id: string): string => `${TILE}-${id}`;

function wear(side: Side, ids: Iterable<string>): void {
  side.sheet.style.setProperty('view-transition-name', SHEET);
  for (const id of ids) {
    const { el } = side.tiles.get(id)!;
    el.style.setProperty('view-transition-name', nameOf(id));
    el.style.setProperty('view-transition-class', TILE);
    el.setAttribute('data-travels', '');
  }
}
function takeOff(side: Side): void {
  side.sheet.style.removeProperty('view-transition-name');
  for (const { el } of side.tiles.values()) {
    el.style.removeProperty('view-transition-name');
    el.style.removeProperty('view-transition-class');
    el.removeAttribute('data-travels');
  }
}

/** The latest switch of the two. One cut short by going straight back leaves everything to it: what came in on the one goes out on the other. */
let seq = 0;

/** What travels when `from` gives way to `to`; null between any other two screens. */
export function dayMorph(from: Route, to: Route): PageMorph | null {
  if (!(from === '/' && to === '/agenda') && !(from === '/agenda' && to === '/')) return null;
  const mine = ++seq;
  const html = document.documentElement;
  let old: Side | null = null;
  let next: Side | null = null;
  const played: Animation[] = [];
  return {
    before(page) {
      old = sideOf(page);
      if (!old) return;
      html.classList.add(ROOT_CLASS);
      wear(old, old.tiles.keys());
    },
    after(page) {
      if (!old) return;
      takeOff(old);
      next = sideOf(page);
      if (next) wear(next, [...next.tiles.keys()].filter((id) => old!.tiles.has(id)));
    },
    ready() {
      if (!old) return;
      const play = (name: string, frames: Keyframe[], timing: KeyframeAnimationOptions) => played.push(html.animate(frames, { ...timing, pseudoElement: `::view-transition-group(${name})` }));
      if (!next) play(SHEET, [{ opacity: 1 }, { opacity: 0 }], GONE);
      for (const [id, { look }] of old.tiles) {
        const to = next?.tiles.get(id);
        // with nowhere to go, it goes with its page
        if (to) play(nameOf(id), [{ ...look }, { ...to.look }], MOVE);
        else play(nameOf(id), [{ ...look, opacity: 1 }, { ...look, opacity: 0 }], GONE);
      }
    },
    done() {
      // they fill to the end, and would be there still for the next box of the same name
      for (const a of played) a.cancel();
      if (mine !== seq) return;
      if (old) takeOff(old);
      if (next) takeOff(next);
      html.classList.remove(ROOT_CLASS);
    },
  };
}
