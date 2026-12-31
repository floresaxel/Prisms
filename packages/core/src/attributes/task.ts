/**
 * What a task keeps in its `attributes`: where it happens, the project outcome it
 * works toward, its pin and the colour picked for it on the Agenda.
 */
import { VISION_COLORS, type VisionColor } from './vision';

type Attrs = Readonly<Record<string, unknown>>;

/** The task attribute that pins a task to the top of EVERY list it appears in. */
export const UNIVERSAL_PIN_ATTR = 'pinned';
/** The task attribute holding its own Agenda colour, a vision palette id. */
export const AGENDA_COLOR_KEY = 'agenda_color';

const MAX_LOCATION = 200;
const MAX_OUTCOME_ID = 64;

export interface TaskDetails {
  /** Where it happens; '' = nowhere in particular. */
  readonly location: string;
  /** The outcome of its project it works toward, or null. */
  readonly outcomeId: string | null;
  readonly pinned: boolean;
  /** The colour picked for it on the Agenda, or null when it follows its vision. */
  readonly agendaColor: VisionColor | null;
}

/** Read a task's details back; anything malformed reads as unset (never throws). */
export function readTaskDetails(attributes: unknown): TaskDetails {
  const a: Attrs = attributes && typeof attributes === 'object' ? (attributes as Attrs) : {};
  const color = a[AGENDA_COLOR_KEY];
  return {
    location: typeof a['location'] === 'string' ? a['location'].trim().slice(0, MAX_LOCATION) : '',
    outcomeId: typeof a['outcome_id'] === 'string' ? a['outcome_id'].trim().slice(0, MAX_OUTCOME_ID) || null : null,
    pinned: Boolean(a[UNIVERSAL_PIN_ATTR]),
    agendaColor: typeof color === 'string' && (VISION_COLORS as readonly string[]).includes(color) ? (color as VisionColor) : null,
  };
}

/** A task's attributes with the given details changed; every other key is kept, and one set back to blank is dropped. */
export function withTaskDetails(attributes: Attrs, patch: Partial<TaskDetails>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attributes };
  const put = (key: string, value: unknown): void => {
    if (value === null || value === '' || value === false) delete next[key];
    else next[key] = value;
  };
  if (patch.location !== undefined) put('location', patch.location.trim().slice(0, MAX_LOCATION));
  if (patch.outcomeId !== undefined) put('outcome_id', (patch.outcomeId ?? '').trim().slice(0, MAX_OUTCOME_ID));
  if (patch.pinned !== undefined) put(UNIVERSAL_PIN_ATTR, patch.pinned);
  if (patch.agendaColor !== undefined) put(AGENDA_COLOR_KEY, patch.agendaColor);
  return next;
}
