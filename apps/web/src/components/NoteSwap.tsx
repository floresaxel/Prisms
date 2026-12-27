/**
 * Cross-fades the day's note when you move between days, and smoothly eases
 * the card's height between the outgoing day's height and the incoming one's.
 *
 * The note panel is keyed by date, so a day change unmounts one and mounts
 * another — the outgoing note vanished on the very frame the incoming one
 * appeared, which read as a flash rather than a change. This keeps the outgoing
 * panel on screen for the length of its fade, layered OVER the incoming one, so
 * the two overlap and neither has to wait for the other, while the container
 * height glides to the incoming day's size (including once TipTap or async
 * day data settles) instead of snapping.
 *
 * glide={false} leaves the resize out: the card takes the incoming day's height at
 * once and only the text cross-fades. The Agenda's month asks for it: there days are
 * clicked through one after another, and a card easing a little taller or shorter on
 * every click read as the rail jittering.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { prefersReducedMotion } from '../agenda-motion';

/** How long the leaving note takes to go. Matches `px-note-out` in theme.css. */
const FADE_OUT_MS = 100;
/** How long the card takes to resize to the incoming day's height. */
const HEIGHT_MS = 220;
const HEIGHT_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';
/** Post-swap window during which TipTap mount / async day data keep easing height. */
const SETTLE_MS = 350;
const ANIM_CLASS = 'px-note-swap--anim';

interface Layer {
  key: string;
  node: ReactNode;
}

const canAnimate = (el: HTMLElement): boolean =>
  typeof el.animate === 'function' && !prefersReducedMotion();

const measureHeight = (el: HTMLElement): number => el.getBoundingClientRect().height;

export function NoteSwap({ swapKey, glide = true, children }: { swapKey: string; glide?: boolean; children: ReactNode }) {
  const glideRef = useRef(glide);
  glideRef.current = glide;
  /**
   * The element rendered for the CURRENT key, captured at the moment the key last
   * changed. Kept so the outgoing layer has something to draw; a day's panel takes
   * only stable props (its date), so a snapshot cannot go stale in a way that
   * shows.
   */
  const [snap, setSnap] = useState<Layer>({ key: swapKey, node: children });
  const [leaving, setLeaving] = useState<Layer | null>(null);

  if (snap.key !== swapKey) {
    // React's sanctioned "adjust state when a prop changes": both setters are
    // behind the comparison, so this settles in one extra render rather than
    // looping.
    setLeaving(snap);
    setSnap({ key: swapKey, node: children });
  }

  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setLeaving(null), FADE_OUT_MS);
    return () => clearTimeout(t);
  }, [leaving]);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const liveRef = useRef<HTMLDivElement | null>(null);
  const lastKeyRef = useRef(swapKey);
  const lastHRef = useRef<number | null>(null);
  const animRef = useRef<Animation | null>(null);
  const settlingRef = useRef(false);
  const wasBusyRef = useRef(false);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const armSettle = () => {
    settlingRef.current = true;
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      settlingRef.current = false;
    }, SETTLE_MS);
  };

  const animateHeight = (wrap: HTMLElement, from: number | null, to: number) => {
    if (!glideRef.current || from === null || Math.abs(to - from) < 1 || !canAnimate(wrap)) {
      wrap.classList.remove(ANIM_CLASS);
      return;
    }
    wrap.classList.add(ANIM_CLASS);
    const a = wrap.animate(
      [{ height: `${from}px` }, { height: `${to}px` }],
      { duration: HEIGHT_MS, easing: HEIGHT_EASE },
    );
    animRef.current = a;
    const done = () => {
      if (animRef.current !== a) return;
      animRef.current = null;
      wrap.classList.remove(ANIM_CLASS);
    };
    a.onfinish = done;
    a.oncancel = done;
  };

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    if (lastKeyRef.current === swapKey) {
      if (!animRef.current) lastHRef.current = measureHeight(wrap);
      return;
    }
    lastKeyRef.current = swapKey;
    wasBusyRef.current = liveRef.current?.querySelector('[aria-busy="true"]') !== null;
    armSettle();

    const from = animRef.current ? measureHeight(wrap) : lastHRef.current;
    animRef.current?.cancel();
    animRef.current = null;
    const to = measureHeight(wrap);
    lastHRef.current = to;
    animateHeight(wrap, from, to);
  }, [swapKey]);

  useEffect(() => {
    const wrap = wrapRef.current;
    const live = liveRef.current;
    if (!wrap || !live) return;

    // Once the user interacts inside the note (typing, locking), editor-grow and
    // lock-fold transitions own the box height rather than the day-swap settle window.
    const stopSettle = () => {
      settlingRef.current = false;
      wasBusyRef.current = false;
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };
    wrap.addEventListener('pointerdown', stopSettle, { capture: true });
    wrap.addEventListener('keydown', stopSettle, { capture: true });

    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => {
        const curWrap = wrapRef.current;
        const curLive = liveRef.current;
        if (!curWrap || !curLive) return;
        const flexStretched = getComputedStyle(curLive).flexGrow !== '0';
        if (animRef.current && flexStretched) return;

        const busy = curLive.querySelector('[aria-busy="true"]') !== null;
        if (busy) {
          wasBusyRef.current = true;
          armSettle();
        } else if (wasBusyRef.current) {
          wasBusyRef.current = false;
          armSettle();
        }

        if (!settlingRef.current && !animRef.current) {
          lastHRef.current = measureHeight(curWrap);
          return;
        }

        const liveH = measureHeight(curLive);
        if (!flexStretched && lastHRef.current !== null && Math.abs(liveH - lastHRef.current) < 1) {
          return;
        }

        const from = animRef.current ? measureHeight(curWrap) : lastHRef.current;
        animRef.current?.cancel();
        animRef.current = null;
        const to = measureHeight(curWrap);
        lastHRef.current = to;
        if (flexStretched && from !== null && Math.abs(to - from) < 1) return;
        animateHeight(curWrap, from, to);
      });
      ro.observe(live);
    }

    return () => {
      wrap.removeEventListener('pointerdown', stopSettle, { capture: true });
      wrap.removeEventListener('keydown', stopSettle, { capture: true });
      ro?.disconnect();
    };
  }, [swapKey]);

  useEffect(() => () => {
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    animRef.current?.cancel();
    animRef.current = null;
  }, []);

  // Going BACK to the day that is still fading out would put two layers under one
  // key. Drop the ghost instead — the day being returned to is the live one.
  const ghost = leaving && leaving.key !== swapKey ? leaving : null;

  /**
   * Keyed layers, not positions. React matches children by key, so when the
   * outgoing layer changes places in this list it is MOVED rather than rebuilt —
   * which matters: rebuilding would remount a whole editor (and its save
   * machinery) purely to fade it out.
   */
  const layers: Layer[] = ghost ? [ghost, { key: swapKey, node: children }] : [{ key: swapKey, node: children }];

  return (
    <div className={`px-note-swap${ghost && !glide ? ' px-note-swap--clip' : ''}`} ref={wrapRef}>
      {layers.map((l) => {
        const isGhost = ghost !== null && l.key === ghost.key;
        /* For the length of the fade the page really does hold TWO note panels,
           so anything reaching for "the editor" without saying which day is
           ambiguous — a Playwright locator matches both. The ghost says what it
           is: `aria-hidden` takes it off the a11y tree, and `data-note-ghost`
           lets a test or a query exclude it by name. */
        return (
          <div
            key={l.key}
            ref={isGhost ? undefined : liveRef}
            className={`px-note-layer${isGhost ? ' px-note-layer--out' : ''}`}
            data-note-ghost={isGhost || undefined}
            aria-hidden={isGhost || undefined}
          >
            {l.node}
          </div>
        );
      })}
    </div>
  );
}
