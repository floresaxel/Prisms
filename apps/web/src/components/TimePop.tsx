/**
 * The quarter hours of the day, an hour to a row, for picking a time of it. Those before
 * `from` and after `to` are off.
 *
 * Testids: day-time-pop, day-time-<minute>.
 */
import type { RefObject } from 'react';

import type { ClockFormat } from '../clock-format';
import { clockText, quarterRows, type DayClock } from '../myday-page';
import { AnchorPop } from './AnchorPop';

export function TimePop({ anchor, clock, format, value, from, to, label, onPick, onClose }: {
  anchor: RefObject<HTMLElement | null>;
  clock: DayClock;
  format: ClockFormat;
  value: number;
  from: number;
  to: number;
  label: string;
  onPick: (minute: number) => void;
  onClose: () => void;
}) {
  return (
    <AnchorPop anchor={anchor} onClose={onClose} width={format === '24h' ? 220 : 292} label={label} className="px-pjf-pop px-tl-pop" testId="day-time-pop" noFocus>
      <div className="px-dy-times">
        {quarterRows(from, to).flat().map((m) => (
          <button
            key={m}
            type="button"
            className={m === value ? 'px-dy-times-on' : undefined}
            data-testid={`day-time-${m}`}
            disabled={m < from || m > to}
            onClick={() => {
              onClose();
              if (m !== value) onPick(m);
            }}
          >
            {clockText(clock, m, format)}
          </button>
        ))}
      </div>
    </AnchorPop>
  );
}
