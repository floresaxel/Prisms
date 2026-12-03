/**
 * The small pentagon beside a project's name, in the colour of the vision the
 * project belongs to (the colour picked for that vision, so everything under one
 * vision reads as one tint). A project with no vision above it — not reachable in
 * a well-formed tree — keeps its id-derived tone.
 *
 * It is an OUTLINE whose line thickens with the project's completion: a thin line
 * at 0 %, a solid pentagon at 100 % (core's `canonicalCompletion`, estimate-weighted).
 */
import { useMemo } from 'react';

import { ancestorsOf, canonicalCompletion, type TreeIndex } from '@prisms/core';
import { projectTone, useNodeTree, visionColorOf, visionHex } from '@prisms/ui';

/** The vision's hex for `projectId`, or null when no vision sits above it. */
export function projectVisionHex(tree: TreeIndex, projectId: string): string | null {
  const vision = ancestorsOf(tree, projectId).find((a) => a.node_type === 'vision');
  return vision ? visionHex(visionColorOf(vision)) : null;
}

/** The project's completion, 0–100 (0 for an unknown project or one with no tasks). */
function useCompletion(tree: TreeIndex, projectId: string | null): number {
  return useMemo(() => (projectId === null ? 0 : canonicalCompletion(projectId, tree).percent), [tree, projectId]);
}

/**
 * `projectId` may be null (a row whose project is unknown): that keeps the old
 * neutral tone, like every other pentagon that has no vision to take a colour from.
 */
export function ProjectDot({ tree, projectId }: { tree: TreeIndex; projectId: string | null }) {
  const hex = projectId === null ? null : projectVisionHex(tree, projectId);
  const percent = useCompletion(tree, projectId);
  return (
    <Pentagon
      tone={hex ? undefined : projectTone(projectId)}
      hex={hex ?? undefined}
      percent={percent}
      testId={projectId === null ? undefined : `project-dot-${projectId}`}
    />
  );
}

/** A pentagon in the id-derived tone, for the rows that don't take a vision colour yet. */
export function PentagonTone({ projectId }: { projectId: string | null }) {
  const percent = useCompletion(useNodeTree(), projectId);
  return <Pentagon tone={projectTone(projectId)} percent={percent} />;
}

// A regular pentagon of circumradius 1, point up, centred on the origin. The viewBox
// is its exact bounding box (1.902 : 1.809, the `.px-pdot` box's proportions).
const VERTICES: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [0.951057, -0.309017],
  [0.587785, 0.809017],
  [-0.587785, 0.809017],
  [-0.951057, -0.309017],
];
const VIEWBOX = '-0.951057 -1 1.902113 1.809017';
/** Centre to the middle of a side: the band can't be thicker than this (= solid). */
const INRADIUS = 0.809017;
/** Units per CSS px: `.px-pdot` is 10px tall over the 1.809 of the viewBox. */
const UNITS_PER_PX = 1.809017 / 10;
/** The line at 0 %. */
const MIN_LINE = 1.25 * UNITS_PER_PX;

/**
 * The pentagon's path: the outline as a filled band between the outer pentagon and
 * a smaller one inside it (even-odd), so it grows INWARD only — the outer size never
 * changes — and closes into a solid pentagon at 100 %. Band width runs linearly from
 * `MIN_LINE` (0 %) to the inradius (100 %).
 */
export function pentagonPath(percent: number): string {
  const p = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0)) / 100;
  const line = MIN_LINE + (INRADIUS - MIN_LINE) * p;
  const inner = (INRADIUS - line) / INRADIUS; // the inner pentagon's scale
  const ring = (s: number) =>
    `M${VERTICES.map(([x, y]) => `${(x * s).toFixed(4)} ${(y * s).toFixed(4)}`).join('L')}Z`;
  return inner > 0.001 ? ring(1) + ring(inner) : ring(1);
}

/**
 * Drawn as an inline SVG path, NOT a CSS `clip-path`: a non-rectangular clip-path
 * gets its own compositor mask layer, and that layer scrolls out of step with the
 * page (the pentagons lag behind or run ahead of their rows). An SVG is painted
 * into the same layer as the row, so it moves with the page.
 */
function Pentagon({ tone, hex, percent, testId }: { tone?: ReturnType<typeof projectTone>; hex?: string; percent: number; testId?: string }) {
  const d = useMemo(() => pentagonPath(percent), [percent]);
  return (
    <svg
      className={`px-pdot${tone ? ` px-pdot--${tone}` : ''}`}
      style={hex ? { fill: hex } : undefined}
      viewBox={VIEWBOX}
      preserveAspectRatio="none"
      aria-hidden="true"
      data-vision-colour={hex}
      data-completion={Math.round(percent)}
      data-testid={testId}
    >
      <path d={d} fillRule="evenodd" />
    </svg>
  );
}
