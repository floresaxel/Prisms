/**
 * What it takes to make a block again: an Undo of "delete" is a new block with everything
 * the old one had (the scheduler's ids are its own). The web's Agenda and My Day and the phone all use it.
 */
import { epochMillisToIso } from '@prisms/core';
import type { AgendaBlock, PrismsCommands } from '../index';

export function blockAgain(b: AgendaBlock): Parameters<PrismsCommands['createBlock']>[0] {
  return {
    taskId: b.taskId,
    blockKind: b.blockKind,
    startsAt: epochMillisToIso(b.startsAt),
    endsAt: epochMillisToIso(b.endsAt),
    ...(b.blockKind !== 'task' ? { title: b.title } : null),
    ...(b.note ? { note: b.note } : null),
    blocksOthers: b.blocksOthers,
    ...(b.plannedMinutes !== null ? { plannedMinutes: b.plannedMinutes } : null),
    ...(b.allDay ? { allDay: true } : null),
    ...(b.color ? { color: b.color } : null),
    ...(b.focusTasks ? { focusTasks: b.focusTasks.map((t) => t.id) } : null),
    ...(b.place ? { place: b.place } : null),
    ...(b.anchored ? { anchorType: 'both' as const } : null),
  };
}
