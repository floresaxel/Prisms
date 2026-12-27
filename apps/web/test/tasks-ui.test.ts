// @vitest-environment jsdom
/**
 * UI tests around the task lists:
 * 1. Dynamic viewport height on ScrollRows (`maxHeightPx` + `fillHeight`).
 * 2. CompleteInboxDialog immediate close before async checkOff + sound priming.
 * (The Tasks screen's own rows and groups are in tasks-line.test.ts.)
 */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Node } from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';

import { CompleteInboxDialog } from '../src/components/CompleteInbox';
import { ScrollRows } from '../src/components/ScrollRows';
import { shapeFixture } from './util/shape-fixture';

const soundMocks = vi.hoisted(() => ({
  primeCompleteSound: vi.fn(),
  playCompleteSound: vi.fn(),
  playReopenSound: vi.fn(),
}));

vi.mock('../src/complete-sound', () => ({
  primeCompleteSound: soundMocks.primeCompleteSound,
  playCompleteSound: soundMocks.playCompleteSound,
  playReopenSound: soundMocks.playReopenSound,
  DING_RING_S: 0.68,
  RISE_PEAK_S: 0.09,
  RISE_RING_S: 0.34,
}));

// the complete dialog lists projects under their visions, which it reads from the tree
vi.mock('@prisms/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@prisms/ui')>()),
  useNodeTree: () => ({ byId: new Map(), childrenByParent: new Map() }),
}));

const { ids } = shapeFixture();
const inboxAct: Node = {
  ...ids.t2,
  id: 'act-1',
  node_type: 'activity',
  parent_id: null,
  title: 'Call dentist',
  sort_order: 'a0',
};
function mockCommands() {
  return {
    promoteActivity: vi.fn(async () => undefined),
    moveNode: vi.fn(async () => undefined),
    checkOff: vi.fn(async () => undefined),
    setNodeAttributes: vi.fn(async () => undefined),
  } as unknown as PrismsCommands & {
    promoteActivity: ReturnType<typeof vi.fn>;
    moveNode: ReturnType<typeof vi.fn>;
    checkOff: ReturnType<typeof vi.fn>;
    setNodeAttributes: ReturnType<typeof vi.fn>;
  };
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => { map.delete(k); },
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ScrollRows dynamic height fitting', () => {
  it('applies explicit maxHeightPx and fillHeight to the scroll list', () => {
    const { rerender } = render(
      createElement(
        ScrollRows,
        { testId: 'bydate-list', maxHeightPx: 480, fillHeight: true },
        createElement('li', { className: 'px-trow' }, 'Row 1'),
      ),
    );
    const ul = screen.getByTestId('bydate-list');
    expect(ul.style.maxHeight).toBe('480px');
    expect(ul.style.height).toBe('480px');

    rerender(
      createElement(
        ScrollRows,
        { testId: 'bydate-list', maxHeightPx: 320, fillHeight: true },
        createElement('li', { className: 'px-trow' }, 'Row 1'),
      ),
    );
    expect(ul.style.maxHeight).toBe('320px');
    expect(ul.style.height).toBe('320px');
  });
});

describe('CompleteInboxDialog unfocused ding timing', () => {
  it('primes audio and closes immediately before async checkOff resolves', async () => {
    let resolveCheckOff!: () => void;
    const checkOff = vi.fn(
      () => new Promise<void>((res) => { resolveCheckOff = res; }),
    );
    const commands = { ...mockCommands(), checkOff } as unknown as PrismsCommands;
    const onClose = vi.fn();

    render(
      createElement(CompleteInboxDialog, {
        activity: inboxAct,
        targets: [],
        newProject: undefined,
        commands,
        onClose,
      }),
    );

    fireEvent.click(screen.getByTestId('inbox-complete-unfocused'));

    // Dialog closes and primes sound synchronously on click — never stalled behind checkOff
    expect(soundMocks.primeCompleteSound).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(checkOff).toHaveBeenCalledWith(inboxAct.id);

    await act(async () => {
      resolveCheckOff();
    });
  });
});
