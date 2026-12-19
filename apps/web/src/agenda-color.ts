/**
 * A task's own Agenda colour (`attributes.agenda_color`): picked on the Agenda,
 * it wins over the colour the task would otherwise wear there (its vision's).
 * One of the vision palette's ids, so it looks the same on every client; with
 * none set, the task follows its vision again.
 */
import { VISION_COLORS, visionHex, type VisionColor } from '@prisms/ui';

export const AGENDA_COLOR_KEY = 'agenda_color';

type WithAttributes = { attributes?: Record<string, unknown> | null } | null | undefined;

/** The colour picked for this task on the Agenda, or null when it follows its vision. */
export function agendaColorOf(task: WithAttributes): VisionColor | null {
  const v = task?.attributes?.[AGENDA_COLOR_KEY];
  return typeof v === 'string' && (VISION_COLORS as readonly string[]).includes(v) ? (v as VisionColor) : null;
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
