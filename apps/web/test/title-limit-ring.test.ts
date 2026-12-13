import { describe, expect, it } from 'vitest';
import { MAX_TITLE_LENGTH } from '@prisms/core';
import { titleLength, titleOverLimit, titleRingShown } from '../src/components/TitleLimitRing';

describe('capture title limit', () => {
  it('counts the title as it will be saved (trimmed)', () => {
    expect(titleLength('  hello  ')).toBe(5);
  });

  it('is over only past the core limit', () => {
    expect(titleOverLimit('x'.repeat(MAX_TITLE_LENGTH))).toBe(false);
    expect(titleOverLimit('x'.repeat(MAX_TITLE_LENGTH + 1))).toBe(true);
    // trailing spaces are trimmed off on capture, so they do not push it over
    expect(titleOverLimit('x'.repeat(MAX_TITLE_LENGTH) + '   ')).toBe(false);
  });

  it('shows the ring only from 80% of the limit', () => {
    const from = Math.ceil(MAX_TITLE_LENGTH * 0.8);
    expect(titleRingShown('x'.repeat(from - 1))).toBe(false);
    expect(titleRingShown('x'.repeat(from))).toBe(true);
    expect(titleRingShown('', 10)).toBe(false);
  });
});
