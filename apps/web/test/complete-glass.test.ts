// @vitest-environment jsdom
/**
 * complete-glass: the glass a checked-off task leaves through is one function
 * of time. It must start with no effect (so the row hands over to it without a
 * jump), form smoothly, warp the task up while it fades, and be gone before the
 * row has closed. jsdom has neither WebGL nor Web Audio: both are skipped there.
 */
import { describe, expect, it, vi } from 'vitest';

import { COMPLETE_CLOSE_AT_MS, COMPLETE_TOTAL_MS, glassState, PACE, runGlass, webglAvailable } from '../src/complete-glass';
import { DING_HZ, DING_RING_S, playCompleteSound } from '../src/complete-sound';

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
    // the sound: a single ding, A6, ringing out over 0.6 s
    expect(DING_HZ).toBe(1760);
    expect(DING_RING_S).toBe(0.6);
  });
});

describe('the ding', () => {
  it('is one strike: every tone starts at the same moment, on A6, and nothing rings past the ding', async () => {
    const starts: number[] = [];
    const stops: number[] = [];
    const freqs: number[] = [];
    const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
    const node = () => ({ connect() {}, gain: param(), frequency: param(), Q: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), type: '', buffer: null as unknown });
    class FakeAudio {
      currentTime = 5;
      sampleRate = 8000;
      state = 'running';
      destination = node();
      createDynamicsCompressor = node;
      createGain = node;
      createConvolver = node;
      createBiquadFilter = node;
      createBuffer = (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) });
      createBufferSource = () => ({ ...node(), start: (t: number) => starts.push(t) });
      createOscillator = () => {
        const o = { ...node(), start: (t: number) => starts.push(t), stop: (t: number) => stops.push(t) };
        queueMicrotask(() => freqs.push(o.frequency.value));
        return o;
      };
    }
    const w = window as unknown as { AudioContext?: unknown };
    w.AudioContext = FakeAudio;
    vi.resetModules();
    const { playCompleteSound: play } = await import('../src/complete-sound');
    play();
    await Promise.resolve();
    delete w.AudioContext;
    expect(new Set(starts)).toEqual(new Set([5.01]));
    expect(Math.min(...freqs)).toBe(1760);
    expect(Math.max(...stops)).toBeLessThanOrEqual(5.01 + DING_RING_S + 0.05);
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
