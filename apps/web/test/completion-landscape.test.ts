// @vitest-environment jsdom
/**
 * Analytics › Project completion › Landscape: the model (square-root side axis,
 * the "No estimate" lane, the close-out zone, what is left off) and the view
 * (pentagons, measure switch, vision legend, the close-out list).
 */
import { createElement } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { buildCompletionLandscape, CLOSE_OUT_MINUTES, isCloseOut } from '../src/completion-landscape';
import { CompletionLandscape } from '../src/components/CompletionLandscape';
import { completionOverview, projectProgress, type ProjectProgress } from '../src/project-completion';

import { shapeFixture } from './util/shape-fixture';

afterEach(cleanup);

const { tree, ids } = shapeFixture();
// Draft act two 25% · 12h left (+1 unestimated) · Revise act one 33% · 2.5h · Newsletter 50% · 1h
const draft = projectProgress(tree, ids.p1);
const revise = projectProgress(tree, ids.p2);
const newsletter = projectProgress(tree, ids.p3);
const noEstimate: ProjectProgress = { ...revise, project: { ...revise.project, id: 'no-est', title: 'Unestimated' }, openMinutes: 0, openUnestimated: 2 };
const finished: ProjectProgress = { ...newsletter, project: { ...newsletter.project, id: 'fin', title: 'Finished' }, state: 'done' };
const empty: ProjectProgress = { ...newsletter, project: { ...newsletter.project, id: 'empty', title: 'Empty' }, state: 'empty', tasks: 0 };

describe('buildCompletionLandscape', () => {
  it('places projects by % done and a square-root share of the time left', () => {
    const m = buildCompletionLandscape([draft, revise, newsletter], 'left', new Map());
    expect(m.dots).toHaveLength(3);
    const byId = new Map(m.dots.map((d) => [d.progress.project.id, d]));
    expect(byId.get(ids.p3.id)!.x).toBeCloseTo(0.5, 5);
    expect(m.ceilingMinutes).toBeGreaterThanOrEqual(720);
    expect(byId.get(ids.p3.id)!.y).toBeCloseTo(Math.sqrt(60 / m.ceilingMinutes), 5);
    expect(byId.get(ids.p1.id)!.y!).toBeGreaterThan(byId.get(ids.p2.id)!.y!);
    expect(byId.get(ids.p2.id)!.y!).toBeGreaterThan(byId.get(ids.p3.id)!.y!);
  });

  it('puts a project with nothing estimated in the lane, not at 0m', () => {
    const m = buildCompletionLandscape([draft, noEstimate], 'left', new Map());
    expect(m.hasLane).toBe(true);
    expect(m.dots.find((d) => d.progress.project.id === 'no-est')!.y).toBeNull();
    // on Time logged everything has a value, so there is no lane
    const logged = buildCompletionLandscape([draft, noEstimate], 'logged', new Map([['no-est', 30]]));
    expect(logged.hasLane).toBe(false);
    expect(logged.dots.find((d) => d.progress.project.id === 'no-est')!.minutes).toBe(30);
    expect(logged.closeOutY).toBeNull();
  });

  it('lists the close-out projects, least time left first', () => {
    expect(isCloseOut(newsletter)).toBe(true);
    expect(isCloseOut(revise)).toBe(false); // 33% done
    const nearly: ProjectProgress = { ...draft, project: { ...draft.project, id: 'nearly', title: 'Nearly' }, percent: 90, openMinutes: CLOSE_OUT_MINUTES };
    const m = buildCompletionLandscape([draft, revise, newsletter, nearly], 'left', new Map());
    expect(m.closeOut.map((d) => d.progress.project.id)).toEqual([ids.p3.id, 'nearly']);
    expect(m.closeOutY).toBeGreaterThan(0);
  });

  it('leaves finished and task-less projects off', () => {
    const m = buildCompletionLandscape([draft, finished, empty], 'left', new Map());
    expect(m.dots.map((d) => d.progress.project.id)).toEqual([ids.p1.id]);
    expect(m.leftOff).toBe(2);
  });

  it('keeps its ticks readable: zero and the ceiling, nothing crowded', () => {
    const m = buildCompletionLandscape([draft, revise, newsletter], 'left', new Map());
    expect(m.ticks[0]!.minutes).toBe(0);
    expect(m.ticks[m.ticks.length - 1]!.minutes).toBe(m.ceilingMinutes);
    for (let i = 1; i < m.ticks.length; i++) expect(m.ticks[i]!.y - m.ticks[i - 1]!.y).toBeGreaterThanOrEqual(0.14);
  });
});

describe('CompletionLandscape', () => {
  it('draws a pentagon per unfinished project, reads one out on hover and switches the side axis', () => {
    const overview = completionOverview(tree);
    render(createElement(CompletionLandscape, { overview, tree, loggedMinutes: new Map([[ids.p1.id, 95]]) }));

    for (const p of [ids.p1, ids.p2, ids.p3]) expect(screen.getByTestId(`completion-dot-${p.id}`)).toBeTruthy();
    expect(screen.getByTestId('completion-closeout-zone')).toBeTruthy();
    expect(screen.getByTestId('completion-closeout').textContent).toContain('Newsletter');

    fireEvent.mouseEnter(screen.getByTestId(`completion-dot-${ids.p1.id}`));
    const tip = screen.getByTestId('completion-tip').textContent ?? '';
    expect(tip).toContain('Draft act two');
    expect(tip).toContain('12h + 1 unestimated');
    expect(tip).toContain('1.5h');

    fireEvent.click(screen.getByTestId('completion-measure-logged'));
    expect(screen.getByTestId('completion-measure-logged').getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByTestId('completion-closeout-zone')).toBeNull();
  });

  it('says so when nothing is in progress', () => {
    const overview = { ...completionOverview(tree), groups: [] };
    render(createElement(CompletionLandscape, { overview, tree, loggedMinutes: new Map() }));
    expect(screen.getByTestId('completion-landscape-empty')).toBeTruthy();
  });
});
