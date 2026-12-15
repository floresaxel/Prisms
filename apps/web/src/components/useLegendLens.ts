import { useEffect, type RefObject } from 'react';

import { cardPoint, easeToward, lensAt, lensField, lensRange, rimShift, rimSoftness, rimWindow, springStep, viewPoint, type LensOptions, type LensSection, type Span } from '../legend-lens';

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

/** Each rim's band, px top to bottom, centred a little outside the rim (OUT px): the warp is mostly over what is leaving the lens, and a picked row's own edges, inside, stay clean. */
const RIM = 28;
const OUT = 6;
/** The most a rim's warp takes from (px), for green; red reaches this share further and blue this much less: the colours part a little. */
const SHIFT = 4.5;
const SPREAD = 0.12;
/** px of softening right at a rim (none at its band's sides). */
const SOFT = 0.7;
/** Scroll keys: pressed, the page is being moved by hand again. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Chromium draws an SVG filter as a backdrop-filter (the rims' warp); other
 * engines get the plain softening in theme.css.
 */
export const svgBackdrop = (): boolean => {
  const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands;
  return !!brands?.some((b) => /Chromium/i.test(b.brand)) && typeof CSS !== 'undefined' && CSS.supports('backdrop-filter', 'url(#x)');
};

const SVG_NS = 'http://www.w3.org/2000/svg';
let filterSeq = 0;

/** A vertical strip, top to bottom, as a picture for feImage: `color(t)` at 17 stops. */
const stripImage = (color: (t: number) => string): string => {
  let stops = '';
  for (let i = 0; i <= 16; i++) stops += `<stop offset='${(i / 16).toFixed(4)}' stop-color='${color(i / 16)}'/>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1' preserveAspectRatio='none'><linearGradient id='g' x1='0' y1='0' x2='0' y2='1'>${stops}</linearGradient><rect width='1' height='1' fill='url(%23g)'/></svg>`;
  return `data:image/svg+xml,${svg.replace(/</g, '%3C').replace(/>/g, '%3E')}`;
};

interface RimFilter {
  id: string;
  el: SVGFilterElement;
  images: SVGFEImageElement[];
  maps: SVGFEDisplacementMapElement[];
  blur: SVGFEGaussianBlurElement;
}

/**
 * One rim's glass as an SVG filter over what is behind it: the band is warped
 * smoothly (squeezed going in, stretched coming out — rimShift), red, green and
 * blue each by a little more than the next, so the colours part at the rim, and
 * it softens right at the rim. `dir` 1 takes from below (the upper rim), -1 from
 * above (the lower rim).
 */
function makeRimFilter(dir: 1 | -1): RimFilter {
  const id = `px-lens-rim-${++filterSeq}`;
  const f = document.createElementNS(SVG_NS, 'filter');
  f.id = id;
  f.setAttribute('filterUnits', 'userSpaceOnUse');
  f.setAttribute('primitiveUnits', 'userSpaceOnUse');
  f.setAttribute('color-interpolation-filters', 'sRGB');
  f.setAttribute('x', '0');
  f.setAttribute('y', '0');
  const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    f.appendChild(n);
    return n;
  };
  const map = el('feImage', {
    href: stripImage((t) => `rgb(128,${Math.round(255 * (0.5 + 0.5 * dir * rimShift(t)))},128)`),
    x: '0', y: '0', preserveAspectRatio: 'none', result: 'mapImage',
  });
  // the map never runs out: past its picture it is neutral (no shift)
  el('feFlood', { 'flood-color': 'rgb(128,128,128)', result: 'neutral' });
  el('feComposite', { in: 'mapImage', in2: 'neutral', operator: 'over', result: 'map' });
  const soft = el('feImage', {
    href: stripImage((t) => `rgba(0,0,0,${rimSoftness(t).toFixed(3)})`),
    x: '0', y: '0', preserveAspectRatio: 'none', result: 'soft',
  });
  const win = el('feImage', {
    href: stripImage((t) => `rgba(0,0,0,${rimWindow(t).toFixed(3)})`),
    x: '0', y: '0', preserveAspectRatio: 'none', result: 'window',
  });
  const maps = (['r', 'g', 'b'] as const).map((c) => el('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: '0', xChannelSelector: 'R', yChannelSelector: 'G', result: `d${c}` }));
  el('feColorMatrix', { in: 'dr', type: 'matrix', values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'cr' });
  el('feColorMatrix', { in: 'dg', type: 'matrix', values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'cg' });
  el('feColorMatrix', { in: 'db', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0', result: 'cb' });
  el('feComposite', { in: 'cr', in2: 'cg', operator: 'arithmetic', k2: '1', k3: '1', result: 'rg' });
  el('feComposite', { in: 'rg', in2: 'cb', operator: 'arithmetic', k2: '1', k3: '1', result: 'sharp' });
  const blur = el('feGaussianBlur', { in: 'sharp', stdDeviation: '0', result: 'blurred' });
  el('feComposite', { in: 'blurred', in2: 'soft', operator: 'in', result: 'softened' });
  el('feComposite', { in: 'softened', in2: 'sharp', operator: 'over', result: 'glass' });
  // the band's outer few px are the rows as they are (its very edge would otherwise draw a line)
  el('feComposite', { in: 'glass', in2: 'window', operator: 'in', result: 'framed' });
  el('feComposite', { in: 'framed', in2: 'SourceGraphic', operator: 'over' });
  return { id, el: f, images: [map, soft, win], maps, blur };
}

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
    glass.style.setProperty('--px-lens-rim', `${RIM}px`);
    glass.style.setProperty('--px-lens-out', `${OUT}px`);
    const rimEls = (['top', 'bottom'] as const).map((side) => {
      const r = document.createElement('div');
      r.className = `px-proj-lens-rim px-proj-lens-rim--${side}`;
      glass.appendChild(r);
      return r;
    });
    layer.appendChild(glass);

    // the rims' warp and colour parting, where the engine can draw it
    const warp = svgBackdrop();
    const filters = warp ? [makeRimFilter(1), makeRimFilter(-1)] : [];
    let filterHost: SVGSVGElement | null = null;
    if (warp) {
      filterHost = document.createElementNS(SVG_NS, 'svg');
      filterHost.setAttribute('aria-hidden', 'true');
      filterHost.setAttribute('width', '0');
      filterHost.setAttribute('height', '0');
      filterHost.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
      for (const f of filters) filterHost.appendChild(f.el);
      document.body.appendChild(filterHost);
      filters.forEach((f, i) => {
        const r = rimEls[i]!;
        r.style.setProperty('backdrop-filter', `url(#${f.id})`);
        r.style.setProperty('-webkit-backdrop-filter', `url(#${f.id})`);
        r.style.setProperty('mask-image', 'none');
        r.style.setProperty('-webkit-mask-image', 'none');
      });
    }
    /** the rims' filters sized to the card (px) */
    const sizeFilters = (w: number) => {
      for (const f of filters) {
        for (const n of [f.el, ...f.images]) {
          n.setAttribute('width', String(w));
          n.setAttribute('height', String(RIM));
        }
      }
    };
    let warpAt = -1;
    /** the warp's strength follows the lens in and out (a fade would show the rows twice) */
    const setWarp = (to: number) => {
      const k = to < 0.01 ? 0 : to > 0.99 ? 1 : to;
      // a filter change redraws the rims: only for a step worth seeing, or to land on 0 / 1
      if (!warp || k === warpAt || (Math.abs(k - warpAt) < 0.02 && k !== 0 && k !== 1)) return;
      warpAt = k;
      for (const f of filters) {
        f.maps.forEach((m, i) => m.setAttribute('scale', (2 * SHIFT * k * (1 + SPREAD * (1 - i))).toFixed(3)));
        f.blur.setAttribute('stdDeviation', (SOFT * k).toFixed(3));
      }
    };

    let rows: Row[] = [];
    let height = 0;
    /** the card's rows overflow it on their own (not just the lens hanging past the last one) */
    let scrolls = false;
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
    /** a row picked on the card: the lens goes to it, until the page is moved by hand */
    let aim: string | null = null;

    const measureRows = () => {
      // the content's own height, from layout: scrollHeight would count the glass and its
      // rims hanging past the last row, and make a short list look scrollable
      let contentBottom = 0;
      for (const c of Array.from(navEl.children) as HTMLElement[]) {
        if (c !== layer) contentBottom = Math.max(contentBottom, c.offsetTop + c.offsetHeight);
      }
      height = contentBottom + (parseFloat(getComputedStyle(navEl).paddingBottom) || 0);
      scrolls = height - navEl.clientHeight > 1;
      // a list that fits never scrolls, by hand or by the lens
      navEl.style.overflowY = scrolls ? '' : 'hidden';
      if (!scrolls) navEl.scrollTop = 0;
      rows = Array.from(navEl.querySelectorAll<HTMLElement>('[data-lens-row], .px-proj-legend-v')).map((el) => ({
        el,
        top: el.offsetTop,
        bottom: el.offsetTop + el.offsetHeight,
        id: el.dataset.lensRow ?? null,
      }));
      const items = rows.filter((r) => r.id !== null);
      // a row pitch: the smallest step between neighbouring rows (a vision heading makes some longer)
      let pitch = items.length ? items[0]!.bottom - items[0]!.top : 30;
      for (let i = 1; i < items.length; i++) pitch = Math.min(pitch, Math.max(1, items[i]!.top - items[i - 1]!.top));
      lensH = ROWS * pitch;
      if (items.length) {
        const first = items[0]!;
        const lastRow = items[items.length - 1]!;
        // room past the end rows, so over them the lens is centred and its rims clear them
        bounds = lensRange({ top: first.top, bottom: lastRow.bottom }, lensH, RIM, first.bottom - first.top, lastRow.bottom - lastRow.top);
      } else bounds = { top: 0, bottom: height };
      sizeFilters(navEl.clientWidth);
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
      const picked = aim === null ? undefined : rows.find((r) => r.id === aim);
      if (aim !== null && !picked) aim = null;
      // a picked row: right on it; else where the list is
      const p = picked ? (picked.top + picked.bottom) / 2 : cardPoint(viewPoint(view, max > 0 ? scroller.scrollTop / max : 0), sections);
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
      if (warp) {
        // the warp itself grows and shrinks; the glass is there whole or not at all
        setWarp(shown);
        glass.style.opacity = shown > 0 ? '1' : '0';
      } else glass.style.opacity = shown.toFixed(3);
    };

    const keepInView = (dt: number) => {
      if (!follow || !scrolls) return;
      const view = navEl.clientHeight;
      const max = height - view;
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
    const wake = () => {
      active = true;
      window.clearTimeout(idle);
      idle = window.setTimeout(() => {
        active = false;
        aim = null;
        kick();
      }, IDLE_MS);
    };
    const onScroll = () => {
      follow = true;
      wake();
      measureTarget();
      kick();
    };
    // the card scrolled by hand: stop steering it until the list moves again
    const onCardScroll = () => {
      follow = false;
    };
    // a row picked on the card: the list goes there, and the lens lands right on the row
    const onPick = (e: MouseEvent) => {
      const row = (e.target as Element | null)?.closest?.<HTMLElement>('[data-lens-row]');
      if (!row || !navEl.contains(row)) return;
      aim = row.dataset.lensRow ?? null;
      wake();
      measureTarget();
      kick();
    };
    // the page moved by hand: back to following where the list is
    const onHand = () => {
      aim = null;
    };
    const onKey = (e: KeyboardEvent) => {
      if (SCROLL_KEYS.has(e.key)) aim = null;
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
    navEl.addEventListener('click', onPick, true);
    scroller.addEventListener('wheel', onHand, { passive: true });
    scroller.addEventListener('touchstart', onHand, { passive: true });
    scroller.addEventListener('pointerdown', onHand, { passive: true });
    window.addEventListener('keydown', onKey);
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
      navEl.removeEventListener('click', onPick, true);
      scroller.removeEventListener('wheel', onHand);
      scroller.removeEventListener('touchstart', onHand);
      scroller.removeEventListener('pointerdown', onHand);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', remeasure);
      ro?.disconnect();
      mo?.disconnect();
      navEl.style.overflowY = '';
      glass.remove();
      filterHost?.remove();
      for (const r of rows) {
        r.el.style.transform = '';
        delete r.el.dataset.lens;
      }
    };
  }, [main, nav, enabled]);
}
