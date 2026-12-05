// @vitest-environment jsdom
/**
 * Type to capture (Tasks): the capture bar has focus when the screen opens, and a
 * key typed while nothing that takes text has focus goes to it — but never away
 * from another field, a shortcut, a key that types nothing, or an open dialog.
 */
import { cleanup, render } from '@testing-library/react';
import { createElement, useRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { routesToCapture, takesTyping, useTypeToCapture } from '../src/type-to-capture';

function Screen() {
  const bar = useRef<HTMLInputElement>(null);
  useTypeToCapture(bar);
  return createElement(
    'div',
    null,
    createElement('input', { ref: bar, 'data-testid': 'bar', defaultValue: 'Buy' }),
    createElement('input', { 'data-testid': 'rename' }),
    createElement('input', { type: 'checkbox', 'data-testid': 'box' }),
    createElement('button', { 'data-testid': 'tab' }, 'By status'),
    createElement('div', { 'data-testid': 'row' }, 'A row'),
  );
}

const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
/** Press `key` with focus where it is now; true when it would go to the capture bar. */
function press(key: string, init: KeyboardEventInit = {}): boolean {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(e);
  return document.activeElement === $('bar');
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('the capture bar', () => {
  it('has focus when the screen opens, the caret after what is typed already', () => {
    render(createElement(Screen));
    const bar = $('bar') as HTMLInputElement;
    expect(document.activeElement).toBe(bar);
    expect(bar.selectionStart).toBe(3);
  });

  it('takes a letter typed after clicking somewhere that takes no text (a row, a tab, the page)', () => {
    render(createElement(Screen));
    for (const where of ['tab', 'box']) {
      $(where).focus();
      expect(press('k')).toBe(true);
    }
    (document.activeElement as HTMLElement).blur();
    expect(press('É')).toBe(true);
    (document.activeElement as HTMLElement).blur();
    expect(press(' ')).toBe(true); // a space on the page itself
  });

  it('leaves a key typed in another field where it is (renaming a task, a card’s fields)', () => {
    render(createElement(Screen));
    $('rename').focus();
    expect(press('k')).toBe(false);
    expect(document.activeElement).toBe($('rename'));
  });

  it('leaves shortcuts, keys that type nothing, Space on a button, and anything under a dialog', () => {
    render(createElement(Screen));
    $('tab').focus();
    expect(press('c', { ctrlKey: true })).toBe(false);
    expect(press('c', { metaKey: true })).toBe(false);
    expect(press('c', { altKey: true })).toBe(false);
    for (const key of ['Enter', 'Tab', 'Escape', 'ArrowDown', 'Backspace', 'Dead', 'F5']) expect(press(key)).toBe(false);
    expect(press(' ')).toBe(false); // Space presses the button
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true"></div>');
    expect(press('k')).toBe(false);
  });

  it('a key another handler already took is left alone', () => {
    render(createElement(Screen));
    $('tab').focus();
    const e = new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true });
    e.preventDefault();
    expect(routesToCapture(e)).toBe(false);
  });
});

describe('takesTyping', () => {
  it('text fields, text areas, selects and editable regions do; buttons and checkboxes don’t', () => {
    document.body.innerHTML = `
      <input id="t"><input id="s" type="search"><textarea id="a"></textarea><select id="sel"></select>
      <div id="ce" contenteditable="true"><span id="in">x</span></div>
      <div role="listbox"><button id="opt">opt</button></div>
      <input id="cb" type="checkbox"><button id="b">b</button><div id="d"></div>`;
    const yes = ['t', 's', 'a', 'sel', 'in', 'opt'];
    const no = ['cb', 'b', 'd'];
    for (const id of yes) expect(takesTyping(document.getElementById(id)), id).toBe(true);
    for (const id of no) expect(takesTyping(document.getElementById(id)), id).toBe(false);
    expect(takesTyping(null)).toBe(false);
  });
});
