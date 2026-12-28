import { describe, expect, it } from 'vitest';

import { fitTab, placeTab } from '../src/components/topbar-tab';

// a 1000px bar, 20px padding each side; a 200px tab; 16px kept clear; the page title ends at 100
const bar = { start: 20, end: 980, tab: 200, gap: 16, leftMin: 100 };

describe('placeTab', () => {
  it('sits in the middle when both sides have room', () => {
    const { x, leftMax } = placeTab({ ...bar, leftEnd: 200, rightStart: 800 });
    expect(x).toBe(400); // (20 + 980) / 2 - 100
    expect(leftMax).toBe(400 - 16 - 20);
  });

  it('centres on the bar’s own middle when the paddings differ', () => {
    const { x } = placeTab({ ...bar, start: 20, end: 988, middle: 500, leftEnd: 200, rightStart: 800 });
    expect(x).toBe(400); // 500 - 100, not (20 + 988) / 2 - 100
  });

  it('moves right, clear of a long title row', () => {
    const { x } = placeTab({ ...bar, leftEnd: 450, rightStart: 800 });
    expect(x).toBe(466);
  });

  it('moves left, clear of wide controls', () => {
    const { x } = placeTab({ ...bar, leftEnd: 200, rightStart: 560 });
    expect(x).toBe(560 - 16 - 200);
  });

  it('keeps clear of the controls when there is no room, and the title row’s information gives way', () => {
    const { x, leftMax } = placeTab({ ...bar, leftEnd: 500, rightStart: 600 });
    expect(x).toBe(600 - 16 - 200);
    expect(leftMax).toBe(x - 16 - 20); // the information is cut short of the tab
  });

  it('never covers the page’s title, even with no room at all', () => {
    const { x, leftMax } = placeTab({ ...bar, leftEnd: 150, rightStart: 200 });
    expect(x).toBe(100 + 16);
    expect(leftMax).toBe(100 - 20);
  });
});

describe('fitTab', () => {
  const parts = { natural: 360, task: 180, stopSaving: 60 };

  it('keeps everything when the tab fits', () => {
    expect(fitTab({ ...parts, room: 400 })).toEqual({ taskMax: null, tight: false, width: 360 });
  });

  it('shortens the task’s name first, by just what is missing', () => {
    expect(fitTab({ ...parts, room: 300 })).toEqual({ taskMax: 120, tight: false, width: 300 });
  });

  it('drops the name rather than leaving a letter of it', () => {
    const left = (room: number) => fitTab({ ...parts, room }).taskMax;
    const none = 360 - parts.task; // the width with the whole name gone
    expect(left(none + 30)).toBe(30);
    expect(fitTab({ ...parts, room: none + 29 })).toMatchObject({ taskMax: 0, tight: true });
  });

  it('then drops the name and shows Clock out as its icon', () => {
    expect(fitTab({ ...parts, room: 150 })).toEqual({ taskMax: 0, tight: true, width: 120 });
  });
});
