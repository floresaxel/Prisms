/**
 * A project's pentagon at any size (Plan › Projects): the same grammar as
 * `ProjectDot` and Roadmap's doors — the band thickens inward with completion,
 * in the vision's colour, and closes solid at 100 %. A finished project is the
 * solid pentagon with a white tick; one waiting on unfinished work, with
 * nothing done yet, is a grey dashed outline (Roadmap's "waiting" door).
 *
 * Inline SVG, never a CSS clip-path: lists of these scroll, and a clip-path
 * would get its own compositor layer that drifts out of step with the page.
 * A running timer is not drawn here — rows wear the shared `RunningDot`.
 */
import { useMemo } from 'react';

import type { ProjectStanding } from '../projects-model';
import { PENTAGON_HEIGHT, PENTAGON_WIDTH, pentagonRing } from './pentagon';
import { pentagonPath } from './ProjectDot';

/** The pentagon's box, with a little room for the dashed outline's stroke. */
const PAD = 0.1;
const VIEWBOX = `${-PENTAGON_WIDTH / 2 - PAD} ${-1 - PAD} ${PENTAGON_WIDTH + 2 * PAD} ${PENTAGON_HEIGHT + 2 * PAD}`;
const OUTER_RING = pentagonRing(1);
/** The tick inside a finished pentagon (the pentagon's centroid sits a little low). */
const TICK = 'M -0.36 0.08 L -0.1 0.33 L 0.38 -0.17';

export function ProjectEmblem({
  color,
  pct,
  standing,
  size = 18,
}: {
  color: string;
  pct: number;
  standing: ProjectStanding;
  size?: number;
}) {
  const done = standing === 'done';
  const waiting = standing === 'blocked' && pct <= 0;
  const band = useMemo(() => pentagonPath(done ? 100 : pct), [done, pct]);
  return (
    <svg
      className="px-pj-emblem"
      viewBox={VIEWBOX}
      width={size}
      height={(size * (PENTAGON_HEIGHT + 2 * PAD)) / (PENTAGON_WIDTH + 2 * PAD)}
      aria-hidden="true"
      data-standing={standing}
    >
      {waiting ? (
        <path
          d={OUTER_RING}
          fill="none"
          stroke="var(--px-faint)"
          strokeWidth={0.13}
          strokeDasharray="0.24 0.18"
          strokeLinejoin="round"
        />
      ) : (
        <path d={band} fill={color} fillRule="evenodd" />
      )}
      {done && (
        <path d={TICK} fill="none" stroke="#fff" strokeWidth={0.2} strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}
