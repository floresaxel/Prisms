/**
 * The sound of checking a task off: a single ding on the click — one clear,
 * bell-like A6, struck with a soft tap and left to ring out smoothly with a
 * gentle shimmer. Quiet, in a small room; it fades out over about 0.6 s.
 *
 * Generated live with the Web Audio API — no audio file. No Web Audio (tests,
 * old browsers) is no sound.
 */

/** The ding's pitch (A6) and how long it rings (s). */
export const DING_HZ = 1760;
export const DING_RING_S = 0.6;
const VOLUME = 0.36;

type AudioCtor = typeof AudioContext;

let ac: AudioContext | null = null;
let out: GainNode | null = null;

function audio(): AudioContext | null {
  if (ac) return ac;
  const Ctor: AudioCtor | undefined =
    typeof window === 'undefined' ? undefined : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext);
  if (!Ctor) return null;
  try {
    ac = new Ctor();
  } catch {
    return null;
  }
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -22;
  comp.knee.value = 10;
  comp.ratio.value = 3;
  comp.attack.value = 0.002;
  comp.release.value = 0.12;
  comp.connect(ac.destination);
  out = ac.createGain();
  out.gain.value = VOLUME;
  // a small, close room
  const verb = ac.createConvolver();
  const n = Math.floor(ac.sampleRate * 0.45);
  const b = ac.createBuffer(2, n, ac.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 5);
  }
  verb.buffer = b;
  const hp = ac.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 400;
  const wet = ac.createGain();
  wet.gain.value = 0.14;
  out.connect(comp);
  out.connect(hp);
  hp.connect(verb);
  verb.connect(wet);
  wet.connect(comp);
  return ac;
}

function env(g: GainNode, t: number, a: number, attack: number, decay: number): void {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(a, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
}

/**
 * A ding: one clear, bell-like pitch struck once and left to ring out. Mostly
 * the fundamental (with a near-unison twin for a slow, gentle shimmer), a soft
 * octave and a whisper of the twelfth for a bell's body, and a faint inharmonic
 * glint on the strike that's gone almost at once. A quiet tap tuned to the bell
 * on the strike, not a click.
 */
function ding(ctx: AudioContext, dest: AudioNode, t: number, f: number, a: number, len: number): void {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 8000;
  lp.Q.value = 0.5;
  lp.connect(dest);
  const partials: [number, number, number][] = [
    [1, 1, len],
    [1.0025, 0.45, len * 0.9],
    [2, 0.18, len * 0.45],
    [3, 0.05, len * 0.2],
    [4.07, 0.05, 0.05],
  ];
  for (const [m, amp, dec] of partials) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = f * m;
    env(g, t, a * amp, 0.003, dec);
    o.connect(g);
    g.connect(lp);
    o.start(t);
    o.stop(t + dec + 0.03);
  }
  // the tap
  const n = Math.floor(ctx.sampleRate * 0.004);
  const b = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
  const src = ctx.createBufferSource();
  src.buffer = b;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = f * 2;
  bp.Q.value = 4;
  const ng = ctx.createGain();
  ng.gain.value = a * 0.8;
  src.connect(bp);
  bp.connect(ng);
  ng.connect(dest);
  src.start(t);
}

/** Play the completion ding. Call it from the click that checks a task off (browsers only let a gesture start audio). */
export function playCompleteSound(): void {
  const ctx = audio();
  if (!ctx || !out) return;
  if (ctx.state === 'suspended') void ctx.resume();
  ding(ctx, out, ctx.currentTime + 0.01, DING_HZ, 0.04, DING_RING_S);
}
