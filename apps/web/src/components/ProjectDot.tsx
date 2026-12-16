/**
 * The small pentagon beside a project's name, in the colour of the vision the
 * project belongs to (the colour picked for that vision, so everything under one
 * vision reads as one tint). A project with no vision above it — not reachable in
 * a well-formed tree — keeps its id-derived tone.
 *
 * It is an OUTLINE whose line thickens with the project's completion: a thin line
 * at 0 %, a solid pentagon at 100 % (core's `canonicalCompletion`: each task 1, split by its steps).
 */
import { memo, useMemo } from 'react';

import { ancestorsOf, canonicalCompletion, type StepsByTask, type TreeIndex } from '@prisms/core';
import { projectTone, useNodeTree, visionColorOf, visionHex } from '@prisms/ui';

import { useStepsByTask } from '../task-steps';
import { PENTAGON_HEIGHT, PENTAGON_INRADIUS, PENTAGON_WIDTH, pentagonRing } from './pentagon';

const VISION_HEX_CACHE = new WeakMap<TreeIndex, Map<string, string | null>>();

/** The vision's hex for `projectId`, or null when no vision sits above it. Cached per tree snapshot. */
export function projectVisionHex(tree: TreeIndex, projectId: string): string | null {
  let byProj = VISION_HEX_CACHE.get(tree);
  if (byProj) {
    const hit = byProj.get(projectId);
    if (hit !== undefined) return hit;
  } else {
    byProj = new Map();
    VISION_HEX_CACHE.set(tree, byProj);
  }
  const vision = ancestorsOf(tree, projectId).find((a) => a.node_type === 'vision');
  const hex = vision ? visionHex(visionColorOf(vision)) : null;
  byProj.set(projectId, hex);
  return hex;
}

const COMPLETION_CACHE = new WeakMap<TreeIndex, WeakMap<StepsByTask, Map<string, number>>>();

function cachedCompletion(tree: TreeIndex, steps: StepsByTask, projectId: string): number {
  let bySteps = COMPLETION_CACHE.get(tree);
  if (!bySteps) {
    bySteps = new WeakMap();
    COMPLETION_CACHE.set(tree, bySteps);
  }
  let byProj = bySteps.get(steps);
  if (byProj) {
    const hit = byProj.get(projectId);
    if (hit !== undefined) return hit;
  } else {
    byProj = new Map();
    bySteps.set(steps, byProj);
  }
  const pct = canonicalCompletion(projectId, tree, steps).percent;
  byProj.set(projectId, pct);
  return pct;
}

/** The project's completion, 0–100 (0 for an unknown project or one with no tasks). */
function useCompletion(tree: TreeIndex, projectId: string | null): number {
  const steps = useStepsByTask();
  return useMemo(() => (projectId === null ? 0 : cachedCompletion(tree, steps, projectId)), [tree, projectId, steps]);
}

/**
 * `projectId` may be null (a row whose project is unknown): that keeps the old
 * neutral tone, like every other pentagon that has no vision to take a colour from.
 */
export const ProjectDot = memo(function ProjectDot({
  tree,
  projectId,
  testId,
}: {
  tree: TreeIndex;
  projectId: string | null;
  testId?: string | null;
}) {
  const hex = projectId === null ? null : projectVisionHex(tree, projectId);
  const percent = useCompletion(tree, projectId);
  const resolvedTestId = testId === undefined
    ? (projectId === null ? undefined : `project-dot-${projectId}`)
    : (testId ?? undefined);
  return (
    <Pentagon
      tone={hex ? undefined : projectTone(projectId)}
      hex={hex ?? undefined}
      percent={percent}
      testId={resolvedTestId}
    />
  );
});

/** A pentagon in the id-derived tone, for the rows that don't take a vision colour yet. */
export const PentagonTone = memo(function PentagonTone({ projectId }: { projectId: string | null }) {
  const percent = useCompletion(useNodeTree(), projectId);
  return <Pentagon tone={projectTone(projectId)} percent={percent} />;
});

// A regular pentagon of circumradius 1; the viewBox is its exact bounding box
// (1.902 : 1.809, the `.px-pdot` box's proportions).
const VIEWBOX = `${-PENTAGON_WIDTH / 2} -1 ${PENTAGON_WIDTH} ${PENTAGON_HEIGHT}`;
/** Centre to the middle of a side: the band can't be thicker than this (= solid). */
const INRADIUS = PENTAGON_INRADIUS;
/** Units per CSS px: `.px-pdot` is 10px tall over the 1.809 of the viewBox. */
const UNITS_PER_PX = PENTAGON_HEIGHT / 10;
/** The line at 0 %. */
const MIN_LINE = 1.25 * UNITS_PER_PX;

const PATH_CACHE = new Map<number, string>();

/**
 * The pentagon's path: the outline as a filled band between the outer pentagon and
 * a smaller one inside it (even-odd), so it grows INWARD only — the outer size never
 * changes — and closes into a solid pentagon at 100 %. Band width runs linearly from
 * `MIN_LINE` (0 %) to the inradius (100 %).
 */
export function pentagonPath(percent: number): string {
  const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
  const key = Math.round(clamped * 10);
  const hit = PATH_CACHE.get(key);
  if (hit !== undefined) return hit;
  const p = clamped / 100;
  const line = MIN_LINE + (INRADIUS - MIN_LINE) * p;
  const inner = (INRADIUS - line) / INRADIUS; // the inner pentagon's scale
  const d = inner > 0.001 ? pentagonRing(1) + pentagonRing(inner) : pentagonRing(1);
  if (PATH_CACHE.size < 1024) PATH_CACHE.set(key, d);
  return d;
}

/**
 * Drawn as an inline SVG path, NOT a CSS `clip-path`: a non-rectangular clip-path
 * gets its own compositor mask layer, and that layer scrolls out of step with the
 * page (the pentagons lag behind or run ahead of their rows). An SVG is painted
 * into the same layer as the row, so it moves with the page.
 */
const Pentagon = memo(function Pentagon({ tone, hex, percent, testId }: { tone?: ReturnType<typeof projectTone>; hex?: string; percent: number; testId?: string }) {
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
});
