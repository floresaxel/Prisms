/** Where things are: an event's place is the block's, a task's is its own. */
import { describe, expect, it } from 'vitest';

import { blockCreateSchema, blockUpdateSchema, readPlace, readTaskDetails, taskPlaceOf, withTaskDetails, withTaskPlace } from '../../src/index';

const ID = '00000000-0000-4000-8000-000000000001';
const TASK = '00000000-0000-4000-8000-000000000002';
const SPOT = { lat: 45.68, lon: -111.04, label: 'Bozeman' };
const at = { starts_at: '2027-01-05T19:30:00.000Z', ends_at: '2027-01-05T20:15:00.000Z' };

describe('a place on a block', () => {
  it('goes with an event, and can be taken off again', () => {
    expect(blockCreateSchema.safeParse({ id: ID, ...at, title: 'Look at worktops', place: SPOT }).success).toBe(true);
    expect(blockCreateSchema.safeParse({ id: ID, ...at, title: 'Call', place: null }).success).toBe(true);
    expect(blockUpdateSchema.safeParse({ id: ID, place: null }).success).toBe(true);
  });
  it('is not for a task’s block, and has to be on Earth', () => {
    expect(blockCreateSchema.safeParse({ id: ID, ...at, task_id: TASK, place: SPOT }).success).toBe(false);
    expect(blockCreateSchema.safeParse({ id: ID, ...at, title: 'Call', place: { ...SPOT, lat: 100 } }).success).toBe(false);
    expect(blockUpdateSchema.safeParse({ id: ID, place: { ...SPOT, note: 'x' } }).success).toBe(false);
  });
  it('is read from its row or the JSON text the local store keeps; damaged, it is none', () => {
    expect(readPlace(SPOT)).toEqual(SPOT);
    expect(readPlace(JSON.stringify(SPOT))).toEqual(SPOT);
    for (const bad of [null, undefined, '', '{', 'null', { lat: 1 }, 7]) expect(readPlace(bad)).toBeNull();
  });
});

describe('a place on a task', () => {
  it('is its location and the spot together, beside whatever else it keeps', () => {
    const bag = withTaskPlace({ my_day: '2027-01-05' }, SPOT);
    expect(bag).toEqual({ my_day: '2027-01-05', location: 'Bozeman', place: SPOT });
    expect(taskPlaceOf(bag)).toEqual(SPOT);
    expect(withTaskPlace(bag, null)).toEqual({ my_day: '2027-01-05' });
  });
  it('is no spot any more once its location is typed over', () => {
    const typed = withTaskDetails(withTaskPlace({}, SPOT), { location: 'at Sam’s' });
    expect(readTaskDetails(typed).location).toBe('at Sam’s');
    expect(taskPlaceOf(typed)).toBeNull();
    expect(taskPlaceOf({ location: 'Bozeman' })).toBeNull();
    expect(taskPlaceOf(null)).toBeNull();
  });
});
