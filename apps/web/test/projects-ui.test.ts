// @vitest-environment jsdom
/**
 * Plan › Projects UI tests: verifies Gallery, 2D Pentagon Landscape, Horizon
 * Timeline, NewProjectDialog, and ProjectDetailPanel (clicking projects,
 * viewing project-first presentations, creating new projects, and editing
 * every project detail through Prisms' commands).
 */
import { createElement } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildTreeIndex } from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';

import { NewProjectDialog } from '../src/components/NewProjectDialog';
import { ProjectDetailPanel } from '../src/components/ProjectDetailPanel';
import { ProjectGallery } from '../src/components/ProjectGallery';
import { ProjectLandscape } from '../src/components/ProjectLandscape';
import { ProjectTimeline } from '../src/components/ProjectTimeline';
import { buildProjectsPortfolio, estimateBudgetPercent, estimateOverBudget } from '../src/projects-model';

import { roadmapFixture } from './util/roadmap-fixture';

afterEach(cleanup);

function buildFixturePortfolio() {
  const fx = roadmapFixture();
  const portfolio = buildProjectsPortfolio({
    tree: fx.tree,
    edges: fx.edges,
    loggedMinutes: new Map([[fx.ids.p2.id, 125]]),
    todayDate: '2026-06-15',
  });
  return { fx, portfolio };
}

function mockCommands() {
  const cmds = {
    rename: vi.fn().mockResolvedValue(undefined),
    setDescription: vi.fn().mockResolvedValue(undefined),
    setNodeAttributes: vi.fn().mockResolvedValue(undefined),
    setDates: vi.fn().mockResolvedValue(undefined),
    setEstimate: vi.fn().mockResolvedValue(undefined),
    moveNode: vi.fn().mockResolvedValue(undefined),
    checkOff: vi.fn().mockResolvedValue(undefined),
    uncheck: vi.fn().mockResolvedValue(undefined),
    softDelete: vi.fn().mockResolvedValue(undefined),
    createMilestone: vi.fn().mockResolvedValue('ms-new'),
    createEdge: vi.fn().mockResolvedValue('edge-new'),
    deleteEdge: vi.fn().mockResolvedValue(undefined),
  };
  return cmds as unknown as PrismsCommands & typeof cmds;
}

describe('ProjectGallery', () => {
  it('presents projects grouped by vision and selects a project on click', () => {
    const { fx, portfolio } = buildFixturePortfolio();
    const onSelect = vi.fn();

    render(
      createElement(ProjectGallery, {
        projects: portfolio.projects,
        visions: portfolio.visions,
        roadmaps: portfolio.roadmaps,
        groupBy: 'vision',
        selectedId: null,
        todayDate: '2026-06-15',
        onSelect,
      }),
    );

    expect(screen.getByTestId('pj-gallery')).toBeTruthy();
    const card = screen.getByTestId(`pj-card-${fx.ids.p2.id}`);
    expect(card.textContent).toContain('Draft act two');
    expect(card.textContent).toContain('2.1h logged');
    fireEvent.click(card);
    expect(onSelect).toHaveBeenCalledWith(fx.ids.p2.id);
  });
});

describe('ProjectLandscape', () => {
  it('renders pentagon nodes, switches Y-axis modes, and selects on click', () => {
    const { fx, portfolio } = buildFixturePortfolio();
    const onSelect = vi.fn();

    render(
      createElement(ProjectLandscape, {
        projects: portfolio.projects,
        links: portfolio.links,
        selectedId: null,
        onSelect,
      }),
    );

    const node = screen.getByTestId(`pj-land-node-${fx.ids.p2.id}`);
    fireEvent.mouseEnter(node);
    expect(screen.getByTestId('pj-landscape-strip').textContent).toContain('Draft act two');

    fireEvent.click(screen.getByTestId('pj-land-axis-logged'));
    expect(screen.getByTestId('pj-land-axis-logged').getAttribute('aria-checked')).toBe('true');

    fireEvent.click(node);
    expect(onSelect).toHaveBeenCalledWith(fx.ids.p2.id);
  });
});

describe('ProjectTimeline', () => {
  it('renders project runway bars and undated dock, selecting projects on click', () => {
    const { fx, portfolio } = buildFixturePortfolio();
    const onSelect = vi.fn();

    render(
      createElement(ProjectTimeline, {
        projects: portfolio.projects,
        todayDate: '2026-06-15',
        selectedId: null,
        onSelect,
      }),
    );

    expect(screen.getByTestId('pj-timeline')).toBeTruthy();
    fireEvent.click(screen.getByTestId('pj-tl-scale-year'));
    expect(screen.getByTestId('pj-tl-scale-year').getAttribute('aria-checked')).toBe('true');

    // Click an undated project chip or a bar
    const undatedDock = screen.queryByTestId('pj-tl-undated');
    if (undatedDock) {
      const firstChip = undatedDock.querySelector('button');
      expect(firstChip).toBeTruthy();
      fireEvent.click(firstChip!);
      expect(onSelect).toHaveBeenCalledTimes(1);
    } else {
      fireEvent.click(screen.getByTestId(`pj-tl-bar-${fx.ids.p2.id}`));
      expect(onSelect).toHaveBeenCalledWith(fx.ids.p2.id);
    }
  });
});

describe('ProjectDetailPanel', () => {
  it('edits title, brief, done-when, size, dates, budget, tags, links, milestones, and completion', () => {
    const { fx, portfolio } = buildFixturePortfolio();
    const project = portfolio.byId.get(fx.ids.p2.id)!;
    const commands = mockCommands();
    const onSelectProject = vi.fn();
    const onClose = vi.fn();

    render(
      createElement(ProjectDetailPanel, {
        project,
        portfolio,
        tree: fx.tree,
        todayDate: '2026-06-15',
        commands,
        onSelectProject,
        onClose,
      }),
    );

    // Rename
    const titleInput = screen.getByTestId('pj-detail-title');
    fireEvent.focus(titleInput);
    fireEvent.change(titleInput, { target: { value: 'Draft act two (revised)' } });
    fireEvent.blur(titleInput);
    expect(commands.rename).toHaveBeenCalledWith(project.id, 'Draft act two (revised)');

    // Description
    const descInput = screen.getByTestId('pj-detail-desc');
    fireEvent.focus(descInput);
    fireEvent.change(descInput, { target: { value: 'Focus on pacing and character arc.' } });
    fireEvent.blur(descInput);
    expect(commands.setDescription).toHaveBeenCalledWith(project.id, 'Focus on pacing and character arc.');

    // Done when & size (attributes)
    const doneWhen = screen.getByTestId('pj-detail-done-when');
    fireEvent.focus(doneWhen);
    fireEvent.change(doneWhen, { target: { value: 'All 12 chapters drafted.' } });
    fireEvent.blur(doneWhen);
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(
      project.id,
      expect.objectContaining({ done_when: 'All 12 chapters drafted.' }),
    );

    fireEvent.click(screen.getByTestId('pj-detail-size-L'));
    expect(commands.setNodeAttributes).toHaveBeenLastCalledWith(
      project.id,
      expect.objectContaining({ done_when: 'All 12 chapters drafted.', size: 'L' }),
    );

    // Dates
    fireEvent.change(screen.getByTestId('pj-detail-start'), { target: { value: '2026-06-01' } });
    expect(commands.setDates).toHaveBeenCalledWith(project.id, { startDate: '2026-06-01' });
    fireEvent.change(screen.getByTestId('pj-detail-due'), { target: { value: '2026-08-15' } });
    expect(commands.setDates).toHaveBeenCalledWith(project.id, { dueDate: '2026-08-15' });

    // Budget (hours -> minutes)
    const budget = screen.getByTestId('pj-detail-budget');
    fireEvent.focus(budget);
    fireEvent.change(budget, { target: { value: '12.5' } });
    fireEvent.blur(budget);
    expect(commands.setEstimate).toHaveBeenCalledWith(project.id, 750);

    // Tag
    const tagIn = screen.getByTestId('pj-detail-tag-input');
    fireEvent.change(tagIn, { target: { value: 'Writing' } });
    fireEvent.keyDown(tagIn, { key: 'Enter' });
    expect(commands.setNodeAttributes).toHaveBeenLastCalledWith(
      project.id,
      expect.objectContaining({ tags: ['writing'] }),
    );

    // Link
    fireEvent.click(screen.getByTestId('pj-link-add'));
    fireEvent.change(screen.getByTestId('pj-link-label'), { target: { value: 'Outline doc' } });
    fireEvent.change(screen.getByTestId('pj-link-url'), { target: { value: 'docs.example.com/act2' } });
    fireEvent.click(screen.getByTestId('pj-link-save'));
    expect(commands.setNodeAttributes).toHaveBeenLastCalledWith(
      project.id,
      expect.objectContaining({
        links: [expect.objectContaining({ label: 'Outline doc', url: 'https://docs.example.com/act2' })],
      }),
    );

    // Milestone
    const msIn = screen.getByTestId('pj-ms-new-title');
    fireEvent.change(msIn, { target: { value: 'Midpoint turn' } });
    fireEvent.click(screen.getByTestId('pj-ms-new-submit'));
    expect(commands.createMilestone).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: project.id, title: 'Midpoint turn' }),
    );

    // No manual Complete: the project completes itself once its tasks are all done
    expect(screen.queryByTestId('pj-detail-complete')).toBeNull();
    expect(screen.queryByTestId('pj-detail-reopen')).toBeNull();
    expect(commands.checkOff).not.toHaveBeenCalled();
  });

  it('a project whose tasks are all done is complete, and Reopen stamps reopened_at', () => {
    const { fx, portfolio } = buildFixturePortfolio();
    const project = portfolio.byId.get(fx.ids.p1.id)!;
    expect(project.standing).toBe('done');
    const commands = mockCommands();
    render(
      createElement(ProjectDetailPanel, {
        project,
        portfolio,
        tree: fx.tree,
        todayDate: '2026-06-15',
        commands,
        onSelectProject: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    fireEvent.click(screen.getByTestId('pj-detail-reopen'));
    expect(commands.setNodeAttributes).toHaveBeenCalledWith(
      project.id,
      expect.objectContaining({ reopened_at: expect.any(String) }),
    );
    expect(commands.checkOff).not.toHaveBeenCalled();
  });

  it('a reopened project stays open at 100% until a task is completed after the reopen', () => {
    const fx = roadmapFixture();
    const reopen = (at: string) =>
      buildTreeIndex(
        [...fx.tree.byId.values()].map((n) => (n.id === fx.ids.p1.id ? { ...n, attributes: { ...n.attributes, reopened_at: at } } : n)),
      );
    const later = buildProjectsPortfolio({ tree: reopen('2099-01-01T00:00:00.000Z'), edges: fx.edges, todayDate: '2026-06-15' });
    expect(later.byId.get(fx.ids.p1.id)!.standing).not.toBe('done');
    expect(later.byId.get(fx.ids.p1.id)!.pct).toBe(100);
    const earlier = buildProjectsPortfolio({ tree: reopen('2000-01-01T00:00:00.000Z'), edges: fx.edges, todayDate: '2026-06-15' });
    expect(earlier.byId.get(fx.ids.p1.id)!.standing).toBe('done');
  });
});

/** The fixture with "Draft act two" (tasks estimated at 5h) given an hours budget, strict or not. */
function budgetedPortfolio(budgetMinutes: number, strict: boolean) {
  const fx = roadmapFixture();
  const rows = [...fx.tree.byId.values()].map((n) =>
    n.id === fx.ids.p2.id
      ? { ...n, estimate_minutes: budgetMinutes, attributes: strict ? { ...n.attributes, budget_strict: true } : n.attributes }
      : n,
  );
  const tree = buildTreeIndex(rows);
  const portfolio = buildProjectsPortfolio({ tree, edges: fx.edges, todayDate: '2026-06-15' });
  return { fx, tree, portfolio, project: portfolio.byId.get(fx.ids.p2.id)! };
}

function renderDetail(b: ReturnType<typeof budgetedPortfolio>, commands = mockCommands()) {
  render(
    createElement(ProjectDetailPanel, {
      project: b.project,
      portfolio: b.portfolio,
      tree: b.tree,
      todayDate: '2026-06-15',
      commands,
      onSelectProject: vi.fn(),
      onClose: vi.fn(),
    }),
  );
  return commands;
}

describe('Strict hours budget', () => {
  it('rolls the task estimates and strictness into the project overview', () => {
    expect(estimateOverBudget(240, 300, true)).toBe(60);
    expect(estimateOverBudget(240, 300, false)).toBe(0);
    expect(estimateOverBudget(null, 300, true)).toBe(0);
    expect(estimateOverBudget(360, 300, true)).toBe(0);
    expect(estimateBudgetPercent(240, 300)).toBe(125);
    expect(estimateBudgetPercent(null, 300)).toBeNull();

    const { project } = budgetedPortfolio(240, true);
    expect(project).toMatchObject({ taskEstimateMinutes: 300, budgetMinutes: 240, budgetStrict: true, overBudgetMinutes: 60 });
  });

  it('shows the task estimate as a share of the budget, and no warning while the budget is loose', () => {
    renderDetail(budgetedPortfolio(240, false));
    expect(screen.getByTestId('pj-detail-budget-estimate').textContent).toBe('5h 0m in task estimates · 125% of budget');
    expect(screen.queryByTestId('pj-detail-budget-warn')).toBeNull();
    expect((screen.getByTestId('pj-detail-budget-strict') as HTMLInputElement).checked).toBe(false);
  });

  it('turns strict on and off through the project attributes', () => {
    const commands = renderDetail(budgetedPortfolio(240, false));
    fireEvent.click(screen.getByTestId('pj-detail-budget-strict'));
    expect(commands.setNodeAttributes).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ budget_strict: true }));
    cleanup();
    const again = renderDetail(budgetedPortfolio(240, true));
    fireEvent.click(screen.getByTestId('pj-detail-budget-strict'));
    expect(again.setNodeAttributes).toHaveBeenLastCalledWith(expect.any(String), expect.not.objectContaining({ budget_strict: true }));
  });

  it('warns when a strict budget is outgrown and matches it to the estimate in one click', () => {
    const b = budgetedPortfolio(240, true);
    const commands = renderDetail(b);
    const warn = screen.getByTestId('pj-detail-budget-warn');
    expect(warn.textContent).toContain('1h 0m over the 4h 0m budget');
    fireEvent.click(screen.getByTestId('pj-detail-budget-match'));
    expect(commands.setEstimate).toHaveBeenCalledWith(b.project.id, 300);
    expect((screen.getByTestId('pj-detail-budget') as HTMLInputElement).value).toBe('5');
  });

  it('marks an outgrown strict budget on the project card', () => {
    const over = budgetedPortfolio(240, true);
    render(
      createElement(ProjectGallery, {
        projects: over.portfolio.projects,
        visions: over.portfolio.visions,
        roadmaps: over.portfolio.roadmaps,
        groupBy: 'none',
        selectedId: null,
        todayDate: '2026-06-15',
        onSelect: vi.fn(),
      }),
    );
    expect(screen.getByTestId(`pj-card-over-budget-${over.project.id}`)).toBeTruthy();
    cleanup();

    const loose = budgetedPortfolio(240, false);
    render(
      createElement(ProjectGallery, {
        projects: loose.portfolio.projects,
        visions: loose.portfolio.visions,
        roadmaps: loose.portfolio.roadmaps,
        groupBy: 'none',
        selectedId: null,
        todayDate: '2026-06-15',
        onSelect: vi.fn(),
      }),
    );
    expect(screen.queryByTestId(`pj-card-over-budget-${loose.project.id}`)).toBeNull();
  });
});

describe('NewProjectDialog', () => {
  it('creates a new project with brief, done-when, size, dates, budget, and tags', () => {
    const { fx, portfolio } = buildFixturePortfolio();
    const onCreate = vi.fn();
    const onClose = vi.fn();

    render(
      createElement(NewProjectDialog, {
        open: true,
        visions: portfolio.visions,
        roadmaps: portfolio.roadmaps,
        defaultRoadmapId: fx.ids.r.id,
        onClose,
        onCreate,
      }),
    );

    fireEvent.change(screen.getByTestId('pj-new-title'), { target: { value: 'Audio edition' } });
    fireEvent.change(screen.getByTestId('pj-new-done-when'), { target: { value: 'Mastered and uploaded.' } });
    fireEvent.change(screen.getByTestId('pj-new-desc'), { target: { value: 'Narrated audiobook release.' } });
    fireEvent.change(screen.getByTestId('pj-new-start'), { target: { value: '2026-07-01' } });
    fireEvent.change(screen.getByTestId('pj-new-due'), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByTestId('pj-new-budget'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('pj-new-size-M'));
    fireEvent.change(screen.getByTestId('pj-new-tags'), { target: { value: 'audio, Launch' } });
    fireEvent.click(screen.getByTestId('pj-new-submit'));

    expect(onCreate).toHaveBeenCalledWith({
      roadmapId: fx.ids.r.id,
      title: 'Audio edition',
      description: 'Narrated audiobook release.',
      startDate: '2026-07-01',
      dueDate: '2026-09-01',
      estimateMinutes: 1200,
      attributes: {
        done_when: 'Mastered and uploaded.',
        size: 'M',
        tags: ['audio', 'launch'],
      },
    });
  });
});
