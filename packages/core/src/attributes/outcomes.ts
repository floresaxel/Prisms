/**
 * What a roadmap says it is for, and what each project does toward it, kept in
 * `attributes`: outcomes on the roadmap (`outcomes`), and on a project what it
 * delivers, its "done when", its rough size and its critical flag.
 */

export type ProjectSize = 'S' | 'M' | 'L';
export const PROJECT_SIZES: readonly { value: ProjectSize; label: string }[] = [
  { value: 'S', label: 'Small' },
  { value: 'M', label: 'Medium' },
  { value: 'L', label: 'Large' },
];

export interface FlowOutcome {
  readonly id: string;
  /** Short name: the row / group label. */
  readonly name: string;
  /** What has to be true. */
  readonly statement: string;
  /** How you'll know it is. */
  readonly measure: string;
  /** Free-flow spot of its pentagon, once it has been put somewhere. */
  readonly x?: number;
  readonly y?: number;
  /** Flagged as critical: it, everything that delivers it and all they wait on glow (`criticalPath`). */
  readonly critical?: boolean;
  /**
   * Vision-driven: it comes true once this OTHER vision is achieved (vision-achieved.ts),
   * and any project delivering it is done too. Absent: its projects alone make it true.
   */
  readonly visionId?: string;
}

export interface ProjectExtras {
  readonly outcomeId: string | null;
  readonly doneWhen: string;
  readonly size: ProjectSize | null;
}

type Attrs = Readonly<Record<string, unknown>>;
const MAX_OUTCOMES = 24;
const MAX_TEXT = 2000;

const str = (v: unknown, max = MAX_TEXT): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The roadmap's outcomes, in order. Anything malformed is dropped, never thrown. */
export function readOutcomes(attributes: unknown): FlowOutcome[] {
  const raw = attributes && typeof attributes === 'object' ? (attributes as Attrs)['outcomes'] : undefined;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: FlowOutcome[] = [];
  for (const item of raw.slice(0, MAX_OUTCOMES)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Attrs;
    const id = str(o['id'], 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const x = num(o['x']);
    const y = num(o['y']);
    const visionId = str(o['vision_id'], 64);
    out.push({
      id,
      name: str(o['name'], 80),
      statement: str(o['statement']),
      measure: str(o['measure']),
      ...(x !== undefined && y !== undefined ? { x, y } : {}),
      ...(o['critical'] === true ? { critical: true } : {}),
      ...(visionId ? { visionId } : {}),
    });
  }
  return out;
}

/** The roadmap's attributes with `outcomes` replaced; every other key is kept. */
export function withOutcomes(attributes: Attrs, outcomes: readonly FlowOutcome[]): Record<string, unknown> {
  return {
    ...attributes,
    outcomes: outcomes.map((o) => ({
      id: o.id,
      name: o.name,
      statement: o.statement,
      measure: o.measure,
      ...(o.x !== undefined && o.y !== undefined ? { x: Math.round(o.x), y: Math.round(o.y) } : {}),
      ...(o.critical ? { critical: true } : {}),
      ...(o.visionId ? { vision_id: o.visionId } : {}),
    })),
  };
}

/** Is the project flagged as on the critical path (`attributes.critical`)? */
export const readCritical = (attributes: unknown): boolean =>
  !!attributes && typeof attributes === 'object' && (attributes as Attrs)['critical'] === true;

/** A project's attributes with its critical flag set or cleared; every other key is kept. */
export function withCritical(attributes: Attrs, on: boolean): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attributes };
  if (on) next['critical'] = true;
  else delete next['critical'];
  return next;
}

export function readExtras(attributes: unknown): ProjectExtras {
  const a = attributes && typeof attributes === 'object' ? (attributes as Attrs) : {};
  const size = a['size'];
  const outcome = str(a['outcome_id'], 64);
  return {
    outcomeId: outcome || null,
    doneWhen: str(a['done_when']),
    size: size === 'S' || size === 'M' || size === 'L' ? size : null,
  };
}

/** A project's attributes with the given extras changed; every other key is kept. */
export function withExtras(attributes: Attrs, patch: Partial<ProjectExtras>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attributes };
  if ('outcomeId' in patch) {
    if (patch.outcomeId) next['outcome_id'] = patch.outcomeId;
    else delete next['outcome_id'];
  }
  if ('doneWhen' in patch) {
    if (patch.doneWhen) next['done_when'] = patch.doneWhen.slice(0, MAX_TEXT);
    else delete next['done_when'];
  }
  if ('size' in patch) {
    if (patch.size) next['size'] = patch.size;
    else delete next['size'];
  }
  return next;
}
