// @vitest-environment jsdom
/**
 * Projects › Archived is offered whenever something is archived — also when that is only
 * the path a roadmap decision did not take, with every roadmap still live — though what it
 * shows is worked out only once it is picked.
 */
import { createElement } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { archivedSubtreeIds, buildFactContext, buildTreeIndex, ROADMAP_ARCHIVED_KEY, type Node, type NodeType } from '@prisms/core';

const node = (id: string, node_type: NodeType, parent_id: string | null, attributes = {}): Node =>
  ({ id, user_id: 'u1', node_type, parent_id, title: id, description: '', sort_order: 'a0', attributes, created_at: '2026-06-01T00:00:00.000Z', updated_at: '2026-06-01T00:00:00.000Z', deleted_at: null, completed_at: null, completion_disposition: null, start_date: null, due_date: null, estimate_minutes: null, habit_id: null }) as unknown as Node;
const { world } = vi.hoisted(() => ({ world: { nodes: [] as unknown[] } }));

vi.mock('@prisms/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/ui')>();
  const none = new Map();
  const commands = new Proxy({}, { get: () => vi.fn(async () => undefined) });
  const nodes = () => world.nodes as Node[];
  const hidden = () => archivedSubtreeIds(nodes());
  return {
    ...actual,
    useNodeTree: () => buildTreeIndex(nodes().filter((n) => !hidden().has(n.id))),
    useFullNodeTree: () => buildTreeIndex(nodes()),
    useArchivedNodeIds: hidden,
    useFactContext: () => buildFactContext({ nodes: nodes() }),
    useDependencyEdges: () => [],
    useCommands: () => commands,
    useIsHydrated: () => true,
    useProjectPriorities: () => none,
    useProjectLoggedMinutes: () => none,
    useTaskLoggedMinutes: () => none,
  };
});
vi.mock('../src/components/RunningDot', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/components/RunningDot')>()), useRunningTaskIds: () => new Set() }));

import { Projects } from '../src/screens/Projects';

beforeEach(() => {
  world.nodes = [node('Work', 'vision', null), node('Plan', 'roadmap', 'Work'), node('Kept', 'project', 'Plan')];
});
afterEach(cleanup);
const mount = () => render(createElement(Projects, { ctx: { userId: 'u1', deviceId: 'web-1' } }));

describe('Projects › Archived', () => {
  it('is offered for the path a decision left out, and shows it', () => {
    world.nodes.push(node('Left out', 'project', 'Plan', { [ROADMAP_ARCHIVED_KEY]: '2026-06-10T00:00:00.000Z' }));
    mount();
    expect(screen.queryByText('Left out')).toBeNull();
    fireEvent.click(screen.getByTestId('pj-filter-standing-archived'));
    expect(screen.getAllByText('Left out').length).toBeGreaterThan(0);
  });

  it('is not offered while nothing is archived', () => {
    mount();
    expect(screen.queryByTestId('pj-filter-standing-archived')).toBeNull();
  });
});
