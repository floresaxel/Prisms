/**
 * Agenda reflow rules. These are the whole of "the page adapts to the shape of
 * the window": where the day rail sits, and how many day columns survive at a
 * given width. Pure by construction — in the app they are fed by a
 * ResizeObserver, which is exactly what a unit test cannot drive.
 *
 * The load-bearing property is the no-horizontal-scroll guarantee: at every
 * width and every view the calendar's columns fit the space it was given.
 */
import { describe, expect, it } from 'vitest';

import {
  AGENDA_VIEWS,
  agendaLayout,
  fitHourPx,
  fitViewportPx,
  GUTTER_W,
  HOUR_PX,
  isAgendaView,
  focusLines,
  itemTextFit,
  MAX_HOUR_PX,
  MIN_DAY_W,
  MIN_HOUR_PX,
  MIN_VIEW_PX,
  NARROW_W,
  RAIL_W,
  STACK_W,
  viewDays,
  viewFromStored,
} from '../src/agenda-layout';

const SPANS = [1, 7];

describe('where the day rail goes', () => {
  it('sits beside the calendar when there is room', () => {
    const l = agendaLayout(1400, 7);
    expect(l).toMatchObject({ stacked: false, side: true, narrow: false, perRow: 7 });
  });

  it('moves under the calendar below the stack width', () => {
    expect(agendaLayout(STACK_W - 1, 7)).toMatchObject({ stacked: true, side: false });
    expect(agendaLayout(STACK_W - 1, 1)).toMatchObject({ stacked: true, side: false });
  });

  it('also stacks when the rail would cost day columns the full width could show', () => {
    // 950px: beside the rail 6 of 7 days fit, underneath it all 7 do
    const l = agendaLayout(950, 7);
    expect(l.stacked).toBe(true);
    expect(l.shownDays).toBe(7);
  });

  it('marks a narrow window', () => {
    expect(agendaLayout(NARROW_W, 7).narrow).toBe(false);
    expect(agendaLayout(NARROW_W - 1, 7).narrow).toBe(true);
  });

  it('assumes the roomy layout before the first measurement', () => {
    expect(agendaLayout(0, 7)).toMatchObject({ stacked: false, side: true, perRow: 7, shownDays: 7, rowCount: 1 });
    expect(agendaLayout(0, 1)).toMatchObject({ stacked: false, side: true, perRow: 1, shownDays: 1 });
  });
});

describe('how many days survive', () => {
  it('shows the whole view when it fits', () => {
    for (const span of SPANS) expect(agendaLayout(1600, span).shownDays).toBe(span);
  });

  it('prefers whichever arrangement shows more days', () => {
    for (let width = 300; width <= 2000; width += 10) {
      for (const span of SPANS) {
        const l = agendaLayout(width, span);
        const beside = Math.min(span, Math.max(1, Math.floor(Math.max(0, width - RAIL_W - GUTTER_W) / MIN_DAY_W)));
        if (!l.stacked) expect(l.perRow).toBe(beside);
      }
    }
  });

  it('sheds columns as the width shrinks, never below one', () => {
    const counts = [1400, 1000, 800, 600, 420, 300, 120].map((w) => agendaLayout(w, 7).shownDays);
    for (let i = 1; i < counts.length; i++) expect(counts[i]!).toBeLessThanOrEqual(counts[i - 1]!);
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(1);
    expect(counts[0]).toBe(7);
  });

  it('never shows more days than asked for, however wide the window', () => {
    for (const span of SPANS) {
      expect(agendaLayout(6000, span).shownDays).toBe(span);
      expect(agendaLayout(6000, span).rowCount).toBe(1);
    }
  });
});

describe('the columns always fit — the no-horizontal-scroll guarantee', () => {
  it('holds at every width and view', () => {
    for (let width = 200; width <= 2000; width += 10) {
      for (const span of SPANS) {
        const l = agendaLayout(width, span);
        const calWidth = (l.stacked ? width : width - RAIL_W) - GUTTER_W;
        expect(l.perRow).toBeGreaterThanOrEqual(1);
        expect(l.perRow).toBeLessThanOrEqual(span);
        if (l.perRow > 1) expect(l.perRow * MIN_DAY_W).toBeLessThanOrEqual(calWidth);
      }
    }
  });
});

describe('the scrolling window onto the day that fits the page in the window', () => {
  const FULL = 24 * HOUR_PX; // the whole day

  it('shows the whole day when there is room for it', () => {
    expect(fitViewportPx(5000, 1, 30, FULL)).toBe(FULL);
  });

  it('shrinks so the sheet ends on screen', () => {
    const px = fitViewportPx(750, 1, 72, FULL);
    expect(px).toBe(678);
    expect(px + 72).toBeLessThanOrEqual(750);
  });

  it('is whole pixels, and never below the readable minimum', () => {
    expect(Number.isInteger(fitViewportPx(613, 1, 30, FULL))).toBe(true);
    expect(fitViewportPx(200, 1, 72, FULL)).toBe(MIN_VIEW_PX);
  });

  it('shows the whole day when nothing was measured', () => {
    expect(fitViewportPx(0, 1, 30, FULL)).toBe(FULL);
    expect(fitViewportPx(Number.NaN, 1, 30, FULL)).toBe(FULL);
  });
});

describe('the hour that puts 16 hours of the day in the window', () => {
  it('is the window over 16, in whole pixels', () => {
    expect(fitHourPx(800)).toBe(50);
    expect(fitHourPx(810)).toBe(50);
    expect(fitHourPx(16 * 44)).toBe(44);
  });

  it('keeps the old height until the window is measured', () => {
    expect(fitHourPx(null)).toBe(HOUR_PX);
    expect(fitHourPx(0)).toBe(HOUR_PX);
  });

  it('never gets so short a half hour loses its line, nor absurdly tall', () => {
    expect(fitHourPx(MIN_VIEW_PX)).toBe(MIN_HOUR_PX); // a tiny window shows fewer hours
    expect(fitHourPx(5000)).toBe(MAX_HOUR_PX);
  });
});

describe('text on a placed item is made small or left out, never cut through', () => {
  it('stacks every row when they all fit', () => {
    expect(itemTextFit(23, 1, false)).toBe('full'); // 8 + one 15px line
    expect(itemTextFit(42, 1, true)).toBe('full'); // + a 17px row of buttons, 2px apart
    expect(itemTextFit(40, 2, false)).toBe('full'); // time and title while resizing
  });

  it('goes to one small line when a full one would be cut', () => {
    expect(itemTextFit(22, 1, false)).toBe('compact');
    expect(itemTextFit(16, 1, false)).toBe('compact'); // the shortest a block is drawn
    expect(itemTextFit(41, 1, true)).toBe('compact');
    expect(itemTextFit(39, 2, false)).toBe('compact');
  });

  it('shows no text when even the small line would not fit', () => {
    expect(itemTextFit(14, 1, false)).toBe('compact'); // 2px border + 12px line, exactly
    expect(itemTextFit(13, 1, false)).toBe('none');
    expect(itemTextFit(0, 1, false)).toBe('none');
  });
});

describe('the views', () => {
  it('offers Day, Next 4, Week and Month', () => {
    expect(AGENDA_VIEWS.map((v) => v.value)).toEqual(['day', '4day', 'week', 'month']);
    expect(AGENDA_VIEWS.map((v) => v.label)).toEqual(['Day', 'Next 4', 'Week', 'Month']);
    expect(viewDays('day')).toBe(1);
    expect(viewDays('4day')).toBe(4);
    expect(viewDays('week')).toBe(7);
  });

  it('lays four days out like the week: beside the rail when wide, fewer when narrow', () => {
    expect(agendaLayout(1300, 4)).toMatchObject({ stacked: false, shownDays: 4 });
    expect(agendaLayout(400, 4)).toMatchObject({ stacked: true, shownDays: 3 });
  });

  it('recognizes only those as valid stored preferences', () => {
    for (const v of AGENDA_VIEWS) expect(isAgendaView(v.value)).toBe(true);
    for (const bad of ['', 'year', '7', null, 7]) expect(isAgendaView(bad)).toBe(false);
  });

  it('reads the old day-span preference once: one day stays a day, the rest open the week', () => {
    expect(viewFromStored(null, '1')).toBe('day');
    for (const span of ['3', '5', '7', '14', null]) expect(viewFromStored(null, span)).toBe('week');
    expect(viewFromStored('month', '1')).toBe('month'); // a view already picked wins
  });
});

describe('the tasks a focus session lists', () => {
  it('are as many as fit, a line each, the last line saying how many more there are', () => {
    expect(focusLines(56, 3)).toEqual({ shown: 0, more: 0 }); // title and time, and 16px to spare
    expect(focusLines(57, 3)).toEqual({ shown: 0, more: 3 });
    expect(focusLines(57, 1)).toEqual({ shown: 1, more: 0 });
    expect(focusLines(74, 3)).toEqual({ shown: 1, more: 2 });
    expect(focusLines(91, 3)).toEqual({ shown: 3, more: 0 });
    expect(focusLines(400, 5)).toEqual({ shown: 5, more: 0 });
    expect(focusLines(400, 0)).toEqual({ shown: 0, more: 0 });
  });
});