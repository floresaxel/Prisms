/**
 * S4 DoD: I1 matrix test — every parent/child type pair — plus the I2
 * vision limit.
 */
import { describe, expect, it } from 'vitest';

import { NODE_TYPES, type NodeType } from '../../src/domain/entities';
import {
  countVisions,
  findImplicitDefaultRoadmap,
  isImplicitDefaultRoadmap,
  isPersonalVision,
  MAX_VISIONS,
  PERSONAL_VISION_SORT_ORDER,
  validateNodeMove,
  validateNodeParent,
  validateVisionLimit,
  withImplicitDefault,
  withoutImplicitDefault,
  withPersonalMark,
} from '../../src/graph/hierarchy';
import { checkNodeDelete, checkNodeRetype } from '../../src/commands/invariants';
import { sortOrderBetween } from '../../src/graph/order';
import { buildTreeIndex } from '../../src/graph/tree';
import { idOf, makeNode } from '../helpers/fixtures';

// One potential parent of every type.
const parentOf: Record<NodeType, ReturnType<typeof makeNode>> = {
  vision: makeNode({ id: idOf(1), node_type: 'vision' }),
  roadmap: makeNode({ id: idOf(2), node_type: 'roadmap', parent_id: idOf(1) }),
  project: makeNode({ id: idOf(3), node_type: 'project', parent_id: idOf(2) }),
  milestone: makeNode({ id: idOf(4), node_type: 'milestone', parent_id: idOf(3) }),
  task: makeNode({ id: idOf(5), node_type: 'task', parent_id: idOf(4) }),
  activity: makeNode({ id: idOf(6), node_type: 'activity' }),
  template: makeNode({ id: idOf(8), node_type: 'template' }),
};
const index = buildTreeIndex(Object.values(parentOf));

/** The I1 matrix exactly as specified in §6.7. */
const SPEC_ALLOWED: Record<NodeType, readonly NodeType[]> = {
  vision: [],
  roadmap: ['vision'],
  project: ['roadmap'],
  milestone: ['project'],
  task: ['milestone', 'project'],
  activity: [],
  template: [],
};
const SPEC_PARENTLESS: Record<NodeType, boolean> = {
  vision: true,
  roadmap: false,
  project: false,
  milestone: false,
  task: true, // habit-spawned; I3 enforces the xor
  activity: true,
  template: true,
};

describe('I1 matrix — every (child, parent) type pair', () => {
  for (const child of NODE_TYPES) {
    for (const parent of NODE_TYPES) {
      const allowed = SPEC_ALLOWED[child].includes(parent);
      it(`${child} under ${parent}: ${allowed ? 'allowed' : 'E_HIERARCHY'}`, () => {
        const verdict = validateNodeParent(index, child, parentOf[parent].id);
        expect(verdict.ok).toBe(allowed);
        if (!verdict.ok) expect(verdict.error.code).toBe('E_HIERARCHY');
      });
    }
    it(`${child} with no parent: ${SPEC_PARENTLESS[child] ? 'allowed' : 'E_HIERARCHY'}`, () => {
      const verdict = validateNodeParent(index, child, null);
      expect(verdict.ok).toBe(SPEC_PARENTLESS[child]);
      if (!verdict.ok) expect(verdict.error.code).toBe('E_HIERARCHY');
    });
  }

  it('missing parent id is E_NOT_FOUND', () => {
    const verdict = validateNodeParent(index, 'task', idOf(999));
    expect(!verdict.ok && verdict.error.code).toBe('E_NOT_FOUND');
  });
});

describe('templates', () => {
  it('nothing turns into a template, and a template into nothing else', () => {
    const { template, task, activity } = parentOf;
    for (const [node, to] of [[template, 'task'], [template, 'vision'], [task, 'template'], [activity, 'template']] as const) {
      const verdict = checkNodeRetype(index, { id: node.id, node_type: to });
      expect(!verdict.ok && verdict.error.code).toBe('E_HIERARCHY');
    }
  });
});

describe('validateNodeMove (node.move re-validates I1)', () => {
  // V ← R ← P ← M ← T plus a second project P2 under R.
  const V = makeNode({ id: idOf(1), node_type: 'vision' });
  const R = makeNode({ id: idOf(2), node_type: 'roadmap', parent_id: V.id });
  const P = makeNode({ id: idOf(3), node_type: 'project', parent_id: R.id });
  const M = makeNode({ id: idOf(4), node_type: 'milestone', parent_id: P.id });
  const T = makeNode({ id: idOf(5), node_type: 'task', parent_id: M.id });
  const P2 = makeNode({ id: idOf(7), node_type: 'project', parent_id: R.id, sort_order: 'a1' });
  const idx = buildTreeIndex([V, R, P, M, T, P2]);

  it('allows a legal re-parent (task milestone → project)', () => {
    expect(validateNodeMove(idx, T.id, P2.id).ok).toBe(true);
  });

  it('rejects typing violations on the new parent', () => {
    const verdict = validateNodeMove(idx, M.id, R.id);
    expect(!verdict.ok && verdict.error.code).toBe('E_HIERARCHY');
  });

  it('rejects self-parenting', () => {
    const verdict = validateNodeMove(idx, P.id, P.id);
    expect(!verdict.ok && verdict.error.code).toBe('E_HIERARCHY');
  });

  it('rejects moving a node under its own descendant', () => {
    const verdict = validateNodeMove(idx, P.id, M.id);
    expect(!verdict.ok && verdict.error.code).toBe('E_HIERARCHY');
  });

  it('rejects moving a missing node', () => {
    const verdict = validateNodeMove(idx, idOf(999), P.id);
    expect(!verdict.ok && verdict.error.code).toBe('E_NOT_FOUND');
  });
});

describe('I2 — max visions', () => {
  const visions = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      makeNode({ id: idOf(100 + i), node_type: 'vision', sort_order: `a${i}` }),
    );

  it('allows creating up to the limit', () => {
    const under = visions(MAX_VISIONS - 1);
    expect(countVisions(buildTreeIndex(under))).toBe(MAX_VISIONS - 1);
    expect(validateVisionLimit(buildTreeIndex(under)).ok).toBe(true);
  });

  it('rejects one past the limit with E_MAX_VISIONS', () => {
    const verdict = validateVisionLimit(buildTreeIndex(visions(MAX_VISIONS)));
    expect(!verdict.ok && verdict.error.code).toBe('E_MAX_VISIONS');
  });

  it('ignores soft-deleted visions', () => {
    const atLimit = visions(MAX_VISIONS);
    (atLimit[0] as { deleted_at: string | null }).deleted_at = '2026-06-02T00:00:00.000Z';
    const idx = buildTreeIndex(atLimit);
    expect(countVisions(idx)).toBe(MAX_VISIONS - 1);
    expect(validateVisionLimit(idx).ok).toBe(true);
  });
});

describe('the Personal vision', () => {
  const personal = makeNode({ id: idOf(90), node_type: 'vision', attributes: { personal: true } });
  const plain = makeNode({ id: idOf(91), node_type: 'vision' });
  const roadmap = makeNode({ id: idOf(92), node_type: 'roadmap', parent_id: personal.id });
  const idx = buildTreeIndex([personal, plain, roadmap]);

  it('is a vision with the mark, and nothing else is', () => {
    expect(isPersonalVision(personal)).toBe(true);
    expect(isPersonalVision(plain)).toBe(false);
    expect(isPersonalVision({ ...roadmap, attributes: { personal: true } })).toBe(false);
    expect(isPersonalVision({ ...plain, attributes: { personal: 'true' } })).toBe(false);
    expect(isPersonalVision(undefined)).toBe(false);
  });

  it('cannot be deleted or retyped; what is under it, and other visions, can', () => {
    const del = checkNodeDelete(idx, personal.id);
    expect(!del.ok && del.error.code).toBe('E_PERSONAL_VISION');
    const retype = checkNodeRetype(idx, { id: personal.id, node_type: 'activity' });
    expect(!retype.ok && retype.error.code).toBe('E_PERSONAL_VISION');
    expect(checkNodeDelete(idx, plain.id).ok).toBe(true);
    expect(checkNodeDelete(idx, roadmap.id).ok).toBe(true);
    expect(checkNodeDelete(idx, idOf(999)).ok).toBe(true);
  });

  it('does not use up one of the MAX_VISIONS', () => {
    const others = Array.from({ length: MAX_VISIONS - 1 }, (_, i) => makeNode({ id: idOf(100 + i), node_type: 'vision' }));
    const under = buildTreeIndex([personal, ...others]);
    expect(countVisions(under)).toBe(MAX_VISIONS - 1);
    expect(validateVisionLimit(under).ok).toBe(true);
  });

  it('keeps the mark or drops it, whatever the bag says', () => {
    expect(withPersonalMark({ horizon: 1 }, true)).toEqual({ horizon: 1, personal: true });
    expect(withPersonalMark({ horizon: 1, personal: true }, false)).toEqual({ horizon: 1 });
  });

  it('starts at a legal sort key, after the usual ones', () => {
    expect(sortOrderBetween('a9', PERSONAL_VISION_SORT_ORDER) < PERSONAL_VISION_SORT_ORDER).toBe(true);
    expect(sortOrderBetween(PERSONAL_VISION_SORT_ORDER, null) > PERSONAL_VISION_SORT_ORDER).toBe(true);
  });
});

describe('implicit default roadmap helpers', () => {
  it('identifies implicit default roadmaps and ignores other nodes', () => {
    const vision = makeNode({ id: idOf(200), node_type: 'vision', attributes: { implicit_default: true } });
    const explicitRm = makeNode({ id: idOf(201), node_type: 'roadmap', parent_id: vision.id });
    const implicitRm = makeNode({
      id: idOf(202),
      node_type: 'roadmap',
      parent_id: vision.id,
      attributes: withImplicitDefault({ theme: 'calm' }),
    });
    expect(isImplicitDefaultRoadmap(vision)).toBe(false);
    expect(isImplicitDefaultRoadmap(explicitRm)).toBe(false);
    expect(isImplicitDefaultRoadmap(implicitRm)).toBe(true);
    expect(isImplicitDefaultRoadmap(undefined)).toBe(false);
  });

  it('finds the live implicit default roadmap under a vision and ignores deleted ones', () => {
    const vision = makeNode({ id: idOf(210), node_type: 'vision' });
    const deletedImplicit = makeNode({
      id: idOf(211),
      node_type: 'roadmap',
      parent_id: vision.id,
      attributes: withImplicitDefault(),
      deleted_at: '2026-06-02T00:00:00.000Z',
    });
    const explicitRm = makeNode({ id: idOf(212), node_type: 'roadmap', parent_id: vision.id, sort_order: 'a0' });
    const implicitRm = makeNode({
      id: idOf(213),
      node_type: 'roadmap',
      parent_id: vision.id,
      sort_order: 'a1',
      attributes: withImplicitDefault(),
    });
    const idx = buildTreeIndex([vision, deletedImplicit, explicitRm, implicitRm]);
    expect(findImplicitDefaultRoadmap(idx, vision.id)?.id).toBe(implicitRm.id);
    expect(findImplicitDefaultRoadmap(idx, idOf(999))).toBeUndefined();
  });

  it('strips implicit_default without mutating or dropping sibling attributes', () => {
    const original = withImplicitDefault({ outcomes: ['Ship v1'], milestones: [] });
    const promoted = withoutImplicitDefault(original);
    expect(original.implicit_default).toBe(true);
    expect(promoted).toEqual({ outcomes: ['Ship v1'], milestones: [] });
    expect('implicit_default' in promoted).toBe(false);
  });
});
