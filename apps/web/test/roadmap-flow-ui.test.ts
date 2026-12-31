// @vitest-environment jsdom
/**
 * Plan › Roadmap › Flow as a user meets it: outcomes as rows, a details panel
 * that edits what is selected, links switched between finish → start and start
 * together, gaps, and the switch to free flow. Every write goes through the
 * `actions` prop, so the test sees exactly which commands an edit sends — and it
 * renders without a sync runtime. jsdom has no layout or pointer capture, so
 * cards are picked by keyboard-style clicks (detail 0).
 */
import { createElement } from 'react';

import { buildTreeIndex, readRoadmapDecisions, readRoadmapMilestones, withProjectArchived, withRoadmapDecisions, type DecisionBranch, type Edge, type Node } from '@prisms/core';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RoadmapFlow, type FlowActions } from '../src/components/RoadmapFlow';
import { FLOW_LAYOUT_KEY, FLOW_ZOOM_KEY } from '../src/roadmap-flow';
import { buildRoadmapModel } from '../src/roadmap-model';

import { installMemoryStorage } from './util/memory-storage';
import { reduceMotion } from './util/reduced-motion';
import { roadmapFixture } from './util/roadmap-fixture';

const OUTCOMES = [
  { id: 'o-draft', name: 'Draft', statement: 'A full draft exists', measure: '' },
  { id: 'o-cover', name: 'Cover', statement: 'A cover people pick up', measure: '' },
];

type Fixture = ReturnType<typeof roadmapFixture>;

let defaultBase: { fx: Fixture; tree: ReturnType<typeof buildTreeIndex>; model: ReturnType<typeof buildRoadmapModel> } | null = null;
function getDefaultBase() {
  if (!defaultBase) {
    const fx = roadmapFixture();
    const { ids } = fx;
    const rows: Node[] = fx.rows.map((r) => {
      if (r.id === ids.r.id) return { ...r, attributes: { keep: 'me', outcomes: OUTCOMES } };
      if (r.id === ids.p1.id || r.id === ids.p2.id) return { ...r, attributes: { outcome_id: 'o-draft', note: 'x' } };
      return r;
    });
    const tree = buildTreeIndex(rows);
    const model = buildRoadmapModel(tree, fx.edges, ids.r.id)!;
    defaultBase = { fx, tree, model };
  }
  return defaultBase;
}

/** `grow` adds rows to the fixture before it is rendered, and returns any edges to add with them. */
function setup(extra: Partial<Parameters<typeof RoadmapFlow>[0]> = {}, grow?: (fx: Fixture) => Edge[], roadmapAttrs?: (fx: Fixture) => Record<string, unknown>) {
  let fx: Fixture;
  let tree: ReturnType<typeof buildTreeIndex>;
  let model: ReturnType<typeof buildRoadmapModel>;
  if (!grow && !roadmapAttrs) {
    ({ fx, tree, model } = getDefaultBase());
  } else {
    fx = roadmapFixture();
    const { ids } = fx;
    const edges = [...fx.edges, ...(grow ? grow(fx) : [])];
    const attrs = roadmapAttrs ? roadmapAttrs(fx) : {};
    const rows: Node[] = fx.rows.map((r) => {
      if (r.id === ids.r.id) return { ...r, attributes: { keep: 'me', outcomes: OUTCOMES, ...attrs } };
      if (r.id === ids.p1.id || r.id === ids.p2.id) return { ...r, attributes: { outcome_id: 'o-draft', note: 'x' } };
      return r;
    });
    tree = buildTreeIndex(rows);
    model = buildRoadmapModel(tree, edges, ids.r.id)!;
  }
  const { ids } = fx;
  const actions: FlowActions = {
    createProject: vi.fn(async () => 'new-project'),
    rename: vi.fn(async () => undefined),
    setAttributes: vi.fn(async () => undefined),
    createLink: vi.fn(async () => undefined),
    deleteLink: vi.fn(async () => undefined),
    setPosition: vi.fn(async () => undefined),
    deleteProject: vi.fn(async () => undefined),
    decide: vi.fn(async () => undefined),
    reopenDecision: vi.fn(async () => undefined),
    newId: () => 'o-new',
    confirm: vi.fn(() => true),
  };
  const onNavigate = vi.fn();
  render(
    createElement(RoadmapFlow, {
      model,
      roadmap: tree.byId.get(ids.r.id)!,
      vision: tree.byId.get(ids.v.id)!,
      layouts: new Map(),
      actions,
      onNavigate,
      ...extra,
    }),
  );
  return { fx, ids, actions, onNavigate, model };
}
const body = (id: string) => screen.getByTestId(`rf-card-${id}`).querySelector('button')!;
const panel = () => screen.getByTestId('rf-inspector');
const flush = () => act(async () => {});
/** Nothing folded away: Research, the fixture's finished first phase, is a card like the others. */
const unfolded = () => localStorage.setItem(`prisms.roadmap.unfolded.${roadmapFixture().ids.r.id}`, '1');
/** Where things end up, without waiting for them to get there. */
const withoutMotion = () => {
  let restore = () => {};
  beforeEach(() => {
    restore = reduceMotion();
  });
  afterEach(() => restore());
};
beforeEach(() => installMemoryStorage());
afterEach(cleanup);

describe('the screen layout', () => {
  it('runs the board edge to edge, with the roadmap’s islands floating over it', () => {
    setup({ visionColor: { name: 'blue', hex: '#2563eb' }, name: 'Finish the novel', horizon: '12 months' });
    const root = screen.getByTestId('rf');
    expect(root.className).toContain('px-cv');
    // the board fills the stage; the islands and the details sheet are beside it, over it
    expect(root.querySelector('.px-cv-stage [data-testid="rf-board"]')).toBeTruthy();
    expect(root.querySelector('.px-cv-stage [data-testid="rf-inspector"]')).toBeNull();
    // top left: which roadmap, under which vision, and how far along
    expect(screen.getByTestId('rm-vision-name').textContent).toBe('Write a novel');
    expect(screen.getByTestId('rm-switch').textContent).toContain('Write a novel · 12 months');
    expect(screen.getByTestId('rm-name').textContent).toBe('Finish the novel');
    expect(screen.getByTestId('rm-vision-swatch').dataset.color).toBe('blue');
    expect(screen.getByTestId('rm-pct').textContent).toMatch(/^\d+%$/);
    // top right: whether it reaches its vision, and where it stands
    expect(screen.getByTestId('rf-outcomes').textContent).toBe('0 of 2 outcomes true');
    expect(screen.getByTestId('rf-ochip-o-draft').getAttribute('title')).toBe('A full draft exists');
    expect(screen.getByTestId('rf-ochip-o-cover').querySelector('.px-cv-oring--warn')).toBeTruthy(); // nothing delivers it
    expect(screen.getByTestId('rm-stats').textContent).toBe('4phases7projects1done2in progress');
  });

  it('switches roadmaps from the top-left island, and shuts the switcher on Escape', () => {
    const switcher = vi.fn((close: () => void) => createElement('button', { 'data-testid': 'the-switcher', onClick: close }, 'Other roadmap'));
    setup({ switcher });
    const trigger = screen.getByTestId('rm-switch');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByTestId('the-switcher')); // picking one closes it
    expect(screen.queryByTestId('the-switcher')).toBeNull();
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('the-switcher')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps the roadmap’s commands in its ⋯ menu, which can open its details', () => {
    const menu = vi.fn(({ close, details }: { close: () => void; details: () => void }) =>
      createElement('button', { 'data-testid': 'menu-details', onClick: () => { close(); details(); } }, 'Roadmap details'),
    );
    setup({ menu });
    expect(panel().dataset.kind).toBe('none');
    fireEvent.click(screen.getByTestId('rm-menu'));
    fireEvent.click(screen.getByTestId('menu-details'));
    expect(screen.queryByTestId('menu-details')).toBeNull();
    expect(panel().dataset.kind).toBe('roadmap');
  });

  it('keeps the display switches in one menu that stays open while they are flipped', () => {
    setup();
    expect(screen.queryByTestId('rf-chain')).toBeNull();
    fireEvent.click(screen.getByTestId('rf-display'));
    fireEvent.click(screen.getByTestId('rf-chain'));
    expect(screen.getByTestId('rf-chain').getAttribute('aria-pressed')).toBe('true');
    // the minimap waits out of sight (it shows while you move around) until it is switched on
    expect(screen.getByTestId('rf-mmisl').dataset.shown).toBe('false');
    fireEvent.click(screen.getByTestId('rf-minimap'));
    expect(screen.getByTestId('rf-minimap').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('rf-mmisl').dataset.shown).toBe('true'); // above the zoom island
    expect(screen.queryByTestId('rf-tidy')).toBeNull(); // Free flow's alone
  });

  it('shows the minimap while you move the map, and rounds its view rectangle into the corners it reaches', async () => {
    setup();
    const isl = screen.getByTestId('rf-mmisl');
    const vp = document.querySelector<HTMLElement>('.px-rf-scroll')!;
    fireEvent.scroll(vp); // a scroll the canvas made on its own
    expect(isl.dataset.shown).toBe('false');
    // a view bigger than the whole roadmap: the rectangle fills the minimap, corners and all
    Object.defineProperty(vp, 'clientWidth', { configurable: true, value: 100000 });
    Object.defineProperty(vp, 'clientHeight', { configurable: true, value: 100000 });
    fireEvent.wheel(vp);
    fireEvent.scroll(vp);
    await act(() => new Promise((r) => setTimeout(r, 40)));
    expect(isl.dataset.shown).toBe('true');
    const rect = isl.querySelector<HTMLElement>('.px-cv-mm-vp')!;
    expect(rect.style.borderRadius).toBe('9px 9px 9px 9px');
  });

  it('makes a project from the toolbar only once it is given a title', async () => {
    const { actions } = setup();
    fireEvent.click(screen.getByTestId('rf-add-project'));
    await flush();
    // a sheet asks for its title; nothing exists yet
    expect(panel().dataset.kind).toBe('newproject');
    expect(actions.createProject).not.toHaveBeenCalled();
    expect((screen.getByTestId('rf-np-create') as HTMLButtonElement).disabled).toBe(true);
    // blank (or only spaces) and closed: nothing was made
    fireEvent.change(screen.getByTestId('rf-np-title'), { target: { value: '   ' } });
    fireEvent.keyDown(screen.getByTestId('rf-np-title'), { key: 'Enter' });
    fireEvent.click(screen.getByLabelText('Close details'));
    await flush();
    expect(panel().dataset.kind).toBe('none');
    expect(actions.createProject).not.toHaveBeenCalled();
    // titled: made, into the outcome it was added to, and its details open
    fireEvent.click(screen.getByTestId('rf-add-project'));
    fireEvent.change(screen.getByTestId('rf-np-title'), { target: { value: ' Act three ' } });
    fireEvent.keyDown(screen.getByTestId('rf-np-title'), { key: 'Enter' });
    await flush();
    expect(actions.createProject).toHaveBeenCalledTimes(1);
    expect(actions.createProject).toHaveBeenCalledWith({ title: 'Act three', attributes: { outcome_id: 'o-draft' } });
  });

  it('offers the other views, which pick into the same details column', () => {
    const renderView = vi.fn((view: string, ctx: { selectedId: string | null; onPick: (id: string) => void }) =>
      createElement('button', { 'data-testid': 'other-view', 'data-view': view, 'data-selected': ctx.selectedId ?? '', onClick: () => ctx.onPick(ids.p4.id) }),
    );
    const { ids } = setup({ renderView });
    const tabs = within(screen.getByRole('radiogroup', { name: 'Roadmap view' })).getAllByRole('radio');
    // Outline and List moved to Plan › Projects
    expect(tabs.map((t) => t.textContent)).toEqual(['Flow', 'Order', 'Mind map']);
    expect(screen.getByTestId('rm-views').dataset.view).toBe('flow');
    fireEvent.click(screen.getByTestId('rm-view-order'));
    expect(screen.getByTestId('rm-views').dataset.view).toBe('order');
    expect(screen.queryByTestId('rf-board')).toBeNull();
    expect(screen.queryByTestId('rf-layout-free')).toBeNull(); // the layout bar belongs to Flow
    fireEvent.click(screen.getByTestId('other-view'));
    expect((screen.getByTestId('rf-p-title') as HTMLInputElement).value).toBe('Beta readers');
    expect(screen.getByTestId('other-view').dataset.selected).toBe(ids.p4.id);
    // the choice is remembered, and Flow comes back with the selection intact
    expect(localStorage.getItem('prisms.roadmap.view')).toBe('order');
    fireEvent.click(screen.getByTestId('rm-view-flow'));
    expect(screen.getByTestId(`rf-card-${ids.p4.id}`).className).toContain('px-rf-card--sel');
  });

  it('shows Flow alone when the screen passes no other views', () => {
    setup();
    expect(screen.queryByRole('radiogroup', { name: 'Roadmap view' })).toBeNull();
    expect(screen.getByTestId('rf-board')).toBeTruthy();
  });
});

describe('Structured (the default)', () => {
  it('lays the outcomes out as rows and the projects in the columns of their steps', () => {
    const { ids } = setup();
    expect(screen.getByTestId('rf').dataset.layout).toBe('structured');
    expect(screen.getByTestId(`rf-card-${ids.p1.id}`).dataset.lane).toBe('o-draft');
    expect(screen.getByTestId(`rf-card-${ids.p2.id}`).dataset.lane).toBe('o-draft');
    expect(screen.getByTestId(`rf-card-${ids.p4.id}`).dataset.lane).toBe('none');
    expect(screen.getByTestId(`rf-card-${ids.p4.id}`).dataset.step).toBe('3');
    expect(screen.getByTestId(`rf-card-${ids.p6.id}`).dataset.step).toBe('any');
    expect(screen.getByTestId('rf-lane-none').textContent).toContain('Not delivering an outcome');
    expect(screen.getByTestId('rf-cap-o-cover').textContent).toContain('Nothing delivers this');
  });

  it('collapses warnings by default into a floating dropdown with Escape, outside-click, and action dismissal', () => {
    setup();
    const trigger = screen.getByTestId('rf-gaps');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.textContent).toContain('warnings');
    expect(screen.queryByTestId('rf-gaps-menu')).toBeNull();

    // Expand floating dropdown
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByTestId('rf-gaps-menu');
    expect(menu.textContent).toContain('“A cover people pick up” has nothing delivering it');
    expect(menu.textContent).toContain('“Beta readers” doesn’t deliver an outcome');

    // Escape closes it without clearing selection
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('rf-gaps-menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    // Outside click closes it
    fireEvent.click(trigger);
    expect(screen.getByTestId('rf-gaps-menu')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('rf-gaps-menu')).toBeNull();

    // Clicking a project gap picks the project and closes the menu
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByTestId('rf-gaps-menu')).getByText('“Beta readers” doesn’t deliver an outcome'));
    expect(screen.queryByTestId('rf-gaps-menu')).toBeNull();
    expect(panel().dataset.kind).toBe('project');
    expect((screen.getByTestId('rf-p-title') as HTMLInputElement).value).toBe('Beta readers');
  });

  it('says how to start when the roadmap has no projects', () => {
    const fx = roadmapFixture();
    const model = buildRoadmapModel(fx.tree, fx.edges, fx.ids.r.id)!;
    render(
      createElement(RoadmapFlow, {
        model: { ...model, projects: [], byId: new Map(), steps: [], free: [], links: [] },
        roadmap: fx.ids.r,
        vision: fx.ids.v,
        layouts: new Map(),
        actions: {} as FlowActions,
        onNavigate: vi.fn(),
      }),
    );
    expect(screen.getByTestId('rm-no-projects').textContent).toContain('no projects yet');
    expect(screen.getByTestId('rf-lane-none').textContent).toContain('Projects'); // no outcomes: a plain row, no warning
    expect(screen.queryByTestId('rf-gaps')).toBeNull();
  });

  it('opens with the sheet shut, and opens the roadmap’s details on asking', () => {
    setup({ horizon: '12 months' });
    expect(panel().dataset.kind).toBe('none');
    expect(panel().getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(screen.getByTestId('rf-details'));
    expect(panel().dataset.kind).toBe('roadmap');
    expect(panel().getAttribute('aria-hidden')).toBeNull();
    expect(screen.getByTestId('rf-details').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('rf-vision-title').textContent).toBe('Write a novel');
    expect(panel().textContent).toContain('Done when every outcome is true0/2');
    expect(screen.getByTestId('rf-panel-outcome-o-draft').textContent).toContain('1/2'); // Research is done, Draft act two is not
    expect(screen.getByTestId('rf-panel-outcome-o-cover').textContent).toContain('gap');
    // the truth button toggles the same sheet
    fireEvent.click(screen.getByTestId('rf-outcomes'));
    expect(panel().dataset.kind).toBe('none');
    fireEvent.click(screen.getByTestId('rf-outcomes'));
    expect(panel().dataset.kind).toBe('roadmap');
    // and the layout choice in it switches the board
    fireEvent.click(within(panel()).getByRole('button', { name: /Free flow/ }));
    expect(screen.getByTestId('rf').dataset.layout).toBe('free');
  });

  it('slides the sheet in for a pick, and away again on Escape or empty board', () => {
    const { ids } = setup();
    fireEvent.click(body(ids.p4.id));
    expect(panel().dataset.kind).toBe('project');
    expect(screen.getByTestId('rf').className).toContain('px-cv--sheet');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(panel().dataset.kind).toBe('none');
    expect(screen.getByTestId('rf').className).not.toContain('px-cv--sheet');
    // …while shutting it keeps showing what it showed, rather than going blank first
    expect((screen.getByTestId('rf-p-title') as HTMLInputElement).value).toBe('Beta readers');
    fireEvent.click(body(ids.p4.id));
    const scroll = document.querySelector('.px-rf-scroll')!;
    fireEvent.pointerDown(scroll, { clientX: 10, clientY: 10 });
    fireEvent.click(scroll, { clientX: 10, clientY: 10 });
    expect(panel().dataset.kind).toBe('none');
  });

  it('opens a project’s details card from its sheet, in place rather than on Projects', () => {
    const onOpenProject = vi.fn();
    const { ids, onNavigate } = setup({ onOpenProject });
    fireEvent.click(body(ids.p4.id));
    expect(panel().dataset.kind).toBe('project');
    expect(screen.getByTestId('rf-p-open').textContent).toBe('Open details');
    fireEvent.click(screen.getByTestId('rf-p-open'));
    expect(onOpenProject).toHaveBeenCalledWith(ids.p4.id);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('links two projects with the link tool: the first picked comes first', async () => {
    const { ids, actions } = setup();
    fireEvent.click(screen.getByTestId('rf-link-tool'));
    expect(screen.getByTestId('rf-link-tool').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('rf-link-banner').textContent).toContain('Pick the project that has to happen first');
    fireEvent.click(body(ids.p6.id));
    expect(screen.getByTestId(`rf-card-${ids.p6.id}`).className).toContain('px-rf-card--from');
    expect(screen.getByTestId('rf-link-banner').textContent).toContain('Now pick what comes after “Writing habit”');
    expect(panel().dataset.kind).toBe('none'); // picking for a link is not selecting
    fireEvent.click(body(ids.p7.id));
    await flush();
    expect(actions.createLink).toHaveBeenCalledWith(ids.p6.id, ids.p7.id, 'FS');
    // Escape puts the tool down
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByTestId('rf-link-banner')).toBeNull();
  });

  it('answers the canvas’s keys', async () => {
    const { actions } = setup();
    fireEvent.keyDown(document.body, { key: 'l' });
    expect(screen.getByTestId('rf-link-banner')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'l' });
    expect(screen.queryByTestId('rf-link-banner')).toBeNull();
    fireEvent.keyDown(document.body, { key: '=' });
    expect(screen.getByTestId('rm-zoom-level').textContent).not.toBe('100%');
    fireEvent.keyDown(document.body, { key: '0' });
    expect(screen.getByTestId('rm-zoom-level').textContent).toBe('100%');
    fireEvent.keyDown(document.body, { key: 'p' });
    await flush();
    expect(panel().dataset.kind).toBe('newproject');
    expect(actions.createProject).not.toHaveBeenCalled(); // made once it has a title
    // not while typing, and not with a modifier
    fireEvent.click(screen.getByLabelText('Close details'));
    fireEvent.keyDown(document.body, { key: 'p', ctrlKey: true });
    await flush();
    expect(panel().dataset.kind).toBe('none');
  });

  it('shares the same zoom level between Structured and Free flow, and remembers it', () => {
    setup({ renderView: () => createElement('div', { 'data-testid': 'other-view' }) });
    // Zoom in Structured, then switch to Free flow: same zoom
    fireEvent.keyDown(document.body, { key: '=' });
    const zoomedIn = screen.getByTestId('rm-zoom-level').textContent;
    expect(zoomedIn).not.toBe('100%');
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    expect(screen.getByTestId('rm-zoom-level').textContent).toBe(zoomedIn);

    // Zoom out twice in Free flow, then switch back to Structured: same zoom
    fireEvent.keyDown(document.body, { key: '-' });
    fireEvent.keyDown(document.body, { key: '-' });
    const zoomedOut = screen.getByTestId('rm-zoom-level').textContent;
    expect(zoomedOut).toBe('90%');
    fireEvent.click(screen.getByTestId('rf-layout-structured'));
    expect(screen.getByTestId('rm-zoom-level').textContent).toBe(zoomedOut);
    expect(localStorage.getItem(FLOW_ZOOM_KEY)).toBe('0.9');

    // Switching to another view (Order) keeps its own zoom, while Flow remembers 90%
    fireEvent.click(screen.getByRole('radio', { name: 'Order' }));
    expect(screen.getByTestId('rm-zoom-level').textContent).toBe('100%');
    fireEvent.click(screen.getByRole('radio', { name: 'Flow' }));
    expect(screen.getByTestId('rm-zoom-level').textContent).toBe('90%');

    // Remount restores the shared Flow zoom setting
    cleanup();
    setup();
    expect(screen.getByTestId('rm-zoom-level').textContent).toBe('90%');
  });
});

describe('opening a card in place', () => {
  withoutMotion();
  const chevron = (id: string) => screen.getByTestId(`rf-open-${id}`);
  const row = (id: string) => screen.queryByTestId(`rf-row-${id}`);
  const KEY = (id: string) => `prisms.roadmap.open.${id}`;

  it('shows what is inside, in the same card, and pushes the next one down', () => {
    // (Writing habit leads somewhere, so it doesn't share a tray with Cover ideas)
    const { ids } = setup({}, (fx) => [fx.edge(fx.ids.p6, fx.ids.p3)]);
    const card = screen.getByTestId(`rf-card-${ids.p6.id}`);
    const below = screen.getByTestId(`rf-card-${ids.p7.id}`); // same lane and column, next row
    const was = { top: parseFloat(below.style.top), left: below.style.left };
    expect(chevron(ids.p6.id).getAttribute('aria-expanded')).toBe('false');
    expect(chevron(ids.p6.id).getAttribute('aria-label')).toBe('Show 1 task in Writing habit');
    expect(card.style.height).toBe('');
    fireEvent.click(chevron(ids.p6.id));
    expect(chevron(ids.p6.id).getAttribute('aria-expanded')).toBe('true');
    expect(card.contains(row(ids.t10.id))).toBe(true);
    expect(card.style.height).toBe('110px'); // 76 + 8 + one 26px row
    expect(card.style.getPropertyValue('--px-rf-rows-h')).toBe('34px');
    expect(parseFloat(below.style.top)).toBe(was.top + 34);
    expect(below.style.left).toBe(was.left);
    expect(panel().dataset.kind).toBe('none'); // opening is not selecting
    fireEvent.click(chevron(ids.p6.id));
    expect(row(ids.t10.id)).toBeNull();
    expect(parseFloat(below.style.top)).toBe(was.top);
  });

  it('stands projects that share every link on one tray, and only pushes down what is under it', () => {
    const { ids } = setup();
    const at = (id: string) => screen.getByTestId(`rf-card-${id}`).style;
    const tray = () => screen.getByTestId(`rf-tray-${ids.p6.id}`).style;
    const was = { tray: parseFloat(tray().height), beside: at(ids.p7.id).top };
    expect(at(ids.p7.id).top).toBe(at(ids.p6.id).top); // nothing links either: side by side
    fireEvent.click(chevron(ids.p6.id));
    expect(at(ids.p7.id).top).toBe(was.beside);
    expect(parseFloat(tray().height)).toBe(was.tray + 34);
  });

  it('has nothing to open on a project with nothing in it', () => {
    const { ids } = setup();
    expect(screen.queryByTestId(`rf-open-${ids.p7.id}`)).toBeNull();
  });

  it('opens a task group into its tasks; a task is only a row', () => {
    const { ids } = setup();
    expect(chevron(ids.p3.id).getAttribute('aria-label')).toBe('Show 1 task group and 1 task in Revise act one');
    fireEvent.click(chevron(ids.p3.id));
    const group = row(ids.m1.id)!;
    expect(group.tagName).toBe('BUTTON');
    expect(group.textContent).toBe('Opening1/2');
    expect(row(ids.t7.id)!.tagName).toBe('DIV');
    expect(row(ids.t6.id)).toBeNull();
    fireEvent.click(group);
    expect(group.getAttribute('aria-expanded')).toBe('true');
    expect(row(ids.t6.id)).toBeTruthy();
    expect(row(ids.t5.id)!.querySelector('.px-rf-dot--done')).toBeTruthy();
    // the link out of the task now leaves from it
    expect(screen.getByTestId(`rf-link-${ids.t6.id}>${ids.p4.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`rf-link-${ids.p3.id}>${ids.p4.id}`)).toBeNull();
  });

  it('lists four and "+N more", which shows them all', () => {
    const { ids } = setup({}, (fx) => {
      for (let i = 0; i < 6; i++) fx.node('task', `Extra ${i}`, fx.ids.p6);
      return [];
    });
    fireEvent.click(chevron(ids.p6.id));
    const inside = () => screen.getByTestId(`rf-card-${ids.p6.id}`).querySelectorAll('[data-testid^="rf-row-"]').length;
    expect(inside()).toBe(4);
    const more = screen.getByTestId(`rf-more-${ids.p6.id}`);
    expect(more.textContent).toBe('+3 more');
    fireEvent.click(more); // by keyboard (detail 0): the button goes away, so focus goes to its card
    expect(inside()).toBe(7);
    expect(document.activeElement).toBe(body(ids.p6.id));
  });

  it('opens and closes from the keyboard', () => {
    const { ids } = setup({}, (fx) => {
      for (let i = 0; i < 6; i++) fx.node('task', `Extra ${i}`, fx.ids.m1);
      return [];
    });
    fireEvent.keyDown(body(ids.p3.id), { key: 'ArrowRight' });
    const group = row(ids.m1.id)!;
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(group.getAttribute('aria-expanded')).toBe('true');
    // ← inside the task group closes it, and takes focus back to its row
    const more = screen.getByTestId(`rf-more-${ids.m1.id}`);
    more.focus();
    fireEvent.keyDown(more, { key: 'ArrowLeft' });
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(group);
    fireEvent.keyDown(body(ids.p3.id), { key: 'ArrowLeft', ctrlKey: true }); // a shortcut, not ours
    expect(row(ids.m1.id)).toBeTruthy();
    fireEvent.keyDown(body(ids.p3.id), { key: 'ArrowLeft' });
    expect(row(ids.m1.id)).toBeNull();
    // nothing to open: the key does nothing
    fireEvent.keyDown(body(ids.p7.id), { key: 'ArrowRight' });
    expect(localStorage.getItem(KEY(ids.r.id))).toBeNull();
  });

  it('remembers what is open on this device, and drops what is gone', () => {
    const first = setup();
    const key = KEY(first.ids.r.id);
    fireEvent.click(chevron(first.ids.p3.id));
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([first.ids.p3.id]);
    cleanup();
    localStorage.setItem(key, JSON.stringify([first.ids.p3.id, 'deleted-long-ago']));
    const { ids, actions } = setup();
    expect(row(ids.m1.id)).toBeTruthy();
    fireEvent.click(chevron(ids.p2.id));
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([ids.p3.id, ids.p2.id]);
    // it is how this screen looks, not data: nothing was written
    expect(actions.setAttributes).not.toHaveBeenCalled();
    expect(actions.setPosition).not.toHaveBeenCalled();
  });

  it('starts closed when what was stored cannot be read', () => {
    const id = roadmapFixture().ids.r.id;
    localStorage.setItem(KEY(id), '{not json');
    const { ids } = setup();
    expect(document.querySelector('.px-rf-rows')).toBeNull();
    fireEvent.click(chevron(ids.p3.id));
    expect(row(ids.m1.id)).toBeTruthy();
  });

  it('still opens when storage throws', () => {
    const blocked = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { ids } = setup();
    fireEvent.click(chevron(ids.p3.id));
    expect(blocked).toHaveBeenCalled();
    expect(row(ids.m1.id)).toBeTruthy();
  });

  it('opens everything at once, and shuts it again', () => {
    const { ids } = setup();
    fireEvent.click(screen.getByTestId('rf-display'));
    const all = screen.getByTestId('rf-open-all');
    expect(all.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(all);
    expect(all.getAttribute('aria-pressed')).toBe('true');
    for (const n of [ids.t1, ids.t3, ids.m1, ids.t6, ids.t8, ids.t9, ids.t10]) expect(row(n.id)).toBeTruthy();
    // shut one and it is no longer everything: the next press opens it again
    fireEvent.click(chevron(ids.p1.id));
    expect(all.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(all);
    expect(row(ids.t1.id)).toBeTruthy();
    fireEvent.click(all);
    expect(document.querySelector('.px-rf-rows')).toBeNull();
    expect(localStorage.getItem(KEY(ids.r.id))).toBeNull();
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    expect(screen.getByTestId('rf-open-all').getAttribute('aria-disabled')).toBe('true'); // Structured's alone
  });

  it('opening everything keeps long lists short', () => {
    const { ids } = setup({}, (fx) => {
      for (let i = 0; i < 6; i++) fx.node('task', `Extra ${i}`, fx.ids.p6);
      return [];
    });
    fireEvent.click(screen.getByTestId('rf-display'));
    fireEvent.click(screen.getByTestId('rf-open-all'));
    expect(screen.getByTestId(`rf-more-${ids.p6.id}`)).toBeTruthy();
  });

  it('drags by its header alone, leaving the open card where it is', () => {
    const { ids } = setup();
    fireEvent.click(chevron(ids.p3.id));
    fireEvent.pointerDown(body(ids.p3.id), { button: 0, clientX: 200, clientY: 300 });
    fireEvent.pointerMove(screen.getByTestId('rf-board'), { clientX: 240, clientY: 340 });
    const ghost = document.querySelector<HTMLElement>('.px-rf-card--ghost')!;
    expect(ghost.textContent).toContain('Revise act one');
    expect(ghost.querySelector('.px-rf-rows')).toBeNull();
    expect(ghost.style.height).toBe('');
    const card = screen.getByTestId(`rf-card-${ids.p3.id}`);
    expect(card.className).toContain('px-rf-card--lifted');
    expect(card.style.height).not.toBe('');
  });

  it('leaves free flow alone', () => {
    const { ids } = setup();
    fireEvent.click(chevron(ids.p3.id));
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    expect(document.querySelector('.px-rf-rows')).toBeNull();
    expect(screen.queryByTestId(`rf-open-${ids.p3.id}`)).toBeNull();
    expect(screen.getByTestId(`rf-link-${ids.p3.id}>${ids.p4.id}`)).toBeTruthy(); // project to project
  });
});

describe('what is finished folds away', () => {
  withoutMotion();
  const KEY = (id: string) => `prisms.roadmap.unfolded.${id}`;
  const card = (id: string) => screen.getByTestId(`rf-card-${id}`);
  const headers = () => [...document.querySelectorAll('.px-rf-step-h')].map((h) => h.textContent);

  it('shows a finished phase as ticks until it is unfolded, and remembers which on this device', () => {
    const { ids, actions } = setup();
    const button = screen.getByTestId('rf-fold');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.textContent).toBe('Phase 11 done'); // "Phase 1", "1 done"
    expect(button.getAttribute('aria-label')).toBe('Unfold phase 1, 1 project done');
    expect(card(ids.p1.id).dataset['tick']).toBe('true');
    expect(card(ids.p1.id).title).toBe('Research');
    expect(card(ids.p2.id).dataset['tick']).toBeUndefined();
    expect(headers().some((h) => h!.startsWith('Phase 1'))).toBe(false);
    expect(headers().some((h) => h!.startsWith('Phase 2'))).toBe(true);
    fireEvent.click(button);
    expect(screen.getByTestId('rf-fold').getAttribute('aria-expanded')).toBe('true');
    expect(card(ids.p1.id).dataset['tick']).toBeUndefined();
    expect(card(ids.p1.id).textContent).toContain('Research');
    expect(headers().some((h) => h!.startsWith('Phase 1'))).toBe(true);
    expect(localStorage.getItem(KEY(ids.r.id))).toBe('1');
    cleanup();
    setup();
    expect(card(ids.p1.id).dataset['tick']).toBeUndefined();
    // and back, from the display menu as well
    fireEvent.click(screen.getByTestId('rf-display'));
    const item = screen.getByTestId('rf-fold-done');
    expect(item.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(item);
    expect(card(ids.p1.id).dataset['tick']).toBe('true');
    expect(localStorage.getItem(KEY(ids.r.id))).toBeNull();
    // it is how this screen looks, not data: nothing was written
    expect(actions.setAttributes).not.toHaveBeenCalled();
  });

  it('keeps a tick a project like any other: it opens its details, and lights its chain', () => {
    const { ids } = setup();
    fireEvent.pointerOver(body(ids.p1.id));
    expect(screen.getByTestId('rf-trace').textContent).toContain('Research');
    expect(card(ids.p6.id).className).toContain('px-rf-card--dim');
    fireEvent.click(body(ids.p1.id));
    expect((screen.getByTestId('rf-p-title') as HTMLInputElement).value).toBe('Research');
    expect(body(ids.p1.id).getAttribute('aria-label')).toContain('Research, phase 1, Done');
  });

  it('gives an outcome that is true a thin row, its name beside a small pentagon', () => {
    setup({}, (fx) => {
      fx.rows.find((r) => r.id === fx.ids.p2.id)!.attributes = {};
      return [];
    }, () => ({ outcomes: [OUTCOMES[0]!] }));
    // setup gives Draft both Research (done) and Draft act two (not): not true yet
    expect(screen.getByTestId('rf-cap-o-draft').className).not.toContain('px-rf-cap--thin');
    cleanup();
    const fx = roadmapFixture();
    const done = { completed_at: '2026-01-01T00:00:00Z', completion_disposition: 'completed' as const };
    const inside = new Set([fx.ids.t3.id, fx.ids.t4.id]);
    const rows = fx.rows.map((r) => {
      if (r.id === fx.ids.r.id) return { ...r, attributes: { outcomes: OUTCOMES } };
      if (r.id === fx.ids.p1.id || r.id === fx.ids.p2.id) return { ...r, attributes: { outcome_id: 'o-draft' } };
      return inside.has(r.id) ? { ...r, ...done } : r;
    });
    const tree = buildTreeIndex(rows);
    render(createElement(RoadmapFlow, { model: buildRoadmapModel(tree, fx.edges, fx.ids.r.id)!, roadmap: tree.byId.get(fx.ids.r.id)!, vision: tree.byId.get(fx.ids.v.id)!, layouts: new Map(), actions: {} as FlowActions, onNavigate: vi.fn() }));
    const cap = screen.getByTestId('rf-cap-o-draft');
    expect(cap.className).toContain('px-rf-cap--thin');
    expect(cap.textContent).toBe('A full draft exists');
    expect(parseFloat(screen.getByTestId('rf-lane-o-draft').style.height)).toBeLessThan(40);
    fireEvent.click(cap);
    expect(panel().dataset.kind).toBe('outcome');
    fireEvent.click(screen.getByTestId('rf-fold'));
    expect(screen.getByTestId('rf-cap-o-draft').className).not.toContain('px-rf-cap--thin');
    expect(screen.getByTestId('rf-cap-o-draft').textContent).toContain('2 of 2 done');
  });

  it('has no button when nothing is finished yet', () => {
    setup({}, (fx) => {
      Object.assign(fx.rows.find((r) => r.id === fx.ids.t1.id)!, { completed_at: null, completion_disposition: null });
      return [];
    });
    expect(screen.queryByTestId('rf-fold')).toBeNull();
    fireEvent.click(screen.getByTestId('rf-display'));
    expect(screen.getByTestId('rf-fold-done').getAttribute('aria-disabled')).toBe('true');
  });

  it('opening every card brings what is folded back out', () => {
    const { ids } = setup();
    fireEvent.click(screen.getByTestId('rf-display'));
    fireEvent.click(screen.getByTestId('rf-open-all'));
    expect(card(ids.p1.id).dataset['tick']).toBeUndefined();
    expect(screen.getByTestId(`rf-row-${ids.t1.id}`)).toBeTruthy();
    // folded again it shows nothing inside, and is still open when it comes back
    fireEvent.click(screen.getByTestId('rf-fold'));
    expect(screen.queryByTestId(`rf-row-${ids.t1.id}`)).toBeNull();
    fireEvent.click(screen.getByTestId('rf-fold'));
    expect(screen.getByTestId(`rf-row-${ids.t1.id}`)).toBeTruthy();
  });
});

describe('links that go without saying', () => {
  withoutMotion();
  it('are drawn, dashed, only when asked for: all of them, or those of the project in question', () => {
    // Research > Draft act two > Beta readers already says Research comes before Beta readers
    const { ids } = setup({}, (fx) => [fx.edge(fx.ids.p1, fx.ids.p4)]);
    const link = () => screen.queryByTestId(`rf-link-${ids.p1.id}>${ids.p4.id}`);
    expect(link()).toBeNull();
    fireEvent.pointerOver(body(ids.p4.id));
    expect(link()!.dataset['implied']).toBe('true');
    expect(link()!.querySelector('path')!.getAttribute('stroke-dasharray')).toBe('3 4');
    fireEvent.pointerOver(body(ids.p6.id));
    expect(link()).toBeNull();
    fireEvent.pointerLeave(screen.getByTestId('rf-board'));
    fireEvent.click(body(ids.p1.id)); // picked: its links are what you are looking at
    expect(link()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(link()).toBeNull();
    fireEvent.click(screen.getByTestId('rf-display'));
    fireEvent.click(screen.getByTestId('rf-implied'));
    expect(link()).not.toBeNull();
    // free flow draws every link, as it always did
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    expect(link()!.dataset['implied']).toBeUndefined();
  });
});

describe('switching layouts glides, as the canvas does', () => {
  // motion on: jsdom has no matchMedia, which reads as "skip it"
  let before: typeof window.matchMedia;
  beforeEach(() => {
    before = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = before;
  });
  const glide = () => document.querySelector('.px-rf-glide');
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 600)));

  it('carries every card across, drawing the links from them, then hands back to the layout', async () => {
    const { ids } = setup();
    const key = `${ids.p3.id}>${ids.p4.id}`;
    expect(screen.getByTestId(`rf-link-${key}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    expect(screen.getByTestId('rf').getAttribute('data-layout')).toBe('free');
    // under way: its own layer draws the links, the layout's wait, and each card is on the move
    expect(glide()?.querySelectorAll('path').length).toBeGreaterThan(0);
    expect(screen.queryByTestId(`rf-link-${key}`)).toBeNull();
    expect(screen.getByTestId(`rf-fcard-${ids.p3.id}`).style.transform).toMatch(/^translate\(/);
    await settle();
    expect(glide()).toBeNull();
    expect(screen.getByTestId(`rf-link-${key}`)).toBeTruthy();
    const card = screen.getByTestId(`rf-fcard-${ids.p3.id}`);
    expect([card.style.transform, card.style.width, card.style.height]).toEqual(['', '', '']);
    // and back again the same way
    fireEvent.click(screen.getByTestId('rf-layout-structured'));
    expect(glide()).not.toBeNull();
    await settle();
    expect(glide()).toBeNull();
    expect(screen.getByTestId(`rf-link-${key}`)).toBeTruthy();
  });

  it('carries the cards the same way when what is finished folds, the lines waiting until they are there', async () => {
    const { ids } = setup();
    const key = `${ids.p3.id}>${ids.p4.id}`;
    fireEvent.click(screen.getByTestId('rf-fold'));
    expect(screen.getByTestId('rf-board').className).toContain('px-rf-board--folding');
    expect(glide()?.querySelectorAll('path')).toHaveLength(0);
    expect(screen.queryByTestId(`rf-link-${key}`)).toBeNull();
    expect(screen.getByTestId(`rf-card-${ids.p1.id}`).style.transform).toMatch(/^translate\(/);
    await settle();
    expect(screen.getByTestId('rf-board').className).not.toContain('px-rf-board--folding');
    expect(screen.getByTestId(`rf-link-${key}`)).toBeTruthy();
    expect(screen.getByTestId(`rf-card-${ids.p1.id}`).style.transform).toBe('');
  });

  it('leaves a card that was still closing when it folded at its own height', async () => {
    const { ids } = setup();
    const card = () => screen.getByTestId(`rf-card-${ids.p3.id}`);
    fireEvent.click(screen.getByTestId(`rf-open-${ids.p3.id}`));
    await settle();
    expect(card().style.height).toBe('136px');
    fireEvent.click(screen.getByTestId(`rf-open-${ids.p3.id}`));
    fireEvent.click(screen.getByTestId('rf-fold')); // it has only begun to shut
    await settle();
    expect(card().style.height).toBe('');
  });

  it('lands at once when the board is pressed on the way', () => {
    const { ids } = setup();
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    expect(glide()).not.toBeNull();
    fireEvent.pointerDown(document.querySelector('.px-rf-scroll')!);
    expect(glide()).toBeNull();
    expect(screen.getByTestId(`rf-fcard-${ids.p3.id}`).style.transform).toBe('');
  });
});

describe('a card on its way open and shut', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const run = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it('grows frame by frame, with its chevron, while its links switch at once', () => {
    const { ids } = setup();
    const card = () => screen.getByTestId(`rf-card-${ids.p3.id}`);
    const height = () => parseFloat(card().style.height || '76');
    const turn = () => /rotate\((.+)deg\)/.exec(card().querySelector<SVGElement>('.px-rf-chev')!.style.transform)![1];
    const chevron = screen.getByTestId(`rf-open-${ids.p3.id}`);
    expect([height(), turn()]).toEqual([76, '0']);
    fireEvent.click(chevron);
    // asked for: the bundle has split already; the card has yet to move
    expect(screen.getByTestId(`rf-link-${ids.m1.id}>${ids.p4.id}`)).toBeTruthy();
    expect(height()).toBe(76);
    run(150);
    const half = height();
    expect(half).toBeGreaterThan(76);
    expect(half).toBeLessThan(136);
    expect(Number(turn())).toBeGreaterThan(0);
    run(200);
    expect([height(), turn()]).toEqual([136, '90']); // 76 + 8 + two rows
    // closing: the links merge at once, the rows stay until it has shut
    fireEvent.click(chevron);
    expect(screen.getByTestId(`rf-link-${ids.p3.id}>${ids.p4.id}`)).toBeTruthy();
    run(100);
    expect(screen.getByTestId(`rf-row-${ids.m1.id}`)).toBeTruthy();
    expect(height()).toBeLessThan(136);
    run(300);
    expect(screen.queryByTestId(`rf-row-${ids.m1.id}`)).toBeNull();
    expect([height(), turn()]).toEqual([76, '0']);
  });

  it('keeps a scrolled board its full height until it has shut', () => {
    const { ids } = setup();
    const board = () => parseFloat(screen.getByTestId('rf-board').style.height);
    const chevron = screen.getByTestId(`rf-open-${ids.p3.id}`);
    const shut = board();
    fireEvent.click(chevron);
    run(400);
    const open = board();
    expect(open).toBeGreaterThan(shut);
    // not scrolled: it simply follows
    fireEvent.click(chevron);
    run(150);
    expect(board()).toBeLessThan(open);
    run(400);
    fireEvent.click(chevron);
    run(400);
    document.querySelector('.px-rf-scroll')!.scrollTop = 40;
    fireEvent.click(chevron);
    run(150);
    expect(board()).toBe(open);
    run(400);
    expect(board()).toBe(shut);
  });
});

describe('pointing at something', () => {
  withoutMotion();
  const at = (id: string) => screen.getByTestId(`rf-card-${id}`);
  const dim = (id: string) => at(id).className.includes('px-rf-card--dim');
  const colour = (from: Node, to: Node) => screen.getByTestId(`rf-link-${from.id}>${to.id}`).querySelector('path')!.getAttribute('stroke');
  const readout = () => screen.getByTestId('rf-trace').textContent;
  const point = (el: Element, init = {}) => fireEvent.pointerOver(el, init);
  const board = () => screen.getByTestId('rf-board');
  const INK = 'var(--px-rf-ink)';
  const FAINT = 'var(--px-border)';

  it('lights its whole chain, dims the rest, and says so', () => {
    const { ids } = setup();
    expect(readout()).toBe('');
    point(body(ids.p2.id)); // Draft act two: Research before it, Beta and Final after
    expect([ids.p1, ids.p2, ids.p4, ids.p5].map((p) => dim(p.id))).toEqual([false, false, false, false]);
    expect([ids.p3, ids.p6, ids.p7].map((p) => dim(p.id))).toEqual([true, true, true]);
    expect([colour(ids.p1, ids.p2), colour(ids.p2, ids.p4), colour(ids.p4, ids.p5)]).toEqual([INK, INK, INK]);
    expect([colour(ids.p1, ids.p3), colour(ids.p3, ids.p4)]).toEqual([FAINT, FAINT]);
    expect(readout()).toBe('Draft act two · waits on 1 from Research · unblocks 1 in Beta readers');
    fireEvent.pointerLeave(board());
    expect(dim(ids.p6.id)).toBe(false);
    expect(readout()).toBe('');
  });

  it('lights its path to the right: the line into each outcome it reaches, the outcome, and its arrow to the vision', () => {
    const { ids } = setup();
    const ink = (testId: string) => screen.getByTestId(testId).querySelector('path')!.getAttribute('stroke');
    const cap = (o: string) => screen.getByTestId(`rf-cap-${o}`).className;
    point(body(ids.p2.id)); // Draft act two delivers Draft
    expect(ink(`rf-deliver-${ids.p2.id}`)).toBe(INK);
    expect(screen.getByTestId(`rf-deliver-${ids.p2.id}`).dataset['traceLit']).toBe('true');
    expect(ink('rf-tovision-o-draft')).toBe(INK);
    expect(cap('o-draft')).toContain('px-rf-cap--trace');
    expect(cap('o-cover')).toContain('px-rf-cap--dim');
    expect(ink('rf-tovision-o-cover')).toBe(FAINT);
    // Beta readers delivers nothing, nor does anything after it: no outcome lights
    point(body(ids.p4.id));
    expect(ink(`rf-deliver-${ids.p2.id}`)).toBe(FAINT);
    expect(cap('o-draft')).not.toContain('px-rf-cap--trace');
    expect(ink('rf-tovision-o-draft')).toBe(FAINT);
    fireEvent.pointerLeave(board());
    expect(ink(`rf-deliver-${ids.p2.id}`)).toBe('var(--px-rf-deliver)');
    expect(cap('o-draft')).not.toContain('px-rf-cap--dim');
  });

  it('lights an outcome the same way: what delivers it and all before, the lines in, and its arrow to the vision', () => {
    const { ids } = setup();
    const ink = (testId: string) => screen.getByTestId(testId).querySelector('path')!.getAttribute('stroke');
    point(screen.getByTestId('rf-cap-o-draft').querySelector('.px-rf-cap-title')!); // Research + Draft act two deliver it
    expect([ids.p1, ids.p2].map((p) => dim(p.id))).toEqual([false, false]);
    // what comes after them is not on its way there
    expect([ids.p3, ids.p4, ids.p5, ids.p6].map((p) => dim(p.id))).toEqual([true, true, true, true]);
    expect(colour(ids.p1, ids.p2)).toBe(INK);
    expect(colour(ids.p1, ids.p3)).toBe(FAINT);
    expect(ink(`rf-deliver-${ids.p2.id}`)).toBe(INK);
    expect(ink('rf-tovision-o-draft')).toBe(INK);
    expect(screen.getByTestId('rf-cap-o-draft').className).toContain('px-rf-cap--trace');
    expect(screen.getByTestId('rf-cap-o-cover').className).toContain('px-rf-cap--dim');
    expect(readout()).toBe('Draft · delivered by 2 projects');
    point(screen.getByTestId('rf-cap-o-cover'));
    expect(readout()).toBe('Cover · nothing delivers it yet');
    expect(ink('rf-tovision-o-cover')).toBe(INK);
    fireEvent.pointerLeave(board());
    expect(readout()).toBe('');
  });

  it('draws each outcome as a rounded pentagon', () => {
    setup();
    const edge = screen.getByTestId('rf-cap-o-draft').querySelector('.px-rf-cap-edge')!;
    expect(edge.getAttribute('d')).toMatch(/^M .* Q .*Z$/);
    expect(edge.getAttribute('d')!.match(/Q/g)).toHaveLength(5);
  });

  it('traces the one row it is on, and steps the other rows back', () => {
    const { ids } = setup();
    fireEvent.click(screen.getByTestId(`rf-open-${ids.p3.id}`));
    point(screen.getByTestId(`rf-row-${ids.t7.id}`)); // Fix POV slips: only Research, through the project
    expect(dim(ids.p1.id)).toBe(false);
    expect(dim(ids.p4.id)).toBe(true);
    const faded = (id: string) => screen.getByTestId(`rf-row-${id}`).className.includes('px-rf-row--dim');
    expect([faded(ids.t7.id), faded(ids.m1.id)]).toEqual([false, true]);
    point(screen.getByTestId(`rf-row-${ids.m1.id}`)); // Opening holds the task Beta readers waits on
    expect(dim(ids.p4.id)).toBe(false);
    expect([faded(ids.t7.id), faded(ids.m1.id)]).toEqual([true, false]);
    // a card off the chain dims as a whole, not its rows again on top
    point(body(ids.p6.id));
    expect([dim(ids.p3.id), faded(ids.t7.id)]).toEqual([true, false]);
  });

  it('traces what "+N more" hides', () => {
    const { ids } = setup({}, (fx) => {
      let last!: Node;
      for (let i = 0; i < 6; i++) last = fx.node('task', `Extra ${i}`, fx.ids.p6);
      return [fx.edge(last, fx.ids.t9)];
    });
    fireEvent.click(screen.getByTestId(`rf-open-${ids.p6.id}`));
    point(screen.getByTestId(`rf-more-${ids.p6.id}`));
    expect(dim(ids.p5.id)).toBe(false);
    expect(dim(ids.p1.id)).toBe(true);
    expect(readout()).toBe('3 more in Writing habit · unblocks 1 in Final draft');
  });

  it('stays quiet while something is selected, the longest chain is on, or a finger is down', () => {
    const { ids } = setup();
    point(body(ids.p2.id), { pointerType: 'touch' });
    expect(readout()).toBe('');
    fireEvent.click(body(ids.p6.id));
    point(body(ids.p2.id));
    expect(readout()).toBe('');
    expect(dim(ids.p2.id)).toBe(true); // selection's own dimming
    fireEvent.click(screen.getByTestId('rf-vision')); // the roadmap's own details: nothing on the board selected
    expect(readout()).not.toBe('');
    fireEvent.click(screen.getByTestId('rf-display'));
    fireEvent.click(screen.getByTestId('rf-chain'));
    expect(readout()).toBe('');
  });

  it('holds across the gap between two cards, and lets go on empty board', () => {
    vi.useFakeTimers();
    try {
      const { ids } = setup();
      point(body(ids.p2.id));
      point(screen.getByTestId('rf-lane-o-draft')); // the gap
      act(() => void vi.advanceTimersByTime(60));
      expect(readout()).toContain('Draft act two');
      point(body(ids.p4.id));
      act(() => void vi.advanceTimersByTime(500));
      expect(readout()).toContain('Beta readers'); // the gap's timer was called off
      point(screen.getByTestId('rf-lane-none'));
      act(() => void vi.advanceTimersByTime(79));
      expect(readout()).toContain('Beta readers');
      act(() => void vi.advanceTimersByTime(1));
      expect(readout()).toBe('');
      expect(dim(ids.p6.id)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not follow you out of Structured', () => {
    const { ids } = setup();
    point(body(ids.p2.id));
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    expect(screen.getByTestId(`rf-fcard-${ids.p6.id}`).className).not.toContain('px-rf-card--dim');
    fireEvent.click(screen.getByTestId('rf-layout-structured'));
    expect(readout()).toBe('');
  });
});

describe('weighted links', () => {
  /** Three dependencies between Draft act two and Beta readers, one of them start-together. */
  const three = (fx: Fixture): Edge[] => [fx.edge(fx.ids.t2, fx.ids.t8), { ...fx.edge(fx.ids.p2, fx.ids.p4), edge_type: 'SS' }];

  it('are as thick as the dependencies behind them, and spell them out when selected', () => {
    const { ids } = setup({}, three);
    const key = `${ids.p2.id}>${ids.p4.id}`;
    const line = (k: string) => screen.getByTestId(`rf-link-${k}`).querySelector('path')!;
    expect(line(key).getAttribute('stroke-width')).toBe('3');
    expect(line(`${ids.p1.id}>${ids.p2.id}`).getAttribute('stroke-width')).toBe('1.5');
    // Free flow's links can be picked; its details panel lists what is behind one
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    expect(line(key).getAttribute('stroke-width')).toBe('1.5'); // no weights there
    fireEvent.pointerDown(screen.getByTestId(`rf-hit-${key}`), { button: 0 });
    expect(panel().dataset.kind).toBe('link');
    const lines = [...screen.getByTestId('rf-link-behind').querySelectorAll('li')].map((li) => li.textContent);
    expect(lines).toEqual(['Write ch. 11 → Send manuscript', 'Outline → Send manuscript', 'Draft act two → Beta readersstart together']);
    // back in Structured it is still the one selected
    fireEvent.click(screen.getByTestId('rf-layout-structured'));
    expect(line(key).getAttribute('stroke')).toBe('var(--px-accent)');
    expect(line(key).getAttribute('stroke-width')).toBe('3');
  });

  it('stop at eight lines and count the rest', () => {
    const { ids } = setup({}, (fx) => Array.from({ length: 10 }, (_, i) => fx.edge(fx.node('task', `Extra ${i}`, fx.ids.p2), fx.ids.t8)));
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    fireEvent.pointerDown(screen.getByTestId(`rf-hit-${ids.p2.id}>${ids.p4.id}`), { button: 0 });
    expect(screen.getByTestId('rf-link-behind').querySelectorAll('li')).toHaveLength(8);
    expect(panel().textContent).toContain('3 more');
  });
});

describe('the details panel', () => {
  it('edits what a project delivers, keeping its other attributes', async () => {
    const { ids, actions } = setup();
    fireEvent.click(body(ids.p2.id));
    fireEvent.change(screen.getByTestId('rf-p-outcome'), { target: { value: 'o-cover' } });
    await flush();
    expect(actions.setAttributes).toHaveBeenCalledWith(ids.p2.id, { outcome_id: 'o-cover', note: 'x' });
    // Structured with nothing placed by hand: no free-flow spot is written
    expect(actions.setPosition).not.toHaveBeenCalled();
  });

  it('saves done-when on blur, and toggles the rough size', async () => {
    const { ids, actions } = setup();
    fireEvent.click(body(ids.p1.id));
    const done = screen.getByTestId('rf-p-done');
    fireEvent.focus(done);
    fireEvent.change(done, { target: { value: 'Notes filed' } });
    fireEvent.blur(done);
    await flush();
    expect(actions.setAttributes).toHaveBeenLastCalledWith(ids.p1.id, { outcome_id: 'o-draft', note: 'x', done_when: 'Notes filed' });
    fireEvent.click(screen.getByTestId('rf-p-size-L'));
    await flush();
    // builds on the done-when just written, though the props have not caught up
    expect(actions.setAttributes).toHaveBeenLastCalledWith(ids.p1.id, { outcome_id: 'o-draft', note: 'x', done_when: 'Notes filed', size: 'L' });
  });

  it('flags a project or an outcome as critical, keeping every other attribute', async () => {
    const { ids, actions } = setup();
    fireEvent.click(body(ids.p2.id));
    const sw = screen.getByTestId('rf-p-critical');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    await flush();
    expect(actions.setAttributes).toHaveBeenLastCalledWith(ids.p2.id, { outcome_id: 'o-draft', note: 'x', critical: true });
    fireEvent.click(screen.getByTestId('rf-cap-o-cover'));
    fireEvent.click(screen.getByTestId('rf-o-critical'));
    await flush();
    expect(actions.setAttributes).toHaveBeenLastCalledWith(ids.r.id, {
      keep: 'me',
      outcomes: [OUTCOMES[0], { ...OUTCOMES[1], critical: true }],
    });
  });

  for (const layout of ['structured', 'free'] as const)
    it(`lights what a flag reaches, to the left and into the vision (${layout})`, () => {
      if (layout === 'free') localStorage.setItem(FLOW_LAYOUT_KEY, 'free');
      const fx = roadmapFixture();
      const { ids } = fx;
      // Beta readers flagged; the Draft outcome (Research + Draft act two) flagged
      const rows: Node[] = fx.rows.map((r) => {
        if (r.id === ids.r.id) return { ...r, attributes: { outcomes: [{ ...OUTCOMES[0], critical: true }, OUTCOMES[1]] } };
        if (r.id === ids.p1.id || r.id === ids.p2.id) return { ...r, attributes: { outcome_id: 'o-draft' } };
        if (r.id === ids.p4.id) return { ...r, attributes: { critical: true } };
        return r;
      });
      const tree = buildTreeIndex(rows);
      const model = buildRoadmapModel(tree, fx.edges, ids.r.id)!;
      render(createElement(RoadmapFlow, { model, roadmap: tree.byId.get(ids.r.id)!, vision: tree.byId.get(ids.v.id)!, layouts: new Map(), actions: {} as FlowActions, onNavigate: vi.fn() }));
      const cardOf = (id: string) => screen.getByTestId(layout === 'free' ? `rf-fcard-${id}` : `rf-card-${id}`);
      expect(cardOf(ids.p4.id).dataset['crit']).toBe('flag');
      expect(cardOf(ids.p4.id).classList.contains('px-rf-card--crit-flag')).toBe(true);
      // no bolt: the glow alone marks it
      expect(cardOf(ids.p4.id).querySelector('.px-rf-critmark')).toBeNull();
      // everything Beta readers waits on is on the path, but only its arrows glow, never its cards;
      // Final draft, after it, is not on it at all
      for (const p of [ids.p1, ids.p2, ids.p3]) {
        expect(cardOf(p.id).dataset['crit']).toBe('path');
        expect(cardOf(p.id).className).not.toMatch(/px-rf-card--crit/);
      }
      expect(cardOf(ids.p5.id).dataset['crit']).toBeUndefined();
      expect(cardOf(ids.p6.id).dataset['crit']).toBeUndefined();
      const lit = (from: { id: string }, to: { id: string }) =>
        document.querySelector(`[data-testid^="rf-link-"][data-crit][data-testid*="${from.id}"][data-testid*="${to.id}"]`) !== null;
      expect(lit(ids.p2, ids.p4)).toBe(true);
      expect(lit(ids.p1, ids.p3)).toBe(true);
      expect(lit(ids.p4, ids.p5)).toBe(false);
      if (layout === 'free') {
        expect(screen.getByTestId('rf-opent-o-draft').dataset['crit']).toBe('true');
        expect(screen.getByTestId('rf-tovision-o-draft').dataset['crit']).toBe('true');
        expect(screen.getByTestId('rf-tovision-o-cover').dataset['crit']).toBeUndefined();
        // every outcome's line into the vision is a continuous chevron line, as in Structured
        for (const o of ['o-draft', 'o-cover']) {
          const v = screen.getByTestId(`rf-tovision-${o}`);
          expect(v.querySelector('.px-rf-chevrons')?.getAttribute('d')).toMatch(/^M /);
          expect(v.querySelector('path:not(.px-rf-crit-glow)')!.getAttribute('stroke-dasharray')).toBeNull();
        }
      } else {
        expect(screen.getByTestId('rf-cap-o-draft').classList.contains('px-rf-cap--crit')).toBe(true);
        expect(screen.getByTestId('rf-cap-o-cover').classList.contains('px-rf-cap--crit')).toBe(false);
        // its arrow into the vision, and the arrows into it, glow
        expect(document.querySelectorAll('.px-rf-edges g[data-crit] .px-rf-crit-glow').length).toBeGreaterThanOrEqual(2 + 4);
      }
      // the flagged project explains itself; one before it says what it leads to
      fireEvent.click(cardOf(ids.p3.id).querySelector('button')!);
      expect(screen.getByTestId('rf-p-critical').textContent).toContain('it comes before “Beta readers”');
    });

  it('totals the time logged inside a project, against its duration when it has one', () => {
    // the fixture's ids are the same on every build, so the project is known before setup
    const { ids } = setup({ logged: new Map([[roadmapFixture().ids.p1.id, 95]]) });
    fireEvent.click(body(ids.p1.id));
    expect(screen.getByTestId('rf-p-logged').textContent).toBe('1h 35m logged');
    // a project nothing was logged in says so
    fireEvent.click(body(ids.p2.id));
    expect(screen.getByTestId('rf-p-logged').textContent).toBe('nothing logged yet');
  });

  it('shows it against the project’s duration budget, and follows time as it is logged', () => {
    const fx = roadmapFixture();
    const budgeted = fx.rows.map((r) => (r.id === fx.ids.p1.id ? { ...r, estimate_minutes: 240 } : r));
    const tree = buildTreeIndex(budgeted);
    const model = buildRoadmapModel(tree, fx.edges, fx.ids.r.id)!;
    const props = (logged: ReadonlyMap<string, number>) => ({
      model,
      roadmap: tree.byId.get(fx.ids.r.id)!,
      vision: tree.byId.get(fx.ids.v.id)!,
      layouts: new Map(),
      actions: {} as FlowActions,
      onNavigate: vi.fn(),
      logged,
    });
    const { rerender } = render(createElement(RoadmapFlow, props(new Map([[fx.ids.p1.id, 60]]))));
    fireEvent.click(body(fx.ids.p1.id));
    expect(screen.getByTestId('rf-p-logged').textContent).toBe('1h 0m logged · 25% of duration');
    // a session clocked out elsewhere lands: the same open panel updates
    rerender(createElement(RoadmapFlow, props(new Map([[fx.ids.p1.id, 150]]))));
    expect(screen.getByTestId('rf-p-logged').textContent).toBe('2h 30m logged · 63% of duration');
  });

  it('switches a drawn link to start-together, and only offers links that make no loop', async () => {
    const { ids, fx, actions } = setup();
    fireEvent.click(body(ids.p3.id)); // Revise act one waits on Research by a project edge
    fireEvent.click(screen.getByTestId(`rf-dep-kind-${ids.p1.id}-${ids.p3.id}`));
    await flush();
    expect(actions.deleteLink).toHaveBeenCalledWith(fx.edges[1]!.id);
    expect(actions.createLink).toHaveBeenCalledWith(ids.p1.id, ids.p3.id, 'SS');

    fireEvent.click(body(ids.p1.id));
    const before = screen.getByTestId('rf-add-before') as HTMLSelectElement;
    const offered = [...before.options].map((o) => o.textContent);
    expect(offered).not.toContain('Final draft'); // Research already leads to it: a loop
    expect(offered).toContain('Writing habit');
    fireEvent.change(before, { target: { value: ids.p6.id } });
    await flush();
    expect(actions.createLink).toHaveBeenLastCalledWith(ids.p6.id, ids.p1.id, 'FS');
  });

  it('cannot remove a link that only exists through tasks', () => {
    const { ids } = setup();
    fireEvent.click(body(ids.p2.id));
    const row = screen.getByTestId(`rf-dep-${ids.p1.id}-${ids.p2.id}`);
    expect(row.textContent).toContain('via tasks');
    expect(screen.queryByTestId(`rf-dep-remove-${ids.p1.id}-${ids.p2.id}`)).toBeNull();
  });

  it('adds an outcome to the roadmap’s attributes once it is named, and none left blank', async () => {
    const { ids, actions } = setup();
    fireEvent.click(screen.getByTestId('rf-add-outcome'));
    await flush();
    // it opens to be named, and is not written yet
    expect(panel().dataset.kind).toBe('outcome');
    expect((screen.getByTestId('rf-o-name') as HTMLInputElement).value).toBe('');
    expect(actions.setAttributes).not.toHaveBeenCalled();
    // closed blank: gone, nothing written
    fireEvent.click(screen.getByLabelText('Close details'));
    await flush();
    expect(actions.setAttributes).not.toHaveBeenCalled();
    expect(screen.queryByTestId('rf-lane-o-new')).toBeNull();
    // named: written
    fireEvent.click(screen.getByTestId('rf-add-outcome'));
    const name = screen.getByTestId('rf-o-name');
    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: 'Launch' } });
    fireEvent.blur(name);
    await flush();
    expect(actions.setAttributes).toHaveBeenCalledWith(ids.r.id, {
      keep: 'me',
      outcomes: [...OUTCOMES, { id: 'o-new', name: 'Launch', statement: '', measure: '' }],
    });
  });

  it('builds quick edits on each other, so a second save never undoes the first', async () => {
    // set_attributes replaces the whole bag; the props here never catch up (no sync
    // runtime), which is exactly the window a fast typist hits on the real stack.
    const { ids, actions } = setup();
    fireEvent.click(screen.getByTestId('rf-cap-o-cover'));
    const name = screen.getByTestId('rf-o-name');
    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: 'Brand' } });
    fireEvent.blur(name);
    const statement = screen.getByTestId('rf-o-statement');
    fireEvent.focus(statement);
    fireEvent.change(statement, { target: { value: 'People recognise it' } });
    fireEvent.blur(statement);
    await flush();
    expect(actions.setAttributes).toHaveBeenLastCalledWith(ids.r.id, {
      keep: 'me',
      outcomes: [OUTCOMES[0], { id: 'o-cover', name: 'Brand', statement: 'People recognise it', measure: '' }],
    });
  });

  it('deletes a project after asking', async () => {
    const { ids, actions } = setup();
    fireEvent.click(body(ids.p6.id));
    fireEvent.click(screen.getByTestId('rf-p-delete'));
    await flush();
    expect(actions.confirm).toHaveBeenCalled();
    expect(actions.deleteProject).toHaveBeenCalledWith(ids.p6.id);
  });

  it('adds a project to an outcome from its panel', async () => {
    const { actions } = setup();
    fireEvent.click(screen.getByTestId('rf-cap-o-cover'));
    expect(panel().dataset.kind).toBe('outcome');
    expect((screen.getByTestId('rf-o-name') as HTMLInputElement).value).toBe('Cover');
    fireEvent.click(screen.getByTestId('rf-o-add-project'));
    await flush();
    expect(panel().textContent).toContain('Delivers Cover');
    fireEvent.change(screen.getByTestId('rf-np-title'), { target: { value: 'Commission art' } });
    fireEvent.click(screen.getByTestId('rf-np-create'));
    await flush();
    expect(actions.createProject).toHaveBeenCalledWith({ title: 'Commission art', attributes: { outcome_id: 'o-cover' } });
  });
});

describe('free flow', () => {
  it('switches in place, shows outcomes as pentagons the projects point at, and remembers the choice', () => {
    const { ids } = setup();
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    expect(screen.getByTestId('rf').dataset.layout).toBe('free');
    expect(screen.getByTestId('rf-opent-o-draft').textContent).toContain('1/2');
    expect(screen.getByTestId('rf-opent-o-cover').textContent).toContain('nothing delivers it');
    expect(screen.getByTestId(`rf-fcard-${ids.p1.id}`).dataset.outcome).toBe('o-draft');
    // each project that delivers an outcome points at its pentagon; no outcome boxes any more
    expect(screen.getByTestId(`rf-deliver-${ids.p1.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`rf-deliver-${ids.p3.id}`)).toBeNull();
    expect(document.querySelector('.px-rf-group')).toBeNull();
    expect(localStorage.getItem(FLOW_LAYOUT_KEY)).toBe('free');
    // the details panel and the selection carry across
    fireEvent.click(screen.getByTestId(`rf-fcard-${ids.p4.id}`).querySelector('button')!);
    expect((screen.getByTestId('rf-p-title') as HTMLInputElement).value).toBe('Beta readers');
    fireEvent.click(screen.getByTestId('rf-layout-structured'));
    expect((screen.getByTestId('rf-p-title') as HTMLInputElement).value).toBe('Beta readers');
  });

  it('moving a card in free flow writes down every spot first, so nothing else shifts', async () => {
    const { ids, actions } = setup();
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    const el = screen.getByTestId(`rf-fcard-${ids.p6.id}`);
    const at = { clientX: parseFloat(el.style.left) + 20, clientY: parseFloat(el.style.top) + 20 };
    fireEvent.pointerDown(el.querySelector('.px-rf-body')!, { button: 0, ...at });
    fireEvent.pointerMove(screen.getByTestId('rf-board'), { clientX: at.clientX + 37, clientY: at.clientY + 300 });
    fireEvent.pointerUp(screen.getByTestId('rf-board'), { clientX: at.clientX + 37, clientY: at.clientY + 300 });
    await flush();
    const placed = (actions.setPosition as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(new Set(placed)).toEqual(new Set([ids.p1.id, ids.p2.id, ids.p3.id, ids.p4.id, ids.p5.id, ids.p6.id, ids.p7.id]));
  });

  it('changing what a project delivers in free flow leaves the card where it is: only its line moves', async () => {
    const { ids, actions } = setup();
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    fireEvent.click(screen.getByTestId(`rf-fcard-${ids.p6.id}`).querySelector('button')!);
    fireEvent.change(screen.getByTestId('rf-p-outcome'), { target: { value: 'o-cover' } });
    await flush();
    expect(actions.setAttributes).toHaveBeenCalledWith(ids.p6.id, expect.objectContaining({ outcome_id: 'o-cover' }));
    expect(actions.setPosition).not.toHaveBeenCalled();
  });

  it('draws each milestone as glass round its projects, and carries them all when it is held anywhere', async () => {
    const { ids, actions } = setup({}, () => [], ({ ids }) => ({ milestones: [{ id: 'm-1', name: 'First draft', blocking: true, projectIds: [ids.p1.id, ids.p2.id], afterIds: [] }] }));
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    const ms = screen.getByTestId('rf-msrect-m-1');
    expect(ms.textContent).toContain('First draft');
    expect(ms.className).toContain('px-glass');
    const spot = (id: string) => {
      const el = screen.getByTestId(`rf-fcard-${id}`);
      return { x: parseFloat(el.style.left), y: parseFloat(el.style.top) };
    };
    const before = [ids.p1.id, ids.p2.id].map(spot);
    // its lower right, well clear of its flag and of its cards
    const at = { clientX: parseFloat(ms.style.left) + parseFloat(ms.style.width) - 6, clientY: parseFloat(ms.style.top) + parseFloat(ms.style.height) - 4 };
    fireEvent.pointerDown(ms, { button: 0, ...at });
    expect(panel().dataset.kind).toBe('none'); // grabbing it is not picking it: no sheet slides in
    // dragged, it floats over everything else
    fireEvent.pointerMove(screen.getByTestId('rf-board'), { clientX: at.clientX + 60, clientY: at.clientY + 900 });
    expect(screen.getByTestId('rf-msrect-m-1').className).toContain('px-rf-msrect--lift');
    fireEvent.pointerUp(screen.getByTestId('rf-board'), { clientX: at.clientX + 60, clientY: at.clientY + 900 });
    await flush();
    expect(panel().dataset.kind).toBe('none'); // nor is moving it
    const moved = new Map((actions.setPosition as ReturnType<typeof vi.fn>).mock.calls.map((c) => [c[0], c[1]]));
    const after = [ids.p1.id, ids.p2.id].map((id) => moved.get(id) as { x: number; y: number });
    // moved as one: one shift on the grid, so the two keep their places to each other
    expect(after[1]!.x - after[0]!.x).toBe(before[1]!.x - before[0]!.x);
    expect(after[1]!.y - after[0]!.y).toBe(before[1]!.y - before[0]!.y);
    expect(Math.abs(after[0]!.x - (before[0]!.x + 60))).toBeLessThanOrEqual(4);
    expect(document.querySelector('.px-rf-marquee')).toBeNull(); // not a selection box
  });

  it('opens a milestone’s, an outcome’s or a card’s details on a press that never moved, never on a drag', async () => {
    const { ids } = setup({}, () => [], ({ ids }) => ({ milestones: [{ id: 'm-1', name: 'First draft', blocking: true, projectIds: [ids.p1.id, ids.p2.id], afterIds: [] }] }));
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    const board = screen.getByTestId('rf-board');
    // a milestone: a still press picks it on release
    const ms = screen.getByTestId('rf-msrect-m-1');
    const g = { clientX: parseFloat(ms.style.left) + parseFloat(ms.style.width) - 6, clientY: parseFloat(ms.style.top) + parseFloat(ms.style.height) - 4 };
    fireEvent.pointerDown(ms, { button: 0, ...g });
    fireEvent.pointerUp(board, g);
    expect(panel().dataset.kind).toBe('milestone');
    fireEvent.click(screen.getByLabelText('Close details'));
    // an outcome's pentagon, the same
    const pent = screen.getByTestId('rf-opent-o-draft');
    const o = { clientX: parseFloat(pent.style.left) + 60, clientY: parseFloat(pent.style.top) + 60 };
    fireEvent.pointerDown(pent, { button: 0, ...o });
    fireEvent.pointerUp(board, o);
    expect(panel().dataset.kind).toBe('outcome');
    fireEvent.click(screen.getByLabelText('Close details'));
    expect(panel().dataset.kind).toBe('none');
    // a card: dragged, nothing opens…
    const cardEl = screen.getByTestId(`rf-fcard-${ids.p1.id}`);
    const c = { clientX: parseFloat(cardEl.style.left) + 20, clientY: parseFloat(cardEl.style.top) + 20 };
    fireEvent.pointerDown(cardEl.querySelector('.px-rf-body')!, { button: 0, ...c });
    expect(panel().dataset.kind).toBe('none');
    fireEvent.pointerMove(board, { clientX: c.clientX + 80, clientY: c.clientY + 200 });
    fireEvent.pointerUp(board, { clientX: c.clientX + 80, clientY: c.clientY + 200 });
    await flush();
    expect(panel().dataset.kind).toBe('none');
    // …a still press opens it
    const c2 = { clientX: parseFloat(cardEl.style.left) + 20, clientY: parseFloat(cardEl.style.top) + 20 };
    fireEvent.pointerDown(screen.getByTestId(`rf-fcard-${ids.p1.id}`).querySelector('.px-rf-body')!, { button: 0, ...c2 });
    fireEvent.pointerUp(board, c2);
    expect(panel().dataset.kind).toBe('project');
  });
  it('puts away a sheet that was already open once something is carried', async () => {
    const { ids } = setup({}, () => [], ({ ids }) => ({ milestones: [{ id: 'm-1', name: 'First draft', blocking: true, projectIds: [ids.p1.id, ids.p2.id], afterIds: [] }] }));
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    const board = screen.getByTestId('rf-board');
    const body = (id: string) => screen.getByTestId(`rf-fcard-${id}`).querySelector('.px-rf-body')!;
    const at = (id: string) => {
      const el = screen.getByTestId(`rf-fcard-${id}`);
      return { clientX: parseFloat(el.style.left) + 20, clientY: parseFloat(el.style.top) + 20 };
    };
    // one card's details are open…
    fireEvent.pointerDown(body(ids.p1.id), { button: 0, ...at(ids.p1.id) });
    fireEvent.pointerUp(board, at(ids.p1.id));
    expect(panel().dataset.kind).toBe('project');
    // …pressing another card leaves them be until it lifts, then they go
    const c = at(ids.p2.id);
    fireEvent.pointerDown(body(ids.p2.id), { button: 0, ...c });
    expect(panel().dataset.kind).toBe('project');
    fireEvent.pointerMove(board, { clientX: c.clientX + 60, clientY: c.clientY + 120 });
    expect(panel().dataset.kind).toBe('none');
    fireEvent.pointerUp(board, { clientX: c.clientX + 60, clientY: c.clientY + 120 });
    await flush();
    expect(panel().dataset.kind).toBe('none');
    // a milestone carried with its sheet open: the same
    const group = screen.getByTestId('rf-msrect-m-1');
    const g = { clientX: parseFloat(group.style.left) + parseFloat(group.style.width) - 6, clientY: parseFloat(group.style.top) + parseFloat(group.style.height) - 4 };
    fireEvent.pointerDown(group, { button: 0, ...g });
    fireEvent.pointerUp(board, g);
    expect(panel().dataset.kind).toBe('milestone');
    const g2 = { clientX: g.clientX - 30, clientY: g.clientY }; // not a double press
    fireEvent.pointerDown(screen.getByTestId('rf-msrect-m-1'), { button: 0, ...g2 });
    fireEvent.pointerMove(board, { clientX: g2.clientX + 40, clientY: g2.clientY + 30 });
    expect(panel().dataset.kind).toBe('none');
    fireEvent.pointerUp(board, { clientX: g2.clientX + 40, clientY: g2.clientY + 30 });
    await flush();
    expect(panel().dataset.kind).toBe('none');
  });

  it('a milestone dropped over a project takes it in; one it only clips, it moves aside from', async () => {
    const { ids, actions } = setup({}, () => [], ({ ids }) => ({ milestones: [{ id: 'm-1', name: 'First draft', blocking: true, projectIds: [ids.p1.id], afterIds: [] }] }));
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    const board = screen.getByTestId('rf-board');
    const spot = (id: string) => {
      const el = screen.getByTestId(`rf-fcard-${id}`);
      return { x: parseFloat(el.style.left), y: parseFloat(el.style.top) };
    };
    // carry it so its card lands right on Final draft
    const ms = screen.getByTestId('rf-msrect-m-1');
    const p1 = spot(ids.p1.id), p6 = spot(ids.p6.id);
    const at = { clientX: parseFloat(ms.style.left) + 6, clientY: parseFloat(ms.style.top) + parseFloat(ms.style.height) - 4 };
    fireEvent.pointerDown(ms, { button: 0, ...at });
    const to = { clientX: at.clientX + (p6.x - p1.x), clientY: at.clientY + (p6.y - p1.y) };
    fireEvent.pointerMove(board, to);
    fireEvent.pointerUp(board, to);
    await flush();
    const saved = (actions.setAttributes as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === ids.r.id).map((c) => c[1] as { milestones?: { id: string; projectIds: string[] }[] });
    expect(saved.at(-1)?.milestones?.find((m) => m.id === 'm-1')?.projectIds).toEqual([ids.p1.id, ids.p6.id]);
    // and it melts in through the glass while it settles
    expect(screen.getByTestId(`rf-fcard-${ids.p6.id}`).className).toContain('px-rf-fcard--absorb');
  });
});

describe('roadmap milestones & per-milestone blocking toggle', () => {
  it('creates a milestone, blocks downstream projects when blocking=true, and unblocks when toggled off directly on the roadmap', async () => {
    const fx = roadmapFixture();
    const { ids } = fx;
    let rows: Node[] = fx.rows.map((r) => {
      if (r.id === ids.r.id) return { ...r, attributes: { keep: 'me', outcomes: OUTCOMES } };
      if (r.id === ids.p1.id || r.id === ids.p2.id) return { ...r, attributes: { outcome_id: 'o-draft', note: 'x' } };
      return r;
    });
    const onNavigate = vi.fn();
    const renderCurrent = () => {
      const tree = buildTreeIndex(rows);
      const model = buildRoadmapModel(tree, fx.edges, ids.r.id)!;
      return createElement(RoadmapFlow, {
        model,
        roadmap: tree.byId.get(ids.r.id)!,
        vision: tree.byId.get(ids.v.id)!,
        layouts: new Map(),
        actions,
        onNavigate,
      });
    };
    const actions: FlowActions = {
      createProject: vi.fn(async () => 'new-project'),
      rename: vi.fn(async () => undefined),
      setAttributes: vi.fn(async (id, attrs) => {
        rows = rows.map((r) => (r.id === id ? { ...r, attributes: attrs as Node['attributes'] } : r));
        rendered.rerender(renderCurrent());
      }),
      createLink: vi.fn(async () => undefined),
      deleteLink: vi.fn(async () => undefined),
      setPosition: vi.fn(async () => undefined),
      deleteProject: vi.fn(async () => undefined),
      decide: vi.fn(async () => undefined),
      reopenDecision: vi.fn(async () => undefined),
      newId: () => 'ms-1',
      confirm: vi.fn(() => true),
    };
    const rendered = render(renderCurrent());

    // Create a new milestone from the toolbar: its details open with "Add" pressed, every
    // project glows, and nothing is saved (nor can be deleted) until it holds a project
    fireEvent.click(screen.getByTestId('rf-add-milestone'));
    await flush();
    expect(panel().dataset.kind).toBe('milestone');
    expect(screen.getByTestId('rf-m-pick-in').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('rf-m-pick-after').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId(`rf-card-${ids.p2.id}`).dataset.ms).toBe('can');
    expect(screen.getByTestId(`rf-card-${ids.p2.id}`).className).toContain('px-rf-card--ms');
    expect(screen.queryByTestId('rf-m-delete')).toBeNull();
    expect(actions.setAttributes).not.toHaveBeenCalled();

    // Clicking p2 (incomplete) on the board adds it: the milestone is saved, and can be deleted
    fireEvent.click(body(ids.p2.id));
    await flush();
    expect(panel().dataset.kind).toBe('milestone');
    expect(screen.getByTestId(`rf-card-${ids.p2.id}`).dataset.ms).toBe('on');
    expect(actions.setAttributes).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('rf-m-delete')).toBeTruthy();

    // "Block" picks what waits on it instead: p6 (previously unblocked), found by typing in the list
    fireEvent.click(screen.getByTestId('rf-m-pick-after'));
    expect(screen.getByTestId('rf-m-pick-in').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId(`rf-card-${ids.p2.id}`).dataset.ms).toBe('held');
    const p6Title = rows.find((r) => r.id === ids.p6.id)!.title;
    const after = screen.getByTestId('rf-m-add-after');
    fireEvent.focus(after);
    fireEvent.change(after, { target: { value: p6Title.slice(0, 5) } });
    const opts = screen.getByTestId('rf-m-add-after-list').querySelectorAll('[role="option"]');
    expect(opts[0]!.textContent).toContain(p6Title);
    fireEvent.keyDown(after, { key: 'Enter' });
    await flush();
    expect(screen.getByTestId(`rf-card-${ids.p6.id}`).dataset.ms).toBe('on');

    // on the board it is a gate with its flag; the flag opens it
    expect(screen.getByTestId('rf-gate-ms-1').textContent).toContain('Untitled milestone'); // grouped, not named: it holds projects, so it is kept
    fireEvent.click(screen.getByTestId('rf-details'));
    fireEvent.click(screen.getByTestId('rf-gate-ms-1'));
    expect(panel().dataset.kind).toBe('milestone');

    // Blocking ON by default -> p6 is now waiting/blocked by the milestone
    const toggle = screen.getByTestId('rf-m-blocking');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId(`rf-card-${ids.p6.id}`).textContent).toContain('Waits on 1');

    // Toggle blocking OFF in its details -> p6 becomes unblocked immediately
    fireEvent.click(toggle);
    await flush();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId(`rf-card-${ids.p6.id}`).textContent).toContain('Ready');

    // Toggle back ON -> p6 is blocked again
    fireEvent.click(toggle);
    await flush();
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId(`rf-card-${ids.p6.id}`).textContent).toContain('Waits on 1');
  });

  it('keeps a new milestone unsaved until it has a name or a project, and drops it if closed blank', async () => {
    const { ids, actions } = setup();
    fireEvent.click(screen.getByTestId('rf-add-milestone'));
    await flush();
    expect(screen.getByTestId('rf-ms-banner').textContent).toContain('the milestone');
    expect(screen.getByTestId('rf-m-empty').textContent).toContain('saved once it has a name or a project');

    // in, then out again: back to unsaved, nothing left behind
    fireEvent.click(body(ids.p2.id));
    await flush();
    expect(screen.getByTestId('rf-m-delete')).toBeTruthy();
    fireEvent.click(body(ids.p2.id));
    await flush();
    expect(screen.queryByTestId('rf-m-delete')).toBeNull();
    const last = vi.mocked(actions.setAttributes).mock.calls.at(-1)![1] as Record<string, unknown>;
    expect(readRoadmapMilestones(last)).toEqual([]);

    // Escape ends picking first: a click on a project then opens it, and the empty milestone is gone
    const calls = vi.mocked(actions.setAttributes).mock.calls.length;
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId('rf-m-pick-in').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('rf-ms-banner')).toBeNull();
    fireEvent.click(body(ids.p2.id));
    expect(panel().dataset.kind).toBe('project');
    expect(vi.mocked(actions.setAttributes).mock.calls.length).toBe(calls);
  });

  it('searches the projects as you type in a milestone’s add list', async () => {
    const { ids, fx } = setup();
    fireEvent.click(screen.getByTestId('rf-add-milestone'));
    await flush();
    const add = screen.getByTestId('rf-m-add-project');
    fireEvent.focus(add);
    const all = screen.getByTestId('rf-m-add-project-list').querySelectorAll('[role="option"]').length;
    expect(all).toBeGreaterThan(3);
    const title = fx.rows.find((r) => r.id === ids.p6.id)!.title;
    fireEvent.change(add, { target: { value: title.toUpperCase() } });
    const hits = screen.getByTestId('rf-m-add-project-list').querySelectorAll('[role="option"]');
    expect(hits).toHaveLength(1);
    fireEvent.click(hits[0]!);
    await flush();
    expect(screen.getByTestId(`rf-card-${ids.p6.id}`).dataset.ms).toBe('on');
    // the list stays open, emptied, without the one just added
    expect((add as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('rf-m-add-project-list').querySelectorAll('[role="option"]')).toHaveLength(all - 1);
    fireEvent.change(add, { target: { value: 'zzzz' } });
    expect(screen.getByTestId('rf-m-add-project-list').textContent).toContain('Nothing called “zzzz”');
  });

  it('calls the board’s columns levels', () => {
    setup();
    expect(screen.getAllByText(/^Phase 1/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Step \d/)).toBeNull();
  });

  it('calls project-level sub-groups "Task groups" rather than "Milestones" in the project panel', () => {
    const { ids } = setup();
    fireEvent.click(body(ids.p1.id));
    expect(panel().textContent).toContain('Task groups');
    expect(panel().textContent).not.toMatch(/\bMilestones\b/);
  });
});

describe('dragging a project’s dot', () => {
  /** The middle of an absolutely placed element, in board units (jsdom has no layout, so board units are client px). */
  const mid = (el: HTMLElement, w: number, h: number) => ({ clientX: parseFloat(el.style.left) + w / 2, clientY: parseFloat(el.style.top) + h / 2 });

  it('onto an outcome makes the project deliver it, without opening its details on the way', async () => {
    const { ids, actions } = setup();
    const port = screen.getByTestId(`rf-port-r-${ids.p3.id}`);
    const cap = screen.getByTestId('rf-cap-o-cover');
    fireEvent.pointerDown(port, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(screen.getByTestId('rf-board'), mid(cap, 128, 76));
    expect(panel().dataset.kind).toBe('none');
    expect(cap.className).toContain('px-rf-cap--target');
    expect(screen.getByTestId(`rf-card-${ids.p3.id}`).className).toContain('px-rf-card--from');
    fireEvent.pointerUp(screen.getByTestId('rf-board'), mid(cap, 128, 76));
    await flush();
    expect(actions.setAttributes).toHaveBeenCalledWith(ids.p3.id, expect.objectContaining({ outcome_id: 'o-cover' }));
    expect(actions.createLink).not.toHaveBeenCalled();
    expect(panel().dataset.kind).toBe('none');
  });

  it('from either dot, and says so when it already delivers that outcome', async () => {
    unfolded();
    const { ids, actions } = setup();
    const cap = screen.getByTestId('rf-cap-o-draft');
    fireEvent.pointerDown(screen.getByTestId(`rf-port-l-${ids.p1.id}`), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(screen.getByTestId('rf-board'), mid(cap, 128, 76));
    fireEvent.pointerUp(screen.getByTestId('rf-board'), mid(cap, 128, 76));
    await flush();
    expect(actions.setAttributes).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('already delivers “Draft”');
  });

  it('onto another project still links them, and a press that never moves picks the card', async () => {
    unfolded();
    const { ids, actions } = setup();
    const target = screen.getByTestId(`rf-card-${ids.p4.id}`);
    fireEvent.pointerDown(screen.getByTestId(`rf-port-r-${ids.p1.id}`), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(screen.getByTestId('rf-board'), mid(target, 136, 76));
    expect(panel().dataset.kind).toBe('none');
    fireEvent.pointerUp(screen.getByTestId('rf-board'), mid(target, 136, 76));
    await flush();
    expect(actions.createLink).toHaveBeenCalledWith(ids.p1.id, ids.p4.id, 'FS');

    fireEvent.pointerDown(screen.getByTestId(`rf-port-r-${ids.p2.id}`), { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(screen.getByTestId('rf-board'), { clientX: 5, clientY: 5 });
    expect(panel().dataset.kind).toBe('project');
  });

  it('in free flow, onto an outcome’s pentagon the project now delivers it', async () => {
    const { ids, actions } = setup();
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    const pent = screen.getByTestId('rf-opent-o-draft');
    const mid = { clientX: parseFloat(pent.style.left) + 62, clientY: parseFloat(pent.style.top) + 62 };
    fireEvent.pointerDown(screen.getByTestId(`rf-handle-r-${ids.p3.id}`), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(screen.getByTestId('rf-board'), mid);
    expect(pent.className).toContain('px-rf-opent--drop');
    expect(panel().dataset.kind).toBe('none');
    fireEvent.pointerUp(screen.getByTestId('rf-board'), mid);
    await flush();
    expect(actions.setAttributes).toHaveBeenCalledWith(ids.p3.id, expect.objectContaining({ outcome_id: 'o-draft' }));
    expect(actions.createProject).not.toHaveBeenCalled();
  });
});

describe('roadmap decisions', () => {
  /** A board that re-renders from its rows as the actions write them, the way sync does. */
  function live() {
    const fx = roadmapFixture();
    const { ids } = fx;
    let rows: Node[] = fx.rows.map((r) => (r.id === ids.r.id ? { ...r, attributes: { keep: 'me' } } : r));
    const renderCurrent = () => {
      const tree = buildTreeIndex(rows);
      return createElement(RoadmapFlow, {
        model: buildRoadmapModel(tree, fx.edges, ids.r.id)!,
        roadmap: tree.byId.get(ids.r.id)!,
        vision: tree.byId.get(ids.v.id)!,
        layouts: new Map(),
        actions,
        onNavigate: vi.fn(),
      });
    };
    const write = (id: string, attrs: Record<string, unknown>) => {
      rows = rows.map((r) => (r.id === id ? { ...r, attributes: attrs as Node['attributes'] } : r));
      rendered.rerender(renderCurrent());
    };
    const actions: FlowActions = {
      createProject: vi.fn(async () => 'new-project'),
      rename: vi.fn(async () => undefined),
      setAttributes: vi.fn(async (id, attrs) => write(id, attrs)),
      createLink: vi.fn(async () => undefined),
      deleteLink: vi.fn(async () => undefined),
      setPosition: vi.fn(async () => undefined),
      deleteProject: vi.fn(async () => undefined),
      // as the command does: the losing projects archived, the decision taken
      decide: vi.fn(async (decisionId: string, branch: DecisionBranch, losing: readonly string[]) => {
        for (const id of losing) write(id, withProjectArchived(rows.find((r) => r.id === id)!.attributes, '2026-12-14T09:00:00.000Z', `decision:${decisionId}`));
        const r = rows.find((x) => x.id === ids.r.id)!;
        const next = readRoadmapDecisions(r.attributes).map((d) => (d.id === decisionId ? { ...d, chosen: branch, archivedIds: [...losing] } : d));
        write(ids.r.id, withRoadmapDecisions(r.attributes, next));
      }),
      reopenDecision: vi.fn(async () => undefined),
      newId: () => 'dec-1',
      confirm: vi.fn(() => true),
    };
    const rendered = render(renderCurrent());
    return { ids, actions, rows: () => rows };
  }

  it('adds one after the picked project, picks its paths on the board, and archives the path not taken', async () => {
    const { ids, actions, rows } = live();
    // Writing habit (linked to nothing) is picked: the decision comes after it
    fireEvent.click(body(ids.p6.id));
    fireEvent.click(screen.getByTestId('rf-add-decision'));
    await flush();
    expect(panel().dataset.kind).toBe('decision');
    expect(readRoadmapDecisions(rows().find((r) => r.id === ids.r.id)!.attributes)[0]).toMatchObject({ id: 'dec-1', fromIds: [ids.p6.id] });
    expect(rows().find((r) => r.id === ids.r.id)!.attributes['keep']).toBe('me');
    // it opens picking path A: every project glows, and a click starts the path
    expect(screen.getByTestId('rf-d-pick-a').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('rf-dec-banner').textContent).toContain('Path A');
    expect(screen.getByTestId(`rf-card-${ids.p7.id}`).dataset.ms).toBe('can');
    fireEvent.click(body(ids.p7.id));
    await flush();
    expect(screen.getByTestId(`rf-card-${ids.p7.id}`).dataset.ms).toBe('on');
    // path B, found by typing
    const addB = screen.getByTestId('rf-d-add-b');
    const finalTitle = rows().find((r) => r.id === ids.p5.id)!.title;
    fireEvent.focus(addB);
    fireEvent.change(addB, { target: { value: finalTitle.slice(0, 5) } });
    fireEvent.keyDown(addB, { key: 'Enter' });
    await flush();
    expect(screen.getByTestId(`rf-d-b-${ids.p5.id}`)).toBeTruthy();
    // on the board: the diamond, the origin's line in and a line out to each path
    const diamond = screen.getByTestId('rf-dec-dec-1');
    expect(diamond.dataset.chosen).toBeUndefined();
    expect(screen.getByTestId(`rf-decline-from-dec-1-${ids.p6.id}`)).toBeTruthy();
    expect(screen.getByTestId(`rf-decline-a-dec-1-${ids.p7.id}`)).toBeTruthy();
    expect(screen.getByTestId(`rf-decline-b-dec-1-${ids.p5.id}`)).toBeTruthy();
    // both paths wait on it
    expect(screen.getByTestId(`rf-card-${ids.p7.id}`).dataset.state).toBe('wait');

    // going with A archives what only B reaches, after asking
    fireEvent.click(screen.getByTestId('rf-d-go-a'));
    await flush();
    expect(actions.confirm).toHaveBeenCalledWith(expect.stringContaining(finalTitle));
    expect(actions.decide).toHaveBeenCalledWith('dec-1', 'a', [ids.p5.id]);
    expect(screen.queryByTestId(`rf-card-${ids.p5.id}`)).toBeNull();
    expect(screen.getByTestId('rf-dec-dec-1').dataset.chosen).toBe('a');
    expect(screen.queryByTestId('rf-dec-port-b-dec-1')).toBeNull();
    expect(screen.getByTestId(`rf-card-${ids.p7.id}`).dataset.state).not.toBe('wait');
    expect(screen.getByTestId('rf-d-archived-b').textContent).toContain('1 project archived');
    fireEvent.click(screen.getByTestId('rf-d-reopen'));
    await flush();
    expect(actions.reopenDecision).toHaveBeenCalledWith('dec-1');
  });

  it('takes a project’s dot dropped on the diamond as leading into it, or — from further on — pointing back', async () => {
    const { ids, rows } = live();
    fireEvent.click(body(ids.p6.id));
    fireEvent.click(screen.getByTestId('rf-add-decision'));
    await flush();
    fireEvent.click(body(ids.p7.id)); // starts path A
    await flush();
    fireEvent.keyDown(document.body, { key: 'Escape' }); // done picking
    const mid = (el: HTMLElement) => ({ clientX: parseFloat(el.style.left) + 68, clientY: parseFloat(el.style.top) + 38 });
    const drop = async (from: string) => {
      const diamond = screen.getByTestId('rf-dec-dec-1');
      fireEvent.pointerDown(screen.getByTestId(`rf-port-r-${from}`), { button: 0, clientX: 0, clientY: 0 });
      fireEvent.pointerMove(screen.getByTestId('rf-board'), mid(diamond));
      expect(screen.getByTestId('rf-dec-dec-1').className).toContain('px-rf-dec--target');
      fireEvent.pointerUp(screen.getByTestId('rf-board'), mid(diamond));
      await flush();
    };
    const dec = () => readRoadmapDecisions(rows().find((r) => r.id === ids.r.id)!.attributes)[0]!;
    await drop(ids.p1.id);
    expect(dec().fromIds).toEqual([ids.p6.id, ids.p1.id]);
    await drop(ids.p7.id); // on path A: it points back, and still starts the path
    expect(dec().backIds).toEqual([ids.p7.id]);
    expect(dec().a.ids).toEqual([ids.p7.id]);
    expect(screen.getByTestId(`rf-decline-back-dec-1-${ids.p7.id}`)).toBeTruthy();
  });

  it('says why when a drop is refused, and changes nothing', async () => {
    const { ids, rows } = live();
    // the decision comes after Final draft, which Research leads to: Research can't start a path
    fireEvent.click(body(ids.p5.id));
    fireEvent.click(screen.getByTestId('rf-add-decision'));
    await flush();
    const before = readRoadmapDecisions(rows().find((r) => r.id === ids.r.id)!.attributes);
    const card = screen.getByTestId(`rf-card-${ids.p1.id}`);
    const at = { clientX: parseFloat(card.style.left) + 8, clientY: parseFloat(card.style.top) + 8 }; // Research is done: a tick
    fireEvent.pointerDown(screen.getByTestId('rf-dec-port-a-dec-1'), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(screen.getByTestId('rf-board'), at);
    fireEvent.pointerUp(screen.getByTestId('rf-board'), at);
    await flush();
    expect(screen.getByTestId('rf-toast').textContent).toContain('can’t start one of its paths');
    expect(readRoadmapDecisions(rows().find((r) => r.id === ids.r.id)!.attributes)).toEqual(before);
  });

  it('keeps a decided decision when what it archived can’t be brought back', async () => {
    const { ids, actions, rows } = live();
    fireEvent.click(body(ids.p6.id));
    fireEvent.click(screen.getByTestId('rf-add-decision'));
    await flush();
    fireEvent.click(body(ids.p7.id)); // starts path A
    await flush();
    fireEvent.click(screen.getByTestId('rf-d-go-b')); // …so going with B archives it
    await flush();
    expect(actions.decide).toHaveBeenCalledWith('dec-1', 'b', [ids.p7.id]);
    (actions.reopenDecision as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByTestId('rf-d-delete'));
    await flush();
    expect(readRoadmapDecisions(rows().find((r) => r.id === ids.r.id)!.attributes)).toHaveLength(1);
    expect(screen.getByTestId('rf-toast').textContent).toContain('Couldn’t reopen the decision');
  });
});

describe('nothing new is saved blank', () => {
  const lastAttrs = (actions: FlowActions) => vi.mocked(actions.setAttributes).mock.calls.at(-1)?.[1] as Record<string, unknown> | undefined;
  it('a decision from nothing is written only once it asks something, and is gone if closed blank', async () => {
    const { ids, actions } = setup();
    fireEvent.click(screen.getByTestId('rf-add-decision'));
    await flush();
    expect(panel().dataset.kind).toBe('decision');
    expect(actions.setAttributes).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Close details'));
    await flush();
    expect(actions.setAttributes).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid^="rf-dec-"]')).toBeNull();
    // asked: written
    fireEvent.click(screen.getByTestId('rf-add-decision'));
    const q = document.getElementById('rf-d-question') as HTMLInputElement;
    fireEvent.focus(q);
    fireEvent.change(q, { target: { value: 'Self-publish or agent?' } });
    fireEvent.blur(q);
    await flush();
    expect(vi.mocked(actions.setAttributes).mock.calls.at(-1)?.[0]).toBe(ids.r.id);
    expect(readRoadmapDecisions(lastAttrs(actions)).map((d) => d.question)).toEqual(['Self-publish or agent?']);
  });

  it('a milestone given only a name is kept', async () => {
    const { actions } = setup();
    fireEvent.click(screen.getByTestId('rf-add-milestone'));
    await flush();
    expect(actions.setAttributes).not.toHaveBeenCalled();
    const name = document.getElementById('rf-m-name') as HTMLInputElement;
    fireEvent.focus(name);
    fireEvent.change(name, { target: { value: 'Manuscript out' } });
    fireEvent.blur(name);
    await flush();
    expect(readRoadmapMilestones(lastAttrs(actions)).map((m) => m.name)).toEqual(['Manuscript out']);
  });

  it('in free flow, a project being made shows where it will land, and leaves nothing when let go', async () => {
    const { actions } = setup();
    fireEvent.click(screen.getByTestId('rf-layout-free'));
    fireEvent.click(screen.getByTestId('rf-add-project'));
    await flush();
    expect(screen.getByTestId('rf-ghost').textContent).toBe('New project');
    fireEvent.change(screen.getByTestId('rf-np-title'), { target: { value: 'Book tour' } });
    expect(screen.getByTestId('rf-ghost').textContent).toBe('Book tour');
    fireEvent.keyDown(screen.getByTestId('rf-np-title'), { key: 'Escape' });
    await flush();
    expect(screen.queryByTestId('rf-ghost')).toBeNull();
    expect(actions.createProject).not.toHaveBeenCalled();
    expect(actions.setPosition).not.toHaveBeenCalled();
  });

  it('a project made for an outcome still being made writes that outcome with it', async () => {
    const { ids, actions } = setup();
    fireEvent.click(screen.getByTestId('rf-add-outcome'));
    fireEvent.click(screen.getByTestId('rf-o-add-project'));
    await flush();
    expect(actions.setAttributes).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('rf-np-title'), { target: { value: 'Pilot class' } });
    fireEvent.click(screen.getByTestId('rf-np-create'));
    await flush();
    expect(vi.mocked(actions.setAttributes).mock.calls[0]?.[0]).toBe(ids.r.id);
    expect((vi.mocked(actions.setAttributes).mock.calls[0]?.[1] as { outcomes: { id: string }[] }).outcomes.map((o) => o.id)).toContain('o-new');
    expect(actions.createProject).toHaveBeenCalledWith({ title: 'Pilot class', attributes: { outcome_id: 'o-new' } });
  });
});