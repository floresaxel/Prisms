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
import { pentagonRing } from '@prisms/ui/model/pentagon';
import { VISION_MARKS as MARKS, type PentagonCount } from '@prisms/ui/model/vision-mark';

export type { PentagonCount };

/** A mark's width, px: what a column of marks leaves for its widest. */
export const visionMarkWidth = (count: PentagonCount): number => MARKS[count].width;

/** Where a vision's mark would be when there is none: one pentagon, dashed and empty. */
export function NoVisionMark() {
  return (
    <svg className="px-vmark px-vmark--none" width="13" viewBox="-8 -8.2 16 15.4" aria-hidden="true">
      <path d={pentagonRing(7.3)} />
    </svg>
  );
}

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
