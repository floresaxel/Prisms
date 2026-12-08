/**
 * The two sounds of a task's check (row-exit.ts), each timed to its check's animation:
 *  - CHECKING IT OFF plays the rise: two soft notes, E6 then A6, the second at its
 *    fullest as the check turns fully green.
 *  - REOPENING it plays the ding: one clear, bell-like A6, struck with a soft tap
 *    and left to ring out with a gentle shimmer over about 0.6 s — peaking as the
 *    done row's check has drained back to empty.
 * Neither plays on the click: a row only leaves its list once the change has been
 * written, a beat after the click, and the sound waits for it. Quiet, in a small room.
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
let pipelineWarmed = false;
const tapBuffers = new WeakMap<AudioContext, AudioBuffer>();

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
    for (let i = 0; i < n; i++) {
      const k = 1 - i / n;
      const k2 = k * k;
      d[i] = (Math.random() * 2 - 1) * k2 * k2 * k;
    }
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

/**
 * Push one silent sample through the audio graph once the context is running,
 * so the convolver, compressor and OS output stream are active before the first
 * task is checked off or reopened.
 */
function warmPipeline(): void {
  if (pipelineWarmed || !ac || !out || ac.state !== 'running') return;
  pipelineWarmed = true;
  const silent = ac.createBuffer(1, 1, ac.sampleRate);
  const src = ac.createBufferSource();
  src.buffer = silent;
  src.connect(out);
  src.start(ac.currentTime);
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
  // the tap (cached per context so reopens allocate nothing extra)
  let b = tapBuffers.get(ctx);
  if (!b) {
    const n = Math.floor(ctx.sampleRate * 0.004);
    b = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const k = 1 - i / n;
      d[i] = (Math.random() * 2 - 1) * k * k * k;
    }
    tapBuffers.set(ctx, b);
  }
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

/** How long after its start the ding is at its loudest (the strike's attack). */
export const DING_PEAK_S = 0.003;
/** The soonest a ding is scheduled: Web Audio needs a moment's notice. */
const MIN_LEAD_S = 0.005;

/**
 * Get audio ready to play at once: build the context and its room, and start it.
 * Browsers only let a user gesture start audio, and the first start brings up the
 * output device, which can take a few hundred ms — so this runs on the page's very
 * first pointer-down or key press (warmCompleteSoundOnFirstGesture), long before
 * the first task is checked off, and again on each check-off's own click.
 */
export function primeCompleteSound(): void {
  const ctx = audio();
  if (!ctx) return;
  if (ctx.state === 'running') {
    if (!pipelineWarmed) queueMicrotask(warmPipeline);
    return;
  }
  if (ctx.state === 'suspended') {
    void ctx.resume().then(warmPipeline, () => undefined);
  }
}

/**
 * Run `run` once audio is running (synchronously when it already is, or when
 * Web Audio isn't available). When a cold-start context is still waking up, wait
 * up to `maxWaitMs` so the visual check animation and its sound start together.
 */
export function whenCompleteSoundReady(run: () => void, maxWaitMs = 250): void {
  const ctx = ac;
  if (!ctx || ctx.state === 'running') {
    run();
    return;
  }
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    run();
  };
  const timer = setTimeout(finish, maxWaitMs);
  void ctx.resume().then(finish, finish);
}

let warming = false;
/** From the first gesture anywhere on the page, keep audio ready (see primeCompleteSound). Call once at startup. */
export function warmCompleteSoundOnFirstGesture(): void {
  if (warming || typeof window === 'undefined') return;
  warming = true;
  const detach = () => {
    window.removeEventListener('pointerdown', warm, true);
    window.removeEventListener('keydown', warm, true);
    window.removeEventListener('touchstart', warm, true);
  };
  const warm = () => {
    primeCompleteSound();
    if (!ac) return;
    if (ac.state !== 'suspended') {
      detach();
      return;
    }
    void ac.resume().then(() => {
      if (ac && ac.state !== 'suspended') detach();
    }, () => undefined);
  };
  window.addEventListener('pointerdown', warm, true);
  window.addEventListener('keydown', warm, true);
  window.addEventListener('touchstart', warm, true);
}

/**
 * Play the check-off sound — the rise — so that its second note is at its fullest
 * `inMs` from now: as the check turns fully green, when called as it starts to fill
 * (so the first note goes with the fill). The time the sound takes to leave the
 * speakers (the context's reported latency) is taken off, so it is heard then, not
 * just scheduled then. A context still starting plays on what is left of the wait.
 */
export function playCompleteSound(inMs = 0): void {
  scheduleSound(inMs, RISE_PEAK_S, (ctx, dest, t) => {
    swell(ctx, dest, t, RISE_HZ[0], 0.022, RISE_RING_S * 0.6);
    swell(ctx, dest, t + RISE_GAP_S, RISE_HZ[1], 0.028, RISE_RING_S);
  });
}

/**
 * Play the reopen sound — the ding — so that it PEAKS `inMs` from now: as the done
 * row's check has drained back to empty, when called as it starts to (row-exit.ts).
 */
export function playReopenSound(inMs = 0): void {
  scheduleSound(inMs, DING_PEAK_S, (ctx, dest, t) => ding(ctx, dest, t, DING_HZ, 0.04, DING_RING_S));
}

/**
 * Run `make` with the context time to start a sound at, so that its peak — `peakS`
 * after its start — is HEARD `inMs` from now: the context's reported output latency
 * is taken off, and a context still starting plays on what is left of the wait.
 */
function scheduleSound(inMs: number, peakS: number, make: (ctx: AudioContext, dest: AudioNode, t: number) => void): void {
  const ctx = audio();
  if (!ctx || !out) return;
  const dest = out;
  const due = performance.now() + inMs;
  const strike = () => {
    pipelineWarmed = true;
    const latency = (ctx.baseLatency ?? 0) + (ctx.outputLatency ?? 0);
    const lead = (due - performance.now()) / 1000 - peakS - latency;
    make(ctx, dest, ctx.currentTime + Math.max(MIN_LEAD_S, lead));
  };
  if (ctx.state === 'running') strike();
  else void ctx.resume().then(strike, () => undefined);
}

/**
 * The rise — the sound of CHECKING A TASK OFF: two soft, round notes rising a
 * fourth, E6 then A6 (the ding's own pitch, so the two belong together), swelled in
 * rather than struck — no tap, no glint — quiet, and short (gone in about 0.35 s).
 */
export const RISE_HZ: readonly [number, number] = [1318.5, 1760];
/** The gap between the two notes (s), and how long after the second note starts it is at its fullest. */
export const RISE_GAP_S = 0.045;
const RISE_SWELL_S = 0.015;
export const RISE_PEAK_S = RISE_GAP_S + RISE_SWELL_S;
export const RISE_RING_S = 0.35;

function swell(ctx: AudioContext, dest: AudioNode, t: number, f: number, a: number, len: number): void {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 5000;
  lp.Q.value = 0.5;
  lp.connect(dest);
  const partials: [number, number, number][] = [
    [1, 1, len],
    [1.003, 0.35, len * 0.85], // a slow, gentle shimmer
    [2, 0.08, len * 0.4],
  ];
  for (const [m, amp, dec] of partials) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = f * m;
    env(g, t, a * amp, RISE_SWELL_S, dec);
    o.connect(g);
    g.connect(lp);
    o.start(t);
    o.stop(t + dec + 0.03);
  }
}

