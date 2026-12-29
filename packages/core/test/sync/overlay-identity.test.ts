/**
 * A row nothing is pending on comes out of the merge as the very same object, so
 * whoever kept it can tell by identity that it has not changed.
 */
import { describe, expect, it } from 'vitest';

import { mergeRow, mergeTable, type OverlayEffect } from '../../src/sync/overlay';

const row = (id: string, title: string) => ({ id, title, deleted_at: null });
const effect = (over: Partial<OverlayEffect>): OverlayEffect => ({ command_id: 'c', hlc: '1', table: 'nodes', row_id: 'b', op: 'update', fields: {}, seq: 0, ...over });

describe('mergeTable', () => {
  const replica = [row('a', 'A'), row('b', 'B'), row('c', 'C')];

  it('keeps every row it does not change, in place', () => {
    const merged = mergeTable(replica, [effect({ fields: { title: 'B2' } })]);
    expect(merged).toEqual([row('a', 'A'), row('b', 'B2'), row('c', 'C')]);
    expect(merged[0]).toBe(replica[0]);
    expect(merged[2]).toBe(replica[2]);
    expect(replica[1]!.title).toBe('B');
  });

  it('gives a list of the caller’s own when nothing is pending', () => {
    const merged = mergeTable(replica, []);
    expect(merged).toEqual(replica);
    expect(merged).not.toBe(replica);
    expect(merged.every((r, i) => r === replica[i])).toBe(true);
  });

  it('applies several effects on one row by clock, then sequence, whatever order they come in', () => {
    const effects = [effect({ hlc: '2', seq: 1, fields: { title: 'last' } }), effect({ hlc: '1', fields: { title: 'first', note: 'n' } }), effect({ hlc: '2', seq: 0, fields: { title: 'middle' } })];
    expect(mergeRow(replica[1]!, effects)).toEqual({ ...row('b', 'last'), note: 'n' });
    expect(mergeTable(replica, [...effects, effect({ row_id: 'c', op: 'delete' })])).toEqual([row('a', 'A'), { ...row('b', 'last'), note: 'n' }]);
  });
});
