import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// @ts-expect-error a plain script, no types
import { readSprite, render, SPRITE, TARGET } from '../scripts/build-icons.mjs';

describe('the icons', () => {
  it('are the same ones as on the web (else run scripts/build-icons.mjs)', () => {
    const lines = (t: string) => t.replace(/\r\n/g, '\n');
    expect(lines(readFileSync(TARGET, 'utf8'))).toBe(render(readSprite(lines(readFileSync(SPRITE, 'utf8')))));
  });
});
