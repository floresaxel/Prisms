import { describe, expect, it } from 'vitest';

import { formatClock, hourOptions, parseClockText, shiftClock } from '../src/clock-format';

describe('formatClock', () => {
  it('writes a stored HH:MM the chosen way', () => {
    expect(formatClock('21:10', '24h')).toBe('21:10');
    expect(formatClock('21:10', '12h')).toBe('9:10 PM');
    expect(formatClock('00:05', '12h')).toBe('12:05 AM');
    expect(formatClock('12:30', '12h')).toBe('12:30 PM');
    expect(formatClock('09:00', '24h')).toBe('09:00');
  });
  it('leaves junk as it came', () => {
    expect(formatClock('soon', '12h')).toBe('soon');
  });
});

describe('parseClockText', () => {
  it('reads 24-hour text', () => {
    expect(parseClockText('21:10')).toBe('21:10');
    expect(parseClockText('2110')).toBe('21:10');
    expect(parseClockText('0:05')).toBe('00:05');
    expect(parseClockText(' 7 ')).toBe('07:00');
  });
  it('reads 12-hour text in any of the usual spellings', () => {
    expect(parseClockText('9:10 PM')).toBe('21:10');
    expect(parseClockText('9:10pm')).toBe('21:10');
    expect(parseClockText('9:10 p.m.')).toBe('21:10');
    expect(parseClockText('910p')).toBe('21:10');
    expect(parseClockText('12:05 am')).toBe('00:05');
    expect(parseClockText('12 pm')).toBe('12:00');
  });
  it('a bare 1–12 hour keeps the given half of the day in a 12-hour field', () => {
    expect(parseClockText('9:10', true)).toBe('21:10');
    expect(parseClockText('9:10', false)).toBe('09:10');
    expect(parseClockText('12:30', false)).toBe('00:30');
    expect(parseClockText('21:10', false)).toBe('21:10'); // past 12 is never ambiguous
    expect(parseClockText('9:10 am', true)).toBe('09:10'); // what was typed wins
  });
  it('refuses what is not a time', () => {
    for (const t of ['', 'soon', '24:00', '9:60', '13 pm', '0 am', '9:1', '123456']) expect(parseClockText(t)).toBeNull();
  });
});

describe('shiftClock', () => {
  it('moves by minutes, wrapping round the day', () => {
    expect(shiftClock('21:10', 1)).toBe('21:11');
    expect(shiftClock('00:00', -1)).toBe('23:59');
    expect(shiftClock('23:59', 1)).toBe('00:00');
  });
});

describe('hourOptions', () => {
  it('makes Intl write the hour the chosen way', () => {
    const at = Date.UTC(2026, 11, 8, 21, 10);
    // newer ICU puts a narrow no-break space before PM
    const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(at).replace(/\s/g, ' ');
    expect(f(hourOptions('24h'))).toBe('21:10');
    expect(f(hourOptions('12h'))).toBe('9:10 PM');
  });
});
