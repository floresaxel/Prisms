/**
 * Analytics › Project completion › Landscape, without a DOM: every unfinished
 * project placed by how far along it is (across) against either the estimated
 * time it still needs or the time already logged on it (up the side).
 *
 * Three things keep it honest and readable:
 *   • the side axis is a square-root scale, so the many short projects spread
 *     out instead of piling on the floor under one long one;
 *   • a project whose open tasks carry no estimate is not drawn as "0m left":
 *     on the Time left axis it sits in its own "No estimate" lane under the field;
 *   • finished projects and projects with no tasks are left off (the list view
 *     folds them), so the field only holds work that can still move.
 *
 * The "close out next" zone — at least half done, two hours or less estimated
 * left — is what the card is for: those projects are listed under the field.
 */
import { formatAxisMinutes, niceHourScale } from './analytics-hours';
import type { ProjectProgress } from './project-completion';

export type LandscapeMeasure = 'left' | 'logged';

export const LANDSCAPE_MEASURES: readonly { value: LandscapeMeasure; label: string; axis: string }[] = [
  { value: 'left', label: 'Time left', axis: 'Estimated time left' },
  { value: 'logged', label: 'Time logged', axis: 'Time logged' },
];

/** At least this done… */
export const CLOSE_OUT_PERCENT = 50;
/** …and no more than this much estimated left. */
export const CLOSE_OUT_MINUTES = 120;

export interface LandscapeDot {
  readonly progress: ProjectProgress;
  /** Completion, 0..1 across. */
  readonly x: number;
  /** Up the side, 0..1 (square-root scale); null = the "No estimate" lane. */
  readonly y: number | null;
  /** The minutes the side axis measures for this project. */
  readonly minutes: number;
  readonly loggedMinutes: number;
  readonly closeOut: boolean;
}

export interface LandscapeModel {
  readonly measure: LandscapeMeasure;
  readonly dots: readonly LandscapeDot[];
  /** Top of the side axis, in minutes. */
  readonly ceilingMinutes: number;
  readonly ticks: readonly { minutes: number; y: number; label: string }[];
  /** Where the close-out zone's top edge sits (0..1), on the Time left axis only. */
  readonly closeOutY: number | null;
  /** Close-out projects: least time left first, then the furthest along. */
  readonly closeOut: readonly LandscapeDot[];
  /** True when at least one project sits in the "No estimate" lane. */
  readonly hasLane: boolean;
  /** Finished or task-less projects that are not drawn. */
  readonly leftOff: number;
}

export function isCloseOut(p: ProjectProgress): boolean {
  return (p.state === 'active' || p.state === 'todo') && p.percent >= CLOSE_OUT_PERCENT && p.openMinutes <= CLOSE_OUT_MINUTES;
}

const sqrtFrac = (minutes: number, ceiling: number) => (ceiling > 0 ? Math.sqrt(Math.min(1, Math.max(0, minutes / ceiling))) : 0);

/** Closest two ticks may sit up the (0..1) side axis. */
const TICK_GAP = 0.14;

/**
 * The linear scale's ticks plus 15m / 30m / 1h underneath (a square-root axis
 * stretches the bottom, which would otherwise be one long empty gap), keeping
 * only ticks far enough apart to read.
 */
function sqrtTicks(linear: readonly number[], ceiling: number): { minutes: number; y: number; label: string }[] {
  const candidates = [...new Set([0, 15, 30, 60, ...linear])].filter((m) => m <= ceiling).sort((a, b) => a - b);
  const kept: { minutes: number; y: number; label: string }[] = [];
  // walk down from the top so the ceiling always keeps its tick
  for (const m of [...candidates].reverse()) {
    const y = sqrtFrac(m, ceiling);
    const last = kept[kept.length - 1];
    if (last && last.y - y < TICK_GAP && m !== 0) continue;
    if (last && m === 0 && last.y < TICK_GAP) kept.pop();
    kept.push({ minutes: m, y, label: formatAxisMinutes(m, ceiling) });
  }
  return kept.reverse();
}

export function buildCompletionLandscape(
  projects: readonly ProjectProgress[],
  measure: LandscapeMeasure,
  loggedMinutes: ReadonlyMap<string, number>,
): LandscapeModel {
  const live = projects.filter((p) => p.state === 'active' || p.state === 'todo');
  const leftOff = projects.length - live.length;
  const logged = (p: ProjectProgress) => Math.max(0, loggedMinutes.get(p.project.id) ?? 0);
  const valueOf = (p: ProjectProgress) => (measure === 'left' ? p.openMinutes : logged(p));
  // On Time left, nothing estimated (yet something open) is "unknown", not zero.
  const inLane = (p: ProjectProgress) => measure === 'left' && p.openMinutes <= 0;

  const rawMax = live.reduce((m, p) => (inLane(p) ? m : Math.max(m, valueOf(p))), 0);
  const scale = niceHourScale(Math.max(rawMax, measure === 'left' ? CLOSE_OUT_MINUTES : 60), 3);
  const ceiling = scale.ceilingMinutes;

  const dots: LandscapeDot[] = live.map((p) => ({
    progress: p,
    x: Math.min(1, Math.max(0, p.percent / 100)),
    y: inLane(p) ? null : sqrtFrac(valueOf(p), ceiling),
    minutes: valueOf(p),
    loggedMinutes: logged(p),
    closeOut: isCloseOut(p),
  }));

  const closeOut = dots
    .filter((d) => d.closeOut)
    .sort(
      (a, b) =>
        a.progress.openMinutes - b.progress.openMinutes ||
        b.progress.percent - a.progress.percent ||
        a.progress.project.title.localeCompare(b.progress.project.title),
    );

  return {
    measure,
    dots,
    ceilingMinutes: ceiling,
    ticks: sqrtTicks(scale.ticks, ceiling),
    closeOutY: measure === 'left' ? sqrtFrac(CLOSE_OUT_MINUTES, ceiling) : null,
    closeOut,
    hasLane: dots.some((d) => d.y === null),
    leftOff,
  };
}
