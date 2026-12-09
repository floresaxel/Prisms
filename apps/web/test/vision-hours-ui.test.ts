// @vitest-environment jsdom
/**
 * Analytics › Hours by vision & project UI: renders cumulative vision totals,
 * project bars, estimated hours overlay toggle (adding dashed overlay + estimated-only
 * projects), and clicking a vision card to filter the bar chart.
 */
import { createElement } from 'react';

import { asEpochMillis } from '@prisms/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { shapeFixture } from './util/shape-fixture';

const { tree, ids } = shapeFixture();

let LOGGED = new Map<string, number>();

vi.mock('@prisms/ui', async () => {
  const actual = await vi.importActual<typeof import('@prisms/ui')>('@prisms/ui');
  return {
    ...actual,
    useProjectLoggedMinutes: () => LOGGED,
  };
});

import { VisionHoursCard } from '../src/components/VisionHoursCard';

// Minimal ResizeObserver polyfill for jsdom
class FakeResizeObserver {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(target: Element) {
    this.cb([{ target, contentRect: { width: 760, height: 248 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  LOGGED = new Map<string, number>([
    [ids.p1.id, 210], // 3h 30m logged (vs 900m = 15h estimated)
    [ids.p2.id, 270], // 4h 30m logged (vs 210m = 3h 30m estimated -> OVER estimate!)
  ]);
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('VisionHoursCard', () => {
  it('shows cumulative logged hours per vision and a bar per logged project', () => {
    render(createElement(VisionHoursCard, { now: asEpochMillis(Date.now()), tree, hydrated: true }));

    // Total across all visions: 210 + 270 = 480m = 8h
    expect(screen.getByTestId('vision-hours-total').textContent).toContain('8h logged');
    expect(screen.getByTestId(`vision-hours-total-${ids.v.id}`).textContent).toBe('8h');
    expect(screen.getByTestId(`vision-hours-total-${ids.empty.id}`).textContent).toBe('0m');

    // Only projects with logged hours appear before overlay is toggled on
    expect(screen.getByTestId(`project-hours-bar-${ids.p1.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-hours-bar-${ids.p2.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`project-hours-bar-${ids.p3.id}`)).toBeNull();
    expect(screen.queryByTestId(`project-hours-estimated-${ids.p1.id}`)).toBeNull();
  });

  it('overlays estimated hours on each project bar when toggled on', () => {
    render(createElement(VisionHoursCard, { now: asEpochMillis(Date.now()), tree, hydrated: true }));

    const toggle = screen.getByTestId('toggle-estimated-overlay');
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    // Overlay legend + estimated bars appear for all estimated projects (including p3 with 0 logged)
    expect(screen.getByTestId('estimated-overlay-legend')).toBeTruthy();
    expect(screen.getByTestId(`project-hours-estimated-${ids.p1.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-hours-estimated-${ids.p2.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-hours-bar-${ids.p3.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-hours-estimated-${ids.p3.id}`)).toBeTruthy();
    expect(screen.getByTestId('vision-hours-total').textContent).toContain('est.');

    // Toggling back off removes estimated overlay
    fireEvent.click(toggle);
    expect(screen.queryByTestId(`project-hours-estimated-${ids.p1.id}`)).toBeNull();
    expect(screen.queryByTestId(`project-hours-bar-${ids.p3.id}`)).toBeNull();
  });

  it('filters the project bar chart when a vision card is clicked and resets cleanly', () => {
    render(createElement(VisionHoursCard, { now: asEpochMillis(Date.now()), tree, hydrated: true }));

    fireEvent.click(screen.getByTestId(`vision-hours-${ids.empty.id}`));
    expect(screen.getByTestId(`vision-hours-${ids.empty.id}`).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('project-hours-empty').textContent).toContain('No logged hours under this vision');

    fireEvent.click(screen.getByTestId('vision-hours-clear-filter'));
    expect(screen.getByTestId(`project-hours-bar-${ids.p1.id}`)).toBeTruthy();
    expect(screen.getByTestId(`project-hours-bar-${ids.p2.id}`)).toBeTruthy();
  });
});
