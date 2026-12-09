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
 * two tabbed areas on one screen never claim the same name. Where reduced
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
    };
    try {
      doc
        .startViewTransition(async () => {
          flushSync(update);
          await settleForSwap(options?.gate, settleMaxMs, isCurrent);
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
