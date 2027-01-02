import { describe, expect, it } from 'vitest';

import { countedInFull } from '../../src/aggregates/effective';
import { consumedMinutesByTask } from '../../src/aggregates/progress';
import type { TimeEntry } from '../../src/domain/entities';

const entry = (id: string, task_id: string, from: string, to: string, focus_factor: number | null): TimeEntry =>
  ({ id, user_id: 'u', task_id, started_at: `2026-01-02T${from}:00.000Z`, ended_at: `2026-01-02T${to}:00.000Z`, focus_factor, completed_session: null, planned: false, device_id: 'd', deleted_at: null }) as unknown as TimeEntry;

describe('countedInFull (the focus factor switched off)', () => {
  it('counts a session in full without touching the one it was given', () => {
    const half = entry('a', 't', '09:00', '10:00', 0.5);
    expect(countedInFull(half)).toEqual({ ...half, focus_factor: 1 });
    expect(half.focus_factor).toBe(0.5);
    expect(countedInFull(entry('z', 't', '09:00', '10:00', 0)).focus_factor).toBe(1);
  });

  it('leaves a session nobody reviewed, and one that counts in full already, as they are', () => {
    const waiting = entry('a', 't', '09:00', '10:00', null);
    const whole = entry('b', 't', '09:00', '10:00', 1);
    expect(countedInFull(waiting)).toBe(waiting);
    expect(countedInFull(whole)).toBe(whole);
  });

  it('takes the focus out of a total, and leaves timers side by side sharing the time', () => {
    const entries = [entry('a', 't1', '09:00', '11:00', 0.5), entry('b', 't2', '10:00', '11:00', null)];
    expect(Object.fromEntries(consumedMinutesByTask(entries))).toEqual({ t1: 45, t2: 30 });
    expect(Object.fromEntries(consumedMinutesByTask(entries.map(countedInFull)))).toEqual({ t1: 90, t2: 30 });
  });
});
