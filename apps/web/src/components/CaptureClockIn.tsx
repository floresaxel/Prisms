/**
 * The "Clock in" tick to the right of a capture bar's Capture button (a plain, quiet checkbox) (Tasks, My Day): with
 * it on, the task just captured is clocked into at once — through the same
 * `requestClockIn` as every other clock-in, so a running timer still asks
 * switch-or-split and a break still refuses it.
 *
 * Only a task in a project can be clocked into: an Unassigned capture has no
 * parent yet (it must be assigned first), so the tick is greyed out until a
 * project is picked. The choice is remembered on this device and shared by both
 * bars.
 */
import { useState } from 'react';
import { tr } from '../terms';

const KEY = 'prisms.capture.clock-in';

/** The tick's tooltip while Unassigned is picked. */
export const NO_PROJECT_TITLE = 'Pick a project to clock in — an Unassigned capture can’t be clocked into';

export function useCaptureClockIn(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState<boolean>(() => {
    try {
      return localStorage.getItem(KEY) === '1';
    } catch {
      return false;
    }
  });
  const set = (next: boolean) => {
    setOn(next);
    try {
      localStorage.setItem(KEY, next ? '1' : '0');
    } catch {
      /* private mode: the tick just isn't remembered */
    }
  };
  return [on, set];
}

export function CaptureClockIn({
  checked,
  onChange,
  disabledReason,
  testId,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  /** Why it can't apply right now (no project, on a break) — greys it out and says so. */
  disabledReason: string | null;
  testId: string;
}) {
  const disabled = disabledReason !== null;
  return (
    <label
      className={`px-capture-clk${checked && !disabled ? ' px-capture-clk--on' : ''}${disabled ? ' px-capture-clk--off' : ''}`}
      title={disabledReason ?? tr('Clock into the task as soon as it is captured')}
    >
      <input type="checkbox" data-testid={testId} checked={checked && !disabled} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      Clock in
    </label>
  );
}
