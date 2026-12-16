/**
 * Moving between screens: the whole page area blurs out, the next screen's
 * chunk is made ready meanwhile, the new screen commits behind the blur while
 * its local reads and layout settle, and then it blurs in already drawn.
 *
 * Plain CSS classes on the page wrapper (`.px-page--out` / `.px-page--hold` /
 * `.px-page--in` in theme.css), not a View Transition: the out phase has to
 * WAIT for the next screen (its chunk, on a first visit), and the hold phase
 * lets post-commit effects, screen-local reads and layout settle before
 * blurring in so elements never appear top-to-bottom mid-fade.
 *
 * The very first screen — after a reload, or signing in — blurs in the same
 * way: `holdPage` keeps the page hidden and blurred from its first paint, and
 * `revealPage` blurs it in once that screen is ready.
 *
 * With reduced motion asked for, or no `matchMedia` to ask (jsdom), the screen
 * just switches.
 */
import { flushSync } from 'react-dom';

import type { ReadinessGate } from '@prisms/ui';

/** Matches `px-page-out` in theme.css. */
export const PAGE_OUT_MS = 112;
/** Longest a screen swap waits for incoming content to settle before blurring in anyway. */
export const PAGE_SETTLE_MAX_MS = 300;
/** Matches `px-page-in` in theme.css (plus slack), for when animationend never comes. */
const PAGE_IN_MS = 200;

export function skipMotion(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

const nextFrame = () =>
  new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else window.setTimeout(resolve, 0);
  });

/**
 * Wait briefly after a synchronous commit (`flushSync`) until:
 *   1. one animation frame has run (flushing `useEffect`s, ResizeObservers, and
 *      any screen-local queries they start);
 *   2. every hold in `gate` (cold local queries, Suspense fallbacks, post-mount
 *      syncs) has released; and
 *   3. one final paint frame has run on the settled DOM.
 * Always bounded by `maxWaitMs` so slow or offline screens never hang.
 *
 * `inViewTransition`: the wait runs inside a View Transition's update callback.
 * The browser draws no frames until that callback settles (rendering is
 * suppressed so the old snapshot stays up), so a requestAnimationFrame there
 * never fires and every wait ran out to `maxWaitMs`: each tab switch stalled a
 * flat 280 ms. There a task is yielded instead. Nothing is lost: `flushSync`
 * has already run the new tab's effects (a sync commit flushes them before it
 * returns), so its reads are started and their holds registered.
 */
export async function settleForSwap(
  gate: ReadinessGate | null | undefined,
  maxWaitMs: number,
  isCurrent: () => boolean = () => true,
  inViewTransition = false,
): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  const firstBudget = Math.max(0, deadline - Date.now());
  if (firstBudget <= 0) return;
  const tick = inViewTransition ? () => wait(0) : nextFrame;
  await Promise.race([tick(), wait(firstBudget)]);
  if (!isCurrent()) return;
  if (!gate || gate.pending() === 0) return;
  while (isCurrent()) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    if (gate.pending() > 0) {
      await gate.whenReady(left);
      if (!isCurrent()) return;
    }
    const rem = deadline - Date.now();
    if (rem <= 0) break;
    await Promise.race([tick(), wait(rem)]);
    if (gate.pending() === 0) break;
  }
}

export interface PageSwapOptions {
  /** Readiness gate scoped to `#px-page` so blur-in waits for screen-local reads. */
  gate?: ReadinessGate | null;
  /** Safety timeout (ms) for the post-commit settle wait. Defaults to `PAGE_SETTLE_MAX_MS`. */
  settleMaxMs?: number;
  /**
   * When true (the next screen's chunk is already loaded in memory), the out
   * phase waits on nothing but its own motion, and the new screen blurs in
   * right after its commit unless it registers a cold readiness hold.
   */
  instant?: boolean;
}

/**
 * Blur `page` out, wait for `ready` (the next screen's chunk) and the out
 * phase, then `commit` (set the route), wait briefly for the incoming screen to
 * settle while held blurred, and blur the new screen in.
 * `isCurrent` says whether this is still the latest navigation: a newer one
 * takes over from wherever this one is, and this one bows out.
 */
export async function swapPage(
  page: HTMLElement | null,
  ready: Promise<unknown>,
  isCurrent: () => boolean,
  commit: () => void,
  options?: PageSwapOptions,
): Promise<void> {
  if (!page || skipMotion()) {
    commit();
    return;
  }
  // a swap started before the first reveal also ends the boot state
  page.classList.remove('px-page--in', 'px-page--boot', 'px-page--hold', 'px-page--out');
  if (options?.instant) {
    // The chunk is already here, so nothing is waited on but the out phase
    // itself — the motion, kept. Then the new screen commits behind the hold and
    // blurs in straight away unless it registers a cold read, skipping the
    // settle frame a swap that waits for nothing does not need.
    page.classList.add('px-page--out');
    await wait(PAGE_OUT_MS);
    if (!isCurrent()) return;
    page.classList.remove('px-page--out');
    page.classList.add('px-page--hold');
    flushSync(commit);
    if (!isCurrent()) return;
    if (options.gate && options.gate.pending() > 0) {
      await settleForSwap(options.gate, options.settleMaxMs ?? PAGE_SETTLE_MAX_MS, isCurrent);
      if (!isCurrent()) return;
    }
    page.classList.remove('px-page--hold');
    playIn(page, isCurrent);
    return;
  }
  page.classList.add('px-page--out');
  await Promise.all([ready.catch(() => undefined), wait(PAGE_OUT_MS)]);
  if (!isCurrent()) return;

  page.classList.remove('px-page--out');
  page.classList.add('px-page--hold');
  flushSync(commit);
  await settleForSwap(options?.gate, options?.settleMaxMs ?? PAGE_SETTLE_MAX_MS, isCurrent);
  if (!isCurrent()) return;

  page.classList.remove('px-page--hold');
  playIn(page, isCurrent);
}

/** Blur the page in, then drop the class — unless `owns()` says someone else has it now. */
function playIn(page: HTMLElement, owns: () => boolean): void {
  page.classList.add('px-page--in');
  const done = () => {
    if (owns()) page.classList.remove('px-page--in');
  };
  // the page's own animationend — descendants' animations bubble up here too
  const onEnd = (e: AnimationEvent) => {
    if (e.target !== page) return;
    page.removeEventListener('animationend', onEnd);
    done();
  };
  page.addEventListener('animationend', onEnd);
  window.setTimeout(() => {
    page.removeEventListener('animationend', onEnd);
    done();
  }, PAGE_IN_MS);
}

/**
 * First load (a reload, or the first screen after signing in): the page area
 * starts hidden and blurred (`.px-page--boot`) from its very first paint — call
 * this from a ref callback, which runs before the browser paints.
 */
export function holdPage(page: HTMLElement): void {
  if (!skipMotion()) page.classList.add('px-page--boot');
}

/**
 * …and blurs in once the first screen is ready (`revealPage`). A navigation
 * that started meanwhile has already taken the page over (swapPage drops the
 * boot state), so then there is nothing left to reveal.
 */
export function revealPage(page: HTMLElement): void {
  if (!page.classList.contains('px-page--boot')) return;
  page.classList.remove('px-page--boot');
  playIn(page, () => !page.classList.contains('px-page--out') && !page.classList.contains('px-page--hold'));
}
