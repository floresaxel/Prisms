// @vitest-environment jsdom
/**
 * The roadmap's board renders for each frame of a drag. Its cards are drawn again only
 * when what they show changes: the one being carried, not the forty lying still.
 */
import { createElement } from 'react';

import { buildTreeIndex, type Node } from '@prisms/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// every drawing of a free card asks for these words once: that is what is counted
const { drawn } = vi.hoisted(() => ({ drawn: { free: 0 } }));
vi.mock('../src/terms', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/terms')>();
  return {
    ...actual,
    tr: (s: string) => {
      if (s === 'Add a project before ') drawn.free += 1;
      return actual.tr(s);
    },
  };
});

import { RoadmapFlow, type FlowActions } from '../src/components/RoadmapFlow';
import { FLOW_LAYOUT_KEY } from '../src/roadmap-flow';
import { buildRoadmapModel } from '../src/roadmap-model';
import { installMemoryStorage } from './util/memory-storage';
import { reduceMotion } from './util/reduced-motion';
import { roadmapFixture } from './util/roadmap-fixture';

let restore = () => {};
beforeEach(() => {
  installMemoryStorage();
  localStorage.setItem(FLOW_LAYOUT_KEY, 'free');
  restore = reduceMotion();
  drawn.free = 0;
});
afterEach(() => {
  cleanup();
  restore();
});

function board() {
  const fx = roadmapFixture();
  const more: Node[] = Array.from({ length: 40 }, (_, i) => fx.node('project', `Project ${i}`, fx.ids.r));
  const tree = buildTreeIndex(fx.rows);
  const nothing = vi.fn(async () => undefined);
  render(
    createElement(RoadmapFlow, {
      model: buildRoadmapModel(tree, fx.edges, fx.ids.r.id)!,
      roadmap: tree.byId.get(fx.ids.r.id)!,
      vision: tree.byId.get(fx.ids.v.id)!,
      layouts: new Map(),
      actions: { createProject: nothing, rename: nothing, setAttributes: nothing, createLink: nothing, deleteLink: nothing, setPosition: nothing, deleteProject: nothing, decide: nothing, reopenDecision: nothing, newId: () => 'n', confirm: () => true } as unknown as FlowActions,
      onNavigate: vi.fn(),
    }),
  );
  return more;
}

describe('carrying one card among forty', () => {
  it('draws that one again as it moves, and none of the others', async () => {
    const more = board();
    expect(document.querySelectorAll('.px-rf-fcard').length).toBeGreaterThanOrEqual(47);
    const el = screen.getByTestId(`rf-fcard-${more[5]!.id}`);
    const x = parseFloat(el.style.left) + 20;
    const y = parseFloat(el.style.top) + 20;
    fireEvent.pointerDown(el.querySelector('.px-rf-body')!, { button: 0, clientX: x, clientY: y });
    fireEvent.pointerMove(screen.getByTestId('rf-board'), { clientX: x + 30, clientY: y + 30 }); // picked up
    expect(el.className).toContain('px-rf-fcard--drag');

    drawn.free = 0;
    const seen = new Set([el.style.left]);
    for (let i = 1; i <= 10; i++) {
      fireEvent.pointerMove(screen.getByTestId('rf-board'), { clientX: x + 30 + i * 9, clientY: y + 30 + i * 4 });
      await act(() => new Promise((r) => setTimeout(r, 20))); // the board follows once a frame
      seen.add(el.style.left);
    }
    expect(seen.size).toBeGreaterThan(5); // it did move
    expect(drawn.free).toBeGreaterThan(0);
    expect(drawn.free).toBeLessThanOrEqual(10 * 2); // that card alone (twice a move at most), of 47
    fireEvent.pointerUp(screen.getByTestId('rf-board'), { clientX: x, clientY: y });
  });

  it('draws none of them for a menu opening over the board', () => {
    board();
    drawn.free = 0;
    fireEvent.click(screen.getByTestId('rf-display'));
    expect(screen.getByTestId('rf-chain')).toBeTruthy();
    expect(drawn.free).toBe(0);
  });
});