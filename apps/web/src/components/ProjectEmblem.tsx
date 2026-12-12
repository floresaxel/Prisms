/**
 * Sculptural pentagon progress emblem for Plan › Projects.
 *
 * Mirrors Prisms' signature pentagon grammar (`ProjectDot` / `RoadmapFlow Door`),
 * scaled up for cards, headers, and the detail inspector: the pentagon's band
 * thickens inward linearly with completion %, closing solid at 100% with a
 * crisp checkmark. Blocked projects at 0% show an amber dashed outline; a live
 * running timer adds a subtle Door-Blue beacon dot.
 */
import { useMemo } from 'react';

import type { ProjectStanding } from '../projects-model';
import { PENTAGON_HEIGHT, PENTAGON_WIDTH, pentagonRing } from './pentagon';
import { pentagonPath } from './ProjectDot';

const VIEWBOX = `${-PENTAGON_WIDTH / 2 - 0.12} -1.12 ${PENTAGON_WIDTH + 0.24} ${PENTAGON_HEIGHT + 0.24}`;
const OUTER_RING = pentagonRing(1);

export function ProjectEmblem({
  color,
  pct,
  standing,
  size = 34,
  isRunning = false,
}: {
  color: string;
  pct: number;
  standing: ProjectStanding;
  size?: number;
  isRunning?: boolean;
}) {
  const filled = standing === 'done' ? 100 : pct;
  const band = useMemo(() => pentagonPath(filled), [filled]);
  const strokeColor = standing === 'blocked' && filled <= 0 ? 'var(--px-amber)' : standing === 'done' ? 'var(--px-green)' : color;

  return (
    <span
      className={`px-pj-emblem px-pj-emblem--${standing}${isRunning ? ' px-pj-emblem--run' : ''}`}
      style={{ width: size, height: size, ['--pj-c' as string]: color }}
      aria-hidden="true"
    >
      <svg viewBox={VIEWBOX} width={size} height={size}>
        {/* Soft interior tint */}
        <path
          d={OUTER_RING}
          fill={standing === 'done' ? 'var(--px-green)' : color}
          fillOpacity={standing === 'done' ? 0.18 : 0.09}
        />
        {standing === 'blocked' && filled <= 0 ? (
          <path
            d={OUTER_RING}
            fill="none"
            stroke="var(--px-amber)"
            strokeWidth={0.14}
            strokeDasharray="0.26 0.2"
            strokeLinejoin="round"
          />
        ) : (
          <path d={band} fill={strokeColor} fillRule="evenodd" />
        )}
        {standing === 'done' && (
          <path
            d="M -0.34 0.04 L -0.08 0.30 L 0.40 -0.22"
            fill="none"
            stroke="#ffffff"
            strokeWidth={0.22}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>
      {isRunning && <span className="px-pj-emblem-live" title="Timer running" />}
    </span>
  );
}
