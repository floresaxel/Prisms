// @vitest-environment jsdom
/**
 * glass-edges: a list with glass ends scrolls itself, so the glass is drawn
 * from the rows in the same frame they move. The wheel eases to where it sent
 * the list, a flick coasts, slows and stops dead at an end, and nothing ever
 * goes past either end. Each end's glass eases in and out over the same 240 ms
 * as the CSS fade. jsdom has no WebGL: there the list keeps the CSS fade.
 */
import { describe, expect, it } from 'vitest';

import {
  attachGlassEdges,
  EDGE_EASE_MS,
  easeAmount,
  GLASS_CLASS,
  isBeingScaled,
  isLowResourceMode,
  LITE_CLASS,
  resetLowResourceMode,
  stepScroll,
  type ScrollState,
} from '../src/glass-edges';

const run = (s: ScrollState, max: number, ms = 3000) => {
  const seen: number[] = [];
  for (let t = 0; t < ms; t += 16) {
    if (!stepScroll(s, 16, max)) break;
    seen.push(s.pos);
  }
  return seen;
};

describe('stepScroll', () => {
  it('eases to where the wheel sent the list, never overshooting, then stops', () => {
    const s: ScrollState = { pos: 0, target: 200, vel: 0 };
    const seen = run(s, 1000);
    expect(seen.length).toBeGreaterThan(5); // eased, not a jump
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!);
    expect(Math.max(...seen)).toBeLessThanOrEqual(200);
    expect(s.pos).toBe(200);
    expect(stepScroll(s, 16, 1000)).toBe(false);
  });

  it('coasts after a flick, slowing, and stops dead at an end', () => {
    const s: ScrollState = { pos: 100, target: 100, vel: 2 };
    const seen = run(s, 400);
    expect(s.pos).toBe(400);
    expect(s.vel).toBe(0);
    for (const y of seen) expect(y).toBeLessThanOrEqual(400);

    const slow: ScrollState = { pos: 0, target: 0, vel: 0.5 };
    const steps = run(slow, 100_000);
    const d1 = steps[1]! - steps[0]!;
    const d2 = steps[20]! - steps[19]!;
    expect(d2).toBeLessThan(d1); // slowing
    expect(slow.vel).toBe(0);
    expect(slow.pos).toBeLessThan(400); // a gentle flick goes a little way
  });

  it('keeps the list inside its ends when they move in under it', () => {
    const s: ScrollState = { pos: 500, target: 500, vel: 0 };
    stepScroll(s, 16, 300);
    run(s, 300);
    expect(s.pos).toBe(300);
    const up: ScrollState = { pos: 10, target: -50, vel: 0 };
    run(up, 300);
    expect(up.pos).toBe(0);
  });
});

describe('easeAmount', () => {
  it('eases an end in and out over the CSS fade’s 240 ms', () => {
    expect(EDGE_EASE_MS).toBe(240);
    let a = 0;
    let frames = 0;
    while (a < 1) {
      a = easeAmount(a, 1, 16);
      frames++;
    }
    expect(frames).toBeGreaterThanOrEqual(15); // 240 ms of 16 ms frames (one more for rounding)
    expect(frames).toBeLessThanOrEqual(16);
    expect(easeAmount(1, 0, 120)).toBeCloseTo(0.5);
    expect(easeAmount(0.5, 1, 1000)).toBe(1);
  });
});

describe('without WebGL', () => {
  it('leaves the list to the CSS fade and scrolling', () => {
    resetLowResourceMode();
    const card = document.createElement('div');
    const list = document.createElement('ul');
    card.appendChild(list);
    document.body.appendChild(card);
    const off = attachGlassEdges(card, list);
    expect(card.classList.contains(GLASS_CLASS)).toBe(false);
    expect(card.querySelector('canvas')).toBeNull();
    expect(() => off()).not.toThrow();
  });

  it('adds px-rows--lite on constrained hardware (low core count)', () => {
    resetLowResourceMode();
    const orig = Object.getOwnPropertyDescriptor(navigator, 'hardwareConcurrency');
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: 2, configurable: true });
    try {
      expect(isLowResourceMode()).toBe(true);
      const card = document.createElement('div');
      const list = document.createElement('ul');
      card.appendChild(list);
      const off = attachGlassEdges(card, list);
      expect(card.classList.contains(LITE_CLASS)).toBe(true);
      expect(card.classList.contains(GLASS_CLASS)).toBe(false);
      off();
      expect(card.classList.contains(LITE_CLASS)).toBe(false);
    } finally {
      if (orig) Object.defineProperty(navigator, 'hardwareConcurrency', orig);
      else delete (navigator as { hardwareConcurrency?: number }).hardwareConcurrency;
      resetLowResourceMode();
    }
  });
});

describe('isBeingScaled', () => {
  /** A 700×800 list inside a sheet drawn at `scale`, the sheet's animations as given. */
  const inSheet = (scale: number, animations: Partial<Animation>[]) => {
    const sheet = document.createElement('div');
    const list = document.createElement('div');
    sheet.appendChild(list);
    Object.defineProperties(list, { offsetWidth: { value: 700 }, offsetHeight: { value: 800 } });
    list.getBoundingClientRect = () => new DOMRect(0, 0, 700 * scale, 800 * scale);
    list.getAnimations = () => [];
    sheet.getAnimations = () => animations as Animation[];
    return list;
  };

  it('holds the picture while the sheet zooms, and no longer', () => {
    expect(isBeingScaled(inSheet(0.5, [{ playState: 'running' }]))).toBe(true);
    // its last frames are all but full size: a picture already waited for waits them out
    expect(isBeingScaled(inSheet(0.9995, [{ playState: 'running' }]), true)).toBe(true);
    expect(isBeingScaled(inSheet(1, [{ playState: 'finished' }]), true)).toBe(false);
  });

  it('does not wait on an animation that leaves the size alone, nor on a size that is there to stay', () => {
    expect(isBeingScaled(inSheet(1, [{ playState: 'running' }]))).toBe(false);
    expect(isBeingScaled(inSheet(0.98, []))).toBe(false);
    const forever = { playState: 'running', effect: { getComputedTiming: () => ({ iterations: Infinity }) } } as unknown as Animation;
    expect(isBeingScaled(inSheet(0.98, [forever]), true)).toBe(false);
  });
});
