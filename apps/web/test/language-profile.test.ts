// @vitest-environment jsdom
/**
 * Language profiles (Settings › Language): Simple, Savvy (the default)
 * and Scrum name Prisms' things differently, and the project details card, the
 * new-project dialog and the Settings control all follow the one picked.
 */
import { createElement } from 'react';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PrismsCommands } from '@prisms/ui';

import { ProjectDetailPanel } from '../src/components/ProjectDetailPanel';
import { buildProjectsPortfolio } from '../src/projects-model';
import {
  DEFAULT_LANGUAGE_PROFILE,
  LANGUAGE_PROFILE_KEY,
  setLanguageProfilePref,
  termsFor,
  tr,
  LANGUAGE_PROFILES,
  type LanguageProfile,
} from '../src/terms';

import { installMemoryStorage } from './util/memory-storage';
import { roadmapFixture } from './util/roadmap-fixture';

beforeEach(() => {
  installMemoryStorage();
});
afterEach(cleanup);

function renderCard() {
  const fx = roadmapFixture();
  const portfolio = buildProjectsPortfolio({ tree: fx.tree, edges: fx.edges, todayDate: '2026-06-15' });
  const commands = { setNodeAttributes: vi.fn().mockResolvedValue(undefined) } as unknown as PrismsCommands;
  render(
    createElement(ProjectDetailPanel, {
      project: portfolio.byId.get(fx.ids.p2.id)!,
      portfolio,
      tree: fx.tree,
      todayDate: '2026-06-15',
      commands,
      onSelectProject: vi.fn(),
      onClose: vi.fn(),
    }),
  );
}
const navNames = () => [...document.querySelectorAll('[data-testid^="pj-sec-"] > span')].map((s) => s.textContent);

describe('language profiles', () => {
  it('defaults to Technical', () => {
    expect(DEFAULT_LANGUAGE_PROFILE).toBe('technical');
    renderCard();
    expect(navNames()).toEqual([
      'General',
      'Details',
      'Schedule',
      'Hours Budget',
      'Milestones',
      'Dependencies',
      'Task Defaults',
      'Links & Tags',
    ]);
    fireEvent.click(screen.getByTestId('pj-sec-defs'));
    expect(screen.getByText('Location')).toBeTruthy();
  });

  it('keeps the plain words in the Simple profile', () => {
    setLanguageProfilePref('friendly');
    renderCard();
    expect(navNames()).toEqual(['About', 'Brief', 'Dates', 'Hours', 'Milestones', 'Before and after', 'New tasks', 'Links and tags']);
    fireEvent.click(screen.getByTestId('pj-sec-defs'));
    expect(screen.getByText('Place')).toBeTruthy();
  });

  it('speaks Scrum in the Scrum profile, and switches live', () => {
    renderCard();
    act(() => setLanguageProfilePref('scrum'));
    expect(navNames()).toEqual([
      'Overview',
      'Description',
      'Timeline',
      'Capacity',
      'Sprint goals',
      'Dependencies',
      'Story defaults',
      'Links and labels',
    ]);
    expect(screen.getByText('Definition of done')).toBeTruthy();
    expect(screen.getByTestId('pj-detail-meter').textContent).toContain('of 3 stories');
  });

  it('ignores a stored value it does not know', () => {
    localStorage.setItem(LANGUAGE_PROFILE_KEY, 'klingon');
    renderCard();
    expect(navNames()[1]).toBe('Details');
  });

  it('names every thing in every profile', () => {
    for (const p of ['friendly', 'technical', 'scrum'] as LanguageProfile[]) {
      const t = termsFor(p);
      for (const n of [t.vision, t.roadmap, t.project, t.milestone, t.task, t.outcome]) {
        expect(n.one).not.toBe('');
        expect(n.many).not.toBe('');
      }
    }
    expect(termsFor('scrum').project.many).toBe('Epics');
    expect(termsFor('technical').pd.place).toBe('Location');
  });

  it('rewrites the names of things in a sentence, with case and article', () => {
    expect(tr('Add a milestone to this project', 'scrum')).toBe('Add a sprint goal to this epic');
    expect(tr('An outcome for each roadmap', 'scrum')).toBe('A goal for each release plan');
    expect(tr('3 Tasks · 2 projects', 'scrum')).toBe('3 Stories · 2 epics');
    expect(tr('NO TASKS', 'scrum')).toBe('NO STORIES');
    expect(tr('Vision', 'scrum')).toBe('Product vision');
    expect(tr("A task's estimate", 'scrum')).toBe("A story's estimate");
    // whole words only
    expect(tr('Taskbar and projected visionary', 'scrum')).toBe('Taskbar and projected visionary');
    // the other profiles keep the names
    expect(tr('Add a milestone to this project', 'technical')).toBe('Add a milestone to this project');
    expect(tr('Add a milestone to this project', 'friendly')).toBe('Add a milestone to this project');
  });

  it('reads the live profile when none is given', () => {
    expect(tr('New project')).toBe('New project');
    setLanguageProfilePref('scrum');
    expect(tr('New project')).toBe('New epic');
  });

  it('names the profiles Simple, Savvy and Scrum, keeping their stored values', () => {
    expect(LANGUAGE_PROFILES.map((p) => [p.value, p.label])).toEqual([
      ['friendly', 'Simple'],
      ['technical', 'Savvy'],
      ['scrum', 'Scrum'],
    ]);
  });

  it('calls the agenda a calendar and its scheduled tasks events in Simple only', () => {
    expect(tr('Agenda', 'friendly')).toBe('Calendar');
    expect(tr('Open agenda', 'friendly')).toBe('Open calendar');
    expect(tr('The grid a dragged task snaps to on the Agenda.', 'friendly')).toBe('The grid a dragged task snaps to on the Calendar.');
    expect(tr('Task timeblock', 'friendly')).toBe('Event');
    expect(tr('Blocking task timeblock', 'friendly')).toBe('Blocking event');
    expect(tr('Scheduled task · flexible (does not block other items)', 'friendly')).toBe('Event · flexible (does not block other items)');
    expect(tr('All day · scheduled task for the whole day', 'friendly')).toBe('All day · event for the whole day');
    expect(tr('a scheduled task', 'friendly')).toBe('an event');
    expect(tr('2 scheduled tasks', 'friendly')).toBe('2 events');
    // a plain timeblock is not a task: it keeps its name
    expect(tr('Timeblock', 'friendly')).toBe('Timeblock');
    // Savvy and Scrum keep the agenda's words
    expect(tr('Open agenda', 'technical')).toBe('Open agenda');
    expect(tr('Task timeblock', 'technical')).toBe('Task timeblock');
    expect(tr('Task timeblock', 'scrum')).toBe('Story timeblock');
  });
});
