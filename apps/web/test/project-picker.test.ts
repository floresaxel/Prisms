// @vitest-environment jsdom
/**
 * The project dropdown (capture bar, Inbox rows): scrolling its own list keeps it
 * open, however far; the page moving, or a click elsewhere, closes it.
 */
import { createElement } from 'react';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ProjectPicker } from '../src/components/ProjectPicker';

const targets = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, title: `Project ${i}`, type: 'project' as const }));

function open() {
  render(
    createElement(
      'div',
      null,
      createElement('div', { 'data-testid': 'page' }),
      createElement(ProjectPicker, { targets, value: '', onChange: () => undefined, testId: 'pp', noneLabel: 'Inbox — assign later' }),
    ),
  );
  fireEvent.click(screen.getByTestId('pp'));
  return screen.getByRole('listbox');
}

afterEach(cleanup);

describe('the project dropdown', () => {
  it('stays open while its own list scrolls, down to the bottom and back up', () => {
    const list = open();
    for (const top of [40, 400, 10_000, 200, 0]) {
      list.scrollTop = top;
      fireEvent.scroll(list);
      expect(screen.queryByRole('listbox')).not.toBeNull();
    }
    // …and scrolling one of the options' own descendants counts the same
    fireEvent.scroll(screen.getByTestId('pp-opt-p3'));
    expect(screen.queryByRole('listbox')).not.toBeNull();
  });

  it('closes when the page scrolls', () => {
    open();
    fireEvent.scroll(screen.getByTestId('page'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes on a click outside, and on Escape', () => {
    open();
    fireEvent.pointerDown(screen.getByTestId('page'));
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(screen.getByTestId('pp'));
    expect(screen.queryByRole('listbox')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
