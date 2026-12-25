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

import type { TreeIndex } from '@prisms/core';
import { projectTone, useNodeTree } from '@prisms/ui';
import { pentagonPath, projectCompletion, projectVisionHex } from '@prisms/ui/model/project-mark';

import { useStepsByTask } from '../task-steps';
import { PENTAGON_HEIGHT, PENTAGON_WIDTH } from './pentagon';

export { pentagonPath, projectVisionHex };

/** The project's completion, 0–100 (0 for an unknown project or one with no tasks). */
function useCompletion(tree: TreeIndex, projectId: string | null): number {
  const steps = useStepsByTask();
  return useMemo(() => (projectId === null ? 0 : projectCompletion(tree, steps, projectId)), [tree, projectId, steps]);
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
