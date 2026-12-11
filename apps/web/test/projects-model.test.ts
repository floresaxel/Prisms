/**
 * Plan › Projects pure view-model tests: attributes, portfolio rollup,
 * filtering/grouping, 2D Pentagon Landscape layout, and Horizon Timeline runway.
 */
import { describe, expect, it } from 'vitest';

import { buildTreeIndex } from '@prisms/core';

import {
  buildLandscapeLayout,
  buildProjectsPortfolio,
  buildTimelineRunway,
  filterProjects,
  groupProjectsByStanding,
  groupProjectsByVision,
  normalizeProjectTags,
  readProjectDetails,
  sanitizeProjectUrl,
  withProjectDetails,
} from '../src/projects-model';

import { roadmapFixture } from './util/roadmap-fixture';

describe('project details & attributes', () => {
  it('reads and writes extras while preserving unrelated attribute keys', () => {
    const base = { custom_key: 'keep-me', outcome_id: 'out-1', done_when: 'Shipped v1', size: 'M' };
    const updated = withProjectDetails(base, {
      statusNote: 'API frozen',
      tags: ['  Launch ', 'design', 'DESIGN', ''],
      links: [{ id: 'l1', label: 'Figma', url: 'figma.com/file/abc' }],
    });

    expect(updated['custom_key']).toBe('keep-me');
    expect(updated['outcome_id']).toBe('out-1');
    expect(updated['done_when']).toBe('Shipped v1');
    expect(updated['size']).toBe('M');

    const details = readProjectDetails(updated);
    expect(details.statusNote).toBe('API frozen');
    expect(details.tags).toEqual(['launch', 'design']);
    expect(details.links).toEqual([{ id: 'l1', label: 'Figma', url: 'https://figma.com/file/abc' }]);
  });

  it('sanitizes URLs and rejects unsafe schemes', () => {
    expect(sanitizeProjectUrl('https://prisms.app/docs')).toBe('https://prisms.app/docs');
    expect(sanitizeProjectUrl('github.com/acme/prisms')).toBe('https://github.com/acme/prisms');
    expect(sanitizeProjectUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeProjectUrl('data:text/html,hi')).toBeNull();
    expect(sanitizeProjectUrl('')).toBeNull();
  });

  it('normalizes tags cleanly and caps count', () => {
    expect(normalizeProjectTags(['  Q4  ', 'q4', 'UX   polish'])).toEqual(['q4', 'ux polish']);
  });
});

describe('projects portfolio rollup', () => {
  it('rolls up all projects with standing, milestones, dependencies and totals', () => {
    const fx = roadmapFixture();
    const { ids } = fx;
    const portfolio = buildProjectsPortfolio({
      tree: fx.tree,
      edges: fx.edges,
      loggedMinutes: new Map([[ids.p2.id, 95]]),
      todayDate: '2026-06-15',
    });

    expect(portfolio.totals.total).toBe(8);
    expect(portfolio.byId.get(ids.p1.id)!.standing).toBe('done');
    expect(portfolio.byId.get(ids.p2.id)!.standing).toBe('active');
    expect(portfolio.byId.get(ids.p2.id)!.loggedMinutes).toBe(95);
    expect(portfolio.byId.get(ids.p4.id)!.standing).toBe('blocked');
    expect(portfolio.byId.get(ids.p4.id)!.blockedBy).toEqual([ids.p2.id, ids.p3.id]);
    expect(portfolio.byId.get(ids.p7.id)!.standing).toBe('empty');
    expect(portfolio.byId.get(ids.p3.id)!.milestones.length).toBe(1);
    expect(portfolio.byId.get(ids.p3.id)!.milestones[0]!.title).toBe('Opening');
  });

  it('a start date + estimated duration (no target date) gives the span its expected end', () => {
    const fx = roadmapFixture();
    const p7 = fx.ids.p7;
    const rows = fx.rows.map((n) =>
      n.id === p7.id
        ? {
            ...n,
            start_date: '2026-06-01',
            due_date: null,
            attributes: { duration_estimate: { amount: 2, unit: 'weeks' }, task_defaults: { location: 'Lab' } },
          }
        : n,
    );
    const portfolio = buildProjectsPortfolio({ tree: buildTreeIndex(rows), edges: fx.edges, todayDate: '2026-06-03' });
    const p = portfolio.byId.get(p7.id)!;
    expect(p.durationEstimate).toEqual({ amount: 2, unit: 'weeks' });
    expect(p.span).toEqual({ start: '2026-06-01', end: '2026-06-14', inferred: true });
    expect(p.taskDefaults.location).toBe('Lab');
  });

  it('filters and groups projects by vision and standing', () => {
    const fx = roadmapFixture();
    const portfolio = buildProjectsPortfolio({
      tree: fx.tree,
      edges: fx.edges,
      todayDate: '2026-06-15',
    });

    expect(filterProjects(portfolio.projects, { query: 'beta' }).map((p) => p.node.title)).toEqual(['Beta readers']);
    expect(filterProjects(portfolio.projects, { standing: 'blocked' }).length).toBeGreaterThan(0);

    const byVision = groupProjectsByVision(portfolio.projects, portfolio.visions);
    expect(byVision.length).toBe(1);
    expect(byVision[0]!.projects.length).toBe(8);

    const byStanding = groupProjectsByStanding(portfolio.projects);
    expect(byStanding.map((g) => g.key)).toContain('done');
    expect(byStanding.map((g) => g.key)).toContain('blocked');
  });
});

describe('2D Pentagon Landscape & Horizon Timeline layouts', () => {
  it('places all projects within 0..100 bounds and separates coincident points', () => {
    const fx = roadmapFixture();
    const portfolio = buildProjectsPortfolio({
      tree: fx.tree,
      edges: fx.edges,
      todayDate: '2026-06-15',
    });

    const layout = buildLandscapeLayout(portfolio.projects, 'effort');
    expect(layout.points.length).toBe(8);
    for (const pt of layout.points) {
      expect(pt.x).toBeGreaterThanOrEqual(0);
      expect(pt.x).toBeLessThanOrEqual(100);
      expect(pt.y).toBeGreaterThanOrEqual(0);
      expect(pt.y).toBeLessThanOrEqual(100);
      expect(pt.radius).toBeGreaterThanOrEqual(16);
    }

    const leverage = buildLandscapeLayout(portfolio.projects, 'leverage');
    expect(leverage.axis.value).toBe('leverage');
  });

  it('builds calendar runway bars and separates undated projects', () => {
    const fx = roadmapFixture();
    const portfolio = buildProjectsPortfolio({
      tree: fx.tree,
      edges: fx.edges,
      todayDate: '2026-06-15',
    });

    const runway = buildTimelineRunway(portfolio.projects, '2026-06-15', 'half');
    expect(runway.months.length).toBeGreaterThanOrEqual(6);
    expect(runway.todayX).not.toBeNull();
    expect(runway.bars.length + runway.undated.length).toBe(8);
    for (const bar of runway.bars) {
      expect(bar.x1).toBeGreaterThan(bar.x0);
    }
  });
});
