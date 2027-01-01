/**
 * "N more" and "Show fewer" on a Tasks group: the list's height glides, so the extra
 * rows are uncovered (or covered) from the bottom, fading, while everything under them
 * follows.
 *
 * Only what can be seen is animated: a group of a hundred rows would otherwise cross
 * the window in the first few milliseconds. And when "Show fewer" is pressed far down a
 * long group, the page scrolls back with it, so it ends on the group's first rows
 * rather than somewhere in the projects below.
 */
import { flushSync } from 'react-dom';

import { skipMotion } from './pageSwap';

const EASE = 'cubic-bezier(.4, 0, .2, 1)';
const MOVING = 'px-tl-rows--moving';

interface Run {
  opening: boolean;
  stop: () => void;
}

const running = new WeakMap<HTMLElement, Run>();
const anchorCount = new WeakMap<HTMLElement, number>();

/**
 * `flip` shows or hides the extra rows; `stays` says which rows are there without them
 * (by `data-flip-id`). Pressed again on the way, it turns round from where it is.
 */
export function revealRows(button: HTMLElement, open: boolean, flip: () => void, stays: ReadonlySet<string>): void {
  const list = button.parentElement?.querySelector<HTMLUListElement>(':scope > .px-tl-rows');
  if (!list || skipMotion() || typeof list.animate !== 'function') {
    flip();
    return;
  }
  const run = running.get(list);
  const from = list.getBoundingClientRect().height;
  run?.stop();

  // closing and pressed again: the rows are all still there, so just grow back
  const turnedBack = run !== undefined && !run.opening;
  // opening and pressed again: `open` is already true, so this is an ordinary close
  const opening = turnedBack || !open;
  // the app animates rows that arrive or leave a list (row-exit.ts); here the list itself
  // moves, so it is told to keep out. It looks after the change, hence the microtask.
  const change = () => {
    list.dataset.rowExit = 'off';
    flushSync(flip);
    queueMicrotask(() => delete list.dataset.rowExit);
  };
  if (opening && !turnedBack) change();

  const full = list.getBoundingClientRect().height;
  let short = full;
  if (!opening) {
    for (const row of list.children) {
      if (row instanceof HTMLElement && !stays.has(row.dataset.flipId ?? '')) short -= row.getBoundingClientRect().height;
    }
  }

  const scroller = list.closest<HTMLElement>('.px-content');
  const view = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
  const head = scroller?.querySelector('.px-tasks-top')?.getBoundingClientRect().bottom ?? view.top;
  const box = list.getBoundingClientRect();
  const seen = view.bottom - box.top + 40; // as far down as the window shows, and a little more

  const start = opening ? from : Math.max(short, Math.min(from, seen));
  const end = opening ? Math.max(from, Math.min(full, seen)) : short;
  const by = Math.abs(end - start);
  // closing from under the top bar: how far the page comes back with it
  const back = opening || !scroller ? 0 : Math.max(0, Math.min(head - box.top, start - end));
  const scrolled = scroller?.scrollTop ?? 0;

  if (by < 1) {
    if (!opening) change();
    return;
  }

  list.classList.add(MOVING);
  if (scroller) {
    const count = anchorCount.get(scroller) ?? 0;
    anchorCount.set(scroller, count + 1);
    scroller.style.overflowAnchor = 'none'; // the browser would hold a row below still
  }
  const timing: KeyframeAnimationOptions = { duration: Math.min(440, 220 + Math.sqrt(by) * 7), easing: EASE, fill: 'forwards' };
  const anim = list.animate([{ height: `${start}px` }, { height: `${end}px` }], timing);
  // the rows that come and go fade with it (those in the window: the rest are not seen)
  const fades: Animation[] = [];
  for (const row of list.children) {
    if (!(row instanceof HTMLElement) || stays.has(row.dataset.flipId ?? '')) continue;
    const at = row.getBoundingClientRect();
    if (at.bottom < view.top || at.top > view.bottom) continue;
    fades.push(row.animate([{ opacity: opening ? 0 : 1 }, { opacity: opening ? 1 : 0 }], timing));
  }

  let frame = 0;
  let stopped = false;
  let follow = back > 0;
  const letGo = () => {
    follow = false; // the person is scrolling: the page is theirs
  };
  const scroll = () => {
    if (!follow || !scroller) return;
    const done = (start - list.getBoundingClientRect().height) / (start - end);
    scroller.scrollTop = scrolled - back * Math.min(1, Math.max(0, done));
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    scroller?.removeEventListener('wheel', letGo);
    scroller?.removeEventListener('touchstart', letGo);
    anim.onfinish = null;
    anim.oncancel = null;
    anim.cancel();
    for (const fade of fades) fade.cancel();
    list.classList.remove(MOVING);
    if (scroller) {
      const left = (anchorCount.get(scroller) ?? 1) - 1;
      if (left <= 0) {
        anchorCount.delete(scroller);
        scroller.style.overflowAnchor = '';
      } else {
        anchorCount.set(scroller, left);
      }
    }
    running.delete(list);
  };
  const tick = () => {
    if (stopped || !list.isConnected) {
      stop();
      return;
    }
    scroll();
    frame = requestAnimationFrame(tick);
  };
  if (follow) {
    scroller?.addEventListener('wheel', letGo, { passive: true });
    scroller?.addEventListener('touchstart', letGo, { passive: true });
    frame = requestAnimationFrame(tick);
  }

  anim.oncancel = () => stop();
  anim.onfinish = () => {
    // in one task, so nothing is painted between: the rows go, the height is its own again
    if (!opening) change();
    stop();
    if (follow && scroller) scroller.scrollTop = scrolled - back;
  };
  running.set(list, { opening, stop });
}
