/**
 * A project's pentagon, as numbers: the colour of the vision it belongs to, how
 * complete it is, and the outline whose line thickens inward with completion.
 * The web's `ProjectDot`/`ProjectEmblem` and the phone app's marks draw it.
 */
import { ancestorsOf, canonicalCompletion, type StepsByTask, type TreeIndex } from '@prisms/core';

import { visionColorOf, visionHex } from '../index';

import { PENTAGON_HEIGHT, PENTAGON_INRADIUS, pentagonRing } from './pentagon';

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

/** The project's completion, 0–100 (core's `canonicalCompletion`). Cached per tree and steps snapshot. */
export function projectCompletion(tree: TreeIndex, steps: StepsByTask, projectId: string): number {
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

/** A completion as a whole number to read, which never says 100 while something is still open (as `donePercentLabel`). */
export const completionLabel = (percent: number): number => (percent < 100 ? Math.min(99, Math.round(percent)) : 100);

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
