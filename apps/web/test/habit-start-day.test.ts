// @vitest-environment jsdom
/**
 * The day a habit began, in the New habit dialog and the habit's sheet: reads as
 * text, takes whole days up to today, and says what a later day would leave behind.
 */
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StartDay, startText } from '../src/components/HabitControls';
import { leftBehind } from '../src/habit-board';

const TODAY = '2026-12-30';

describe('leftBehind', () => {
  it('counts the check-offs from the old first day up to the new one, that day itself kept', () => {
    const days = ['2026-12-01', '2026-12-10', '2026-12-11', '2026-12-20'];
    expect(leftBehind(days, '2026-12-05', '2026-12-20')).toEqual(['2026-12-10', '2026-12-11']);
    expect(leftBehind(days, '2026-12-05', '2026-12-10')).toEqual([]);
    expect(leftBehind(days, '2026-12-20', '2026-12-05')).toEqual([]); // moved back: nothing is lost
  });
});

describe('startText', () => {
  it('says today, and names the year only when it is another one', () => {
    expect(startText(TODAY, TODAY)).toBe('Today');
    expect(startText('2026-12-01', TODAY)).toMatch(/Dec/);
    expect(startText('2026-12-01', TODAY)).not.toMatch(/2026/);
    expect(startText('2025-12-01', TODAY)).toMatch(/2025/);
  });
});

describe('StartDay', () => {
  let box: HTMLDivElement;
  let root: Root;
  const onChange = vi.fn();
  /** The caller keeps the day, as the dialog does. */
  function Host({ start }: { start: string }) {
    const [value, setValue] = useState(start);
    return createElement(StartDay, { value, today: TODAY, testId: 'start', onChange: (d: string) => { onChange(d); setValue(d); } });
  }
  const input = () => box.querySelector<HTMLInputElement>('[data-testid="start"]')!;
  const type = (v: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), v);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    onChange.mockReset();
    box = document.body.appendChild(document.createElement('div'));
    root = createRoot(box);
    act(() => root.render(createElement(Host, { start: TODAY })));
  });
  afterEach(() => {
    act(() => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  });

  it('reads "Today" at rest and takes an earlier day as it is picked', () => {
    expect(box.textContent).toBe('Today');
    expect(input().max).toBe(TODAY);
    type('2026-12-01');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('2026-12-01');
    expect(box.textContent).toMatch(/Dec/);
  });

  it('a day still to come, or a year half typed, is never taken and snaps back', () => {
    for (const v of ['2026-12-31', '0202-12-01', '']) type(v);
    expect(onChange).not.toHaveBeenCalled();
    act(() => {
      input().focus();
      input().blur();
    });
    expect(input().value).toBe(TODAY);
  });
});
