/**
 * How a temporary roadmap's term reads (graph/archive.ts): how long it has left,
 * when it went to the archive, and what Restore will do with it. Shared by
 * Roadmaps, Projects › Archived and Tasks › Archived, so they all say the same.
 */
import {
  isExpiredRoadmap,
  roadmapArchivedAt,
  roadmapDaysLeft,
  roadmapExpiresOn,
  TEMPORARY_ROADMAP_DAYS,
  type IsoDate,
  type Node,
} from '@prisms/core';

/** "Dec 20" — a civil date, read at local noon so no timezone moves it a day. */
export function dayLabel(date: IsoDate): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** "Sun, Dec 20" — the same, where the weekday helps place it. */
export function weekdayLabel(date: IsoDate): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

/** What a temporary roadmap has left on `today`: "7 days left", "1 day left", "Last day", "Expired". Null when permanent. */
export function termLeft(roadmap: Node, today: IsoDate): string | null {
  const left = roadmapDaysLeft(roadmap, today);
  if (left === null) return null;
  if (left < 0) return 'Expired';
  if (left === 0) return 'Last day';
  return `${left} ${left === 1 ? 'day' : 'days'} left`;
}

/** "expired Dec 20" for a temporary roadmap whose time ran out, else "archived Dec 14". */
export function archivedLabel(roadmap: Node, today: IsoDate): string {
  const on = roadmapExpiresOn(roadmap);
  if (on !== null && isExpiredRoadmap(roadmap, today)) return `expired ${dayLabel(on)}`;
  const at = roadmapArchivedAt(roadmap);
  return at ? `archived ${new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : 'archived';
}

/** Restore's label: an expired temporary roadmap comes back for a fresh term, and says so. */
export function restoreLabel(roadmap: Node, today: IsoDate, base = 'Restore'): string {
  return isExpiredRoadmap(roadmap, today) ? `${base} for ${TEMPORARY_ROADMAP_DAYS} days` : base;
}
