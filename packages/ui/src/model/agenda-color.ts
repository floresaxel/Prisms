/**
 * A task's own Agenda colour (`attributes.agenda_color`): picked on the Agenda,
 * it wins over the colour the task would otherwise wear there (its vision's).
 * One of the vision palette's ids, so it looks the same on every client; with
 * none set, the task follows its vision again.
 */
import { AGENDA_COLOR_KEY } from '@prisms/core';

import { VISION_COLORS, visionHex, type VisionColor } from '../index';

export { AGENDA_COLOR_KEY };

type WithAttributes = { attributes?: Record<string, unknown> | null } | null | undefined;

const paletteId = (v: unknown): VisionColor | null => (typeof v === 'string' && (VISION_COLORS as readonly string[]).includes(v) ? (v as VisionColor) : null);

/** The colour picked for an event (a timeblock keeps its own, on the block), or null for none. */
export function blockColorOf(b: { blockKind: string; color?: string | null }): VisionColor | null {
  return b.blockKind === 'timeblock' ? paletteId(b.color) : null;
}

/** Its hex, or null when none is picked. */
export function blockHexOf(b: { blockKind: string; color?: string | null }): string | null {
  const c = blockColorOf(b);
  return c ? visionHex(c) : null;
}

/** The colour picked for this task on the Agenda, or null when it follows its vision. */
export function agendaColorOf(task: WithAttributes): VisionColor | null {
  return paletteId(task?.attributes?.[AGENDA_COLOR_KEY]);
}

/** Its hex, or null when none is picked. */
export function agendaHexOf(task: WithAttributes): string | null {
  const c = agendaColorOf(task);
  return c ? visionHex(c) : null;
}

/**
 * The task's attribute bag with the colour set (or cleared, for null).
 * `node.set_attributes` REPLACES the bag, so every other key is carried over.
 */
export function withAgendaColor(attributes: Record<string, unknown> | null | undefined, color: VisionColor | null): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(attributes ?? {}) };
  if (color === null) delete next[AGENDA_COLOR_KEY];
  else next[AGENDA_COLOR_KEY] = color;
  return next;
}
