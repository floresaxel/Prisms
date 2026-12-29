/**
 * Tree (containment) queries over in-memory fact sets (ARCHITECTURE.md §6,
 * BUILD_PLAN s04).
 *
 * `buildTreeIndex` ingests raw `nodes` rows and indexes the LIVE ones
 * (deleted_at IS NULL), mirroring the partial indexes in §6.0. All walks are
 * iterative and cycle-safe: synced fact sets can be transiently inconsistent
 * (e.g. a parent loop merged from two offline devices), and a query must
 * never hang on corrupt data — commands prevent such states, sync repair
 * resolves them.
 *
 * Determinism: siblings order by (sort_order, id); two devices holding the
 * same rows always see identical orderings (§2 principle 7).
 */
import type { Node } from '../domain/entities';
import type { Uuid } from '../domain/primitives';

export interface TreeIndex {
  /** Live nodes by id. */
  readonly byId: ReadonlyMap<Uuid, Node>;
  /**
   * Live children by parent id (null = roots), sorted by (sort_order, id). A node
   * is in exactly one list, its parent's, exactly once: the walks below rely on it.
   */
  readonly childrenByParent: ReadonlyMap<Uuid | null, readonly Node[]>;
}

/** Sibling order: fractional sort_order, then id as the cross-device tiebreak. */
export function compareSiblings(a: Node, b: Node): -1 | 0 | 1 {
  if (a.sort_order !== b.sort_order) return a.sort_order < b.sort_order ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

export function buildTreeIndex(rows: Iterable<Node>): TreeIndex {
  const byId = new Map<Uuid, Node>();
  for (const row of rows) {
    if (row.deleted_at === null) byId.set(row.id, row);
  }
  const childrenByParent = new Map<Uuid | null, Node[]>();
  for (const node of byId.values()) {
    const siblings = childrenByParent.get(node.parent_id);
    if (siblings) {
      siblings.push(node);
    } else {
      childrenByParent.set(node.parent_id, [node]);
    }
  }
  for (const siblings of childrenByParent.values()) {
    if (siblings.length > 1) siblings.sort(compareSiblings);
  }
  return { byId, childrenByParent };
}

export function getNode(index: TreeIndex, id: Uuid): Node | undefined {
  return index.byId.get(id);
}

/** What a lookup with nothing in it answers: one array for every miss, never written to. */
const NONE: readonly Node[] = Object.freeze([]) as readonly Node[];

/** Live children of a parent (null = root nodes), in sibling order. */
export function childrenOf(
  index: TreeIndex,
  parentId: Uuid | null,
): readonly Node[] {
  return index.childrenByParent.get(parentId) ?? NONE;
}

/** Past this many ancestors (real trees have four) a chain is checked for a loop with a Set. */
const SHORT_CHAIN = 16;

/**
 * Ancestors nearest-first (parent, grandparent, …). Excludes the node
 * itself; stops at a missing parent or on a corrupt parent loop.
 */
export function ancestorsOf(index: TreeIndex, id: Uuid): Node[] {
  const ancestors: Node[] = [];
  const start = index.byId.get(id);
  let current = start;
  let seen: Set<Node> | null = null;
  while (current !== undefined && current.parent_id !== null) {
    const parent = index.byId.get(current.parent_id);
    if (parent === undefined || parent === start) break;
    if (seen !== null) {
      if (seen.has(parent)) break;
      seen.add(parent);
    } else {
      if (ancestors.includes(parent)) break;
      if (ancestors.length === SHORT_CHAIN) seen = new Set(ancestors).add(parent);
    }
    ancestors.push(parent);
    current = parent;
  }
  return ancestors;
}

/**
 * The nearest ancestor of `id` (itself left out) that `accept` takes: the same as
 * `ancestorsOf(index, id).find(accept)`, without making the list. `accept` may be
 * asked about a node twice when the chain is a corrupt loop, so it must be pure.
 */
export function findAncestor(
  index: TreeIndex,
  id: Uuid,
  accept: (node: Node) => boolean,
): Node | undefined {
  const start = index.byId.get(id);
  let current = start;
  // a loop that does not come back to `start` is left after as many steps as there are nodes
  for (let steps = index.byId.size; current !== undefined && current.parent_id !== null && steps > 0; steps -= 1) {
    const parent = index.byId.get(current.parent_id);
    if (parent === undefined || parent === start) return undefined;
    if (accept(parent)) return parent;
    current = parent;
  }
  return undefined;
}

/**
 * Everything below `rootId` in depth-first pre-order, appended to `out`. Each node
 * hangs under one parent, so only the root itself can come round again (when it
 * sits in a corrupt parent loop).
 */
function collectBelow(index: TreeIndex, rootId: Uuid, out: Node[]): Node[] {
  const stack: Node[] = [];
  const push = (parentId: Uuid) => {
    const children = index.childrenByParent.get(parentId);
    if (children === undefined) return;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i]!;
      if (child.id !== rootId) stack.push(child);
    }
  };
  push(rootId);
  while (stack.length > 0) {
    const node = stack.pop()!;
    out.push(node);
    push(node.id);
  }
  return out;
}

/**
 * The live subtree rooted at `rootId` in depth-first pre-order (root first,
 * children in sibling order). Empty when the root is missing or deleted.
 */
export function subtreeOf(index: TreeIndex, rootId: Uuid): Node[] {
  const root = index.byId.get(rootId);
  return root === undefined ? [] : collectBelow(index, rootId, [root]);
}

/** `subtreeOf` minus the root itself. */
export function descendantsOf(index: TreeIndex, rootId: Uuid): Node[] {
  return index.byId.has(rootId) ? collectBelow(index, rootId, []) : [];
}
