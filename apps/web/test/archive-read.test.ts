// @vitest-environment jsdom
/**
 * Archived roadmaps in the read layer (graph/archive.ts → PrismsDataProvider):
 * an archived roadmap and everything under it leave `useNodeTree` and the
 * FactContext — so every list, worklist and picker — exactly as a tombstone
 * does, and come back on restore; `useFullNodeTree` still holds them for the
 * archive views. Archiving through an optimistic write (the overlay) is applied
 * incrementally, without a reseed.
 */
import { createElement, Fragment, useState } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const T = '2026-01-01T00:00:00Z';
const node = (id: string, node_type: string, parent_id: string | null, attributes: Record<string, unknown> = {}, sort_order = 'a0'): Row => ({
  id,
  user_id: 'u1',
  node_type,
  parent_id,
  title: id,
  sort_order,
  attributes: JSON.stringify(attributes),
  deleted_at: null,
  created_at: T,
  updated_at: T,
});

// vision v ─┬─ roadmap ra (current) ── project pa ── task ta
//           └─ roadmap rb (archived) ── project pb ── task tb
const NODES: Row[] = [
  node('v', 'vision', null),
  node('ra', 'roadmap', 'v', {}, 'a0'),
  node('rb', 'roadmap', 'v', { archived_at: '2026-12-12T09:00:00.000Z' }, 'a1'),
  node('pa', 'project', 'ra'),
  node('pb', 'project', 'rb'),
  node('ta', 'task', 'pa'),
  node('tb', 'task', 'pb'),
];
const EMPTY: Row[] = [];
let OVERLAY: Row[] = [];
// switching over: ra archived, rb restored — two pending set_attributes writes
const SWITCH: Row[] = [
  { command_id: 'c1', hlc: '000000000001-0000-dev', table_name: 'nodes', row_id: 'ra', op: 'update', fields: JSON.stringify({ attributes: JSON.stringify({ archived_at: '2026-12-12T10:00:00.000Z' }) }), seq: 0 },
  { command_id: 'c2', hlc: '000000000002-0000-dev', table_name: 'nodes', row_id: 'rb', op: 'update', fields: JSON.stringify({ attributes: '{}' }), seq: 1 },
];

// setting pa aside: only what is under it leaves
const ASIDE: Row[] = [
  { command_id: 'c3', hlc: '000000000003-0000-dev', table_name: 'nodes', row_id: 'pa', op: 'update', fields: JSON.stringify({ attributes: JSON.stringify({ aside_at: '2026-12-28T10:00:00.000Z' }) }), seq: 0 },
];

vi.mock('@powersync/react', () => ({
  useQuery: (sql: string) => {
    const data = /overlay_effects/i.test(sql) ? OVERLAY : /from\s+nodes\b/i.test(sql) ? NODES : EMPTY;
    return { data, isLoading: false, isFetching: false };
  },
  useStatus: () => ({ hasSynced: true }),
}));

const h = vi.hoisted(() => ({ seeds: 0 }));
vi.mock('@prisms/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisms/core')>();
  class CountingIndex extends actual.StatusIndex {
    constructor(...args: ConstructorParameters<typeof actual.StatusIndex>) {
      super(...args);
      h.seeds += 1;
    }
  }
  return { ...actual, StatusIndex: CountingIndex };
});

import { PrismsDataProvider, useArchivedNodeIds, useFactContext, useFullNodeTree, useNodeTree } from '@prisms/ui';

const ids = (m: ReadonlyMap<string, unknown>) => [...m.keys()].sort().join(',');

function Screen() {
  const tree = useNodeTree();
  const full = useFullNodeTree();
  const archived = useArchivedNodeIds();
  const ctx = useFactContext();
  return createElement(
    Fragment,
    null,
    createElement('div', { 'data-testid': 'live' }, ids(tree.byId)),
    createElement('div', { 'data-testid': 'full' }, ids(full.byId)),
    createElement('div', { 'data-testid': 'archived' }, [...archived].sort().join(',')),
    createElement('div', { 'data-testid': 'facts' }, ['ta', 'tb'].filter((id) => ctx.node(id)).join(',')),
  );
}
function Harness() {
  const [, force] = useState(0);
  return createElement(
    Fragment,
    null,
    createElement('button', { 'data-testid': 'switch', onClick: () => { OVERLAY = SWITCH; force((x) => x + 1); } }, 'switch'),
    createElement('button', { 'data-testid': 'aside', onClick: () => { OVERLAY = ASIDE; force((x) => x + 1); } }, 'aside'),
    createElement('button', { 'data-testid': 'back', onClick: () => { OVERLAY = []; force((x) => x + 1); } }, 'back'),
    createElement(PrismsDataProvider, null, createElement(Screen)),
  );
}

afterEach(() => {
  cleanup();
  OVERLAY = [];
  h.seeds = 0;
});

describe('archived roadmaps in the read layer', () => {
  it('leaves an archived roadmap and its subtree out of the live tree and the facts, not out of the full tree', () => {
    render(createElement(Harness));
    expect(screen.getByTestId('live').textContent).toBe('pa,ra,ta,v');
    expect(screen.getByTestId('full').textContent).toBe('pa,pb,ra,rb,ta,tb,v');
    expect(screen.getByTestId('archived').textContent).toBe('pb,rb,tb');
    expect(screen.getByTestId('facts').textContent).toBe('ta');
  });

  it('leaves out what is under a project set aside, but not the project, and brings it back', () => {
    render(createElement(Harness));
    fireEvent.click(screen.getByTestId('aside'));
    expect(screen.getByTestId('live').textContent).toBe('pa,ra,v');
    expect(screen.getByTestId('facts').textContent).toBe('');
    expect(screen.getByTestId('full').textContent).toBe('pa,pb,ra,rb,ta,tb,v');
    fireEvent.click(screen.getByTestId('back'));
    expect(screen.getByTestId('live').textContent).toBe('pa,ra,ta,v');
  });

  it('applies a switch made through the overlay incrementally: one roadmap leaves, the other comes back', () => {
    render(createElement(Harness));
    const seeded = h.seeds;
    fireEvent.click(screen.getByTestId('switch'));
    expect(screen.getByTestId('live').textContent).toBe('pb,rb,tb,v');
    expect(screen.getByTestId('archived').textContent).toBe('pa,ra,ta');
    expect(screen.getByTestId('facts').textContent).toBe('tb');
    expect(screen.getByTestId('full').textContent).toBe('pa,pb,ra,rb,ta,tb,v');
    expect(h.seeds).toBe(seeded); // no reseed: the index took the diff
  });
});
