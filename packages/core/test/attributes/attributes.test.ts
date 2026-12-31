/**
 * What visions, roadmaps, projects and tasks keep in `attributes`. The apps and the
 * MCP tools read and write these bags through the same functions, so three things hold
 * for each: what is malformed reads as unset, a write keeps every key it does not know,
 * and a field set back to blank leaves no key behind.
 */
import { describe, expect, it } from 'vitest';

import { PROJECT_SIZES, readCritical, readExtras, readOutcomes, withCritical, withExtras, withOutcomes } from '../../src/attributes/outcomes';
import {
  applyTaskDefaults,
  DURATION_MAX,
  durationEndDate,
  EMPTY_TASK_DEFAULTS,
  formatDuration,
  hasTaskDefaults,
  isDurationAmount,
  readBudgetStrict,
  readDurationEstimate,
  readTaskDefaults,
  TASK_DEFAULT_LIMITS,
  withBudgetStrict,
  withDurationEstimate,
  withTaskDefaults,
} from '../../src/attributes/project-defaults';
import { normalizeProjectTags, readProjectDetails, sanitizeProjectUrl, withProjectDetails } from '../../src/attributes/project-details';
import { pickedDayOf, readTaskDetails, withPickedDay, withTaskDetails } from '../../src/attributes/task';
import { readTaskTemplate, taskTemplatesOf } from '../../src/attributes/task-templates';
import { firstFreeVisionColor, formatHorizon, isHorizonAmount, PERSONAL_VISION_HEX, readVisionHorizon, VISION_COLORS, VISION_PALETTE, visionColorOf, visionHex } from '../../src/attributes/vision';
import { buildTreeIndex } from '../../src/graph/tree';
import { idOf, makeNode } from '../helpers/fixtures';

/** Things that are no attributes bag at all. */
const NOT_A_BAG = [undefined, null, 'text', 7];

describe('outcomes of a roadmap', () => {
  it('come back as they were written, beside what else is in the bag', () => {
    const outcomes = [
      { id: 'a', name: 'Off gas', statement: 'No gas meter', measure: 'The meter is gone', x: 10, y: 20, critical: true },
      { id: 'b', name: 'Warm', statement: '', measure: '', visionId: 'v2' },
    ];
    const bag = withOutcomes({ kept: 1 }, outcomes);
    expect(bag['kept']).toBe(1);
    expect(readOutcomes(bag)).toEqual(outcomes);
  });

  it('drop what is malformed, a second one of the same id, and half a position', () => {
    for (const bag of [...NOT_A_BAG, { outcomes: 'none' }]) expect(readOutcomes(bag)).toEqual([]);
    const read = readOutcomes({ outcomes: [null, 'x', { name: 'no id' }, { id: 'a', name: 5, x: 3, critical: 'yes', vision_id: 9 }, { id: 'a', name: 'again' }, { id: 'b', name: 'B', x: Infinity, y: 2 }] });
    expect(read).toEqual([{ id: 'a', name: '', statement: '', measure: '' }, { id: 'b', name: 'B', statement: '', measure: '' }]);
    expect(readOutcomes({ outcomes: Array.from({ length: 40 }, (_, i) => ({ id: `o${i}` })) })).toHaveLength(24);
  });

  it('a position is kept in whole pixels', () => {
    expect(readOutcomes(withOutcomes({}, [{ id: 'a', name: '', statement: '', measure: '', x: 1.6, y: 2.4 }]))[0]).toMatchObject({ x: 2, y: 2 });
  });
});

describe('what a project does toward it', () => {
  it('its outcome, done when and size; blank takes the key away', () => {
    const bag = withExtras({ kept: 1 }, { outcomeId: 'a', doneWhen: 'We cook in it', size: 'M' });
    expect(readExtras(bag)).toEqual({ outcomeId: 'a', doneWhen: 'We cook in it', size: 'M' });
    expect(withExtras(bag, { doneWhen: 'Done' })).toMatchObject({ kept: 1, outcome_id: 'a', done_when: 'Done', size: 'M' });
    expect(withExtras(bag, { outcomeId: null, doneWhen: '', size: null })).toEqual({ kept: 1 });
    for (const x of NOT_A_BAG) expect(readExtras(x)).toEqual({ outcomeId: null, doneWhen: '', size: null });
    expect(readExtras({ size: 'XL' }).size).toBeNull();
    expect(PROJECT_SIZES.map((s) => s.value)).toEqual(['S', 'M', 'L']);
  });

  it('its critical flag is on only for true', () => {
    expect(readCritical(withCritical({ kept: 1 }, true))).toBe(true);
    expect(withCritical({ kept: 1, critical: true }, false)).toEqual({ kept: 1 });
    for (const x of [...NOT_A_BAG, { critical: 1 }]) expect(readCritical(x)).toBe(false);
  });
});

describe('project details', () => {
  it('tags are trimmed, lowercase, once each, and at most twelve', () => {
    expect(normalizeProjectTags(['  Home ', 'home', '', 'Big   Kitchen'])).toEqual(['home', 'big kitchen']);
    expect(normalizeProjectTags(Array.from({ length: 20 }, (_, i) => `t${i}`))).toHaveLength(12);
  });

  it('only web addresses are links: a bare host gets https, a script gets nothing', () => {
    expect(sanitizeProjectUrl('example.com/plans')).toBe('https://example.com/plans');
    expect(sanitizeProjectUrl(' http://example.com ')).toBe('http://example.com/');
    for (const bad of ['', '   ', 'javascript:alert(1)', 'ftp://example.com', 'not a link', 'https://', 'mailto:a@b.co']) expect(sanitizeProjectUrl(bad), bad).toBeNull();
  });

  it('come back as they were written; blank takes the key away', () => {
    const links = [{ id: 'l1', label: 'Plans', url: 'https://example.com/plans' }];
    const bag = withProjectDetails({ kept: 1 }, { statusNote: ' Measuring ', why: 'We eat there', tags: ['Home'], links, size: 'L' });
    expect(readProjectDetails(bag)).toEqual({ outcomeId: null, doneWhen: '', size: 'L', statusNote: 'Measuring', why: 'We eat there', tags: ['home'], links });
    expect(withProjectDetails(bag, { statusNote: '', why: ' ', tags: [], links: [], size: null })).toEqual({ kept: 1 });
    // an unsafe link is not stored, and one without a label is named after its site
    expect(readProjectDetails(withProjectDetails({}, { links: [{ id: 'a', label: ' ', url: 'https://www.example.com/x' }, { id: 'b', label: 'Bad', url: 'javascript:1' }] })).links).toEqual([{ id: 'a', label: 'example.com', url: 'https://www.example.com/x' }]);
  });

  it('read what older or damaged bags hold', () => {
    for (const x of NOT_A_BAG) expect(readProjectDetails(x)).toMatchObject({ statusNote: '', why: '', tags: [], links: [] });
    const { tags, links } = readProjectDetails({ tags: ['Ok', 5], links: [null, { url: 'nope' }, { url: 'example.com' }, { id: 'x', label: 'One', url: 'a.co' }, { id: 'x', label: 'Two', url: 'b.co' }] });
    expect(tags).toEqual(['ok']);
    expect(links.map((l) => [l.id, l.label])).toEqual([['lnk-2', 'example.com'], ['x', 'One'], ['x-4', 'Two']]);
  });
});

describe('task defaults of a project', () => {
  it('come back as they were written; blank fields and then the whole key go', () => {
    const bag = withTaskDefaults({ kept: 1 }, { estimateMinutes: 45, location: ' Studio ', description: 'Notes\n', steps: [' Draft ', '', 'Send  it'] });
    expect(readTaskDefaults(bag)).toEqual({ estimateMinutes: 45, location: 'Studio', description: 'Notes', steps: ['Draft', 'Send it'] });
    expect(hasTaskDefaults(readTaskDefaults(bag))).toBe(true);
    const cleared = withTaskDefaults(bag, { estimateMinutes: null, location: '', description: ' ', steps: [] });
    expect(cleared).toEqual({ kept: 1 });
    expect(hasTaskDefaults(readTaskDefaults(cleared))).toBe(false);
  });

  it('read damaged values as "per task", and keep to the limits', () => {
    for (const x of [...NOT_A_BAG, { task_defaults: [] }]) expect(readTaskDefaults(x)).toEqual(EMPTY_TASK_DEFAULTS);
    expect(readTaskDefaults({ task_defaults: { estimate_minutes: 'x', description: 1, location: 2, steps: 'a' } })).toEqual(EMPTY_TASK_DEFAULTS);
    expect(readTaskDefaults({ task_defaults: { estimate_minutes: TASK_DEFAULT_LIMITS.estimateMinutes + 1 } }).estimateMinutes).toBeNull();
    expect(readTaskDefaults({ task_defaults: { steps: [4, ...Array.from({ length: 150 }, (_, i) => `s${i}`)] } }).steps).toHaveLength(TASK_DEFAULT_LIMITS.steps);
  });

  it('fill only what a new task was not given', () => {
    const defaults = { estimateMinutes: 60, description: 'How', location: 'Office', steps: ['A'] };
    expect(applyTaskDefaults(defaults, {})).toEqual({ estimateMinutes: 60, description: 'How', attributes: { location: 'Office' }, steps: ['A'] });
    expect(applyTaskDefaults(defaults, { estimateMinutes: 5, description: 'Mine', attributes: { location: 'Home' } })).toEqual({ estimateMinutes: 5, description: 'Mine', attributes: { location: 'Home' }, steps: ['A'] });
    expect(applyTaskDefaults(EMPTY_TASK_DEFAULTS, { estimateMinutes: 0, description: ' ' })).toEqual({ steps: [] });
  });
});

describe('budget and duration of a project', () => {
  it('a strict budget is on only for true', () => {
    expect(readBudgetStrict(withBudgetStrict({ kept: 1 }, true))).toBe(true);
    expect(withBudgetStrict({ kept: 1, budget_strict: true }, false)).toEqual({ kept: 1 });
    for (const x of [...NOT_A_BAG, { budget_strict: 'yes' }]) expect(readBudgetStrict(x)).toBe(false);
  });

  it('an estimated duration is a whole amount of a known unit, or none', () => {
    const bag = withDurationEstimate({ kept: 1 }, { amount: 6, unit: 'weeks' });
    expect(readDurationEstimate(bag)).toEqual({ amount: 6, unit: 'weeks' });
    expect(withDurationEstimate(bag, null)).toEqual({ kept: 1 });
    expect(withDurationEstimate(bag, { amount: 1.5, unit: 'weeks' })).toEqual({ kept: 1 });
    for (const d of [undefined, 'long', { amount: 0, unit: 'days' }, { amount: 2, unit: 'fortnights' }, { amount: '2', unit: 'days' }]) expect(readDurationEstimate({ duration_estimate: d })).toBeNull();
    expect([0, 1, DURATION_MAX, DURATION_MAX + 1].map(isDurationAmount)).toEqual([false, true, true, false]);
    expect([formatDuration(null), formatDuration({ amount: 1, unit: 'days' }), formatDuration({ amount: 3, unit: 'months' })]).toEqual(['', '1 day', '3 months']);
  });

  it('ends on the last of its days, the first one counted', () => {
    expect(durationEndDate('2026-12-14', { amount: 1, unit: 'days' })).toBe('2026-12-14');
    expect(durationEndDate('2026-12-14', { amount: 2, unit: 'weeks' })).toBe('2026-12-27');
    expect(durationEndDate('2026-03-15', { amount: 1, unit: 'months' })).toBe('2026-04-14');
    expect(durationEndDate('2028-01-31', { amount: 1, unit: 'months' })).toBe('2028-02-29');
    expect(durationEndDate('soon', { amount: 1, unit: 'days' })).toBeNull();
  });
});

describe('details of a task', () => {
  it('come back as they were written; blank takes the key away', () => {
    const bag = withTaskDetails({ kept: 1 }, { location: ' Desk ', outcomeId: 'a', pinned: true, agendaColor: 'teal' });
    expect(readTaskDetails(bag)).toEqual({ location: 'Desk', outcomeId: 'a', pinned: true, agendaColor: 'teal' });
    expect(withTaskDetails(bag, { pinned: false })).toMatchObject({ location: 'Desk', outcome_id: 'a', agenda_color: 'teal' });
    expect(withTaskDetails(bag, { location: ' ', outcomeId: null, pinned: false, agendaColor: null })).toEqual({ kept: 1 });
  });

  it('read damaged values as unset', () => {
    const unset = { location: '', outcomeId: null, pinned: false, agendaColor: null };
    for (const x of [...NOT_A_BAG, { location: 4, outcome_id: ' ', agenda_color: 'plaid' }]) expect(readTaskDetails(x)).toEqual(unset);
  });
});

describe('task templates', () => {
  it('read a template back, and list the live ones in the order they were made', () => {
    const template = (n: number, sort_order: string, more = {}) => makeNode({ id: idOf(n), node_type: 'template', title: `T${n}`, sort_order, ...more });
    const one = template(1, 'a2', { ref_number: 3, estimate_minutes: 30, description: 'How', attributes: { task_defaults: { location: 'Desk', steps: ['Draft'] } } });
    expect(readTaskTemplate(one)).toEqual({ id: one.id, node: one, title: 'T1', ref: 'T3', estimateMinutes: 30, description: 'How', location: 'Desk', steps: ['Draft'] });
    const tree = buildTreeIndex([one, template(2, 'a1'), template(4, 'a2'), makeNode({ id: idOf(5), node_type: 'task' })]);
    expect(taskTemplatesOf(tree).map((t) => t.title)).toEqual(['T2', 'T1', 'T4']);
  });
});

describe('color and horizon of a vision', () => {
  it('wears the color picked for it, gray for Personal, and always the same one without', () => {
    expect(visionColorOf({ id: 'v', attributes: { color: 'teal' } })).toBe('teal');
    expect(visionColorOf(null)).toBe('blue');
    const none = visionColorOf({ id: 'some-id', attributes: { color: 'plaid' } });
    expect(VISION_COLORS).toContain(none);
    expect(visionColorOf({ id: 'some-id' })).toBe(none);
    expect(visionHex('gray')).toBe(PERSONAL_VISION_HEX);
    expect(visionHex('red')).toBe('#dc2626');
    expect(visionHex('plaid' as never)).toBe(VISION_PALETTE[0].hex);
  });

  it('a new one gets the first color nobody wears', () => {
    expect(firstFreeVisionColor([])).toBe('red');
    expect(firstFreeVisionColor(['red', 'pink'])).toBe('rose');
    expect(firstFreeVisionColor(VISION_COLORS)).toBe('red');
  });

  it('a horizon is one to ten of a unit, or none', () => {
    expect(formatHorizon(readVisionHorizon({ horizon: { unit: 'years', amount: 3 } }))).toBe('3 years');
    expect(formatHorizon({ unit: 'decades', amount: 1 })).toBe('1 decade');
    expect(formatHorizon(null)).toBe('');
    for (const horizon of [undefined, null, 'soon', { unit: 'weeks', amount: 2 }, { unit: 'years', amount: '3' }, { unit: 'years', amount: 11 }]) expect(readVisionHorizon({ horizon })).toBeNull();
    expect(readVisionHorizon(undefined)).toBeNull();
    expect([0, 1, 10, 11, 1.5].map(isHorizonAmount)).toEqual([false, true, true, false, false]);
  });
});

describe('the day a task is picked for on My Day', () => {
  it('comes back as it was written, beside what else is in the bag, and leaves no key behind', () => {
    const bag = withPickedDay({ location: 'Home', unknown: 1 }, '2026-12-21');
    expect(bag).toEqual({ location: 'Home', unknown: 1, my_day: '2026-12-21' });
    expect(pickedDayOf(bag)).toBe('2026-12-21');
    expect(withPickedDay(bag, null)).toEqual({ location: 'Home', unknown: 1 });
  });
  it('reads as not picked when it is no date', () => {
    for (const bag of [...NOT_A_BAG, {}, { my_day: true }, { my_day: 'today' }, { my_day: 20261221 }]) expect(pickedDayOf(bag)).toBeNull();
  });
});
