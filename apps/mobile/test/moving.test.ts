import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('a tap while the screen moves', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['performance'] });
  });
  afterEach(() => vi.useRealTimers());

  it('counts again once what was asked for is there', async () => {
    const { screenIsMoving, screenMoves } = await import('../src/ui/moving');
    expect(screenIsMoving()).toBe(false);
    screenMoves();
    expect(screenIsMoving()).toBe(true);
    vi.advanceTimersByTime(250); // the second half of a double tap
    expect(screenIsMoving()).toBe(true);
    vi.advanceTimersByTime(200);
    expect(screenIsMoving()).toBe(false);
  });

  it('a sheet that leaves does not shorten the wait for one that comes', async () => {
    const { LEAVING_MS, screenIsMoving, screenMoves } = await import('../src/ui/moving');
    screenMoves();
    screenMoves(LEAVING_MS);
    vi.advanceTimersByTime(LEAVING_MS + 10);
    expect(screenIsMoving()).toBe(true);
    vi.advanceTimersByTime(100);
    expect(screenIsMoving()).toBe(false);
  });
});
