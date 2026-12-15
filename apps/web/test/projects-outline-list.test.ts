// @vitest-environment jsdom
/**
 * Plan › Projects › Outline and List (moved here from Plan › Roadmap, where they
 * showed one roadmap): every project, as the tree vision → roadmap → outcome →
 * project, and as a table. Both take the portfolio as props, so they render here
 * without a sync runtime.
 */
import { createElement } from 'react';

import { asEpochMillis, buildFactContext, buildTreeIndex, type Node } from '@prisms/core';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectList, ProjectOutline } from '../src/components/ProjectOutlineList';
import { buildProjectsPortfolio } from '../src/projects-model';

import { roadmapFixture } from './util/roadmap-fixture';

const OUTCOMES = [
  { id: 'o-draft', name: 'Draft', statement: 'A full draft exists', measure: '' },
  { id: 'o-cover', name: 'Cover', statement: 'A cover people pick up', measure: '' },
];

/** "Finish the novel" names two outcomes; Research and Draft act two deliver the first. */
function portfolioOf(todayDate = '2026-12-01', patch: (rows: Node[]) => Node[] = (r) => r) {
  const fx = roadmapFixture();
  const { ids } = fx;
  const rows = patch(
    fx.rows.map((r) => {
      if (r.id === ids.r.id) return { ...r, attributes: { outcomes: OUTCOMES } };
      if (r.id === ids.p1.id || r.id === ids.p2.id) return { ...r, attributes: { outcome_id: 'o-draft', size: 'M' } };
      return r;
    }),
  );
  const tree = buildTreeIndex(rows);
  const portfolio = buildProjectsPortfolio({ tree, edges: fx.edges, todayDate, loggedMinutes: new Map([[ids.p2.id, 95]]) });
  // 90 minutes logged on Write ch. 11; status read at noon on 1 Dec
  const facts = {
    ctx: buildFactContext({ nodes: rows, edges: fx.edges }),
    now: asEpochMillis(Date.parse('2026-12-01T12:00:00Z')),
    loggedMinutes: new Map([[ids.t3.id, 90]]),
  };
  return { ids, portfolio, tree, facts };
}

/** The task names a project's dropped-open list shows, in order. */
const taskNames = (projectId: string) =>
  [...screen.getByTestId(`pj-tasks-${projectId}`).querySelectorAll('.px-pj-task-t')].map((b) => b.textContent);

afterEach(cleanup);

describe('Outline', () => {
  /** only names the projects a filter leaves showing. */
  const mount = (only?: (ids: ReturnType<typeof roadmapFixture>['ids']) => readonly Node[]) => {
    const { ids, portfolio, tree, facts } = portfolioOf();
    const onSelect = vi.fn();
    const onOpenRoadmap = vi.fn();
    const keep = only ? new Set(only(ids).map((n) => n.id)) : null;
    const projects = keep ? portfolio.projects.filter((p) => keep.has(p.id)) : portfolio.projects;
    render(
      createElement(ProjectOutline, {
        projects,
        all: portfolio.projects,
        visions: portfolio.visions,
        roadmaps: portfolio.roadmaps,
        nodes: tree,
        todayDate: '2026-12-01',
        facts,
        selectedId: ids.p2.id,
        onSelect,
        onOpenRoadmap,
      }),
    );
    return { ids, onSelect, onOpenRoadmap };
  };

  it('lays every project out under its vision, roadmap and outcome', () => {
    const { ids } = mount();
    expect(screen.getByTestId(`pj-outline-vision-${ids.v.id}`).textContent).toContain('Write a novel');
    expect(screen.getByTestId(`pj-outline-roadmap-${ids.r.id}`).textContent).toContain('7 projects');
    const draft = screen.getByTestId('pj-outline-outcome-o-draft');
    expect(draft.textContent).toContain('Draft');
    expect(draft.textContent).toContain('1/2 done'); // Research is finished, Draft act two is not
    const lane = draft.closest('li')!;
    expect(within(lane).getByTestId(`pj-outline-${ids.p1.id}`)).toBeTruthy();
    expect(within(lane).getByTestId(`pj-outline-${ids.p2.id}`)).toBeTruthy();
    expect(within(lane).queryByTestId(`pj-outline-${ids.p3.id}`)).toBeNull();
  });

  it('shows an outcome nothing delivers, and the projects that deliver no outcome', () => {
    const { ids } = mount();
    const cover = screen.getByTestId('pj-outline-outcome-o-cover');
    expect(cover.textContent).toContain('nothing delivers this');
    expect(cover.className).toContain('--gap');
    const none = screen.getByTestId(`pj-outline-none-${ids.r.id}`).closest('li')!;
    expect(none.textContent).toContain('Not delivering an outcome');
    for (const p of [ids.p3, ids.p4, ids.p5, ids.p6, ids.p7]) expect(within(none).getByTestId(`pj-outline-${p.id}`)).toBeTruthy();
  });

  it('lists a roadmap without outcomes straight under it', () => {
    const { ids } = mount();
    const audience = screen.getByTestId(`pj-outline-roadmap-${ids.r2.id}`).closest('li')!;
    expect(within(audience).getByTestId(`pj-outline-${ids.q.id}`).textContent).toContain('Newsletter');
    expect(within(audience).queryByTestId(/^pj-outline-outcome-/)).toBeNull();
  });

  it('drops a project’s tasks open from its row, and shuts them again', () => {
    const { ids, onSelect } = mount();
    const row = screen.getByTestId(`pj-outline-${ids.p3.id}`);
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId(`pj-tasks-${ids.p3.id}`)).toBeNull();
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    // every task, the milestone's included; open ones first, then the done one
    expect(taskNames(ids.p3.id)).toEqual(['Rewrite opening', 'Fix POV slips', 'Read-through']);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    // a project with no tasks says so
    fireEvent.click(screen.getByTestId(`pj-outline-${ids.p7.id}`));
    expect(screen.getByTestId(`pj-tasks-${ids.p7.id}`).textContent).toContain('No tasks yet');
  });

  it('opens a project’s details from its title only, and a roadmap on Plan › Roadmaps', () => {
    const { ids, onSelect, onOpenRoadmap } = mount();
    expect(screen.getByTestId(`pj-outline-${ids.p2.id}`).className).toContain('--sel');
    fireEvent.click(screen.getByTestId(`pj-title-${ids.p4.id}`));
    expect(onSelect).toHaveBeenCalledWith(ids.p4.id);
    expect(screen.getByTestId(`pj-outline-${ids.p4.id}`).getAttribute('aria-expanded')).toBe('false'); // the title does not also drop it open
    fireEvent.click(screen.getByTestId(`pj-outline-roadmap-${ids.r2.id}`));
    expect(onOpenRoadmap).toHaveBeenCalledWith(ids.r2.id);
  });

  it('under a filter, keeps the counts true and drops what it hides', () => {
    const { ids } = mount((x) => [x.p2]);
    // only Draft act two is shown: its outcome still counts both projects…
    expect(screen.getByTestId('pj-outline-outcome-o-draft').textContent).toContain('1/2 done');
    expect(screen.queryByTestId(`pj-outline-${ids.p1.id}`)).toBeNull();
    // …the other roadmap has nothing to show, and the hidden outcome rows are not called gaps
    expect(screen.queryByTestId(`pj-outline-roadmap-${ids.r2.id}`)).toBeNull();
    expect(screen.queryByTestId(`pj-outline-none-${ids.r.id}`)).toBeNull();
    expect(screen.getByTestId('pj-outline-outcome-o-cover').textContent).toContain('nothing delivers this'); // really nothing does
  });
});


describe('List', () => {
  const mount = (todayDate?: string) => {
    const { ids, portfolio, tree, facts } = portfolioOf(todayDate, (rows) => rows.map((r) => (r.title === 'Research' ? { ...r, due_date: '2026-11-01' } : r)));
    const onSelect = vi.fn();
    render(
      createElement(ProjectList, {
        projects: portfolio.projects,
        byId: portfolio.byId,
        nodes: tree,
        todayDate: todayDate ?? '2026-12-01',
        facts,
        selectedId: ids.p4.id,
        onSelect,
      }),
    );
    return { ids, onSelect };
  };
  const row = (id: string) => screen.getByTestId(`pj-row-${id}`);

  it('gives each project a row: roadmap, outcome, state, progress, what it waits on, size, time', () => {
    const { ids } = mount();
    expect(screen.getAllByTestId(/^pj-row-/)).toHaveLength(8);
    expect(row(ids.p2.id).textContent).toContain('Finish the novel');
    expect(row(ids.p2.id).textContent).toContain('Draft');
    expect(row(ids.p2.id).textContent).toContain('In progress');
    expect(row(ids.p2.id).textContent).toContain('Medium');
    expect(row(ids.p2.id).textContent).toContain('1.6h'); // 95 minutes logged
    expect(row(ids.p1.id).textContent).toContain('Finished');
    expect(row(ids.p4.id).textContent).toContain('Blocked');
    expect(row(ids.p4.id).textContent).toContain('Draft act two, Revise act one');
  });

  it('flags a project that delivers no outcome, only where its roadmap names some', () => {
    const { ids } = mount();
    expect(within(row(ids.p3.id)).getByText('None')).toBeTruthy();
    expect(within(row(ids.q.id)).queryByText('None')).toBeNull(); // Build an audience has no outcomes
  });

  it('marks an open project past due, but not a finished or a future one', () => {
    const { ids } = mount('2026-12-21');
    const due = (id: string, text: string) => within(row(id)).getByText(text);
    expect(due(ids.p2.id, '20 Dec').className).toContain('px-due--past');
    expect(due(ids.p1.id, '1 Nov').className).not.toContain('px-due--past');
    cleanup();
    mount('2026-12-01');
    expect(due(ids.p2.id, '20 Dec').className).not.toContain('px-due--past');
  });

  it('drops a project’s tasks open from its row, by click or by key', () => {
    const { ids, onSelect } = mount();
    expect(row(ids.p4.id).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(row(ids.p2.id));
    expect(row(ids.p2.id).getAttribute('aria-expanded')).toBe('true');
    expect(taskNames(ids.p2.id)).toEqual(['Write ch. 11', 'Pick a title', 'Outline']);
    fireEvent.keyDown(row(ids.p6.id), { key: 'Enter' });
    expect(taskNames(ids.p6.id)).toEqual(['Morning pages']);
    fireEvent.click(row(ids.p2.id));
    expect(row(ids.p2.id).getAttribute('aria-expanded')).toBe('false');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('reads each task’s state, time logged against its estimate, due date, and what it waits on and unlocks', () => {
    const { ids } = mount();
    fireEvent.click(row(ids.p2.id));
    const t = (what: string, id: string) => screen.getByTestId(`pj-task-${what}-${id}`).textContent;
    // Write ch. 11: nothing before it, 90 of 180 minutes logged, unlocks Pick a title and Send manuscript
    expect(t('state', ids.t3.id)).toBe('Ready');
    expect(t('logged', ids.t3.id)).toBe('1.5h / 3h');
    expect(t('links', ids.t3.id)).toBe('Blocks 2'); // Technical words, the default profile
    // Pick a title waits on Write ch. 11; no estimate, nothing logged
    expect(t('state', ids.t4.id)).toBe('Blocked');
    expect(t('logged', ids.t4.id)).toBe('–');
    expect(t('links', ids.t4.id)).toBe('Depends on 1');
    // Outline is done: what it waited on (Harbour visit) is done too, so it waits on nothing
    expect(t('state', ids.t2.id)).toBe('Done');
    expect(t('links', ids.t2.id)).toBe('');
    expect(t('due', ids.t2.id)).toBe('–');
  });

  it('opens a project’s details from its title text only', () => {
    const { ids, onSelect } = mount();
    fireEvent.click(screen.getByTestId(`pj-title-${ids.p2.id}`));
    expect(onSelect).toHaveBeenCalledWith(ids.p2.id);
    expect(row(ids.p2.id).getAttribute('aria-expanded')).toBe('false');
  });
});
