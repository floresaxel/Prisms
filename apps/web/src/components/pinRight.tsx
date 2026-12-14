/**
 * The roadmap's vision (and Structured's outcomes) stay pinned to the canvas's right edge
 * while you scroll and zoom. Where that edge is, in board units, changes on every scroll
 * frame, so it lives in a small store rather than in the board's state: only the pinned
 * pieces (`Pinned`) re-render as you scroll, not the whole board.
 */
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode, type RefObject } from 'react';

export interface ViewRight {
  /** The visible right edge of the canvas's content box, in board units; NaN until it has a width. */
  get(): number;
  subscribe(fn: () => void): () => void;
}

/**
 * Tracks `viewport`'s visible right edge in board units: its scroll, its width less its
 * padding (the details sheet's room included), over `zoom`. Call it after `useZoomPan`, so
 * a zoom's re-anchored scroll is read in the same commit, before anything paints.
 */
export function useViewRight(viewport: RefObject<HTMLElement | null>, zoom: number): ViewRight {
  const st = useRef({ value: NaN, zoom, pads: 0, el: null as HTMLElement | null, off: null as (() => void) | null, fns: new Set<() => void>() });
  st.current.zoom = zoom;
  const store = useMemo<ViewRight & { read(): void }>(() => {
    const s = st.current;
    return {
      get: () => s.value,
      subscribe(fn) {
        s.fns.add(fn);
        return () => s.fns.delete(fn);
      },
      read() {
        const el = s.el;
        if (!el) return;
        // a viewport with no width yet (or none at all, as in tests) has no edge to pin to
        const v = el.clientWidth > 0 ? (el.scrollLeft + el.clientWidth - s.pads) / (s.zoom || 1) : NaN;
        if (Object.is(v, s.value) || Math.abs(v - s.value) < 0.05) return;
        s.value = v;
        for (const fn of s.fns) fn();
      },
    };
  }, []);
  // every commit: the viewport may be a new element (the layout switched), its padding new
  // (the sheet opened) or the zoom new
  useLayoutEffect(() => {
    const s = st.current;
    const el = viewport.current;
    if (el !== s.el) {
      s.off?.();
      s.off = null;
      s.el = el;
      if (el) {
        const on = () => store.read();
        el.addEventListener('scroll', on, { passive: true });
        s.off = () => el.removeEventListener('scroll', on);
      }
    }
    if (el) {
      const cs = getComputedStyle(el);
      s.pads = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    }
    store.read();
  });
  useLayoutEffect(
    () => () => {
      st.current.off?.();
      st.current.off = null;
      st.current.el = null;
    },
    [],
  );
  return store;
}

/** Renders `children` with the canvas's visible right edge (board units), again on every scroll. */
export function Pinned({ at, children }: { at: ViewRight; children: (right: number) => ReactNode }) {
  const right = useSyncExternalStore(at.subscribe, at.get);
  return <>{children(right)}</>;
}
