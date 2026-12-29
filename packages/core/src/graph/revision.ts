/**
 * How long an answer worked out from an index may be kept.
 *
 * Every index in this package is built once and never changed, with ONE
 * exception: `StatusIndex` patches its maps in place, so the same map says
 * different things at different times. It counts its changes here, against the
 * map that identifies the index (`TreeIndex.byId`); whoever keeps an answer keeps
 * the count it was worked out at, and throws the answer away when the count has
 * moved on. An index nobody patches has no count and reads 0 for ever.
 *
 * Internal to core: not exported from the package.
 */
export interface Revision {
  n: number;
}

const revisions = new WeakMap<object, Revision>();

/** The counter for an index that will be patched in place: add one to `n` with EVERY change to it. */
export function trackRevision(map: object): Revision {
  const revision: Revision = { n: 0 };
  revisions.set(map, revision);
  return revision;
}

/** How many times the index identified by `map` has been patched (0 for an immutable one). */
export function revisionOf(map: object): number {
  return revisions.get(map)?.n ?? 0;
}
