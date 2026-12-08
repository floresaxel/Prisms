// @vitest-environment jsdom
/**
 * complete-glass: the glass a checked-off task leaves through is one function
 * of time. It must start with no effect (so the row hands over to it without a
 * jump), form smoothly, warp the task up while it fades, and be gone before the
 * row has closed. jsdom has neither WebGL nor Web Audio: both are skipped there.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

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
  const starts: number[] = [];
  const stops: number[] = [];
  const freqs: number[] = [];
  const made: FakeAudio[] = [];
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => ({ connect() {}, gain: param(), frequency: param(), Q: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), type: '', buffer: null as unknown });
  class FakeAudio {
    static startState = 'running';
    static latency = { base: 0, output: 0 };
    currentTime = 5;
    sampleRate = 8000;
    state = FakeAudio.startState;
    baseLatency = FakeAudio.latency.base;
    outputLatency = FakeAudio.latency.output;
    resumes = 0;
    destination = node();
    constructor() {
      made.push(this);
    }
    resume = () => {
      this.resumes++;
      this.state = 'running';
      return Promise.resolve();
    };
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

  async function fresh(state = 'running', latency = { base: 0, output: 0 }) {
    starts.length = stops.length = freqs.length = made.length = 0;
    FakeAudio.startState = state;
    FakeAudio.latency = latency;
    w.AudioContext = FakeAudio;
    vi.resetModules();
    return import('../src/complete-sound');
  }
  afterEach(() => {
    delete w.AudioContext;
    vi.restoreAllMocks();
  });

  it('reopening is the ding, one strike: every tone starts at the same moment, on A6, and nothing rings past it', async () => {
    const { playReopenSound: play } = await fresh();
    play();
    await Promise.resolve();
    expect(new Set(starts)).toEqual(new Set([5.005])); // as soon as Web Audio can
    expect(Math.min(...freqs)).toBe(1760);
    expect(Math.max(...stops)).toBeLessThanOrEqual(5.005 + DING_RING_S + 0.05);
  });

  it('peaks when asked, with the time the sound takes to reach the speakers taken off', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    const { playReopenSound: play, DING_PEAK_S } = await fresh('running', { base: 0.01, output: 0.02 });
    play(91);
    // peak heard at 5 + 0.091 s: struck that much earlier, less the 30 ms of latency
    expect(starts[0]).toBeCloseTo(5 + 0.091 - DING_PEAK_S - 0.03, 6);
  });

  it('a context still starting plays once it is up, on what is left of the wait', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { playReopenSound: play } = await fresh('suspended');
    play(91);
    expect(starts).toHaveLength(0);
    now += 50; // starting the device took 50 ms
    await Promise.resolve();
    await Promise.resolve();
    expect(made[0]!.resumes).toBe(1);
    expect(starts[0]).toBeCloseTo(5 + 0.041 - 0.003, 6);
  });

  it('checking off is the rise: two soft notes rising a fourth to the ding’s A6, the second fullest when asked', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    const { playCompleteSound: checkOff, RISE_GAP_S, RISE_PEAK_S, RISE_RING_S } = await fresh('running', { base: 0.01, output: 0.01 });
    checkOff(200);
    await Promise.resolve();
    const first = 5 + 0.2 - RISE_PEAK_S - 0.02;
    expect(Math.min(...starts)).toBeCloseTo(first, 6);
    expect(Math.max(...starts)).toBeCloseTo(first + RISE_GAP_S, 6);
    expect(Math.min(...freqs)).toBeCloseTo(1318.5, 1); // E6
    expect(freqs).toContain(1760); // A6
    expect(Math.max(...freqs)).toBeLessThan(1760 * 2.01); // round: no high glint
    expect(Math.max(...stops)).toBeLessThanOrEqual(first + RISE_GAP_S + RISE_RING_S + 0.05); // shorter than the ding
    expect(RISE_RING_S).toBeLessThan(DING_RING_S);
  });

  it('gets audio running on the page’s first pointer-down, before any task is checked off', async () => {
    const { warmCompleteSoundOnFirstGesture } = await fresh('suspended');
    warmCompleteSoundOnFirstGesture();
    expect(made).toHaveLength(0); // nothing before a gesture: browsers would refuse it
    window.dispatchEvent(new Event('pointerdown'));
    expect(made).toHaveLength(1);
    expect(made[0]!.resumes).toBe(1);
    expect(starts).toHaveLength(0); // ready, silent
  });

  it('recreates a closed AudioContext and guards non-finite reported latencies', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    const { playCompleteSound: playCheck, playReopenSound: playReopen } = await fresh('running', { base: Number.NaN, output: Number.NaN });
    playCheck(91);
    await Promise.resolve();
    expect(made).toHaveLength(1);
    expect(starts.length).toBeGreaterThan(0);
    expect(starts.every((t) => Number.isFinite(t))).toBe(true);

    // Simulate browser closing an idle/interrupted AudioContext
    made[0]!.state = 'closed';
    FakeAudio.latency = { base: 0.01, output: 0.01 };
    playReopen(91);
    await Promise.resolve();
    expect(made).toHaveLength(2);
    expect(starts.at(-1)).toBeCloseTo(5 + 0.091 - 0.003 - 0.02, 6);
  });

  it('ignores touchstart, unlocks on pointerdown/keydown/click, and retries on click if still suspended', async () => {
    const { warmCompleteSoundOnFirstGesture } = await fresh('suspended');
    const orig = w.AudioContext as typeof FakeAudio;
    let staySuspended = true;
    w.AudioContext = class StaysSuspendedAudio extends orig {
      override resume = () => {
        this.resumes++;
        if (!staySuspended) this.state = 'running';
        return Promise.resolve();
      };
    };

    warmCompleteSoundOnFirstGesture();
    window.dispatchEvent(new Event('touchstart'));
    expect(made).toHaveLength(0);

    // First pointerdown finds context still suspended -> listener stays armed for click fallback
    window.dispatchEvent(new Event('pointerdown'));
    await Promise.resolve();
    expect(made).toHaveLength(1);
    expect(made[0]!.resumes).toBe(1);

    // Click succeeds in waking audio and detaches gesture listeners
    staySuspended = false;
    window.dispatchEvent(new Event('click'));
    await Promise.resolve();
    expect(made[0]!.resumes).toBe(2);
    expect(made[0]!.state).toBe('running');

    // Subsequent keydown no longer calls resume()
    window.dispatchEvent(new Event('keydown'));
    await Promise.resolve();
    expect(made[0]!.resumes).toBe(2);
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
