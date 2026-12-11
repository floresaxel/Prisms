import { useEffect, type RefObject } from 'react';

import { cardPoint, easeToward, lensAt, lensField, springStep, viewPoint, type LensOptions, type LensSection, type Span } from '../legend-lens';

/** The fisheye's shape (legend-lens.ts): 16% at the middle, a dome, hard refraction at the rims. */
const SHAPE: Omit<LensOptions, 'gain' | 'rim'> & { gain: number; rim: number } = { gain: 0.16, dome: 0.4, edge: 26, rim: 0.4, rimWidth: 24 };
/** The lens is this many row pitches tall: under two, so it holds two rows at most, with wide rims around them. */
const ROWS = 1.7;
/** How many rows it marks (darker text) at once: the ones nearest its middle. */
const MAX_MARKED = 2;
/** The spring the lens glides on (stiffness per ms): settles in ~250 ms, never overshoots. */
const OMEGA = 0.018;
/** The lens is there only while the list is being scrolled: it goes this long after the last move. */
const IDLE_MS = 700;
/** It comes in quickly as a scroll starts and goes gently (ms time constants). */
const FADE_IN_TAU = 90;
const FADE_OUT_TAU = 200;
/** Until it is this far in, it is pinned to where the list is; the spring takes over from there. */
const APPEAR_PINNED = 0.25;

const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Row {
  el: HTMLElement;
  top: number;
  bottom: number;
  /** the section it stands for; null for a vision heading */
  id: string | null;
}

/**
 * The lens on the Projects card (legend-lens.ts): follows the page as it
 * scrolls `main` (By project › List), over the card's rows in `nav`, whose
 * first child is the layer for the rims' blur (`.px-proj-lens-layer`). Runs a
 * frame loop only while the lens is moving or fading; writes transforms, the
 * blur's place and a `data-lens` mark straight on the elements — never a React
 * render.
 *
 * Each section in `main` is `#byproject-sec-<id>` (`unassigned` included); its
 * card row is `[data-lens-row="<id>"]`. Vision headings (`.px-proj-legend-v`)
 * ride the fisheye too.
 */
export function useLegendLens(main: RefObject<HTMLElement | null>, nav: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const mainEl = main.current;
    const navEl = nav.current;
    if (!enabled || !mainEl || !navEl) return undefined;
    const scroller = mainEl.closest<HTMLElement>('.px-content');
    const layer = navEl.querySelector<HTMLElement>(':scope > .px-proj-lens-layer');
    if (!scroller || !layer) return undefined;

    const glass = document.createElement('div');
    glass.className = 'px-proj-lens';
    layer.appendChild(glass);

    let rows: Row[] = [];
    let height = 0;
    let bounds: Span = { top: 0, bottom: 0 };
    let lensH = 60;
    /** where the lens's middle is going, and where it is (with its speed) */
    let target: number | null = null;
    let pos = 0;
    let vel = 0;
    let shown = 0;
    let fits = true;
    let active = false;
    let idle = 0;
    let follow = false;
    let raf = 0;
    let last = 0;

    const measureRows = () => {
      height = navEl.scrollHeight;
      rows = Array.from(navEl.querySelectorAll<HTMLElement>('[data-lens-row], .px-proj-legend-v')).map((el) => ({
        el,
        top: el.offsetTop,
        bottom: el.offsetTop + el.offsetHeight,
        id: el.dataset.lensRow ?? null,
      }));
      const items = rows.filter((r) => r.id !== null);
      bounds = items.length ? { top: items[0]!.top, bottom: items[items.length - 1]!.bottom } : { top: 0, bottom: height };
      // a row pitch: the smallest step between neighbouring rows (a vision heading makes some longer)
      let pitch = items.length ? items[0]!.bottom - items[0]!.top : 30;
      for (let i = 1; i < items.length; i++) pitch = Math.min(pitch, Math.max(1, items[i]!.top - items[i - 1]!.top));
      lensH = ROWS * pitch;
    };

    const measureTarget = () => {
      const byId = new Map(rows.filter((r) => r.id !== null).map((r) => [r.id!, r]));
      const secs = Array.from(mainEl.querySelectorAll<HTMLElement>('[id^="byproject-sec-"]'));
      const mainBottom = mainEl.getBoundingClientRect().bottom;
      const tops = secs.map((s) => s.getBoundingClientRect().top);
      const sections: LensSection[] = [];
      secs.forEach((s, i) => {
        const row = byId.get(s.id.slice('byproject-sec-'.length));
        if (row) sections.push({ list: { top: tops[i]!, bottom: tops[i + 1] ?? mainBottom }, row: { top: row.top, bottom: row.bottom } });
      });
      const head = document.querySelector<HTMLElement>('.px-tasks-top');
      const sr = scroller.getBoundingClientRect();
      const view = { top: head ? Math.max(sr.top, head.getBoundingClientRect().bottom) : sr.top, bottom: sr.bottom };
      const max = scroller.scrollHeight - scroller.clientHeight;
      fits = max <= 1 || sections.length === 0;
      const p = cardPoint(viewPoint(view, max > 0 ? scroller.scrollTop / max : 0), sections);
      target = p;
      if (p !== null && shown < APPEAR_PINNED) {
        // coming back after a rest: appear where the list is now, not glide over from where it was
        pos = p;
        vel = 0;
      }
    };

    const paint = () => {
      const lens = lensAt(pos, lensH, bounds);
      const f = lensField(height, lens, { ...SHAPE, gain: SHAPE.gain * shown, rim: SHAPE.rim * shown });
      const mid = (lens.top + lens.bottom) / 2;
      // the (at most) two rows nearest the middle, among those whose middle is inside
      const marked = new Set(
        rows
          .filter((r) => r.id !== null && (r.top + r.bottom) / 2 >= lens.top && (r.top + r.bottom) / 2 <= lens.bottom)
          .sort((a, b) => Math.abs((a.top + a.bottom) / 2 - mid) - Math.abs((b.top + b.bottom) / 2 - mid))
          .slice(0, MAX_MARKED),
      );
      for (const r of rows) {
        const c = (r.top + r.bottom) / 2;
        const dy = f.at(c) - c;
        const sx = f.scale(c);
        const sy = f.stretch(c);
        r.el.style.transform = Math.abs(dy) < 0.01 && Math.abs(sx - 1) < 0.0005 && Math.abs(sy - 1) < 0.0005
          ? ''
          : `translate3d(0, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        if (r.id !== null) {
          if (shown > 0.5 && marked.has(r)) r.el.dataset.lens = 'in';
          else delete r.el.dataset.lens;
        }
      }
      const top = f.at(lens.top);
      const bottom = f.at(lens.bottom);
      glass.style.transform = `translate3d(0, ${top.toFixed(2)}px, 0)`;
      glass.style.height = `${Math.max(0, bottom - top).toFixed(2)}px`;
      glass.style.opacity = shown.toFixed(3);
    };

    const keepInView = (dt: number) => {
      if (!follow) return;
      const view = navEl.clientHeight;
      const max = navEl.scrollHeight - view;
      if (max <= 0) return;
      const lens = lensAt(pos, lensH, bounds);
      let want = navEl.scrollTop;
      if (lens.top - 12 < want) want = lens.top - 12;
      else if (lens.bottom + 12 > want + view) want = lens.bottom + 12 - view;
      want = Math.max(0, Math.min(max, want));
      if (Math.abs(want - navEl.scrollTop) > 0.5) navEl.scrollTop = easeToward(navEl.scrollTop, want, dt, reducedMotion() ? 0 : 110);
    };

    const frame = (now: number) => {
      raf = 0;
      const dt = last ? Math.min(48, now - last) : 16;
      last = now;
      const still = reducedMotion();
      let moving = false;
      if (target !== null && shown < APPEAR_PINNED) {
        // still coming in: it sits where the list is (no glide from an old place while it shows)
        pos = target;
        vel = 0;
      } else if (target !== null) {
        const s = springStep(pos, vel, target, dt, still ? 0 : OMEGA);
        pos = s.pos;
        vel = s.vel;
        if (Math.abs(pos - target) > 0.05 || Math.abs(vel) > 0.002) moving = true;
        else {
          pos = target;
          vel = 0;
        }
      }
      // in quickly as the scroll starts, out gently once it has stopped
      const ws = active && !fits ? 1 : 0;
      shown = easeToward(shown, ws, dt, still ? 0 : ws > shown ? FADE_IN_TAU : FADE_OUT_TAU);
      if (Math.abs(shown - ws) > 0.003) moving = true;
      else shown = ws;
      paint();
      keepInView(dt);
      if (moving) raf = requestAnimationFrame(frame);
      else last = 0;
    };

    const kick = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    const onScroll = () => {
      follow = true;
      active = true;
      window.clearTimeout(idle);
      idle = window.setTimeout(() => {
        active = false;
        kick();
      }, IDLE_MS);
      measureTarget();
      kick();
    };
    // the card scrolled by hand: stop steering it until the list moves again
    const onCardScroll = () => {
      follow = false;
    };
    const remeasure = () => {
      measureRows();
      measureTarget();
      kick();
    };

    remeasure();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    navEl.addEventListener('wheel', onCardScroll, { passive: true });
    navEl.addEventListener('touchstart', onCardScroll, { passive: true });
    window.addEventListener('resize', remeasure);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(remeasure);
    ro?.observe(mainEl);
    ro?.observe(navEl);
    // rows come and go (filter, new project) — the glass in the layer is not one of them
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver((recs) => {
      if (recs.some((r) => r.target !== layer)) remeasure();
    });
    mo?.observe(navEl, { childList: true, subtree: true });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.clearTimeout(idle);
      scroller.removeEventListener('scroll', onScroll);
      navEl.removeEventListener('wheel', onCardScroll);
      navEl.removeEventListener('touchstart', onCardScroll);
      window.removeEventListener('resize', remeasure);
      ro?.disconnect();
      mo?.disconnect();
      glass.remove();
      for (const r of rows) {
        r.el.style.transform = '';
        delete r.el.dataset.lens;
      }
    };
  }, [main, nav, enabled]);
}
