/**
 * Current and archived roadmaps.
 *
 * A vision has one CURRENT roadmap: the plan being worked. Its other roadmaps are
 * alternates, kept to compare and switch to. Switching archives the roadmap that
 * was current, and an alternate can be archived on its own.
 *
 * An archived roadmap stays in the tree (it can be viewed, switched back to or
 * restored), but everything under it — its projects and their milestones, tasks
 * and captures — is ARCHIVED: it leaves every working list and picker, and shows
 * only where the archive is shown. Nothing under it is written: archiving is one
 * attribute on the roadmap, so restoring brings the whole subtree back unchanged.
 *
 *   roadmap attributes.archived_at       ISO instant it was archived (absent = live)
 *   vision  attributes.current_roadmap_id the roadmap chosen as current
 *
 * A vision with no (or a stale) choice falls back to its first roadmap that is not
 * archived, in sibling order — so existing data reads as before.
 *
 * A TEMPORARY roadmap is an ordinary roadmap with an expiry date: something
 * personal or short-lived, planned with every tool and tracked like the rest, that
 * files itself away when its time is up. It is live THROUGH its expiry day; once
 * that day is over, the expiry sweep archives it (archiveRoadmap) — the same
 * archive as any other, so its work leaves the lists and Restore brings it back,
 * for a fresh term when the old one has run out.
 *
 *   roadmap attributes.expires_on         the last day it is live (an IsoDate; absent = permanent)
 */
import type { Node } from '../domain/entities';
import type { IsoDate, JsonObject, Uuid } from '../domain/primitives';
import { addDays, daysBetween } from '../time/dates';
import { isPersonalVision } from './hierarchy';
import { childrenOf, type TreeIndex } from './tree';

/** Roadmap attribute: when it was archived (an ISO instant). Absent = not archived. */
export const ROADMAP_ARCHIVED_KEY = 'archived_at' as const;

/** Vision attribute: the id of its current roadmap. */
export const VISION_CURRENT_ROADMAP_KEY = 'current_roadmap_id' as const;

type ArchiveFields = Pick<Node, 'node_type' | 'attributes'>;

/** When `node` (a roadmap) was archived, or null when it is live. */
export function roadmapArchivedAt(node: ArchiveFields | undefined | null): string | null {
  if (!node || node.node_type !== 'roadmap') return null;
  const at = node.attributes[ROADMAP_ARCHIVED_KEY];
  return typeof at === 'string' && at !== '' ? at : null;
}

/** Whether `node` is an archived roadmap. */
export function isArchivedRoadmap(node: ArchiveFields | undefined | null): boolean {
  return roadmapArchivedAt(node) !== null;
}

/** A copy of a roadmap's attributes archived at `at`, or brought back (`at` null). */
export function withRoadmapArchived(attributes: Readonly<Record<string, unknown>>, at: string | null): JsonObject {
  const next: Record<string, unknown> = { ...attributes };
  if (at === null) delete next[ROADMAP_ARCHIVED_KEY];
  else next[ROADMAP_ARCHIVED_KEY] = at;
  return next as JsonObject;
}

/** Roadmap attribute: the last day a temporary roadmap is live (an IsoDate). Absent = permanent. */
export const ROADMAP_EXPIRES_KEY = 'expires_on' as const;

/** How long a new temporary roadmap lasts, in days after today, unless given a date. */
export const TEMPORARY_ROADMAP_DAYS = 7;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The last day `node` (a temporary roadmap) is live, or null for a permanent one. */
export function roadmapExpiresOn(node: ArchiveFields | undefined | null): IsoDate | null {
  if (!node || node.node_type !== 'roadmap') return null;
  const on = node.attributes[ROADMAP_EXPIRES_KEY];
  return typeof on === 'string' && ISO_DATE.test(on) ? on : null;
}

/** Whether `node` is a temporary roadmap (one with an expiry date). */
export function isTemporaryRoadmap(node: ArchiveFields | undefined | null): boolean {
  return roadmapExpiresOn(node) !== null;
}

/** The expiry a temporary roadmap gets by default when made on `today`. */
export function defaultRoadmapExpiry(today: IsoDate): IsoDate {
  return addDays(today, TEMPORARY_ROADMAP_DAYS);
}

/**
 * The last day a roadmap made under `vision` on `today` gets unless the user says
 * otherwise: the default term in the Personal vision, whose roadmaps are temporary
 * by default, and null (permanent) in any other.
 */
export function defaultRoadmapTerm(
  vision: Pick<Node, 'node_type' | 'attributes'> | undefined | null,
  today: IsoDate,
): IsoDate | null {
  return isPersonalVision(vision) ? defaultRoadmapExpiry(today) : null;
}

/**
 * Days a temporary roadmap has left on `today`: 0 on its last day, negative once
 * it has expired. Null for a permanent roadmap.
 */
export function roadmapDaysLeft(node: ArchiveFields | undefined | null, today: IsoDate): number | null {
  const on = roadmapExpiresOn(node);
  return on === null ? null : daysBetween(today, on);
}

/** Whether a temporary roadmap's time is up on `today` (it is live through its expiry day). */
export function isExpiredRoadmap(node: ArchiveFields | undefined | null, today: IsoDate): boolean {
  const on = roadmapExpiresOn(node);
  return on !== null && today > on;
}

/** A copy of a roadmap's attributes made temporary until `on`, or permanent (`on` null). */
export function withRoadmapExpiry(attributes: Readonly<Record<string, unknown>>, on: IsoDate | null): JsonObject {
  const next: Record<string, unknown> = { ...attributes };
  if (on === null) delete next[ROADMAP_EXPIRES_KEY];
  else next[ROADMAP_EXPIRES_KEY] = on;
  return next as JsonObject;
}

/**
 * A roadmap's attributes brought back from the archive on `today`. A temporary
 * one whose time has run out gets a fresh default term — otherwise the expiry
 * sweep would archive it again at once. One archived early keeps its date.
 */
export function withRoadmapRestored(attributes: Readonly<Record<string, unknown>>, today: IsoDate): JsonObject {
  const back = withRoadmapArchived(attributes, null);
  const on = back[ROADMAP_EXPIRES_KEY];
  return typeof on === 'string' && ISO_DATE.test(on) && today > on ? withRoadmapExpiry(back, defaultRoadmapExpiry(today)) : back;
}

type ExpiryRow = Pick<Node, 'id' | 'node_type' | 'attributes' | 'deleted_at'>;

/**
 * The live, unarchived temporary roadmaps whose time is up on `today`: what the
 * expiry sweep archives. Empty (and cheap) while none has run out.
 */
export function expiredRoadmapIds(rows: Iterable<ExpiryRow>, today: IsoDate): Uuid[] {
  const out: Uuid[] = [];
  for (const r of rows) {
    if (r.deleted_at === null && !isArchivedRoadmap(r) && isExpiredRoadmap(r, today)) out.push(r.id);
  }
  return out;
}

/** A copy of a vision's attributes with `roadmapId` as its current roadmap. */
export function withCurrentRoadmap(attributes: Readonly<Record<string, unknown>>, roadmapId: Uuid): JsonObject {
  return { ...attributes, [VISION_CURRENT_ROADMAP_KEY]: roadmapId } as JsonObject;
}

/**
 * The current roadmap of `visionId`: the one it names, while that is still one of
 * its live, unarchived roadmaps; otherwise its first unarchived roadmap. Null when
 * every roadmap it has is archived (or it has none).
 */
export function currentRoadmapOf(index: TreeIndex, visionId: Uuid): Node | null {
  const vision = index.byId.get(visionId);
  if (!vision || vision.node_type !== 'vision') return null;
  const live = childrenOf(index, visionId).filter((c) => c.node_type === 'roadmap' && !isArchivedRoadmap(c));
  const named = vision.attributes[VISION_CURRENT_ROADMAP_KEY];
  return live.find((r) => r.id === named) ?? live[0] ?? null;
}

/** Where a roadmap stands within its vision. */
export type RoadmapStanding = 'current' | 'alternate' | 'archived';

export function roadmapStanding(index: TreeIndex, roadmap: Node): RoadmapStanding {
  if (isArchivedRoadmap(roadmap)) return 'archived';
  if (!roadmap.parent_id) return 'current'; // an orphan has no vision to pick among
  return currentRoadmapOf(index, roadmap.parent_id)?.id === roadmap.id ? 'current' : 'alternate';
}

/**
 * A PROJECT can be archived on its own too: deciding a roadmap decision archives the
 * projects of the path not taken (status/decisions.ts). Like an archived roadmap's
 * work, it and everything under it leave every list; unlike a roadmap, the project
 * itself leaves the roadmap as well. Reopening the decision brings it back.
 *
 *   project attributes.archived_at   ISO instant it was archived (absent = live)
 *   project attributes.archived_by   what archived it: `decision:<id>`
 */
export const PROJECT_ARCHIVED_KEY = 'archived_at' as const;
export const PROJECT_ARCHIVED_BY_KEY = 'archived_by' as const;

/** When `node` (a project) was archived on its own, or null when it is live. */
export function projectArchivedAt(node: ArchiveFields | undefined | null): string | null {
  if (!node || node.node_type !== 'project') return null;
  const at = node.attributes[PROJECT_ARCHIVED_KEY];
  return typeof at === 'string' && at !== '' ? at : null;
}

/** Whether `node` is a project archived on its own (by a decision). */
export function isArchivedProject(node: ArchiveFields | undefined | null): boolean {
  return projectArchivedAt(node) !== null;
}

/** What archived a project (`decision:<id>`), or null. */
export function projectArchivedBy(node: ArchiveFields | undefined | null): string | null {
  if (!isArchivedProject(node)) return null;
  const by = node!.attributes[PROJECT_ARCHIVED_BY_KEY];
  return typeof by === 'string' && by !== '' ? by : null;
}

/** A copy of a project's attributes archived at `at` by `by`, or brought back (`at` null). */
export function withProjectArchived(attributes: Readonly<Record<string, unknown>>, at: string | null, by?: string): JsonObject {
  const next: Record<string, unknown> = { ...attributes };
  if (at === null) {
    delete next[PROJECT_ARCHIVED_KEY];
    delete next[PROJECT_ARCHIVED_BY_KEY];
  } else {
    next[PROJECT_ARCHIVED_KEY] = at;
    if (by) next[PROJECT_ARCHIVED_BY_KEY] = by;
    else delete next[PROJECT_ARCHIVED_BY_KEY];
  }
  return next as JsonObject;
}

/**
 * A project can be SET ASIDE for a while (Projects › Decisions): everything under it
 * leaves the working lists, exactly as archived work does, but the project itself stays
 * where it is — on its roadmap, in Projects, and in the way of whatever waits on it. It
 * is not finished and not dropped, only not now. It comes back by itself on the day it
 * was set aside until (the sweep in useRoadmapExpiry), or when it is brought back.
 *
 *   project attributes.aside_at      ISO instant it was set aside (absent = not)
 *   project attributes.aside_until   the day it is back (an IsoDate; absent = until brought back)
 */
export const PROJECT_ASIDE_KEY = 'aside_at' as const;
export const PROJECT_ASIDE_UNTIL_KEY = 'aside_until' as const;

/** Whether `node` is a project set aside. */
export function isAsideProject(node: ArchiveFields | undefined | null): boolean {
  if (!node || node.node_type !== 'project') return false;
  const at = node.attributes[PROJECT_ASIDE_KEY];
  return typeof at === 'string' && at !== '';
}

/** The day a project set aside is back, or null when it waits to be brought back (or is not set aside). */
export function projectAsideUntil(node: ArchiveFields | undefined | null): IsoDate | null {
  if (!isAsideProject(node)) return null;
  const on = node!.attributes[PROJECT_ASIDE_UNTIL_KEY];
  return typeof on === 'string' && ISO_DATE.test(on) ? on : null;
}

/** A copy of a project's attributes set aside at `at` until `until`, or brought back (`at` null). */
export function withProjectAside(attributes: Readonly<Record<string, unknown>>, at: string | null, until: IsoDate | null = null): JsonObject {
  const next: Record<string, unknown> = { ...attributes };
  delete next[PROJECT_ASIDE_KEY];
  delete next[PROJECT_ASIDE_UNTIL_KEY];
  if (at !== null) {
    next[PROJECT_ASIDE_KEY] = at;
    if (until !== null) next[PROJECT_ASIDE_UNTIL_KEY] = until;
  }
  return next as JsonObject;
}

/** The projects set aside until `today` or before: what the sweep brings back. */
export function returningProjectIds(rows: Iterable<ExpiryRow>, today: IsoDate): Uuid[] {
  const out: Uuid[] = [];
  for (const r of rows) {
    const until = r.deleted_at === null ? projectAsideUntil(r) : null;
    if (until !== null && until <= today) out.push(r.id);
  }
  return out;
}

/** What a decision writes as `archived_by`. */
export const decisionArchiver = (decisionId: string): string => `decision:${decisionId}`;

type ArchiveRow = Pick<Node, 'id' | 'parent_id' | 'node_type' | 'attributes' | 'deleted_at'>;

/**
 * Every live node under an archived roadmap (the roadmaps themselves excluded), every
 * project archived on its own with everything under it (those projects included), and
 * everything under a project set aside (those projects NOT included: they stay in sight).
 * Walks raw rows rather than a TreeIndex, so the read layer can leave these out
 * BEFORE it builds its index. Cycle-safe; O(rows) and free when nothing is archived.
 */
export function archivedSubtreeIds(rows: Iterable<ArchiveRow>): Set<Uuid> {
  const out = new Set<Uuid>();
  const all = [...rows];
  const projects = all.filter((r) => r.deleted_at === null && isArchivedProject(r)).map((r) => r.id);
  for (const id of projects) out.add(id);
  const aside = all.filter((r) => r.deleted_at === null && isAsideProject(r)).map((r) => r.id);
  const roots = [...all.filter((r) => r.deleted_at === null && isArchivedRoadmap(r)).map((r) => r.id), ...projects, ...aside];
  if (roots.length === 0) return out;
  const kids = new Map<Uuid, Uuid[]>();
  for (const r of all) {
    if (r.deleted_at !== null || r.parent_id === null) continue;
    const list = kids.get(r.parent_id);
    if (list) list.push(r.id);
    else kids.set(r.parent_id, [r.id]);
  }
  const stack = [...roots];
  const seen = new Set<Uuid>(roots);
  while (stack.length) {
    const id = stack.pop()!;
    for (const k of kids.get(id) ?? []) {
      if (seen.has(k)) continue;
      seen.add(k);
      out.add(k);
      stack.push(k);
    }
  }
  return out;
}
