import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';

import { refractionMap } from '../glass-refract';
import { svgBackdrop } from './useLegendLens';

/** How wide the rim's bend is (px), and the most it shifts what is behind (px, green; red a little more, blue a little less). */
const BEVEL = 14;
const SHIFT = 10;
const SPREAD = 0.14;

const SVG_NS = 'http://www.w3.org/2000/svg';
let seq = 0;

/**
 * A toast that is a pane of clear glass (theme.css .px-rf-toast): where the
 * engine draws an SVG filter as a backdrop (Chromium), what is behind bends round
 * its rounded rim (glass-refract.ts) with the colours parting a little, and is
 * a touch more vivid through it. Elsewhere theme.css's light blur stands in.
 * The map is rebuilt whenever the toast changes size (a new message).
 */
export function GlassToast({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !svgBackdrop()) return undefined;
    const id = `px-glass-${++seq}`;
    const host = document.createElementNS(SVG_NS, 'svg');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
    const f = document.createElementNS(SVG_NS, 'filter');
    f.id = id;
    for (const [k, v] of Object.entries({ filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB', x: '0', y: '0' })) f.setAttribute(k, v);
    const add = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] => {
      const n = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      f.appendChild(n);
      return n;
    };
    const map = add('feImage', { x: '0', y: '0', preserveAspectRatio: 'none', result: 'map' });
    (['r', 'g', 'b'] as const).forEach((c, i) => {
      add('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: (2 * SHIFT * (1 + SPREAD * (1 - i))).toFixed(2), xChannelSelector: 'R', yChannelSelector: 'G', result: `d${c}` });
    });
    add('feColorMatrix', { in: 'dr', type: 'matrix', values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'cr' });
    add('feColorMatrix', { in: 'dg', type: 'matrix', values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'cg' });
    add('feColorMatrix', { in: 'db', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0', result: 'cb' });
    add('feComposite', { in: 'cr', in2: 'cg', operator: 'arithmetic', k2: '1', k3: '1', result: 'rg' });
    add('feComposite', { in: 'rg', in2: 'cb', operator: 'arithmetic', k2: '1', k3: '1', result: 'bent' });
    // a hair of softening, and a little more colour, as through real glass
    add('feGaussianBlur', { in: 'bent', stdDeviation: '0.5', result: 'soft' });
    add('feColorMatrix', { in: 'soft', type: 'saturate', values: '1.45' });
    host.appendChild(f);
    document.body.appendChild(host);

    const canvas = document.createElement('canvas');
    let size = '';
    const build = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      const key = `${w}x${h}x${r}`;
      if (!w || !h || key === size) return;
      size = key;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.putImageData(new ImageData(refractionMap(w, h, r, BEVEL), w, h), 0, 0);
      map.setAttribute('href', canvas.toDataURL());
      for (const n of [f, map]) {
        n.setAttribute('width', String(w));
        n.setAttribute('height', String(h));
      }
      el.style.setProperty('backdrop-filter', `url(#${id})`);
    };
    build();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(build);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      host.remove();
      el.style.removeProperty('backdrop-filter');
    };
  }, []);

  return (
    <div ref={ref} className={className} {...rest}>
      {children}
    </div>
  );
}
