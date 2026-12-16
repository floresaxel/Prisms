/**
 * A vision's small mark: nested pentagons in the vision's colour, a solid one in the
 * middle with thin outline pentagons around it, each offset evenly from every side.
 *
 * It is a double pentagon everywhere but the Vision tab, where the count says how the
 * vision stands among the others (vision-achieved: `visionPentagons`). The Personal
 * vision is the exception: always a single one, in the gray only it wears.
 *
 * An inline SVG, not a CSS clip-path: a non-rectangular clip-path gets its own
 * compositor mask layer, which scrolls out of step with the page.
 */
import { PERSONAL_VISION_HEX } from '@prisms/ui';

import { offsetRadius, PENTAGON_HEIGHT, PENTAGON_WIDTH, pentagonRing } from './pentagon';

/** How many pentagons a mark nests, the solid one included. */
export type PentagonCount = 1 | 2 | 3 | 4;

interface MarkSpec {
  /** The outermost pentagon's height, px: the mark's overall size. */
  height: number;
  /** Space between one pentagon's sides and the next one's, px. */
  gap: number;
}

/** Each outline's thickness, px. */
const LINE = 1.25;

// More pentagons need more room to stay apart, so the mark grows a little with the count.
const SPECS: Record<PentagonCount, MarkSpec> = {
  1: { height: 14, gap: 0 },
  2: { height: 18.15, gap: 2.25 },
  3: { height: 22, gap: 1.75 },
  4: { height: 26, gap: 1.65 },
};

function drawMark(count: PentagonCount) {
  const { height: outer, gap } = SPECS[count];
  const r = outer / PENTAGON_HEIGHT;
  const width = r * PENTAGON_WIDTH;
  // measured inward from the outermost, so the solid pentagon takes what is left
  const rings: string[] = [];
  let at = r;
  for (let i = 1; i < count; i++) {
    const inner = offsetRadius(at, -LINE);
    rings.push(pentagonRing(at) + pentagonRing(inner));
    at = offsetRadius(inner, -gap);
  }
  return {
    width,
    height: outer,
    viewBox: `${(-width / 2).toFixed(4)} ${(-r).toFixed(4)} ${width.toFixed(4)} ${outer.toFixed(4)}`,
    rings,
    solid: pentagonRing(at),
  };
}

const MARKS: Record<PentagonCount, ReturnType<typeof drawMark>> = { 1: drawMark(1), 2: drawMark(2), 3: drawMark(3), 4: drawMark(4) };

/** A mark's width, px: what a column of marks leaves for its widest. */
export const visionMarkWidth = (count: PentagonCount): number => MARKS[count].width;

export function VisionMark({ hex, color, testId, pentagons: count = 2 }: { hex: string; color?: string; testId?: string; pentagons?: PentagonCount }) {
  const pentagons = hex === PERSONAL_VISION_HEX ? 1 : count;
  const mark = MARKS[pentagons];
  return (
    <svg
      className="px-vmark"
      width={mark.width.toFixed(2)}
      height={mark.height.toFixed(2)}
      viewBox={mark.viewBox}
      style={{ fill: hex }}
      aria-hidden="true"
      data-testid={testId}
      data-color={color}
      data-pentagons={pentagons}
    >
      {mark.rings.map((d) => (
        <path key={d} className="px-vmark-ring" d={d} fillRule="evenodd" />
      ))}
      <path className="px-vmark-solid" d={mark.solid} />
    </svg>
  );
}
