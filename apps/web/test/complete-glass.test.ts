// @vitest-environment jsdom
/**
 * complete-glass: the glass a checked-off task leaves through is one function
 * of time. It must start with no effect (so the row hands over to it without a
 * jump), form smoothly, warp the task up while it fades, and be gone before the
 * row has closed. jsdom has neither WebGL nor Web Audio: both are skipped there.
 */
import { describe, expect, it } from 'vitest';

import { COMPLETE_CLOSE_AT_MS, COMPLETE_TOTAL_MS, glassState, PACE, runGlass, webglAvailable } from '../src/complete-glass';
import { COMPLETE_SOUND_SECOND_MS, playCompleteSound } from '../src/complete-sound';

describe('glassState', () => {
  it('starts with no effect at all, so the row hands over to the glass without a jump', () => {
    for (const t of [0, 30]) expect(glassState(t)).toEqual({ form: 0, mag: 0, blur: 0, light: 0, alpha: 1 });
  });

  it('forms smoothly, warps up gathering speed, and fades the whole time', () => {
    let prev = glassState(30);
    for (let t = 40; t <= 440; t += 10) {
      const s = glassState(t);
      expect(s.form).toBeGreaterThanOrEqual(prev.form);
      expect(s.mag).toBeGreaterThan(prev.mag);
      expect(s.alpha).toBeLessThan(prev.alpha);
      expect(s.form - prev.form).toBeLessThan(0.1); // no step
      prev = s;
    }
    expect(glassState(260).form).toBe(1);
    expect(glassState(440).alpha).toBe(0);
    expect(glassState(440).mag).toBeCloseTo(0.55);
  });

  it('runs 25% faster than its design timings and is over in under 0.4 s', () => {
    expect(PACE).toBe(0.75);
    expect(COMPLETE_CLOSE_AT_MS).toBe(240);
    expect(COMPLETE_TOTAL_MS).toBe(375);
    expect(COMPLETE_SOUND_SECOND_MS).toBe(90);
  });
});

describe('without WebGL or Web Audio', () => {
  it('runs no glass and plays no sound, quietly', () => {
    expect(webglAvailable()).toBe(false);
    const row = document.createElement('li');
    document.body.appendChild(row);
    runGlass(row);
    expect(row.querySelector('canvas')).toBeNull();
    expect(() => playCompleteSound()).not.toThrow();
  });
});
