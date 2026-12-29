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
 * new tab's height moves the scroll (`--px-tab-dy`). What the new tab shows
 * exactly as the old one did, in the same place, does not swap at all: it stays
 * on screen through the transition (steadySwap.ts). Where reduced
 * motion is asked for, or there is no `matchMedia` (jsdom), the update runs
 * immediately.
 */
import { useCallback, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';

import { useReadinessGate, type ReadinessGate } from '@prisms/ui';

import { settleForSwap, skipMotion } from './pageSwap';
import { keepSteady, releaseSteady, scanSteady, visibleBounds, visibleClip, type SteadyKeep } from './steadySwap';

interface ViewTransitionLike {
  finished: Promise<void>;
  ready?: Promise<void>;
}
type DocWithVT = Document & { startViewTransition?: (cb: () => void | Promise<void>) => ViewTransitionLike };

const NAME = 'px-tabpanel';
/** The companion's name: something outside the panel that comes and goes with the tab. */
const AUX_NAME = 'px-tabaux';
const ROOT_CLASS = 'px-vt-tab';
/** The holes kept elements leave in the outgoing snapshots, and the marks for an area that did not change (theme.css). */
const PANEL_HOLES_VAR = '--px-tab-holes';
const AUX_HOLES_VAR = '--px-aux-holes';
const PANEL_KEEP_CLASS = 'px-vt-panel-keep';
const AUX_KEEP_CLASS = 'px-vt-aux-keep';
/** Where the panel's snapshots may be drawn, and how far the outgoing one is put back (theme.css). */
const CLIP_VAR = '--px-tab-clip';
const DY_VAR = '--px-tab-dy';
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
    // what the new tab shows exactly as the old one did, in the same place, stays put (steadySwap.ts)
    const scan = scanSteady([
      { el: panel, holesVar: PANEL_HOLES_VAR, keepClass: PANEL_KEEP_CLASS, bounds: () => visibleBounds(panel) },
      companion && { el: companion, holesVar: AUX_HOLES_VAR, keepClass: AUX_KEEP_CLASS, bounds: () => visibleBounds(companion) },
    ]);
    let keep: SteadyKeep | null = null;
    panel.style.setProperty('view-transition-name', NAME);
    companion?.style.setProperty('view-transition-name', AUX_NAME);
    root.classList.add(ROOT_CLASS);
    const done = () => {
      // kept elements are this swap's alone: a newer swap scans afresh
      releaseSteady(keep);
      if (!isCurrent()) return;
      panel.style.removeProperty('view-transition-name');
      companion?.style.removeProperty('view-transition-name');
      root.classList.remove(ROOT_CLASS);
      root.style.removeProperty(CLIP_VAR);
      root.style.removeProperty(DY_VAR);
    };
    try {
      const transition = doc.startViewTransition(async () => {
          const topBefore = panel.getBoundingClientRect().top;
          flushSync(update);
          await settleForSwap(options?.gate, settleMaxMs, isCurrent, true);
          if (!isCurrent()) return;
          // both snapshots are drawn at the panel's new place, which a shorter tab
          // moves (the scroll has less room); put the outgoing one back where it was
          // (all of it measured before any of it is written)
          const dy = topBefore - panel.getBoundingClientRect().top;
          const clip = visibleClip(panel);
          keep = keepSteady(scan);
          root.style.setProperty(DY_VAR, `${dy}px`);
          root.style.setProperty(CLIP_VAR, clip);
        });
      // a newer swap skips this one: `ready` rejects then, and that is no error
      transition.ready?.catch(() => undefined);
      transition.finished.then(done, done);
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
