/**
 * My Day's two folding sides: the agenda at the left of the itinerary and Could be added at
 * its right. Both are folded at first, so the itinerary stands alone; which are open is
 * remembered on this device. With no room for both, opening one folds the other.
 */
import { useCallback, useState } from 'react';

import { withSide, type Side, type Sides } from '../myday-door';

const KEY = 'prisms.myday.sides';

function saved(): Sides {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Sides>;
    return { day: s.day === true, could: s.could === true };
  } catch {
    return { day: false, could: false };
  }
}

interface Kept {
  sides: Sides;
  /** The side opened last. */
  last: Side;
}
/** What there is room for: a window that got smaller keeps the side opened last, and made wide again has both back. */
const shownOf = ({ sides, last }: Kept, tight: boolean): Sides => (tight && sides.day && sides.could ? withSide(sides, last, true, true) : sides);

export function useDaySides(tight: boolean): [Sides, (side: Side, open: boolean) => void] {
  const [kept, setKept] = useState<Kept>(() => ({ sides: saved(), last: 'day' }));
  const set = useCallback(
    (side: Side, open: boolean) =>
      setKept((was) => {
        const shown = shownOf(was, tight);
        if (shown[side] === open) return was;
        const sides = withSide(shown, side, open, tight);
        try {
          localStorage.setItem(KEY, JSON.stringify(sides));
        } catch {
          /* remembered best-effort */
        }
        return { sides, last: open ? side : was.last };
      }),
    [tight],
  );
  return [shownOf(kept, tight), set];
}
