// @vitest-environment jsdom
/**
 * The Shape card as a user meets it: what it says, zooming in and back out,
 * switching what width stands for, and pinning a task to open its roadmap.
 *
 * The component takes the tree as a prop and reads no hooks of its own, so it
 * renders here without a PowerSync runtime or any mocks. jsdom has no layout,
 * so the chart is never measured and every block keeps its label (the "tight"
 * rule is a pixel rule, covered by looking at the real page).
 */
import { createElement } from 'react';

import { buildTreeIndex, SYNC_ROW_DEFAULTS, type Node, type TreeIndex } from '@prisms/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VisionShape } from '../src/components/VisionShape';

import { installMemoryStorage } from './util/memory-storage';
import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();

function mount(
  visionId = ids.v.id,
  opts: { tree?: TreeIndex; onAddPrism?: (title: string) => void | Promise<void> } = {},
) {
  const onNavigate = vi.fn();
  const result = render(
    createElement(VisionShape, {
      tree: opts.tree ?? tree,
      visionId,
      color: '#4f46e5',
      onNavigate,
      onAddPrism: opts.onAddPrism,
    }),
  );
  return { onNavigate, ...result };
}

const cell = (id: string) => screen.queryByTestId(`shape-cell-${id}`);
const note = () => screen.queryByTestId('shape-note')?.textContent ?? null;
const crumb = (id: string) => screen.getByTestId(`shape-crumb-${id}`);
/** The path's steps, as their names, in order. */
const path = () => [...screen.getByTestId('shape-trail').querySelectorAll('.px-shape-crumb-t')].map((e) => e.textContent);
const detail = () => screen.getByTestId('shape-detail').textContent;

// The view choice is remembered per device: each test starts with empty storage.
beforeEach(() => installMemoryStorage());
afterEach(cleanup);

describe('the Shape card', () => {
  it('opens on the whole vision, sized by open tasks', () => {
    mount();
    expect(screen.getByTestId('shape-metric-open').getAttribute('aria-checked')).toBe('true');
    expect(detail()).toContain('Become an author');
    expect(detail()).toContain('9 tasks · 3 done');
    // no summary sentence, no "Up a level": the path is the navigation, and at
    // the top it is just where you are
    expect(screen.queryByTestId('shape-insight')).toBeNull();
    expect(screen.queryByTestId('shape-up')).toBeNull();
    expect(note()).toBeNull();
    expect(path()).toEqual(['Become an author']);
    expect(crumb(ids.v.id).getAttribute('aria-current')).toBe('location');
    expect((crumb(ids.v.id) as HTMLButtonElement).disabled).toBe(true);
  });

  it('hides a branch with nothing open, from sight and from the keyboard', () => {
    mount();
    const r3 = cell(ids.r3.id)!;
    expect(r3.className).toContain('px-shape-cell--off');
    expect(r3.getAttribute('tabindex')).toBe('-1');
    expect(r3.getAttribute('aria-hidden')).toBe('true');
    // and a done task is drawn but has no width to be seen at
    expect(cell(ids.t1.id)!.className).toContain('px-shape-cell--off');
  });

  it('never draws an obsolete task', () => {
    mount();
    expect(cell(ids.t8.id)).toBeNull();
  });

  it('zooms into a block and back out by the path and Esc', () => {
    mount();
    fireEvent.click(cell(ids.r1.id)!);
    expect(cell(ids.r1.id)!.dataset.row).toBe('0');
    expect(cell(ids.r2.id)).toBeNull(); // a sibling leaves with the zoom
    expect(path()).toEqual(['Become an author', 'Finish the novel']);
    expect(crumb(ids.r1.id).getAttribute('aria-current')).toBe('location');
    // plain text on screen; the level is in its accessible name
    expect(crumb(ids.v.id).textContent).toBe('Become an author');
    expect(crumb(ids.v.id).getAttribute('aria-label')).toBe('Vision Become an author');

    fireEvent.click(cell(ids.p2.id)!);
    expect(cell(ids.p2.id)!.dataset.row).toBe('0');
    expect(path()).toEqual(['Become an author', 'Finish the novel', 'Revise act one']);

    fireEvent.keyDown(cell(ids.p2.id)!, { key: 'Escape' });
    expect(cell(ids.r1.id)!.dataset.row).toBe('0');

    fireEvent.click(cell(ids.p2.id)!);
    fireEvent.click(crumb(ids.r1.id)); // a step in the middle of the path
    expect(cell(ids.r1.id)!.dataset.row).toBe('0');

    fireEvent.click(cell(ids.p1.id)!);
    fireEvent.click(crumb(ids.v.id)); // the path's first step: the whole vision
    expect(cell(ids.v.id)!.dataset.row).toBe('0');
    expect(path()).toEqual(['Become an author']);
  });

  it('goes up a level when the top block is clicked', () => {
    mount();
    fireEvent.click(cell(ids.r2.id)!);
    fireEvent.click(cell(ids.r2.id)!);
    expect(cell(ids.v.id)!.dataset.row).toBe('0');
  });

  it('says which open tasks "Time left" cannot show', () => {
    mount();
    fireEvent.click(screen.getByTestId('shape-metric-time'));
    expect(screen.getByTestId('shape-metric-time').getAttribute('aria-checked')).toBe('true');
    expect(note()).toBe('1 open task has no estimate, so it is not shown at this width.');
    // and the note goes when the branch in focus has none missing
    fireEvent.click(cell(ids.r2.id)!);
    expect(note()).toBeNull();
  });

  it('pins a task and opens the roadmap it sits under', () => {
    const { onNavigate } = mount();
    fireEvent.click(cell(ids.t2.id)!);
    expect(cell(ids.t2.id)!.className).toContain('px-shape-cell--pinned');
    expect(detail()).toContain('Write ch. 11');
    expect(detail()).toContain('Open · 6h 0m estimated');
    fireEvent.click(screen.getByTestId('shape-open-roadmap'));
    expect(onNavigate).toHaveBeenCalledWith(`/roadmap#${ids.r1.id}`);
  });

  it("opens a task's details card when its block is clicked", () => {
    const onOpenTask = vi.fn();
    render(createElement(VisionShape, { tree, visionId: ids.v.id, color: '#4f46e5', onNavigate: vi.fn(), onOpenTask }));
    fireEvent.click(cell(ids.t2.id)!);
    expect(onOpenTask).toHaveBeenCalledTimes(1);
    expect(onOpenTask).toHaveBeenCalledWith(ids.t2.id);
  });

  it('shows what is hovered over the pinned task, and falls back when it leaves', () => {
    mount();
    fireEvent.click(cell(ids.t2.id)!);
    fireEvent.mouseEnter(cell(ids.p3.id)!);
    expect(detail()).toContain('Newsletter');
    fireEvent.mouseLeave(cell(ids.p3.id)!);
    expect(detail()).toContain('Write ch. 11');
  });

  it('always draws the Vision Shape chart with soft/blurry edges and inline Add prism when layers are missing', () => {
    const onAddPrism = vi.fn();
    mount(ids.empty.id, { onAddPrism });
    expect(screen.queryByTestId('shape-empty')).toBeNull();
    expect(screen.getByTestId('shape-trail')).not.toBeNull();
    expect(screen.getByTestId('vis-shape').dataset.shapeStage).toBe('0');

    // Icicle root bar is rendered with soft/blurry edges and no outer rows
    const rootCell = cell(ids.empty.id)!;
    expect(rootCell.className).toContain('px-shape-cell--soft');
    expect(Number(rootCell.dataset.blur)).toBeGreaterThan(0);

    // Switch to Sunburst: center pentagon has SVG blur and no outer rings
    fireEvent.click(screen.getByTestId('shape-view-sunburst'));
    const core = screen.getByTestId('shape-sunburst-core');
    expect(core.dataset.stage).toBe('0');
    expect(Number(core.dataset.blur)).toBeGreaterThan(0);
    expect(core.getAttribute('filter')).toMatch(/^url\(#/);
    expect(screen.getByTestId('shape-sunburst-empty-side')).not.toBeNull();

    // Inline "Add prism" action right inside the Shape card
    fireEvent.click(screen.getByTestId('shape-add-prism'));
    const input = screen.getByTestId('shape-add-prism-input');
    fireEvent.change(input, { target: { value: 'First prism' } });
    fireEvent.click(screen.getByTestId('shape-add-prism-submit'));
    expect(onAddPrism).toHaveBeenCalledWith('First prism');
  });

  it('progressively sharpens the center pentagon / root bar as prisms, projects, and tasks are added', () => {
    const T0 = '2026-01-01T00:00:00Z';
    const u = (n: number) => `00000000-0000-4000-7000-${n.toString().padStart(12, '0')}`;
    const mk = (id: number, node_type: Node['node_type'], title: string, parent_id: string | null): Node => ({
      id: u(id), user_id: u(0), created_at: T0, updated_at: T0, deleted_at: null, ...SYNC_ROW_DEFAULTS,
      parent_id, node_type, title, description: '', sort_order: `a${id}`,
      start_date: null, due_date: null, estimate_minutes: node_type === 'task' ? 60 : null,
      completed_at: null, completion_disposition: null, completed_in_block_id: null, ref_number: null, template_id: null, template_number: null, habit_id: null, attributes: {},
    });
    const v = mk(1, 'vision', 'V', null);
    const r = mk(2, 'roadmap', 'R1', v.id);
    const p = mk(3, 'project', 'P1', r.id);
    const t = mk(4, 'task', 'T1', p.id);

    const { rerender } = mount(v.id, { tree: buildTreeIndex([v]) });
    fireEvent.click(screen.getByTestId('shape-view-sunburst'));
    const blur0 = Number(screen.getByTestId('shape-sunburst-core').dataset.blur);
    expect(screen.queryByTestId(`shape-arc-${r.id}`)).toBeNull();

    rerender(createElement(VisionShape, { tree: buildTreeIndex([v, r]), visionId: v.id, color: '#4f46e5', onNavigate: vi.fn() }));
    const blur1 = Number(screen.getByTestId('shape-sunburst-core').dataset.blur);
    expect(blur1).toBeLessThan(blur0);
    expect(screen.getByTestId(`shape-arc-${r.id}`)).not.toBeNull();

    rerender(createElement(VisionShape, { tree: buildTreeIndex([v, r, p]), visionId: v.id, color: '#4f46e5', onNavigate: vi.fn() }));
    const blur2 = Number(screen.getByTestId('shape-sunburst-core').dataset.blur);
    expect(blur2).toBeLessThan(blur1);
    expect(screen.getByTestId(`shape-arc-${p.id}`)).not.toBeNull();

    rerender(createElement(VisionShape, { tree: buildTreeIndex([v, r, p, t]), visionId: v.id, color: '#4f46e5', onNavigate: vi.fn() }));
    const core3 = screen.getByTestId('shape-sunburst-core');
    expect(Number(core3.dataset.blur)).toBe(0);
    expect(core3.getAttribute('filter')).toBeNull();
    expect(screen.queryByTestId('shape-missing-bar')).toBeNull();
  });

  it('indicates OR-plan branches and the leading OR path in Icicle, Sunburst, and Detail', () => {
    const T0 = '2026-01-01T00:00:00Z';
    const u = (n: number) => `00000000-0000-4000-6000-${n.toString().padStart(12, '0')}`;
    const mk = (id: number, node_type: Node['node_type'], title: string, parent_id: string | null, extra: Partial<Node> = {}): Node => ({
      id: u(id), user_id: u(0), created_at: T0, updated_at: T0, deleted_at: null, ...SYNC_ROW_DEFAULTS,
      parent_id, node_type, title, description: '', sort_order: `a${id}`,
      start_date: null, due_date: null, estimate_minutes: node_type === 'task' ? 60 : null,
      completed_at: null, completion_disposition: null, completed_in_block_id: null, ref_number: null, template_id: null, template_number: null, habit_id: null, attributes: {}, ...extra,
    });
    const v = mk(1, 'vision', 'Ship book', null);
    const r1 = mk(2, 'roadmap', 'Traditional', v.id, { attributes: { or_group_id: 'g1' } });
    const p1 = mk(3, 'project', 'Query', r1.id);
    const t1 = mk(4, 'task', 'Done task', p1.id, { completed_at: T0, completion_disposition: 'completed' });
    const t2 = mk(5, 'task', 'Open task', p1.id);
    const r2 = mk(6, 'roadmap', 'Self-publish', v.id, { attributes: { or_group_id: 'g1', alternate_of_id: r1.id } });
    const p2 = mk(7, 'project', 'Format', r2.id);
    const t3 = mk(8, 'task', 'Layout', p2.id);

    mount(v.id, { tree: buildTreeIndex([v, r1, p1, t1, t2, r2, p2, t3]) });
    expect(cell(r1.id)!.dataset.orLeading).toBe('true');
    expect(cell(r2.id)!.dataset.orLeading).toBe('false');
    expect(cell(r1.id)!.textContent).toContain('OR · Leading');
    expect(detail()).toContain('50% complete');

    fireEvent.mouseEnter(cell(r1.id)!);
    expect(screen.getByTestId('shape-detail-or').textContent).toContain('Leading');

    fireEvent.click(screen.getByTestId('shape-view-sunburst'));
    expect(screen.getByTestId('shape-center').textContent).toContain('50%');
    expect(screen.getByTestId(`shape-row-${r1.id}`).textContent).toContain('OR · Leading');
  });

  it('draws nothing for a vision that is not in the tree', () => {
    mount('00000000-0000-4000-8000-999999999999');
    expect(screen.queryByTestId('vis-shape')).toBeNull();
  });
});

describe('the sunburst view', () => {
  const arc = (id: string) => screen.queryByTestId(`shape-arc-${id}`);
  const center = () => screen.getByTestId('shape-center');
  const toSunburst = () => fireEvent.click(screen.getByTestId('shape-view-sunburst'));

  it('is off by default, and remembered once chosen', () => {
    mount();
    expect(screen.getByTestId('shape-view-icicle').getAttribute('aria-checked')).toBe('true');
    expect(cell(ids.r1.id)).not.toBeNull();
    expect(arc(ids.r1.id)).toBeNull();

    toSunburst();
    expect(screen.getByTestId('shape-view-sunburst').getAttribute('aria-checked')).toBe('true');
    expect(cell(ids.r1.id)).toBeNull();
    expect(arc(ids.r1.id)).not.toBeNull();

    cleanup();
    mount(); // a fresh mount (another visit) opens on the sunburst
    expect(arc(ids.r1.id)).not.toBeNull();
    fireEvent.click(screen.getByTestId('shape-view-icicle'));
    expect(cell(ids.r1.id)).not.toBeNull();
  });

  it('puts the vision in the centre, and leaves out what is worth nothing', () => {
    mount();
    toSunburst();
    expect(center().textContent).toContain('Vision');
    expect(center().textContent).toContain('33%'); // 3 of 9 tasks done, as the detail line says
    expect((center() as HTMLButtonElement).disabled).toBe(true); // nowhere to go up to
    expect(arc(ids.r1.id)!.dataset.ring).toBe('1');
    expect(arc(ids.p1.id)!.dataset.ring).toBe('2');
    expect(arc(ids.r3.id)).toBeNull(); // nothing open
    expect(arc(ids.t1.id)).toBeNull(); // done: no open-task share
    expect(arc(ids.t8.id)).toBeNull(); // obsolete, never drawn
    // "All tasks" gives the done task its slice back
    fireEvent.click(screen.getByTestId('shape-metric-all'));
    expect(arc(ids.t1.id)).not.toBeNull();
  });

  it('says "size" where the icicle says "width"', () => {
    mount();
    toSunburst();
    fireEvent.click(screen.getByTestId('shape-metric-time'));
    expect(note()).toBe('1 open task has no estimate, so it is not shown at this size.');
  });

  it('lists the children of the centre beside the chart', () => {
    mount();
    toSunburst();
    expect(screen.getByTestId(`shape-row-${ids.r1.id}`).textContent).toContain('Finish the novel');
    expect(screen.getByTestId(`shape-row-${ids.r1.id}`).textContent).toContain('5 open');
    expect(screen.getByTestId(`shape-row-${ids.r3.id}`).className).toContain('px-sun-row--zero');
  });

  it('zooms by slice or by row, and goes back up by the centre, the path and Esc', () => {
    mount();
    toSunburst();
    fireEvent.click(arc(ids.r1.id)!);
    expect(center().textContent).toContain('Roadmap');
    expect(arc(ids.r1.id)).toBeNull(); // it is the centre now
    expect(arc(ids.p1.id)!.dataset.ring).toBe('1');
    expect(path()).toEqual(['Become an author', 'Finish the novel']);
    expect(center().textContent).toContain('↑ Become an author'); // where the centre goes back to

    fireEvent.click(screen.getByTestId(`shape-row-${ids.p2.id}`));
    expect(center().textContent).toContain('Project');
    expect(arc(ids.m1.id)!.dataset.ring).toBe('1');

    fireEvent.keyDown(arc(ids.m1.id)!, { key: 'Escape' });
    expect(center().textContent).toContain('Roadmap');

    fireEvent.click(center());
    expect(center().textContent).toContain('Vision');

    fireEvent.click(arc(ids.r2.id)!);
    fireEvent.click(crumb(ids.v.id));
    expect(center().textContent).toContain('Vision');
  });

  it('pins a task slice, and opens it from the keyboard too', () => {
    const { onNavigate } = mount();
    toSunburst();
    fireEvent.keyDown(arc(ids.t2.id)!, { key: 'Enter' });
    expect(arc(ids.t2.id)!.parentElement!.getAttribute('class')).toContain('px-sun-node--pinned');
    expect(detail()).toContain('Write ch. 11');
    fireEvent.click(screen.getByTestId('shape-open-roadmap'));
    expect(onNavigate).toHaveBeenCalledWith(`/roadmap#${ids.r1.id}`);
  });

  it('lights the row of the branch a hovered slice sits in', () => {
    mount();
    toSunburst();
    fireEvent.mouseEnter(arc(ids.t9.id)!);
    expect(screen.getByTestId(`shape-row-${ids.r2.id}`).className).toContain('px-sun-row--hot');
    expect(detail()).toContain('Write issue');
    fireEvent.mouseLeave(arc(ids.t9.id)!);
    expect(screen.getByTestId(`shape-row-${ids.r2.id}`).className).not.toContain('px-sun-row--hot');
  });
});
