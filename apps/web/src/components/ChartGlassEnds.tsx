/**
 * Glass over the left and right ends of a chart that scrolls sideways
 * (chart-pan.ts) — the same look as the glass ends of a scrolling list
 * (glass-edges.ts), drawn in SVG from the chart itself: a live copy of the
 * chart (`<use>`) is magnified toward the card's edge (an feDisplacementMap
 * lens, a little harder in the last few px), softened and given way to the
 * card toward the edge, with a thin line of light along it. Over the strip's
 * inner side the glass hands over to the chart itself, with no seam. Each end
 * eases in as it is left and out as it is reached (the parent sets the
 * `data-on` of `.px-glass-end--l` / `--r`).
 *
 * The copy references the chart's moving group, so it is always the chart
 * exactly where it is drawn this frame.
 */
import { memo } from 'react';

/** The longest the glass reaches in from an end, and the most of the width it may take (as the list glass). */
const MAX_LEN = 72;
const MAX_SHARE = 0.3;
const MAG = 0.2; // how far in the edge samples from, as a share of the strip
const RIM = 6; // the last few px, where it refracts harder
const PULL = 3; // how much harder, px
const FADE = 0.5; // how much gives way to the card at the very edge
/** Distances from the edge the curves are sampled at, as shares of the strip. */
const STEPS = [0, 0.02, 0.05, 0.08, 0.12, 0.17, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.875, 1];

export function glassLen(width: number): number {
  return Math.min(MAX_LEN, Math.round(width * MAX_SHARE));
}

const svgUrl = (inner: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="10" viewBox="0 0 100 10" preserveAspectRatio="none">${inner}</svg>`)}`;

/** A horizontal gradient image; `stop(s)` describes the stop at share `s` in from the card's edge, laid out for that side. */
function strip(side: 'l' | 'r', stop: (s: number) => string): string {
  const stops = STEPS.map((s) => `<stop offset="${side === 'l' ? s : 1 - s}" ${stop(s)}/>`);
  if (side === 'r') stops.reverse();
  return svgUrl(`<linearGradient id="g">${stops.join('')}</linearGradient><rect width="100" height="10" fill="url(#g)"/>`);
}

/**
 * The lens' strength at share `s` in from the edge: most at the edge, none by
 * where the strip starts handing over to the chart (0.75), so the copy and the
 * chart meet exactly there and nothing shows twice.
 */
const lensK = (s: number) => Math.max(0, 1 - s / 0.75) ** 2;

/** The lens: red is 0.5 plus (toward the right) or minus how far inward to sample, over `scale`. */
function lensMap(side: 'l' | 'r', len: number, scale: number): string {
  return strip(side, (s) => {
    const d = s * len;
    const k = lensK(s);
    const off = MAG * len * k + PULL * Math.exp(-d / RIM);
    const r = Math.round(255 * Math.max(0, Math.min(1, 0.5 + ((side === 'l' ? 1 : -1) * off) / scale)));
    return `stop-color="rgb(${r},128,0)"`;
  });
}

/** Where the softening blur shows: most at the edge. */
function blurMap(side: 'l' | 'r'): string {
  return strip(side, (s) => `stop-color="#000" stop-opacity="${Math.pow(lensK(s), 1.3).toFixed(3)}"`);
}

interface Props {
  /** Unique per chart (ids for the filters and gradients). */
  uid: string;
  /** The chart's moving group, by id. */
  href: string;
  width: number;
  height: number;
}

export const ChartGlassEnds = memo(function ChartGlassEnds({ uid, href, width, height }: Props) {
  const len = glassLen(width);
  if (!(len > 8) || !(height > 0)) return null;
  const maxOff = MAG * len + PULL;
  const scale = Math.ceil(maxOff * 2 + 2);
  const reach = Math.ceil(maxOff) + 4;

  const end = (side: 'l' | 'r') => {
    const left = side === 'l';
    const x0 = left ? 0 : width - len;
    const id = `${uid}-${side}`;
    const lens = lensMap(side, len, scale);
    const blur = blurMap(side);
    // gradients run from the edge (offset 0) to the strip's inner side (offset 1)
    const gx = left ? { x1: 0, x2: len } : { x1: width, x2: width - len };
    return (
      <g className={`px-glass-end px-glass-end--${side}`} key={side} aria-hidden="true">
        <defs>
          <filter
            id={`${id}-lens`}
            filterUnits="userSpaceOnUse"
            primitiveUnits="userSpaceOnUse"
            x={left ? 0 : x0 - reach}
            y={0}
            width={len + reach}
            height={height}
            colorInterpolationFilters="sRGB"
          >
            <feImage href={lens} x={x0} y={0} width={len} height={height} preserveAspectRatio="none" result="map" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale={scale} xChannelSelector="R" yChannelSelector="G" result="lens" />
            <feGaussianBlur in="lens" stdDeviation={1.6} result="soft" />
            <feImage href={blur} x={x0} y={0} width={len} height={height} preserveAspectRatio="none" result="bm" />
            <feComposite in="soft" in2="bm" operator="in" result="softEdge" />
            <feMerge>
              <feMergeNode in="lens" />
              <feMergeNode in="softEdge" />
            </feMerge>
          </filter>
          <linearGradient id={`${id}-hand`} gradientUnits="userSpaceOnUse" y1={0} y2={0} {...gx}>
            <stop offset={0} stopColor="#fff" />
            <stop offset={0.75} stopColor="#fff" />
            <stop offset={1} stopColor="#000" />
          </linearGradient>
          <mask id={`${id}-mask`} maskUnits="userSpaceOnUse" x={x0} y={0} width={len} height={height}>
            <rect x={x0} y={0} width={len} height={height} fill={`url(#${id}-hand)`} />
          </mask>
          <linearGradient id={`${id}-fade`} gradientUnits="userSpaceOnUse" y1={0} y2={0} {...gx}>
            {STEPS.map((s) => (
              <stop key={s} offset={s} className="px-glass-end-surf" stopOpacity={(FADE * (1 - s) * (1 - s)).toFixed(3)} />
            ))}
          </linearGradient>
          <linearGradient id={`${id}-rim`} gradientUnits="userSpaceOnUse" y1={0} y2={0} {...gx}>
            {[0, 2, 4, 7, 11, 16, 24].map((d) => (
              <stop key={d} offset={Math.min(1, d / len)} stopColor="#1a2233" stopOpacity={(0.07 * Math.exp(-d / RIM)).toFixed(3)} />
            ))}
          </linearGradient>
          <linearGradient id={`${id}-sheen`} gradientUnits="userSpaceOnUse" y1={0} y2={0} {...gx}>
            {STEPS.map((s) => (
              <stop key={s} offset={s} stopColor="#fff" stopOpacity={(0.05 * (1 - s) * (1 - s)).toFixed(3)} />
            ))}
          </linearGradient>
        </defs>
        <g mask={`url(#${id}-mask)`}>
          {/* the card under the glass, so the chart beneath doesn't show through twice */}
          <rect x={x0} y={0} width={len} height={height} className="px-glass-end-card" />
          <g filter={`url(#${id}-lens)`}>
            <use href={`#${href}`} />
          </g>
          <rect x={x0} y={0} width={len} height={height} fill={`url(#${id}-fade)`} />
          <rect x={x0} y={0} width={len} height={height} fill={`url(#${id}-rim)`} />
          <rect x={x0} y={0} width={len} height={height} fill={`url(#${id}-sheen)`} />
          {/* a thin line of light along the card's edge */}
          <rect x={left ? 0.2 : width - 1.6} y={0} width={1.4} height={height} fill="#fff" fillOpacity={0.9} />
        </g>
      </g>
    );
  };

  return (
    <g className="px-glass-ends" pointerEvents="none">
      {end('l')}
      {end('r')}
    </g>
  );
});
