/**
 * A folded section of the task details card — Steps, Dependencies. Closed it is
 * one row: an icon, a name and a short summary of what is inside. A click on the
 * row slides it open or shut (`SlideOpen`); what it holds is only mounted while it
 * is open.
 *
 * `fresh` marks the section the user just opened. One that is open from the
 * start (a half-typed step) is simply there.
 *
 * Testids: <testId>, <testId>-toggle.
 */
import { useId, type ReactNode } from 'react';

import { Ic, type IconName } from '@prisms/ui';

import { SlideOpen } from './SlideOpen';

export function FoldSection({
  icon,
  label,
  summary,
  open,
  fresh = false,
  onToggle,
  testId,
  remove,
  children,
}: {
  icon: IconName;
  label: string;
  /** What is inside, in a few words — "2 of 5". */
  summary?: ReactNode;
  open: boolean;
  fresh?: boolean;
  onToggle: () => void;
  testId: string;
  /** The section's remove control, at the far end of its row. */
  remove?: ReactNode;
  children: ReactNode;
}) {
  const bodyId = useId();
  return (
    <div className={`px-td-fold${open ? ' px-td-fold--open' : ''}`} data-testid={testId}>
      <div className="px-td-fold-h">
        <button type="button" className="px-td-fold-tg" data-testid={`${testId}-toggle`} aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={onToggle}>
          <Ic name={icon} />
          <span className="px-td-fold-lbl">{label}</span>
          {summary}
          <Ic name="chevd" className="px-ic px-td-fold-chev" />
        </button>
        {remove}
      </div>
      <SlideOpen open={open} fresh={fresh} id={bodyId}>
        <div className="px-td-fold-b">{children}</div>
      </SlideOpen>
    </div>
  );
}
