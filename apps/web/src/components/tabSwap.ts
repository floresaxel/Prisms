/**
 * A very quick blur out / blur in on the content a tab switch replaces — the
 * in-page tab bars and view switchers. (Moving to another screen has its own,
 * stronger swap: pageSwap.ts.)
 *
 * Built on the View Transitions API when available: the browser snapshots the
 * old panel, React commits the new tab synchronously (`flushSync`), and the
 * async callback waits briefly (`settleForSwap`) until incoming reads/layout
 * have settled before the browser captures the new snapshot — so CSS
 * (`.px-vt-tab` in theme.css) blurs out the old panel and blurs in an already
 * drawn new panel instead of streaming elements top-to-bottom. Where View
 * Transitions are unavailable (while motion is enabled), a CSS hold + blur-in
 * fallback waits on the same settle lifecycle.
 *
 * The panel gets its `view-transition-name` only for the length of the swap, so
 * two tabbed areas on one screen never claim the same name. A named panel's
 * snapshots are drawn over the whole page, free of the scroll box and the frozen
 * header that normally cut it off, so on a scrolled page they are held to what
 * those leave in view (`--px-tab-clip`) and the outgoing one stays put when the
 * new tab's height moves the scroll (`--px-tab-dy`). Where reduced
 * motion is asked for, or there is no `matchMedia` (jsdom), the update runs
 * immediately.
 */
import { useCallback, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';

import { useReadinessGate, type ReadinessGate } from '@prisms/ui';

import { settleForSwap, skipMotion } from './pageSwap';

interface ViewTransitionLike {
  finished: Promise<void>;
}
type DocWithVT = Document & { startViewTransition?: (cb: () => void | Promise<void>) => ViewTransitionLike };

const NAME = 'px-tabpanel';
/** The companion's name: something outside the panel that comes and goes with the tab. */
const AUX_NAME = 'px-tabaux';
const ROOT_CLASS = 'px-vt-tab';
/** Where the panel's snapshots may be drawn, and how far the outgoing one is put back (theme.css). */
const CLIP_VAR = '--px-tab-clip';
const DY_VAR = '--px-tab-dy';
/** A header frozen at the top of the scroll box, over the panel scrolling under it (Tasks). */
const FROZEN_TOP = '.px-tasks-top';
/** Longest a tab swap waits for incoming content to settle before blurring in anyway. */
export const TAB_SETTLE_MAX_MS = 280;
/** Matches `px-tab-in` in theme.css (plus slack), for the non-VT fallback. */
const TAB_IN_MS = 180;

let vtSeq = 0;
const panelSeq = new WeakMap<HTMLElement, number>();

export interface TabSwapOptions {
  /** Readiness gate scoped to the enclosing page/panel so blur-in waits for local reads. */
  gate?: ReadinessGate | null;
  /** Safety timeout (ms) for the post-commit settle wait. Defaults to `TAB_SETTLE_MAX_MS`. */
  settleMaxMs?: number;
  /**
   * An element outside the panel whose content changes with the tab — e.g. a
   * view toggle a tab portals into the tab row. It blurs out and in with the
   * panel instead of popping, since the rest of the page changes at once.
   */
  companion?: HTMLElement | null;
}

/**
 * The part of the page `panel` is allowed to show in, as a `clip-path` on its own
 * box: inside every box that clips or scrolls it, and under a frozen header. Sides
 * nothing cuts come out negative, leaving room for what overflows the panel (the
 * blur, a wider outgoing tab). `none` when nothing clips it.
 */
export function panelClip(panel: HTMLElement): string {
  let top = -Infinity;
  let left = -Infinity;
  let right = Infinity;
  let bottom = Infinity;
  for (let el = panel.parentElement; el && el !== document.body; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el);
    if (overflowX === 'visible' && overflowY === 'visible') continue;
    const box = el.getBoundingClientRect();
    top = Math.max(top, box.top);
    left = Math.max(left, box.left);
    right = Math.min(right, box.right);
    bottom = Math.min(bottom, box.bottom);
    const frozen = el.querySelector(FROZEN_TOP);
    if (frozen && !frozen.contains(panel)) top = Math.max(top, frozen.getBoundingClientRect().bottom);
  }
  if (top === -Infinity) return 'none';
  const p = panel.getBoundingClientRect();
  return `inset(${top - p.top}px ${p.right - right}px ${p.bottom - bottom}px ${left - p.left}px)`;
}

function playTabIn(panel: HTMLElement, owns: () => boolean): void {
  panel.classList.add('px-tab--in');
  const done = () => {
    if (owns()) panel.classList.remove('px-tab--in');
  };
  const onEnd = (e: AnimationEvent) => {
    if (e.target !== panel) return;
    panel.removeEventListener('animationend', onEnd);
    done();
  };
  panel.addEventListener('animationend', onEnd);
  window.setTimeout(() => {
    panel.removeEventListener('animationend', onEnd);
    done();
  }, TAB_IN_MS);
}

/** Run `update` (a tab change) with the blur swap on `panel`, waiting briefly for settled content. */
export function swapTab(panel: HTMLElement | null, update: () => void, options?: TabSwapOptions): void {
  if (!panel || skipMotion()) {
    update();
    return;
  }
  const settleMaxMs = options?.settleMaxMs ?? TAB_SETTLE_MAX_MS;
  const companion = options?.companion ?? null;
  const doc = document as DocWithVT;
  if (typeof doc.startViewTransition === 'function') {
    const seq = ++vtSeq;
    const isCurrent = () => seq === vtSeq;
    const root = document.documentElement;
    panel.style.setProperty('view-transition-name', NAME);
    companion?.style.setProperty('view-transition-name', AUX_NAME);
    root.classList.add(ROOT_CLASS);
    const done = () => {
      if (!isCurrent()) return;
      panel.style.removeProperty('view-transition-name');
      companion?.style.removeProperty('view-transition-name');
      root.classList.remove(ROOT_CLASS);
      root.style.removeProperty(CLIP_VAR);
      root.style.removeProperty(DY_VAR);
    };
    try {
      doc
        .startViewTransition(async () => {
          const topBefore = panel.getBoundingClientRect().top;
          flushSync(update);
          await settleForSwap(options?.gate, settleMaxMs, isCurrent, true);
          if (!isCurrent()) return;
          // both snapshots are drawn at the panel's new place, which a shorter tab
          // moves (the scroll has less room); put the outgoing one back where it was
          root.style.setProperty(DY_VAR, `${topBefore - panel.getBoundingClientRect().top}px`);
          root.style.setProperty(CLIP_VAR, panelClip(panel));
        })
        .finished.then(done, done);
    } catch {
      done();
      update();
    }
    return;
  }

  // Fallback where View Transitions are unavailable: hold blurred while the
  // incoming tab settles, then blur in.
  const seq = (panelSeq.get(panel) ?? 0) + 1;
  panelSeq.set(panel, seq);
  const isCurrent = () => panelSeq.get(panel) === seq;
  const held = companion ? [panel, companion] : [panel];
  for (const el of held) {
    el.classList.remove('px-tab--in');
    el.classList.add('px-tab--hold');
  }
  flushSync(update);
  void settleForSwap(options?.gate, settleMaxMs, isCurrent).then(() => {
    if (!isCurrent()) return;
    for (const el of held) {
      el.classList.remove('px-tab--hold');
      playTabIn(el, isCurrent);
    }
  });
}

/**
 * `[panelRef, swap]` — put `panelRef` on the element that holds the tab's
 * content (one that stays mounted across tabs), and route tab changes through
 * `swap(() => setTab(key))`. `companionRef` names an element outside the panel
 * that changes with the tab (see `TabSwapOptions.companion`).
 */
export function useTabSwap<T extends HTMLElement = HTMLDivElement>(
  companionRef?: RefObject<HTMLElement | null>,
): [RefObject<T | null>, (update: () => void) => void] {
  const ref = useRef<T | null>(null);
  const gate = useReadinessGate();
  const swap = useCallback(
    (update: () => void) => swapTab(ref.current, update, { gate, companion: companionRef?.current ?? null }),
    [gate, companionRef],
  );
  return [ref, swap];
}
