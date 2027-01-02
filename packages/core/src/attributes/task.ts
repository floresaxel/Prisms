/**
 * What a task keeps in its `attributes`: where it happens, the project outcome it
 * works toward, its pin and the colour picked for it on the Agenda.
 */
import { readPlace, type Place } from '../domain/entities';
import type { IsoDate } from '../domain/primitives';

import { VISION_COLORS, type VisionColor } from './vision';

type Attrs = Readonly<Record<string, unknown>>;

/** The task attribute that pins a task to the top of EVERY list it appears in. */
export const UNIVERSAL_PIN_ATTR = 'pinned';
/** The task attribute holding its own Agenda colour, a vision palette id. */
export const AGENDA_COLOR_KEY = 'agenda_color';
/** The task attribute holding the day it was picked for on My Day. Its due date is a promise; this is only a plan. */
export const MY_DAY_KEY = 'my_day';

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

/** The task attribute holding its location's coordinates, `{lat, lon, label}`. They count while the label is still what `location` says. */
const PLACE_KEY = 'place';

/** Where a task happens, on the map: null when it says nowhere, or was only ever typed (then `location` has the words). */
export function taskPlaceOf(attributes: unknown): Place | null {
  const place = readPlace(attributes && typeof attributes === 'object' ? (attributes as Attrs)[PLACE_KEY] : undefined);
  return place !== null && place.label === readTaskDetails(attributes).location ? place : null;
}

/** The task's attributes with its place set, its words and its spot together (null: nowhere); every other key is kept. */
export function withTaskPlace(attributes: Attrs, place: Place | null): Record<string, unknown> {
  const next = withTaskDetails(attributes, { location: place?.label ?? '' });
  delete next[PLACE_KEY];
  const label = readTaskDetails(next).location;
  if (place !== null && label !== '') next[PLACE_KEY] = { lat: place.lat, lon: place.lon, label };
  return next;
}

/** The day a task (or an Inbox capture) was picked for on My Day, or null; anything malformed reads as null. */
export function pickedDayOf(attributes: unknown): IsoDate | null {
  const day = attributes && typeof attributes === 'object' ? (attributes as Attrs)[MY_DAY_KEY] : undefined;
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/** The task's attributes with it picked for `day` (null takes the pick off); every other key is kept. */
export function withPickedDay(attributes: Attrs, day: IsoDate | null): Record<string, unknown> {
  const next: Record<string, unknown> = { ...attributes };
  if (day === null) delete next[MY_DAY_KEY];
  else next[MY_DAY_KEY] = day;
  return next;
}
