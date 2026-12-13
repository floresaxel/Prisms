/**
 * The capture bars' title counter: a small ring, inside the title field's right
 * edge, that fills as a title nears MAX_TITLE_LENGTH (the most the core accepts).
 * It stays out of the way until the title is 80% of the way there, turns yellow
 * and counts down for the last few characters, and turns red with a negative count
 * once the limit is passed. While it is red the form must not capture (see
 * `titleOverLimit`), since the command would be refused.
 */
import { MAX_TITLE_LENGTH } from '@prisms/core';

import { PENTAGON_HEIGHT, roundedPentagonPath } from './pentagon';

/** The ring appears once this share of the limit is used. */
const SHOW_FROM = 0.8;
/** With this many characters left it turns yellow and counts them down. */
const WARN_WITHIN = 20;
/** Further over than this, the count outgrows the ring: the ring drops, the red number stays. */
const FAR_OVER = 9;

// A rounded, point-up pentagon (the app's mark shape) in a 24×24 box. The path
// starts just past the top point and runs clockwise, so the fill grows from the top.
// Its centre sits a little low so the shape's bounding box is centred in the box.
const R = 10.5;
const PENTAGON = roundedPentagonPath(R, 2.6, 12, 12 + R * (1 - PENTAGON_HEIGHT / 2));

/** What the capture bars count: the title as it will be saved. */
export function titleLength(text: string): number {
  return text.trim().length;
}

export function titleOverLimit(text: string, max: number = MAX_TITLE_LENGTH): boolean {
  return titleLength(text) > max;
}

/** Whether the ring is showing, so the field can leave room for it. */
export function titleRingShown(text: string, max: number = MAX_TITLE_LENGTH): boolean {
  return titleLength(text) >= Math.ceil(max * SHOW_FROM);
}

export function TitleLimitRing({ text, max = MAX_TITLE_LENGTH, testId }: { text: string; max?: number; testId?: string }) {
  if (!titleRingShown(text, max)) return null;
  const length = titleLength(text);
  const left = max - length;
  const state = left < 0 ? 'over' : left <= WARN_WITHIN ? 'warn' : 'ok';
  const filled = Math.min(length / max, 1);
  const label =
    left < 0
      ? `${-left} ${-left === 1 ? 'character' : 'characters'} over the ${max}-character limit`
      : `${left} ${left === 1 ? 'character' : 'characters'} left`;
  return (
    <span
      className={`px-title-ring px-title-ring--${state}${left < -FAR_OVER ? ' px-title-ring--far' : ''}`}
      data-testid={testId}
      data-state={state}
      role="status"
      aria-live="polite"
      aria-label={label}
      title={label}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path className="px-title-ring-track" d={PENTAGON} />
        <path
          className="px-title-ring-fill"
          d={PENTAGON}
          pathLength={100}
          strokeDasharray={100}
          strokeDashoffset={100 * (1 - filled)}
        />
      </svg>
      {state !== 'ok' && <span className="px-title-ring-num">{left}</span>}
    </span>
  );
}
