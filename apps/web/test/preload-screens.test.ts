// @vitest-environment jsdom
/**
 * The other screens' chunks are fetched one per idle moment, each asked for only once
 * the one before it is in, and a tab the pointer or the focus reaches says so at once.
 */
import { createElement } from 'react';

import { Layout } from '@prisms/ui';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { loads } = vi.hoisted(() => ({ loads: [] as string[] }));
vi.mock('../src/screens/MyDay', () => (loads.push('MyDay'), { MyDay: () => null }));
vi.mock('../src/screens/Tasks', () => (loads.push('Tasks'), { Tasks: () => null }));
vi.mock('../src/screens/Agenda', () => (loads.push('Agenda'), { Agenda: () => null }));
vi.mock('../src/screens/Habits', () => (loads.push('Habits'), { Habits: () => null }));
vi.mock('../src/screens/Journal', () => (loads.push('Journal'), { Journal: () => null }));
vi.mock('../src/screens/Vision', () => (loads.push('Vision'), { Vision: () => null }));
vi.mock('../src/screens/Roadmap', () => (loads.push('Roadmap'), { Roadmap: () => null }));
vi.mock('../src/screens/Projects', () => (loads.push('Projects'), { Projects: () => null }));
vi.mock('../src/screens/Analytics', () => (loads.push('Analytics'), { Analytics: () => null }));
vi.mock('../src/screens/Automations', () => (loads.push('Automations'), { Automations: () => null }));
vi.mock('../src/screens/Review', () => (loads.push('Review'), { Review: () => null }));
vi.mock('../src/screens/Settings', () => (loads.push('Settings'), { Settings: () => null }));

let idle: Map<number, () => void>;
let seq = 0;
beforeEach(() => {
  idle = new Map();
  loads.length = 0;
  vi.resetModules();
  vi.stubGlobal('requestIdleCallback', (fn: () => void) => (idle.set(++seq, fn), seq));
  vi.stubGlobal('cancelIdleCallback', (id: number) => idle.delete(id));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});


describe('preloadAllScreens', () => {
  it('fetches one screen per idle moment until all are in', async () => {
    const { isScreenLoaded, preloadAllScreens } = await import('../src/screens');
    preloadAllScreens();
    expect(loads).toEqual([]);
    for (let n = 1; n <= 12; n++) {
      expect(idle.size).toBe(1);
      const last = n === 12;
      const [id, fn] = [...idle][0]!;
      idle.delete(id);
      fn();
      await vi.waitFor(() => expect(loads).toHaveLength(n));
      if (!last) await vi.waitFor(() => expect(idle.size).toBe(1));
    }
    expect(loads[0]).toBe('Tasks');
    expect(new Set(loads).size).toBe(12);
    await vi.waitFor(() => expect(isScreenLoaded('/')).toBe(true));
    expect(idle.size).toBe(0);
  });

  it('skips what is already loaded, and stops when told to', async () => {
    const { isScreenLoaded, loadScreen, preloadAllScreens } = await import('../src/screens');
    await loadScreen('/tasks');
    const stop = preloadAllScreens();
    const [id, fn] = [...idle][0]!;
    idle.delete(id);
    fn();
    await vi.waitFor(() => expect(isScreenLoaded('/agenda')).toBe(true)); // the next in line, not Tasks again
    await vi.waitFor(() => expect(idle.size).toBe(1));
    expect(isScreenLoaded('/projects')).toBe(false);
    stop();
    expect(idle.size).toBe(0);
  });
});

describe('a tab in the sidebar', () => {
  it('says so when the pointer or the focus reaches it, before any click', () => {
    const onIntent = vi.fn();
    const onNavigate = vi.fn();
    render(
      createElement(Layout, {
        groups: [{ label: 'My work', items: [{ key: 'tasks', label: 'Tasks', href: '/tasks', icon: 'list' as const }, { key: 'agenda', label: 'Agenda', href: '/agenda', icon: 'cal' as const }] }],
        active: '/',
        breadcrumb: { section: 'My work', page: 'My Day' },
        onIntent,
        onNavigate,
        children: null,
      }),
    );
    fireEvent.pointerEnter(screen.getByTestId('nav-tasks'));
    expect(onIntent.mock.calls).toEqual([['/tasks']]);
    fireEvent.focus(screen.getByTestId('nav-agenda'));
    expect(onIntent.mock.calls).toEqual([['/tasks'], ['/agenda']]);
    expect(onNavigate).not.toHaveBeenCalled();
  });
});