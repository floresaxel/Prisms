/**
 * Project-level settings that ride in a project's `node.attributes` (no new
 * column, no new verb):
 *
 * - **Task defaults** (`task_defaults`): what a new task in the project starts
 *   with. Each field is optional — left blank it is set "per task", as before;
 *   filled in, every task created under the project (directly or under one of
 *   its milestones) starts with it, unless the creator already gave its own.
 * - **Duration estimate** (`duration_estimate`): how long the project is
 *   expected to take on the calendar ("6 weeks"), separate from the hours budget.
 * - **Strict budget** (`budget_strict`): the hours budget is a ceiling, so the
 *   project warns when its tasks are estimated past it.
 *
 * Pure: read/patch helpers only. `createCommands().createTask` applies the
 * defaults; the project card edits them.
 */

type Attrs = Readonly<Record<string, unknown>>;

const obj = (v: unknown): Attrs | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Attrs) : null);

// --- task defaults -----------------------------------------------------------

/** Bounds kept in step with the command payload limits (core `payloads.ts`). */
export const TASK_DEFAULT_LIMITS = {
  description: 20_000,
  location: 200,
  stepTitle: 500,
  steps: 100,
  /** 1000 hours — a default, not a project budget. */
  estimateMinutes: 60_000,
} as const;

export interface TaskDefaults {
  /** Duration every new task starts with; null = per task. */
  readonly estimateMinutes: number | null;
  /** Details text (markdown) every new task starts with; '' = per task. */
  readonly description: string;
  /** Location every new task starts with; '' = per task. */
  readonly location: string;
  /** Checklist every new task starts with; [] = per task. */
  readonly steps: readonly string[];
}

export const EMPTY_TASK_DEFAULTS: TaskDefaults = { estimateMinutes: null, description: '', location: '', steps: [] };

function cleanEstimate(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const m = Math.round(v);
  return m >= 1 && m <= TASK_DEFAULT_LIMITS.estimateMinutes ? m : null;
}

function cleanSteps(raw: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const s of raw) {
    if (typeof s !== 'string') continue;
    const t = s.trim().replace(/\s+/g, ' ').slice(0, TASK_DEFAULT_LIMITS.stepTitle);
    if (t) out.push(t);
    if (out.length >= TASK_DEFAULT_LIMITS.steps) break;
  }
  return out;
}

/** Read a project's task defaults back; every field falls back to "per task" (never throws). */
export function readTaskDefaults(attributes: unknown): TaskDefaults {
  const d = obj(obj(attributes)?.['task_defaults']);
  if (!d) return EMPTY_TASK_DEFAULTS;
  return {
    estimateMinutes: cleanEstimate(d['estimate_minutes']),
    description: typeof d['description'] === 'string' ? d['description'].slice(0, TASK_DEFAULT_LIMITS.description) : '',
    location: typeof d['location'] === 'string' ? d['location'].trim().slice(0, TASK_DEFAULT_LIMITS.location) : '',
    steps: Array.isArray(d['steps']) ? cleanSteps(d['steps']) : [],
  };
}

/** True when at least one field is filled in (not left "per task"). */
export function hasTaskDefaults(d: TaskDefaults): boolean {
  return d.estimateMinutes !== null || d.description.trim() !== '' || d.location !== '' || d.steps.length > 0;
}

/**
 * Patch task defaults onto a project's `attributes`, keeping every other key.
 * A field set back to blank is dropped; the whole `task_defaults` key goes once
 * nothing is left in it.
 */
export function withTaskDefaults(attributes: Attrs, patch: Partial<TaskDefaults>): Record<string, unknown> {
  const merged: TaskDefaults = { ...readTaskDefaults(attributes), ...patch };
  const next: Record<string, unknown> = { ...attributes };
  const stored: Record<string, unknown> = {};
  const est = cleanEstimate(merged.estimateMinutes);
  if (est !== null) stored['estimate_minutes'] = est;
  const desc = merged.description.trimEnd().slice(0, TASK_DEFAULT_LIMITS.description);
  if (desc.trim() !== '') stored['description'] = desc;
  const loc = merged.location.trim().slice(0, TASK_DEFAULT_LIMITS.location);
  if (loc) stored['location'] = loc;
  const steps = cleanSteps(merged.steps);
  if (steps.length > 0) stored['steps'] = steps;
  if (Object.keys(stored).length > 0) next['task_defaults'] = stored;
  else delete next['task_defaults'];
  return next;
}

/** What a new task's `node.create` should carry once the defaults fill its blanks. */
export interface DefaultedTaskFields {
  estimateMinutes?: number;
  description?: string;
  attributes?: Record<string, unknown>;
  steps: string[];
}

/**
 * Fill the fields a new task was NOT given from its project's defaults. Anything
 * the creator passed (an estimate, a description, a location in `attributes`)
 * wins; the defaults only fill blanks.
 */
export function applyTaskDefaults(
  defaults: TaskDefaults,
  given: { estimateMinutes?: number; description?: string; attributes?: Record<string, unknown> },
): DefaultedTaskFields {
  const givenEstimate = given.estimateMinutes !== undefined && given.estimateMinutes > 0;
  const givenDescription = given.description !== undefined && given.description.trim() !== '';
  const givenLocation = typeof given.attributes?.['location'] === 'string' && (given.attributes['location'] as string).trim() !== '';
  const out: DefaultedTaskFields = { steps: [...defaults.steps] };
  if (givenEstimate) out.estimateMinutes = given.estimateMinutes;
  else if (defaults.estimateMinutes !== null) out.estimateMinutes = defaults.estimateMinutes;
  if (givenDescription) out.description = given.description;
  else if (defaults.description.trim() !== '') out.description = defaults.description;
  const attrs = { ...(given.attributes ?? {}) };
  if (!givenLocation && defaults.location !== '') attrs['location'] = defaults.location;
  if (Object.keys(attrs).length > 0) out.attributes = attrs;
  return out;
}

// --- strict budget -----------------------------------------------------------

/** True when the project's hours budget is strict (a ceiling its task estimates should stay under). */
export function readBudgetStrict(attributes: unknown): boolean {
  return obj(attributes)?.['budget_strict'] === true;
}

/** Turn the strict budget on or off, keeping every other key (off drops the key). */
export function withBudgetStrict(attributes: Attrs, strict: boolean): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attributes };
  if (strict) next['budget_strict'] = true;
  else delete next['budget_strict'];
  return next;
}

// --- duration estimate -------------------------------------------------------

export const DURATION_UNITS = ['days', 'weeks', 'months'] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];
export const DURATION_MAX = 999;

export interface DurationEstimate {
  readonly amount: number;
  readonly unit: DurationUnit;
}

const isDurationUnit = (v: unknown): v is DurationUnit => typeof v === 'string' && (DURATION_UNITS as readonly string[]).includes(v);

/** True for a whole amount in [1, DURATION_MAX]. */
export function isDurationAmount(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= DURATION_MAX;
}

/** A project's estimated duration; null when unset or malformed (never throws). */
export function readDurationEstimate(attributes: unknown): DurationEstimate | null {
  const d = obj(obj(attributes)?.['duration_estimate']);
  if (!d) return null;
  const { amount, unit } = d as { amount?: unknown; unit?: unknown };
  if (!isDurationUnit(unit) || typeof amount !== 'number' || !isDurationAmount(amount)) return null;
  return { amount, unit };
}

/** Set (or, with null, clear) a project's estimated duration, keeping every other key. */
export function withDurationEstimate(attributes: Attrs, estimate: DurationEstimate | null): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attributes };
  if (estimate && isDurationUnit(estimate.unit) && isDurationAmount(estimate.amount)) {
    next['duration_estimate'] = { amount: estimate.amount, unit: estimate.unit };
  } else delete next['duration_estimate'];
  return next;
}

/** "1 day" · "6 weeks" · "3 months". */
export function formatDuration(estimate: DurationEstimate | null): string {
  if (!estimate) return '';
  return `${estimate.amount} ${estimate.amount === 1 ? estimate.unit.slice(0, -1) : estimate.unit}`;
}

/**
 * The calendar day a project that starts on `startIso` (YYYY-MM-DD) is expected
 * to end, given its duration: the start day counts as day one, so "1 day" ends
 * the day it starts and "1 week" ends six days later. Months move by calendar
 * month (Mar 15 + 1 month → Apr 14); a start the target month lacks ends on
 * that month's last day (Jan 31 + 1 month → Feb 28/29). Null when the start is
 * not a date.
 */
export function durationEndDate(startIso: string, estimate: DurationEstimate): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso)) return null;
  const [y, m, d] = startIso.split('-').map(Number) as [number, number, number];
  const start = Date.UTC(y, m - 1, d);
  if (!Number.isFinite(start)) return null;
  let endMs: number;
  if (estimate.unit === 'months') {
    const targetMonth = m - 1 + estimate.amount;
    const lastDay = new Date(Date.UTC(y, targetMonth + 1, 0)).getUTCDate();
    // the target month has no such day (Jan 31 + 1 month): it ends on that month's last day
    endMs = d > lastDay ? Date.UTC(y, targetMonth, lastDay) : Date.UTC(y, targetMonth, d) - 86_400_000;
  } else {
    const days = estimate.unit === 'weeks' ? estimate.amount * 7 : estimate.amount;
    endMs = start + (days - 1) * 86_400_000;
  }
  return new Date(endMs).toISOString().slice(0, 10);
}
