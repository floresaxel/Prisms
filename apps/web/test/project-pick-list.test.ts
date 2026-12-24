// @vitest-environment jsdom
/**
 * The project picker's rows (the "Complete …" dialog): projects under their visions,
 * milestones under their project, a search that Enter answers, and "+ New project"
 * starting from what was typed.
 */
import { createElement, useState } from 'react';

import { buildTreeIndex, type Node } from '@prisms/core';
import type { PromoteTarget } from '@prisms/ui';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectPicker } from '../src/components/ProjectPicker';
import { bestPick, filterPickGroups, isPickName, projectPickGroups } from '../src/project-pick-groups';

const node = (id: string, node_type: Node['node_type'], title: string, parent_id: string | null, sort_order = 'a0') =>
  ({ id, node_type, title, parent_id, sort_order, attributes: {}, deleted_at: null, completed_at: null }) as unknown as Node;

const tree = buildTreeIndex([
  node('v2', 'vision', 'Personal', null, 'a1'),
  node('v1', 'vision', 'Prisms', null, 'a0'),
  node('r1', 'roadmap', 'Launch road', 'v1'),
  node('r2', 'roadmap', 'Life', 'v2'),
  node('agenda', 'project', 'Agenda Tab', 'r1'),
  node('beta', 'project', 'Beta Test', 'r1'),
  node('m1', 'milestone', 'Invite list', 'beta'),
  node('art', 'project', 'Art', 'r2'),
  node('errands', 'project', 'Errands', 'r2'),
  node('sched', 'project', 'Scheduler', 'r1'),
  node('tasks', 'project', 'Tasks Tab', 'r1'),
]);
const target = (id: string): PromoteTarget => ({ id, title: tree.byId.get(id)!.title, type: tree.byId.get(id)!.node_type as PromoteTarget['type'] });
// A–Z, as usePromoteTargets gives them
const targets = ['agenda', 'art', 'beta', 'errands', 'm1', 'sched', 'tasks'].map(target);
const groups = projectPickGroups(tree, targets);
const ids = (gs: typeof groups) => gs.map((g) => [g.vision?.title ?? null, g.rows.map((r) => r.target.id)]);

describe('projectPickGroups', () => {
  it('puts projects under their visions, in the visions’ order, and a milestone after its project', () => {
    expect(ids(groups)).toEqual([
      ['Prisms', ['agenda', 'beta', 'm1', 'sched', 'tasks']],
      ['Personal', ['art', 'errands']],
    ]);
  });

  it('keeps a milestone whose project is not offered, and puts what has no vision last', () => {
    const stray: PromoteTarget = { id: 'gone', title: 'Stray', type: 'project' };
    expect(ids(projectPickGroups(tree, [stray, target('m1')]))).toEqual([
      ['Prisms', ['m1']],
      [null, ['gone']],
    ]);
  });

  it('narrows to names with every word typed, and Enter takes the one that starts with it', () => {
    expect(ids(filterPickGroups(groups, ' tab '))).toEqual([['Prisms', ['agenda', 'tasks']]]);
    expect(ids(filterPickGroups(groups, 'tab ta'))).toEqual([['Prisms', ['agenda', 'tasks']]]);
    const ta = filterPickGroups(groups, 'ta')[0]!.rows; // Agenda Tab, Beta Test, Tasks Tab
    expect(ta[bestPick(ta, 'ta')]!.target.id).toBe('tasks');
    expect(filterPickGroups(groups, 'nope')).toEqual([]);
    expect(bestPick([], 'nope')).toBe(-1);
    expect(isPickName(groups, ' errands ')).toBe(true);
    expect(isPickName(groups, 'errand')).toBe(false);
  });
});

describe('the picker with rows', () => {
  afterEach(cleanup);

  const create = vi.fn(async () => 'new-id');
  function Host({ offered = targets }: { offered?: PromoteTarget[] }) {
    const [value, setValue] = useState('');
    return createElement(ProjectPicker, {
      targets: offered,
      groups: projectPickGroups(tree, offered),
      value,
      onChange: setValue,
      testId: 'pp',
      variant: 'field',
      newProject: { roadmaps: [{ id: 'r1', title: 'Launch road' }], create },
    });
  }
  const openIt = (offered?: PromoteTarget[]) => {
    render(createElement(Host, { offered }));
    fireEvent.click(screen.getByTestId('pp'));
  };

  it('shows headings and rows, with the keyboard in the search field', () => {
    openIt();
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Project', 'Prisms', 'Personal']);
    expect(screen.getAllByRole('option')).toHaveLength(7);
    expect(document.activeElement).toBe(screen.getByTestId('pp-find'));
  });

  it('finds as you type; Enter picks, and the field names the project and its vision', () => {
    openIt();
    const find = screen.getByTestId('pp-find');
    fireEvent.change(find, { target: { value: 'err' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Errands']);
    fireEvent.keyDown(find, { key: 'Enter' });
    const field = screen.getByTestId('pp');
    expect(field.dataset.value).toBe('errands');
    expect(field.textContent).toBe('ErrandsPersonal');
    expect(document.activeElement).toBe(field);
  });

  it('moves with the arrows, stopping at the ends', () => {
    openIt();
    const find = screen.getByTestId('pp-find');
    fireEvent.keyDown(find, { key: 'ArrowUp' });
    fireEvent.keyDown(find, { key: 'ArrowDown' });
    fireEvent.keyDown(find, { key: 'ArrowDown' });
    expect(find.getAttribute('aria-activedescendant')).toBe(screen.getByTestId('pp-opt-m1').id);
    fireEvent.keyDown(find, { key: 'Enter' });
    expect(screen.getByTestId('pp').dataset.value).toBe('m1');
  });

  it('starts a new project from a name nothing has', async () => {
    openIt();
    const find = screen.getByTestId('pp-find');
    fireEvent.change(find, { target: { value: 'Garden' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByTestId('pp-new-open').textContent).toContain('“Garden”');
    fireEvent.keyDown(find, { key: 'Enter' });
    expect((screen.getByTestId('pp-new-name') as HTMLInputElement).value).toBe('Garden');
    fireEvent.click(screen.getByTestId('pp-new-create'));
    await waitFor(() => expect(create).toHaveBeenCalledWith('Garden', 'r1'));
  });

  it('opens below its field while there is fair room, above only when there is not', () => {
    const real = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 336 });
    try {
      // jsdom's window is 768 px tall
      for (const [top, side, maxHeight] of [[450, 'down', '266px'], [600, 'up', '']] as const) {
        render(createElement(Host, {}));
        const field = screen.getByTestId('pp');
        vi.spyOn(field, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 40, left: 100, right: 500, width: 400, height: 40, x: 100, y: top, toJSON: () => ({}) } as DOMRect);
        fireEvent.click(field);
        const pop = document.querySelector('.px-ppick-pop--rows') as HTMLElement;
        expect([pop.dataset.side, pop.style.maxHeight, pop.style.width]).toEqual([side, maxHeight, '400px']);
        cleanup();
      }
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', real);
    }
  });

  it('a handful of projects has no search field: the rows take the keyboard', () => {
    openIt(targets.slice(0, 3));
    expect(screen.queryByTestId('pp-find')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('listbox'));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'End' });
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' });
    expect(screen.getByTestId('pp').dataset.value).toBe('art');
  });
});
