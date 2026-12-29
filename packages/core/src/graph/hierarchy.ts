/**
 * Hierarchy typing — invariants I1 and I2 (ARCHITECTURE.md §6.7).
 *
 * I1: parent of roadmap=vision, project=roadmap, milestone=project,
 *     task=milestone or project; `activity` and `template` have no parent. Tasks may also be
 *     parentless (habit-spawned) — whether that is *justified* is I3's job
 *     (see justify.ts), not a typing concern.
 *
 * Because every legal parent type sits strictly closer to the vision root
 * than its child type, a fully I1-valid tree can never contain a parent
 * cycle; `validateNodeMove` still guards the move endpoint explicitly so a
 * single command can never introduce one.
 */
import type { Node, NodeType } from '../domain/entities';
import { domainError } from '../domain/errors';
import type { JsonObject, Uuid } from '../domain/primitives';
import { err, ok, type Result } from '../domain/result';
import { childrenOf, findAncestor, getNode, type TreeIndex } from './tree';

/** I1 matrix: which parent types are legal for each child type. */
export const ALLOWED_PARENT_TYPES: Record<NodeType, readonly NodeType[]> = {
  vision: [],
  roadmap: ['vision'],
  project: ['roadmap'],
  milestone: ['project'],
  task: ['milestone', 'project'],
  activity: [],
  template: [],
};

/** I1 matrix: which child types may have parent_id = NULL. */
export const PARENTLESS_ALLOWED: Record<NodeType, boolean> = {
  vision: true,
  roadmap: false,
  project: false,
  milestone: false,
  task: true, // habit-spawned tasks; I3 enforces the habit_id xor
  activity: true,
  template: true,
};

/** I2: max non-deleted vision nodes per user, besides the Personal one. */
export const MAX_VISIONS = 10;

/**
 * I1 for `node.create` / `node.retype` / `node.move`: is `parentId` a legal
 * parent for a node of type `childType`?
 */
export function validateNodeParent(
  index: TreeIndex,
  childType: NodeType,
  parentId: Uuid | null,
): Result<void> {
  if (parentId === null) {
    if (PARENTLESS_ALLOWED[childType]) return ok(undefined);
    return err(
      domainError(
        'E_HIERARCHY',
        `a ${childType} requires a ${ALLOWED_PARENT_TYPES[childType].join(' or ')} parent (I1)`,
      ),
    );
  }
  const parent = getNode(index, parentId);
  if (parent === undefined) {
    return err(domainError('E_NOT_FOUND', `parent ${parentId} does not exist`));
  }
  if (!ALLOWED_PARENT_TYPES[childType].includes(parent.node_type)) {
    return err(
      domainError(
        'E_HIERARCHY',
        ALLOWED_PARENT_TYPES[childType].length === 0
          ? `a ${childType} cannot have a parent (I1)`
          : `a ${childType} cannot be a child of a ${parent.node_type} (I1)`,
      ),
    );
  }
  return ok(undefined);
}

/**
 * I1 for `node.move`: typing plus the endpoint guards (no self-parenting,
 * no moving a node underneath its own subtree).
 */
export function validateNodeMove(
  index: TreeIndex,
  nodeId: Uuid,
  newParentId: Uuid | null,
): Result<void> {
  const node = getNode(index, nodeId);
  if (node === undefined) {
    return err(domainError('E_NOT_FOUND', `node ${nodeId} does not exist`));
  }
  if (newParentId !== null) {
    if (newParentId === nodeId) {
      return err(domainError('E_HIERARCHY', 'a node cannot be its own parent (I1)'));
    }
    // under its own subtree = it is one of the new parent's ancestors
    if (findAncestor(index, newParentId, (a) => a.id === nodeId) !== undefined) {
      return err(
        domainError(
          'E_HIERARCHY',
          'a node cannot be moved under its own descendant (I1)',
        ),
      );
    }
  }
  return validateNodeParent(index, node.node_type, newParentId);
}

/**
 * Attribute key marking the PERSONAL vision: the one every account has from the
 * start (migration 0029 makes it with the account). It cannot be deleted, it is
 * always gray with a single pentagon, its roadmaps are temporary unless made
 * otherwise, and it does not use up one of the MAX_VISIONS.
 *
 * Only the server sets the mark (`withPersonalMark`): a client can neither make a
 * second Personal vision nor unmark its own.
 */
export const PERSONAL_VISION_KEY = 'personal' as const;

/** Its name until the user changes it. */
export const PERSONAL_VISION_TITLE = 'Personal';

/**
 * Where it starts: after every vision made the usual way ('a0', 'a1', …), so
 * lists and pickers that open on the first vision still open on the user's own.
 */
export const PERSONAL_VISION_SORT_ORDER = 'e00000';

/** Whether `node` is the account's Personal vision. */
export function isPersonalVision(
  node: { node_type?: NodeType; attributes?: Readonly<Record<string, unknown>> } | undefined | null,
): boolean {
  return (
    !!node &&
    (node.node_type === undefined || node.node_type === 'vision') &&
    node.attributes?.[PERSONAL_VISION_KEY] === true
  );
}

/** A copy of `attributes` with the Personal mark set (`personal` true) or removed, whatever it said. */
export function withPersonalMark(
  attributes: Readonly<Record<string, unknown>>,
  personal: boolean,
): JsonObject {
  const next: Record<string, unknown> = { ...attributes };
  if (personal) next[PERSONAL_VISION_KEY] = true;
  else delete next[PERSONAL_VISION_KEY];
  return next as JsonObject;
}

/** The Personal vision can be neither deleted nor turned into something else. */
export function validatePersonalKept(node: Node | undefined): Result<void> {
  if (!isPersonalVision(node)) return ok(undefined);
  return err(domainError('E_PERSONAL_VISION', 'the Personal vision is part of every account and cannot be removed'));
}

/** Live visions that count against MAX_VISIONS: all but the Personal one every account has. */
export function countVisions(index: TreeIndex): number {
  let count = 0;
  for (const node of index.byId.values()) {
    if (node.node_type === 'vision' && !isPersonalVision(node)) count += 1;
  }
  return count;
}

/** I2 for creating (or retyping into) a vision. */
export function validateVisionLimit(index: TreeIndex): Result<void> {
  if (countVisions(index) >= MAX_VISIONS) {
    return err(
      domainError('E_MAX_VISIONS', `at most ${MAX_VISIONS} visions per user (I2)`),
    );
  }
  return ok(undefined);
}

/** Attribute key marking an auto-created hidden default roadmap under a vision. */
export const IMPLICIT_DEFAULT_ROADMAP_KEY = 'implicit_default' as const;

/** Internal fallback title for auto-created default roadmaps (never shown as chrome when implicit-only). */
export const IMPLICIT_DEFAULT_ROADMAP_TITLE = 'Direct projects';

/** The Personal vision's auto-created roadmap goes by this name instead (migration 0032 renamed existing ones). */
export const PERSONAL_PROJECTS_ROADMAP_TITLE = 'Personal Projects';

/** The title an auto-created default roadmap gets under `vision`. */
export function implicitRoadmapTitleFor(vision: Pick<Node, 'node_type' | 'attributes'> | undefined | null): string {
  return isPersonalVision(vision) ? PERSONAL_PROJECTS_ROADMAP_TITLE : IMPLICIT_DEFAULT_ROADMAP_TITLE;
}

/** What a roadmap is called on screen: an auto-created one shows its fixed name, whatever its stored title. */
export function roadmapDisplayTitle(roadmap: Pick<Node, 'node_type' | 'attributes' | 'title'>): string {
  if (!isImplicitDefaultRoadmap(roadmap)) return roadmap.title;
  return roadmap.title === PERSONAL_PROJECTS_ROADMAP_TITLE ? PERSONAL_PROJECTS_ROADMAP_TITLE : IMPLICIT_DEFAULT_ROADMAP_TITLE;
}

/** Whether `node` is an auto-created implicit default roadmap wrapping direct vision projects. */
export function isImplicitDefaultRoadmap(
  node: Pick<Node, 'node_type' | 'attributes'> | undefined | null,
): boolean {
  return Boolean(
    node &&
      node.node_type === 'roadmap' &&
      node.attributes[IMPLICIT_DEFAULT_ROADMAP_KEY] === true,
  );
}

/** Finds the live implicit default roadmap under `visionId`, in sibling order. */
export function findImplicitDefaultRoadmap(
  index: TreeIndex,
  visionId: Uuid,
): Node | undefined {
  for (const child of childrenOf(index, visionId)) {
    if (isImplicitDefaultRoadmap(child)) return child;
  }
  return undefined;
}

/** Returns a shallow copy of `attributes` with `implicit_default` removed (promoting to an explicit roadmap). */
export function withoutImplicitDefault(
  attributes: Readonly<Record<string, unknown>>,
): JsonObject {
  const next: Record<string, unknown> = { ...attributes };
  delete next[IMPLICIT_DEFAULT_ROADMAP_KEY];
  return next as JsonObject;
}

/** Returns a shallow copy of `attributes` marked as an implicit default roadmap. */
export function withImplicitDefault(
  attributes: Readonly<Record<string, unknown>> = {},
): JsonObject {
  return { ...attributes, [IMPLICIT_DEFAULT_ROADMAP_KEY]: true } as JsonObject;
}
