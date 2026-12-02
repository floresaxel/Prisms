/**
 * The sound of checking a task off: two short, clicky chimes built like struck
 * glass, that resolve — a lead-in A5 on the click, then D6 with F#6 quietly
 * above it as the glass has eased in (complete-glass.ts), landing as a D major
 * chord. Each strike starts with a thin "tink", like a fingertip on glass, then
 * a shimmering, beating fundamental and inharmonic upper partials that ring on
 * briefly. Gone by about 0.35 s; quiet; in a small room.
 *
 * Generated live with the Web Audio API — no audio file. No Web Audio (tests,
 * old browsers) is no sound.
 */
import { PACE } from './complete-glass';

/** The second chime lands this long after the first (real ms). */
export const COMPLETE_SOUND_SECOND_MS = Math.round(120 * PACE);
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
 * One chime: struck glass — the fundamental with a near-unison twin that beats
 * against it (the shimmer), inharmonic upper partials that ring on briefly (a
 * pair of them beating too), and a 3 ms tick of filtered noise on the strike.
 */
function chime(ctx: AudioContext, dest: AudioNode, t: number, f: number, a: number, pan: number, len: number): void {
  const p = ctx.createStereoPanner();
  p.pan.value = pan;
  p.connect(dest);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 7000;
  lp.Q.value = 0.5;
  lp.connect(p);
  const partials: [number, number, number][] = [
    [1, 1, len],
    [1.004, 0.6, len * 0.95],
    [2.32, 0.12, len * 0.6],
    [2.325, 0.08, len * 0.55],
    [4.25, 0.05, len * 0.35],
    [6.8, 0.025, 0.03],
  ];
  for (const [m, amp, dec] of partials) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = f * m;
    env(g, t, a * amp, 0.002, dec);
    o.connect(g);
    g.connect(lp);
    o.start(t);
    o.stop(t + dec + 0.03);
  }
  // the tink
  const n = Math.floor(ctx.sampleRate * 0.003);
  const b = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
  const src = ctx.createBufferSource();
  src.buffer = b;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 5200;
  bp.Q.value = 3;
  const ng = ctx.createGain();
  ng.gain.value = a * 2.2;
  src.connect(bp);
  bp.connect(ng);
  ng.connect(p);
  src.start(t);
}

/** Play the completion chime. Call it from the click that checks a task off (browsers only let a gesture start audio). */
export function playCompleteSound(): void {
  const ctx = audio();
  if (!ctx || !out) return;
  if (ctx.state === 'suspended') void ctx.resume();
  const t = ctx.currentTime + 0.01;
  const k = COMPLETE_SOUND_SECOND_MS / 1000;
  chime(ctx, out, t, 880, 0.032, -0.15, 0.12); // the click: A5, the lead-in
  chime(ctx, out, t + k, 1174.66, 0.036, 0.1, 0.26); // the glass has eased in: D6, home
  chime(ctx, out, t + k, 1479.98, 0.015, 0.2, 0.2); //   with F#6 quietly above it: D major
}
