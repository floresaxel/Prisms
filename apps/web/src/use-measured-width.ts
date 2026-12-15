import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  const ka = Object.keys(a as Record<string, unknown>);
  const kb = Object.keys(b as Record<string, unknown>);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    const k = ka[i]!;
    if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}

/**
 * An element's own width, observed — for screens that reflow with the room they
 * actually have. Measured synchronously in `useLayoutEffect` (no post-paint
 * flash) and coalesced per animation frame on resize.
 *
 * 0 means "not measured yet" (first paint, or an environment with no layout such
 * as jsdom); callers treat it as the roomy layout so the common case never flashes
 * the narrow one.
 */
export function useMeasuredWidth(): [RefObject<HTMLElement | null>, number] {
  const ref = useRef<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const initial = Math.round(el.clientWidth);
    setWidth((prev) => (prev === initial ? prev : initial));
    // The one-shot measurement above is enough to render; only the LIVE reflow
    // needs an observer, so an environment without one (jsdom) still works.
    if (typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    let pending = initial;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w == null) return;
      pending = Math.round(w);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setWidth((prev) => (prev === pending ? prev : pending));
      });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);
  return [ref, width];
}

/**
 * Derive a discrete layout value from an element's width without re-rendering
 * the caller on every pixel of resize — React only updates when `derive(width)`
 * produces a structurally different value.
 */
export function useMeasuredLayout<T>(
  derive: (width: number) => T,
  equals: (a: T, b: T) => boolean = shallowEqual,
): [RefObject<HTMLElement | null>, T] {
  const ref = useRef<HTMLElement | null>(null);
  const deriveRef = useRef(derive);
  const equalsRef = useRef(equals);
  deriveRef.current = derive;
  equalsRef.current = equals;
  const [layout, setLayout] = useState<T>(() => derive(0));
  const widthRef = useRef(0);

  // If caller arguments captured inside `derive` changed (e.g. Agenda's day span),
  // recompute synchronously against the last known width during render.
  const derived = derive(widthRef.current);
  const current = equals(layout, derived) ? layout : derived;
  if (current !== layout) setLayout(current);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = (w: number) => {
      widthRef.current = w;
      const next = deriveRef.current(w);
      setLayout((prev) => (equalsRef.current(prev, next) ? prev : next));
    };
    apply(Math.round(el.clientWidth));
    if (typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    let pending = widthRef.current;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w == null) return;
      pending = Math.round(w);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (pending !== widthRef.current) apply(pending);
      });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  return [ref, current];
}
