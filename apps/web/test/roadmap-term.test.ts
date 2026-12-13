/** How a temporary roadmap's term reads (roadmap-term.ts). */
import type { Node } from '@prisms/core';
import { describe, expect, it } from 'vitest';

import { archivedLabel, dayLabel, restoreLabel, termLeft } from '../src/roadmap-term';

const roadmap = (attributes: Record<string, unknown>): Node =>
  ({ id: 'r1', user_id: 'u1', node_type: 'roadmap', parent_id: 'v1', title: 'Trip', attributes, deleted_at: null }) as unknown as Node;

const TODAY = '2026-12-13';

describe('roadmap term', () => {
  it('counts down to its last day', () => {
    expect(termLeft(roadmap({ expires_on: '2026-12-20' }), TODAY)).toBe('7 days left');
    expect(termLeft(roadmap({ expires_on: '2026-12-14' }), TODAY)).toBe('1 day left');
    expect(termLeft(roadmap({ expires_on: TODAY }), TODAY)).toBe('Last day');
    expect(termLeft(roadmap({ expires_on: '2026-12-12' }), TODAY)).toBe('Expired');
    expect(termLeft(roadmap({}), TODAY)).toBeNull();
  });

  it('says when an expired one ended, and when any other was archived', () => {
    expect(archivedLabel(roadmap({ expires_on: '2026-12-12', archived_at: '2026-12-13T09:00:00.000Z' }), TODAY)).toBe(`expired ${dayLabel('2026-12-12')}`);
    expect(archivedLabel(roadmap({ expires_on: '2026-12-20', archived_at: '2026-12-13T09:00:00.000Z' }), TODAY)).toMatch(/^archived /);
    expect(archivedLabel(roadmap({ archived_at: '2026-12-13T09:00:00.000Z' }), TODAY)).toMatch(/^archived /);
  });

  it('offers a fresh week on Restore only when the time ran out', () => {
    expect(restoreLabel(roadmap({ expires_on: '2026-12-12', archived_at: 'x' }), TODAY)).toBe('Restore for 7 days');
    expect(restoreLabel(roadmap({ expires_on: '2026-12-20', archived_at: 'x' }), TODAY, 'Restore roadmap')).toBe('Restore roadmap');
    expect(restoreLabel(roadmap({ archived_at: 'x' }), TODAY)).toBe('Restore');
  });

  it('reads a civil date without a timezone moving it a day', () => {
    expect(dayLabel('2026-12-20')).toMatch(/20/);
  });
});
