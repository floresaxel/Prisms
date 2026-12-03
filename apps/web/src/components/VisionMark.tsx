/**
 * A vision's small mark (Vision tab, Roadmap tab): a double pentagon. The solid
 * pentagon in the vision's colour, with a thin outline pentagon around it, offset
 * evenly from every side, same colour.
 *
 * An inline SVG, not a CSS clip-path: a non-rectangular clip-path gets its own
 * compositor mask layer, which scrolls out of step with the page.
 */
import { offsetRadius, PENTAGON_HEIGHT, PENTAGON_WIDTH, pentagonRing } from './pentagon';

/** The outline's outer height, px: the mark's overall size. */
const OUTER_HEIGHT = 18.15;
/** Space between the solid pentagon's sides and the outline's inner edge, px. */
const GAP = 2.25;
/** The outline's thickness, px. */
const LINE = 1.25;

// measured inward from the outline, so widening the gap shrinks the solid pentagon
const RING_OUTER_R = OUTER_HEIGHT / PENTAGON_HEIGHT;
const RING_INNER_R = offsetRadius(RING_OUTER_R, -LINE);
const SOLID_R = offsetRadius(RING_INNER_R, -GAP);

/** The whole mark's box, in px (the outline's bounding box). */
export const VISION_MARK_SIZE = { width: RING_OUTER_R * PENTAGON_WIDTH, height: RING_OUTER_R * PENTAGON_HEIGHT };

const VIEWBOX = `${(-VISION_MARK_SIZE.width / 2).toFixed(4)} ${(-RING_OUTER_R).toFixed(4)} ${VISION_MARK_SIZE.width.toFixed(4)} ${VISION_MARK_SIZE.height.toFixed(4)}`;
const RING = pentagonRing(RING_OUTER_R) + pentagonRing(RING_INNER_R);
const SOLID = pentagonRing(SOLID_R);

export function VisionMark({ hex, color, testId }: { hex: string; color?: string; testId?: string }) {
  return (
    <svg
      className="px-vmark"
      width={VISION_MARK_SIZE.width.toFixed(2)}
      height={VISION_MARK_SIZE.height.toFixed(2)}
      viewBox={VIEWBOX}
      style={{ fill: hex }}
      aria-hidden="true"
      data-testid={testId}
      data-color={color}
    >
      <path className="px-vmark-ring" d={RING} fillRule="evenodd" />
      <path className="px-vmark-solid" d={SOLID} />
    </svg>
  );
}
