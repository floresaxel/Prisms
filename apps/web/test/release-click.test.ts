// @vitest-environment jsdom
/** The click a drag's release fires is ignored, and no other (src/release-click.ts). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ignoreReleaseClick } from '../src/release-click';

let pressed: ReturnType<typeof vi.fn<() => void>>;
let button: HTMLButtonElement;
const fire = (type: string) => button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));

beforeEach(() => {
  vi.useFakeTimers();
  pressed = vi.fn<() => void>();
  button = document.createElement('button');
  button.addEventListener('click', pressed);
  document.body.append(button);
});
afterEach(() => {
  fire('pointerdown'); // ends anything still waiting
  button.remove();
  vi.useRealTimers();
});

it('a drop: its click goes nowhere, the next one counts', () => {
  ignoreReleaseClick(false);
  fire('click');
  expect(pressed).not.toHaveBeenCalled();
  fire('click');
  expect(pressed).toHaveBeenCalledTimes(1);
});

it('a drop that fires no click does not eat a later one (Enter on a button)', () => {
  ignoreReleaseClick(false);
  vi.advanceTimersByTime(100);
  fire('click');
  expect(pressed).toHaveBeenCalledTimes(1);
});

it('Escape with the button still down: waits for the release, however late', () => {
  ignoreReleaseClick(true);
  vi.advanceTimersByTime(5_000);
  fire('pointerup');
  fire('click');
  expect(pressed).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  fire('click');
  expect(pressed).toHaveBeenCalledTimes(1);
});

it('a new press is never ignored', () => {
  ignoreReleaseClick(true);
  fire('pointerdown');
  fire('pointerup');
  fire('click');
  expect(pressed).toHaveBeenCalledTimes(1);
});
