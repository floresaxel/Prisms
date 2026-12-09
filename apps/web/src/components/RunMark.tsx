/**
 * The "this timer is live" mark: a solid shape that dips and swells, shedding one
 * ring as it swells back. My Day's run banner (blue, whichever project the task is
 * in) and the topbar timer pill (white, on the pill's blue — `tone="white"`) both
 * wear it as a rounded pentagon (`shape="pentagon"`); the small inline marks keep the circle.
 * Both run the same animation; each mark starts its
 * animation part-way in, at the point the wall clock puts it, so every mark on screen
 * pulses in lockstep no matter when it mounted. Styles are `.px-run-*` in theme.css.
 */
import { useState, type CSSProperties } from 'react';

import type { DotTone } from '../format';

/** Must equal the 1.8 s animation duration of `.px-run-core` / `.px-run-wave` in theme.css. */
const RUN_PERIOD_MS = 1800;

export function RunMark({
  tone,
  size,
  testId,
  wave = true,
  shape = 'dot',
}: {
  tone: DotTone | 'white';
  size?: number;
  testId?: string;
  wave?: boolean;
  /** `pentagon`: a rounded pentagon instead of the circle (the topbar timer tab), same pulse. */
  shape?: 'dot' | 'pentagon';
}) {
  const toneClass = tone === 'white' ? 'px-run-mark--white' : `px-pdot--${tone}`;
  // a negative delay = "already this far into the loop": phase comes from the clock, not from mount time
  const [phase] = useState(() => -(Date.now() % RUN_PERIOD_MS));
  const style = { width: size, height: size, '--px-run-phase': `${phase}ms` } as CSSProperties;
  return (
    <span
      className={`px-run-mark${tone === 'white' ? ' px-run-mark--white' : ''}${shape === 'pentagon' ? ' px-run-mark--pent' : ''}`}
      style={style}
      data-testid={testId}
      aria-hidden="true"
    >
      {wave && <span className={`px-run-wave ${toneClass}`} />}
      <span className={`px-run-core ${toneClass}`} data-testid={testId ? `${testId}-core` : undefined} />
    </span>
  );
}
