/**
 * What a check-off circle (`.px-ckb`) holds: its tick, over a face that shows once the
 * task is done — a green rounded pentagon, the app's shape, where the circle was.
 *
 * The face is an inline SVG (not a clip-path or mask on the button: those give a list
 * row's check a compositor layer of its own, which scrolls out of step with its row).
 * Its outline is drawn the same way in both shapes — five corner arcs and five sides,
 * the circle being the pentagon whose corners are as round as it is wide (sides of no
 * length) — so CSS can morph one into the other through `d`: when a task is checked off
 * the circle fills green and turns into the pentagon (theme.css `.px-row-ghost--done`),
 * and a reopened task's pentagon turns back into an empty circle. The two paths are
 * repeated in theme.css (`--px-ckb-circle`, `--px-ckb-pent` there).
 */
import { Ic } from '@prisms/ui';

/** The circle, as a "pentagon" with corner radius = inradius = 8.5, in a 17×17 box. */
export const CHECK_CIRCLE_PATH =
  'M3.504 1.623A8.5 8.5 0 0 1 13.496 1.623L13.496 1.623A8.5 8.5 0 0 1 16.584 11.127L16.584 11.127A8.5 8.5 0 0 1 8.5 17L8.5 17A8.5 8.5 0 0 1 0.416 11.127L0.416 11.127A8.5 8.5 0 0 1 3.504 1.623L3.504 1.623Z';

export function CheckFace() {
  return (
    <>
      <svg className="px-ckb-face" viewBox="0 0 17 17" aria-hidden="true">
        <path d={CHECK_CIRCLE_PATH} />
      </svg>
      <Ic name="check" />
    </>
  );
}
