/**
 * The check a scheduled task wears on the Agenda: in the corner of its block, or
 * before the title of its all-day bar. An empty one shows only while the pointer is on
 * the block or close to it (near-block.ts), or the keyboard is on the check; a done one
 * stays, so what is done reads at a glance. One click completes the task where it
 * stands, another reopens it.
 *
 * The block stays on the calendar, so there is no leaving row to celebrate
 * (row-exit.ts): the circle fills, draws its tick and turns into the green pentagon
 * in place (theme.css `.px-cal-check`), with the same sounds, each peaking as the
 * check is full or empty.
 */
import { useLayoutEffect, useRef, useState } from 'react';

import { playCompleteSound, playReopenSound, primeCompleteSound } from '../complete-sound';
import { CHECK_EMPTY_MS, CHECK_FULL_MS } from '../row-exit';
import { CheckFace } from './CheckFace';

export function BlockCheck({
  title,
  done,
  blocked,
  bar = false,
  testId,
  tabIndex,
  onPress,
  onToggle,
}: {
  title: string;
  done: boolean;
  /** It waits on something unfinished: it can't be done yet. */
  blocked: boolean;
  /** On an all-day bar: smaller, in the line of its title. */
  bar?: boolean;
  testId?: string;
  tabIndex?: number;
  /** The press itself: it is not the block's, so what a press there settles is settled here. */
  onPress: () => void;
  /** Complete or reopen the task; false when it asks something first. */
  onToggle: () => boolean;
}) {
  /** A click here changed it: its sound goes with the check as it turns. */
  const clicked = useRef(false);
  /**
   * Just clicked, and the pointer still on it: it shows what it is now, not what the
   * next click would do (a done check under the pointer empties, to offer Reopen).
   */
  const [fresh, setFresh] = useState(false);
  useLayoutEffect(() => {
    if (!clicked.current) return;
    clicked.current = false;
    if (done) playCompleteSound(CHECK_FULL_MS);
    else playReopenSound(CHECK_EMPTY_MS);
  }, [done]);

  const held = blocked && !done;
  return (
    <button
      type="button"
      className={`px-ckb px-cal-check${bar ? ' px-cal-check--bar' : ''}${done ? ' px-ckb--done' : ''}${fresh ? ' px-cal-check--fresh' : ''}`}
      data-testid={testId}
      tabIndex={tabIndex}
      aria-pressed={done}
      aria-label={`${done ? 'Reopen' : 'Mark done'}: ${title}`}
      title={held ? 'Blocked — finish what it waits on first' : done ? 'Reopen' : 'Mark done'}
      disabled={held}
      // a press here neither carries the block nor opens its card
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.button === 0) onPress();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.detail > 1) return; // a double click is one click, not done and undone
        primeCompleteSound();
        if (!onToggle()) return;
        clicked.current = true;
        setFresh(true);
      }}
      onMouseLeave={() => setFresh(false)}
    >
      <CheckFace />
    </button>
  );
}
