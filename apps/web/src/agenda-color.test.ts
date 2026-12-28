import { visionHex } from '@prisms/ui';
import { describe, expect, it } from 'vitest';

import { AGENDA_COLOR_KEY, agendaColorOf, agendaHexOf, blockHexOf, withAgendaColor } from './agenda-color';

describe('agenda colour', () => {
  it('reads a palette colour off the task', () => {
    expect(agendaColorOf({ attributes: { [AGENDA_COLOR_KEY]: 'teal' } })).toBe('teal');
    expect(agendaHexOf({ attributes: { [AGENDA_COLOR_KEY]: 'teal' } })).toBe(visionHex('teal'));
  });

  it('follows the vision when nothing (or nothing valid) is picked', () => {
    expect(agendaColorOf(undefined)).toBeNull();
    expect(agendaColorOf({ attributes: {} })).toBeNull();
    expect(agendaColorOf({ attributes: { [AGENDA_COLOR_KEY]: 'not-a-colour' } })).toBeNull();
    expect(agendaColorOf({ attributes: { [AGENDA_COLOR_KEY]: 'gray' } })).toBeNull(); // the Personal vision's own
    expect(agendaHexOf({ attributes: null })).toBeNull();
  });

  it('sets and clears it, keeping every other key (set_attributes replaces the bag)', () => {
    const bag = { location: 'Office', pinned: true };
    const set = withAgendaColor(bag, 'amber');
    expect(set).toEqual({ location: 'Office', pinned: true, [AGENDA_COLOR_KEY]: 'amber' });
    expect(bag).toEqual({ location: 'Office', pinned: true });
    expect(withAgendaColor(set, null)).toEqual({ location: 'Office', pinned: true });
    expect(withAgendaColor(undefined, 'red')).toEqual({ [AGENDA_COLOR_KEY]: 'red' });
  });
});

describe("an event's own colour", () => {
  it("is the palette colour on the block; none, an unknown one, or a task's or break's block gives null", () => {
    expect(blockHexOf({ blockKind: 'timeblock', color: 'teal' })).toBe(visionHex('teal'));
    expect(blockHexOf({ blockKind: 'timeblock', color: null })).toBeNull();
    expect(blockHexOf({ blockKind: 'timeblock', color: 'plaid' })).toBeNull();
    expect(blockHexOf({ blockKind: 'task', color: 'teal' })).toBeNull();
    expect(blockHexOf({ blockKind: 'break', color: 'teal' })).toBeNull();
  });
});
