/**
 * The Threshold mark as a small progress sign: a pentagon with a smaller one
 * standing on the same floor inside it, which grows with `share` (0…1). `done`
 * fills the whole shape and ticks it.
 *
 * Inline SVG, not a clip-path: a clip-path gives a mark in a scrolling list its own
 * compositor layer, which scrolls out of step with its row.
 */
import { PENTAGON_INRADIUS, pentagonRing } from './pentagon';

const OUTER = 0.9;
const TICK = 'M-0.4 0.02 L-0.12 0.3 L0.42 -0.26';
const RING = pentagonRing(OUTER);
/** Where the shapes stand: the pentagon's bottom side. */
const FLOOR = OUTER * PENTAGON_INRADIUS;

export function Door({ share, hex, size = 16, done = false }: { share: number; hex: string; size?: number; done?: boolean }) {
  const line = size < 22 ? 0.2 : 0.14;
  const inner = 0.18 + 0.6 * Math.min(1, Math.max(0, share));
  return (
    <svg className="px-door-mark" width={(size * 1.051).toFixed(2)} height={size} viewBox="-1.06 -1.08 2.12 2.02" aria-hidden="true">
      <path d={RING} fill={done ? hex : 'none'} stroke={hex} strokeWidth={line} strokeLinejoin="round" />
      {done ? (
        <path d={TICK} fill="none" stroke="#fff" strokeWidth={0.2} strokeLinecap="round" strokeLinejoin="round" />
      ) : (
        share > 0.005 && <path d={RING} fill={hex} transform={`translate(0 ${(FLOOR * (1 - inner)).toFixed(3)}) scale(${inner.toFixed(3)})`} />
      )}
    </svg>
  );
}
