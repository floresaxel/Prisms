// @vitest-environment jsdom
/**
 * Task templates on Plan › Projects: keeping a task as one from its row, adding a
 * task from one (Outline / List and the project card), and the dialog that edits
 * them all. The commands are stood in for; what they write is tested in packages/ui.
 */
import { createElement } from 'react';

import { asEpochMillis, buildFactContext, buildTreeIndex, type Node } from '@prisms/core';
import { readTaskTemplate, taskTemplatesOf, type PrismsCommands } from '@prisms/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectDetailPanel } from '../src/components/ProjectDetailPanel';
import { ProjectList } from '../src/components/ProjectOutlineList';
import { TaskTemplatesDialog, type TemplateTools } from '../src/components/TaskTemplates';
import { buildProjectsPortfolio } from '../src/projects-model';

import { roadmapFixture } from './util/roadmap-fixture';

afterEach(cleanup);

function setup() {
  const fx = roadmapFixture();
  const { ids } = fx;
  const template = (n: number, title: string, extra: Partial<Node> = {}): Node => ({
    ...ids.t3,
    id: `0000000${n}-0000-7000-8000-0000000000ff`,
    node_type: 'template',
    parent_id: null,
    title,
    sort_order: `a${n}`,
    description: '',
    estimate_minutes: null,
    attributes: {},
    ref_number: n,
    ...extra,
  });
  const report = template(1, 'Weekly report', { estimate_minutes: 90, attributes: { task_defaults: { location: 'Desk', steps: ['Draft', 'Send'] } } });
  const invoice = template(2, 'Send invoice');
  const rows = [...fx.rows, invoice, report];
  const tree = buildTreeIndex(rows);
  const portfolio = buildProjectsPortfolio({ tree, edges: fx.edges, todayDate: '2026-12-01', loggedMinutes: new Map() });
  const facts = { ctx: buildFactContext({ nodes: rows, edges: fx.edges }), now: asEpochMillis(Date.parse('2026-12-01T12:00:00Z')), loggedMinutes: new Map<string, number>() };
  const tools = {
    templates: taskTemplatesOf(tree),
    add: vi.fn().mockResolvedValue('new-task'),
    save: vi.fn().mockResolvedValue('saved-template'),
    manage: vi.fn(),
  } satisfies TemplateTools;
  return { ids, tree, portfolio, facts, tools, report, invoice };
}

const flush = () => act(async () => undefined);

describe('List: templates in a project’s tasks', () => {
  const mount = (templating = true) => {
    const s = setup();
    render(
      createElement(ProjectList, {
        projects: s.portfolio.projects,
        byId: s.portfolio.byId,
        nodes: s.tree,
        todayDate: '2026-12-01',
        facts: s.facts,
        templating: templating ? s.tools : undefined,
        selectedId: null,
        onSelect: vi.fn(),
      }),
    );
    const open = (p: Node) => fireEvent.click(screen.getByTestId(`pj-row-${p.id}`));
    return { ...s, open };
  };

  it('keeps a task as a template, then opens that template from the same button', async () => {
    const { ids, tools, open } = mount();
    open(ids.p3);
    const button = () => screen.getByTestId(`pj-task-tpl-${ids.t5.id}`);
    fireEvent.click(button());
    fireEvent.click(button()); // a second press while it saves makes no second template
    await flush();
    expect(tools.save).toHaveBeenCalledTimes(1);
    expect(tools.save).toHaveBeenCalledWith(ids.t5.id);
    fireEvent.click(button());
    expect(tools.save).toHaveBeenCalledTimes(1);
    expect(tools.manage).toHaveBeenCalledWith('saved-template');
  });

  it('adds a task from a template, in an empty project too', async () => {
    const { ids, tools, report, open } = mount();
    open(ids.p7); // no tasks yet
    fireEvent.click(screen.getByTestId(`pj-tpl-add-to-${ids.p7.id}`));
    const pop = screen.getByTestId(`pj-tpl-add-to-${ids.p7.id}-pop`);
    expect([...pop.querySelectorAll('b')].map((b) => b.textContent)).toEqual(['Weekly report', 'Send invoice']);
    expect(within(pop).getByText('T1')).toBeTruthy();
    expect(pop.textContent).toContain('2 steps');
    fireEvent.click(within(pop).getByTestId(`tpl-opt-${report.id}`));
    await flush();
    expect(tools.add).toHaveBeenCalledWith(report.id, ids.p7.id);
    expect(screen.queryByTestId(`pj-tpl-add-to-${ids.p7.id}-pop`)).toBeNull();
  });

  it('has none of it without templating (the archive), and no adding to a finished project', () => {
    const first = mount(false);
    first.open(first.ids.p3);
    expect(screen.queryByTestId(`pj-task-tpl-${first.ids.t5.id}`)).toBeNull();
    expect(screen.queryByTestId(`pj-tpl-add-to-${first.ids.p3.id}`)).toBeNull();
    cleanup();
    const { ids, open } = mount();
    open(ids.p1);
    expect(screen.queryByTestId(`pj-tpl-add-to-${ids.p1.id}`)).toBeNull();
  });
});

describe('project details: the Templates section', () => {
  const mount = (templating: boolean) => {
    const s = setup();
    render(
      createElement(ProjectDetailPanel, {
        project: s.portfolio.byId.get(s.ids.p3.id)!,
        portfolio: s.portfolio,
        tree: s.tree,
        todayDate: '2026-12-01',
        commands: {} as PrismsCommands,
        onSelectProject: vi.fn(),
        onClose: vi.fn(),
        templating: templating ? s.tools : undefined,
      }),
    );
    return s;
  };

  it('adds from a template and keeps one of the project’s tasks as one', async () => {
    const { ids, tools, invoice } = mount(true);
    fireEvent.click(screen.getByTestId('pj-sec-tpl'));
    fireEvent.click(screen.getByTestId(`pj-tpl-add-${invoice.id}`));
    await flush();
    expect(tools.add).toHaveBeenCalledWith(invoice.id, ids.p3.id);
    expect(screen.getByTestId('pj-tpl-note').textContent).toContain('Added “Send invoice”');
    fireEvent.focus(screen.getByTestId('pj-tpl-save'));
    fireEvent.click(screen.getByTestId(`pj-tpl-save-opt-${ids.t5.id}`));
    await flush();
    expect(tools.save).toHaveBeenCalledWith(ids.t5.id);
  });

  it('is not there where templates are not (the roadmap’s project card)', () => {
    mount(false);
    expect(screen.queryByTestId('pj-sec-tpl')).toBeNull();
  });
});

describe('the templates dialog', () => {
  const mount = (over: { startId?: string; none?: boolean } = {}) => {
    const s = setup();
    const commands = {
      rename: vi.fn().mockResolvedValue(undefined),
      setEstimate: vi.fn().mockResolvedValue(undefined),
      setDescription: vi.fn().mockResolvedValue(undefined),
      patchTemplate: vi.fn().mockResolvedValue(undefined),
      createTemplate: vi.fn().mockResolvedValue('made'),
      addFromTemplate: vi.fn().mockResolvedValue('task'),
      softDelete: vi.fn().mockResolvedValue(undefined),
    };
    render(
      createElement(TaskTemplatesDialog, {
        open: true,
        startId: over.startId ?? null,
        templates: over.none ? [] : s.tools.templates,
        projects: s.portfolio.projects.filter((p) => p.standing !== 'done'),
        commands: commands as unknown as PrismsCommands,
        onClose: vi.fn(),
      }),
    );
    return { ...s, commands };
  };
  const type = (id: string, value: string) => {
    const el = screen.getByTestId(id);
    fireEvent.focus(el);
    fireEvent.change(el, { target: { value } });
    fireEvent.blur(el);
  };

  it('edits every field of a template', () => {
    const { report, commands } = mount();
    expect(screen.getByTestId(`tpl-nav-${report.id}`).getAttribute('aria-current')).toBe('page');
    type('tpl-title', ' Monthly report ');
    expect(commands.rename).toHaveBeenCalledWith(report.id, 'Monthly report');
    type('tpl-title', '   '); // a template always has a name
    expect(commands.rename).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId('tpl-title') as HTMLInputElement).value).toBe('Weekly report');
    type('tpl-hours', '2');
    expect(commands.setEstimate).toHaveBeenCalledWith(report.id, 120);
    type('tpl-details', 'Numbers first');
    expect(commands.setDescription).toHaveBeenCalledWith(report.id, 'Numbers first');
    type('tpl-location', 'Office');
    const current = { ...readTaskTemplate(report), estimateMinutes: null };
    expect(commands.patchTemplate.mock.lastCall![1](current)).toEqual({ location: 'Office' });
    fireEvent.change(screen.getByTestId('tpl-step-new'), { target: { value: 'File it' } });
    fireEvent.click(screen.getByTestId('tpl-step-add'));
    expect(commands.patchTemplate.mock.lastCall![1](current)).toEqual({ steps: ['Draft', 'Send', 'File it'] });
  });

  it('opens on the one asked for, adds it to a project, and deletes it after asking', async () => {
    const { ids, invoice, report, commands } = mount({ startId: setup().invoice.id });
    expect(screen.getByTestId(`tpl-form-${invoice.id}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId('tpl-add-btn')); // its search takes the focus and lists them
    expect(screen.queryByTestId(`tpl-add-to-opt-${ids.p1.id}`)).toBeNull(); // finished
    fireEvent.click(screen.getByTestId(`tpl-add-to-opt-${ids.p3.id}`));
    await flush();
    expect(commands.addFromTemplate).toHaveBeenCalledWith(invoice.id, ids.p3.id);
    expect(screen.getByTestId('tpl-added').textContent).toContain(ids.p3.title);
    fireEvent.click(screen.getByTestId('tpl-delete'));
    expect(commands.softDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('tpl-delete-confirm'));
    expect(commands.softDelete).toHaveBeenCalledWith(invoice.id);
    expect(screen.getByTestId(`tpl-form-${report.id}`)).toBeTruthy();
  });

  it('starts with a new one when there are none, and saves nothing without a name', async () => {
    const { commands } = mount({ none: true });
    fireEvent.change(screen.getByTestId('tpl-new-title'), { target: { value: '   ' } });
    fireEvent.submit(screen.getByTestId('tpl-new-form'));
    expect(commands.createTemplate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('tpl-new-title'), { target: { value: ' Standup ' } });
    fireEvent.submit(screen.getByTestId('tpl-new-form'));
    await flush();
    expect(commands.createTemplate).toHaveBeenCalledWith({ title: 'Standup' });
  });
});
