/**
 * Vision-driven outcomes: an outcome that comes true once another vision is achieved
 * (vision-achieved.ts), and how the flow counts it (roadmap-flow: FlowCap.driver / met).
 */
import { buildTreeIndex, VISION_CURRENT_ROADMAP_KEY, type Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { buildFlow, capFrac, outcomeGap, readOutcomes, withOutcomes, type FlowOutcome } from '../src/roadmap-flow';
import { buildRoadmapModel } from '../src/roadmap-model';
import { isVisionAchieved, visionDrivers, visionPentagons, visionsWaitedOn, wouldLoop } from '../src/vision-achieved';

import { roadmapFixture } from './util/roadmap-fixture';

const T1 = '2026-02-01T00:00:00Z';
const done = { completed_at: T1, completion_disposition: 'completed' as const };

/**
 * The novel (fixture) plus a second vision, "Get published", whose roadmap has one outcome
 * delivered by one project with one task. The novel's roadmap gets `novelOutcomes`.
 */
function setup({ agentDone = true, novelOutcomes = [] as FlowOutcome[], publishOutcomes = undefined as ((v1: string) => FlowOutcome[]) | undefined } = {}) {
  const fx = roadmapFixture();
  const v2 = fx.node('vision', 'Get published', null);
  const r2 = fx.node('roadmap', 'Find a publisher', v2);
  const pa = fx.node('project', 'Sign an agent', r2, { attributes: { outcome_id: 'o-agent' } });
  fx.node('task', 'Query letters', pa, agentDone ? done : {});
  const v1 = fx.ids.v.id;
  const pub = publishOutcomes?.(v1) ?? [{ id: 'o-agent', name: 'Agent', statement: 'An agent represents the book', measure: '' }];
  const rows: Node[] = fx.rows.map((n) => {
    if (n.id === r2.id) return { ...n, attributes: withOutcomes(n.attributes, pub) } as Node;
    if (n.id === fx.ids.r.id) return { ...n, attributes: withOutcomes(n.attributes, novelOutcomes) } as Node;
    return n;
  });
  const tree = buildTreeIndex(rows);
  return { fx, tree, v1, v2: v2.id, r2: r2.id };
}

describe('vision_id in attributes', () => {
  it('reads and writes an outcome’s vision, and drops a malformed one', () => {
    const read = readOutcomes({ outcomes: [{ id: 'a', name: 'A', vision_id: 'v-2' }, { id: 'b', name: 'B', vision_id: 7 }] });
    expect(read[0]!.visionId).toBe('v-2');
    expect(read[1]!.visionId).toBeUndefined();
    const written = withOutcomes({}, read)['outcomes'] as Record<string, unknown>[];
    expect(written[0]!['vision_id']).toBe('v-2');
    expect('vision_id' in written[1]!).toBe(false);
    // cleared: the key goes
    const cleared = withOutcomes({}, [{ ...read[0]!, visionId: undefined }])['outcomes'] as Record<string, unknown>[];
    expect('vision_id' in cleared[0]!).toBe(false);
  });
});

describe('isVisionAchieved', () => {
  it('is achieved once every outcome of its current roadmap is true', () => {
    expect(isVisionAchieved(setup().tree, setup().v2)).toBe(true);
    const open = setup({ agentDone: false });
    expect(isVisionAchieved(open.tree, open.v2)).toBe(false);
  });

  it('is never achieved with no outcomes, or an outcome nothing delivers', () => {
    const { tree, v1 } = setup();
    expect(isVisionAchieved(tree, v1)).toBe(false); // the novel's roadmap has no outcomes
    const gap = setup({ publishOutcomes: () => [{ id: 'o-agent', name: 'Agent', statement: '', measure: '' }, { id: 'o-deal', name: 'Deal', statement: '', measure: '' }] });
    expect(isVisionAchieved(gap.tree, gap.v2)).toBe(false);
  });

  it('follows a vision-driven outcome to the vision it waits on', () => {
    // the novel's only outcome waits on "Get published", which is achieved
    const fx0 = setup();
    const driven = setup({ novelOutcomes: [{ id: 'o-pub', name: 'Published', statement: '', measure: '', visionId: fx0.v2 }] });
    // (setup makes the same ids every time)
    expect(driven.v2).toBe(fx0.v2);
    expect(isVisionAchieved(driven.tree, driven.v1)).toBe(true);
    const waiting = setup({ agentDone: false, novelOutcomes: [{ id: 'o-pub', name: 'Published', statement: '', measure: '', visionId: fx0.v2 }] });
    expect(isVisionAchieved(waiting.tree, waiting.v1)).toBe(false);
  });

  it('never achieves visions that wait on each other, and calls picking one a loop', () => {
    const { v2 } = setup();
    const loop = setup({
      novelOutcomes: [{ id: 'o-pub', name: 'Published', statement: '', measure: '', visionId: v2 }],
      publishOutcomes: (v1) => [{ id: 'o-agent', name: 'Agent', statement: '', measure: '', visionId: v1 }],
    });
    expect(isVisionAchieved(loop.tree, loop.v1)).toBe(false);
    expect(isVisionAchieved(loop.tree, loop.v2)).toBe(false);
    expect(visionsWaitedOn(loop.tree, loop.v1)).toEqual(new Set([loop.v2, loop.v1]));

    const one = setup({ novelOutcomes: [{ id: 'o-pub', name: 'Published', statement: '', measure: '', visionId: v2 }] });
    expect(wouldLoop(one.tree, one.v2, one.v1)).toBe(true); // the novel already waits on "Get published"
    expect(wouldLoop(one.tree, one.v1, one.v2)).toBe(false);
    expect(wouldLoop(one.tree, one.v1, one.v1)).toBe(true); // never on itself
  });

  it('lists every vision with its title and whether it is achieved', () => {
    const { tree, v1, v2 } = setup();
    const d = visionDrivers(tree);
    expect(d.get(v2)).toEqual({ visionId: v2, title: 'Get published', achieved: true });
    expect(d.get(v1)?.achieved).toBe(false);
  });
});

describe('visionPentagons', () => {
  const waits = (id: string, visionId?: string): FlowOutcome => ({ id, name: id, statement: '', measure: '', visionId });
  const { v1, v2 } = setup();
  const counts = (novelOutcomes: FlowOutcome[], publishOutcomes?: (v1: string) => FlowOutcome[]) => {
    const m = visionPentagons(setup({ novelOutcomes, publishOutcomes }).tree);
    return [m.get(v1), m.get(v2)];
  };

  it('is a double for a vision that waits on none and none waits on', () => {
    expect(counts([])).toEqual([2, 2]);
    expect(counts([waits('plain')])).toEqual([2, 2]);
    expect(counts([waits('gone', 'not-a-vision')])).toEqual([2, 2]);
  });

  it('is a triple with one vision-driven outcome, and a single for the vision it waits on', () => {
    expect(counts([waits('a', v2), waits('plain')])).toEqual([3, 1]);
  });

  it('is a quadruple with two, and stays there with more', () => {
    expect(counts([waits('a', v2), waits('b', v2)])).toEqual([4, 1]);
    expect(counts([waits('a', v2), waits('b', v2), waits('c', v2)])).toEqual([4, 1]);
  });

  it('goes by its own outcomes when it both waits and is waited on', () => {
    expect(counts([waits('a', v2)], (v) => [waits('b', v)])).toEqual([3, 3]);
  });

  it('is always a single for the Personal vision', () => {
    const s = setup({ novelOutcomes: [waits('a', v2), waits('b', v2)] });
    const personal = buildTreeIndex([...s.tree.byId.values()].map((n) => (n.id === v1 ? ({ ...n, attributes: { ...n.attributes, personal: true } } as Node) : n)));
    expect(visionPentagons(personal).get(v1)).toBe(1);
  });

  it('reads the current roadmap only', () => {
    const s = setup({ novelOutcomes: [waits('a', v2)] });
    const other = s.fx.node('roadmap', 'Self-publish', s.fx.ids.v);
    const rows = [...s.tree.byId.values(), other].map((n) => (n.id === v1 ? ({ ...n, attributes: { ...n.attributes, [VISION_CURRENT_ROADMAP_KEY]: other.id } } as Node) : n));
    const m = visionPentagons(buildTreeIndex(rows));
    expect([m.get(v1), m.get(v2)]).toEqual([2, 2]);
  });
});

describe('a vision-driven outcome on the flow', () => {
  const capOf = (novelOutcomes: FlowOutcome[], agentDone = true, deliver: Record<string, string> = {}) => {
    const s = setup({ agentDone, novelOutcomes });
    const rows = [...s.tree.byId.values()].map((n) => (deliver[n.id] ? ({ ...n, attributes: { outcome_id: deliver[n.id] } } as Node) : n));
    const tree = buildTreeIndex(rows);
    const model = buildRoadmapModel(tree, s.fx.edges, s.fx.ids.r.id)!;
    const flow = buildFlow(model, readOutcomes(tree.byId.get(s.fx.ids.r.id)!.attributes), undefined, undefined, 0, visionDrivers(tree));
    return { flow, cap: flow.caps[0]!, ids: s.fx.ids };
  };

  it('is true once its vision is achieved, with nothing on this roadmap delivering it — and no gap', () => {
    const v2 = setup().v2;
    const o: FlowOutcome = { id: 'o-pub', name: 'Published', statement: 'In shops', measure: '', visionId: v2 };
    const { flow, cap } = capOf([o]);
    expect(cap.driver?.title).toBe('Get published');
    expect(cap.met).toBe(true);
    expect(outcomeGap(cap)).toBe(false);
    expect(capFrac(cap)).toBe(1);
    expect(flow.gaps.some((g) => g.kind === 'outcome')).toBe(false);

    const waiting = capOf([o], false).cap;
    expect(waiting.met).toBe(false);
    expect(capFrac(waiting)).toBe(0);
  });

  it('still waits on the projects that deliver it', () => {
    const fx = roadmapFixture();
    const v2 = setup().v2;
    const o: FlowOutcome = { id: 'o-pub', name: 'Published', statement: '', measure: '', visionId: v2 };
    // Draft act two (open tasks) also delivers it
    const { cap } = capOf([o], true, { [fx.ids.p2.id]: 'o-pub' });
    expect(cap.count).toBe(1);
    expect(cap.done).toBe(0);
    expect(cap.met).toBe(false);
    expect(capFrac(cap)).toBe(0.5);
  });

  it('acts as a plain outcome when its vision is gone', () => {
    const o: FlowOutcome = { id: 'o-pub', name: 'Published', statement: '', measure: '', visionId: 'not-a-vision' };
    const { cap } = capOf([o]);
    expect(cap.driver).toBeNull();
    expect(cap.met).toBe(false);
    expect(outcomeGap(cap)).toBe(true);
  });
});
