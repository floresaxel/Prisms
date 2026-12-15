/** Roadmap decisions (status/decisions.ts) and the project archive they use (graph/archive.ts). */
import { describe, expect, it } from 'vitest';

import {
  archivedSubtreeIds,
  decisionArchiver,
  isArchivedProject,
  projectArchivedAt,
  projectArchivedBy,
  withProjectArchived,
} from '../../src/graph/archive';
import {
  decisionLosers,
  decisionPathIds,
  newDecision,
  otherBranch,
  readRoadmapDecisions,
  withoutDecisionRef,
  withRoadmapDecisions,
  type RoadmapDecision,
} from '../../src/status/decisions';
import { idOf, makeNode } from '../helpers/fixtures';

const AT = '2026-12-14T09:00:00.000Z';
const dec = (patch: Partial<RoadmapDecision> = {}): RoadmapDecision => ({ ...newDecision('d1', ['o']), ...patch });

describe('readRoadmapDecisions / withRoadmapDecisions', () => {
  it('round-trips a decision and keeps the other attributes', () => {
    const d = dec({ question: 'Build or buy?', a: { label: 'Build', ids: ['a1'] }, b: { label: 'Buy', ids: ['b1'] }, backIds: ['z'], x: 10.4, y: 20 });
    const attrs = withRoadmapDecisions({ outcomes: [], keep: 1 }, [d]);
    expect(attrs['keep']).toBe(1);
    expect(readRoadmapDecisions(attrs)).toEqual([{ ...d, x: 10, y: 20 }]);
  });

  it('drops malformed entries and duplicate ids without throwing', () => {
    const raw = { decisions: [null, 5, { id: '' }, { id: 'x', a: 'nope', chosen: 'c', fromIds: [1, 'p', 'p'] }, { id: 'x' }] };
    const out = readRoadmapDecisions(raw);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'x', a: { label: '', ids: [] }, chosen: null, fromIds: ['p'], archivedIds: [] });
    expect(readRoadmapDecisions(null)).toEqual([]);
  });

  it('remembers what deciding archived only while it is decided', () => {
    const decided = dec({ chosen: 'a', decidedAt: AT, archivedIds: ['b1'] });
    expect(readRoadmapDecisions(withRoadmapDecisions({}, [decided]))[0]).toMatchObject({ chosen: 'a', decidedAt: AT, archivedIds: ['b1'] });
    const open = readRoadmapDecisions({ decisions: [{ id: 'd', chosen: null, decidedAt: AT, archivedIds: ['b1'] }] })[0]!;
    expect(open.archivedIds).toEqual([]);
    expect(open.decidedAt).toBeUndefined();
  });

  it('omits the key when there are none', () => {
    expect('decisions' in withRoadmapDecisions({ decisions: [] }, [])).toBe(false);
  });

  it('takes a project off every list of a decision', () => {
    const d = withoutDecisionRef(dec({ a: { label: 'A', ids: ['p', 'q'] }, backIds: ['p'], fromIds: ['p'] }), 'p');
    expect([d.fromIds, d.a.ids, d.backIds]).toEqual([[], ['q'], []]);
    expect(otherBranch('a')).toBe('b');
  });
});

describe('decision paths', () => {
  // o → (decision) → A: a1 → a2 → join ; B: b1 → b2 → join → end
  const links = [
    { from: 'a1', to: 'a2' },
    { from: 'a2', to: 'join' },
    { from: 'b1', to: 'b2' },
    { from: 'b2', to: 'join' },
    { from: 'join', to: 'end' },
  ];
  const d = dec({ a: { label: 'A', ids: ['a1'] }, b: { label: 'B', ids: ['b1'] } });

  it('runs from where each path starts along the links', () => {
    expect([...decisionPathIds(d, 'a', links)].sort()).toEqual(['a1', 'a2', 'end', 'join']);
  });

  it('archives only what the other path alone reaches: where the paths join stays', () => {
    expect(decisionLosers(d, 'a', links).sort()).toEqual(['b1', 'b2']);
    expect(decisionLosers(d, 'b', links).sort()).toEqual(['a1', 'a2']);
  });

  it('never runs back into its own origin, even through a loop', () => {
    const loop = [...links, { from: 'b2', to: 'o' }];
    expect(decisionLosers(d, 'a', loop)).not.toContain('o');
  });

  it('carries on down both paths of a later decision the losing path leads into', () => {
    const later = { ...newDecision('d2', ['b2']), a: { label: '', ids: ['c1'] }, b: { label: '', ids: ['c2'] } };
    expect(decisionLosers(d, 'a', links, [d, later]).sort()).toEqual(['b1', 'b2', 'c1', 'c2']);
    // decided already: only the path it took goes on
    expect(decisionLosers(d, 'a', links, [d, { ...later, chosen: 'b' }]).sort()).toEqual(['b1', 'b2', 'c2']);
  });
});

describe('project archive', () => {
  const project = (n: number, attributes: Record<string, unknown> = {}) =>
    makeNode({ id: idOf(n), node_type: 'project', parent_id: idOf(2), attributes: attributes as never });

  it('reads and writes archived_at / archived_by on projects only', () => {
    const attrs = withProjectArchived({ size: 'S' }, AT, decisionArchiver('d1'));
    const p = project(3, attrs);
    expect([projectArchivedAt(p), projectArchivedBy(p), isArchivedProject(p)]).toEqual([AT, 'decision:d1', true]);
    expect(withProjectArchived(attrs, null)).toEqual({ size: 'S' });
    expect(isArchivedProject(makeNode({ id: idOf(9), node_type: 'roadmap', attributes: { archived_at: AT } as never }))).toBe(false);
  });

  it('leaves an archived project out with everything under it, the project included', () => {
    const rows = [
      makeNode({ id: idOf(1), node_type: 'vision' }),
      makeNode({ id: idOf(2), node_type: 'roadmap', parent_id: idOf(1) }),
      project(3, withProjectArchived({}, AT)),
      makeNode({ id: idOf(4), node_type: 'task', parent_id: idOf(3) }),
      project(5),
      makeNode({ id: idOf(6), node_type: 'task', parent_id: idOf(5) }),
    ];
    expect([...archivedSubtreeIds(rows)].sort()).toEqual([idOf(3), idOf(4)].sort());
  });
});
