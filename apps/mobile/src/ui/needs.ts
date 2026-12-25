/**
 * What a form still needs. Its button stays pressable: pressing it early goes to
 * the first empty box and says what belongs there, instead of being off for no
 * reason anyone can see.
 */
import { useState, type RefObject } from 'react';
import type { TextInput } from 'react-native';

import { haptic } from './haptics';

export interface Need {
  ok: boolean;
  /** One short sentence, shown under the box. */
  say: string;
  box?: RefObject<TextInput | null>;
}

export function useNeeds(needs: readonly Need[]) {
  const [asked, setAsked] = useState(false);
  const first = needs.find((n) => !n.ok) ?? null;
  return {
    ready: first === null,
    /** What to show under this box, once the button was pressed too early. */
    sayAt: (n: Need): string | null => (asked && first === n ? n.say : null),
    /** True when nothing is missing. */
    check: (): boolean => {
      if (first === null) return true;
      setAsked(true);
      haptic.no();
      first.box?.current?.focus();
      return false;
    },
  };
}
