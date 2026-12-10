import { useEffect, type RefObject } from 'react';

import { easeToward, lensField, mergeSpans, rowShares, withMinHeight, type LensSection, type Span } from '../legend-lens';

/** Rows fully under the lens are this much bigger. */
const GAIN = 0.09;
/** The lens's shoulders, px: the magnification eases off over this much either side. */
const EDGE = 18;
/** How quickly the lens follows the scroll (ms time constant): smooth, not floaty. */
const TAU = 70;
/** A strip is at least a row tall. */
const MIN_PX = 28;
/** The strip reaches this far past the rows it holds. */
const PAD = 2;
/** Lit rows closer than this merge into one strip (rows sit 3 px apart; a vision heading splits). */
const MERGE_GAP = 8;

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
 * first child is the strips' layer (`.px-proj-lens-layer`). Runs a frame loop
 * only while the lens is moving; writes transforms, the strips and a `data-lens`
 * mark straight on the elements — never a React render.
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

    let rows: Row[] = [];
    let height = 0;
    /** per row id: where its lit share is going, and where it is now */
    const want = new Map<string, Span>();
    const cur = new Map<string, Span>();
    let shown = 0;
    let wantShown = 0;
    let follow = false;
    let raf = 0;
    let last = 0;
    const strips: HTMLElement[] = [];

    const measureRows = () => {
      height = navEl.scrollHeight;
      rows = Array.from(navEl.querySelectorAll<HTMLElement>('[data-lens-row], .px-proj-legend-v')).map((el) => ({
        el,
        top: el.offsetTop,
        bottom: el.offsetTop + el.offsetHeight,
        id: el.dataset.lensRow ?? null,
      }));
    };

    const measureTarget = () => {
      const byId = new Map(rows.filter((r) => r.id !== null).map((r) => [r.id!, r]));
      const secs = Array.from(mainEl.querySelectorAll<HTMLElement>('[id^="byproject-sec-"]'));
      const mainBottom = mainEl.getBoundingClientRect().bottom;
      const tops = secs.map((s) => s.getBoundingClientRect().top);
      const ids: string[] = [];
      const sections: LensSection[] = [];
      secs.forEach((s, i) => {
        const id = s.id.slice('byproject-sec-'.length);
        const row = byId.get(id);
        if (!row) return;
        ids.push(id);
        sections.push({ list: { top: tops[i]!, bottom: tops[i + 1] ?? mainBottom }, row: { top: row.top, bottom: row.bottom } });
      });
      const head = document.querySelector<HTMLElement>('.px-tasks-top');
      const sr = scroller.getBoundingClientRect();
      const view = { top: head ? Math.max(sr.top, head.getBoundingClientRect().bottom) : sr.top, bottom: sr.bottom };
      const shares = rowShares(view, sections);
      want.clear();
      let all = sections.length > 0;
      shares.forEach((s, i) => {
        const id = ids[i]!;
        want.set(id, s);
        if (!cur.has(id)) cur.set(id, { ...s });
        const r = sections[i]!.row;
        if (s.bottom - s.top < r.bottom - r.top - 1) all = false;
      });
      for (const id of Array.from(cur.keys())) if (!want.has(id)) cur.delete(id);
      // the whole list on screen: nothing to point out
      wantShown = all ? 0 : 1;
    };

    const stripAt = (i: number): HTMLElement => {
      let s = strips[i];
      if (!s) {
        s = document.createElement('div');
        s.className = 'px-proj-lens';
        s.dataset.testid = 'legend-lens';
        layer.appendChild(s);
        strips[i] = s;
      }
      return s;
    };

    const paint = () => {
      const lit = mergeSpans(Array.from(cur.values()), MERGE_GAP);
      const bounds = rows.length ? { top: rows[0]!.top, bottom: rows[rows.length - 1]!.bottom } : { top: 0, bottom: height };
      const lenses = lit.map((s) => withMinHeight(s, MIN_PX, bounds));
      const f = lensField(height, lenses, { gain: GAIN * shown, edge: EDGE });
      for (const r of rows) {
        const mid = (r.top + r.bottom) / 2;
        const dy = f.at(mid) - mid;
        const sc = f.scale(mid);
        r.el.style.transform = Math.abs(dy) < 0.01 && Math.abs(sc - 1) < 0.0005 ? '' : `translateY(${dy.toFixed(2)}px) scale(${sc.toFixed(4)})`;
        if (r.id !== null) {
          const s = cur.get(r.id);
          if (shown > 0.5 && s && s.bottom - s.top > (r.bottom - r.top) / 2) r.el.dataset.lens = 'in';
          else delete r.el.dataset.lens;
        }
      }
      lenses.forEach((l, i) => {
        const s = stripAt(i);
        const top = f.at(l.top) - PAD;
        const bottom = f.at(l.bottom) + PAD;
        s.style.transform = `translateY(${top.toFixed(2)}px)`;
        s.style.height = `${Math.max(0, bottom - top).toFixed(2)}px`;
        s.style.opacity = shown.toFixed(3);
        s.hidden = false;
      });
      for (let i = lenses.length; i < strips.length; i++) strips[i]!.hidden = true;
    };

    const keepInView = (dt: number) => {
      if (!follow) return;
      const view = navEl.clientHeight;
      const max = navEl.scrollHeight - view;
      if (max <= 0) return;
      const lit = mergeSpans(Array.from(cur.values()), MERGE_GAP);
      if (lit.length === 0) return;
      const top = lit[0]!.top;
      const bottom = lit[lit.length - 1]!.bottom;
      let target = navEl.scrollTop;
      if (top - 8 < target) target = top - 8;
      else if (bottom + 8 > target + view) target = Math.min(top - 8, bottom + 8 - view);
      target = Math.max(0, Math.min(max, target));
      if (Math.abs(target - navEl.scrollTop) > 0.5) navEl.scrollTop = easeToward(navEl.scrollTop, target, dt, reducedMotion() ? 0 : TAU * 1.5);
    };

    const frame = (now: number) => {
      raf = 0;
      const dt = last ? Math.min(64, now - last) : 16;
      last = now;
      const tau = reducedMotion() ? 0 : TAU;
      let moving = false;
      for (const [id, w] of want) {
        const c = cur.get(id) ?? { ...w };
        const top = easeToward(c.top, w.top, dt, tau);
        const bottom = easeToward(c.bottom, w.bottom, dt, tau);
        if (Math.abs(top - w.top) > 0.2 || Math.abs(bottom - w.bottom) > 0.2) {
          moving = true;
          cur.set(id, { top, bottom });
        } else cur.set(id, { ...w });
      }
      shown = easeToward(shown, wantShown, dt, reducedMotion() ? 0 : 120);
      if (Math.abs(shown - wantShown) > 0.004) moving = true;
      else shown = wantShown;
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
    // rows come and go (filter, new project) — but not the strips, which live in the layer
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver((recs) => {
      if (recs.some((r) => r.target !== layer)) remeasure();
    });
    mo?.observe(navEl, { childList: true, subtree: true });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      scroller.removeEventListener('scroll', onScroll);
      navEl.removeEventListener('wheel', onCardScroll);
      navEl.removeEventListener('touchstart', onCardScroll);
      window.removeEventListener('resize', remeasure);
      ro?.disconnect();
      mo?.disconnect();
      for (const s of strips) s.remove();
      for (const r of rows) {
        r.el.style.transform = '';
        delete r.el.dataset.lens;
      }
    };
  }, [main, nav, enabled]);
}
